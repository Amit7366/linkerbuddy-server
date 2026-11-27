import type { Prisma, Role } from "@prisma/client";
import { recordAudit } from "@/lib/audit.js";
import { STAFF_TIMEZONE } from "@/modules/calls/calls.constants.js";
import { getCompanySettings } from "./company-settings.js";
import { createNotification, notifyTaskAssigned } from "./notifications.js";
import type { WorkflowAction, WorkflowTriggerKey } from "./workflow-definitions.js";
import { activeWorkflowsFor, type WorkflowView } from "./workflows.js";

/**
 * Workflow runner (F-053). The one place rules are executed. Callers pass their own transaction
 * client so every action rolls back with the change that triggered it.
 *
 * Each rule runs at most once per record: a `WorkflowRun` row keyed on (rule, record) is
 * claimed first, and a rule whose claim already exists is skipped. Converting a lead twice,
 * or won → lost → won, therefore never creates a second follow-up task.
 *
 * Actions never throw on bad data (a deleted user, a lead with no company). They are skipped
 * and the reason is stored on the run, so a stale rule cannot block a lead from being won.
 */

type Tx = Prisma.TransactionClient;

const CRM_ROLES: Role[] = ["STAFF", "ADMIN", "SUPER_ADMIN"];

export type ActionResult =
  | { type: "CREATE_TASK"; taskId: string }
  | { type: "NOTIFY_USER"; notificationId: string }
  | { type: "CREATE_INVOICE_DRAFT"; invoiceId: string }
  | { type: WorkflowAction["type"]; skipped: string };

export type RuleRunResult = { workflowId: string; name: string; actions: ActionResult[] };

export type LeadWonContext = {
  leadId: string;
  leadName: string;
  ownerId: string | null;
  companyId: string | null;
  actorId: string | null;
  ip?: string | null;
};

function todayKey(timeZone = STAFF_TIMEZONE) {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(),
  );
}

function dayFromKey(key: string, plusDays = 0) {
  const date = new Date(`${key}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + plusDays);
  return date;
}

async function crmUsers(tx: Tx, ids: (string | null | undefined)[]) {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (!wanted.length) return new Set<string>();
  const rows = await tx.user.findMany({ where: { id: { in: wanted }, role: { in: CRM_ROLES } }, select: { id: true } });
  return new Set(rows.map((row) => row.id));
}

/** Claim (rule, record). Returns false when this rule already ran for the record. */
async function claimRun(tx: Tx, rule: WorkflowView, trigger: WorkflowTriggerKey, entityType: string, entityId: string) {
  const claimed = await tx.workflowRun.createMany({
    data: [{ workflowId: rule.id, trigger, entityType, entityId, result: [] }],
    skipDuplicates: true,
  });
  return claimed.count === 1;
}

async function finishRun(
  tx: Tx,
  rule: WorkflowView,
  entityType: string,
  entityId: string,
  actions: ActionResult[],
  actor: { actorId: string | null; ip?: string | null },
) {
  await tx.workflowRun.update({
    where: { workflowId_entityType_entityId: { workflowId: rule.id, entityType, entityId } },
    data: { result: actions as unknown as Prisma.InputJsonValue },
  });
  await recordAudit(tx, {
    actorId: actor.actorId,
    ip: actor.ip,
    action: "workflow.run",
    entityType,
    entityId,
    after: { workflowId: rule.id, name: rule.name, trigger: rule.trigger, actions } as unknown as Prisma.InputJsonObject,
  });
}

/** Run every active LEAD_WON rule for a lead that was just won. Safe to call more than once. */
export async function runLeadWonWorkflows(tx: Tx, lead: LeadWonContext): Promise<RuleRunResult[]> {
  const rules = await activeWorkflowsFor("LEAD_WON", tx);
  if (!rules.length) return [];

  const results: RuleRunResult[] = [];
  for (const rule of rules) {
    if (!(await claimRun(tx, rule, "LEAD_WON", "Lead", lead.leadId))) continue;

    const users = await crmUsers(tx, [
      lead.ownerId,
      ...rule.actions.map((action) =>
        action.type === "CREATE_TASK" ? action.ownerId : action.type === "NOTIFY_USER" ? action.userId : null,
      ),
    ]);
    const today = todayKey();
    const actions: ActionResult[] = [];

    for (const action of rule.actions) {
      if (action.type === "CREATE_TASK") {
        const ownerId = action.ownerId ?? lead.ownerId;
        if (ownerId && !users.has(ownerId)) {
          actions.push({ type: action.type, skipped: "Task owner no longer exists or cannot use the CRM" });
          continue;
        }
        const dueOn = dayFromKey(today, action.dueInDays);
        const task = await tx.crmTask.create({
          data: {
            title: action.title,
            leadId: lead.leadId,
            ownerId: ownerId ?? null,
            dueOn,
            priority: action.priority,
            description: `Created by workflow "${rule.name}" when the lead was won.`,
          },
          select: { id: true },
        });
        await tx.crmActivity.create({
          data: {
            leadId: lead.leadId,
            label: `Follow-up added: ${action.title}`,
            type: "task",
            body: `Due ${dueOn.toISOString().slice(0, 10)} · workflow "${rule.name}"`,
            actorId: lead.actorId,
            metadata: { taskId: task.id, workflowId: rule.id },
          },
        });
        await notifyTaskAssigned(tx, {
          ownerId,
          actorId: lead.actorId,
          title: action.title,
          dueOn: dueOn.toISOString().slice(0, 10),
        });
        actions.push({ type: action.type, taskId: task.id });
      } else if (action.type === "NOTIFY_USER") {
        if (!users.has(action.userId)) {
          actions.push({ type: action.type, skipped: "User no longer exists or cannot use the CRM" });
          continue;
        }
        const note = await createNotification(tx, {
          userId: action.userId,
          title: `Lead won: ${lead.leadName}`,
          body: action.message,
          href: `/crm/leads/${encodeURIComponent(lead.leadId)}`,
        });
        actions.push({ type: action.type, notificationId: note.id });
      } else {
        if (!lead.companyId) {
          actions.push({ type: action.type, skipped: "The lead has no company to invoice" });
          continue;
        }
        const settings = await getCompanySettings();
        const issueDate = dayFromKey(today);
        const invoice = await tx.invoice.create({
          data: {
            status: "DRAFT",
            number: null,
            companyId: lead.companyId,
            leadId: lead.leadId,
            currency: settings.currency.toLowerCase(),
            issueDate,
            dueDate: dayFromKey(today, settings.paymentTermsDays),
            subtotalCents: 0,
            totalCents: 0,
            paidCents: 0,
            notes: `Started by workflow "${rule.name}". Add lines before sending.`,
            createdById: lead.actorId,
          },
          select: { id: true },
        });
        actions.push({ type: action.type, invoiceId: invoice.id });
      }
    }

    await finishRun(tx, rule, "Lead", lead.leadId, actions, { actorId: lead.actorId, ip: lead.ip });
    results.push({ workflowId: rule.id, name: rule.name, actions });
  }
  return results;
}
