import { beforeEach, describe, expect, it, vi } from "vitest";

const { findMany, findFirst, count, update, updateMany, create, createMany, userFindMany } = vi.hoisted(() => ({
  findMany: vi.fn(),
  findFirst: vi.fn(),
  count: vi.fn(),
  update: vi.fn(),
  updateMany: vi.fn(),
  create: vi.fn(),
  createMany: vi.fn(),
  userFindMany: vi.fn(),
}));

vi.mock("@/lib/prisma.js", () => ({
  prisma: {
    notification: { findMany, findFirst, count, update, updateMany, create, createMany },
    user: { findMany: userFindMany },
  },
}));

import { prisma } from "@/lib/prisma.js";
import {
  createNotification,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  notifyExpensePending,
  notifyTaskAssigned,
} from "./notifications.js";

const row = (over: Partial<Record<string, unknown>> = {}) => ({
  id: "n1",
  title: "Task assigned",
  body: null,
  href: "/crm/tasks",
  readAt: null,
  createdAt: new Date("2026-11-26T10:00:00.000Z"),
  ...over,
});

describe("notifications", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists only the caller's rows, newest first, with an unread count", async () => {
    findMany.mockResolvedValue([row()]);
    count.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
    const list = await listNotifications("u1", { page: 2, limit: 10 });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "u1" }, skip: 10, take: 10, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
    );
    expect(count).toHaveBeenNthCalledWith(2, { where: { userId: "u1", readAt: null } });
    expect(list).toMatchObject({ page: 2, limit: 10, total: 1, unreadCount: 1 });
    expect(list.items[0]).toMatchObject({ id: "n1", readAt: null, createdAt: "2026-11-26T10:00:00.000Z" });
  });

  it("filters to unread when asked", async () => {
    findMany.mockResolvedValue([]);
    count.mockResolvedValue(0);
    await listNotifications("u1", { page: 1, limit: 20, unread: true });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: "u1", readAt: null } }));
  });

  it("marks the caller's own row read", async () => {
    findFirst.mockResolvedValue(row());
    update.mockResolvedValue(row({ readAt: new Date("2026-11-26T11:00:00.000Z") }));
    const view = await markNotificationRead("u1", "n1");
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "n1", userId: "u1" } }));
    expect(view.readAt).toBe("2026-11-26T11:00:00.000Z");
  });

  it("returns 404 for another user's notification and changes nothing", async () => {
    findFirst.mockResolvedValue(null);
    await expect(markNotificationRead("u2", "n1")).rejects.toMatchObject({ statusCode: 404, code: "NOT_FOUND" });
    expect(update).not.toHaveBeenCalled();
  });

  it("keeps the original read time when marked twice", async () => {
    findFirst.mockResolvedValue(row({ readAt: new Date("2026-11-20T00:00:00.000Z") }));
    const view = await markNotificationRead("u1", "n1");
    expect(update).not.toHaveBeenCalled();
    expect(view.readAt).toBe("2026-11-20T00:00:00.000Z");
  });

  it("mark all read touches only the caller's unread rows", async () => {
    updateMany.mockResolvedValue({ count: 3 });
    await expect(markAllNotificationsRead("u1")).resolves.toEqual({ updated: 3 });
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: "u1", readAt: null } }));
  });

  it("creates a notification and rejects off-site links", async () => {
    create.mockResolvedValue({ id: "n9" });
    await createNotification(prisma, { userId: "u1", title: "  Hi  ", body: " ", href: "/crm/tasks" });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ data: { userId: "u1", title: "Hi", body: null, href: "/crm/tasks" } }),
    );
    await expect(createNotification(prisma, { userId: "u1", title: "x", href: "https://evil.test" })).rejects.toThrow();
    await expect(createNotification(prisma, { userId: "u1", title: "x", href: "//evil.test" })).rejects.toThrow();
  });

  it("notifies the new task owner once", async () => {
    create.mockResolvedValue({ id: "n1" });
    await notifyTaskAssigned(prisma, { ownerId: "u2", actorId: "u1", title: "Call Ada", dueOn: "2026-11-27" });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { userId: "u2", title: "Task assigned: Call Ada", body: "Due 2026-11-27", href: "/crm/tasks" },
      }),
    );
  });

  it("does not notify when the actor assigns a task to themselves or there is no owner", async () => {
    await expect(
      notifyTaskAssigned(prisma, { ownerId: "u1", actorId: "u1", title: "Mine", dueOn: "2026-11-27" }),
    ).resolves.toBeNull();
    await expect(
      notifyTaskAssigned(prisma, { ownerId: null, actorId: "u1", title: "Nobody", dueOn: "2026-11-27" }),
    ).resolves.toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it("notifies every approver except the expense creator", async () => {
    userFindMany.mockResolvedValue([{ id: "boss-1" }, { id: "boss-2" }]);
    createMany.mockResolvedValue({ count: 2 });
    await notifyExpensePending(prisma, {
      createdById: "boss-3",
      vendorName: "AWS",
      categoryName: "Software",
      amountLabel: "$49.00",
    });
    expect(userFindMany).toHaveBeenCalledWith({
      where: { role: { in: ["SUPER_ADMIN"] }, id: { not: "boss-3" } },
      select: { id: true },
    });
    expect(createMany).toHaveBeenCalledWith({
      data: ["boss-1", "boss-2"].map((userId) => ({
        userId,
        title: "Expense waiting for approval: AWS",
        body: "Software · $49.00",
        href: "/crm/finance/expenses",
      })),
    });
  });

  it("writes nothing when there is no approver to tell", async () => {
    userFindMany.mockResolvedValue([]);
    await expect(
      notifyExpensePending(prisma, { createdById: null, vendorName: "AWS", categoryName: "Software", amountLabel: "$1.00" }),
    ).resolves.toEqual({ count: 0 });
    expect(createMany).not.toHaveBeenCalled();
  });
});
