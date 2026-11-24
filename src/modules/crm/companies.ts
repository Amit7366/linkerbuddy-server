import type { CompanyType, Prisma } from "@prisma/client";
import { ownerWhere, type AccessScope } from "./crm.records.js";
import { prisma } from "@/lib/prisma.js";
import { AppError } from "@/utils/appError.js";

export type CompanyWrite = {
  name?: string;
  website?: string | null;
  email?: string | null;
  phone?: string | null;
  country?: string | null;
  type?: CompanyType;
  parentId?: string | null;
  ownerId?: string | null;
  notes?: string | null;
};

const companyInclude = {
  owner: { select: { id: true, name: true, email: true } },
  parent: { select: { id: true, name: true } },
} satisfies Prisma.CompanyInclude;

function blankToNull(value: string | null | undefined) {
  if (value == null) return value;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function present(company: Prisma.CompanyGetPayload<{ include: typeof companyInclude }>) {
  return {
    id: company.id,
    name: company.name,
    website: company.website,
    email: company.email,
    phone: company.phone,
    country: company.country,
    type: company.type,
    parentId: company.parentId,
    parent: company.parent,
    ownerId: company.ownerId,
    owner: company.owner,
    notes: company.notes,
    deletedAt: company.deletedAt?.toISOString() ?? null,
    createdAt: company.createdAt.toISOString(),
    updatedAt: company.updatedAt.toISOString(),
  };
}

async function assertParent(parentId: string | null | undefined, companyId?: string) {
  if (!parentId) return;
  if (companyId && parentId === companyId) {
    throw new AppError("A company cannot be its own parent", 400, "VALIDATION_ERROR");
  }
  const parent = await prisma.company.findFirst({ where: { id: parentId, deletedAt: null }, select: { id: true } });
  if (!parent) throw new AppError("Parent company not found", 404, "NOT_FOUND");
}

async function assertOwner(ownerId: string | null | undefined) {
  if (!ownerId) return;
  const owner = await prisma.user.findUnique({ where: { id: ownerId }, select: { id: true } });
  if (!owner) throw new AppError("Owner not found", 404, "NOT_FOUND");
}

export async function listCompanies(
  query: { q?: string; page: number; limit: number; sort: "name" | "-name"; trashed?: "1" },
  access?: AccessScope,
) {
  const q = query.q?.trim();
  const owner = await ownerWhere(access);
  const where: Prisma.CompanyWhereInput = {
    ...owner,
    deletedAt: query.trashed === "1" ? { not: null } : null,
    ...(q ? { name: { contains: q, mode: "insensitive" } } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.company.findMany({
      where,
      orderBy: [{ name: query.sort.startsWith("-") ? "desc" : "asc" }, { id: "asc" }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      include: companyInclude,
    }),
    prisma.company.count({ where }),
  ]);
  const items = rows.map(present);
  return { items, page: query.page, limit: query.limit, total };
}

export async function createCompany(input: CompanyWrite, actorId: string) {
  const name = input.name?.trim();
  if (!name) throw new AppError("Company name is required", 400, "VALIDATION_ERROR");
  await assertParent(input.parentId);
  const ownerId = input.ownerId === undefined ? actorId : input.ownerId;
  await assertOwner(ownerId);
  const company = await prisma.company.create({
    data: {
      name,
      website: blankToNull(input.website),
      email: blankToNull(input.email),
      phone: blankToNull(input.phone),
      country: blankToNull(input.country),
      type: input.type ?? "OTHER",
      parentId: input.parentId ?? null,
      ownerId,
      notes: blankToNull(input.notes),
    },
    include: companyInclude,
  });
  return present(company);
}

export async function getCompany(id: string, access?: AccessScope) {
  const owner = await ownerWhere(access);
  const company = await prisma.company.findFirst({
    where: { id, ...owner },
    include: companyInclude,
  });
  if (!company) throw new AppError("Company not found", 404, "NOT_FOUND");
  return present(company);
}

export async function trashCompany(id: string, access?: AccessScope) {
  const owner = await ownerWhere(access);
  const current = await prisma.company.findFirst({
    where: { id, deletedAt: null, ...owner },
    select: { id: true },
  });
  if (!current) throw new AppError("Company not found", 404, "NOT_FOUND");
  const deletedAt = new Date();
  await prisma.company.update({ where: { id }, data: { deletedAt } });
  return { id, deletedAt: deletedAt.toISOString() };
}

export async function restoreCompany(id: string, access?: AccessScope) {
  const owner = await ownerWhere(access);
  const current = await prisma.company.findFirst({
    where: { id, deletedAt: { not: null }, ...owner },
    select: { id: true },
  });
  if (!current) throw new AppError("Company not found", 404, "NOT_FOUND");
  const company = await prisma.company.update({
    where: { id },
    data: { deletedAt: null },
    include: companyInclude,
  });
  return present(company);
}

export async function updateCompany(id: string, input: CompanyWrite, access?: AccessScope) {
  const current = await getCompany(id, access);
  if (current.deletedAt) throw new AppError("Restore this company before editing it", 409, "CONFLICT");
  if (input.parentId !== undefined) await assertParent(input.parentId, current.id);
  if (input.ownerId !== undefined) await assertOwner(input.ownerId);
  const company = await prisma.company.update({
    where: { id },
    data: {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.website !== undefined ? { website: blankToNull(input.website) } : {}),
      ...(input.email !== undefined ? { email: blankToNull(input.email) } : {}),
      ...(input.phone !== undefined ? { phone: blankToNull(input.phone) } : {}),
      ...(input.country !== undefined ? { country: blankToNull(input.country) } : {}),
      ...(input.type !== undefined ? { type: input.type } : {}),
      ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
      ...(input.ownerId !== undefined ? { ownerId: input.ownerId } : {}),
      ...(input.notes !== undefined ? { notes: blankToNull(input.notes) } : {}),
    },
    include: companyInclude,
  });
  return present(company);
}
