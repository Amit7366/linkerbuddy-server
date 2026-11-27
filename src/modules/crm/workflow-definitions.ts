import { z } from "zod";

/**
 * Workflow rules (F-053): the only triggers and actions that exist. A rule is data, never code.
 * Unknown action types and unknown parameter keys are rejected by the strict schemas below.
 */

export const WORKFLOW_TRIGGERS = ["LEAD_WON", "INVOICE_OVERDUE", "EXPENSE_APPROVED"] as const;
export type WorkflowTriggerKey = (typeof WORKFLOW_TRIGGERS)[number];

export const WORKFLOW_ACTION_TYPES = ["CREATE_TASK", "NOTIFY_USER", "CREATE_INVOICE_DRAFT"] as const;
export type WorkflowActionType = (typeof WORKFLOW_ACTION_TYPES)[number];

export const WORKFLOW_MAX_ACTIONS = 5;

type TriggerInfo = {
  label: string;
  description: string;
  /** Actions that make sense for this trigger. */
  actions: WorkflowActionType[];
  /**
   * Whether the runner calls this trigger yet. Rules on a trigger that is not running are
   * saved but do nothing; the settings screen says so.
   */
  running: boolean;
};

export const WORKFLOW_TRIGGER_INFO: Record<WorkflowTriggerKey, TriggerInfo> = {
  LEAD_WON: {
    label: "Lead is won",
    description: "A lead is converted to a customer.",
    actions: ["CREATE_TASK", "NOTIFY_USER", "CREATE_INVOICE_DRAFT"],
    running: true,
  },
  INVOICE_OVERDUE: {
    label: "Invoice becomes overdue",
    description: "The daily job marks a sent invoice overdue.",
    actions: ["CREATE_TASK", "NOTIFY_USER"],
    running: false,
  },
  EXPENSE_APPROVED: {
    label: "Expense is approved",
    description: "A pending expense is approved.",
    actions: ["CREATE_TASK", "NOTIFY_USER"],
    running: false,
  },
};

export const WORKFLOW_ACTION_INFO: Record<WorkflowActionType, { label: string; description: string }> = {
  CREATE_TASK: {
    label: "Create a task",
    description: "Adds one follow-up task, due a number of days after the trigger.",
  },
  NOTIFY_USER: {
    label: "Notify a user",
    description: "Sends an in-app notification to one CRM user.",
  },
  CREATE_INVOICE_DRAFT: {
    label: "Create an invoice draft",
    description: "Starts an empty draft invoice for the won lead's company. Nothing is sent.",
  },
};

const userId = z.string().min(1, "Choose a user");

export const createTaskActionSchema = z
  .object({
    type: z.literal("CREATE_TASK"),
    title: z.string().trim().min(1, "Task title is required").max(180, "Task title can be at most 180 characters"),
    dueInDays: z.number().int().min(0, "Due in days cannot be negative").max(365, "Due in days can be at most 365"),
    priority: z.enum(["LOW", "MEDIUM", "HIGH"]),
    /** null assigns the task to the record's owner. */
    ownerId: userId.nullable(),
  })
  .strict();

export const notifyUserActionSchema = z
  .object({
    type: z.literal("NOTIFY_USER"),
    userId,
    message: z.string().trim().min(1, "Message is required").max(300, "Message can be at most 300 characters"),
  })
  .strict();

export const createInvoiceDraftActionSchema = z
  .object({
    type: z.literal("CREATE_INVOICE_DRAFT"),
  })
  .strict();

export const workflowActionSchema = z.discriminatedUnion("type", [
  createTaskActionSchema,
  notifyUserActionSchema,
  createInvoiceDraftActionSchema,
], {
  errorMap: (issue, ctx) =>
    issue.code === "invalid_union_discriminator"
      ? { message: `Unknown action. Allowed actions: ${WORKFLOW_ACTION_TYPES.join(", ")}` }
      : { message: ctx.defaultError },
});

export type WorkflowAction = z.infer<typeof workflowActionSchema>;

/** Reserved for later condition types. Only an empty object is accepted today. */
export const workflowConditionsSchema = z.object({}).strict({ message: "Conditions are not supported yet" });

const workflowFields = {
  name: z.string().trim().min(1, "Name is required").max(120, "Name can be at most 120 characters"),
  trigger: z.enum(WORKFLOW_TRIGGERS, { message: `Unknown trigger. Allowed triggers: ${WORKFLOW_TRIGGERS.join(", ")}` }),
  conditions: workflowConditionsSchema.default({}),
  actions: z
    .array(workflowActionSchema)
    .min(1, "Add at least one action")
    .max(WORKFLOW_MAX_ACTIONS, `A rule can have at most ${WORKFLOW_MAX_ACTIONS} actions`),
  active: z.boolean().default(true),
};

function checkTriggerActions(
  value: { trigger?: WorkflowTriggerKey; actions?: WorkflowAction[] },
  ctx: z.RefinementCtx,
) {
  if (!value.trigger || !value.actions) return;
  const allowed = WORKFLOW_TRIGGER_INFO[value.trigger].actions;
  value.actions.forEach((action, index) => {
    if (!allowed.includes(action.type)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["actions", index, "type"],
        message: `"${WORKFLOW_ACTION_INFO[action.type].label}" is not available for "${WORKFLOW_TRIGGER_INFO[value.trigger!].label}"`,
      });
    }
  });
}

export const createWorkflowSchema = z.object(workflowFields).strict().superRefine(checkTriggerActions);

export const updateWorkflowSchema = z
  .object({
    name: workflowFields.name.optional(),
    trigger: workflowFields.trigger.optional(),
    conditions: workflowConditionsSchema.optional(),
    actions: workflowFields.actions.optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: "No changes to save" });

export type CreateWorkflowInput = z.infer<typeof createWorkflowSchema>;
export type UpdateWorkflowInput = z.infer<typeof updateWorkflowSchema>;

/** Re-check a stored row (used after a partial update merges trigger and actions). */
export function assertTriggerActions(trigger: WorkflowTriggerKey, actions: WorkflowAction[]): string[] {
  const allowed = WORKFLOW_TRIGGER_INFO[trigger].actions;
  return actions
    .filter((action) => !allowed.includes(action.type))
    .map(
      (action) =>
        `"${WORKFLOW_ACTION_INFO[action.type].label}" is not available for "${WORKFLOW_TRIGGER_INFO[trigger].label}"`,
    );
}

/** Parse actions read back from the database. Rows that no longer validate are reported, not run. */
export function parseStoredActions(value: unknown): { actions: WorkflowAction[]; error: string | null } {
  const result = z.array(workflowActionSchema).safeParse(value);
  if (result.success) return { actions: result.data, error: null };
  return { actions: [], error: result.error.issues.map((issue) => issue.message).join(", ") };
}
