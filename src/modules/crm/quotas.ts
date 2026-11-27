import { Prisma } from "@prisma/client";
import { z } from "zod";
import { recordAudit } from "@/lib/audit.js";
import { hasPermission } from "@/lib/permissions.js";
import { prisma } from "@/lib/prisma.js";
import { zonedDateToUtc } from "@/lib/timezone.js";
import { STAFF_TIMEZONE } from "@/modules/calls/calls.constants.js";
import { AppError } from "@/utils/appError.js";
import { getCompanySettings } from "./company-settings.js";
import type { AccessScope } from "./crm.records.js";

/**
 * F-062 / T-098: monthly sales quotas for a user or a team, with two progress figures that are
 * never added together:
 *
 * - Won-lead value: `dealValue` (whole dollars, so × 100) of leads whose `wonAt` falls in the month.
 *   It is pipeline value a salesperson closed, not money received.
 * - Paid-invoice revenue: `paidCents` of invoices whose status is PAID and whose last payment date
 *   falls in the month. Only invoices in the company currency count; others are reported apart.
 *
 * Both are credited to the lead's owner; an invoice without a lead is credited to whoever created
 * it. A team's figure is the sum for its current members. Months follow the staff time zone, like
 * the reports page.
 */

export const MAX_TARGET_CENTS = 100_000_000_00; // $100M; well above any real monthly target.

export const monthSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use YYYY-MM");

export const quotaMonthQuerySchema = z.object({ month: monthSchema }).strict();

export const setQuotaSchema = z
  .object({
    month: monthSchema,
    userId: z.string().min(1).max(64).optional(),
    teamId: z.string().min(1).max(64).optional(),
    targetCents: z
      .number()
      .int("Use whole cents")
      .positive("Set a target above zero")
      .max(MAX_TARGET_CENTS, "That target is too large"),
  })
  .strict()
  .refine((value) => Boolean(value.userId) !== Boolean(value.teamId), "Choose a person or a team, not both");

export type SetQuotaInput = z.infer<typeof setQuotaSchema>;
type Actor = { actorId: string | null; ip?: string | null };

/** The calendar month as stored dates, plus its UTC bounds in the staff time zone. */
export function monthBounds(month: string) {
  const [year, monthNumber] = month.split("-").map(Number) as [number, number];
  const nextYear = monthNumber === 12 ? year + 1 : year;
  const nextMonth = monthNumber === 12 ? 1 : monthNumber + 1;
  return {
    periodStart: new Date(Date.UTC(year, monthNumber - 1, 1)),
    periodEnd: new Date(Date.UTC(year, monthNumber, 0)),
    startsAt: zonedDateToUtc(year, monthNumber, 1, 0, 0, STAFF_TIMEZONE),
    endsAt: zonedDateToUtc(nextYear, nextMonth, 1, 0, 0, STAFF_TIMEZONE),
  };
}

/** Whole-number percent of the target, not capped at 100. */
export function percentOf(valueCents: number, targetCents: number) {
  return targetCents > 0 ? Math.round((valueCents * 100) / targetCents) : 0;
}

/** Staff see quotas set for them and for teams they belong to (teammates' too under team scope). */
async function visibleWhere(access: AccessScope): Promise<Prisma.QuotaWhereInput> {
  if (access.scope === "all") return {};
  let userIds = [access.userId];
  if (access.scope === "team") {
    const shared = await prisma.teamMember.findMany({
      where: { team: { members: { some: { userId: access.userId } } } },
      select: { userId: true },
    });
    userIds = [...new Set([access.userId, ...shared.map((member) => member.userId)])];
  }
  return { OR: [{ userId: { in: userIds } }, { team: { members: { some: { userId: access.userId } } } }] };
}

const quotaInclude = {
  user: { select: { id: true, name: true, email: true } },
  team: { select: { id: true, name: true, members: { select: { userId: true } } } },
} satisfies Prisma.QuotaInclude;

type QuotaRow = Prisma.QuotaGetPayload<{ include: typeof quotaInclude }>;

function presentQuota(row: QuotaRow) {
  const owner = row.user
    ? { type: "user" as const, id: row.user.id, name: row.user.name?.trim() || row.user.email }
    : { type: "team" as const, id: row.team!.id, name: row.team!.name };
  return {
    id: row.id,
    owner,
    periodStart: row.periodStart.toISOString().slice(0, 10),
    periodEnd: row.periodEnd.toISOString().slice(0, 10),
    targetCents: row.targetCents,
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function quotasFor(month: string, access: AccessScope) {
  const { periodStart } = monthBounds(month);
  return prisma.quota.findMany({
    where: { AND: [{ periodStart }, await visibleWhere(access)] },
    include: quotaInclude,
    // People first, then teams, each by name.
    orderBy: [{ teamId: { sort: "asc", nulls: "first" } }, { user: { name: "asc" } }, { team: { name: "asc" } }],
  });
}

export async function listQuotas(month: string, access: AccessScope) {
  const rows = await quotasFor(month, access);
  return { month, quotas: rows.map(presentQuota) };
}

export async function setQuota(input: SetQuotaInput, actor: Actor) {
  const { periodStart, periodEnd } = monthBounds(input.month);
  if (input.userId) {
    const user = await prisma.user.findUnique({ where: { id: input.userId }, select: { role: true } });
    if (!user || !hasPermission(user.role, "leads:write")) {
      throw new AppError("Set quotas for people who work leads", 400, "VALIDATION_ERROR");
    }
  } else {
    const team = await prisma.team.findUnique({ where: { id: input.teamId! }, select: { id: true } });
    if (!team) throw new AppError("Team not found", 400, "VALIDATION_ERROR");
  }

  return prisma.$transaction(async (tx) => {
    const where: Prisma.QuotaWhereUniqueInput = input.userId
      ? { userId_periodStart: { userId: input.userId, periodStart } }
      : { teamId_periodStart: { teamId: input.teamId!, periodStart } };
    const before = await tx.quota.findUnique({ where, select: { targetCents: true } });
    const row = await tx.quota.upsert({
      where,
      create: {
        userId: input.userId ?? null,
        teamId: input.teamId ?? null,
        periodStart,
        periodEnd,
        targetCents: input.targetCents,
        createdById: actor.actorId,
      },
      update: { targetCents: input.targetCents },
      include: quotaInclude,
    });
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "quota.set",
      entityType: "Quota",
      entityId: row.id,
      before: before ? { targetCents: before.targetCents } : null,
      after: { month: input.month, userId: row.userId, teamId: row.teamId, targetCents: row.targetCents },
    });
    return { quota: presentQuota(row), replaced: Boolean(before) };
  });
}

