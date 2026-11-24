import {
  Prisma,
  type ClientPayment,
  type InvoiceStatus,
  type PaymentMethodType,
  type PaymentStatus,
} from "@prisma/client";
import { prisma } from "@/lib/prisma.js";
import { recordAudit } from "@/lib/audit.js";
import { allocateNumber } from "@/lib/document-sequence.js";
import { assertCents } from "@/lib/money.js";
import { getCompanySettings } from "@/modules/crm/company-settings.js";
import { AppError } from "@/utils/appError.js";
import { invoiceAmountDueCents, sumInvoiceCreditNotes } from "./invoice-balance.js";
import { paymentReceiptPdfFilename, renderPaymentReceiptPdf } from "./payment-receipt-pdf.js";
import { requireActivePaymentMethod } from "./payment-methods.js";
import type { CreatePaymentInput, ListPaymentsQuery, RefundPaymentInput } from "./finance.validation.js";

type Actor = { actorId?: string | null; ip?: string | null };

export type ClientPaymentView = {
  id: string;
  invoiceId: string;
  invoiceNumber: string | null;
  companyId: string;
  companyName: string;
  currency: string;
  kind: ClientPayment["kind"];
  amountCents: number;
  paidAt: string;
  paymentMethodId: string;
  paymentMethodName: string;
  paymentMethodType: PaymentMethodType;
  reference: string | null;
  notes: string | null;
  createdById: string | null;
  createdAt: string;
  invoiceStatus: InvoiceStatus;
  invoicePaidCents: number;
  invoiceTotalCents: number;
  orderPaymentStatus: PaymentStatus | null;
  refundOfId: string | null;
  refundedCents: number;
  companyCreditCents: number;
  creditHeldCents: number;
  receiptNumber: string | null;
};

const paymentInclude = {
  paymentMethod: { select: { name: true, type: true } },
  company: { select: { name: true } },
  invoice: {
    select: {
      number: true,
      currency: true,
      status: true,
      paidCents: true,
      totalCents: true,
      order: { select: { paymentStatus: true } },
    },
  },
  refunds: { select: { amountCents: true } },
} satisfies Prisma.ClientPaymentInclude;

type PaymentRow = Prisma.ClientPaymentGetPayload<{ include: typeof paymentInclude }>;

function parsePaidAt(value: string | undefined) {
  if (!value) return new Date();
  const day = value.includes("T") ? value : `${value}T00:00:00.000Z`;
  const parsed = new Date(day);
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError("Invalid date", 400, "VALIDATION_ERROR");
  }
  return parsed;
}

function postedOn(paidAt: Date) {
  return new Date(`${paidAt.toISOString().slice(0, 10)}T00:00:00.000Z`);
}

export function invoiceStatusAfterPayment(
  nextPaidCents: number,
  totalCents: number,
  creditedCents = 0,
): InvoiceStatus {
  if (nextPaidCents + creditedCents >= totalCents) return "PAID";
  return "PARTIALLY_PAID";
}

export function orderPaymentStatusAfterPayment(
  nextPaidCents: number,
  totalCents: number,
  creditedCents = 0,
): PaymentStatus {
  if (nextPaidCents <= 0) return "UNPAID";
  if (nextPaidCents + creditedCents >= totalCents) return "PAID";
  return "PARTIAL";
}

export function invoiceStatusAfterRefund(
  nextPaidCents: number,
  totalCents: number,
  current: InvoiceStatus,
  creditedCents = 0,
): InvoiceStatus {
  if (totalCents > 0 && nextPaidCents + creditedCents >= totalCents) return "PAID";
  if (nextPaidCents > 0) return "PARTIALLY_PAID";
  if (current === "OVERDUE") return "OVERDUE";
  return "SENT";
}

export function orderPaymentStatusAfterRefund(
  nextPaidCents: number,
  totalCents: number,
  creditedCents = 0,
): PaymentStatus {
  if (nextPaidCents <= 0) return creditedCents >= totalCents ? "PAID" : "REFUNDED";
  if (nextPaidCents + creditedCents >= totalCents) return "PAID";
  return "PARTIAL";
}

