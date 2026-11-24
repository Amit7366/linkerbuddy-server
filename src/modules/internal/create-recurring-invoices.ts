import { Role, type Prisma } from "@prisma/client";
import { getCompanySettings } from "@/modules/crm/company-settings.js";
import { recordAudit } from "@/lib/audit.js";
import { addOneMonthKey, dateKeyFromUtcDate, utcDateFromKey } from "@/lib/calendar-date.js";
import { prisma } from "@/lib/prisma.js";
import { dateKeyInZone } from "@/lib/timezone.js";
import { computeInvoiceTotals } from "@/modules/finance/invoice-totals.js";
import { sendInvoice } from "@/modules/finance/invoices.js";
import { safeTimeZone } from "@/modules/finance/overview.js";
import { parseInvoiceRecurringTemplate } from "@/modules/finance/recurring-template.js";

export type CreateRecurringInvoicesResult = {
  due: number;
  created: number;
  sent: number;
  skipped: number;
  failed: number;
  today: string;
  timezone: string;
};

function addDaysKey(value: string, days: number) {
  const base = utcDateFromKey(value);
  base.setUTCDate(base.getUTCDate() + days);
  return dateKeyFromUtcDate(base);
}

/**
 * Create one DRAFT invoice per due monthly INVOICE rule, then advance nextRunOn.
 * autoSend defaults to false. Two runs the same day create one draft.
 */
export async function createRecurringInvoices(now = new Date()): Promise<CreateRecurringInvoicesResult> {
  const settings = await getCompanySettings();
  const timezone = safeTimeZone(settings.timezone);
  const today = dateKeyInZone(now, timezone);
  const todayUtc = utcDateFromKey(today);

  const dueRules = await prisma.recurringRule.findMany({
    where: {
      target: "INVOICE",
      active: true,
      nextRunOn: { lte: todayUtc },
    },
    select: { id: true },
    orderBy: [{ nextRunOn: "asc" }, { id: "asc" }],
  });

  let created = 0;
  let sent = 0;
  let skipped = 0;
  let failed = 0;

  for (const { id } of dueRules) {
    try {
      const result = await prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<
          Array<{ id: string; nextRunOn: Date; template: Prisma.JsonValue; active: boolean }>
        >`
          SELECT "id", "nextRunOn", "template", "active"
          FROM "RecurringRule"
          WHERE "id" = ${id}
          FOR UPDATE
        `;
        const rule = locked[0];
        if (!rule || !rule.active) return { created: false as const };
        const runOn = dateKeyFromUtcDate(rule.nextRunOn);
        if (runOn > today) return { created: false as const };

        const template = parseInvoiceRecurringTemplate(rule.template);
        const company = await tx.company.findFirst({
          where: { id: template.companyId, deletedAt: null },
          select: { id: true },
        });
        if (!company) throw new Error("Company is missing or deleted");

        const totals = computeInvoiceTotals(template.lines, { defaultTaxBps: settings.defaultTaxBps });
        const dueDate = addDaysKey(runOn, template.paymentTermsDays);

        const invoice = await tx.invoice.create({
          data: {
            status: "DRAFT",
            number: null,
            companyId: template.companyId,
            contactId: template.contactId ?? null,
            leadId: template.leadId ?? null,
            currency: template.currency.toLowerCase(),
            issueDate: utcDateFromKey(runOn),
            dueDate: utcDateFromKey(dueDate),
            notes: template.notes ?? null,
            terms: template.terms ?? null,
            subtotalCents: totals.subtotalCents,
            discountCents: totals.discountCents,
            taxCents: totals.taxCents,
            totalCents: totals.totalCents,
            paidCents: 0,
            createdById: null,
            lines: {
              create: totals.lines.map((line) => ({
                position: line.position,
                description: line.description,
                quantity: line.quantity,
                unitPriceCents: line.unitPriceCents,
                discountCents: line.discountCents,
                taxBps: line.taxBps,
                lineTotalCents: line.lineTotalCents,
                listingId: line.listingId,
                serviceType: line.serviceType,
              })),
            },
          },
          select: { id: true },
        });

        const nextRunOn = utcDateFromKey(addOneMonthKey(runOn));
        await tx.recurringRule.update({
          where: { id: rule.id },
          data: { nextRunOn },
        });

        await recordAudit(tx, {
          actorId: null,
          action: "invoice.recurring_create",
          entityType: "Invoice",
          entityId: invoice.id,
          after: {
            recurringRuleId: rule.id,
            issueDate: runOn,
            nextRunOn: dateKeyFromUtcDate(nextRunOn),
            autoSend: template.autoSend,
          },
        });

        return {
          created: true as const,
          invoiceId: invoice.id,
          autoSend: Boolean(template.autoSend),
        };
      });

      if (!result.created) {
        skipped += 1;
        continue;
      }

      created += 1;

      if (result.autoSend) {
        try {
          const dispatched = await sendInvoice(
            result.invoiceId,
            { actorId: null },
            { userId: "system", role: Role.SUPER_ADMIN },
          );
          if (dispatched.status !== "DRAFT") sent += 1;
        } catch {
          // Draft remains; next human send can finish delivery.
        }
      }
    } catch {
      failed += 1;
    }
  }

  return {
    due: dueRules.length,
    created,
    sent,
    skipped,
    failed,
    today,
    timezone,
  };
}
