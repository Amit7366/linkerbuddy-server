import type { LeadStatus, Prisma, Role } from "@prisma/client";
import { prisma } from "@/lib/prisma.js";
import { dateKeyInZone, parseDateKey, zonedDateToUtc } from "@/lib/timezone.js";
import { STAFF_TIMEZONE } from "@/modules/calls/calls.constants.js";
import { AppError } from "@/utils/appError.js";
import { FULFILLMENT_LABEL, FULFILLMENT_STAGES, LEAD_STAGES, STAGE_LABEL, type AccessScope } from "./crm.records.js";

/**
 * CRM sales report (F-055, T-088). Every number is a database aggregate (count, groupBy, sum);
 * no lead, quote, or order rows are loaded into memory.
 *
 * Range: `from` and `to` are calendar days (YYYY-MM-DD) in the staff timezone, both inclusive,
 * matched against each record's `createdAt`. Either may be left out for an open end.
 *
 * Scope: anyone without "all" record scope (staff) gets own-scope totals: only leads they own,
 * and quotes and orders linked to those leads. This holds even when the company setting gives
 * staff team scope on lists, so forecast and revenue never include other people's deals (F-055).
 */

/**
 * Forecast weights (F-055): the chance, in basis points (10000 = 100%), that an open lead at this
 * stage is won. Forecast = open deal value × weight. Won and lost leads are not open and are left
 * out. This constant is the source of truth until a `StageWeight` table is added; change it here.
 */
export const STAGE_WEIGHT_BPS: Record<Exclude<LeadStatus, "CONVERTED" | "LOST">, number> = {
  NEW: 500,
  CONTACTED: 1000,
  REPLIED: 2000,
  QUALIFIED: 3500,
  PROPOSAL: 5500,
  NEGOTIATION: 7500,
};

/** Pipeline order used by the funnel. Lost is not a step. */
const FUNNEL_STAGES = LEAD_STAGES.filter((stage) => stage !== "LOST");

const CRM_ROLES: Role[] = ["STAFF", "ADMIN", "SUPER_ADMIN"];

export type ReportRangeInput = { from?: string; to?: string };

export type CrmReport = {
  range: { from: string | null; to: string | null; timeZone: string };
  totalLeads: number;
  wonRate: number;
  closedWinRate: number;
  won: number;
  lost: number;
  deliveredValue: number;
  quoteVolume: number;
  sources: (Outcome & { source: string; count: number })[];
  team: (Outcome & { ownerId: string | null; name: string | null; leads: number })[];
  /**
   * `count` is leads currently at the stage. `reached` is leads at this stage or further along
   * (won counts as every step). Lost leads count only toward the first step, because the stage
   * they were lost at is not stored. `conversion` is reached ÷ the previous step's reached, in %.
   */
  funnel: { status: LeadStatus; label: string; count: number; reached: number; conversion: number | null }[];
  forecast: {
    stages: { status: LeadStatus; label: string; count: number; probabilityBps: number; openValue: number; weightedValue: number }[];
    openValue: number;
    weightedValue: number;
  };
  fulfillment: { stage: string; count: number }[];
};

/** Shared per-group numbers. Values are whole currency units, like `dealValue`. */
type Outcome = { won: number; lost: number; winRate: number; openValue: number; wonValue: number };

type GroupRow = { status: LeadStatus; _count: { _all: number }; _sum: { dealValue: number | null } };

function outcome(rows: GroupRow[]): Outcome & { count: number } {
  let count = 0;
  let won = 0;
  let lost = 0;
  let openValue = 0;
  let wonValue = 0;
  for (const row of rows) {
    const n = row._count._all;
    const value = row._sum.dealValue ?? 0;
    count += n;
    if (row.status === "CONVERTED") {
      won += n;
      wonValue += value;
    } else if (row.status === "LOST") {
      lost += n;
    } else {
      openValue += value;
    }
  }
  const closed = won + lost;
  return { count, won, lost, winRate: closed ? Math.round((100 * won) / closed) : 0, openValue, wonValue };
}

function dayStart(key: string, plusDays = 0) {
  const parts = parseDateKey(key);
  if (!parts) throw new AppError(`Invalid date: ${key}`, 400, "VALIDATION_ERROR");
  const day = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + plusDays));
  if (dateKeyInZone(new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12)), "UTC") !== key) {
    throw new AppError(`Invalid date: ${key}`, 400, "VALIDATION_ERROR");
  }
  return zonedDateToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), 0, 0, STAFF_TIMEZONE);
}

/** `createdAt` filter for an inclusive calendar-day range in the staff timezone. */
export function reportCreatedAt(range: ReportRangeInput): Prisma.DateTimeFilter | undefined {
  if (range.from && range.to && range.from > range.to) {
    throw new AppError("The start date must be on or before the end date", 400, "VALIDATION_ERROR");
  }
  const filter: Prisma.DateTimeFilter = {};
  if (range.from) filter.gte = dayStart(range.from);
  if (range.to) filter.lt = dayStart(range.to, 1);
  return Object.keys(filter).length ? filter : undefined;
}

