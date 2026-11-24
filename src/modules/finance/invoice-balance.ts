import type { InvoiceStatus, PaymentStatus, Prisma } from "@prisma/client";

/** Amount still owed after payments and credit notes. */
export function invoiceAmountDueCents(totalCents: number, paidCents: number, creditedCents: number) {
  return Math.max(0, totalCents - creditedCents - paidCents);
}

/** Remaining room for new credit notes (total minus existing notes). */
export function invoiceCreditableCents(totalCents: number, creditedCents: number) {
  return Math.max(0, totalCents - creditedCents);
}

export async function sumInvoiceCreditNotes(tx: Prisma.TransactionClient, invoiceId: string) {
  const result = await tx.creditNote.aggregate({
    where: { invoiceId },
    _sum: { amountCents: true },
  });
  return result._sum.amountCents ?? 0;
}

export function invoiceStatusAfterSettlement(
  paidCents: number,
  totalCents: number,
  creditedCents: number,
  current: InvoiceStatus,
): InvoiceStatus {
  const due = invoiceAmountDueCents(totalCents, paidCents, creditedCents);
  if (due <= 0 && totalCents > 0) return "PAID";
  if (paidCents > 0) return "PARTIALLY_PAID";
  if (current === "OVERDUE") return "OVERDUE";
  if (current === "VIEWED") return "VIEWED";
  if (current === "PAID") return "SENT";
  return current === "DRAFT" || current === "CANCELLED" ? current : "SENT";
}

export function orderPaymentStatusAfterSettlement(
  paidCents: number,
  totalCents: number,
  creditedCents: number,
): PaymentStatus {
  const due = invoiceAmountDueCents(totalCents, paidCents, creditedCents);
  if (paidCents <= 0 && due > 0) return "UNPAID";
  if (due <= 0) return "PAID";
  return "PARTIAL";
}
