import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  quotaFindMany: vi.fn(),
  leadGroupBy: vi.fn(),
  queryRaw: vi.fn(),
  teamMember: vi.fn(),
}));

vi.mock("@/lib/prisma.js", () => ({
  prisma: {
    quota: { findMany: m.quotaFindMany },
    lead: { groupBy: m.leadGroupBy },
    teamMember: { findMany: m.teamMember },
    $queryRaw: m.queryRaw,
  },
}));
vi.mock("./company-settings.js", () => ({ getCompanySettings: vi.fn(async () => ({ currency: "usd" })) }));

import { monthBounds, percentOf, quotaProgress, setQuotaSchema } from "./quotas.js";

const admin = { userId: "boss", scope: "all" as const };
const staff = { userId: "u1", scope: "own" as const };

function quota(over: Record<string, unknown>) {
  return {
    id: "q",
    userId: null,
    teamId: null,
    user: null,
    team: null,
    periodStart: new Date("2026-11-01T00:00:00Z"),
    periodEnd: new Date("2026-11-30T00:00:00Z"),
    targetCents: 100_000,
    updatedAt: new Date("2026-11-01T00:00:00Z"),
    ...over,
  };
}

describe("quota month", () => {
  it("covers the calendar month in the staff time zone (Asia/Dhaka, UTC+6)", () => {
    const bounds = monthBounds("2026-12");
    expect(bounds.periodStart.toISOString().slice(0, 10)).toBe("2026-12-01");
    expect(bounds.periodEnd.toISOString().slice(0, 10)).toBe("2026-12-31");
    expect(bounds.startsAt.toISOString()).toBe("2026-11-30T18:00:00.000Z");
    expect(bounds.endsAt.toISOString()).toBe("2026-12-31T18:00:00.000Z");
    expect(monthBounds("2028-02").periodEnd.toISOString().slice(0, 10)).toBe("2028-02-29");
  });

  it("needs one person or one team and a positive whole-cent target", () => {
    expect(setQuotaSchema.safeParse({ month: "2026-11", userId: "u1", targetCents: 500_00 }).success).toBe(true);
    expect(setQuotaSchema.safeParse({ month: "2026-11", userId: "u1", teamId: "t1", targetCents: 1 }).success).toBe(false);
    expect(setQuotaSchema.safeParse({ month: "2026-11", targetCents: 1 }).success).toBe(false);
    expect(setQuotaSchema.safeParse({ month: "2026-11", userId: "u1", targetCents: 0 }).success).toBe(false);
    expect(setQuotaSchema.safeParse({ month: "2026-11", userId: "u1", targetCents: 10.5 }).success).toBe(false);
    expect(setQuotaSchema.safeParse({ month: "2026-13", userId: "u1", targetCents: 1 }).success).toBe(false);
  });

  it("reports percent of target without capping it", () => {
    expect(percentOf(50_000, 200_000)).toBe(25);
    expect(percentOf(300_000, 200_000)).toBe(150);
    expect(percentOf(1, 0)).toBe(0);
  });
});

describe("quota progress", () => {
  beforeEach(() => vi.clearAllMocks());

  it("keeps won-lead value and paid-invoice revenue apart and sums a team's members", async () => {
    m.quotaFindMany.mockResolvedValue([
      quota({ id: "qa", userId: "a", user: { id: "a", name: "Ana", email: "a@x.test" }, targetCents: 200_000 }),
      quota({ id: "qt", teamId: "t", team: { id: "t", name: "Sales", members: [{ userId: "a" }, { userId: "b" }] }, targetCents: 400_000 }),
    ]);
    m.leadGroupBy.mockResolvedValue([
      { ownerId: "a", _sum: { dealValue: 1000 }, _count: { _all: 2 } },
      { ownerId: "b", _sum: { dealValue: 500 }, _count: { _all: 1 } },
    ]);
    m.queryRaw.mockResolvedValue([
      { userId: "a", currency: "usd", cents: 13_000n, count: 2n },
      { userId: "b", currency: "eur", cents: 9_999n, count: 1n },
    ]);

    const result = await quotaProgress("2026-11", admin);

    expect(result.quotas[0]).toMatchObject({
      wonValueCents: 100_000,
      wonLeads: 2,
      wonPercent: 50,
      paidRevenueCents: 13_000,
      paidInvoices: 2,
      revenuePercent: 7,
    });
    expect(result.quotas[1]).toMatchObject({ memberCount: 2, wonValueCents: 150_000, wonLeads: 3, paidRevenueCents: 13_000 });
    // The euro invoice is reported apart, never added to a dollar target.
    expect(result.otherCurrencyInvoices).toBe(1);
    expect(m.leadGroupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "CONVERTED",
          wonAt: { gte: new Date("2026-10-31T18:00:00Z"), lt: new Date("2026-11-30T18:00:00Z") },
        }),
      }),
    );
  });

  it("shows staff their own quota and their teams' only", async () => {
    m.quotaFindMany.mockResolvedValue([]);
    const result = await quotaProgress("2026-11", staff);
    expect(result.quotas).toEqual([]);
    expect(m.quotaFindMany.mock.calls[0]![0].where.AND[1]).toEqual({
      OR: [{ userId: { in: ["u1"] } }, { team: { members: { some: { userId: "u1" } } } }],
    });
    // Nothing to measure, so no totals are read.
    expect(m.leadGroupBy).not.toHaveBeenCalled();
  });
});
