import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    contact: { findMany: vi.fn() },
    campaignMember: { findMany: vi.fn(), createMany: vi.fn(), deleteMany: vi.fn(), count: vi.fn() },
    campaign: { delete: vi.fn() },
  };
  return { tx, queryRaw: vi.fn(), campaignFindUnique: vi.fn(), recordAudit: vi.fn() };
});

vi.mock("@/lib/prisma.js", () => ({
  prisma: {
    $transaction: vi.fn(async (fn: (client: typeof m.tx) => unknown) => fn(m.tx)),
    $queryRaw: m.queryRaw,
    campaign: { findUnique: m.campaignFindUnique },
  },
}));
vi.mock("@/lib/audit.js", () => ({ recordAudit: m.recordAudit }));

import {
  addCampaignMembers,
  addMembersSchema,
  campaignCounts,
  campaignTextErrors,
  deleteCampaign,
  removeCampaignMember,
  sendCampaign,
  updateCampaignSchema,
} from "./campaigns.js";

const actor = { actorId: "boss", ip: "127.0.0.1" };
const campaignRow = {
  id: "c1",
  name: "December offer",
  description: null,
  status: "DRAFT",
  sentAt: null,
  createdAt: new Date("2026-11-27T00:00:00Z"),
  updatedAt: new Date("2026-11-27T00:00:00Z"),
};

beforeEach(() => {
  vi.clearAllMocks();
  m.tx.$queryRaw.mockResolvedValue([{ status: "DRAFT", name: "December offer" }]);
  m.campaignFindUnique.mockResolvedValue(campaignRow);
  m.queryRaw.mockResolvedValue([]);
});

describe("member count", () => {
  it("counts only reachable contacts as members and reports each kind of skip apart", async () => {
    m.queryRaw.mockResolvedValue([
      { campaignId: "c1", reach: "reachable", status: "PENDING", n: 5n },
      { campaignId: "c1", reach: "reachable", status: "SENT", n: 1n },
      { campaignId: "c1", reach: "no_email", status: "PENDING", n: 3n },
      { campaignId: "c1", reach: "unsubscribed", status: "SKIPPED", n: 2n },
      { campaignId: "c1", reach: "trashed", status: "PENDING", n: 1n },
    ]);
    const counts = await campaignCounts(["c1", "c2"]);
    expect(counts.get("c1")).toEqual({
      counts: { members: 6, noEmail: 3, unsubscribed: 2, trashed: 1, skipped: 6, total: 12 },
      progress: { pending: 9, sending: 0, sent: 1, skipped: 2, failed: 0 },
    });
    expect(counts.get("c2")?.counts.total).toBe(0);
  });
});

describe("campaign email", () => {
  it("allows only the campaign tokens", () => {
    expect(campaignTextErrors("body", "Hi {{contact.firstName}} from {{company.name}}")).toEqual([]);
    expect(campaignTextErrors("body", "Hi {{invoice.number}}")).toEqual(["Unknown token in body: {{invoice.number}}"]);
    expect(campaignTextErrors("subject", "Hi {{contact.name}")).toEqual(["The subject has unmatched {{ or }}"]);
    expect(updateCampaignSchema.safeParse({ subject: "{{lead.name}}" }).success).toBe(false);
    expect(updateCampaignSchema.safeParse({ subject: "Hello {{contact.firstName}}", body: "Hi" }).success).toBe(true);
  });
});

describe("adding to the list", () => {
  it("adds each contact once, keeps no-email contacts as skipped, and says what happened", async () => {
    m.tx.contact.findMany.mockResolvedValue([
      { id: "p1", points: [{ id: "e1" }] },
      { id: "p2", points: [] },
      { id: "p3", points: [{ id: "e3" }] },
    ]);
    m.tx.campaignMember.findMany.mockResolvedValue([{ contactId: "p3" }]);

    const { result, campaign } = await addCampaignMembers("c1", addMembersSchema.parse({ contactIds: ["p1", "p2", "p3", "p1", "gone"], companyIds: [] }), actor);

    expect(result).toEqual({ added: 2, addedWithoutEmail: 1, alreadyMembers: 1, notFound: 1 });
    expect(m.tx.campaignMember.createMany).toHaveBeenCalledWith({
      data: [
        { campaignId: "c1", contactId: "p1", addedById: "boss" },
        { campaignId: "c1", contactId: "p2", addedById: "boss" },
      ],
      skipDuplicates: true,
    });
    // Trashed contacts are never added.
    expect(m.tx.contact.findMany.mock.calls[0]![0].where.deletedAt).toBeNull();
    expect(campaign).toMatchObject({ id: "c1", counts: { members: 0 } });
    expect(m.recordAudit).toHaveBeenCalledWith(m.tx, expect.objectContaining({ action: "campaign.members.add" }));
  });

  it("adds a company's contacts", async () => {
    m.tx.contact.findMany.mockResolvedValue([{ id: "p9", points: [] }]);
    m.tx.campaignMember.findMany.mockResolvedValue([]);
    await addCampaignMembers("c1", addMembersSchema.parse({ companyIds: ["co1"] }), actor);
    expect(m.tx.contact.findMany.mock.calls[0]![0].where.OR).toEqual([{ companyId: { in: ["co1"] } }]);
  });

  it("needs something to add", () => {
    expect(addMembersSchema.safeParse({}).success).toBe(false);
    expect(addMembersSchema.safeParse({ contactIds: Array.from({ length: 501 }, (_, i) => `p${i}`) }).success).toBe(false);
  });
});

describe("locked once sent", () => {
  it("refuses to change the list or delete a campaign that is not a draft", async () => {
    m.tx.$queryRaw.mockResolvedValue([{ status: "SENT", name: "Old" }]);
    await expect(addCampaignMembers("c1", addMembersSchema.parse({ contactIds: ["p1"] }), actor)).rejects.toMatchObject({ statusCode: 409 });
    await expect(removeCampaignMember("c1", "p1", actor)).rejects.toMatchObject({ statusCode: 409 });
    await expect(deleteCampaign("c1", actor)).rejects.toMatchObject({ statusCode: 409 });
    await expect(sendCampaign("c1", actor)).rejects.toMatchObject({ statusCode: 409 });
    expect(m.tx.campaignMember.createMany).not.toHaveBeenCalled();
    expect(m.tx.campaign.delete).not.toHaveBeenCalled();
  });

  it("answers 404 for an unknown campaign", async () => {
    m.tx.$queryRaw.mockResolvedValue([]);
    await expect(removeCampaignMember("nope", "p1", actor)).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe("pressing send", () => {
  it("refuses without a subject and message", async () => {
    m.tx.$queryRaw.mockResolvedValueOnce([{ status: "DRAFT", name: "Offer", subject: null, body: null }]);
    await expect(sendCampaign("c1", actor)).rejects.toMatchObject({ statusCode: 400, message: "Write the subject and the email before sending." });
  });
});