function present(row: PaymentRow, extras: { companyCreditCents?: number; creditHeldCents?: number } = {}): ClientPaymentView {
  return {
    id: row.id,
    invoiceId: row.invoiceId,
    invoiceNumber: row.invoice.number,
    companyId: row.companyId,
    companyName: row.company.name,
    currency: row.invoice.currency,
    kind: row.kind,
    amountCents: row.amountCents,
    paidAt: row.paidAt.toISOString(),
    paymentMethodId: row.paymentMethodId,
    paymentMethodName: row.paymentMethod.name,
    paymentMethodType: row.paymentMethod.type,
    reference: row.reference,
    notes: row.notes,
    createdById: row.createdById,
    createdAt: row.createdAt.toISOString(),
    invoiceStatus: row.invoice.status,
    invoicePaidCents: row.invoice.paidCents,
    invoiceTotalCents: row.invoice.totalCents,
    orderPaymentStatus: row.invoice.order?.paymentStatus ?? null,
    refundOfId: row.refundOfId,
    refundedCents: row.refunds.reduce((sum, refund) => sum + refund.amountCents, 0),
    companyCreditCents: extras.companyCreditCents ?? 0,
    creditHeldCents: extras.creditHeldCents ?? 0,
    receiptNumber: row.receiptNumber,
  };
}

function snapshot(view: ClientPaymentView): Prisma.InputJsonObject {
  return {
    id: view.id,
    invoiceId: view.invoiceId,
    amountCents: view.amountCents,
    invoiceStatus: view.invoiceStatus,
    invoicePaidCents: view.invoicePaidCents,
    orderPaymentStatus: view.orderPaymentStatus,
    paymentMethodType: view.paymentMethodType,
    creditHeldCents: view.creditHeldCents,
    companyCreditCents: view.companyCreditCents,
  };
}

async function creditBalance(tx: Prisma.TransactionClient | typeof prisma, companyId: string) {
  const row = await tx.clientCredit.findUnique({ where: { companyId } });
  return row?.balanceCents ?? 0;
}

async function addCompanyCredit(tx: Prisma.TransactionClient, companyId: string, amountCents: number) {
  if (amountCents <= 0) return creditBalance(tx, companyId);
  const row = await tx.clientCredit.upsert({
    where: { companyId },
    create: { companyId, balanceCents: amountCents },
    update: { balanceCents: { increment: amountCents } },
  });
  return row.balanceCents;
}

async function spendCompanyCredit(tx: Prisma.TransactionClient, companyId: string, amountCents: number) {
  if (amountCents <= 0) return creditBalance(tx, companyId);
  const locked = await tx.$queryRaw<Array<{ balanceCents: number }>>`
    SELECT "balanceCents" FROM "ClientCredit" WHERE "companyId" = ${companyId} FOR UPDATE
  `;
  const current = locked[0]?.balanceCents ?? 0;
  if (current < amountCents) {
    throw new AppError("Not enough client credit", 400, "INSUFFICIENT_CREDIT");
  }
  const row = await tx.clientCredit.update({
    where: { companyId },
    data: { balanceCents: current - amountCents },
  });
  return row.balanceCents;
}

export async function getCompanyCredit(companyId: string) {
  const company = await prisma.company.findFirst({
    where: { id: companyId, deletedAt: null },
    select: { id: true, name: true },
  });
  if (!company) throw new AppError("Company not found", 404, "NOT_FOUND");
  return {
    companyId: company.id,
    companyName: company.name,
    balanceCents: await creditBalance(prisma, company.id),
  };
}

function isIdempotencyConflict(error: unknown) {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
    return false;
  }
  const target = error.meta?.target;
  if (Array.isArray(target)) return target.includes("idempotencyKey");
  if (typeof target === "string") return target.includes("idempotencyKey");
  return true;
}

async function loadPaymentByKey(tx: Prisma.TransactionClient | typeof prisma, idempotencyKey: string) {
  return tx.clientPayment.findUnique({
    where: { idempotencyKey },
    include: paymentInclude,
  });
}

export async function listPayments(query: ListPaymentsQuery) {
  const filters: Prisma.ClientPaymentWhereInput[] = [];
  if (query.invoiceId) filters.push({ invoiceId: query.invoiceId });
  if (query.companyId) filters.push({ companyId: query.companyId });
  const where: Prisma.ClientPaymentWhereInput = filters.length ? { AND: filters } : {};
  const skip = (query.page - 1) * query.limit;
  const [total, rows] = await Promise.all([
    prisma.clientPayment.count({ where }),
    prisma.clientPayment.findMany({
      where,
      include: paymentInclude,
      orderBy: [{ paidAt: "desc" }, { id: "desc" }],
      skip,
      take: query.limit,
    }),
  ]);
  const companyIds = [...new Set(rows.map((row) => row.companyId))];
  const credits = companyIds.length
    ? await prisma.clientCredit.findMany({
        where: { companyId: { in: companyIds } },
        select: { companyId: true, balanceCents: true },
      })
    : [];
  const creditByCompany = new Map(credits.map((row) => [row.companyId, row.balanceCents]));
  return {
    items: rows.map((row) => present(row, { companyCreditCents: creditByCompany.get(row.companyId) ?? 0 })),
    page: query.page,
    limit: query.limit,
    total,
  };
}

