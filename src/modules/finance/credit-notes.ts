import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma.js";
import { recordAudit } from "@/lib/audit.js";
import { allocateNumber } from "@/lib/document-sequence.js";
import { assertCents } from "@/lib/money.js";
import { AppError } from "@/utils/appError.js";
import {
  invoiceCreditableCents,
  invoiceStatusAfterSettlement,
  orderPaymentStatusAfterSettlement,
  sumInvoiceCreditNotes,
} from "./invoice-balance.js";
import type { CreateCreditNoteInput } from "./finance.validation.js";

type Actor = { actorId?: string | null; ip?: string | null };

export type CreditNoteView = {
  id: string;
  number: string;
  invoiceId: string;
  invoiceNumber: string | null;
  companyId: string;
  companyName: string;
  currency: string;
  amountCents: number;
  reason: string;
  createdById: string | null;
  createdAt: string;
  invoiceStatus: string;
  invoicePaidCents: number;
  invoiceTotalCents: number;
  invoiceCreditedCents: number;
  invoiceBalanceCents: number;
};

function present(
  row: {
    id: string;
    number: string;
    invoiceId: string;
    amountCents: number;
    reason: string;
    createdById: string | null;
    createdAt: Date;
    invoice: {
      number: string | null;
      currency: string;
      status: string;
      paidCents: number;
      totalCents: number;
      companyId: string;
      company: { name: string };
    };
  },
  creditedCents: number,
): CreditNoteView {
  const balanceCents = Math.max(0, row.invoice.totalCents - creditedCents - row.invoice.paidCents);
  return {
    id: row.id,
    number: row.number,
    invoiceId: row.invoiceId,
    invoiceNumber: row.invoice.number,
    companyId: row.invoice.companyId,
    companyName: row.invoice.company.name,
    currency: row.invoice.currency,
    amountCents: row.amountCents,
    reason: row.reason,
    createdById: row.createdById,
    createdAt: row.createdAt.toISOString(),
    invoiceStatus: row.invoice.status,
    invoicePaidCents: row.invoice.paidCents,
    invoiceTotalCents: row.invoice.totalCents,
    invoiceCreditedCents: creditedCents,
    invoiceBalanceCents: balanceCents,
  };
}

/**
 * Issue a credit note against a sent/paid invoice.
 * Posts one INCOME + REVERSAL ledger row and lowers the amount due.
 */
export async function createCreditNote(invoiceId: string, input: CreateCreditNoteInput, actor: Actor = {}) {
  const amountCents = assertCents(input.amountCents);
  const reason = input.reason.trim();
  if (!reason) throw new AppError("Reason is required", 400, "VALIDATION_ERROR");

  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "Invoice" WHERE "id" = ${invoiceId} FOR UPDATE
    `;
    if (!locked.length) throw new AppError("Invoice not found", 404, "NOT_FOUND");

    const invoice = await tx.invoice.findUnique({
      where: { id: invoiceId },
      select: {
        id: true,
        number: true,
        status: true,
        companyId: true,
        orderId: true,
        paidCents: true,
        totalCents: true,
        currency: true,
        company: { select: { name: true } },
      },
    });
    if (!invoice) throw new AppError("Invoice not found", 404, "NOT_FOUND");
    if (invoice.status === "DRAFT") {
      throw new AppError("Draft invoices cannot take credit notes", 400, "DRAFT_INVOICE");
    }
    if (invoice.status === "CANCELLED") {
      throw new AppError("Cancelled invoices cannot take credit notes", 400, "INVOICE_CANCELLED");
    }

    const existingCredited = await sumInvoiceCreditNotes(tx, invoice.id);
    const remaining = invoiceCreditableCents(invoice.totalCents, existingCredited);
    if (amountCents > remaining) {
      throw new AppError("Credit note exceeds the remaining invoice total", 400, "AMOUNT_EXCEEDS_TOTAL");
    }

    const number = await allocateNumber(tx, "credit_note");
    const note = await tx.creditNote.create({
      data: {
        number,
        invoiceId: invoice.id,
        amountCents,
        reason,
        createdById: actor.actorId ?? null,
      },
    });

    const creditedCents = existingCredited + amountCents;
    const nextStatus = invoiceStatusAfterSettlement(
      invoice.paidCents,
      invoice.totalCents,
      creditedCents,
      invoice.status,
    );
    const nextOrderStatus = orderPaymentStatusAfterSettlement(
      invoice.paidCents,
      invoice.totalCents,
      creditedCents,
    );

    await tx.invoice.update({
      where: { id: invoice.id },
      data: { status: nextStatus },
    });

    if (invoice.orderId) {
      await tx.order.update({
        where: { id: invoice.orderId },
        data: { paymentStatus: nextOrderStatus },
      });
    }

    await tx.financialTransaction.create({
      data: {
        postedOn: new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`),
        direction: "INCOME",
        polarity: "REVERSAL",
        category: "Credit note",
        amountCents,
        sourceType: "CREDIT_NOTE",
        sourceId: note.id,
        companyId: invoice.companyId,
        createdById: actor.actorId ?? null,
        memo: `${number} on ${invoice.number ?? invoice.id}: ${reason}`.slice(0, 500),
      },
    });

    const view = present(
      {
        ...note,
        invoice: {
          number: invoice.number,
          currency: invoice.currency,
          status: nextStatus,
          paidCents: invoice.paidCents,
          totalCents: invoice.totalCents,
          companyId: invoice.companyId,
          company: invoice.company,
        },
      },
      creditedCents,
    );

    await recordAudit(tx, {
      actorId: actor.actorId,
      action: "credit_note.create",
      entityType: "CreditNote",
      entityId: note.id,
      after: {
        id: view.id,
        number: view.number,
        invoiceId: view.invoiceId,
        amountCents: view.amountCents,
        invoiceStatus: view.invoiceStatus,
        invoiceCreditedCents: view.invoiceCreditedCents,
        invoiceBalanceCents: view.invoiceBalanceCents,
      } satisfies Prisma.InputJsonObject,
      ip: actor.ip,
    });

    return view;
  });
}

export async function listCreditNotesForInvoice(invoiceId: string) {
  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    select: { id: true },
  });
  if (!invoice) throw new AppError("Invoice not found", 404, "NOT_FOUND");

  const rows = await prisma.creditNote.findMany({
    where: { invoiceId },
    include: {
      invoice: {
        select: {
          number: true,
          currency: true,
          status: true,
          paidCents: true,
          totalCents: true,
          companyId: true,
          company: { select: { name: true } },
        },
      },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  const creditedCents = rows.reduce((sum, row) => sum + row.amountCents, 0);
  return {
    items: rows.map((row) => present(row, creditedCents)),
    creditedCents,
  };
}
