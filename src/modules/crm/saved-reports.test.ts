import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  userFindMany: vi.fn(),
  savedFindFirst: vi.fn(),
  savedDelete: vi.fn(),
  transaction: vi.fn(),
  recordAudit: vi.fn(),
}));

vi.mock("@/lib/prisma.js", () => ({
  prisma: {
    $queryRaw: db.queryRaw,
    user: { findMany: db.userFindMany },
    savedReport: { findFirst: db.savedFindFirst },
    $transaction: db.transaction,
  },
}));
vi.mock("@/lib/audit.js", () => ({ recordAudit: db.recordAudit }));

import { createSavedReportSchema, deleteSavedReport, runReportDefinition, runSavedReport } from "./saved-reports.js";

const sourceByMonth = {
  source: "leads",
  groupBy: ["source", "month"],
  range: { from: "2026-01-01", to: "2026-11-30" },
  filters: {},
} as const;

/** The SQL text and bound values of the last raw query, rebuilt from the tagged-template call. */
function lastQuery() {
  const [strings, ...values] = db.queryRaw.mock.calls.at(-1)! as [TemplateStringsArray, ...unknown[]];
  const built = Prisma.sql(strings, ...values);
  return { sql: built.sql, values: built.values };
}

describe("saved report definition whitelist", () => {
  it("accepts the source-by-month report", () => {
    expect(createSavedReportSchema.safeParse({ name: "Source by month", definition: sourceByMonth }).success).toBe(true);
  });

  it.each([
    ["an unknown group-by field", { ...sourceByMonth, groupBy: ["email"] }],
    ["SQL in a group-by field", { ...sourceByMonth, groupBy: ['source"; DROP TABLE "Lead"; --'] }],
    ["a field from the other source", { ...sourceByMonth, groupBy: ["status"] }],
    ["an unknown filter", { ...sourceByMonth, filters: { email: ["a@b.c"] } }],
    ["an unknown top-level key", { ...sourceByMonth, sql: "SELECT 1" }],
    ["an unknown source", { ...sourceByMonth, source: "users" }],
    ["a bad stage value", { ...sourceByMonth, filters: { stage: ["WON_BIG"] } }],
    ["three group-by fields", { ...sourceByMonth, groupBy: ["source", "month", "stage"] }],
    ["the same field twice", { ...sourceByMonth, groupBy: ["source", "source"] }],
    ["a reversed range", { ...sourceByMonth, range: { from: "2026-12-01", to: "2026-01-01" } }],
  ])("rejects %s", (_label, definition) => {
    expect(createSavedReportSchema.safeParse({ name: "x", definition }).success).toBe(false);
  });

  it("names the allowed fields in the error", () => {
    const result = createSavedReportSchema.safeParse({ name: "x", definition: { ...sourceByMonth, groupBy: ["email"] } });
    expect(result.error?.issues[0]?.message).toBe("Unknown group-by field. Allowed: source, stage, owner, month");
  });
});

describe("runReportDefinition", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.userFindMany.mockResolvedValue([{ id: "u1", name: "Ana", email: "ana@example.test" }]);
  });

  it("groups leads by fixed SQL fragments and binds filter values as parameters", async () => {
    db.queryRaw.mockResolvedValue([
      { k0: "referral", k1: "2026-10", count: 2n, value: 900n },
      { k0: "referral", k1: "2026-11", count: 1n, value: 0n },
    ]);
    const result = await runReportDefinition(
      { ...sourceByMonth, filters: { source: ["referral'; --"], stage: ["NEW"] } },
      { userId: "boss", scope: "all" },
    );
    const sql = lastQuery();
    expect(sql.sql).toContain(`to_char(("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM')`);
    expect(sql.sql).toContain(`FROM "Lead"`);
    expect(sql.sql).not.toContain("referral");
    expect(sql.values).toContain("referral'; --");
    expect(sql.values).toContain("NEW");
    expect(result.columns).toEqual(["Lead source", "Month"]);
    expect(result.rows[0]).toEqual({ keys: ["referral", "2026-10"], labels: ["referral", "2026-10"], count: 2, value: 900 });
    expect(result.totals).toEqual({ count: 3, value: 900 });
  });

  it("shows owner names, unassigned, and former users", async () => {
    db.queryRaw.mockResolvedValue([
      { k0: "u1", k1: null, count: 3, value: 10 },
      { k0: null, k1: null, count: 1, value: 0 },
      { k0: "gone", k1: null, count: 1, value: 0 },
    ]);
    const result = await runReportDefinition({ source: "leads", groupBy: ["owner"], range: {}, filters: {} });
    expect(result.rows.map((row) => row.labels[0])).toEqual(["Ana", "Unassigned", "Former user"]);
    expect(result.rows[0]!.keys).toEqual(["u1"]);
  });

  it("limits staff to their own leads and keeps them out of invoices", async () => {
    db.queryRaw.mockResolvedValue([]);
    await runReportDefinition({ source: "leads", groupBy: ["stage"], range: {}, filters: {} }, { userId: "u1", scope: "team" });
    expect(lastQuery().values).toContain("u1");
    await expect(
      runReportDefinition({ source: "invoices", groupBy: ["status"], range: {}, filters: {} }, { userId: "u1", scope: "own" }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it("reports invoice totals in whole currency units", async () => {
    db.queryRaw.mockResolvedValue([{ k0: "PAID", k1: null, count: 2, value: "150050" }]);
    const result = await runReportDefinition(
      { source: "invoices", groupBy: ["status"], range: { from: "2026-11-01" }, filters: {} },
      { userId: "boss", scope: "all" },
    );
    expect(lastQuery().sql).toContain(`FROM "Invoice"`);
    expect(result.rows[0]).toMatchObject({ labels: ["Paid"], count: 2, value: 1501 });
  });
});

describe("saved reports are creator-only", () => {
  beforeEach(() => vi.clearAllMocks());

  it("does not run or delete someone else's report", async () => {
    db.savedFindFirst.mockResolvedValue(null);
    await expect(runSavedReport("r1", "intruder")).rejects.toMatchObject({ statusCode: 404 });
    await expect(deleteSavedReport("r1", { actorId: "intruder" })).rejects.toMatchObject({ statusCode: 404 });
    expect(db.savedFindFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "r1", userId: "intruder" } }));
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it("refuses to run a stored definition that no longer validates", async () => {
    db.savedFindFirst.mockResolvedValue({
      id: "r1",
      name: "Old",
      definition: { source: "leads", groupBy: ["email"], range: {}, filters: {} },
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await expect(runSavedReport("r1", "boss")).rejects.toMatchObject({ statusCode: 400 });
    expect(db.queryRaw).not.toHaveBeenCalled();
  });
});
