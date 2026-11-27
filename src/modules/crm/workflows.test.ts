import { beforeEach, describe, expect, it, vi } from "vitest";

const { workflowFindUnique, workflowFindMany, workflowCreate, workflowUpdate, workflowDelete, userCount, transaction, recordAudit } =
  vi.hoisted(() => ({
    workflowFindUnique: vi.fn(),
    workflowFindMany: vi.fn(),
    workflowCreate: vi.fn(),
    workflowUpdate: vi.fn(),
    workflowDelete: vi.fn(),
    userCount: vi.fn(),
    transaction: vi.fn(),
    recordAudit: vi.fn(),
  }));

vi.mock("@/lib/prisma.js", () => ({
  prisma: {
    workflow: { findUnique: workflowFindUnique, findMany: workflowFindMany },
    user: { count: userCount },
    $transaction: transaction,
  },
}));
vi.mock("@/lib/audit.js", () => ({ recordAudit }));

import { createWorkflowSchema, parseStoredActions, updateWorkflowSchema } from "./workflow-definitions.js";
import { activeWorkflowsFor, createWorkflow, updateWorkflow } from "./workflows.js";

const followUp = { type: "CREATE_TASK", title: "Kick-off call", dueInDays: 3, priority: "MEDIUM", ownerId: null };

function row(over: Record<string, unknown> = {}) {
  return {
    id: "wf-1",
    name: "Won follow-up",
    trigger: "LEAD_WON",
    conditions: {},
    actions: [followUp],
    active: true,
    createdAt: new Date("2026-11-26T00:00:00.000Z"),
    updatedAt: new Date("2026-11-26T00:00:00.000Z"),
    ...over,
  };
}

describe("workflow schemas", () => {
  it("accepts the acceptance-criteria rule", () => {
    const parsed = createWorkflowSchema.parse({ name: "Won follow-up", trigger: "LEAD_WON", actions: [followUp] });
    expect(parsed).toMatchObject({ active: true, conditions: {}, actions: [followUp] });
  });

  it("rejects an unknown action type", () => {
    const result = createWorkflowSchema.safeParse({
      name: "x",
      trigger: "LEAD_WON",
      actions: [{ type: "RUN_SCRIPT", code: "process.exit()" }],
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toContain("Unknown action");
  });

  it("rejects extra keys inside an action", () => {
    const result = createWorkflowSchema.safeParse({
      name: "x",
      trigger: "LEAD_WON",
      actions: [{ ...followUp, webhookUrl: "https://evil.test" }],
    });
    expect(result.success).toBe(false);
  });

  it("rejects an unknown trigger and non-empty conditions", () => {
    expect(createWorkflowSchema.safeParse({ name: "x", trigger: "LEAD_LOST", actions: [followUp] }).success).toBe(false);
    expect(
      createWorkflowSchema.safeParse({ name: "x", trigger: "LEAD_WON", conditions: { amount: 5 }, actions: [followUp] })
        .success,
    ).toBe(false);
  });

  it("rejects an action that does not fit the trigger", () => {
    const result = createWorkflowSchema.safeParse({
      name: "x",
      trigger: "EXPENSE_APPROVED",
      actions: [{ type: "CREATE_INVOICE_DRAFT" }],
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe('"Create an invoice draft" is not available for "Expense is approved"');
  });

  it("caps the number of actions and rejects an empty update", () => {
    const six = Array.from({ length: 6 }, () => followUp);
    expect(createWorkflowSchema.safeParse({ name: "x", trigger: "LEAD_WON", actions: six }).success).toBe(false);
    expect(updateWorkflowSchema.safeParse({}).success).toBe(false);
  });

  it("flags stored actions that no longer validate", () => {
    expect(parseStoredActions([{ type: "DELETE_EVERYTHING" }]).error).toContain("Unknown action");
    expect(parseStoredActions([followUp]).error).toBeNull();
  });
});

describe("workflow service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ workflow: { create: workflowCreate, update: workflowUpdate, delete: workflowDelete } }),
    );
  });

  it("creates a rule with an audit row", async () => {
    workflowCreate.mockResolvedValue(row());
    const view = await createWorkflow(
      { name: "Won follow-up", trigger: "LEAD_WON", conditions: {}, actions: [followUp as never], active: true },
      { actorId: "boss" },
    );
    expect(view).toMatchObject({ id: "wf-1", trigger: "LEAD_WON", invalid: null });
    expect(recordAudit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "workflow.create" }));
  });

  it("rejects a notify action for a user who is not a CRM user", async () => {
    userCount.mockResolvedValue(0);
    await expect(
      createWorkflow(
        {
          name: "x",
          trigger: "LEAD_WON",
          conditions: {},
          actions: [{ type: "NOTIFY_USER", userId: "customer-1", message: "hi" }],
          active: true,
        },
        { actorId: "boss" },
      ),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(transaction).not.toHaveBeenCalled();
  });

  it("rejects changing the trigger to one the saved actions do not fit", async () => {
    workflowFindUnique.mockResolvedValue(row({ actions: [{ type: "CREATE_INVOICE_DRAFT" }] }));
    await expect(updateWorkflow("wf-1", { trigger: "INVOICE_OVERDUE" }, { actorId: "boss" })).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it("returns only active, valid rules to the runner", async () => {
    workflowFindMany.mockResolvedValue([row(), row({ id: "wf-bad", actions: [{ type: "NOPE" }] })]);
    const rules = await activeWorkflowsFor("LEAD_WON");
    expect(workflowFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { trigger: "LEAD_WON", active: true } }));
    expect(rules.map((rule) => rule.id)).toEqual(["wf-1"]);
  });
});
