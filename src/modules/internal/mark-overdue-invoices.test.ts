import { beforeEach, describe, expect, it, vi } from "vitest";

const { findMany, updateMany, getCompanySettings } = vi.hoisted(() => ({
  findMany: vi.fn(),
  updateMany: vi.fn(),
  getCompanySettings: vi.fn(),
}));

vi.mock("@/lib/prisma.js", () => ({
  prisma: {
    invoice: { findMany, updateMany },
  },
}));

vi.mock("@/modules/crm/company-settings.js", () => ({
  getCompanySettings,
}));

import { markOverdueInvoices } from "./mark-overdue-invoices.js";

describe("markOverdueInvoices", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getCompanySettings.mockResolvedValue({ timezone: "Asia/Dhaka", currency: "usd" });
    updateMany.mockResolvedValue({ count: 0 });
  });

  it("marks past-due open invoices OVERDUE and skips settled balances", async () => {
    findMany.mockResolvedValue([
      { id: "inv-open", totalCents: 10000, paidCents: 2000, creditNotes: [] },
      { id: "inv-settled", totalCents: 5000, paidCents: 3000, creditNotes: [{ amountCents: 2000 }] },
    ]);

    const result = await markOverdueInvoices(new Date("2026-11-24T12:00:00.000Z"));

    expect(result.timezone).toBe("Asia/Dhaka");
    expect(result.today).toBe("2026-11-24");
    expect(result.scanned).toBe(2);
    expect(result.alreadySettled).toBe(1);
    expect(result.marked).toBe(1);
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["inv-open"] },
        status: { in: ["SENT", "VIEWED", "PARTIALLY_PAID"] },
      },
      data: { status: "OVERDUE" },
    });
  });

  it("is safe to run twice when nothing is left to mark", async () => {
    findMany.mockResolvedValue([]);

    const first = await markOverdueInvoices(new Date("2026-11-24T12:00:00.000Z"));
    const second = await markOverdueInvoices(new Date("2026-11-24T18:00:00.000Z"));

    expect(first.marked).toBe(0);
    expect(second.marked).toBe(0);
    expect(updateMany).not.toHaveBeenCalled();
  });
});
