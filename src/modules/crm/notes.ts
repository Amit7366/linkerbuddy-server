import { recordAudit } from "@/lib/audit.js";
import { prisma } from "@/lib/prisma.js";
import { AppError } from "@/utils/appError.js";
import { ownerWhere, type AccessScope } from "./crm.records.js";

export type NoteEntityType = "Lead" | "Contact" | "Company" | "Quote" | "Order";

const noteSelect = {
  id: true,
  entityType: true,
  entityId: true,
  body: true,
  deletedAt: true,
  createdAt: true,
  author: { select: { id: true, name: true, email: true } },
} as const;

const NOTE_ENTITIES = new Set<NoteEntityType>(["Lead", "Contact", "Company", "Quote", "Order"]);

function present(note: {
  id: string;
  entityType: string;
  entityId: string;
  body: string;
  deletedAt: Date | null;
  createdAt: Date;
  author: { id: string; name: string | null; email: string } | null;
}) {
  return {
    id: note.id,
    entityType: note.entityType,
    entityId: note.entityId,
    body: note.body,
    deletedAt: note.deletedAt?.toISOString() ?? null,
    createdAt: note.createdAt.toISOString(),
    author: note.author
      ? { id: note.author.id, name: note.author.name?.trim() || note.author.email }
      : null,
  };
}

export async function assertParent(entityType: NoteEntityType, entityId: string, access?: AccessScope) {
  const owner = await ownerWhere(access);
  if (entityType === "Lead") {
    const lead = await prisma.lead.findFirst({ where: { id: entityId, ...owner }, select: { id: true } });
    if (!lead) throw new AppError("Lead not found", 404, "NOT_FOUND");
    return;
  }
  if (entityType === "Contact") {
    const contact = await prisma.contact.findFirst({ where: { id: entityId, ...owner }, select: { id: true } });
    if (!contact) throw new AppError("Contact not found", 404, "NOT_FOUND");
    return;
  }
  if (entityType === "Company") {
    const company = await prisma.company.findFirst({ where: { id: entityId, ...owner }, select: { id: true } });
    if (!company) throw new AppError("Company not found", 404, "NOT_FOUND");
    return;
  }
  if (entityType === "Quote") {
    const quote = await prisma.crmQuote.findUnique({ where: { id: entityId }, select: { id: true } });
    if (!quote) throw new AppError("Quotation not found", 404, "NOT_FOUND");
    return;
  }
  const order = await prisma.order.findUnique({ where: { id: entityId }, select: { id: true } });
  if (!order) throw new AppError("Order not found", 404, "NOT_FOUND");
}

async function visibleNote(id: string, trashed: boolean, access?: AccessScope) {
  const note = await prisma.note.findFirst({
    where: { id, deletedAt: trashed ? { not: null } : null },
    select: noteSelect,
  });
  if (!note || !NOTE_ENTITIES.has(note.entityType as NoteEntityType)) {
    throw new AppError("Note not found", 404, "NOT_FOUND");
  }
  await assertParent(note.entityType as NoteEntityType, note.entityId, access);
  return note;
}

export async function listNotes(
  query: { entityType: NoteEntityType; entityId: string; trashed?: "1" },
  access?: AccessScope,
) {
  await assertParent(query.entityType, query.entityId, access);
  const notes = await prisma.note.findMany({
    where: {
      entityType: query.entityType,
      entityId: query.entityId,
      deletedAt: query.trashed === "1" ? { not: null } : null,
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 100,
    select: noteSelect,
  });
  return { notes: notes.map(present) };
}

export async function createNote(
  input: { entityType: NoteEntityType; entityId: string; body: string },
  actor: { actorId?: string | null; ip?: string | null },
  access?: AccessScope,
) {
  await assertParent(input.entityType, input.entityId, access);
  const note = await prisma.$transaction(async (tx) => {
    const created = await tx.note.create({
      data: {
        entityType: input.entityType,
        entityId: input.entityId,
        body: input.body.trim(),
        authorId: actor.actorId ?? null,
      },
      select: noteSelect,
    });
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "note.create",
      entityType: "Note",
      entityId: created.id,
      after: { entityType: input.entityType, entityId: input.entityId, body: created.body },
    });
    if (input.entityType === "Lead") {
      await tx.crmActivity.create({
        data: {
          leadId: input.entityId,
          label: "Note added",
          type: "note",
          body: created.body,
          actorId: actor.actorId ?? null,
          metadata: { noteId: created.id },
        },
      });
    }
    return created;
  });
  return present(note);
}

export async function trashNote(id: string, access?: AccessScope) {
  const note = await visibleNote(id, false, access);
  const deletedAt = new Date();
  await prisma.note.update({ where: { id: note.id }, data: { deletedAt } });
  return { id: note.id, deletedAt: deletedAt.toISOString() };
}

export async function restoreNote(id: string, access?: AccessScope) {
  const note = await visibleNote(id, true, access);
  const restored = await prisma.note.update({
    where: { id: note.id },
    data: { deletedAt: null },
    select: noteSelect,
  });
  return present(restored);
}