/** Record cash or apply client credit against an invoice. */
export async function recordPayment(
  input: CreatePaymentInput,
  actor: Actor,
  idempotencyKey?: string | null,
) {
  const amountCents = assertCents(input.amountCents);
  if (amountCents <= 0) {
    throw new AppError("Amount must be greater than zero", 400, "VALIDATION_ERROR");
  }
  const holdRemainderAsCredit = input.holdRemainderAsCredit === true;
  const key = idempotencyKey?.trim() || null;
  if (key) {
    const existing = await loadPaymentByKey(prisma, key);
    if (existing) {
      return present(existing, { companyCreditCents: await creditBalance(prisma, existing.companyId) });
    }
  }

  try {
    return await prisma.$transaction(async (tx) => {
      if (key) {
        const existing = await loadPaymentByKey(tx, key);
        if (existing) {
          return present(existing, { companyCreditCents: await creditBalance(tx, existing.companyId) });
        }
      }

      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Invoice" WHERE "id" = ${input.invoiceId} FOR UPDATE
      `;
      if (!locked.length) throw new AppError("Invoice not found", 404, "NOT_FOUND");

      const invoice = await tx.invoice.findUnique({
        where: { id: input.invoiceId },
        select: {
          id: true,
          number: true,
          status: true,
          companyId: true,
          orderId: true,
          paidCents: true,
          totalCents: true,
        },
      });
      if (!invoice) throw new AppError("Invoice not found", 404, "NOT_FOUND");
      if (invoice.status === "DRAFT") {
        throw new AppError("Draft invoices cannot take payments", 400, "DRAFT_INVOICE");
      }
      if (invoice.status === "CANCELLED") {
        throw new AppError("Cancelled invoices cannot take payments", 400, "INVOICE_CANCELLED");
      }

      const method = await requireActivePaymentMethod(input.paymentMethodId, tx);
      const isCredit = method.type === "CREDIT";
      if (isCredit && holdRemainderAsCredit) {
        throw new AppError("Client credit cannot hold an overpayment", 400, "VALIDATION_ERROR");
      }

      const creditedCents = await sumInvoiceCreditNotes(tx, invoice.id);
      const balance = invoiceAmountDueCents(invoice.totalCents, invoice.paidCents, creditedCents);
      let appliedCents = amountCents;
      let creditHeldCents = 0;
      if (amountCents > balance) {
        if (isCredit || !holdRemainderAsCredit) {
          throw new AppError("Amount exceeds the invoice balance", 400, "AMOUNT_EXCEEDS_BALANCE");
        }
        if (balance <= 0) {
          throw new AppError("Invoice has no open balance", 400, "AMOUNT_EXCEEDS_BALANCE");
        }
        appliedCents = balance;
        creditHeldCents = amountCents - balance;
      }

      const paidAt = parsePaidAt(input.paidAt);
      const nextPaidCents = invoice.paidCents + appliedCents;
      const nextInvoiceStatus = invoiceStatusAfterPayment(nextPaidCents, invoice.totalCents, creditedCents);
      const nextOrderStatus = orderPaymentStatusAfterPayment(nextPaidCents, invoice.totalCents, creditedCents);

      let companyCreditCents = await creditBalance(tx, invoice.companyId);
      if (isCredit) {
        companyCreditCents = await spendCompanyCredit(tx, invoice.companyId, amountCents);
      }

      const payment = await tx.clientPayment.create({
        data: {
          invoiceId: invoice.id,
          companyId: invoice.companyId,
          kind: "PAYMENT",
          amountCents,
          paidAt,
          paymentMethodId: input.paymentMethodId,
          reference: input.reference === undefined ? null : input.reference?.trim() || null,
          notes: input.notes === undefined ? null : input.notes?.trim() || null,
          createdById: actor.actorId ?? null,
          idempotencyKey: key,
        },
      });

      await tx.invoice.update({
        where: { id: invoice.id },
        data: { paidCents: nextPaidCents, status: nextInvoiceStatus },
      });

      if (invoice.orderId) {
        await tx.order.update({
          where: { id: invoice.orderId },
          data: { paymentStatus: nextOrderStatus },
        });
      }

      if (creditHeldCents > 0) {
        companyCreditCents = await addCompanyCredit(tx, invoice.companyId, creditHeldCents);
      }

      if (!isCredit) {
        await tx.financialTransaction.create({
          data: {
            postedOn: postedOn(paidAt),
            direction: "INCOME",
            polarity: "NORMAL",
            category: "Client payment",
            amountCents,
            sourceType: "PAYMENT",
            sourceId: payment.id,
            companyId: invoice.companyId,
            paymentMethodId: input.paymentMethodId,
            createdById: actor.actorId ?? null,
            memo: invoice.number
              ? `Payment for ${invoice.number}`
              : `Payment for invoice ${invoice.id}`,
          },
        });
      }

      const row = await tx.clientPayment.findUniqueOrThrow({
        where: { id: payment.id },
        include: paymentInclude,
      });
      const view = present(row, { companyCreditCents, creditHeldCents });
      await recordAudit(tx, {
        actorId: actor.actorId,
        action: isCredit ? "payment.apply_credit" : "payment.create",
        entityType: "ClientPayment",
        entityId: payment.id,
        after: snapshot(view),
        ip: actor.ip,
      });
      return view;
    });
  } catch (error) {
    if (key && isIdempotencyConflict(error)) {
      const existing = await loadPaymentByKey(prisma, key);
      if (existing) {
        return present(existing, { companyCreditCents: await creditBalance(prisma, existing.companyId) });
      }
    }
    throw error;
  }
}

/** Refund cash already received on one payment. The invoice balance goes back up. */
export async function refundPayment(
  paymentId: string,
  input: RefundPaymentInput,
  actor: Actor,
  idempotencyKey?: string | null,
) {
  const amountCents = assertCents(input.amountCents);
  if (amountCents <= 0) {
    throw new AppError("Amount must be greater than zero", 400, "VALIDATION_ERROR");
  }
  const key = idempotencyKey?.trim() || null;
  if (key) {
    const existing = await loadPaymentByKey(prisma, key);
    if (existing?.kind === "REFUND") {
      return present(existing, { companyCreditCents: await creditBalance(prisma, existing.companyId) });
    }
    if (existing) throw new AppError("Idempotency key already used", 409, "IDEMPOTENCY_CONFLICT");
  }

  try {
    return await prisma.$transaction(async (tx) => {
      if (key) {
        const existing = await loadPaymentByKey(tx, key);
        if (existing?.kind === "REFUND") {
          return present(existing, { companyCreditCents: await creditBalance(tx, existing.companyId) });
        }
        if (existing) throw new AppError("Idempotency key already used", 409, "IDEMPOTENCY_CONFLICT");
      }

      const original = await tx.clientPayment.findUnique({
        where: { id: paymentId },
        include: {
          refunds: { select: { amountCents: true } },
          paymentMethod: { select: { type: true } },
        },
      });
      if (!original) throw new AppError("Payment not found", 404, "NOT_FOUND");
      if (original.kind !== "PAYMENT") {
        throw new AppError("Only a recorded payment can be refunded", 400, "NOT_REFUNDABLE");
      }

      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Invoice" WHERE "id" = ${original.invoiceId} FOR UPDATE
      `;
      if (!locked.length) throw new AppError("Invoice not found", 404, "NOT_FOUND");

      const invoice = await tx.invoice.findUnique({
        where: { id: original.invoiceId },
        select: {
          id: true,
          number: true,
          status: true,
          companyId: true,
          orderId: true,
          paidCents: true,
          totalCents: true,
        },
      });
      if (!invoice) throw new AppError("Invoice not found", 404, "NOT_FOUND");
      if (invoice.status === "DRAFT" || invoice.status === "CANCELLED") {
        throw new AppError("This invoice cannot be refunded", 400, "NOT_REFUNDABLE");
      }

      const alreadyRefunded = original.refunds.reduce((sum, refund) => sum + refund.amountCents, 0);
      const remaining = original.amountCents - alreadyRefunded;
      if (amountCents > remaining || amountCents > invoice.paidCents) {
        throw new AppError("Refund exceeds the amount received", 400, "AMOUNT_EXCEEDS_RECEIVED");
      }

      const refundMethod = await requireActivePaymentMethod(input.paymentMethodId, tx);
      const originalWasCredit = original.paymentMethod.type === "CREDIT";
      if (originalWasCredit && refundMethod.type !== "CREDIT") {
        throw new AppError("Refund a credit application with the client credit method", 400, "VALIDATION_ERROR");
      }
      if (!originalWasCredit && refundMethod.type === "CREDIT") {
        throw new AppError("Cash refunds cannot use the client credit method", 400, "VALIDATION_ERROR");
      }

      const paidAt = parsePaidAt(input.paidAt);
      const creditedCents = await sumInvoiceCreditNotes(tx, invoice.id);
      const nextPaidCents = invoice.paidCents - amountCents;
      const nextInvoiceStatus = invoiceStatusAfterRefund(
        nextPaidCents,
        invoice.totalCents,
        invoice.status,
        creditedCents,
      );
      const nextOrderStatus = orderPaymentStatusAfterRefund(
        nextPaidCents,
        invoice.totalCents,
        creditedCents,
      );

      const refund = await tx.clientPayment.create({
        data: {
          invoiceId: invoice.id,
          companyId: invoice.companyId,
          kind: "REFUND",
          amountCents,
          paidAt,
          paymentMethodId: input.paymentMethodId,
          reference: input.reference === undefined ? null : input.reference?.trim() || null,
          notes: input.notes === undefined ? null : input.notes?.trim() || null,
          createdById: actor.actorId ?? null,
          refundOfId: original.id,
          idempotencyKey: key,
        },
      });

      await tx.invoice.update({
        where: { id: invoice.id },
        data: { paidCents: nextPaidCents, status: nextInvoiceStatus },
      });

      if (invoice.orderId) {
        await tx.order.update({
          where: { id: invoice.orderId },
          data: { paymentStatus: nextOrderStatus },
        });
      }

      let companyCreditCents = await creditBalance(tx, invoice.companyId);
      if (originalWasCredit) {
        companyCreditCents = await addCompanyCredit(tx, invoice.companyId, amountCents);
      } else {
        await tx.financialTransaction.create({
          data: {
            postedOn: postedOn(paidAt),
            direction: "INCOME",
            polarity: "REVERSAL",
            category: "Client refund",
            amountCents,
            sourceType: "REFUND",
            sourceId: refund.id,
            companyId: invoice.companyId,
            paymentMethodId: input.paymentMethodId,
            createdById: actor.actorId ?? null,
            memo: invoice.number ? `Refund for ${invoice.number}` : `Refund for invoice ${invoice.id}`,
          },
        });
      }

      const row = await tx.clientPayment.findUniqueOrThrow({
        where: { id: refund.id },
        include: paymentInclude,
      });
      const view = present(row, { companyCreditCents });
      await recordAudit(tx, {
        actorId: actor.actorId,
        action: "payment.refund",
        entityType: "ClientPayment",
        entityId: refund.id,
        after: { ...snapshot(view), refundOfId: original.id },
        ip: actor.ip,
      });
      return view;
    });
  } catch (error) {
    if (key && isIdempotencyConflict(error)) {
      const existing = await loadPaymentByKey(prisma, key);
      if (existing?.kind === "REFUND") {
        return present(existing, { companyCreditCents: await creditBalance(prisma, existing.companyId) });
      }
    }
    throw error;
  }
}

