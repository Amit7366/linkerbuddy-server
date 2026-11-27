import type { Prisma, Role, WorkflowTrigger } from "@prisma/client";
import { recordAudit } from "@/lib/audit.js";
import { prisma } from "@/lib/prisma.js";
import { AppError } from "@/utils/appError.js";
import {
  WORKFLOW_ACTION_INFO,
  WORKFLOW_ACTION_TYPES,
  WORKFLOW_MAX_ACTIONS,
  WORKFLOW_TRIGGER_INFO,
  WORKFLOW_TRIGGERS,
  assertTriggerActions,
  parseStoredActions,
  type CreateWorkflowInput,
  type UpdateWorkflowInput,
  type WorkflowAction,
  type WorkflowTriggerKey,
} from "./workflow-definitions.js";

/** Workflow rule records (F-053). Super admin only; the routes enforce `settings:admin`. */

type Actor = { actorId?: string | null; ip?: string | null };

const CRM_ROLES: Role[] = ["STAFF", "ADMIN", "SUPER_ADMIN"];

export type WorkflowView = {
  id: string;
  name: string;
  trigger: WorkflowTriggerKey;
  actions: WorkflowAction[];
  active: boolean;
  /** Set when a stored rule no longer validates; such a rule is never run. */
  invalid: string | null;
  createdAt: string;
  updatedAt: string;
};

type Row = {
  id: string;
  name: string;
  trigger: WorkflowTrigger;
  actions: Prisma.JsonValue;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
};

function present(row: Row): WorkflowView {
  const parsed = parseStoredActions(row.actions);
  return {
    id: row.id,
    name: row.name,
    trigger: row.trigger,
    actions: parsed.actions,
    active: row.active,
    invalid: parsed.error,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function snapshot(view: { name: string; trigger: string; actions: WorkflowAction[]; active: boolean }) {
  return {
    name: view.name,
    trigger: view.trigger,
    actions: view.actions as unknown as Prisma.InputJsonValue,
    active: view.active,
  } satisfies Prisma.InputJsonObject;
}

/** Every user an action names must exist and be able to use the CRM. */
async function assertActionUsers(actions: WorkflowAction[]) {
  const ids = new Set<string>();
  for (const action of actions) {
    if (action.type === "CREATE_TASK" && action.ownerId) ids.add(action.ownerId);
    if (action.type === "NOTIFY_USER") ids.add(action.userId);
  }
  if (!ids.size) return;
  const found = await prisma.user.count({ where: { id: { in: [...ids] }, role: { in: CRM_ROLES } } });
  if (found !== ids.size) {
    throw new AppError("A user chosen in an action does not exist or cannot use the CRM", 400, "VALIDATION_ERROR");
  }
}

/** Static catalog for the settings screen: triggers, actions, and which pairs are allowed. */
export function workflowCatalog() {
  return {
    triggers: WORKFLOW_TRIGGERS.map((key) => ({ key, ...WORKFLOW_TRIGGER_INFO[key] })),
    actions: WORKFLOW_ACTION_TYPES.map((key) => ({ key, ...WORKFLOW_ACTION_INFO[key] })),
    maxActions: WORKFLOW_MAX_ACTIONS,
  };
}

export async function listWorkflows() {
  const rows = await prisma.workflow.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  return { items: rows.map(present), catalog: workflowCatalog() };
}

export async function createWorkflow(input: CreateWorkflowInput, actor: Actor): Promise<WorkflowView> {
  await assertActionUsers(input.actions);
  return prisma.$transaction(async (tx) => {
    const row = await tx.workflow.create({
      data: {
        name: input.name,
        trigger: input.trigger,
        conditions: {},
        actions: input.actions as unknown as Prisma.InputJsonValue,
        active: input.active,
        createdById: actor.actorId ?? null,
      },
    });
    const view = present(row);
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "workflow.create",
      entityType: "Workflow",
      entityId: row.id,
      after: snapshot(view),
    });
    return view;
  });
}

export async function updateWorkflow(id: string, input: UpdateWorkflowInput, actor: Actor): Promise<WorkflowView> {
  const existing = await prisma.workflow.findUnique({ where: { id } });
  if (!existing) throw new AppError("Workflow not found", 404, "NOT_FOUND");
  const before = present(existing);

  const trigger = input.trigger ?? before.trigger;
  const actions = input.actions ?? before.actions;
  if (input.actions === undefined && before.invalid) {
    throw new AppError(`This rule's saved actions are invalid (${before.invalid}). Re-enter the actions.`, 400, "VALIDATION_ERROR");
  }
  const mismatch = assertTriggerActions(trigger, actions);
  if (mismatch.length) throw new AppError(mismatch.join(". "), 400, "VALIDATION_ERROR");
  if (input.actions) await assertActionUsers(input.actions);

  return prisma.$transaction(async (tx) => {
    const row = await tx.workflow.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.trigger !== undefined ? { trigger: input.trigger } : {}),
        ...(input.actions !== undefined ? { actions: input.actions as unknown as Prisma.InputJsonValue } : {}),
        ...(input.active !== undefined ? { active: input.active } : {}),
      },
    });
    const view = present(row);
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "workflow.update",
      entityType: "Workflow",
      entityId: id,
      before: snapshot(before),
      after: snapshot(view),
    });
    return view;
  });
}

export async function deleteWorkflow(id: string, actor: Actor): Promise<{ id: string }> {
  const existing = await prisma.workflow.findUnique({ where: { id } });
  if (!existing) throw new AppError("Workflow not found", 404, "NOT_FOUND");
  await prisma.$transaction(async (tx) => {
    await tx.workflow.delete({ where: { id } });
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "workflow.delete",
      entityType: "Workflow",
      entityId: id,
      before: snapshot(present(existing)),
    });
  });
  return { id };
}

/** Active, valid rules for a trigger. The runner (T-086 onward) reads rules only through this. */
export async function activeWorkflowsFor(trigger: WorkflowTriggerKey, db: Prisma.TransactionClient | typeof prisma = prisma) {
  const rows = await db.workflow.findMany({
    where: { trigger, active: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return rows.map(present).filter((view) => !view.invalid);
}
