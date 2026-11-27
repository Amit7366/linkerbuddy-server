import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  leadGroupBy: vi.fn(),
  leadFindMany: vi.fn(),
  quoteAggregate: vi.fn(),
  quoteFindMany: vi.fn(),
  orderAggregate: vi.fn(),
  orderGroupBy: vi.fn(),
  orderFindMany: vi.fn(),
  userFindMany: vi.fn(),
  teamMemberFindMany: vi.fn(),
}));

vi.mock("@/lib/prisma.js", () => ({
  prisma: {
    lead: { groupBy: db.leadGroupBy, findMany: db.leadFindMany },
    crmQuote: { aggregate: db.quoteAggregate, findMany: db.quoteFindMany },
    order: { aggregate: db.orderAggregate, groupBy: db.orderGroupBy, findMany: db.orderFindMany },
    user: { findMany: db.userFindMany },
    teamMember: { findMany: db.teamMemberFindMany },
  },
}));

import { crmReport, reportCreatedAt } from "./crm-reports.js";

function g(status: string, count: number, value: number | null, extra: Record<string, unknown>) {
  return { ...extra, status, _count: { _all: count }, _sum: { dealValue: value } };
}

function seed() {
  db.leadGroupBy.mockImplementation(async ({ by }: { by: string[] }) => {
    if (by[0] === "source") {
      return [
        g("CONVERTED", 2, 9000, { source: "referral" }),
        g("NEW", 3, 600, { source: "contact_form" }),
        g("LOST", 1, 50, { source: "contact_form" }),
      ];
    }
    return [
      g("NEW", 2, 500, { ownerId: "u1" }),
      g("CONVERTED", 2, 9000, { ownerId: "u1" }),
      g("NEW", 1, 100, { ownerId: null }),
      g("LOST", 1, 50, { ownerId: "gone" }),
    ];
  });
  db.quoteAggregate.mockResolvedValue({ _sum: { amountCents: 123_456 } });
  db.orderAggregate.mockResolvedValue({ _sum: { totalCents: 250_000 } });
  db.orderGroupBy.mockResolvedValue([{ fulfillmentStage: "DELIVERED", _count: { _all: 4 } }]);
  db.userFindMany.mockResolvedValue([
    { id: "u1", name: "Ana", email: "ana@example.test" },
    { id: "u2", name: null, email: "ben@example.test" },
  ]);
}

describe("reportCreatedAt", () => {
  it("turns staff-timezone calendar days into an inclusive instant range", () => {
    // Asia/Dhaka is UTC+6, so the day starts at 18:00 UTC the evening before.
    expect(reportCreatedAt({ from: "2026-11-01", to: "2026-11-30" })).toEqual({
      gte: new Date("2026-10-31T18:00:00.000Z"),
      lt: new Date("2026-11-30T18:00:00.000Z"),
    });
  });

  it("allows open ends and no range", () => {
    expect(reportCreatedAt({ to: "2026-12-31" })).toEqual({ lt: new Date("2026-12-31T18:00:00.000Z") });
    expect(reportCreatedAt({})).toBeUndefined();
  });

  it("rejects a reversed range and an impossible date", () => {
    expect(() => reportCreatedAt({ from: "2026-12-01", to: "2026-11-01" })).toThrow(/on or before/);
    expect(() => reportCreatedAt({ from: "2026-02-30" })).toThrow(/Invalid date/);
  });
});

