import { beforeEach, describe, expect, it, vi } from "vitest";

const { recordAudit, getCompanySettings } = vi.hoisted(() => ({
  recordAudit: vi.fn(),
  getCompanySettings: vi.fn(),
}));

vi.mock("@/lib/prisma.js", () => ({ prisma: {} }));
vi.mock("@/lib/audit.js", () => ({ recordAudit }));
vi.mock("./company-settings.js", () => ({ getCompanySettings }));

import { runLeadWonWorkflows } from "./workflow-runner.js";

const followUp = { type: "CREATE_TASK", title: "Kick-off call", dueInDays: 3, priority: "MEDIUM", ownerId: null };

function rule(over: Record<string, unknown> = {}) {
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

/** In-memory transaction client: just enough for the runner, with a real unique key on runs. */
function fakeTx(rules: ReturnType<typeof rule>[], crmUserIds = ["owner-1", "boss"]) {
  const runs = new Map<string, unknown>();
  const tasks: Record<string, unknown>[] = [];
  const notifications: Record<string, unknown>[] = [];
  const invoices: Record<string, unknown>[] = [];
  const tx = {
    workflow: { findMany: vi.fn(async () => rules) },
    workflowRun: {
      createMany: vi.fn(async ({ data }: { data: { workflowId: string; entityType: string; entityId: string }[] }) => {
        let count = 0;
        for (const row of data) {
          const key = `${row.workflowId}:${row.entityType}:${row.entityId}`;
          if (!runs.has(key)) {
            runs.set(key, row);
            count += 1;
          }
        }
        return { count };
      }),
      update: vi.fn(async () => ({})),
    },
    user: {
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.filter((id) => crmUserIds.includes(id)).map((id) => ({ id })),
      ),
    },
    crmTask: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        tasks.push(data);
        return { id: `task-${tasks.length}` };
      }),
    },
    crmActivity: { create: vi.fn(async () => ({})) },
    notification: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        notifications.push(data);
        return { id: `note-${notifications.length}` };
      }),
    },
    invoice: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        invoices.push(data);
        return { id: `inv-${invoices.length}` };
      }),
    },
  };
  return { tx: tx as never, tasks, notifications, invoices, raw: tx };
}

const lead = { leadId: "lead-1", leadName: "Acme", ownerId: "owner-1", companyId: "co-1", actorId: "boss" };

describe("runLeadWonWorkflows", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-26T12:00:00.000Z"));
    getCompanySettings.mockResolvedValue({ currency: "USD", paymentTermsDays: 14 });
  });

  it("creates one follow-up task due in 3 days for the lead owner", async () => {
    const { tx, tasks, raw } = fakeTx([rule()]);
    const results = await runLeadWonWorkflows(tx, lead);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      title: "Kick-off call",
      leadId: "lead-1",
      ownerId: "owner-1",
      priority: "MEDIUM",
      dueOn: new Date("2026-11-29T00:00:00.000Z"),
    });
    expect(results[0]?.actions).toEqual([{ type: "CREATE_TASK", taskId: "task-1" }]);
    expect(raw.workflowRun.update).toHaveBeenCalledTimes(1);
    expect(recordAudit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "workflow.run" }));
    // The owner is told about the new task (actor is someone else).
    expect(raw.notification.create).toHaveBeenCalledTimes(1);
  });

  it("does not create a second task when convert runs again", async () => {
    const { tx, tasks } = fakeTx([rule()]);
    await runLeadWonWorkflows(tx, lead);
    const again = await runLeadWonWorkflows(tx, lead);
    expect(again).toEqual([]);
    expect(tasks).toHaveLength(1);
  });

  it("still runs a rule for a different lead", async () => {
    const { tx, tasks } = fakeTx([rule()]);
    await runLeadWonWorkflows(tx, lead);
    await runLeadWonWorkflows(tx, { ...lead, leadId: "lead-2" });
    expect(tasks).toHaveLength(2);
  });

  it("skips actions whose user is gone instead of failing the convert", async () => {
    const { tx, tasks } = fakeTx(
      [
        rule({
          actions: [
            { ...followUp, ownerId: "deleted-user" },
            { type: "NOTIFY_USER", userId: "deleted-user", message: "Won!" },
          ],
        }),
      ],
      ["owner-1"],
    );
    const [result] = await runLeadWonWorkflows(tx, lead);
    expect(tasks).toHaveLength(0);
    expect(result?.actions.every((action) => "skipped" in action)).toBe(true);
  });

  it("notifies a user and starts an empty invoice draft for the lead's company", async () => {
    const { tx, notifications, invoices } = fakeTx([
      rule({ actions: [{ type: "NOTIFY_USER", userId: "boss", message: "Acme signed" }, { type: "CREATE_INVOICE_DRAFT" }] }),
    ]);
    await runLeadWonWorkflows(tx, lead);
    expect(notifications[0]).toMatchObject({ userId: "boss", body: "Acme signed", href: "/crm/leads/lead-1" });
    expect(invoices[0]).toMatchObject({
      status: "DRAFT",
      number: null,
      companyId: "co-1",
      leadId: "lead-1",
      currency: "usd",
      totalCents: 0,
      dueDate: new Date("2026-12-10T00:00:00.000Z"),
    });
  });

  it("skips the invoice draft when the lead has no company", async () => {
    const { tx, invoices } = fakeTx([rule({ actions: [{ type: "CREATE_INVOICE_DRAFT" }] })]);
    const [result] = await runLeadWonWorkflows(tx, { ...lead, companyId: null });
    expect(invoices).toHaveLength(0);
    expect(result?.actions[0]).toMatchObject({ skipped: expect.any(String) });
  });

  it("does nothing when no rule is active", async () => {
    const { tx, raw } = fakeTx([]);
    expect(await runLeadWonWorkflows(tx, lead)).toEqual([]);
    expect(raw.workflowRun.createMany).not.toHaveBeenCalled();
  });
});
