import { Prisma, TicketPriority, TicketStatus } from "@prisma/client";
import { z } from "zod";
import { recordAudit } from "@/lib/audit.js";
import { allocateNumber } from "@/lib/document-sequence.js";
import { hasPermission } from "@/lib/permissions.js";
import { prisma } from "@/lib/prisma.js";
import { AppError } from "@/utils/appError.js";
import { createNotification } from "./notifications.js";
import type { AccessScope } from "./crm.records.js";

/**
 * F-060 / T-095: support tickets with a message thread.
 *
 * - Status only moves forward one step along OPEN → PENDING → RESOLVED → CLOSED. Closed is final.
 * - Staff see tickets they created or are assigned (their team's, when team scope is on); admins see all.
 * - `internal` messages are staff notes. `clientThread` is the only way a client-facing view may
 *   read a thread, and it drops them.
 * - SLA is a due time set from the priority when the ticket is opened, unless one is given.
 */

export const TICKET_STATUS_ORDER = ["OPEN", "PENDING", "RESOLVED", "CLOSED"] as const satisfies readonly TicketStatus[];

/** Hours until the SLA due time, by priority. */
export const SLA_HOURS: Record<TicketPriority, number> = { URGENT: 4, HIGH: 24, MEDIUM: 72, LOW: 168 };

export function slaDueFrom(priority: TicketPriority, from: Date) {
  return new Date(from.getTime() + SLA_HOURS[priority] * 60 * 60 * 1000);
}

/** The one status a ticket may move to next, or null once it is closed. */
export function nextTicketStatus(status: TicketStatus): TicketStatus | null {
  const index = TICKET_STATUS_ORDER.indexOf(status as (typeof TICKET_STATUS_ORDER)[number]);
  return TICKET_STATUS_ORDER[index + 1] ?? null;
}

export function assertTicketTransition(from: TicketStatus, to: TicketStatus) {
  if (from === to) return;
  const next = nextTicketStatus(from);
  if (to !== next) {
    const label = (status: TicketStatus) => status.charAt(0) + status.slice(1).toLowerCase();
    const article = from === "OPEN" ? "An" : "A";
    throw new AppError(
      next
        ? `${article} ${from.toLowerCase()} ticket can only move to ${label(next)}.`
        : "A closed ticket cannot change status.",
      409,
      "INVALID_TRANSITION",
    );
  }
}

const id = z.string().min(1).max(64);
const optionalId = id.nullable().optional();

export const createTicketSchema = z
  .object({
    subject: z.string().trim().min(1, "Add a subject").max(200),
    priority: z.nativeEnum(TicketPriority).default("MEDIUM"),
    companyId: optionalId,
    contactId: optionalId,
    assigneeId: optionalId,
    slaDueAt: z.coerce.date().nullable().optional(),
    /** The first message of the thread, usually what the client asked. */
    body: z.string().trim().min(1).max(10_000).optional(),
    internal: z.boolean().default(false),
  })
  .strict();

export const updateTicketSchema = z
  .object({
    subject: z.string().trim().min(1, "Add a subject").max(200).optional(),
    priority: z.nativeEnum(TicketPriority).optional(),
    status: z.nativeEnum(TicketStatus).optional(),
    companyId: optionalId,
    contactId: optionalId,
    assigneeId: optionalId,
    slaDueAt: z.coerce.date().nullable().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "Nothing to update");

export const createTicketMessageSchema = z
  .object({
    body: z.string().trim().min(1, "Write a message").max(10_000),
    internal: z.boolean().default(false),
  })
  .strict();

export const listTicketsQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  status: z.nativeEnum(TicketStatus).optional(),
  priority: z.nativeEnum(TicketPriority).optional(),
  assigneeId: z.string().min(1).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

type CreateTicket = z.infer<typeof createTicketSchema>;
type UpdateTicket = z.infer<typeof updateTicketSchema>;
type ListTickets = z.infer<typeof listTicketsQuerySchema>;
type Actor = { actorId: string | null; ip?: string | null };

/** Who may see a ticket under the caller's record scope. */
export async function ticketScopeWhere(access: AccessScope): Promise<Prisma.TicketWhereInput> {
  if (access.scope === "all") return {};
  let userIds = [access.userId];
  if (access.scope === "team") {
    const shared = await prisma.teamMember.findMany({
      where: { team: { members: { some: { userId: access.userId } } } },
      select: { userId: true },
    });
    userIds = [...new Set([access.userId, ...shared.map((member) => member.userId)])];
  }
  return { OR: [{ assigneeId: { in: userIds } }, { createdById: { in: userIds } }] };
}

const person = { select: { id: true, name: true, email: true } } as const;
const listInclude = {
  company: { select: { id: true, name: true } },
  contact: { select: { id: true, name: true } },
  assignee: person,
  _count: { select: { messages: true } },
} satisfies Prisma.TicketInclude;
const detailInclude = {
  ...listInclude,
  createdBy: person,
  messages: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], include: { author: person } },
} satisfies Prisma.TicketInclude;

