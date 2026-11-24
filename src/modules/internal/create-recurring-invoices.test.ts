import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  findMany,
  queryRaw,
  invoiceCreate,
  ruleUpdate,
  companyFindFirst,
  recordAudit,
  getCompanySettings,
  sendInvoice,
  transaction,
} = vi.hoisted(() => ({
  findMany: vi.fn(),
  queryRaw: vi.fn(),
  invoiceCreate: vi.fn(),
  ruleUpdate: vi.fn(),
  companyFindFirst: vi.fn(),
  recordAudit: vi.fn(),
  getCompanySettings: vi.fn(),
  sendInvoice: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("@/lib/prisma.js", () => ({
  prisma: {
    recurringRule: { findMany },
    $transaction: transaction,
  },
}));

vi.mock("@/modules/crm/company-settings.js", () => ({ getCompanySettings }));
vi.mock("@/lib/audit.js", () => ({ recordAudit }));
vi.mock("@/modules/finance/invoices.js", () => ({ sendInvoice }));

import { createRecurringInvoices } from "./create-recurring-invoices.js";

describe("createRecurringInvoices", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getCompanySettings.mockResolvedValue({ timezone: "Asia/Dhaka", defaultTaxBps: 0, currency: "usd" });
    transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        $queryRaw: queryRaw,
        invoice: { create: invoiceCreate },
        recurringRule: { update: ruleUpdate },
        company: { findFirst: companyFindFirst },
      }),
    );
    companyFindFirst.mockResolvedValue({ id: "co-1" });
    invoiceCreate.mockResolvedValue({ id: "inv-new" });
    ruleUpdate.mockResolvedValue({});
    recordAudit.mockResolvedValue(undefined);
  });

  it("creates a draft, advances nextRunOn, and does not auto-send by default", async () => {
    findMany.mockResolvedValue([{ id: "rule-1" }]);
    queryRaw.mockResolvedValue([
      {
        id: "rule-1",
        nextRunOn: new Date("2026-11-01T00:00:00.000Z"),
        active: true,
        template: {
          companyId: "co-1",
          contactId: null,
          leadId: null,
          currency: "usd",
          notes: null,
          terms: "Net 14",
          paymentTermsDays: 14,
          autoSend: false,
          lines: [{ description: "Retainer", quantity: 1, unitPriceCents: 50000 }],
        },
      },
    ]);

    const first = await createRecurringInvoices(new Date("2026-11-24T12:00:00.000Z"));
    expect(first.created).toBe(1);
    expect(first.sent).toBe(0);
    expect(invoiceCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: "DRAFT",
        number: null,
        companyId: "co-1",
        issueDate: new Date("2026-11-01T00:00:00.000Z"),
        dueDate: new Date("2026-11-15T00:00:00.000Z"),
        totalCents: 50000,
      }),
      select: { id: true },
    });
    expect(ruleUpdate).toHaveBeenCalledWith({
      where: { id: "rule-1" },
      data: { nextRunOn: new Date("2026-12-01T00:00:00.000Z") },
    });
    expect(sendInvoice).not.toHaveBeenCalled();

    findMany.mockResolvedValue([]);
    const second = await createRecurringInvoices(new Date("2026-11-24T18:00:00.000Z"));
    expect(second.due).toBe(0);
    expect(second.created).toBe(0);
    expect(invoiceCreate).toHaveBeenCalledTimes(1);
  });

  it("auto-sends when the template opts in", async () => {
    findMany.mockResolvedValue([{ id: "rule-2" }]);
    queryRaw.mockResolvedValue([
      {
        id: "rule-2",
        nextRunOn: new Date("2026-11-01T00:00:00.000Z"),
        active: true,
        template: {
          companyId: "co-1",
          currency: "usd",
          paymentTermsDays: 0,
          autoSend: true,
          lines: [{ description: "Fee", quantity: 1, unitPriceCents: 1000 }],
        },
      },
    ]);
    sendInvoice.mockResolvedValue({ status: "SENT", number: "INV-2026-099" });

    const result = await createRecurringInvoices(new Date("2026-11-24T12:00:00.000Z"));
    expect(result.created).toBe(1);
    expect(result.sent).toBe(1);
    expect(sendInvoice).toHaveBeenCalledWith(
      "inv-new",
      { actorId: null },
      expect.objectContaining({ role: "SUPER_ADMIN" }),
    );
  });
});
