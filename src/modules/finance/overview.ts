import type { InvoiceStatus, LedgerDirection, LedgerPolarity, Prisma } from "@prisma/client";
import { getCompanySettings } from "@/modules/crm/company-settings.js";
import { prisma } from "@/lib/prisma.js";
import { DEFAULT_TZ, dateKeyInZone, parseDateKey, zonedParts } from "@/lib/timezone.js";
import { AppError } from "@/utils/appError.js";
import type { OverviewQuery } from "./finance.validation.js";

const IGNORED_RECEIVABLE_STATUSES = new Set<InvoiceStatus>(["DRAFT", "CANCELLED"]);
const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const TOP_CLIENT_LIMIT = 8;

export type LedgerSlice = {
  direction: LedgerDirection;
  polarity: LedgerPolarity;
  amountCents: number;
};

export type InvoiceReceivableSlice = {
  status: InvoiceStatus | string;
  totalCents: number;
  paidCents: number;
  creditedCents?: number;
  dueDate: string;
};

export type CashFlowMonth = {
  month: string;
  label: string;
  incomeCents: number;
  expenseCents: number;
};

export type ClientRevenueRow = {
  companyId: string | null;
  name: string;
  revenueCents: number;
};

export type CategoryTotalRow = {
  category: string;
  amountCents: number;
};

function pad(value: number) {
  return String(value).padStart(2, "0");
}

function lastDayOfMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function dateOnly(value: Date) {
  return value.toISOString().slice(0, 10);
}

function parseDay(value: string) {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError("Invalid date", 400, "VALIDATION_ERROR");
  }
  return parsed;
}

export function safeTimeZone(timeZone: string | null | undefined) {
  const candidate = timeZone?.trim() || DEFAULT_TZ;
  try {
    zonedParts(new Date(), candidate);
    return candidate;
  } catch {
    return DEFAULT_TZ;
  }
}

export function overviewWindow(
  input: { from?: string; to?: string; period?: "month" | "quarter" | "year" },
  timeZone: string,
  now = new Date(),
) {
  const zone = safeTimeZone(timeZone);
  if (input.from && input.to) {
    if (input.from > input.to) {
      throw new AppError("from must be on or before to", 400, "VALIDATION_ERROR");
    }
    return { from: input.from, to: input.to };
  }

  const parts = zonedParts(now, zone);
  const period = input.period ?? "month";
  if (period === "year") {
    return { from: `${parts.year}-01-01`, to: `${parts.year}-12-31` };
  }
  if (period === "quarter") {
    const quarterStart = Math.floor((parts.month - 1) / 3) * 3 + 1;
    const quarterEnd = quarterStart + 2;
    return {
      from: `${parts.year}-${pad(quarterStart)}-01`,
      to: `${parts.year}-${pad(quarterEnd)}-${pad(lastDayOfMonth(parts.year, quarterEnd))}`,
    };
  }
  return {
    from: `${parts.year}-${pad(parts.month)}-01`,
    to: `${parts.year}-${pad(parts.month)}-${pad(lastDayOfMonth(parts.year, parts.month))}`,
  };
}

export function ledgerTotals(rows: LedgerSlice[]) {
  let incomeNormal = 0;
  let incomeReversal = 0;
  let expenseNormal = 0;
  let expenseReversal = 0;
  for (const row of rows) {
    if (row.direction === "INCOME") {
      if (row.polarity === "REVERSAL") incomeReversal += row.amountCents;
      else incomeNormal += row.amountCents;
    } else if (row.polarity === "REVERSAL") {
      expenseReversal += row.amountCents;
    } else {
      expenseNormal += row.amountCents;
    }
  }
  const revenueCents = incomeNormal - incomeReversal;
  const expensesCents = expenseNormal - expenseReversal;
  return { revenueCents, expensesCents, netCents: revenueCents - expensesCents };
}

export function invoiceReceivables(invoices: InvoiceReceivableSlice[], today: string) {
  let outstandingCents = 0;
  let overdueCount = 0;
  let overdueCents = 0;
  for (const invoice of invoices) {
    if (IGNORED_RECEIVABLE_STATUSES.has(invoice.status as InvoiceStatus)) continue;
    const creditedCents = invoice.creditedCents ?? 0;
    const balance = Math.max(0, invoice.totalCents - creditedCents - invoice.paidCents);
    if (balance <= 0) continue;
    outstandingCents += balance;
    if (invoice.dueDate < today) {
      overdueCount += 1;
      overdueCents += balance;
    }
  }
  return { outstandingCents, overdueCount, overdueCents };
}

