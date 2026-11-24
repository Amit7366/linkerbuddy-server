import type { ContactPointKind, Prisma } from "@prisma/client";
import { ownerWhere, type AccessScope } from "./crm.records.js";
import { prisma } from "@/lib/prisma.js";
import { AppError } from "@/utils/appError.js";

type PointWrite = {
  kind: ContactPointKind;
  value: string;
  isPrimary?: boolean;
};

export type ContactWrite = {
  name?: string;
  title?: string | null;
  companyId?: string | null;
  ownerId?: string | null;
  points?: PointWrite[];
};

const contactInclude = {
  owner: { select: { id: true, name: true, email: true } },
  company: { select: { id: true, name: true } },
  points: { orderBy: [{ kind: "asc" as const }, { isPrimary: "desc" as const }, { id: "asc" as const }] },
} satisfies Prisma.ContactInclude;

function normalizePoints(points: PointWrite[]) {
  const grouped = new Map<ContactPointKind, PointWrite[]>();
  for (const point of points) {
    const value = point.kind === "EMAIL" ? point.value.trim().toLowerCase() : point.value.trim();
    const next = { kind: point.kind, value, isPrimary: point.isPrimary === true };
    grouped.set(point.kind, [...(grouped.get(point.kind) ?? []), next]);
  }
  return [...grouped.values()].flatMap((items) => {
    const primaryIndex = items.findIndex((item) => item.isPrimary);
    const chosen = primaryIndex >= 0 ? primaryIndex : 0;
    return items.map((item, index) => ({ ...item, isPrimary: index === chosen }));
  });
}

function present(contact: Prisma.ContactGetPayload<{ include: typeof contactInclude }>) {
  return {
    id: contact.id,
    name: contact.name,
    title: contact.title,
    companyId: contact.companyId,
    company: contact.company,
    ownerId: contact.ownerId,
    owner: contact.owner,
    points: contact.points.map((point) => ({
      id: point.id,
      kind: point.kind,
      value: point.value,
      isPrimary: point.isPrimary,
    })),
    deletedAt: contact.deletedAt?.toISOString() ?? null,
    createdAt: contact.createdAt.toISOString(),
    updatedAt: contact.updatedAt.toISOString(),
  };
}

async function assertCompany(companyId: string | null | undefined) {
  if (!companyId) return;
  const company = await prisma.company.findFirst({ where: { id: companyId, deletedAt: null }, select: { id: true } });
  if (!company) throw new AppError("Company not found", 404, "NOT_FOUND");
}

async function assertOwner(ownerId: string | null | undefined) {
  if (!ownerId) return;
  const owner = await prisma.user.findUnique({ where: { id: ownerId }, select: { id: true } });
  if (!owner) throw new AppError("Owner not found", 404, "NOT_FOUND");
}

export async function listContacts(
  query: { q?: string; page: number; limit: number; sort: "name" | "-name"; trashed?: "1" },
  access?: AccessScope,
) {
  const q = query.q?.trim();
  const owner = await ownerWhere(access);
  const where: Prisma.ContactWhereInput = {
    ...owner,
    deletedAt: query.trashed === "1" ? { not: null } : null,
    ...(q
      ? {
          OR: [
            { name: { contains: q, mode: "insensitive" } },
            { points: { some: { kind: "EMAIL", value: { contains: q, mode: "insensitive" } } } },
          ],
        }
      : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.contact.findMany({
      where,
      orderBy: [{ name: query.sort.startsWith("-") ? "desc" : "asc" }, { id: "asc" }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      include: contactInclude,
    }),
    prisma.contact.count({ where }),
  ]);
  return { items: rows.map(present), page: query.page, limit: query.limit, total };
}

export async function createContact(input: ContactWrite, actorId: string) {
  const name = input.name?.trim();
  if (!name) throw new AppError("Contact name is required", 400, "VALIDATION_ERROR");
  await assertCompany(input.companyId);
  const ownerId = input.ownerId === undefined ? actorId : input.ownerId;
  await assertOwner(ownerId);
  const points = normalizePoints(input.points ?? []);
  const contact = await prisma.contact.create({
    data: {
      name,
      title: input.title?.trim() || null,
      companyId: input.companyId ?? null,
      ownerId,
      points: { create: points },
    },
    include: contactInclude,
  });
  return present(contact);
}

export async function getContact(id: string, access?: AccessScope) {
  const owner = await ownerWhere(access);
  const contact = await prisma.contact.findFirst({
    where: { id, ...owner },
    include: contactInclude,
  });
  if (!contact) throw new AppError("Contact not found", 404, "NOT_FOUND");
  return present(contact);
}

export async function trashContact(id: string, access?: AccessScope) {
  const owner = await ownerWhere(access);
  const current = await prisma.contact.findFirst({
    where: { id, deletedAt: null, ...owner },
    select: { id: true },
  });
  if (!current) throw new AppError("Contact not found", 404, "NOT_FOUND");
  const deletedAt = new Date();
  await prisma.contact.update({ where: { id }, data: { deletedAt } });
  return { id, deletedAt: deletedAt.toISOString() };
}

export async function restoreContact(id: string, access?: AccessScope) {
  const owner = await ownerWhere(access);
  const current = await prisma.contact.findFirst({
    where: { id, deletedAt: { not: null }, ...owner },
    select: { id: true },
  });
  if (!current) throw new AppError("Contact not found", 404, "NOT_FOUND");
  const contact = await prisma.contact.update({
    where: { id },
    data: { deletedAt: null },
    include: contactInclude,
  });
  return present(contact);
}

export async function updateContact(id: string, input: ContactWrite, access?: AccessScope) {
  const current = await getContact(id, access);
  if (current.deletedAt) throw new AppError("Restore this contact before editing it", 409, "CONFLICT");
  if (input.companyId !== undefined) await assertCompany(input.companyId);
  if (input.ownerId !== undefined) await assertOwner(input.ownerId);
  const points = input.points === undefined ? undefined : normalizePoints(input.points);
  const contact = await prisma.$transaction(async (tx) => {
    if (points) {
      await tx.contactPoint.deleteMany({ where: { contactId: id } });
    }
    return tx.contact.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.title !== undefined ? { title: input.title?.trim() || null } : {}),
        ...(input.companyId !== undefined ? { companyId: input.companyId } : {}),
        ...(input.ownerId !== undefined ? { ownerId: input.ownerId } : {}),
        ...(points ? { points: { create: points } } : {}),
      },
      include: contactInclude,
    });
  });
  return present(contact);
}
