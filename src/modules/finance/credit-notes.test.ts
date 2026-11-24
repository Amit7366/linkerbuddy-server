import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  invoiceFindUnique,
  creditNoteAggregate,
  creditNoteCreate,
  invoiceUpdate,
  orderUpdate,
  financialTransactionCreate,
  recordAudit,
  allocateNumber,
  queryRaw,
} = vi.hoisted(() => ({
  invoiceFindUnique: vi.fn(),
  creditNoteAggregate: vi.fn(),
  creditNoteCreate: vi.fn(),
  invoiceUpdate: vi.fn(),
  orderUpdate: vi.fn(),
  financialTransactionCreate: vi.fn(),
  recordAudit: vi.fn(),
  allocateNumber: vi.fn(),
  queryRaw: vi.fn(),
}));

vi.mock("@/lib/prisma.js", () => ({
  prisma: {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        $queryRaw: queryRaw,
        invoice: { findUnique: invoiceFindUnique, update: invoiceUpdate },
        creditNote: { aggregate: creditNoteAggregate, create: creditNoteCreate },
        order: { update: orderUpdate },
        financialTransaction: { create: financialTransactionCreate },
      }),
    invoice: { findUnique: invoiceFindUnique },
    creditNote: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/audit.js", () => ({ recordAudit }));
vi.mock("@/lib/document-sequence.js", () => ({ allocateNumber }));

import { createCreditNote } from "./credit-notes.js";

describe("createCreditNote", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryRaw.mockResolvedValue([{ id: "inv-1" }]);
    allocateNumber.mockResolvedValue("CN-2026-001");
    creditNoteAggregate.mockResolvedValue({ _sum: { amountCents: 0 } });
    creditNoteCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: "cn-1",
      ...data,
      createdAt: new Date("2026-11-24T12:00:00.000Z"),
    }));
    invoiceUpdate.mockResolvedValue({});
    orderUpdate.mockResolvedValue({});
    financialTransactionCreate.mockResolvedValue({ id: "ft-1" });
    recordAudit.mockResolvedValue(undefined);
  });

  it("posts one income reversal and lowers the amount due", async () => {
    invoiceFindUnique.mockResolvedValue({
      id: "inv-1",
      number: "INV-2026-010",
      status: "SENT",
      companyId: "co-1",
      orderId: "ord-1",
      paidCents: 2000,
      totalCents: 10000,
      currency: "usd",
      company: { name: "Acme" },
    });

    const note = await createCreditNote(
      "inv-1",
      { amountCents: 3000, reason: "Partial cancellation" },
      { actorId: "user-1" },
    );

    expect(note.number).toBe("CN-2026-001");
    expect(note.amountCents).toBe(3000);
    expect(note.invoiceCreditedCents).toBe(3000);
    expect(note.invoiceBalanceCents).toBe(5000);
    expect(note.invoiceStatus).toBe("PARTIALLY_PAID");
    expect(financialTransactionCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        direction: "INCOME",
        polarity: "REVERSAL",
        sourceType: "CREDIT_NOTE",
        sourceId: "cn-1",
        amountCents: 3000,
        category: "Credit note",
      }),
    });
    expect(invoiceUpdate).toHaveBeenCalledWith({
      where: { id: "inv-1" },
      data: { status: "PARTIALLY_PAID" },
    });
    expect(orderUpdate).toHaveBeenCalledWith({
      where: { id: "ord-1" },
      data: { paymentStatus: "PARTIAL" },
    });
  });

  it("rejects a credit above the remaining invoice total", async () => {
    invoiceFindUnique.mockResolvedValue({
      id: "inv-1",
      number: "INV-2026-010",
      status: "SENT",
      companyId: "co-1",
      orderId: null,
      paidCents: 0,
      totalCents: 5000,
      currency: "usd",
      company: { name: "Acme" },
    });
    creditNoteAggregate.mockResolvedValue({ _sum: { amountCents: 4000 } });

    await expect(
      createCreditNote("inv-1", { amountCents: 2000, reason: "Too much" }, { actorId: "user-1" }),
    ).rejects.toMatchObject({ code: "AMOUNT_EXCEEDS_TOTAL" });
    expect(creditNoteCreate).not.toHaveBeenCalled();
    expect(financialTransactionCreate).not.toHaveBeenCalled();
  });

  it("marks the invoice paid when credit covers the remainder", async () => {
    invoiceFindUnique.mockResolvedValue({
      id: "inv-1",
      number: "INV-2026-010",
      status: "PARTIALLY_PAID",
      companyId: "co-1",
      orderId: null,
      paidCents: 4000,
      totalCents: 10000,
      currency: "usd",
      company: { name: "Acme" },
    });

    const note = await createCreditNote(
      "inv-1",
      { amountCents: 6000, reason: "Settle remainder" },
      { actorId: "user-1" },
    );

    expect(note.invoiceBalanceCents).toBe(0);
    expect(note.invoiceStatus).toBe("PAID");
  });
});
