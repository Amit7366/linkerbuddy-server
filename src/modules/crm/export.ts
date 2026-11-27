import type { Prisma } from "@prisma/client";
import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { recordAudit } from "@/lib/audit.js";
import { prisma } from "@/lib/prisma.js";
import { AppError } from "@/utils/appError.js";
import {
  buildWhere as ledgerWhere,
  ledgerInclude,
  present as presentLedgerRow,
  sourceLabels,
  type LedgerTransactionView,
} from "../finance/transactions.js";
import { STAGE_LABEL } from "./crm.records.js";

/**
 * F-065 / T-097: super-admin CSV export of leads and the ledger for a date range of at most one
 * year. Rows are read in keyset batches and written as they arrive, so a large range never sits in
 * memory. The ledger file uses the transaction screen's own filter, row view, columns, order, and
 * amount format, so it matches that screen for the same range.
 */

export const EXPORT_ENTITIES = ["leads", "ledger"] as const;
export type ExportEntity = (typeof EXPORT_ENTITIES)[number];
export const EXPORT_BATCH = 500;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

export const exportParamsSchema = z.object({ entity: z.enum(EXPORT_ENTITIES) });

export const exportQuerySchema = z
  .object({
    from: day,
    to: day,
    // Ledger only: the transaction screen's other filters, so its range can be exported as shown.
    q: z.string().trim().max(120).optional(),
    direction: z.enum(["INCOME", "EXPENSE"]).optional(),
    category: z.string().trim().min(1).max(120).optional(),
    paymentMethodId: z.string().min(1).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const from = parseDay(value.from);
    const to = parseDay(value.to);
    if (!from || !to) {
      ctx.addIssue({ code: "custom", message: "Use a real date", path: [from ? "to" : "from"] });
      return;
    }
    if (from > to) {
      ctx.addIssue({ code: "custom", message: "From must be on or before to", path: ["to"] });
      return;
    }
    if (to >= addOneYear(from)) {
      ctx.addIssue({ code: "custom", message: "Export at most one year per file", path: ["to"] });
    }
  });

export type ExportQuery = z.infer<typeof exportQuerySchema>;

/** Midnight UTC for a YYYY-MM-DD day, or null for a day that does not exist (e.g. 2026-02-30). */
export function parseDay(value: string) {
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date;
}

/** The same calendar day one year later. A range must end before it, so 1 Jan to 31 Dec is the longest. */
export function addOneYear(date: Date) {
  const next = new Date(date);
  next.setUTCFullYear(next.getUTCFullYear() + 1);
  // 29 Feb rolls to 1 Mar; keep it at 28 Feb so the limit is never longer than a year.
  if (next.getUTCDate() !== date.getUTCDate()) next.setUTCDate(0);
  return next;
}

/**
 * One CSV cell. Text that a spreadsheet would run as a formula (=, +, @, tab, or a minus not
 * followed by a digit or $) gets a leading apostrophe; lead names come from a public form.
 */