function monthBuckets(from: string, to: string) {
  const start = parseDateKey(from);
  const end = parseDateKey(to);
  if (!start || !end) return [];
  const spanYears = start.year !== end.year;
  const buckets: CashFlowMonth[] = [];
  let year = start.year;
  let month = start.month;
  while (year < end.year || (year === end.year && month <= end.month)) {
    const key = `${year}-${pad(month)}`;
    const monthName = MONTH_LABELS[month - 1] ?? key;
    buckets.push({
      month: key,
      label: spanYears ? `${monthName} ${String(year).slice(2)}` : monthName,
      incomeCents: 0,
      expenseCents: 0,
    });
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return buckets;
}

export function cashFlowMonths(from: string, to: string, rows: (LedgerSlice & { postedOn: string })[]) {
  const buckets = monthBuckets(from, to);
  const byMonth = new Map(buckets.map((bucket) => [bucket.month, bucket]));
  for (const row of rows) {
    const bucket = byMonth.get(row.postedOn.slice(0, 7));
    if (!bucket) continue;
    const signed = row.polarity === "REVERSAL" ? -row.amountCents : row.amountCents;
    if (row.direction === "INCOME") bucket.incomeCents += signed;
    else bucket.expenseCents += signed;
  }
  return buckets;
}

export function topClientsByRevenue(
  rows: { companyId: string | null; companyName: string | null; polarity: LedgerPolarity; amountCents: number }[],
  limit = TOP_CLIENT_LIMIT,
): ClientRevenueRow[] {
  const byCompany = new Map<string, ClientRevenueRow>();
  for (const row of rows) {
    const key = row.companyId ?? "";
    const current = byCompany.get(key) ?? {
      companyId: row.companyId,
      name: row.companyName?.trim() || (row.companyId ? "Unknown" : "Unassigned"),
      revenueCents: 0,
    };
    current.revenueCents += row.polarity === "REVERSAL" ? -row.amountCents : row.amountCents;
    byCompany.set(key, current);
  }
  return [...byCompany.values()]
    .filter((row) => row.revenueCents !== 0)
    .sort((a, b) => b.revenueCents - a.revenueCents || a.name.localeCompare(b.name))
    .slice(0, limit);
}

export function expenseBreakdownByCategory(
  rows: { category: string; polarity: LedgerPolarity; amountCents: number }[],
): CategoryTotalRow[] {
  const byCategory = new Map<string, number>();
  for (const row of rows) {
    const signed = row.polarity === "REVERSAL" ? -row.amountCents : row.amountCents;
    byCategory.set(row.category, (byCategory.get(row.category) ?? 0) + signed);
  }
  return [...byCategory.entries()]
    .map(([category, amountCents]) => ({ category, amountCents }))
    .filter((row) => row.amountCents !== 0)
    .sort((a, b) => b.amountCents - a.amountCents || a.category.localeCompare(b.category));
}

function sumGroup(
  groups: { direction: LedgerDirection; polarity: LedgerPolarity; _sum: { amountCents: number | null } }[],
) {
  return ledgerTotals(
    groups.map((group) => ({
      direction: group.direction,
      polarity: group.polarity,
      amountCents: group._sum.amountCents ?? 0,
    })),
  );
}

export async function getFinanceOverview(query: OverviewQuery) {
  const settings = await getCompanySettings();
  const timezone = safeTimeZone(settings.timezone);
  const { from, to } = overviewWindow(query, timezone);
  const postedOn: Prisma.DateTimeFilter = { gte: parseDay(from), lte: parseDay(to) };

  const [totalsGroup, cashGroup, clientGroup, expenseGroup, invoices] = await Promise.all([
    prisma.financialTransaction.groupBy({
      by: ["direction", "polarity"],
      where: { postedOn },
      _sum: { amountCents: true },
    }),
    prisma.financialTransaction.groupBy({
      by: ["postedOn", "direction", "polarity"],
      where: { postedOn },
      _sum: { amountCents: true },
    }),
    prisma.financialTransaction.groupBy({
      by: ["companyId", "polarity"],
      where: { postedOn, direction: "INCOME" },
      _sum: { amountCents: true },
    }),
    prisma.financialTransaction.groupBy({
      by: ["category", "polarity"],
      where: { postedOn, direction: "EXPENSE" },
      _sum: { amountCents: true },
    }),
    prisma.invoice.findMany({
      where: { status: { notIn: ["DRAFT", "CANCELLED"] } },
      select: {
        id: true,
        status: true,
        totalCents: true,
        paidCents: true,
        dueDate: true,
        creditNotes: { select: { amountCents: true } },
      },
    }),
  ]);

  const companyIds = [
    ...new Set(clientGroup.map((row) => row.companyId).filter((id): id is string => Boolean(id))),
  ];
  const companies = companyIds.length
    ? await prisma.company.findMany({
        where: { id: { in: companyIds } },
        select: { id: true, name: true },
      })
    : [];
  const nameById = new Map(companies.map((company) => [company.id, company.name]));

  return {
    from,
    to,
    timezone,
    currency: settings.currency,
    ...sumGroup(totalsGroup),
    ...invoiceReceivables(
      invoices.map((invoice) => ({
        status: invoice.status,
        totalCents: invoice.totalCents,
        paidCents: invoice.paidCents,
        creditedCents: invoice.creditNotes.reduce((sum, note) => sum + note.amountCents, 0),
        dueDate: dateOnly(invoice.dueDate),
      })),
      dateKeyInZone(new Date(), timezone),
    ),
    cashFlow: cashFlowMonths(
      from,
      to,
      cashGroup.map((row) => ({
        postedOn: dateOnly(row.postedOn),
        direction: row.direction,
        polarity: row.polarity,
        amountCents: row._sum.amountCents ?? 0,
      })),
    ),
    topClients: topClientsByRevenue(
      clientGroup.map((row) => ({
        companyId: row.companyId,
        companyName: row.companyId ? (nameById.get(row.companyId) ?? null) : null,
        polarity: row.polarity,
        amountCents: row._sum.amountCents ?? 0,
      })),
    ),
    expenseBreakdown: expenseBreakdownByCategory(
      expenseGroup.map((row) => ({
        category: row.category,
        polarity: row.polarity,
        amountCents: row._sum.amountCents ?? 0,
      })),
    ),
  };
}