export async function deleteQuota(id: string, actor: Actor) {
  return prisma.$transaction(async (tx) => {
    const row = await tx.quota.findUnique({ where: { id } });
    if (!row) throw new AppError("Quota not found", 404, "NOT_FOUND");
    await tx.quota.delete({ where: { id } });
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "quota.delete",
      entityType: "Quota",
      entityId: id,
      before: { userId: row.userId, teamId: row.teamId, targetCents: row.targetCents },
    });
    return { id };
  });
}

type Totals = Map<string, { cents: number; count: number }>;

/** Won-lead value per owner for leads won inside the month. */
async function wonByOwner(startsAt: Date, endsAt: Date): Promise<Totals> {
  const rows = await prisma.lead.groupBy({
    by: ["ownerId"],
    where: { status: "CONVERTED", wonAt: { gte: startsAt, lt: endsAt }, ownerId: { not: null } },
    _sum: { dealValue: true },
    _count: { _all: true },
  });
  return new Map(
    rows.map((row) => [row.ownerId!, { cents: (row._sum.dealValue ?? 0) * 100, count: row._count._all }]),
  );
}

/** Paid-invoice revenue per credited person, for invoices whose last payment falls in the month. */
async function paidByPerson(startsAt: Date, endsAt: Date, currency: string) {
  const rows = await prisma.$queryRaw<{ userId: string | null; currency: string; cents: bigint; count: bigint }[]>`
    SELECT COALESCE(l."ownerId", i."createdById") AS "userId",
           LOWER(i."currency") AS "currency",
           SUM(i."paidCents")::bigint AS "cents",
           COUNT(*)::bigint AS "count"
    FROM "Invoice" i
    LEFT JOIN "Lead" l ON l."id" = i."leadId"
    JOIN LATERAL (
      SELECT MAX(p."paidAt") AS "paidOn"
      FROM "ClientPayment" p
      WHERE p."invoiceId" = i."id" AND p."kind" = 'PAYMENT'
    ) last ON TRUE
    WHERE i."status" = 'PAID' AND last."paidOn" >= ${startsAt} AND last."paidOn" < ${endsAt}
    GROUP BY 1, 2`;
  const totals: Totals = new Map();
  let otherCurrencyInvoices = 0;
  for (const row of rows) {
    if (row.currency !== currency.toLowerCase()) {
      otherCurrencyInvoices += Number(row.count);
      continue;
    }
    if (!row.userId) continue;
    const current = totals.get(row.userId) ?? { cents: 0, count: 0 };
    totals.set(row.userId, { cents: current.cents + Number(row.cents), count: current.count + Number(row.count) });
  }
  return { totals, otherCurrencyInvoices };
}

function sumFor(totals: Totals, userIds: string[]) {
  return userIds.reduce(
    (sum, id) => {
      const row = totals.get(id);
      return row ? { cents: sum.cents + row.cents, count: sum.count + row.count } : sum;
    },
    { cents: 0, count: 0 },
  );
}

export async function quotaProgress(month: string, access: AccessScope) {
  const { startsAt, endsAt } = monthBounds(month);
  const [rows, settings] = await Promise.all([quotasFor(month, access), getCompanySettings()]);
  if (!rows.length) {
    return { month, timeZone: STAFF_TIMEZONE, currency: settings.currency, quotas: [], otherCurrencyInvoices: 0 };
  }
  const [won, paid] = await Promise.all([wonByOwner(startsAt, endsAt), paidByPerson(startsAt, endsAt, settings.currency)]);
  return {
    month,
    timeZone: STAFF_TIMEZONE,
    currency: settings.currency,
    otherCurrencyInvoices: paid.otherCurrencyInvoices,
    quotas: rows.map((row) => {
      const members = row.userId ? [row.userId] : row.team!.members.map((member) => member.userId);
      const wonSum = sumFor(won, members);
      const paidSum = sumFor(paid.totals, members);
      return {
        ...presentQuota(row),
        memberCount: members.length,
        wonValueCents: wonSum.cents,
        wonLeads: wonSum.count,
        wonPercent: percentOf(wonSum.cents, row.targetCents),
        paidRevenueCents: paidSum.cents,
        paidInvoices: paidSum.count,
        revenuePercent: percentOf(paidSum.cents, row.targetCents),
      };
    }),
  };
}
