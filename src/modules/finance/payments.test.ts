import type { InvoiceStatus, PaymentMethodType, PaymentStatus } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/utils/appError.js";

type StoredInvoice = {
  id: string;
  number: string | null;
  status: InvoiceStatus;
  companyId: string;
  orderId: string | null;
  paidCents: number;
  totalCents: number;
};

type StoredOrder = { id: string; paymentStatus: PaymentStatus };
type StoredMethod = { id: string; name: string; type: PaymentMethodType; active: boolean };
type StoredPayment = {
  id: string;
  invoiceId: string;
  companyId: string;
  kind: "PAYMENT" | "REFUND";
  amountCents: number;
  paidAt: Date;
  paymentMethodId: string;
  reference: string | null;
  notes: string | null;
  createdById: string | null;
  refundOfId: string | null;
  idempotencyKey: string | null;
  createdAt: Date;
};
type StoredLedger = {
  sourceType: string;
  sourceId: string;
  amountCents: number;
  direction?: string;
  polarity?: string;
};

const harness = vi.hoisted(() => {
  const invoices = new Map<string, StoredInvoice>();
  const orders = new Map<string, StoredOrder>();
  const methods = new Map<string, StoredMethod>();
  const payments = new Map<string, StoredPayment>();
  const credits = new Map<string, number>();
  const ledger: StoredLedger[] = [];
  const audits: string[] = [];
  let seq = 1;

  function hydrate(payment: StoredPayment) {
    const invoice = invoices.get(payment.invoiceId);
    if (!invoice) return null;
    const method = methods.get(payment.paymentMethodId);
    const order = invoice.orderId ? orders.get(invoice.orderId) : undefined;
    return {
      ...payment,
      paymentMethod: { name: method?.name ?? "Unknown", type: method?.type ?? "CASH" },
      company: { name: "Acme" },
      invoice: {
        number: invoice.number,
        currency: "usd",
        status: invoice.status,
        paidCents: invoice.paidCents,
        totalCents: invoice.totalCents,
        order: order ? { paymentStatus: order.paymentStatus } : null,
      },
      refunds: [...payments.values()]
        .filter((row) => row.refundOfId === payment.id)
        .map((row) => ({ amountCents: row.amountCents })),
    };
  }

  function findPayment(where: { id?: string; idempotencyKey?: string }) {
    if (where.idempotencyKey) {
      return [...payments.values()].find((row) => row.idempotencyKey === where.idempotencyKey) ?? null;
    }
    if (where.id) return payments.get(where.id) ?? null;
    return null;
  }

  const clientPayment = {
    async findUnique({
      where,
      include,
    }: {
      where: { id?: string; idempotencyKey?: string };
      include?: unknown;
    }) {
      void include;
      const row = findPayment(where);
      return row ? hydrate(row) : null;
    },
    async findUniqueOrThrow({ where }: { where: { id?: string; idempotencyKey?: string } }) {
      const row = findPayment(where);
      if (!row) throw new Error("Payment not found");
      const present = hydrate(row);
      if (!present) throw new Error("Payment not found");
      return present;
    },
    async create({
      data,
    }: {
      data: Omit<StoredPayment, "id" | "createdAt" | "refundOfId"> & { refundOfId?: string | null };
    }) {
      const row: StoredPayment = {
        refundOfId: null,
        ...data,
        id: `pay_${seq++}`,
        createdAt: new Date(),
      };
      payments.set(row.id, row);
      return row;
    },
  };

  const clientCredit = {
    async findUnique({ where }: { where: { companyId: string } }) {
      const balanceCents = credits.get(where.companyId);
      return balanceCents === undefined ? null : { companyId: where.companyId, balanceCents };
    },
    async upsert({
      where,
      create,
      update,
    }: {
      where: { companyId: string };
      create: { companyId: string; balanceCents: number };
      update: { balanceCents: { increment: number } };
    }) {
      const current = credits.get(where.companyId) ?? 0;
      const next = credits.has(where.companyId)
        ? current + update.balanceCents.increment
        : create.balanceCents;
      credits.set(where.companyId, next);
      return { companyId: where.companyId, balanceCents: next };
    },
    async update({ where, data }: { where: { companyId: string }; data: { balanceCents: number } }) {
      credits.set(where.companyId, data.balanceCents);
      return { companyId: where.companyId, balanceCents: data.balanceCents };
    },
  };

  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, id: string) => {
      const sql = strings.join("?");
      if (sql.includes('"ClientCredit"')) {
        return credits.has(id) ? [{ balanceCents: credits.get(id)! }] : [];
      }
      return invoices.has(id) ? [{ id }] : [];
    },
    invoice: {
      async findUnique({ where }: { where: { id: string } }) {
        return invoices.get(where.id) ?? null;
      },
      async update({ where, data }: { where: { id: string }; data: Partial<StoredInvoice> }) {
        const row = invoices.get(where.id);
        if (!row) throw new Error("Invoice not found");
        Object.assign(row, data);
        return row;
      },
    },
    paymentMethod: {
      async findUnique({ where }: { where: { id: string } }) {
        return methods.get(where.id) ?? null;
      },
    },
    clientPayment,
    clientCredit,
    order: {
      async update({ where, data }: { where: { id: string }; data: Partial<StoredOrder> }) {
        const row = orders.get(where.id);
        if (!row) throw new Error("Order not found");
        Object.assign(row, data);
        return row;
      },
    },
    financialTransaction: {
      async create({ data }: { data: StoredLedger }) {
        ledger.push({
          sourceType: data.sourceType,
          sourceId: data.sourceId,
          amountCents: data.amountCents,
          direction: data.direction,
          polarity: data.polarity,
        });
        return data;
      },
    },
    creditNote: {
      async aggregate() {
        return { _sum: { amountCents: 0 } };
      },
    },
    auditLog: {
      async create({ data }: { data: { action: string } }) {
        audits.push(data.action);
        return data;
      },
    },
  };

  const prisma = {
    clientPayment,
    clientCredit,
    $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx),
  };

  function seed() {
    invoices.clear();
    orders.clear();
    methods.clear();
    payments.clear();
    credits.clear();
    ledger.length = 0;
    audits.length = 0;
    seq = 1;

    methods.set("pm_cash", { id: "pm_cash", name: "Cash", type: "CASH", active: true });
    methods.set("pm_credit", { id: "pm_credit", name: "Client credit", type: "CREDIT", active: true });
    orders.set("order-1", { id: "order-1", paymentStatus: "UNPAID" });
    invoices.set("inv-draft", {
      id: "inv-draft",
      number: null,
      status: "DRAFT",
      companyId: "co-1",
      orderId: null,
      paidCents: 0,
      totalCents: 6500,
    });
    invoices.set("inv-partial", {
      id: "inv-partial",
      number: "INV-2026-101",
      status: "SENT",
      companyId: "co-1",
      orderId: "order-1",
      paidCents: 0,
      totalCents: 6500,
    });
    invoices.set("inv-full", {
      id: "inv-full",
      number: "INV-2026-102",
      status: "VIEWED",
      companyId: "co-1",
      orderId: "order-1",
      paidCents: 0,
      totalCents: 6500,
    });
    invoices.set("inv-idemp", {
      id: "inv-idemp",
      number: "INV-2026-103",
      status: "SENT",
      companyId: "co-1",
      orderId: null,
      paidCents: 0,
      totalCents: 6500,
    });
    invoices.set("inv-credit", {
      id: "inv-credit",
      number: "INV-2026-104",
      status: "SENT",
      companyId: "co-1",
      orderId: null,
      paidCents: 0,
      totalCents: 4000,
    });
  }

  seed();
  return { prisma, invoices, orders, payments, ledger, audits, credits, seed };
});

