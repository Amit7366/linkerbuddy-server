import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    ticket: { create: vi.fn(), update: vi.fn() },
    ticketMessage: { create: vi.fn() },
  };
  return {
    tx,
    ticketFindFirst: vi.fn(),
    ticketFindUnique: vi.fn(),
    teamMember: vi.fn(),
    userFindUnique: vi.fn(),
    allocateNumber: vi.fn(),
    recordAudit: vi.fn(),
    createNotification: vi.fn(),
  };
});

vi.mock("@/lib/prisma.js", () => ({
  prisma: {
    $transaction: vi.fn(async (fn: (client: typeof m.tx) => unknown) => fn(m.tx)),
    ticket: { findFirst: m.ticketFindFirst, findUniqueOrThrow: m.ticketFindUnique },
    teamMember: { findMany: m.teamMember },
    user: { findUnique: m.userFindUnique },
  },
}));
vi.mock("@/lib/document-sequence.js", () => ({ allocateNumber: m.allocateNumber }));
vi.mock("@/lib/audit.js", () => ({ recordAudit: m.recordAudit }));
vi.mock("./notifications.js", () => ({ createNotification: m.createNotification }));

import {
  addTicketMessage,
  assertTicketTransition,
  clientThread,
  createTicket,
  nextTicketStatus,
  slaDueFrom,
  ticketScopeWhere,
  updateTicket,
} from "./tickets.js";

const admin = { userId: "boss", scope: "all" as const };
const staff = { userId: "u1", scope: "own" as const };
const actor = { actorId: "u1", ip: "127.0.0.1" };

function detail(over: Record<string, unknown> = {}) {
  return {
    id: "t1",
    number: "TKT-2026-001",
    subject: "Link removed",
    priority: "MEDIUM",
    status: "OPEN",
    company: null,
    contact: null,
    assignee: null,
    createdBy: { id: "u1", name: "Ana", email: "ana@example.test" },
    slaDueAt: null,
    resolvedAt: null,
    closedAt: null,
    createdAt: new Date("2026-11-27T00:00:00Z"),
    updatedAt: new Date("2026-11-27T00:00:00Z"),
    _count: { messages: 0 },
    messages: [],
    ...over,
  };
}

describe("ticket status order", () => {
  it("moves only forward one step along Open, Pending, Resolved, Closed", () => {
    expect(nextTicketStatus("OPEN")).toBe("PENDING");
    expect(nextTicketStatus("PENDING")).toBe("RESOLVED");
    expect(nextTicketStatus("RESOLVED")).toBe("CLOSED");
    expect(nextTicketStatus("CLOSED")).toBeNull();
    expect(() => assertTicketTransition("OPEN", "PENDING")).not.toThrow();
    expect(() => assertTicketTransition("PENDING", "PENDING")).not.toThrow();
  });

  it.each([
    ["OPEN", "RESOLVED"],
    ["OPEN", "CLOSED"],
    ["PENDING", "OPEN"],
    ["RESOLVED", "PENDING"],
    ["CLOSED", "OPEN"],
  ] as const)("refuses %s → %s", (from, to) => {
    expect(() => assertTicketTransition(from, to)).toThrow(expect.objectContaining({ statusCode: 409 }));
  });
});

describe("client thread", () => {
  it("drops internal notes and the flag itself", () => {
    const thread = clientThread([
      { id: "1", body: "Hi, my link is gone", internal: false },
      { id: "2", body: "Publisher says it was a mistake", internal: true },
      { id: "3", body: "We are restoring it", internal: false },
    ]);
    expect(thread).toEqual([
      { id: "1", body: "Hi, my link is gone" },
      { id: "3", body: "We are restoring it" },
    ]);
  });
});

describe("ticket scope", () => {
  it("lets staff see tickets they created or are assigned, and admins see all", async () => {
    expect(await ticketScopeWhere(admin)).toEqual({});
    expect(await ticketScopeWhere(staff)).toEqual({
      OR: [{ assigneeId: { in: ["u1"] } }, { createdById: { in: ["u1"] } }],
    });
  });

  it("hides another person's ticket from staff", async () => {
    m.ticketFindFirst.mockResolvedValue(null);
    await expect(addTicketMessage("t9", { body: "hi", internal: false }, actor, staff)).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(m.tx.ticketMessage.create).not.toHaveBeenCalled();
  });
});