type ListRow = Prisma.TicketGetPayload<{ include: typeof listInclude }>;
type DetailRow = Prisma.TicketGetPayload<{ include: typeof detailInclude }>;
type MessageRow = DetailRow["messages"][number];

const personView = (user: { id: string; name: string | null; email: string } | null) =>
  user ? { id: user.id, name: user.name?.trim() || user.email } : null;

function presentSummary(row: ListRow) {
  return {
    id: row.id,
    number: row.number,
    subject: row.subject,
    priority: row.priority,
    status: row.status,
    nextStatus: nextTicketStatus(row.status),
    company: row.company,
    contact: row.contact,
    assignee: personView(row.assignee),
    slaDueAt: row.slaDueAt?.toISOString() ?? null,
    overdue: Boolean(row.slaDueAt && row.slaDueAt < new Date() && (row.status === "OPEN" || row.status === "PENDING")),
    messageCount: row._count.messages,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    closedAt: row.closedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function presentMessage(message: MessageRow) {
  return {
    id: message.id,
    body: message.body,
    internal: message.internal,
    author: personView(message.author),
    createdAt: message.createdAt.toISOString(),
  };
}

/** Staff view: the whole thread, internal notes included and flagged. */
function presentDetail(row: DetailRow) {
  return { ...presentSummary(row), createdBy: personView(row.createdBy), messages: row.messages.map(presentMessage) };
}

/**
 * The thread as a client may see it. Any future client-facing view must read messages through
 * this, never from the raw rows, so internal notes cannot leak.
 */
export function clientThread<T extends { internal: boolean }>(messages: T[]): Omit<T, "internal">[] {
  return messages.filter((message) => !message.internal).map(({ internal: _internal, ...rest }) => rest);
}

async function findVisible(id: string, access: AccessScope) {
  const row = await prisma.ticket.findFirst({ where: { id, ...(await ticketScopeWhere(access)) }, select: { id: true } });
  if (!row) throw new AppError("Ticket not found", 404, "NOT_FOUND");
  return row;
}

async function assertLinks(input: { companyId?: string | null; contactId?: string | null; assigneeId?: string | null }) {
  if (input.companyId) {
    const company = await prisma.company.findFirst({ where: { id: input.companyId, deletedAt: null }, select: { id: true } });
    if (!company) throw new AppError("Company not found", 400, "VALIDATION_ERROR");
  }
  if (input.contactId) {
    const contact = await prisma.contact.findFirst({ where: { id: input.contactId, deletedAt: null }, select: { id: true } });
    if (!contact) throw new AppError("Contact not found", 400, "VALIDATION_ERROR");
  }
  if (input.assigneeId) {
    const user = await prisma.user.findUnique({ where: { id: input.assigneeId }, select: { role: true } });
    if (!user || !hasPermission(user.role, "tickets:write")) {
      throw new AppError("Assign the ticket to someone who works tickets", 400, "VALIDATION_ERROR");
    }
  }
}

async function notifyAssignee(
  tx: Prisma.TransactionClient,
  ticket: { id: string; number: string; subject: string },
  assigneeId: string | null | undefined,
  actorId: string | null,
) {
  if (!assigneeId || assigneeId === actorId) return;
  await createNotification(tx, {
    userId: assigneeId,
    title: `Ticket assigned: ${ticket.number}`,
    body: ticket.subject,
    href: `/crm/support?open=${encodeURIComponent(ticket.id)}`,
  });
}

export async function listTickets(query: ListTickets, access: AccessScope) {
  const q = query.q?.trim();
  const where: Prisma.TicketWhereInput = {
    AND: [
      await ticketScopeWhere(access),
      query.status ? { status: query.status } : {},
      query.priority ? { priority: query.priority } : {},
      query.assigneeId ? { assigneeId: query.assigneeId } : {},
      q
        ? {
            OR: [
              { number: { contains: q, mode: "insensitive" } },
              { subject: { contains: q, mode: "insensitive" } },
              { company: { name: { contains: q, mode: "insensitive" } } },
            ],
          }
        : {},
    ],
  };
  const [rows, total] = await Promise.all([
    prisma.ticket.findMany({
      where,
      include: listInclude,
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.ticket.count({ where }),
  ]);
  return { items: rows.map(presentSummary), page: query.page, limit: query.limit, total };
}

export async function getTicket(id: string, access: AccessScope) {
  await findVisible(id, access);
  const row = await prisma.ticket.findUniqueOrThrow({ where: { id }, include: detailInclude });
  return presentDetail(row);
}

export async function createTicket(input: CreateTicket, actor: Actor) {
  await assertLinks(input);
  const now = new Date();
  const created = await prisma.$transaction(async (tx) => {
    const number = await allocateNumber(tx, "ticket");
    const ticket = await tx.ticket.create({
      data: {
        number,
        subject: input.subject,
        priority: input.priority,
        companyId: input.companyId ?? null,
        contactId: input.contactId ?? null,
        assigneeId: input.assigneeId ?? null,
        createdById: actor.actorId,
        slaDueAt: input.slaDueAt === undefined ? slaDueFrom(input.priority, now) : input.slaDueAt,
        ...(input.body
          ? { messages: { create: { body: input.body, internal: input.internal, authorId: actor.actorId } } }
          : {}),
      },
      select: { id: true, number: true, subject: true },
    });
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "ticket.create",
      entityType: "Ticket",
      entityId: ticket.id,
      after: { number, priority: input.priority, assigneeId: input.assigneeId ?? null },
    });
    await notifyAssignee(tx, ticket, input.assigneeId, actor.actorId);
    return ticket;
  });
  const row = await prisma.ticket.findUniqueOrThrow({ where: { id: created.id }, include: detailInclude });
  return presentDetail(row);
}

export async function updateTicket(id: string, input: UpdateTicket, actor: Actor, access: AccessScope) {
  await findVisible(id, access);
  await assertLinks(input);
  await prisma.$transaction(async (tx) => {
    // Lock the row so two people cannot both move it from the same status.
    const [current] = await tx.$queryRaw<
      { status: TicketStatus; priority: TicketPriority; assigneeId: string | null; createdAt: Date; number: string; subject: string }[]
    >`SELECT "status", "priority", "assigneeId", "createdAt", "number", "subject" FROM "Ticket" WHERE "id" = ${id} FOR UPDATE`;
    if (!current) throw new AppError("Ticket not found", 404, "NOT_FOUND");
    if (input.status) assertTicketTransition(current.status, input.status);

    const data: Prisma.TicketUncheckedUpdateInput = {};
    if (input.subject !== undefined) data.subject = input.subject;
    if (input.companyId !== undefined) data.companyId = input.companyId;
    if (input.contactId !== undefined) data.contactId = input.contactId;
    if (input.assigneeId !== undefined) data.assigneeId = input.assigneeId;
    if (input.priority !== undefined) {
      data.priority = input.priority;
      // A new priority resets the SLA from when the ticket was opened, unless a due time is given.
      if (input.slaDueAt === undefined && input.priority !== current.priority) {
        data.slaDueAt = slaDueFrom(input.priority, current.createdAt);
      }
    }
    if (input.slaDueAt !== undefined) data.slaDueAt = input.slaDueAt;
    const statusChanged = Boolean(input.status && input.status !== current.status);
    if (statusChanged && input.status) {
      data.status = input.status;
      if (input.status === "RESOLVED") data.resolvedAt = new Date();
      if (input.status === "CLOSED") data.closedAt = new Date();
    }
    if (current.status === "CLOSED" && Object.keys(data).length) {
      throw new AppError("A closed ticket cannot be edited.", 409, "TICKET_CLOSED");
    }

    await tx.ticket.update({ where: { id }, data });
    const assigneeChanged = input.assigneeId !== undefined && input.assigneeId !== current.assigneeId;
    if (statusChanged || assigneeChanged || (input.priority && input.priority !== current.priority)) {
      await recordAudit(tx, {
        actorId: actor.actorId,
        ip: actor.ip,
        action: statusChanged ? "ticket.status" : "ticket.update",
        entityType: "Ticket",
        entityId: id,
        before: { status: current.status, priority: current.priority, assigneeId: current.assigneeId },
        after: {
          status: input.status ?? current.status,
          priority: input.priority ?? current.priority,
          assigneeId: input.assigneeId === undefined ? current.assigneeId : input.assigneeId,
        },
      });
    }
    if (assigneeChanged) {
      await notifyAssignee(tx, { id, number: current.number, subject: input.subject ?? current.subject }, input.assigneeId, actor.actorId);
    }
  });
  return getTicket(id, access);
}

export async function addTicketMessage(
  id: string,
  input: z.infer<typeof createTicketMessageSchema>,
  actor: Actor,
  access: AccessScope,
) {
  await findVisible(id, access);
  const message = await prisma.$transaction(async (tx) => {
    const [current] = await tx.$queryRaw<{ status: TicketStatus }[]>`SELECT "status" FROM "Ticket" WHERE "id" = ${id} FOR UPDATE`;
    if (!current) throw new AppError("Ticket not found", 404, "NOT_FOUND");
    if (current.status === "CLOSED") throw new AppError("A closed ticket cannot take new messages.", 409, "TICKET_CLOSED");
    const created = await tx.ticketMessage.create({
      data: { ticketId: id, body: input.body, internal: input.internal, authorId: actor.actorId },
      include: { author: person },
    });
    // Touch the ticket so lists sorted by recent activity show it first.
    await tx.ticket.update({ where: { id }, data: { updatedAt: new Date() } });
    return created;
  });
  return presentMessage(message);
}