export function csvCell(value: string | number | null | undefined) {
  let text = String(value ?? "");
  if (/^[=+@\t\r]/.test(text) || /^-(?![\d$])/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export const csvLine = (cells: (string | number | null | undefined)[]) => `${cells.map(csvCell).join(",")}\r\n`;

/** Same output as `formatCents` in the client's crm-format.ts, which the transaction screen uses. */
export function formatCents(cents: number) {
  const negative = cents < 0;
  const absolute = Math.abs(cents);
  const dollars = Math.trunc(absolute / 100).toLocaleString("en-US");
  return `${negative ? "-" : ""}$${dollars}.${String(absolute % 100).padStart(2, "0")}`;
}

/** Same as `sourceLabel` on the transaction screen. */
export function ledgerReference(row: LedgerTransactionView) {
  if (row.invoiceNumber) return row.invoiceNumber;
  if (row.sourceType === "EXPENSE") return "Expense";
  if (row.sourceType === "ADJUSTMENT") return "Adjustment";
  if (row.sourceType === "CREDIT_NOTE") return "Credit note";
  if (row.sourceType === "REFUND") return "Refund";
  return "Payment";
}

/** The transaction screen's columns, in its order, then three for matching rows back to the database. */
export const LEDGER_HEADER = [
  "Date",
  "Type",
  "Category",
  "Reference",
  "Client / vendor",
  "Method",
  "Amount",
  "Polarity",
  "Created by",
  "Amount cents",
  "Source type",
  "Source id",
];

export function ledgerCells(row: LedgerTransactionView) {
  return [
    row.postedOn,
    row.direction === "INCOME" ? "Income" : "Expense",
    row.category,
    ledgerReference(row),
    row.partyName ?? "",
    row.paymentMethodName ?? "",
    formatCents(row.amountCents),
    row.polarity === "REVERSAL" ? "Reversal" : "Normal",
    row.createdByName ?? "",
    row.amountCents,
    row.sourceType,
    row.sourceId,
  ];
}

export const LEAD_HEADER = [
  "Created",
  "Name",
  "Email",
  "Phone",
  "Company",
  "Website",
  "Country",
  "Source",
  "Stage",
  "Score",
  "Value",
  "Monthly budget",
  "Owner",
  "Next follow-up",
  "Customer",
  "Won reason",
  "Lost reason",
  "Updated",
  "Lead id",
];

const leadSelect = {
  id: true,
  name: true,
  email: true,
  phone: true,
  company: true,
  website: true,
  country: true,
  source: true,
  status: true,
  score: true,
  dealValue: true,
  monthlyBudget: true,
  nextFollowUp: true,
  isCustomer: true,
  wonReason: true,
  lostReason: true,
  createdAt: true,
  updatedAt: true,
  owner: { select: { name: true, email: true } },
  companyAccount: { select: { name: true } },
} satisfies Prisma.LeadSelect;

type LeadRow = Prisma.LeadGetPayload<{ select: typeof leadSelect }>;

export function leadCells(lead: LeadRow) {
  return [
    lead.createdAt.toISOString(),
    lead.name,
    lead.email,
    lead.phone ?? "",
    lead.companyAccount?.name ?? lead.company ?? "",
    lead.website ?? "",
    lead.country ?? "",
    lead.source,
    STAGE_LABEL[lead.status],
    lead.score,
    lead.dealValue ?? "",
    lead.monthlyBudget ?? "",
    lead.owner ? lead.owner.name?.trim() || lead.owner.email : "",
    lead.nextFollowUp?.toISOString().slice(0, 10) ?? "",
    lead.isCustomer ? "Yes" : "No",
    lead.wonReason ?? "",
    lead.lostReason ?? "",
    lead.updatedAt.toISOString(),
    lead.id,
  ];
}

/** Rows newer-first, read EXPORT_BATCH at a time after the last (date, id) seen. */
async function* leadBatches(query: ExportQuery) {
  const from = parseDay(query.from)!;
  const end = new Date(parseDay(query.to)!.getTime() + 24 * 60 * 60 * 1000);
  let after: { createdAt: Date; id: string } | null = null;
  for (;;) {
    const where: Prisma.LeadWhereInput = {
      createdAt: { gte: from, lt: end },
      ...(after
        ? { OR: [{ createdAt: { lt: after.createdAt } }, { createdAt: after.createdAt, id: { lt: after.id } }] }
        : {}),
    };
    const rows: LeadRow[] = await prisma.lead.findMany({
      where,
      select: leadSelect,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: EXPORT_BATCH,
    });
    if (!rows.length) return;
    yield rows.map((row) => csvLine(leadCells(row))).join("");
    if (rows.length < EXPORT_BATCH) return;
    const last = rows[rows.length - 1]!;
    after = { createdAt: last.createdAt, id: last.id };
  }
}

/** The transaction screen's default order (newest posted first, then id) and its filter. */
async function* ledgerBatches(query: ExportQuery) {
  const base = await ledgerWhere(query);
  let after: { postedOn: Date; id: string } | null = null;
  for (;;) {
    const where: Prisma.FinancialTransactionWhereInput = after
      ? {
          AND: [
            base,
            { OR: [{ postedOn: { lt: after.postedOn } }, { postedOn: after.postedOn, id: { lt: after.id } }] },
          ],
        }
      : base;
    const rows = await prisma.financialTransaction.findMany({
      where,
      include: ledgerInclude,
      orderBy: [{ postedOn: "desc" }, { id: "desc" }],
      take: EXPORT_BATCH,
    });
    if (!rows.length) return;
    const sources = await sourceLabels(rows);
    yield rows.map((row) => csvLine(ledgerCells(presentLedgerRow(row, sources)))).join("");
    if (rows.length < EXPORT_BATCH) return;
    const last = rows[rows.length - 1]!;
    after = { postedOn: last.postedOn, id: last.id };
  }
}

function assertFiltersFit(entity: ExportEntity, query: ExportQuery) {
  if (entity === "leads" && (query.q || query.direction || query.category || query.paymentMethodId)) {
    throw new AppError("Lead export takes only from and to", 400, "VALIDATION_ERROR");
  }
}

/** Route guard run before the rate limiter, so a request that will be refused does not spend the budget. */
export function exportFiltersFit(req: Request, _res: Response, next: NextFunction) {
  try {
    assertFiltersFit(req.params.entity as ExportEntity, req.query as unknown as ExportQuery);
    next();
  } catch (error) {
    next(error);
  }
}

export type ExportStream = {
  filename: string;
  /** The header line, with a BOM so Excel reads UTF-8, then each batch of rows. */
  chunks: AsyncGenerator<string>;
};

export function exportFilename(entity: ExportEntity, query: ExportQuery) {
  return `linkerbuddy-${entity}-${query.from}-to-${query.to}.csv`;
}

export async function startExport(
  entity: ExportEntity,
  query: ExportQuery,
  actor: { actorId: string | null; ip?: string | null },
): Promise<ExportStream> {
  assertFiltersFit(entity, query);
  await recordAudit(prisma, {
    actorId: actor.actorId,
    ip: actor.ip,
    action: `export.${entity}`,
    entityType: "Export",
    entityId: entity,
    after: { ...query },
  });
  const header = entity === "leads" ? LEAD_HEADER : LEDGER_HEADER;
  const batches = entity === "leads" ? leadBatches(query) : ledgerBatches(query);
  async function* chunks() {
    yield `﻿${csvLine(header)}`;
    yield* batches;
  }
  return { filename: exportFilename(entity, query), chunks: chunks() };
}
