import type { LedgerDirection, LedgerPolarity, LedgerSourceType, Prisma } from "@prisma/client";
import { recordAudit } from "@/lib/audit.js";
import { assertCents } from "@/lib/money.js";
import { prisma } from "@/lib/prisma.js";
import { AppError } from "@/utils/appError.js";
import type { CreateAdjustmentInput, ListTransactionsQuery } from "./finance.validation.js";
import { writeAdjustment } from "./ledger.js";
import { requireActivePaymentMethod } from "./payment-methods.js";

type Actor = { actorId?: string | null; ip?: string | null };

export const ledgerInclude = {
  company: { select: { id: true, name: true } },
  paymentMethod: { select: { id: true, name: true } },
  createdBy: { select: { id: true, name: true, email: true } },
} satisfies Prisma.FinancialTransactionInclude;

export type LedgerRow = Prisma.FinancialTransactionGetPayload<{ include: typeof ledgerInclude }>;

const CSV_CAP = 5000;

export type LedgerTransactionView = {
  id: string;
  postedOn: string;
  direction: LedgerDirection;
  polarity: LedgerPolarity;
  category: string;
  amountCents: number;
  sourceType: LedgerSourceType;
  sourceId: string;
  invoiceId: string | null;
  invoiceNumber: string | null;
  expenseId: string | null;
  partyName: string | null;
  paymentMethodId: string | null;
  paymentMethodName: string | null;
  memo: string | null;
  createdById: string | null;
  createdByName: string | null;
  createdAt: string;
};

function dateOnly(value: Date) {
  return value.toISOString().slice(0, 10);
}

