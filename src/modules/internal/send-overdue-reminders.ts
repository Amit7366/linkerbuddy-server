import { Role } from "@prisma/client";
import { getCompanySettings } from "@/modules/crm/company-settings.js";
import { renderInvoiceReminderEmail } from "@/modules/crm/email-templates.js";
import { sendQuietMail } from "@/lib/mailer.js";
import { prisma } from "@/lib/prisma.js";
import { invoiceAmountDueCents } from "@/modules/finance/invoice-balance.js";
import { getInvoicePdf } from "@/modules/finance/invoices.js";
import { resolveInvoiceRecipient } from "@/modules/finance/invoice-recipient.js";

const REMINDER_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
const SYSTEM_VIEWER = { userId: "system", role: Role.SUPER_ADMIN };

export type SendOverdueRemindersResult = {
  candidates: number;
  sent: number;
  skippedNoEmail: number;
  skippedRecent: number;
  skippedSettled: number;
  failed: number;
};

function moneyLabel(cents: number, currency: string) {
  const code = currency.trim().toUpperCase() || "USD";
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: code }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${code}`;
  }
}

function dateOnly(value: Date) {
  return value.toISOString().slice(0, 10);
}

/**
 * Email overdue invoices with a contact address at most once every 7 days.
 * Records InvoiceReminder only after a successful send so a failed SMTP attempt can retry.
 */
export async function sendOverdueReminders(now = new Date()): Promise<SendOverdueRemindersResult> {
  const since = new Date(now.getTime() - REMINDER_COOLDOWN_MS);
  const settings = await getCompanySettings();

  const invoices = await prisma.invoice.findMany({
    where: { status: "OVERDUE" },
    select: {
      id: true,
      number: true,
      currency: true,
      dueDate: true,
      totalCents: true,
      paidCents: true,
      contactId: true,
      leadId: true,
      company: { select: { name: true, email: true } },
      contact: { select: { name: true } },
      creditNotes: { select: { amountCents: true } },
      reminders: {
        where: { sentAt: { gte: since } },
        select: { id: true },
        take: 1,
      },
    },
    orderBy: [{ dueDate: "asc" }, { id: "asc" }],
  });

  let sent = 0;
  let skippedNoEmail = 0;
  let skippedRecent = 0;
  let skippedSettled = 0;
  let failed = 0;

  for (const invoice of invoices) {
    if (invoice.reminders.length) {
      skippedRecent += 1;
      continue;
    }

    const creditedCents = invoice.creditNotes.reduce((sum, note) => sum + note.amountCents, 0);
    const balanceCents = invoiceAmountDueCents(invoice.totalCents, invoice.paidCents, creditedCents);
    if (balanceCents <= 0) {
      skippedSettled += 1;
      continue;
    }

    const recipient = await resolveInvoiceRecipient(invoice);
    if (!recipient.to) {
      skippedNoEmail += 1;
      continue;
    }

    // Claim the reminder window before sending so a second same-day job run skips this invoice.
    const claim = await prisma.$transaction(async (tx) => {
      const recent = await tx.invoiceReminder.findFirst({
        where: { invoiceId: invoice.id, sentAt: { gte: since } },
        select: { id: true },
      });
      if (recent) return null;
      return tx.invoiceReminder.create({
        data: { invoiceId: invoice.id, sentAt: now },
        select: { id: true },
      });
    });

    if (!claim) {
      skippedRecent += 1;
      continue;
    }

    try {
      const copy = await renderInvoiceReminderEmail({
        recipientName: recipient.name,
        invoiceNumber: invoice.number ?? "Invoice",
        dueDate: dateOnly(invoice.dueDate),
        balanceLabel: moneyLabel(balanceCents, invoice.currency),
        totalLabel: moneyLabel(invoice.totalCents, invoice.currency),
        sellerName: settings.legalName,
      });

      let attachments: Array<{ filename: string; content: Buffer; contentType: string }> | undefined;
      try {
        const pdf = await getInvoicePdf(invoice.id, SYSTEM_VIEWER);
        attachments = [{ filename: pdf.filename, content: pdf.buffer, contentType: "application/pdf" }];
      } catch {
        attachments = undefined;
      }

      const ok = await sendQuietMail({
        to: recipient.to,
        subject: copy.subject,
        text: copy.text,
        html: copy.html,
        attachments,
      });

      if (ok) {
        sent += 1;
      } else {
        // SMTP skipped or failed — release the claim so a later run can retry.
        await prisma.invoiceReminder.delete({ where: { id: claim.id } }).catch(() => undefined);
        failed += 1;
      }
    } catch {
      await prisma.invoiceReminder.delete({ where: { id: claim.id } }).catch(() => undefined);
      failed += 1;
    }
  }

  return {
    candidates: invoices.length,
    sent,
    skippedNoEmail,
    skippedRecent,
    skippedSettled,
    failed,
  };
}