/**
 * Download a payment receipt PDF. Allocates a stable receipt number on first request.
 */
export async function getPaymentPdf(id: string) {
  const existing = await prisma.clientPayment.findUnique({
    where: { id },
    include: paymentInclude,
  });
  if (!existing) throw new AppError("Payment not found", 404, "NOT_FOUND");

  let receiptNumber = existing.receiptNumber;
  if (!receiptNumber) {
    receiptNumber = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string; receiptNumber: string | null }>>`
        SELECT "id", "receiptNumber" FROM "ClientPayment" WHERE "id" = ${id} FOR UPDATE
      `;
      const row = locked[0];
      if (!row) throw new AppError("Payment not found", 404, "NOT_FOUND");
      if (row.receiptNumber) return row.receiptNumber;
      const allocated = await allocateNumber(tx, "receipt");
      await tx.clientPayment.update({
        where: { id },
        data: { receiptNumber: allocated },
      });
      return allocated;
    });
  }

  const settings = await getCompanySettings();
  const buffer = await renderPaymentReceiptPdf({
    receiptNumber,
    kind: existing.kind,
    amountCents: existing.amountCents,
    currency: existing.invoice.currency,
    paidAt: existing.paidAt.toISOString(),
    paymentMethodName: existing.paymentMethod.name,
    invoiceNumber: existing.invoice.number,
    companyName: existing.company.name,
    reference: existing.reference,
    notes: existing.notes,
    seller: settings,
  });

  return {
    buffer,
    filename: paymentReceiptPdfFilename(receiptNumber, existing.id),
    receiptNumber,
  };
}
