import type { Role } from "@prisma/client";
import { prisma } from "@/lib/prisma.js";
import { hasPermission, type Permission } from "@/lib/permissions.js";
import { AppError } from "@/utils/appError.js";
import { ownerWhere, type AccessScope } from "./crm.records.js";

export const TAG_ENTITIES = ["Lead", "Contact", "Company"] as const;
export type TagEntity = (typeof TAG_ENTITIES)[number];

const WRITE_PERMISSION: Record<TagEntity, Permission> = {
  Lead: "leads:write",
  Contact: "contacts:write",
  Company: "companies:write",
};

function cleanName(name: string) {
  return name.trim().replace(/\s+/g, " ");
}

function present(tag: { id: string; name: string }) {
  return { id: tag.id, name: tag.name };
}

export function assertTagWriter(role: Role) {
  const allowed = TAG_ENTITIES.some((entity) => hasPermission(role, WRITE_PERMISSION[entity]));
  if (!allowed) throw new AppError("Insufficient permissions", 403, "FORBIDDEN");
}

export function assertAssignWriter(role: Role, entityType: TagEntity) {
  if (!hasPermission(role, WRITE_PERMISSION[entityType])) {
    throw new AppError("Insufficient permissions", 403, "FORBIDDEN");
  }
}

async function assertEntity(entityType: TagEntity, entityId: string, access?: AccessScope) {
  const owner = await ownerWhere(access);
  const found =
    entityType === "Lead"
      ? await prisma.lead.findFirst({ where: { id: entityId, ...owner }, select: { id: true } })
      : entityType === "Contact"
        ? await prisma.contact.findFirst({ where: { id: entityId, deletedAt: null, ...owner }, select: { id: true } })
        : await prisma.company.findFirst({ where: { id: entityId, deletedAt: null, ...owner }, select: { id: true } });
  if (!found) {
    throw new AppError(`${entityType} not found`, 404, "NOT_FOUND");
  }
}

export async function listTags(q?: string) {
  const query = q?.trim();
  const tags = await prisma.tag.findMany({
    where: query ? { name: { contains: query, mode: "insensitive" } } : {},
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: 100,
    select: { id: true, name: true },
  });
  return { tags: tags.map(present) };
}

export async function createTag(name: string) {
  const cleaned = cleanName(name);
  if (!cleaned) throw new AppError("Tag name is required", 400, "VALIDATION_ERROR");
  const existing = await prisma.tag.findFirst({
    where: { name: { equals: cleaned, mode: "insensitive" } },
    select: { id: true, name: true },
  });
  if (existing) return { tag: present(existing), created: false };
  const tag = await prisma.tag.create({ data: { name: cleaned }, select: { id: true, name: true } });
  return { tag: present(tag), created: true };
}

export async function renameTag(id: string, name: string) {
  const cleaned = cleanName(name);
  if (!cleaned) throw new AppError("Tag name is required", 400, "VALIDATION_ERROR");
  const current = await prisma.tag.findUnique({ where: { id }, select: { id: true, name: true } });
  if (!current) throw new AppError("Tag not found", 404, "NOT_FOUND");
  const conflict = await prisma.tag.findFirst({
    where: { id: { not: id }, name: { equals: cleaned, mode: "insensitive" } },
    select: { id: true },
  });
  if (conflict) throw new AppError("A tag with this name already exists", 409, "DUPLICATE_TAG");
  const tag = await prisma.tag.update({ where: { id }, data: { name: cleaned }, select: { id: true, name: true } });
  return present(tag);
}

export async function assignTag(
  input: { tagId: string; entityType: TagEntity; entityId: string; remove?: boolean },
  access?: AccessScope,
) {
  const tag = await prisma.tag.findUnique({ where: { id: input.tagId }, select: { id: true, name: true } });
  if (!tag) throw new AppError("Tag not found", 404, "NOT_FOUND");
  await assertEntity(input.entityType, input.entityId, access);
  if (input.remove) {
    await prisma.tagging.deleteMany({
      where: { tagId: input.tagId, entityType: input.entityType, entityId: input.entityId },
    });
  } else {
    await prisma.tagging.upsert({
      where: {
        tagId_entityType_entityId: {
          tagId: input.tagId,
          entityType: input.entityType,
          entityId: input.entityId,
        },
      },
      update: {},
      create: { tagId: input.tagId, entityType: input.entityType, entityId: input.entityId },
    });
  }
  return { tag: present(tag), entityType: input.entityType, entityId: input.entityId, removed: Boolean(input.remove) };
}

export async function tagsFor(entityType: TagEntity, entityIds: string[]) {
  if (!entityIds.length) return new Map<string, { id: string; name: string }[]>();
  const rows = await prisma.tagging.findMany({
    where: { entityType, entityId: { in: entityIds } },
    select: { entityId: true, tag: { select: { id: true, name: true } } },
    orderBy: [{ tag: { name: "asc" } }, { id: "asc" }],
  });
  const grouped = new Map<string, { id: string; name: string }[]>();
  for (const row of rows) {
    const list = grouped.get(row.entityId) ?? [];
    list.push(present(row.tag));
    grouped.set(row.entityId, list);
  }
  return grouped;
}

export async function leadIdsForTag(tagId: string) {
  const rows = await prisma.tagging.findMany({
    where: { tagId, entityType: "Lead" },
    select: { entityId: true },
  });
  return rows.map((row) => row.entityId);
}
