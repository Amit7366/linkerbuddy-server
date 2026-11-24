import { describe, expect, it } from "vitest";
import {
  marginBps,
  previousPeriod,
  statementFromRows,
  transactionListCategoryTotals,
  type LedgerCategorySlice,
} from "./profit-and-loss.js";

const fixture: LedgerCategorySlice[] = [
  {
    postedOn: "2026-11-10",
    direction: "INCOME",
    polarity: "NORMAL",
    category: "Client payment",
    amountCents: 10000,
  },
  {
    postedOn: "2026-11-12",
    direction: "EXPENSE",
    polarity: "NORMAL",
    category: "Advertising",
    amountCents: 2500,
  },
  {
    postedOn: "2026-10-20",
    direction: "INCOME",
    polarity: "NORMAL",
    category: "Client payment",
    amountCents: 4000,
  },
];

describe("previousPeriod", () => {
  it("is the same number of days immediately before from", () => {
    expect(previousPeriod("2026-11-01", "2026-11-30")).toEqual({
      from: "2026-10-02",
      to: "2026-10-31",
    });
    expect(previousPeriod("2026-11-24", "2026-11-24")).toEqual({
      from: "2026-11-23",
      to: "2026-11-23",
    });
    expect(previousPeriod("2026-03-01", "2026-03-31")).toEqual({
      from: "2026-01-29",
      to: "2026-02-28",
    });
  });
});

describe("marginBps", () => {
  it("is net over revenue in integer basis points", () => {
    expect(marginBps(7500, 10000)).toBe(7500);
  });

  it("is null when revenue is zero so the UI can show an em dash", () => {
    expect(marginBps(-2500, 0)).toBeNull();
    expect(marginBps(0, 0)).toBeNull();
  });
});

describe("statementFromRows", () => {
  it("matches transaction-list category totals for the same range", () => {
    const current = fixture.filter((row) => row.postedOn >= "2026-11-01" && row.postedOn <= "2026-11-30");
    const statement = statementFromRows(fixture, { from: "2026-11-01", to: "2026-11-30" });

    expect(statement.revenueCents).toBe(10000);
    expect(statement.expensesCents).toBe(2500);
    expect(statement.netCents).toBe(7500);
    expect(statement.marginBps).toBe(7500);
    expect(statement.previousFrom).toBe("2026-10-02");
    expect(statement.previousTo).toBe("2026-10-31");
    expect(statement.previous.revenueCents).toBe(4000);

    const revenueMap = Object.fromEntries(
      statement.revenueByCategory.map((row) => [row.category, row.amountCents]),
    );
    const expenseMap = Object.fromEntries(
      statement.expensesByCategory.map((row) => [row.category, row.amountCents]),
    );
    expect(revenueMap).toEqual(transactionListCategoryTotals(current, "INCOME"));
    expect(expenseMap).toEqual(transactionListCategoryTotals(current, "EXPENSE"));
  });

  it("leaves margin null when the period has no revenue", () => {
    const statement = statementFromRows(
      [
        {
          postedOn: "2026-11-12",
          direction: "EXPENSE",
          polarity: "NORMAL",
          category: "Software",
          amountCents: 800,
        },
      ],
      { from: "2026-11-01", to: "2026-11-30" },
    );
    expect(statement.revenueCents).toBe(0);
    expect(statement.marginBps).toBeNull();
  });
});
