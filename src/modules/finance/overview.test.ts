import { describe, expect, it } from "vitest";
import {
  cashFlowMonths,
  expenseBreakdownByCategory,
  invoiceReceivables,
  ledgerTotals,
  overviewWindow,
  topClientsByRevenue,
} from "./overview.js";

describe("ledgerTotals", () => {
  it("matches a 10000 income and 2500 expense fixture", () => {
    expect(
      ledgerTotals([
        { direction: "INCOME", polarity: "NORMAL", amountCents: 10000 },
        { direction: "EXPENSE", polarity: "NORMAL", amountCents: 2500 },
      ]),
    ).toEqual({ revenueCents: 10000, expensesCents: 2500, netCents: 7500 });
  });

  it("subtracts reversals from income and expense", () => {
    expect(
      ledgerTotals([
        { direction: "INCOME", polarity: "NORMAL", amountCents: 10000 },
        { direction: "INCOME", polarity: "REVERSAL", amountCents: 2000 },
        { direction: "EXPENSE", polarity: "NORMAL", amountCents: 2500 },
        { direction: "EXPENSE", polarity: "REVERSAL", amountCents: 500 },
      ]),
    ).toEqual({ revenueCents: 8000, expensesCents: 2000, netCents: 6000 });
  });
});

describe("invoiceReceivables", () => {
  it("ignores drafts and cancelled invoices", () => {
    expect(
      invoiceReceivables(
        [
          { status: "DRAFT", totalCents: 9000, paidCents: 0, dueDate: "2026-01-01" },
          { status: "CANCELLED", totalCents: 4000, paidCents: 0, dueDate: "2026-01-01" },
          { status: "SENT", totalCents: 8000, paidCents: 3000, dueDate: "2026-12-01" },
          { status: "VIEWED", totalCents: 1000, paidCents: 0, dueDate: "2026-11-01" },
          { status: "PAID", totalCents: 2000, paidCents: 2000, dueDate: "2026-10-01" },
        ],
        "2026-11-24",
      ),
    ).toEqual({ outstandingCents: 6000, overdueCount: 1, overdueCents: 1000 });
  });
});

describe("overviewWindow", () => {
  it("uses Asia/Dhaka for this month, not UTC", () => {
    expect(overviewWindow({}, "Asia/Dhaka", new Date("2026-11-30T17:30:00.000Z"))).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(overviewWindow({}, "Asia/Dhaka", new Date("2026-11-30T18:30:00.000Z"))).toEqual({
      from: "2026-12-01",
      to: "2026-12-31",
    });
  });

  it("computes the current quarter in the company timezone", () => {
    expect(
      overviewWindow({ period: "quarter" }, "Asia/Dhaka", new Date("2026-11-24T12:00:00.000Z")),
    ).toEqual({ from: "2026-10-01", to: "2026-12-31" });
  });
});

describe("cashFlowMonths", () => {
  it("keeps zero months inside the range", () => {
    expect(
      cashFlowMonths("2026-01-01", "2026-03-31", [
        { postedOn: "2026-02-10", direction: "INCOME", polarity: "NORMAL", amountCents: 10000 },
        { postedOn: "2026-02-12", direction: "EXPENSE", polarity: "NORMAL", amountCents: 2500 },
      ]),
    ).toEqual([
      { month: "2026-01", label: "Jan", incomeCents: 0, expenseCents: 0 },
      { month: "2026-02", label: "Feb", incomeCents: 10000, expenseCents: 2500 },
      { month: "2026-03", label: "Mar", incomeCents: 0, expenseCents: 0 },
    ]);
  });
});

describe("topClientsByRevenue", () => {
  it("nets income reversals per company", () => {
    expect(
      topClientsByRevenue([
        { companyId: "a", companyName: "Acme", polarity: "NORMAL", amountCents: 10000 },
        { companyId: "a", companyName: "Acme", polarity: "REVERSAL", amountCents: 1000 },
        { companyId: "b", companyName: "Beta", polarity: "NORMAL", amountCents: 4000 },
      ]),
    ).toEqual([
      { companyId: "a", name: "Acme", revenueCents: 9000 },
      { companyId: "b", name: "Beta", revenueCents: 4000 },
    ]);
  });
});

describe("expenseBreakdownByCategory", () => {
  it("nets expense reversals by category", () => {
    expect(
      expenseBreakdownByCategory([
        { category: "Advertising", polarity: "NORMAL", amountCents: 2500 },
        { category: "Advertising", polarity: "REVERSAL", amountCents: 500 },
        { category: "Software", polarity: "NORMAL", amountCents: 800 },
      ]),
    ).toEqual([
      { category: "Advertising", amountCents: 2000 },
      { category: "Software", amountCents: 800 },
    ]);
  });
});
