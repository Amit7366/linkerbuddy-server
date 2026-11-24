import { describe, expect, it } from "vitest";
import { AppError } from "@/utils/appError.js";
import { assertTotalsMatch, computeInvoiceTotals } from "./invoice-totals.js";

describe("computeInvoiceTotals", () => {
  it("sums quantity times unit price into subtotal and total", () => {
    const totals = computeInvoiceTotals([
      { description: "guest post", quantity: 2, unitPriceCents: 6500 },
      { description: "insert", quantity: 1, unitPriceCents: 2000 },
    ]);

    expect(totals.subtotalCents).toBe(15000);
    expect(totals.discountCents).toBe(0);
    expect(totals.taxCents).toBe(0);
    expect(totals.totalCents).toBe(15000);
    expect(totals.lines.map((line) => line.lineTotalCents)).toEqual([13000, 2000]);
  });

  it("subtracts line discounts and rounds tax per line", () => {
    const totals = computeInvoiceTotals(
      [
        { description: "taxed", quantity: 1, unitPriceCents: 1000, discountCents: 100, taxBps: 1000 },
        { description: "odd", quantity: 1, unitPriceCents: 333, taxBps: 1000 },
      ],
      { defaultTaxBps: 0 },
    );

    expect(totals.subtotalCents).toBe(1333);
    expect(totals.discountCents).toBe(100);
    expect(totals.taxCents).toBe(90 + 33);
    expect(totals.totalCents).toBe(1333 - 100 + 123);
  });
});

describe("assertTotalsMatch", () => {
  it("rejects a claimed total that does not match the computed lines", () => {
    const totals = computeInvoiceTotals([{ description: "line", quantity: 1, unitPriceCents: 1000 }]);
    expect(() => assertTotalsMatch(totals, { totalCents: 999 })).toThrow(AppError);
    expect(() => assertTotalsMatch(totals, { totalCents: 999 })).toThrow(/totalCents mismatch/);
  });
});
