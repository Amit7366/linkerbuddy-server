import type { LeadStatus, OrderStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma.js";
import { STAFF_TIMEZONE } from "@/modules/calls/calls.constants.js";
import { AppError } from "@/utils/appError.js";
import { ownerWhere, type AccessScope } from "./crm.records.js";
import { notifyTaskAssigned } from "./notifications.js";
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
  description: string | null;
  completedAt: Date | null;
  ownerId: string | null;
  leadId: string | null;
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
    description: task.description,
    completedAt: task.completedAt?.toISOString() ?? null,
    ownerId: task.ownerId,
    leadId: task.leadId,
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
        where: { deletedAt: null, done: false, dueOn: { lt: todayStart } },
      }),
      prisma.crmTask.count({
        where: { deletedAt: null, done: false, dueOn: { gte: todayStart, lt: tomorrowStart } },
      }),
      prisma.crmTask.count({ where: { deletedAt: null, done: false } }),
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

  async listTasks(
    params: {
      page: number;
      limit: number;
      sort: "dueOn" | "-dueOn";
      filter: "open" | "done" | "overdue" | "all" | "archived";
      q?: string;
      trashed?: "1";
    },
    access?: AccessScope,
  ): Promise<{ items: CrmTaskItem[]; tasks: CrmTaskItem[]; page: number; limit: number; total: number }> {
    const todayKey = calendarKey(new Date());
    const todayStart = startOfZonedDay(todayKey);
    const view = params.trashed === "1" ? "archived" : params.filter;
    const filterWhere =
      view === "archived"
        ? { deletedAt: { not: null } }
        : view === "done"
          ? { deletedAt: null, done: true }
          : view === "overdue"
            ? { deletedAt: null, done: false, dueOn: { lt: todayStart } }
            : view === "all"
              ? { deletedAt: null }
              : { deletedAt: null, done: false };
    const q = params.q?.trim();
    const owner = await ownerWhere(access);
    const where = {
      AND: [
        filterWhere,
        ...(owner.ownerId ? [owner] : []),
        ...(q
          ? [
              {
                OR: [
                  { title: { contains: q, mode: "insensitive" as const } },
                  { lead: { name: { contains: q, mode: "insensitive" as const } } },
                  { lead: { company: { contains: q, mode: "insensitive" as const } } },
                ],
              },
            ]
          : []),
      ],
    };
    const [tasks, total] = await Promise.all([
      prisma.crmTask.findMany({
        where,
        orderBy: [{ done: "asc" }, { dueOn: params.sort.startsWith("-") ? "desc" : "asc" }, { id: "asc" }],
        skip: (params.page - 1) * params.limit,
        take: params.limit,
        include: taskInclude,
      }),
      prisma.crmTask.count({ where }),
    ]);
    const items = tasks.map((task) => toTaskItem(task, todayKey));
    return { items, tasks: items, page: params.page, limit: params.limit, total };
  },

  async getTask(id: string, access?: AccessScope): Promise<CrmTaskItem> {
    const task = await prisma.crmTask.findFirst({
      where: { id, deletedAt: null, ...(await ownerWhere(access)) },
      include: taskInclude,
    });
    if (!task) throw new AppError("Task not found", 404, "NOT_FOUND");
    return toTaskItem(task, calendarKey(new Date()));
  },

  async getCalendar(query: { from: string; to: string }, access?: AccessScope) {
    const owner = await ownerWhere(access);
    const taskFrom = startOfZonedDay(query.from);
    const taskTo = addDays(query.to, 1);
    const [tasks, calls] = await Promise.all([
      prisma.crmTask.findMany({
        where: {
          deletedAt: null,
          dueOn: { gte: taskFrom, lt: taskTo },
          ...(owner.ownerId ? { ownerId: owner.ownerId } : {}),
        },
        include: taskInclude,
        orderBy: [{ dueOn: "asc" }, { id: "asc" }],
      }),
      prisma.scheduledCall.findMany({
        where: {
          startsAt: { gte: addDays(query.from, -1), lt: addDays(query.to, 2) },
          ...(owner.ownerId ? { lead: { ownerId: owner.ownerId } } : {}),
        },
        include: { lead: { select: { id: true, name: true, company: true } } },
        orderBy: [{ startsAt: "asc" }, { id: "asc" }],
      }),
    ]);
    const taskItems = tasks.map((task) => {
      const item = toTaskItem(task, calendarKey(new Date()));
      return {
        type: "task" as const,
        id: item.id,
        title: item.title,
        date: item.dueOn,
        done: item.done,
        leadId: item.leadId,
        leadLabel: item.leadLabel,
      };
    });
    const callItems = calls
      .map((call) => ({
        type: "call" as const,
        id: call.id,
        title: `${leadLabel(call.lead) || "Strategy call"} · ${call.channel}`,
        date: calendarKey(call.startsAt),
        startsAt: call.startsAt.toISOString(),
        status: call.status,
        leadId: call.leadId,
        leadLabel: leadLabel(call.lead),
      }))
      .filter((call) => call.date >= query.from && call.date <= query.to);
    const items = [...taskItems, ...callItems].sort((left, right) => left.date.localeCompare(right.date) || left.title.localeCompare(right.title));
    return { from: query.from, to: query.to, items };
  },

  async createTask(input: {
    title: string;
    leadId?: string | null;
    ownerId?: string | null;
    dueOn: string;
    priority: CrmTaskItem["priority"];
    description?: string | null;
  }, actorId?: string | null): Promise<CrmTaskItem> {
    if (input.leadId) {
      const lead = await prisma.lead.findUnique({ where: { id: input.leadId } });
      if (!lead) throw new AppError("Lead not found", 404, "NOT_FOUND");
    }
    if (input.ownerId) {
      const owner = await prisma.user.findUnique({ where: { id: input.ownerId }, select: { id: true } });
      if (!owner) throw new AppError("Owner not found", 404, "NOT_FOUND");
    }
    return prisma.$transaction(async (tx) => {
      const task = await tx.crmTask.create({
        data: {
          title: input.title,
          leadId: input.leadId || null,
          ownerId: input.ownerId || null,
          dueOn: startOfZonedDay(input.dueOn),
          priority: input.priority,
          description: input.description?.trim() || null,
        },
        include: taskInclude,
      });
      if (input.leadId) {
        await tx.crmActivity.create({
          data: { leadId: input.leadId, label: `Follow-up added: ${input.title}` },
        });
      }
      const item = toTaskItem(task, calendarKey(new Date()));
      await notifyTaskAssigned(tx, { ownerId: task.ownerId, actorId, title: item.title, dueOn: item.dueOn });
      return item;
    });
  },

  async updateTask(
    id: string,
    input: {
      title?: string;
      dueOn?: string;
      ownerId?: string | null;
      priority?: CrmTaskItem["priority"];
      description?: string | null;
      done?: boolean;
    },
    access?: AccessScope,
    actorId?: string | null,
  ): Promise<CrmTaskItem> {
    const existing = await prisma.crmTask.findFirst({
      where: { id, ...(await ownerWhere(access)) },
    });
    if (!existing) {
      throw new AppError("Task not found", 404, "NOT_FOUND");
    }
    if (input.ownerId) {
      const owner = await prisma.user.findUnique({ where: { id: input.ownerId }, select: { id: true } });
      if (!owner) throw new AppError("Owner not found", 404, "NOT_FOUND");
    }
    const description = input.description === undefined ? undefined : input.description?.trim() || null;
    const reassignedTo =
      input.ownerId !== undefined && input.ownerId !== existing.ownerId ? input.ownerId : null;
    return prisma.$transaction(async (tx) => {
      const task = await tx.crmTask.update({
        where: { id },
        data: {
          ...(input.title !== undefined ? { title: input.title.trim() } : {}),
          ...(input.dueOn !== undefined ? { dueOn: startOfZonedDay(input.dueOn) } : {}),
          ...(input.ownerId !== undefined ? { ownerId: input.ownerId } : {}),
          ...(input.priority !== undefined ? { priority: input.priority } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(input.done === undefined
            ? {}
            : input.done
              ? { done: true, ...(existing.completedAt ? {} : { completedAt: new Date() }) }
              : { done: false, completedAt: null }),
        },
        include: taskInclude,
      });
      const item = toTaskItem(task, calendarKey(new Date()));
      await notifyTaskAssigned(tx, { ownerId: reassignedTo, actorId: actorId ?? access?.userId, title: item.title, dueOn: item.dueOn });
      return item;
    });
  },

  async archiveTask(id: string, access?: AccessScope): Promise<{ id: string; deletedAt: string }> {
    const existing = await prisma.crmTask.findFirst({
      where: { id, deletedAt: null, ...(await ownerWhere(access)) },
    });
    if (!existing) throw new AppError("Task not found", 404, "NOT_FOUND");
    const deletedAt = new Date();
    await prisma.crmTask.update({ where: { id }, data: { deletedAt } });
    return { id, deletedAt: deletedAt.toISOString() };
  },

  async restoreTask(id: string, access?: AccessScope): Promise<CrmTaskItem> {
    const existing = await prisma.crmTask.findFirst({
      where: { id, deletedAt: { not: null }, ...(await ownerWhere(access)) },
    });
    if (!existing) throw new AppError("Task not found", 404, "NOT_FOUND");
    const task = await prisma.crmTask.update({
      where: { id },
      data: { deletedAt: null },
      include: taskInclude,
    });
    return toTaskItem(task, calendarKey(new Date()));
  },
};