describe("tickets", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.ticketFindFirst.mockResolvedValue({ id: "t1" });
    m.ticketFindUnique.mockResolvedValue(detail());
    m.allocateNumber.mockResolvedValue("TKT-2026-001");
    m.tx.ticket.create.mockResolvedValue({ id: "t1", number: "TKT-2026-001", subject: "Link removed" });
  });

  it("numbers a new ticket, sets the SLA from priority, and notifies the assignee", async () => {
    m.userFindUnique.mockResolvedValue({ role: "STAFF" });
    const before = Date.now();
    await createTicket(
      { subject: "Link removed", priority: "URGENT", assigneeId: "u2", body: "Please check", internal: false },
      actor,
    );
    const data = m.tx.ticket.create.mock.calls[0]![0].data;
    expect(data).toMatchObject({ number: "TKT-2026-001", priority: "URGENT", createdById: "u1", assigneeId: "u2" });
    expect(data.slaDueAt.getTime() - before).toBeGreaterThanOrEqual(4 * 3600 * 1000 - 1000);
    expect(data.slaDueAt.getTime() - before).toBeLessThanOrEqual(4 * 3600 * 1000 + 1000);
    expect(data.messages.create).toEqual({ body: "Please check", internal: false, authorId: "u1" });
    expect(m.createNotification).toHaveBeenCalledWith(m.tx, expect.objectContaining({ userId: "u2" }));
    expect(m.recordAudit).toHaveBeenCalledWith(m.tx, expect.objectContaining({ action: "ticket.create" }));
  });

  it("refuses an assignee who cannot work tickets", async () => {
    m.userFindUnique.mockResolvedValue({ role: "CUSTOMER" });
    await expect(createTicket({ subject: "x", priority: "LOW", assigneeId: "c1", internal: false }, actor)).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(m.tx.ticket.create).not.toHaveBeenCalled();
  });

  it("refuses a status jump and changes nothing", async () => {
    m.tx.$queryRaw.mockResolvedValue([
      { status: "OPEN", priority: "MEDIUM", assigneeId: null, createdAt: new Date(), number: "TKT-2026-001", subject: "x" },
    ]);
    await expect(updateTicket("t1", { status: "RESOLVED" }, actor, admin)).rejects.toMatchObject({ statusCode: 409 });
    expect(m.tx.ticket.update).not.toHaveBeenCalled();
  });

  it("stamps resolvedAt and audits the move", async () => {
    m.tx.$queryRaw.mockResolvedValue([
      { status: "PENDING", priority: "MEDIUM", assigneeId: null, createdAt: new Date(), number: "TKT-2026-001", subject: "x" },
    ]);
    await updateTicket("t1", { status: "RESOLVED" }, actor, admin);
    expect(m.tx.ticket.update).toHaveBeenCalledWith({
      where: { id: "t1" },
      data: expect.objectContaining({ status: "RESOLVED", resolvedAt: expect.any(Date) }),
    });
    expect(m.recordAudit).toHaveBeenCalledWith(m.tx, expect.objectContaining({ action: "ticket.status" }));
  });

  it("resets the SLA from the open time when the priority changes", async () => {
    const opened = new Date("2026-11-27T00:00:00Z");
    m.tx.$queryRaw.mockResolvedValue([
      { status: "OPEN", priority: "LOW", assigneeId: null, createdAt: opened, number: "TKT-2026-001", subject: "x" },
    ]);
    await updateTicket("t1", { priority: "HIGH" }, actor, admin);
    expect(m.tx.ticket.update.mock.calls[0]![0].data.slaDueAt).toEqual(slaDueFrom("HIGH", opened));
  });

  it("does not edit or take messages on a closed ticket", async () => {
    m.tx.$queryRaw.mockResolvedValue([
      { status: "CLOSED", priority: "LOW", assigneeId: null, createdAt: new Date(), number: "TKT-2026-001", subject: "x" },
    ]);
    await expect(updateTicket("t1", { subject: "New" }, actor, admin)).rejects.toMatchObject({ statusCode: 409 });
    await expect(addTicketMessage("t1", { body: "hello", internal: false }, actor, admin)).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(m.tx.ticket.update).not.toHaveBeenCalled();
    expect(m.tx.ticketMessage.create).not.toHaveBeenCalled();
  });

  it("stores an internal note with its flag", async () => {
    m.tx.$queryRaw.mockResolvedValue([{ status: "OPEN" }]);
    m.tx.ticketMessage.create.mockResolvedValue({
      id: "m1",
      body: "Call the publisher",
      internal: true,
      author: { id: "u1", name: "Ana", email: "ana@example.test" },
      createdAt: new Date(),
    });
    const message = await addTicketMessage("t1", { body: "Call the publisher", internal: true }, actor, admin);
    expect(m.tx.ticketMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: { ticketId: "t1", body: "Call the publisher", internal: true, authorId: "u1" } }),
    );
    expect(message).toMatchObject({ internal: true, author: { name: "Ana" } });
  });
});