vi.mock("@/lib/prisma.js", () => ({ prisma: harness.prisma }));

const { recordPayment, refundPayment } = await import("./payments.js");

const actor = { actorId: "user-1", ip: "127.0.0.1" };

beforeEach(() => {
  harness.seed();
});

describe("recordPayment", () => {
  it("rejects a draft invoice and writes no payment or ledger row", async () => {
    await expect(
      recordPayment(
        { invoiceId: "inv-draft", amountCents: 1000, paymentMethodId: "pm_cash" },
        actor,
      ),
    ).rejects.toMatchObject({ code: "DRAFT_INVOICE", statusCode: 400 } satisfies Partial<AppError>);

    expect(harness.payments.size).toBe(0);
    expect(harness.ledger).toHaveLength(0);
    expect(harness.invoices.get("inv-draft")?.status).toBe("DRAFT");
    expect(harness.invoices.get("inv-draft")?.paidCents).toBe(0);
  });

  it("records a partial payment and sets the linked order to PARTIAL", async () => {
    const payment = await recordPayment(
      { invoiceId: "inv-partial", amountCents: 2000, paymentMethodId: "pm_cash", reference: "partial" },
      actor,
    );

    expect(payment.amountCents).toBe(2000);
    expect(payment.invoiceStatus).toBe("PARTIALLY_PAID");
    expect(payment.invoicePaidCents).toBe(2000);
    expect(payment.orderPaymentStatus).toBe("PARTIAL");
    expect(harness.invoices.get("inv-partial")?.status).toBe("PARTIALLY_PAID");
    expect(harness.orders.get("order-1")?.paymentStatus).toBe("PARTIAL");
    expect(harness.ledger).toEqual([
      {
        sourceType: "PAYMENT",
        sourceId: payment.id,
        amountCents: 2000,
        direction: "INCOME",
        polarity: "NORMAL",
      },
    ]);
    expect(harness.audits).toEqual(["payment.create"]);
  });

  it("records the remaining balance as PAID on the invoice and linked order", async () => {
    await recordPayment(
      { invoiceId: "inv-full", amountCents: 2000, paymentMethodId: "pm_cash" },
      actor,
    );
    const payment = await recordPayment(
      { invoiceId: "inv-full", amountCents: 4500, paymentMethodId: "pm_cash" },
      actor,
    );

    expect(payment.invoiceStatus).toBe("PAID");
    expect(payment.invoicePaidCents).toBe(6500);
    expect(payment.orderPaymentStatus).toBe("PAID");
    expect(harness.invoices.get("inv-full")?.status).toBe("PAID");
    expect(harness.orders.get("order-1")?.paymentStatus).toBe("PAID");
    expect(harness.ledger).toHaveLength(2);
    expect(harness.ledger.map((row) => row.amountCents)).toEqual([2000, 4500]);
  });

  it("returns the original payment on a second submit with the same idempotency key", async () => {
    const first = await recordPayment(
      { invoiceId: "inv-idemp", amountCents: 1500, paymentMethodId: "pm_cash", reference: "first" },
      actor,
      "pay-once",
    );
    const second = await recordPayment(
      { invoiceId: "inv-idemp", amountCents: 1500, paymentMethodId: "pm_cash", reference: "replay" },
      actor,
      "pay-once",
    );

    expect(second.id).toBe(first.id);
    expect(second.amountCents).toBe(1500);
    expect(second.invoicePaidCents).toBe(1500);
    expect(harness.payments.size).toBe(1);
    expect(harness.ledger).toHaveLength(1);
    expect(harness.invoices.get("inv-idemp")?.paidCents).toBe(1500);
  });

  it("holds overpayment as client credit and still posts full cash income", async () => {
    const payment = await recordPayment(
      {
        invoiceId: "inv-credit",
        amountCents: 5500,
        paymentMethodId: "pm_cash",
        holdRemainderAsCredit: true,
      },
      actor,
    );

    expect(payment.invoicePaidCents).toBe(4000);
    expect(payment.invoiceStatus).toBe("PAID");
    expect(payment.creditHeldCents).toBe(1500);
    expect(payment.companyCreditCents).toBe(1500);
    expect(harness.credits.get("co-1")).toBe(1500);
    expect(harness.ledger).toEqual([
      {
        sourceType: "PAYMENT",
        sourceId: payment.id,
        amountCents: 5500,
        direction: "INCOME",
        polarity: "NORMAL",
      },
    ]);
  });

  it("rejects overpayment without the hold-credit flag", async () => {
    await expect(
      recordPayment(
        { invoiceId: "inv-credit", amountCents: 5500, paymentMethodId: "pm_cash" },
        actor,
      ),
    ).rejects.toMatchObject({ code: "AMOUNT_EXCEEDS_BALANCE", statusCode: 400 } satisfies Partial<AppError>);
    expect(harness.credits.size).toBe(0);
    expect(harness.ledger).toHaveLength(0);
  });

  it("applies client credit without a second income ledger row", async () => {
    await recordPayment(
      {
        invoiceId: "inv-credit",
        amountCents: 5500,
        paymentMethodId: "pm_cash",
        holdRemainderAsCredit: true,
      },
      actor,
    );
    harness.invoices.set("inv-apply", {
      id: "inv-apply",
      number: "INV-2026-105",
      status: "SENT",
      companyId: "co-1",
      orderId: null,
      paidCents: 0,
      totalCents: 1000,
    });

    const applied = await recordPayment(
      { invoiceId: "inv-apply", amountCents: 1000, paymentMethodId: "pm_credit" },
      actor,
    );

    expect(applied.paymentMethodType).toBe("CREDIT");
    expect(applied.invoicePaidCents).toBe(1000);
    expect(applied.invoiceStatus).toBe("PAID");
    expect(applied.companyCreditCents).toBe(500);
    expect(harness.credits.get("co-1")).toBe(500);
    expect(harness.ledger).toHaveLength(1);
    expect(harness.audits).toContain("payment.apply_credit");
  });
});

