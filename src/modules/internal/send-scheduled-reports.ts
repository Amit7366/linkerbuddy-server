import { escapeHtml } from "@/lib/email-templates.js";
import { sendQuietMail } from "@/lib/mailer.js";
import { hasPermission, recordScope } from "@/lib/permissions.js";
import { prisma } from "@/lib/prisma.js";
import { dateKeyInZone, zonedParts } from "@/lib/timezone.js";
import { STAFF_TIMEZONE } from "@/modules/calls/calls.constants.js";
import { reportDefinitionSchema, reportResultCsv, runReportDefinition } from "@/modules/crm/saved-reports.js";

/**
 * F-057 / T-091: email each weekly saved report's CSV to the person who saved it.
 *
 * Runs from the daily job. Each schedule sends once per week: the first run on or after Monday
 * (staff timezone) claims a `SavedReportDelivery` row for that week, and the unique key on
 * (report, week) stops a second send even if cron fires twice. With the cron running every day,
 * that first run is Monday; if Monday's run is missed, the next day's run catches up. A failed
 * send releases the claim so a later run can retry.
 */

export type SendScheduledReportsResult = {
  weekKey: string;
  scheduled: number;
  sent: number;
  skippedAlreadySent: number;
  skippedNoAccess: number;
  skippedInvalid: number;
  failed: number;
};

const WEEKDAY_INDEX: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

/** The Monday (YYYY-MM-DD) of the staff-timezone week that contains `now`. */
export function weekKeyFor(now: Date, timeZone = STAFF_TIMEZONE) {
  const offset = WEEKDAY_INDEX[zonedParts(now, timeZone).weekday ?? "Mon"] ?? 0;
  const today = dateKeyInZone(now, timeZone);
  const monday = new Date(`${today}T00:00:00.000Z`);
  monday.setUTCDate(monday.getUTCDate() - offset);
  return monday.toISOString().slice(0, 10);
}

function fileName(name: string, weekKey: string) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "report";
  return `${slug}-${weekKey}.csv`;
}

export async function sendScheduledReports(now = new Date()): Promise<SendScheduledReportsResult> {
  const weekKey = weekKeyFor(now);
  const reports = await prisma.savedReport.findMany({
    where: { schedule: "WEEKLY" },
    select: {
      id: true,
      name: true,
      definition: true,
      userId: true,
      user: { select: { email: true, name: true, role: true } },
      deliveries: { where: { weekKey }, select: { id: true }, take: 1 },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });

  const result: SendScheduledReportsResult = {
    weekKey,
    scheduled: reports.length,
    sent: 0,
    skippedAlreadySent: 0,
    skippedNoAccess: 0,
    skippedInvalid: 0,
    failed: 0,
  };

  for (const report of reports) {
    if (report.deliveries.length) {
      result.skippedAlreadySent += 1;
      continue;
    }
    // Someone who can no longer use custom reports stops getting them.
    if (!hasPermission(report.user.role, "reports:custom")) {
      result.skippedNoAccess += 1;
      continue;
    }
    const parsed = reportDefinitionSchema.safeParse(report.definition);
    if (!parsed.success) {
      result.skippedInvalid += 1;
      continue;
    }

    // Claim this week before sending so a second run in the same week skips the report.
    const claim = await prisma.savedReportDelivery.createMany({
      data: [{ savedReportId: report.id, weekKey, sentAt: now }],
      skipDuplicates: true,
    });
    if (claim.count === 0) {
      result.skippedAlreadySent += 1;
      continue;
    }
    const release = () =>
      prisma.savedReportDelivery
        .deleteMany({ where: { savedReportId: report.id, weekKey } })
        .catch(() => undefined);

    try {
      const run = await runReportDefinition(parsed.data, {
        userId: report.userId,
        scope: recordScope(report.user.role),
      });
      const csv = reportResultCsv(report.name, run);
      const greeting = report.user.name?.trim() ? `Hi ${report.user.name.trim()},` : "Hi,";
      const lines = [
        greeting,
        "",
        `Your weekly report "${report.name}" is attached as a CSV.`,
        `${run.totals.count} ${run.measures[0]!.label.toLowerCase()} in ${run.rows.length} rows.`,
        "",
        "You get this because the report is scheduled weekly in CRM reports. Turn the schedule off there to stop it.",
      ];
      const ok = await sendQuietMail({
        to: report.user.email,
        subject: `Weekly report: ${report.name}`,
        text: lines.join("\n"),
        html: lines.map((line) => escapeHtml(line)).join("<br />"),
        attachments: [{ filename: fileName(report.name, weekKey), content: csv, contentType: "text/csv; charset=utf-8" }],
      });
      if (ok) {
        result.sent += 1;
      } else {
        await release();
        result.failed += 1;
      }
    } catch {
      await release();
      result.failed += 1;
    }
  }

  return result;
}
