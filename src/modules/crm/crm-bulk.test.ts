import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    lead: { findMany: vi.fn(), update: vi.fn() },
    crmActivity: { create: vi.fn() },
  };
  return {
    tx,
    teamMember: vi.fn(),
    transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
    recordAudit: vi.fn(),
    runLeadWonWorkflows: vi.fn(),
  };
});

vi.mock("@/lib/prisma.js", () => ({
  prisma: { $transaction: m.transaction, teamMember: { findMany: m.teamMember } },
}));
vi.mock("@/lib/audit.js", () => ({ recordAudit: m.recordAudit }));
vi.mock("./workflow-runner.js", () => ({ runLeadWonWorkflows: m.runLeadWonWorkflows }));

import { crmRecords } from "./crm.records.js";
import { bulkLeadStageSchema } from "./crm.validation.js";

function lead(id: string, status = "NEW") {
  return { id, name: `Lead ${id}`, status, source: "referral", monthlyBudget: null, ownerId: "u1", companyId: null };
}

const staff = { userId: "u1", scope: "own" as const };
const actor = { actorId: "u1", ip: "127.0.0.1" };

describe("bulk lead stage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.tx.lead.update.mockResolvedValue({});
  });

  it("changes nothing when one id is forbidden", async () => {
    // The caller asked for three leads; record scope only finds two of them.
    m.tx.lead.findMany.mockResolvedValue([lead("a"), lead("b")]);
    await expect(
      crmRecords.bulkUpdateLeadStage({ action: "stage", ids: ["a", "b", "other"], stage: "CONTACTED" }, actor, staff),
    ).rejects.toMatchObject({ statusCode: 403, message: expect.stringContaining("No leads were changed") });
    expect(m.tx.lead.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ["a", "b", "other"] }, ownerId: "u1" } }),
    );
    expect(m.tx.lead.update).not.toHaveBeenCalled();
    expect(m.tx.crmActivity.create).not.toHaveBeenCalled();
    expect(m.recordAudit).not.toHaveBeenCalled();
  });

  it("locks the rows, moves every lead, and records each move", async () => {
    m.tx.lead.findMany.mockResolvedValue([lead("a"), lead("b", "CONTACTED"), lead("c", "REPLIED")]);
    const result = await crmRecords.bulkUpdateLeadStage(
      { action: "stage", ids: ["a", "b", "c"], stage: "CONTACTED" },
      actor,
      staff,
    );
    expect(m.tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ stage: "CONTACTED", changed: 2, unchanged: 1, ids: ["a", "c"] });
    expect(m.tx.lead.update).toHaveBeenCalledWith({
      where: { id: "a" },
      data: expect.objectContaining({ status: "CONTACTED", wonReason: null, lostReason: null, score: expect.any(Number) }),
    });
    expect(m.recordAudit).toHaveBeenCalledTimes(2);
    expect(m.recordAudit).toHaveBeenCalledWith(m.tx, expect.objectContaining({ action: "lead.stage.bulk", entityId: "c" }));
    expect(m.runLeadWonWorkflows).not.toHaveBeenCalled();
  });

  it("stores the won reason and runs lead-won workflows for each lead", async () => {
    m.tx.lead.findMany.mockResolvedValue([lead("a"), lead("b")]);
    await crmRecords.bulkUpdateLeadStage(
      { action: "stage", ids: ["a", "b"], stage: "CONVERTED", wonReason: "Referral" },
      actor,
      { userId: "boss", scope: "all" },
    );
    expect(m.tx.lead.update).toHaveBeenCalledWith({
      where: { id: "a" },
      data: expect.objectContaining({ status: "CONVERTED", isCustomer: true, wonReason: "Referral" }),
    });
    expect(m.runLeadWonWorkflows).toHaveBeenCalledTimes(2);
  });
});

describe("bulk lead stage body", () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `id${i}`);

  it("allows up to 100 ids", () => {
    expect(bulkLeadStageSchema.safeParse({ action: "stage", ids: ids(100), stage: "NEW" }).success).toBe(true);
    expect(bulkLeadStageSchema.safeParse({ action: "stage", ids: ids(101), stage: "NEW" }).success).toBe(false);
    expect(bulkLeadStageSchema.safeParse({ action: "stage", ids: [], stage: "NEW" }).success).toBe(false);
  });

  it("rejects duplicates, unknown keys, and missing reasons", () => {
    expect(bulkLeadStageSchema.safeParse({ action: "stage", ids: ["a", "a"], stage: "NEW" }).success).toBe(false);
    expect(bulkLeadStageSchema.safeParse({ action: "stage", ids: ["a"], stage: "NEW", ownerId: "x" }).success).toBe(false);
    expect(bulkLeadStageSchema.safeParse({ action: "stage", ids: ["a"], stage: "LOST" }).success).toBe(false);
    expect(
      bulkLeadStageSchema.safeParse({ action: "stage", ids: ["a"], stage: "LOST", lostReason: "Other" }).success,
    ).toBe(false);
  });
});