function parseDay(value: string) {
  const day = value.includes("T") ? value.slice(0, 10) : value;
  const parsed = new Date(`${day}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError("Invalid date", 400, "VALIDATION_ERROR");
  }
  return parsed;
}

function csvCell(value: string | number | null | undefined) {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

function sortOrder(sort: ListTransactionsQuery["sort"]): Prisma.FinancialTransactionOrderByWithRelationInput[] {
  const descending = !sort || sort.startsWith("-");
  const field = (sort?.replace(/^-/, "") || "postedOn") as "postedOn" | "amountCents";
  return [{ [field]: descending ? "desc" : "asc" }, { id: "desc" }];
}

async function searchWhere(q: string): Promise<Prisma.FinancialTransactionWhereInput> {
  const term = q.trim();
  const [expenses, payments] = await Promise.all([
    prisma.expense.findMany({
      where: { vendorName: { contains: term, mode: "insensitive" } },
      select: { id: true },
      take: 200,
    }),
    prisma.clientPayment.findMany({
      where: {
        OR: [
          { invoice: { number: { contains: term, mode: "insensitive" } } },
          { reference: { contains: term, mode: "insensitive" } },
        ],
      },
      select: { id: true },
      take: 200,
    }),
  ]);
  const expenseIds = expenses.map((row) => row.id);
  const paymentIds = payments.map((row) => row.id);
  const clauses: Prisma.FinancialTransactionWhereInput[] = [
    { category: { contains: term, mode: "insensitive" } },
    { memo: { contains: term, mode: "insensitive" } },
    { company: { name: { contains: term, mode: "insensitive" } } },
  ];
  if (expenseIds.length) {
    clauses.push({ sourceType: "EXPENSE", sourceId: { in: expenseIds } });
  }
  if (paymentIds.length) {
    clauses.push({ sourceType: { in: ["PAYMENT", "REFUND"] }, sourceId: { in: paymentIds } });
  }
  return { OR: clauses };
}

export async function buildWhere(query: Pick<ListTransactionsQuery, "q" | "direction" | "category" | "paymentMethodId" | "from" | "to">): Promise<Prisma.FinancialTransactionWhereInput> {
  const filters: Prisma.FinancialTransactionWhereInput[] = [];
  if (query.direction) filters.push({ direction: query.direction });
  if (query.category) filters.push({ category: query.category });
  if (query.paymentMethodId) filters.push({ paymentMethodId: query.paymentMethodId });
  if (query.from || query.to) {
    const postedOn: Prisma.DateTimeFilter = {};
    if (query.from) postedOn.gte = parseDay(query.from);
    if (query.to) postedOn.lte = parseDay(query.to);
    filters.push({ postedOn });
  }
  if (query.from && query.to && query.from > query.to) {
    throw new AppError("from must be on or before to", 400, "VALIDATION_ERROR");
  }
  if (query.q?.trim()) filters.push(await searchWhere(query.q));
  if (!filters.length) return {};
  return { AND: filters };
}

export async function sourceLabels(rows: LedgerRow[]) {
  const paymentIds = rows
    .filter((row) => row.sourceType === "PAYMENT" || row.sourceType === "REFUND")
    .map((row) => row.sourceId);
  const expenseIds = rows.filter((row) => row.sourceType === "EXPENSE").map((row) => row.sourceId);
  const creditNoteIds = rows.filter((row) => row.sourceType === "CREDIT_NOTE").map((row) => row.sourceId);
  const [payments, expenses, creditNotes] = await Promise.all([
    paymentIds.length
      ? prisma.clientPayment.findMany({
          where: { id: { in: paymentIds } },
          select: {
            id: true,
            invoiceId: true,
            invoice: { select: { number: true } },
            company: { select: { name: true } },
          },
        })
      : Promise.resolve([]),
    expenseIds.length
      ? prisma.expense.findMany({
          where: { id: { in: expenseIds } },
          select: { id: true, vendorName: true },
        })
      : Promise.resolve([]),
    creditNoteIds.length
      ? prisma.creditNote.findMany({
          where: { id: { in: creditNoteIds } },
          select: {
            id: true,
            number: true,
            invoiceId: true,
            invoice: {
              select: {
                number: true,
                company: { select: { name: true } },
              },
            },
          },
        })
      : Promise.resolve([]),
  ]);
  const paymentById = new Map(payments.map((row) => [row.id, row]));
  const expenseById = new Map(expenses.map((row) => [row.id, row]));
  const creditNoteById = new Map(creditNotes.map((row) => [row.id, row]));
  return { paymentById, expenseById, creditNoteById };
}

/** One ledger row as the transaction screen shows it. The CSV export (T-097) uses the same view. */
export function present(
  row: LedgerRow,
  sources: Awaited<ReturnType<typeof sourceLabels>>,
): LedgerTransactionView {
  const payment = sources.paymentById.get(row.sourceId);
  const expense = sources.expenseById.get(row.sourceId);
  const creditNote = sources.creditNoteById.get(row.sourceId);
  const invoiceNumber = payment?.invoice.number ?? creditNote?.invoice.number ?? creditNote?.number ?? null;
  const partyName =
    expense?.vendorName ??
    payment?.company.name ??
    creditNote?.invoice.company.name ??
    row.company?.name ??
    null;
  return {
    id: row.id,
    postedOn: dateOnly(row.postedOn),
    direction: row.direction,
    polarity: row.polarity,
    category: row.category,
    amountCents: row.amountCents,
    sourceType: row.sourceType,
    sourceId: row.sourceId,
    invoiceId: payment?.invoiceId ?? creditNote?.invoiceId ?? null,
    invoiceNumber,
    expenseId: expense?.id ?? (row.sourceType === "EXPENSE" ? row.sourceId : null),
    partyName,
    paymentMethodId: row.paymentMethodId,
    paymentMethodName: row.paymentMethod?.name ?? null,
    memo: row.memo,
    createdById: row.createdById,
    createdByName: row.createdBy?.name ?? row.createdBy?.email ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

async function loadRows(query: ListTransactionsQuery, all: boolean) {
  const where = await buildWhere(query);
  const skip = all ? 0 : (query.page - 1) * query.limit;
  const take = all ? CSV_CAP : query.limit;
  const [total, rows, categories] = await Promise.all([
    prisma.financialTransaction.count({ where }),
    prisma.financialTransaction.findMany({
      where,
      include: ledgerInclude,
      orderBy: sortOrder(query.sort),
      skip,
      take,
    }),
    prisma.financialTransaction.findMany({
      distinct: ["category"],
      select: { category: true },
      orderBy: { category: "asc" },
    }),
  ]);
  const sources = await sourceLabels(rows);
  return {
    items: rows.map((row) => present(row, sources)),
    page: all ? 1 : query.page,
    limit: all ? rows.length : query.limit,
    total,
    categories: categories.map((row) => row.category),
  };
}

export async function listTransactions(query: ListTransactionsQuery) {
  return loadRows(query, false);
}

async function assertOptionalCompany(companyId: string | null | undefined) {
  if (!companyId) return;
  const company = await prisma.company.findFirst({
    where: { id: companyId, deletedAt: null },
    select: { id: true },
  });
  if (!company) throw new AppError("Company not found", 404, "NOT_FOUND");
}

export async function createAdjustment(input: CreateAdjustmentInput, actor: Actor) {
  const memo = input.memo.trim();
  const companyId = input.companyId ?? null;
  const paymentMethodId = input.paymentMethodId ?? null;
  const postedOn = input.postedOn ? parseDay(input.postedOn) : undefined;
  const lines = input.lines.map((line) => {
    const amountCents = assertCents(line.amountCents);
    if (amountCents <= 0) {
      throw new AppError("Amount must be greater than zero", 400, "VALIDATION_ERROR");
    }
    return {
      direction: line.direction,
      polarity: line.polarity ?? "NORMAL",
      category: line.category.trim(),
      amountCents,
    };
  });

  await assertOptionalCompany(companyId ?? undefined);

  return prisma.$transaction(async (tx) => {
    if (paymentMethodId) await requireActivePaymentMethod(paymentMethodId, tx);
    const created = [];
    for (const line of lines) {
      const row = await writeAdjustment(tx, {
        postedOn,
        direction: line.direction,
        polarity: line.polarity,
        category: line.category,
        amountCents: line.amountCents,
        companyId,
        paymentMethodId,
        memo,
        actorId: actor.actorId,
      });
      if (!row) {
        throw new AppError("Amount must be greater than zero", 400, "VALIDATION_ERROR");
      }
      created.push(row);
    }
    const rows = await tx.financialTransaction.findMany({
      where: { id: { in: created.map((row) => row.id) } },
      include: ledgerInclude,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const items = rows.map((row) =>
      present(row, { paymentById: new Map(), expenseById: new Map(), creditNoteById: new Map() }),
    );
    await recordAudit(tx, {
      actorId: actor.actorId,
      action: "ledger.adjust",
      entityType: "FinancialTransaction",
      entityId: items[0]?.id ?? created[0]!.id,
      after: {
        ids: items.map((row) => row.id),
        postedOn: items[0]?.postedOn ?? null,
        memo,
        lines: items.map((row) => ({
          id: row.id,
          direction: row.direction,
          polarity: row.polarity,
          category: row.category,
          amountCents: row.amountCents,
        })),
      },
      ip: actor.ip,
    });
    return { items };
  });
}

export function transactionsCsv(items: LedgerTransactionView[]) {
  const header = [
    "Date",
    "Type",
    "Category",
    "Reference",
    "Party",
    "Method",
    "Amount cents",
    "Polarity",
    "Created by",
    "Source type",
    "Source id",
  ];
  const lines = [
    header.map(csvCell).join(","),
    ...items.map((row) =>
      [
        row.postedOn,
        row.direction,
        row.category,
        row.invoiceNumber ?? row.partyName ?? row.sourceId,
        row.partyName,
        row.paymentMethodName,
        row.amountCents,
        row.polarity,
        row.createdByName,
        row.sourceType,
        row.sourceId,
      ]
        .map(csvCell)
        .join(","),
    ),
  ];
  return `\uFEFF${lines.join("\r\n")}`;
}

export async function exportTransactionsCsv(query: ListTransactionsQuery) {
  const { items, total } = await loadRows(query, true);
  return {
    csv: transactionsCsv(items),
    filename: "linkerbuddy-transactions.csv",
    truncated: total > CSV_CAP,
  };
}