describe("crmReport", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seed();
  });

  it("aggregates in the database and never loads lead, quote, or order rows", async () => {
    const report = await crmReport({ from: "2026-11-01", to: "2026-11-30" }, { userId: "boss", scope: "all" });
    expect(db.leadFindMany).not.toHaveBeenCalled();
    expect(db.quoteFindMany).not.toHaveBeenCalled();
    expect(db.orderFindMany).not.toHaveBeenCalled();
    const createdAt = { gte: new Date("2026-10-31T18:00:00.000Z"), lt: new Date("2026-11-30T18:00:00.000Z") };
    expect(db.leadGroupBy).toHaveBeenCalledWith(expect.objectContaining({ where: { createdAt } }));
    expect(report).toMatchObject({
      range: { from: "2026-11-01", to: "2026-11-30" },
      totalLeads: 6,
      won: 2,
      lost: 1,
      wonRate: 33.3,
      closedWinRate: 67,
      deliveredValue: 2500,
      quoteVolume: 1235,
    });
    expect(report.fulfillment.find((row) => row.stage && row.count === 4)).toBeTruthy();
  });

  it("reports outcome per source", async () => {
    const report = await crmReport({}, { userId: "boss", scope: "all" });
    expect(report.sources).toEqual([
      { source: "contact_form", count: 4, won: 0, lost: 1, winRate: 0, openValue: 600, wonValue: 0 },
      { source: "referral", count: 2, won: 2, lost: 0, winRate: 100, openValue: 0, wonValue: 9000 },
    ]);
  });

  it("builds the owner table from grouped counts, with unassigned and former owners", async () => {
    const report = await crmReport({}, { userId: "boss", scope: "all" });
    expect(report.team).toEqual([
      { ownerId: "u1", name: "Ana", leads: 4, won: 2, lost: 0, winRate: 100, openValue: 500, wonValue: 9000 },
      { ownerId: "u2", name: "ben@example.test", leads: 0, won: 0, lost: 0, winRate: 0, openValue: 0, wonValue: 0 },
      { ownerId: null, name: null, leads: 1, won: 0, lost: 0, winRate: 0, openValue: 100, wonValue: 0 },
      { ownerId: "gone", name: "Former user", leads: 1, won: 0, lost: 1, winRate: 0, openValue: 0, wonValue: 0 },
    ]);
  });

  it("builds a cumulative funnel where won counts as every step and lost only the first", async () => {
    const report = await crmReport({}, { userId: "boss", scope: "all" });
    const step = (status: string) => report.funnel.find((row) => row.status === status)!;
    expect(report.funnel.map((row) => row.status)).not.toContain("LOST");
    expect(step("NEW")).toEqual({ status: "NEW", label: "New", count: 3, reached: 6, conversion: null });
    expect(step("CONTACTED")).toMatchObject({ count: 0, reached: 2, conversion: 33.3 });
    expect(step("CONVERTED")).toMatchObject({ label: "Won", count: 2, reached: 2, conversion: 100 });
  });

  it("weights open value by stage for the forecast", async () => {
    const report = await crmReport({}, { userId: "boss", scope: "all" });
    // Only NEW leads are open: 600 at 5%.
    expect(report.forecast.openValue).toBe(600);
    expect(report.forecast.weightedValue).toBe(30);
    expect(report.forecast.stages.find((row) => row.status === "NEW")).toMatchObject({ probabilityBps: 500, weightedValue: 30 });
    expect(report.forecast.stages.map((row) => row.status)).not.toContain("CONVERTED");
  });

  it("gives staff own-scope totals: their leads and the quotes and orders on them", async () => {
    await crmReport({}, { userId: "u1", scope: "own" });
    expect(db.leadGroupBy).toHaveBeenCalledWith(expect.objectContaining({ where: { ownerId: "u1" } }));
    expect(db.quoteAggregate).toHaveBeenCalledWith({ where: { lead: { ownerId: "u1" } }, _sum: { amountCents: true } });
    expect(db.orderGroupBy).toHaveBeenCalledWith(expect.objectContaining({ where: { crmLead: { ownerId: "u1" } } }));
    expect(db.userFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: "u1" }) }));
  });

  it("uses own scope for staff even when lists are team-scoped", async () => {
    await crmReport({}, { userId: "u1", scope: "team" });
    expect(db.teamMemberFindMany).not.toHaveBeenCalled();
    expect(db.leadGroupBy).toHaveBeenCalledWith(expect.objectContaining({ where: { ownerId: "u1" } }));
  });
});
