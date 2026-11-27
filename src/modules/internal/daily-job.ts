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
import { sendScheduledReports, type SendScheduledReportsResult } from "./send-scheduled-reports.js";
import { dispatchWebhooks, type DispatchWebhooksResult } from "@/modules/crm/webhooks.js";
import { sendCampaigns, type SendCampaignsResult } from "@/modules/crm/campaign-send.js";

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
  scheduledReports: SendScheduledReportsResult;
  /** F-063: queued webhooks plus up to 3 retries of failed ones. */
  webhooks: DispatchWebhooksResult;
  /** F-061: queued campaign email, a capped batch per run, each member at most once. */
  campaigns: SendCampaignsResult;
};

/**
 * Host cron entrypoint: overdue status, reminders, recurring expenses, recurring invoice drafts,
 * weekly saved-report emails, webhook retries, and campaign email.
 */
export async function runDailyJob(now = new Date()): Promise<DailyJobResult> {
  const overdue = await markOverdueInvoices(now);
  const reminders = await sendOverdueReminders(now);
  const recurringExpenses = await createRecurringExpenses(now);
  const recurringInvoices = await createRecurringInvoices(now);
  const scheduledReports = await sendScheduledReports(now);
  const webhooks = await dispatchWebhooks({ retries: true, now });
  const campaigns = await sendCampaigns(now);
  return {
    ranAt: now.toISOString(),
    overdue,
    reminders,
    recurringExpenses,
    recurringInvoices,
    scheduledReports,
    webhooks,
    campaigns,
  };
}
