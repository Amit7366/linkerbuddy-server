import type { Prisma } from "@prisma/client";
import { getCompanySettings } from "@/modules/crm/company-settings.js";
import { recordAudit } from "@/lib/audit.js";
import { addOneMonthKey, dateKeyFromUtcDate, utcDateFromKey } from "@/lib/calendar-date.js";
import { formatMoneyLabel } from "@/lib/money.js";
import { prisma } from "@/lib/prisma.js";
import { notifyExpensePending } from "@/modules/crm/notifications.js";
import { dateKeyInZone } from "@/lib/timezone.js";
import { safeTimeZone } from "@/modules/finance/overview.js";
import { parseExpenseRecurringTemplate } from "@/modules/finance/recurring-template.js";

export type CreateRecurringExpensesResult = {
  due: number;
  created: number;
  skipped: number;
  failed: number;
  today: string;
  timezone: string;
};

/**
 * Create one PENDING expense per due monthly EXPENSE rule, then advance nextRunOn.
 * Safe to run twice the same day: after the first run nextRunOn is in the future.
 */
export async function createRecurringExpenses(now = new Date()): Promise<CreateRecurringExpensesResult> {
  const settings = await getCompanySettings();
  const timezone = safeTimeZone(settings.timezone);
  const today = dateKeyInZone(now, timezone);
  const todayUtc = utcDateFromKey(today);

  const dueRules = await prisma.recurringRule.findMany({
    where: {
      target: "EXPENSE",
      active: true,
      nextRunOn: { lte: todayUtc },
    },
    select: { id: true },
    orderBy: [{ nextRunOn: "asc" }, { id: "asc" }],
  });

  let created = 0;
  let skipped = 0;
  let failed = 0;

  for (const { id } of dueRules) {
    try {
      const made = await prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string; nextRunOn: Date; template: Prisma.JsonValue; active: boolean }>>`
          SELECT "id", "nextRunOn", "template", "active"
          FROM "RecurringRule"
          WHERE "id" = ${id}
          FOR UPDATE
        `;
        const rule = locked[0];
        if (!rule || !rule.active) return false;
        const runOn = dateKeyFromUtcDate(rule.nextRunOn);
        if (runOn > today) return false;

        const template = parseExpenseRecurringTemplate(rule.template);
        const category = await tx.expenseCategory.findUnique({
          where: { id: template.categoryId },
          select: { id: true, active: true, name: true },
        });
        if (!category?.active) {
          throw new Error("Expense category is missing or inactive");
        }
        if (template.paymentMethodId) {
          const method = await tx.paymentMethod.findUnique({
            where: { id: template.paymentMethodId },
            select: { id: true, active: true, type: true },
          });
          if (!method?.active || method.type === "CREDIT") {
            throw new Error("Payment method is missing, inactive, or invalid for expenses");
          }
        }

        const expense = await tx.expense.create({
          data: {
            categoryId: template.categoryId,
            vendorName: template.vendorName,
            companyId: template.companyId ?? null,
            orderId: template.orderId ?? null,
            amountCents: template.amountCents,
            taxCents: template.taxCents ?? 0,
            expenseDate: utcDateFromKey(runOn),
            paymentMethodId: template.paymentMethodId ?? null,
            notes: template.notes ?? null,
            status: "PENDING",
            createdById: null,
          },
          select: { id: true, vendorName: true, amountCents: true, taxCents: true },
        });

        const nextRunOn = utcDateFromKey(addOneMonthKey(runOn));
        await tx.recurringRule.update({
          where: { id: rule.id },
          data: { nextRunOn },
        });

        await recordAudit(tx, {
          actorId: null,
          action: "expense.recurring_create",
          entityType: "Expense",
          entityId: expense.id,
          after: {
            recurringRuleId: rule.id,
            expenseDate: runOn,
            nextRunOn: dateKeyFromUtcDate(nextRunOn),
          },
        });

        await notifyExpensePending(tx, {
          createdById: null,
          vendorName: expense.vendorName,
          categoryName: category.name,
          amountLabel: formatMoneyLabel(expense.amountCents + expense.taxCents, settings.currency),
        });

        return true;
      });

      if (made) created += 1;
      else skipped += 1;
    } catch {
      failed += 1;
    }
  }

  return {
    due: dueRules.length,
    created,
    skipped,
    failed,
    today,
    timezone,
  };
}
