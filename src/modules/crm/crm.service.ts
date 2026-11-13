import type { LeadStatus, OrderStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma.js";
import { STAFF_TIMEZONE } from "@/modules/calls/calls.constants.js";
import { AppError } from "@/utils/appError.js";
import type { CrmOverview, CrmTaskItem } from "./crm.types.js";

const OPEN_LEAD_STATUSES: LeadStatus[] = [
  "NEW",
  "CONTACTED",
  "REPLIED",
  "QUALIFIED",
  "PROPOSAL",
  "NEGOTIATION",
];
const EXCLUDED_ORDER_STATUSES: OrderStatus[] = ["CANCELLED", "REJECTED", "FAILED"];

const FUNNEL: { stage: string; status: LeadStatus }[] = [
  { stage: "New", status: "NEW" },
  { stage: "Contacted", status: "CONTACTED" },
  { stage: "Replied", status: "REPLIED" },
  { stage: "Qualified", status: "QUALIFIED" },
  { stage: "Proposal", status: "PROPOSAL" },
  { stage: "Negotiation", status: "NEGOTIATION" },
  { stage: "Won", status: "CONVERTED" },
];

function calendarKey(date: Date, timeZone = STAFF_TIMEZONE) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function startOfZonedDay(key: string) {
  return new Date(`${key}T00:00:00.000Z`);
}

function addDays(key: string, days: number) {
  const date = startOfZonedDay(key);
  date.setUTCDate(date.getUTCDate() + days);
  return date;
}

function startOfMonth(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function addMonths(date: Date, amount: number) {
  return new Date(date.getFullYear(), date.getMonth() + amount, 1);
}

function monthKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function monthLabel(date: Date) {
  return date.toLocaleString("en-US", { month: "short" });
}

function leadLabel(lead: { company: string | null; name: string } | null) {
  if (!lead) return null;
  return lead.company?.trim() || lead.name;
}

function ownerLabel(owner: { name: string | null; email: string } | null) {
  if (!owner) return null;
  return owner.name?.trim() || owner.email;
}

const taskInclude = {
  lead: { select: { company: true, name: true } },
  owner: { select: { name: true, email: true } },
} as const;

type TaskRow = {
  id: string;
  title: string;
  dueOn: Date;
  done: boolean;
  priority: CrmTaskItem["priority"];
  lead: { company: string | null; name: string } | null;
  owner: { name: string | null; email: string } | null;
};

function toTaskItem(task: TaskRow, todayKey: string): CrmTaskItem {
  const dueOn = calendarKey(task.dueOn, "UTC");
  return {
    id: task.id,
    title: task.title,
    dueOn,
    overdue: !task.done && dueOn < todayKey,
    dueToday: !task.done && dueOn === todayKey,
    done: task.done,
    priority: task.priority,
    leadLabel: leadLabel(task.lead),
    ownerLabel: ownerLabel(task.owner),
  };
}

function callTitle(status: string) {
  if (status === "SCHEDULED") return "Strategy call booked";
  if (status === "COMPLETED") return "Strategy call completed";
  if (status === "CANCELLED") return "Strategy call cancelled";
  if (status === "NO_SHOW") return "Strategy call missed";
  return "Strategy call";
}

function orderTitle(status: string) {
  const label = status.charAt(0) + status.slice(1).toLowerCase();
  return `Order ${label}`;
}

export const crmService = {
  async getOverview(): Promise<CrmOverview> {
    const now = new Date();
    const todayKey = calendarKey(now);
    const todayStart = startOfZonedDay(todayKey);
    const tomorrowStart = addDays(todayKey, 1);
    const seriesStart = addMonths(startOfMonth(now), -6);

    const [
      activeOpportunities,
      pipeline,
      pendingQuoteRows,
      overdueFollowUps,
      dueToday,
      openTasks,
      statusGroups,
      seriesOrders,
      seriesQuotes,
      recentLeads,
      recentCalls,
      recentOrders,
    ] = await Promise.all([
      prisma.lead.count({ where: { status: { in: OPEN_LEAD_STATUSES } } }),
      prisma.lead.aggregate({
        where: { status: { in: OPEN_LEAD_STATUSES } },
        _sum: { dealValue: true },
      }),
      prisma.crmQuote.findMany({
        where: { status: "SENT" },
        select: { amountCents: true },
      }),
      prisma.crmTask.count({
        where: { done: false, dueOn: { lt: todayStart } },
      }),
      prisma.crmTask.count({
        where: { done: false, dueOn: { gte: todayStart, lt: tomorrowStart } },
      }),
      prisma.crmTask.count({ where: { done: false } }),
      prisma.lead.groupBy({
        by: ["status"],
        _count: { _all: true },
      }),
      prisma.order.findMany({
        where: {
          createdAt: { gte: seriesStart },
          status: { notIn: EXCLUDED_ORDER_STATUSES },
        },
        select: { createdAt: true, totalCents: true },
      }),
      prisma.crmQuote.findMany({
        where: { createdAt: { gte: seriesStart } },
        select: { createdAt: true, amountCents: true },
      }),
      prisma.lead.findMany({
        orderBy: { createdAt: "desc" },
        take: 4,
        select: { id: true, name: true, company: true, createdAt: true },
      }),
      prisma.scheduledCall.findMany({
        orderBy: { createdAt: "desc" },
        take: 4,
        select: {
          id: true,
          status: true,
          createdAt: true,
          lead: { select: { name: true } },
        },
      }),
      prisma.order.findMany({
        orderBy: { createdAt: "desc" },
        take: 4,
        select: {
          id: true,
          orderNumber: true,
          status: true,
          billingName: true,
          createdAt: true,
        },
      }),
    ]);

    const counts = new Map(statusGroups.map((row) => [row.status, row._count._all]));
    const seriesMap = new Map<string, { label: string; ordersCents: number; quotesCents: number }>();
    for (let i = 0; i < 7; i += 1) {
      const month = addMonths(seriesStart, i);
      seriesMap.set(monthKey(month), {
        label: monthLabel(month),
        ordersCents: 0,
        quotesCents: 0,
      });
    }
    for (const order of seriesOrders) {
      const bucket = seriesMap.get(monthKey(order.createdAt));
      if (!bucket) continue;
      bucket.ordersCents += order.totalCents;
    }
    for (const quote of seriesQuotes) {
      const bucket = seriesMap.get(monthKey(quote.createdAt));
      if (!bucket) continue;
      bucket.quotesCents += quote.amountCents;
    }

    const activity: CrmOverview["activity"] = [
      ...recentLeads.map((lead) => ({
        id: `lead-${lead.id}`,
        kind: "lead" as const,
        title: "Lead captured",
        description: lead.company?.trim() ? `${lead.name} · ${lead.company.trim()}` : lead.name,
        at: lead.createdAt.toISOString(),
      })),
      ...recentCalls.map((call) => ({
        id: `call-${call.id}`,
        kind: "call" as const,
        title: callTitle(call.status),
        description: call.lead.name,
        at: call.createdAt.toISOString(),
      })),
      ...recentOrders.map((order) => ({
        id: `order-${order.id}`,
        kind: "order" as const,
        title: orderTitle(order.status),
        description: `${order.billingName} · ${order.orderNumber}`,
        at: order.createdAt.toISOString(),
      })),
    ]
      .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
      .slice(0, 4);

    return {
      metrics: {
        activeOpportunities,
        pipelineValue: pipeline._sum.dealValue ?? 0,
        pendingQuotations: Math.round(
          pendingQuoteRows.reduce((sum, quote) => sum + quote.amountCents, 0) / 100,
        ),
        overdueFollowUps,
        dueToday,
      },
      badges: {
        leads: activeOpportunities,
        tasks: openTasks,
      },
      chart: [...seriesMap.values()],
      funnel: FUNNEL.map((stage) => ({
        stage: stage.stage,
        count: counts.get(stage.status) ?? 0,
      })),
      activity,
    };
  },

  async listTasks(params: {
    limit: number;
    filter: "open" | "done" | "overdue" | "all";
  }): Promise<CrmTaskItem[]> {
    const todayKey = calendarKey(new Date());
    const todayStart = startOfZonedDay(todayKey);
    const where =
      params.filter === "done"
        ? { done: true }
        : params.filter === "overdue"
          ? { done: false, dueOn: { lt: todayStart } }
          : params.filter === "all"
            ? {}
            : { done: false };
    const tasks = await prisma.crmTask.findMany({
      where,
      orderBy: [{ done: "asc" }, { dueOn: "asc" }, { createdAt: "asc" }],
      take: params.limit,
      include: taskInclude,
    });
    return tasks.map((task) => toTaskItem(task, todayKey));
  },

  async createTask(input: {
    title: string;
    leadId?: string | null;
    ownerId?: string | null;
    dueOn: string;
    priority: CrmTaskItem["priority"];
  }): Promise<CrmTaskItem> {
    if (input.leadId) {
      const lead = await prisma.lead.findUnique({ where: { id: input.leadId } });
      if (!lead) throw new AppError("Lead not found", 404, "NOT_FOUND");
    }
    const task = await prisma.crmTask.create({
      data: {
        title: input.title,
        leadId: input.leadId || null,
        ownerId: input.ownerId || null,
        dueOn: startOfZonedDay(input.dueOn),
        priority: input.priority,
      },
      include: taskInclude,
    });
    if (input.leadId) {
      await prisma.crmActivity.create({
        data: { leadId: input.leadId, label: `Follow-up added: ${input.title}` },
      });
    }
    return toTaskItem(task, calendarKey(new Date()));
  },

  async updateTask(id: string, done: boolean): Promise<CrmTaskItem> {
    const existing = await prisma.crmTask.findUnique({ where: { id } });
    if (!existing) {
      throw new AppError("Task not found", 404, "NOT_FOUND");
    }
    const task = await prisma.crmTask.update({
      where: { id },
      data: { done },
      include: taskInclude,
    });
    return toTaskItem(task, calendarKey(new Date()));
  },
};
