import { randomUUID } from "node:crypto";
import type { PaymentStatus, Prisma } from "@prisma/client";

function postedOn(value = new Date()) {
  return new Date(`${value.toISOString().slice(0, 10)}T00:00:00.000Z`);
}

/** Super-admin correction of order payment status. Skips a zero-cent order so the ledger stays positive. */
export async function writePaymentStatusAdjustment(
  tx: Prisma.TransactionClient,
  input: {
    orderNumber: string;
    amountCents: number;
    companyId: string | null;
    before: PaymentStatus;
    after: PaymentStatus;
    actorId?: string | null;
  },
) {
  if (input.amountCents <= 0) return null;
  const polarity = input.after === "PAID" ? "NORMAL" : input.before === "PAID" ? "REVERSAL" : "NORMAL";
  return tx.financialTransaction.create({
    data: {
      postedOn: postedOn(),
      direction: "INCOME",
      polarity,
      category: "Payment status override",
      amountCents: input.amountCents,
      sourceType: "ADJUSTMENT",
      sourceId: randomUUID(),
      companyId: input.companyId,
      createdById: input.actorId ?? null,
      memo: `Order ${input.orderNumber} payment ${input.before} → ${input.after}`,
    },
  });
}

/** Super-admin ledger correction. amountCents stays positive; polarity carries the sign. */
export async function writeAdjustment(
  tx: Prisma.TransactionClient,
  input: {
    postedOn?: Date;
    direction: "INCOME" | "EXPENSE";
    polarity?: "NORMAL" | "REVERSAL";
    category: string;
    amountCents: number;
    companyId?: string | null;
    paymentMethodId?: string | null;
    memo: string;
    actorId?: string | null;
  },
) {
  if (input.amountCents <= 0) return null;
  return tx.financialTransaction.create({
    data: {
      postedOn: postedOn(input.postedOn),
      direction: input.direction,
      polarity: input.polarity ?? "NORMAL",
      category: input.category,
      amountCents: input.amountCents,
      sourceType: "ADJUSTMENT",
      sourceId: randomUUID(),
      companyId: input.companyId ?? null,
      paymentMethodId: input.paymentMethodId ?? null,
      createdById: input.actorId ?? null,
      memo: input.memo,
    },
  });
}

/** One EXPENSE row for an approved expense (amount + tax). Unique on (EXPENSE, expense.id). */
export async function writeApprovedExpenseLedger(
  tx: Prisma.TransactionClient,
  input: {
    expenseId: string;
    expenseDate: Date;
    vendorName: string;
    categoryName: string;
    amountCents: number;
    taxCents: number;
    companyId: string | null;
    actorId?: string | null;
  },
) {
  const amountCents = input.amountCents + input.taxCents;
  if (amountCents <= 0) return null;
  return tx.financialTransaction.create({
    data: {
      postedOn: postedOn(input.expenseDate),
      direction: "EXPENSE",
      polarity: "NORMAL",
      category: input.categoryName,
      amountCents,
      sourceType: "EXPENSE",
      sourceId: input.expenseId,
      companyId: input.companyId,
      createdById: input.actorId ?? null,
      memo: input.vendorName,
    },
  });
}