export async function crmReport(range: ReportRangeInput, access?: AccessScope): Promise<CrmReport> {
  const createdAt = reportCreatedAt(range);
  const ownOnly = access && access.scope !== "all" ? access.userId : null;
  const owner = ownOnly ? { ownerId: ownOnly } : {};

  const leadWhere: Prisma.LeadWhereInput = { ...owner, ...(createdAt ? { createdAt } : {}) };
  const quoteWhere: Prisma.CrmQuoteWhereInput = {
    ...(createdAt ? { createdAt } : {}),
    ...(ownOnly ? { lead: owner } : {}),
  };
  const orderWhere: Prisma.OrderWhereInput = {
    ...(createdAt ? { createdAt } : {}),
    ...(ownOnly ? { crmLead: owner } : {}),
  };

  const [bySource, byOwner, quoteSum, deliveredSum, byStage, users] = await Promise.all([
    prisma.lead.groupBy({ by: ["source", "status"], where: leadWhere, _count: { _all: true }, _sum: { dealValue: true } }),
    prisma.lead.groupBy({ by: ["ownerId", "status"], where: leadWhere, _count: { _all: true }, _sum: { dealValue: true } }),
    prisma.crmQuote.aggregate({ where: quoteWhere, _sum: { amountCents: true } }),
    prisma.order.aggregate({
      where: { AND: [orderWhere, { OR: [{ fulfillmentStage: "DELIVERED" }, { status: "COMPLETE" }] }] },
      _sum: { totalCents: true },
    }),
    prisma.order.groupBy({ by: ["fulfillmentStage"], where: orderWhere, _count: { _all: true } }),
    prisma.user.findMany({
      where: { role: { in: CRM_ROLES }, ...(ownOnly ? { id: ownOnly } : {}) },
      select: { id: true, name: true, email: true },
      orderBy: [{ name: "asc" }, { email: "asc" }],
    }),
  ]);

  // Per-status totals, folded from the owner grouping (every lead is in exactly one owner group).
  const byStatus = new Map<LeadStatus, { count: number; value: number }>();
  for (const row of byOwner) {
    const entry = byStatus.get(row.status) ?? { count: 0, value: 0 };
    entry.count += row._count._all;
    entry.value += row._sum.dealValue ?? 0;
    byStatus.set(row.status, entry);
  }
  const atStatus = (status: LeadStatus) => byStatus.get(status) ?? { count: 0, value: 0 };
  const totals = outcome(byOwner);
  const totalLeads = totals.count;

  // Sources
  const sourceGroups = new Map<string, GroupRow[]>();
  for (const row of bySource) sourceGroups.set(row.source, [...(sourceGroups.get(row.source) ?? []), row]);
  const sources = [...sourceGroups.entries()]
    .map(([source, rows]) => ({ source, ...outcome(rows) }))
    .sort((a, b) => b.count - a.count || a.source.localeCompare(b.source));

  // Owners: every CRM user in scope, then unassigned leads and owners who left the CRM.
  const ownerGroups = new Map<string | null, GroupRow[]>(users.map((user) => [user.id, []]));
  for (const row of byOwner) ownerGroups.set(row.ownerId, [...(ownerGroups.get(row.ownerId) ?? []), row]);
  const names = new Map(users.map((user) => [user.id, user.name?.trim() || user.email]));
  const team = [...ownerGroups.entries()].map(([ownerId, rows]) => {
    const { count, ...rest } = outcome(rows);
    return {
      ownerId,
      // null shows as "Unassigned" on the page.
      name: ownerId ? (names.get(ownerId) ?? "Former user") : null,
      leads: count,
      ...rest,
    };
  });

  // Funnel
  const lost = atStatus("LOST").count;
  let previous: number | null = null;
  const funnel = FUNNEL_STAGES.map((status, index) => {
    const reached =
      FUNNEL_STAGES.slice(index).reduce((sum, later) => sum + atStatus(later).count, 0) + (index === 0 ? lost : 0);
    const conversion = previous === null ? null : previous ? Math.round((1000 * reached) / previous) / 10 : 0;
    previous = reached;
    return { status, label: STAGE_LABEL[status], count: atStatus(status).count, reached, conversion };
  });

  // Forecast
  const forecastStages = (Object.keys(STAGE_WEIGHT_BPS) as (keyof typeof STAGE_WEIGHT_BPS)[]).map((status) => {
    const { count, value } = atStatus(status);
    const probabilityBps = STAGE_WEIGHT_BPS[status];
    return {
      status,
      label: STAGE_LABEL[status],
      count,
      probabilityBps,
      openValue: value,
      weightedValue: Math.round((value * probabilityBps) / 10_000),
    };
  });

  return {
    range: { from: range.from ?? null, to: range.to ?? null, timeZone: STAFF_TIMEZONE },
    totalLeads,
    wonRate: totalLeads ? Number(((totals.won / totalLeads) * 100).toFixed(1)) : 0,
    closedWinRate: totals.winRate,
    won: totals.won,
    lost: totals.lost,
    deliveredValue: Math.round((deliveredSum._sum.totalCents ?? 0) / 100),
    quoteVolume: Math.round((quoteSum._sum.amountCents ?? 0) / 100),
    sources,
    team,
    funnel,
    forecast: {
      stages: forecastStages,
      openValue: forecastStages.reduce((sum, row) => sum + row.openValue, 0),
      weightedValue: forecastStages.reduce((sum, row) => sum + row.weightedValue, 0),
    },
    fulfillment: FULFILLMENT_STAGES.map((stage) => ({
      stage: FULFILLMENT_LABEL[stage],
      count: byStage.find((row) => row.fulfillmentStage === stage)?._count._all ?? 0,
    })),
  };
}
