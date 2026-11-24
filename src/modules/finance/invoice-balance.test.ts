import { describe, expect, it } from "vitest";
import {
  invoiceAmountDueCents,
  invoiceCreditableCents,
  invoiceStatusAfterSettlement,
} from "./invoice-balance.js";

describe("invoice balance helpers", () => {
  it("reduces amount due by credits and payments", () => {
    expect(invoiceAmountDueCents(10000, 2000, 3000)).toBe(5000);
    expect(invoiceAmountDueCents(10000, 8000, 3000)).toBe(0);
  });

  it("caps creditable room at the remaining total", () => {
    expect(invoiceCreditableCents(10000, 2500)).toBe(7500);
    expect(invoiceCreditableCents(10000, 10000)).toBe(0);
  });

  it("sets PAID when credits and payments cover the total", () => {
    expect(invoiceStatusAfterSettlement(4000, 10000, 6000, "SENT")).toBe("PAID");
    expect(invoiceStatusAfterSettlement(2000, 10000, 1000, "SENT")).toBe("PARTIALLY_PAID");
  });
});
