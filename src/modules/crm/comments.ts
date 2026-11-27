import type { Role } from "@prisma/client";
import { recordAudit } from "@/lib/audit.js";
import { hasPermission, recordScope, type Permission } from "@/lib/permissions.js";
import { prisma } from "@/lib/prisma.js";
import { AppError } from "@/utils/appError.js";
import { getCompanySettings } from "./company-settings.js";
import { createNotification } from "./notifications.js";

/**
 * Internal comments and @mentions (F-052) on leads, companies, and invoices.
 *
 * Mentions come from the user ids the composer sends, never from parsing "@name" text.
 * A mentioned user must be able to read the record, so a notification never links to a 404.
 * Comments are internal only: nothing here is read by the invoice PDF or the public invoice page.
 */

export const COMMENT_ENTITY_TYPES = ["Lead", "Company", "Invoice"] as const;
export type CommentEntityType = (typeof COMMENT_ENTITY_TYPES)[number];

export const COMMENT_BODY_MAX = 4000;
export const COMMENT_MENTIONS_MAX = 20;

const CRM_ROLES: Role[] = ["STAFF", "ADMIN", "SUPER_ADMIN"];

const READ_PERMISSION: Record<CommentEntityType, Permission> = {
  Lead: "leads:read",
  Company: "companies:read",
  Invoice: "invoices:read",
};

const WRITE_PERMISSION: Record<CommentEntityType, Permission> = {
  Lead: "leads:write",
  Company: "companies:write",
  Invoice: "invoices:write",
};

type Viewer = { userId: string; role: Role };
type Actor = Viewer & { ip?: string | null };

/** The record a comment hangs off, with only the fields the read check and labels need. */
type Parent =
  | { entityType: "Lead"; id: string; ownerId: string | null; label: string; href: string }
  | { entityType: "Company"; id: string; ownerId: string | null; label: string; href: string }
  | {
      entityType: "Invoice";
      id: string;
      createdById: string | null;
      leadOwnerId: string | null;
      label: string;
      href: string;
    };

const NOT_FOUND: Record<CommentEntityType, string> = {
  Lead: "Lead not found",
  Company: "Company not found",
  Invoice: "Invoice not found",
};

async function loadParent(entityType: CommentEntityType, entityId: string): Promise<Parent> {
  if (entityType === "Lead") {
    const lead = await prisma.lead.findUnique({ where: { id: entityId }, select: { id: true, name: true, ownerId: true } });
    if (lead) {
      return {
        entityType,
        id: lead.id,
        ownerId: lead.ownerId,
        label: `lead ${lead.name}`,
        href: `/crm/leads/${encodeURIComponent(lead.id)}`,
      };
    }
  } else if (entityType === "Company") {
    const company = await prisma.company.findUnique({
      where: { id: entityId },
      select: { id: true, name: true, ownerId: true },
    });
    if (company) {
      return {
        entityType,
        id: company.id,
        ownerId: company.ownerId,
        label: `company ${company.name}`,
        href: `/crm/companies?open=${encodeURIComponent(company.id)}`,
      };
    }
  } else {
    const invoice = await prisma.invoice.findUnique({
      where: { id: entityId },
      select: { id: true, number: true, createdById: true, leadId: true },
    });
    if (invoice) {
      const lead = invoice.leadId
        ? await prisma.lead.findUnique({ where: { id: invoice.leadId }, select: { ownerId: true } })
        : null;
      return {
        entityType,
        id: invoice.id,
        createdById: invoice.createdById,
        leadOwnerId: lead?.ownerId ?? null,
        label: invoice.number ? `invoice ${invoice.number}` : "a draft invoice",
        href: `/crm/finance/invoices/${encodeURIComponent(invoice.id)}`,
      };
    }
  }
  throw new AppError(NOT_FOUND[entityType], 404, "NOT_FOUND");
}

/**
 * Reader check for a batch of users against one parent. Mirrors `ownerWhere` for leads and
 * companies (own / team / all) and `assertCanViewInvoice` for invoices.
 */
async function readableBy(parent: Parent, viewers: Viewer[]): Promise<Set<string>> {
  const allowed = new Set<string>();
  const scoped: Viewer[] = [];

  for (const viewer of viewers) {
    if (!hasPermission(viewer.role, READ_PERMISSION[parent.entityType])) continue;
    if (parent.entityType === "Invoice") {
      const financeReader =
        hasPermission(viewer.role, "finance:read") || hasPermission(viewer.role, "finance:write");
      if (financeReader || parent.createdById === viewer.userId || parent.leadOwnerId === viewer.userId) {
        allowed.add(viewer.userId);
      }
      continue;
    }
    if (recordScope(viewer.role) === "all" || parent.ownerId === viewer.userId) {
      allowed.add(viewer.userId);
      continue;
    }
    scoped.push(viewer);
  }

  if (parent.entityType === "Invoice" || !scoped.length || !parent.ownerId) return allowed;

  const settings = await getCompanySettings();
  if (settings.staffRecordScope !== "team") return allowed;

  // Team scope: the owner shares a team with the viewer.
  const ownerTeams = await prisma.teamMember.findMany({
    where: { userId: parent.ownerId },
    select: { teamId: true },
  });
  if (!ownerTeams.length) return allowed;
  const teammates = await prisma.teamMember.findMany({
    where: { teamId: { in: ownerTeams.map((row) => row.teamId) }, userId: { in: scoped.map((v) => v.userId) } },
    select: { userId: true },
  });
  for (const row of teammates) allowed.add(row.userId);
  return allowed;
}

