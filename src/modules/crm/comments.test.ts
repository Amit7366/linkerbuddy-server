import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  leadFindUnique,
  companyFindUnique,
  invoiceFindUnique,
  userFindMany,
  userFindUnique,
  teamMemberFindMany,
  commentFindMany,
  commentCreate,
  transaction,
  createNotification,
  recordAudit,
  getCompanySettings,
} = vi.hoisted(() => ({
  leadFindUnique: vi.fn(),
  companyFindUnique: vi.fn(),
  invoiceFindUnique: vi.fn(),
  userFindMany: vi.fn(),
  userFindUnique: vi.fn(),
  teamMemberFindMany: vi.fn(),
  commentFindMany: vi.fn(),
  commentCreate: vi.fn(),
  transaction: vi.fn(),
  createNotification: vi.fn(),
  recordAudit: vi.fn(),
  getCompanySettings: vi.fn(),
}));

vi.mock("@/lib/prisma.js", () => ({
  prisma: {
    lead: { findUnique: leadFindUnique },
    company: { findUnique: companyFindUnique },
    invoice: { findUnique: invoiceFindUnique },
    user: { findMany: userFindMany, findUnique: userFindUnique },
    teamMember: { findMany: teamMemberFindMany },
    comment: { findMany: commentFindMany },
    $transaction: transaction,
  },
}));
vi.mock("./notifications.js", () => ({ createNotification }));
vi.mock("@/lib/audit.js", () => ({ recordAudit }));
vi.mock("./company-settings.js", () => ({ getCompanySettings }));

import { createComment, listComments, listMentionable } from "./comments.js";

const SUPER = { userId: "boss", role: "SUPER_ADMIN" as const };
const STAFF = { userId: "staff-1", role: "STAFF" as const };

function commentRow(mentions: Array<{ id: string; name: string }> = []) {
  return {
    id: "c1",
    entityType: "Lead",
    entityId: "lead-1",
    body: "Can you call them?",
    createdAt: new Date("2026-11-26T10:00:00.000Z"),
    author: { id: "boss", name: "Boss", email: "boss@example.test" },
    mentions: mentions.map((user) => ({ user: { id: user.id, name: user.name, email: `${user.id}@example.test` } })),
  };
}

describe("comments", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getCompanySettings.mockResolvedValue({ staffRecordScope: "own" });
    leadFindUnique.mockResolvedValue({ id: "lead-1", name: "Northline", ownerId: "staff-1" });
    userFindUnique.mockResolvedValue({ name: "Boss", email: "boss@example.test" });
    transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ comment: { create: commentCreate } }),
    );
  });

  it("mentioning a teammate stores the mention and notifies them once", async () => {
    userFindMany.mockResolvedValue([{ id: "staff-1", role: "STAFF", name: "Sam", email: "sam@example.test" }]);
    commentCreate.mockResolvedValue(commentRow([{ id: "staff-1", name: "Sam" }]));

    const view = await createComment(
      { entityType: "Lead", entityId: "lead-1", body: "@Sam can you call them?", mentionUserIds: ["staff-1", "staff-1"] },
      SUPER,
    );

    expect(commentCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ mentions: { create: [{ userId: "staff-1" }] }, authorId: "boss" }),
      }),
    );
    expect(createNotification).toHaveBeenCalledTimes(1);
    expect(createNotification).toHaveBeenCalledWith(expect.anything(), {
      userId: "staff-1",
      title: "Boss mentioned you on lead Northline",
      body: "@Sam can you call them?",
      href: "/crm/leads/lead-1",
    });
    expect(recordAudit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "comment.create" }));
    expect(view.mentions).toEqual([{ id: "staff-1", name: "Sam" }]);
  });

  it("does not notify the author when they mention themselves", async () => {
    commentCreate.mockResolvedValue(commentRow());
    await createComment({ entityType: "Lead", entityId: "lead-1", body: "note to self", mentionUserIds: ["boss"] }, SUPER);
    expect(userFindMany).not.toHaveBeenCalled();
    expect(createNotification).not.toHaveBeenCalled();
  });

  it("rejects a mention of someone who cannot see the record", async () => {
    userFindMany.mockResolvedValue([{ id: "staff-2", role: "STAFF", name: "Other", email: "o@example.test" }]);
    await expect(
      createComment({ entityType: "Lead", entityId: "lead-1", body: "hi", mentionUserIds: ["staff-2"] }, SUPER),
    ).rejects.toMatchObject({ statusCode: 400, message: "Other cannot see this lead, so they cannot be mentioned" });
    expect(transaction).not.toHaveBeenCalled();
  });

  it("rejects an unknown or customer user id", async () => {
    userFindMany.mockResolvedValue([]);
    await expect(
      createComment({ entityType: "Lead", entityId: "lead-1", body: "hi", mentionUserIds: ["customer-1"] }, SUPER),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it("allows a teammate mention when staff scope is team", async () => {
    getCompanySettings.mockResolvedValue({ staffRecordScope: "team" });
    userFindMany.mockResolvedValue([{ id: "staff-2", role: "STAFF", name: "Teammate", email: "t@example.test" }]);
    teamMemberFindMany
      .mockResolvedValueOnce([{ teamId: "team-a" }])
      .mockResolvedValueOnce([{ userId: "staff-2" }]);
    commentCreate.mockResolvedValue(commentRow([{ id: "staff-2", name: "Teammate" }]));
    await createComment({ entityType: "Lead", entityId: "lead-1", body: "hi", mentionUserIds: ["staff-2"] }, SUPER);
    expect(createNotification).toHaveBeenCalledTimes(1);
  });

  it("gives staff a 404 on a lead they do not own", async () => {
    leadFindUnique.mockResolvedValue({ id: "lead-1", name: "Northline", ownerId: "someone-else" });
    await expect(listComments({ entityType: "Lead", entityId: "lead-1" }, STAFF)).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("lets staff read their own lead's invoice thread but not post to it", async () => {
    invoiceFindUnique.mockResolvedValue({ id: "inv-1", number: "INV-1", createdById: "boss", leadId: "lead-1" });
    commentFindMany.mockResolvedValue([]);
    await expect(listComments({ entityType: "Invoice", entityId: "inv-1" }, STAFF)).resolves.toEqual({
      comments: [],
      canPost: false,
    });
    await expect(
      createComment({ entityType: "Invoice", entityId: "inv-1", body: "hi" }, STAFF),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it("returns 404 when the parent record does not exist", async () => {
    companyFindUnique.mockResolvedValue(null);
    await expect(listComments({ entityType: "Company", entityId: "nope" }, SUPER)).rejects.toMatchObject({
      statusCode: 404,
      message: "Company not found",
    });
  });

  it("lists only mentionable users who can read the record", async () => {
    userFindMany.mockResolvedValue([
      { id: "admin-1", role: "ADMIN", name: "Ada", email: "ada@example.test" },
      { id: "staff-1", role: "STAFF", name: "Sam", email: "sam@example.test" },
      { id: "staff-2", role: "STAFF", name: "Other", email: "o@example.test" },
    ]);
    const result = await listMentionable({ entityType: "Lead", entityId: "lead-1" }, SUPER);
    expect(result.users).toEqual([
      { id: "admin-1", name: "Ada" },
      { id: "staff-1", name: "Sam" },
    ]);
  });
});
