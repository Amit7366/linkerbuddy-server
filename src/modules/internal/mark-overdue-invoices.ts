import type { InvoiceStatus } from "@prisma/client";
import { getCompanySettings } from "@/modules/crm/company-settings.js";
import { prisma } from "@/lib/prisma.js";
import { dateKeyInZone } from "@/lib/timezone.js";
import { invoiceAmountDueCents } from "@/modules/finance/invoice-balance.js";
import { safeTimeZone } from "@/modules/finance/overview.js";

const OVERDUE_SOURCE_STATUSES: InvoiceStatus[] = ["SENT", "VIEWED", "PARTIALLY_PAID"];

export type MarkOverdueResult = {
  scanned: number;
  marked: number;
  alreadySettled: number;
  today: string;
  timezone: string;
};

/**
 * Mark open unpaid invoices past due as OVERDUE.
 * Safe to run twice: already-OVERDUE rows are not selected again.
 */
export async function markOverdueInvoices(now = new Date()): Promise<MarkOverdueResult> {
  const settings = await getCompanySettings();
  const timezone = safeTimeZone(settings.timezone);
  const today = dateKeyInZone(now, timezone);
  const todayUtc = new Date(`${today}T00:00:00.000Z`);

  const candidates = await prisma.invoice.findMany({
    where: {
      status: { in: OVERDUE_SOURCE_STATUSES },
      dueDate: { lt: todayUtc },
    },
    select: {
      id: true,
      totalCents: true,
      paidCents: true,
      creditNotes: { select: { amountCents: true } },
    },
  });

  const toMark: string[] = [];
  let alreadySettled = 0;
  for (const invoice of candidates) {
    const creditedCents = invoice.creditNotes.reduce((sum, note) => sum + note.amountCents, 0);
    const due = invoiceAmountDueCents(invoice.totalCents, invoice.paidCents, creditedCents);
    if (due <= 0) {
      alreadySettled += 1;
      continue;
    }
    toMark.push(invoice.id);
  }

  if (toMark.length) {
    await prisma.invoice.updateMany({
      where: {
        id: { in: toMark },
        status: { in: OVERDUE_SOURCE_STATUSES },
      },
      data: { status: "OVERDUE" },
    });
  }

  return {
    scanned: candidates.length,
    marked: toMark.length,
    alreadySettled,
    today,
    timezone,
  };
}