async function assertCanRead(parent: Parent, viewer: Viewer) {
  if (!hasPermission(viewer.role, READ_PERMISSION[parent.entityType])) {
    throw new AppError("Insufficient permissions", 403, "FORBIDDEN");
  }
  const allowed = await readableBy(parent, [viewer]);
  // Same answer as the record's own GET: a staff user outside scope sees 404 for leads and companies.
  if (!allowed.has(viewer.userId)) {
    if (parent.entityType === "Invoice") throw new AppError("Insufficient permissions", 403, "FORBIDDEN");
    throw new AppError(NOT_FOUND[parent.entityType], 404, "NOT_FOUND");
  }
}

function displayName(user: { name: string | null; email: string }) {
  return user.name?.trim() || user.email;
}

const commentSelect = {
  id: true,
  entityType: true,
  entityId: true,
  body: true,
  createdAt: true,
  author: { select: { id: true, name: true, email: true } },
  mentions: { select: { user: { select: { id: true, name: true, email: true } } } },
} as const;

type CommentRow = {
  id: string;
  entityType: string;
  entityId: string;
  body: string;
  createdAt: Date;
  author: { id: string; name: string | null; email: string } | null;
  mentions: Array<{ user: { id: string; name: string | null; email: string } }>;
};

export type CommentView = {
  id: string;
  entityType: CommentEntityType;
  entityId: string;
  body: string;
  createdAt: string;
  author: { id: string; name: string } | null;
  mentions: Array<{ id: string; name: string }>;
};

function present(row: CommentRow): CommentView {
  return {
    id: row.id,
    entityType: row.entityType as CommentEntityType,
    entityId: row.entityId,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    author: row.author ? { id: row.author.id, name: displayName(row.author) } : null,
    mentions: row.mentions.map(({ user }) => ({ id: user.id, name: displayName(user) })),
  };
}

export async function listComments(
  query: { entityType: CommentEntityType; entityId: string },
  viewer: Viewer,
): Promise<{ comments: CommentView[]; canPost: boolean }> {
  const parent = await loadParent(query.entityType, query.entityId);
  await assertCanRead(parent, viewer);
  const rows = await prisma.comment.findMany({
    where: { entityType: query.entityType, entityId: query.entityId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 200,
    select: commentSelect,
  });
  return {
    comments: rows.map(present),
    canPost: hasPermission(viewer.role, WRITE_PERMISSION[query.entityType]),
  };
}

/** CRM users other than the viewer who can read the record, for the @mention picker. */
export async function listMentionable(
  query: { entityType: CommentEntityType; entityId: string },
  viewer: Viewer,
): Promise<{ users: Array<{ id: string; name: string }> }> {
  const parent = await loadParent(query.entityType, query.entityId);
  await assertCanRead(parent, viewer);
  const candidates = await prisma.user.findMany({
    where: { role: { in: CRM_ROLES }, id: { not: viewer.userId } },
    select: { id: true, role: true, name: true, email: true },
    orderBy: [{ name: "asc" }, { email: "asc" }],
  });
  const allowed = await readableBy(
    parent,
    candidates.map((user) => ({ userId: user.id, role: user.role })),
  );
  return {
    users: candidates.filter((user) => allowed.has(user.id)).map((user) => ({ id: user.id, name: displayName(user) })),
  };
}

function excerpt(text: string, max = 140) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export async function createComment(
  input: { entityType: CommentEntityType; entityId: string; body: string; mentionUserIds?: string[] },
  actor: Actor,
): Promise<CommentView> {
  const parent = await loadParent(input.entityType, input.entityId);
  await assertCanRead(parent, actor);
  if (!hasPermission(actor.role, WRITE_PERMISSION[input.entityType])) {
    throw new AppError("You can read this thread but not post to it", 403, "FORBIDDEN");
  }

  const body = input.body.trim();
  const mentionIds = [...new Set(input.mentionUserIds ?? [])].filter((id) => id !== actor.userId);

  const mentioned = mentionIds.length
    ? await prisma.user.findMany({
        where: { id: { in: mentionIds }, role: { in: CRM_ROLES } },
        select: { id: true, role: true, name: true, email: true },
      })
    : [];
  if (mentioned.length !== mentionIds.length) {
    throw new AppError("A mentioned user does not exist or cannot use the CRM", 400, "VALIDATION_ERROR");
  }
  const readers = await readableBy(
    parent,
    mentioned.map((user) => ({ userId: user.id, role: user.role })),
  );
  const blocked = mentioned.filter((user) => !readers.has(user.id));
  if (blocked.length) {
    throw new AppError(
      `${blocked.map(displayName).join(", ")} cannot see this ${input.entityType.toLowerCase()}, so they cannot be mentioned`,
      400,
      "VALIDATION_ERROR",
    );
  }

  const author = await prisma.user.findUnique({ where: { id: actor.userId }, select: { name: true, email: true } });
  const authorName = author ? displayName(author) : "Someone";

  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.comment.create({
      data: {
        entityType: input.entityType,
        entityId: input.entityId,
        body,
        authorId: actor.userId,
        mentions: { create: mentioned.map((user) => ({ userId: user.id })) },
      },
      select: commentSelect,
    });
    for (const user of mentioned) {
      await createNotification(tx, {
        userId: user.id,
        title: `${authorName} mentioned you on ${parent.label}`,
        body: excerpt(body),
        href: parent.href,
      });
    }
    await recordAudit(tx, {
      actorId: actor.userId,
      ip: actor.ip,
      action: "comment.create",
      entityType: "Comment",
      entityId: created.id,
      after: {
        entityType: input.entityType,
        entityId: input.entityId,
        body,
        mentionUserIds: mentioned.map((user) => user.id),
      },
    });
    return created;
  });

  return present(row);
}