describe("refundPayment", () => {
  it("posts an income reversal and increases the invoice balance", async () => {
    const payment = await recordPayment(
      { invoiceId: "inv-full", amountCents: 6500, paymentMethodId: "pm_cash" },
      actor,
    );
    const refund = await refundPayment(
      payment.id,
      { amountCents: 2000, paymentMethodId: "pm_cash", reference: "partial-back" },
      actor,
    );

    expect(refund.kind).toBe("REFUND");
    expect(refund.refundOfId).toBe(payment.id);
    expect(refund.invoicePaidCents).toBe(4500);
    expect(refund.invoiceStatus).toBe("PARTIALLY_PAID");
    expect(refund.orderPaymentStatus).toBe("PARTIAL");
    expect(harness.invoices.get("inv-full")?.paidCents).toBe(4500);
    expect(harness.orders.get("order-1")?.paymentStatus).toBe("PARTIAL");
    expect(harness.ledger[1]).toMatchObject({
      sourceType: "REFUND",
      sourceId: refund.id,
      amountCents: 2000,
      direction: "INCOME",
      polarity: "REVERSAL",
    });
    expect(harness.audits).toContain("payment.refund");
  });

  it("rejects a refund above the amount received and leaves the ledger unchanged", async () => {
    const payment = await recordPayment(
      { invoiceId: "inv-partial", amountCents: 2000, paymentMethodId: "pm_cash" },
      actor,
    );
    await expect(
      refundPayment(payment.id, { amountCents: 2001, paymentMethodId: "pm_cash" }, actor),
    ).rejects.toMatchObject({ code: "AMOUNT_EXCEEDS_RECEIVED", statusCode: 400 } satisfies Partial<AppError>);

    expect(harness.invoices.get("inv-partial")?.paidCents).toBe(2000);
    expect(harness.ledger).toHaveLength(1);
  });

  it("marks the linked order refunded when the received amount is returned", async () => {
    const payment = await recordPayment(
      { invoiceId: "inv-full", amountCents: 6500, paymentMethodId: "pm_cash" },
      actor,
    );
    const refund = await refundPayment(
      payment.id,
      { amountCents: 6500, paymentMethodId: "pm_cash" },
      actor,
    );

    expect(refund.invoicePaidCents).toBe(0);
    expect(refund.invoiceStatus).toBe("SENT");
    expect(refund.orderPaymentStatus).toBe("REFUNDED");
    expect(harness.invoices.get("inv-full")?.status).toBe("SENT");
  });

  it("returns the original refund when the idempotency key is repeated", async () => {
    const payment = await recordPayment(
      { invoiceId: "inv-idemp", amountCents: 1500, paymentMethodId: "pm_cash" },
      actor,
    );
    const first = await refundPayment(
      payment.id,
      { amountCents: 500, paymentMethodId: "pm_cash" },
      actor,
      "refund-once",
    );
    const second = await refundPayment(
      payment.id,
      { amountCents: 500, paymentMethodId: "pm_cash" },
      actor,
      "refund-once",
    );

    expect(second.id).toBe(first.id);
    expect(harness.invoices.get("inv-idemp")?.paidCents).toBe(1000);
    expect(harness.ledger.filter((row) => row.sourceType === "REFUND")).toHaveLength(1);
  });
});
