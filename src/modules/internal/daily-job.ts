import {
  createRecurringExpenses,
  type CreateRecurringExpensesResult,
} from "./create-recurring-expenses.js";
import {
  createRecurringInvoices,
  type CreateRecurringInvoicesResult,
} from "./create-recurring-invoices.js";
import { markOverdueInvoices, type MarkOverdueResult } from "./mark-overdue-invoices.js";
import { sendOverdueReminders, type SendOverdueRemindersResult } from "./send-overdue-reminders.js";

export type DailyJobResult = {
  ranAt: string;
  /**
   * One process on one host. Cron may call this twice; each step must be idempotent.
   * Do not run two API replicas that both receive the same cron until this moves to a single worker.
   */
  overdue: MarkOverdueResult;
  reminders: SendOverdueRemindersResult;
  recurringExpenses: CreateRecurringExpensesResult;
  recurringInvoices: CreateRecurringInvoicesResult;
};

/**
 * Host cron entrypoint: overdue status, reminders, recurring expenses, recurring invoice drafts.
 */
export async function runDailyJob(now = new Date()): Promise<DailyJobResult> {
  const overdue = await markOverdueInvoices(now);
  const reminders = await sendOverdueReminders(now);
  const recurringExpenses = await createRecurringExpenses(now);
  const recurringInvoices = await createRecurringInvoices(now);
  return {
    ranAt: now.toISOString(),
    overdue,
    reminders,
    recurringExpenses,
    recurringInvoices,
  };
}
