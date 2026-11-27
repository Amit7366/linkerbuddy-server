import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma.js";
import { rolesWithPermission } from "@/lib/permissions.js";
import { AppError } from "@/utils/appError.js";

/**
 * In-app notifications (F-051). Every query is filtered by the caller's own `userId`;
 * there is no way to read or mark another user's row.
 */

export type NotificationView = {
  id: string;
  title: string;
  body: string | null;
  href: string | null;
  readAt: string | null;
  createdAt: string;
};

export type NotificationList = {
  items: NotificationView[];
  page: number;
  limit: number;
  total: number;
  unreadCount: number;
};

type Row = {
  id: string;
  title: string;
  body: string | null;
  href: string | null;
  readAt: Date | null;
  createdAt: Date;
};

const SELECT = { id: true, title: true, body: true, href: true, readAt: true, createdAt: true } as const;

function present(row: Row): NotificationView {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    href: row.href,
    readAt: row.readAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listNotifications(
  userId: string,
  query: { page: number; limit: number; unread?: boolean },
): Promise<NotificationList> {
  const where: Prisma.NotificationWhereInput = { userId, ...(query.unread ? { readAt: null } : {}) };
  const [rows, total, unreadCount] = await Promise.all([
    prisma.notification.findMany({
      where,
      select: SELECT,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.notification.count({ where }),
    prisma.notification.count({ where: { userId, readAt: null } }),
  ]);
  return { items: rows.map(present), page: query.page, limit: query.limit, total, unreadCount };
}

/** Mark one of the caller's notifications read. Another user's id is 404. Already-read rows keep their time. */
export async function markNotificationRead(userId: string, id: string): Promise<NotificationView> {
  const row = await prisma.notification.findFirst({ where: { id, userId }, select: SELECT });
  if (!row) throw new AppError("Notification not found", 404, "NOT_FOUND");
  if (row.readAt) return present(row);
  const updated = await prisma.notification.update({ where: { id }, data: { readAt: new Date() }, select: SELECT });
  return present(updated);
}

export async function markAllNotificationsRead(userId: string): Promise<{ updated: number }> {
  const result = await prisma.notification.updateMany({ where: { userId, readAt: null }, data: { readAt: new Date() } });
  return { updated: result.count };
}

type Db = Prisma.TransactionClient | typeof prisma;

export type NewNotification = { userId: string; title: string; body?: string | null; href?: string | null };

/**
 * Writer for other modules. Pass the transaction client so the notification rolls back
 * with the change that caused it. `href` must be an in-app path starting with `/`.
 */
export async function createNotification(db: Db, input: NewNotification) {
  const href = input.href?.trim() || null;
  if (href && (!href.startsWith("/") || href.startsWith("//"))) {
    throw new Error(`Notification href must be an in-app path: ${href}`);
  }
  return db.notification.create({
    data: {
      userId: input.userId,
      title: input.title.trim().slice(0, 200),
      body: input.body?.trim().slice(0, 1000) || null,
      href,
    },
    select: { id: true },
  });
}

/**
 * T-083: tell the new owner a task was assigned to them. Nothing is written when there is
 * no owner or the actor assigned the task to themselves.
 */
export async function notifyTaskAssigned(
  db: Db,
  input: { ownerId: string | null | undefined; actorId: string | null | undefined; title: string; dueOn: string },
) {
  if (!input.ownerId || input.ownerId === input.actorId) return null;
  return createNotification(db, {
    userId: input.ownerId,
    title: `Task assigned: ${input.title}`,
    body: `Due ${input.dueOn}`,
    href: "/crm/tasks",
  });
}

/**
 * T-083: tell every user who can approve expenses that one is waiting. The creator is
 * skipped because they cannot approve their own expense (F-041).
 */
export async function notifyExpensePending(
  db: Db,
  input: { createdById: string | null | undefined; vendorName: string; categoryName: string; amountLabel: string },
) {
  const approvers = await db.user.findMany({
    where: {
      role: { in: rolesWithPermission("finance:approve") },
      ...(input.createdById ? { id: { not: input.createdById } } : {}),
    },
    select: { id: true },
  });
  if (!approvers.length) return { count: 0 };
  return db.notification.createMany({
    data: approvers.map((user) => ({
      userId: user.id,
      title: `Expense waiting for approval: ${input.vendorName}`.slice(0, 200),
      body: `${input.categoryName} · ${input.amountLabel}`,
      href: "/crm/finance/expenses",
    })),
  });
}
