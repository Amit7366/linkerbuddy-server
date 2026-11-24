import type { LedgerDirection, Prisma } from "@prisma/client";
import { getCompanySettings } from "@/modules/crm/company-settings.js";
import { prisma } from "@/lib/prisma.js";
import { AppError } from "@/utils/appError.js";
import type { ProfitAndLossQuery } from "./finance.validation.js";
import {
  cashFlowMonths,
  expenseBreakdownByCategory,
  ledgerTotals,
  overviewWindow,
  safeTimeZone,
  type CategoryTotalRow,
  type LedgerSlice,
} from "./overview.js";

export type LedgerCategorySlice = LedgerSlice & {
  category: string;
  postedOn: string;
};

export type PeriodTotals = {
  revenueCents: number;
  expensesCents: number;
  netCents: number;
  marginBps: number | null;
};

export type CategoryPeriodRow = {
  category: string;
  amountCents: number;
  previousCents: number;
};

export type ProfitAndLossStatement = {
  from: string;
  to: string;
  previousFrom: string;
  previousTo: string;
  timezone: string;
  currency: string;
  revenueCents: number;
  expensesCents: number;
  netCents: number;
  marginBps: number | null;
  previous: PeriodTotals;
  revenueByCategory: CategoryPeriodRow[];
  expensesByCategory: CategoryPeriodRow[];
  monthly: ReturnType<typeof cashFlowMonths>;
};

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

function csvCell(value: string | number | null | undefined) {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

export function periodLengthDays(from: string, to: string) {
  const start = Date.parse(`${from}T00:00:00.000Z`);
  const end = Date.parse(`${to}T00:00:00.000Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    throw new AppError("from must be on or before to", 400, "VALIDATION_ERROR");
  }
  return Math.round((end - start) / 86_400_000) + 1;
}

export function shiftDateKey(dateKey: string, days: number) {
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) {
    throw new AppError("Invalid date", 400, "VALIDATION_ERROR");
  }
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Inclusive day count of `[from, to]`, placed immediately before `from`. */
export function previousPeriod(from: string, to: string) {
  const length = periodLengthDays(from, to);
  const previousTo = shiftDateKey(from, -1);
  return { from: shiftDateKey(previousTo, -(length - 1)), to: previousTo };
}

export function marginBps(netCents: number, revenueCents: number) {
  if (revenueCents === 0) return null;
  return Math.round((netCents * 10_000) / revenueCents);
}

export function mergeCategoryPeriods(
  current: CategoryTotalRow[],
  previous: CategoryTotalRow[],
): CategoryPeriodRow[] {
  const byCategory = new Map<string, CategoryPeriodRow>();
  for (const row of current) {
    byCategory.set(row.category, { category: row.category, amountCents: row.amountCents, previousCents: 0 });
  }
  for (const row of previous) {
    const existing = byCategory.get(row.category) ?? {
      category: row.category,
      amountCents: 0,
      previousCents: 0,
    };
    existing.previousCents = row.amountCents;
    byCategory.set(row.category, existing);
  }
  return [...byCategory.values()].sort(
    (a, b) =>
      Math.abs(b.amountCents) - Math.abs(a.amountCents) ||
      Math.abs(b.previousCents) - Math.abs(a.previousCents) ||
      a.category.localeCompare(b.category),
  );
}

function inRange(postedOn: string, from: string, to: string) {
  return postedOn >= from && postedOn <= to;
}

function totalsFor(rows: LedgerSlice[]): PeriodTotals {
  const totals = ledgerTotals(rows);
  return { ...totals, marginBps: marginBps(totals.netCents, totals.revenueCents) };
}

function categoryRows(rows: LedgerCategorySlice[], direction: LedgerDirection) {
  return expenseBreakdownByCategory(rows.filter((row) => row.direction === direction));
}

export function statementFromRows(
  rows: LedgerCategorySlice[],
  current: { from: string; to: string },
): Omit<ProfitAndLossStatement, "timezone" | "currency"> {
  const previous = previousPeriod(current.from, current.to);
  const currentRows = rows.filter((row) => inRange(row.postedOn, current.from, current.to));
  const previousRows = rows.filter((row) => inRange(row.postedOn, previous.from, previous.to));
  const totals = totalsFor(currentRows);
  return {
    from: current.from,
    to: current.to,
    previousFrom: previous.from,
    previousTo: previous.to,
    ...totals,
    previous: totalsFor(previousRows),
    revenueByCategory: mergeCategoryPeriods(
      categoryRows(currentRows, "INCOME"),
      categoryRows(previousRows, "INCOME"),
    ),
    expensesByCategory: mergeCategoryPeriods(
      categoryRows(currentRows, "EXPENSE"),
      categoryRows(previousRows, "EXPENSE"),
    ),
    monthly: cashFlowMonths(current.from, current.to, currentRows),
  };
}

/** Signed category totals the same way the transaction list would sum the range. */
export function transactionListCategoryTotals(
  rows: LedgerCategorySlice[],
  direction: LedgerDirection,
) {
  return Object.fromEntries(categoryRows(rows, direction).map((row) => [row.category, row.amountCents]));
}

export function profitAndLossCsv(statement: ProfitAndLossStatement) {
  const lines = [
    ["Timezone", statement.timezone],
    ["Currency", statement.currency],
    ["From", statement.from],
    ["To", statement.to],
    ["Previous from", statement.previousFrom],
    ["Previous to", statement.previousTo],
    [],
    ["Section", "Category", "Current cents", "Previous cents"],
    ...statement.revenueByCategory.map((row) => [
      "Revenue",
      row.category,
      row.amountCents,
      row.previousCents,
    ]),
    ["Revenue", "Total", statement.revenueCents, statement.previous.revenueCents],
    ...statement.expensesByCategory.map((row) => [
      "Expenses",
      row.category,
      row.amountCents,
      row.previousCents,
    ]),
    ["Expenses", "Total", statement.expensesCents, statement.previous.expensesCents],
    ["Net", "", statement.netCents, statement.previous.netCents],
    ["Margin bps", "", statement.marginBps, statement.previous.marginBps],
  ];
  return `\uFEFF${lines.map((row) => row.map(csvCell).join(",")).join("\r\n")}`;
}

export async function getProfitAndLoss(query: ProfitAndLossQuery): Promise<ProfitAndLossStatement> {
  const settings = await getCompanySettings();
  const timezone = safeTimeZone(settings.timezone);
  const current = overviewWindow(query, timezone);
  const previous = previousPeriod(current.from, current.to);
  const postedOn: Prisma.DateTimeFilter = {
    gte: parseDay(previous.from),
    lte: parseDay(current.to),
  };
  const rows = await prisma.financialTransaction.findMany({
    where: { postedOn },
    select: {
      postedOn: true,
      direction: true,
      polarity: true,
      category: true,
      amountCents: true,
    },
  });
  return {
    timezone,
    currency: settings.currency,
    ...statementFromRows(
      rows.map((row) => ({
        postedOn: dateOnly(row.postedOn),
        direction: row.direction,
        polarity: row.polarity,
        category: row.category,
        amountCents: row.amountCents,
      })),
      current,
    ),
  };
}

export async function exportProfitAndLossCsv(query: ProfitAndLossQuery) {
  return {
    csv: profitAndLossCsv(await getProfitAndLoss(query)),
    filename: "linkerbuddy-profit-and-loss.csv",
  };
}
