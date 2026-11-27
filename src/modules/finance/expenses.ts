import type { Expense, ExpenseStatus, Prisma } from "@prisma/client";
import { recordAudit } from "@/lib/audit.js";
import { addOneMonthKey, dateKeyFromUtcDate } from "@/lib/calendar-date.js";
import { assertCents, formatMoneyLabel } from "@/lib/money.js";
import { prisma } from "@/lib/prisma.js";
import { AppError } from "@/utils/appError.js";
import { getCompanySettings } from "@/modules/crm/company-settings.js";
import { notifyExpensePending } from "@/modules/crm/notifications.js";
import { requireActiveExpenseCategory } from "./expense-categories.js";
import type {
  CreateExpenseInput,
  DecideExpenseInput,
  ListExpensesQuery,
  UpdateExpenseInput,
} from "./finance.validation.js";
import { writeApprovedExpenseLedger } from "./ledger.js";
import { requireActivePaymentMethod } from "./payment-methods.js";
import type { ExpenseRecurringTemplate } from "./recurring-template.js";

type Actor = { actorId?: string | null; ip?: string | null };

const expenseInclude = {
  category: { select: { id: true, name: true, active: true } },
  company: { select: { id: true, name: true } },
  order: { select: { id: true, orderNumber: true } },
  paymentMethod: { select: { id: true, name: true } },
  createdBy: { select: { id: true, name: true, email: true } },
} satisfies Prisma.ExpenseInclude;

type ExpenseRow = Prisma.ExpenseGetPayload<{ include: typeof expenseInclude }>;

export type ExpenseView = {
  id: string;
  categoryId: string;
  categoryName: string;
  categoryActive: boolean;
  vendorName: string;
  companyId: string | null;
  companyName: string | null;
  orderId: string | null;
  orderNumber: string | null;
  amountCents: number;
  taxCents: number;
  totalCents: number;
  expenseDate: string;
  paymentMethodId: string | null;
  paymentMethodName: string | null;
  status: ExpenseStatus;
  notes: string | null;
  createdById: string | null;
  createdByName: string | null;
  approvedById: string | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

function dateOnly(value: Date) {
  return value.toISOString().slice(0, 10);
}

function parseDateOnly(value: string | undefined) {
  if (!value) return new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
  const day = value.includes("T") ? value.slice(0, 10) : value;
  const parsed = new Date(`${day}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError("Invalid date", 400, "VALIDATION_ERROR");
  }
  return parsed;
}

function present(row: ExpenseRow): ExpenseView {
  return {
    id: row.id,
    categoryId: row.category.id,
    categoryName: row.category.name,
    categoryActive: row.category.active,
    vendorName: row.vendorName,
    companyId: row.companyId,
    companyName: row.company?.name ?? null,
    orderId: row.orderId,
    orderNumber: row.order?.orderNumber ?? null,
    amountCents: row.amountCents,
    taxCents: row.taxCents,
    totalCents: row.amountCents + row.taxCents,
    expenseDate: dateOnly(row.expenseDate),
    paymentMethodId: row.paymentMethodId,
    paymentMethodName: row.paymentMethod?.name ?? null,
    status: row.status,
    notes: row.notes,
    createdById: row.createdById,
    createdByName: row.createdBy?.name ?? row.createdBy?.email ?? null,
    approvedById: row.approvedById,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function snapshot(view: ExpenseView): Prisma.InputJsonObject {
  return {
    id: view.id,
    categoryId: view.categoryId,
    vendorName: view.vendorName,
    amountCents: view.amountCents,
    taxCents: view.taxCents,
    status: view.status,
    expenseDate: view.expenseDate,
    approvedById: view.approvedById,
    decidedAt: view.decidedAt,
  };
}

function liveWhere(extra: Prisma.ExpenseWhereInput = {}): Prisma.ExpenseWhereInput {
  return { deletedAt: null, ...extra };
}

async function loadExpense(id: string, tx: Prisma.TransactionClient | typeof prisma = prisma) {
  const row = await tx.expense.findFirst({
    where: liveWhere({ id }),
    include: expenseInclude,
  });
  if (!row) throw new AppError("Expense not found", 404, "NOT_FOUND");
  return row;
}

function assertPending(row: Pick<Expense, "status">, action = "edited") {
  if (row.status !== "PENDING") {
    throw new AppError(`Only a pending expense can be ${action}`, 409, "EXPENSE_NOT_PENDING");
  }
}

async function assertOptionalCompany(companyId: string | null | undefined) {
  if (!companyId) return;
  const company = await prisma.company.findFirst({
    where: { id: companyId, deletedAt: null },
    select: { id: true },
  });
  if (!company) throw new AppError("Company not found", 404, "NOT_FOUND");
}

async function assertOptionalOrder(orderId: string | null | undefined) {
  if (!orderId) return;
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: { id: true } });
  if (!order) throw new AppError("Order not found", 404, "NOT_FOUND");
}

export async function listExpenses(query: ListExpensesQuery) {
  const q = query.q?.trim();
  const filters: Prisma.ExpenseWhereInput[] = [liveWhere()];
  if (query.status) filters.push({ status: query.status });
  if (query.categoryId) filters.push({ categoryId: query.categoryId });
  if (q) {
    filters.push({
      OR: [
        { vendorName: { contains: q, mode: "insensitive" } },
        { notes: { contains: q, mode: "insensitive" } },
      ],
    });
  }
  const where: Prisma.ExpenseWhereInput = { AND: filters };
  const skip = (query.page - 1) * query.limit;
  const [total, rows] = await Promise.all([
    prisma.expense.count({ where }),
    prisma.expense.findMany({
      where,
      include: expenseInclude,
      orderBy: [{ expenseDate: "desc" }, { id: "desc" }],
      skip,
      take: query.limit,
    }),
  ]);
  return {
    items: rows.map(present),
    page: query.page,
    limit: query.limit,
    total,
  };
}

export async function getExpense(id: string) {
  return present(await loadExpense(id));
}

export async function createExpense(input: CreateExpenseInput, actor: Actor) {
  const amountCents = assertCents(input.amountCents);
  if (amountCents <= 0) {
    throw new AppError("Amount must be greater than zero", 400, "VALIDATION_ERROR");
  }
  const taxCents = input.taxCents === undefined ? 0 : assertCents(input.taxCents);
  const vendorName = input.vendorName.trim();
  const notes = input.notes === undefined ? null : input.notes?.trim() || null;
  const companyId = input.companyId ?? null;
  const orderId = input.orderId ?? null;
  const paymentMethodId = input.paymentMethodId ?? null;
  const repeatMonthly = Boolean(input.repeatMonthly);

  await assertOptionalCompany(companyId ?? undefined);
  await assertOptionalOrder(orderId ?? undefined);
  const { currency } = await getCompanySettings();

  return prisma.$transaction(async (tx) => {
    await requireActiveExpenseCategory(input.categoryId, tx);
    if (paymentMethodId) {
      const method = await requireActivePaymentMethod(paymentMethodId, tx);
      if (method.type === "CREDIT") {
        throw new AppError("Client credit cannot be used on expenses", 400, "VALIDATION_ERROR");
      }
    }
    const expenseDate = parseDateOnly(input.expenseDate);
    const row = await tx.expense.create({
      data: {
        categoryId: input.categoryId,
        vendorName,
        companyId,
        orderId,
        amountCents,
        taxCents,
        expenseDate,
        paymentMethodId,
        notes,
        createdById: actor.actorId ?? null,
      },
      include: expenseInclude,
    });

    let recurringRuleId: string | null = null;
    if (repeatMonthly) {
      const template: ExpenseRecurringTemplate = {
        categoryId: input.categoryId,
        vendorName,
        amountCents,
        taxCents,
        paymentMethodId,
        companyId,
        orderId,
        notes,
      };
      const nextRunOn = addOneMonthKey(dateKeyFromUtcDate(expenseDate));
      const rule = await tx.recurringRule.create({
        data: {
          target: "EXPENSE",
          interval: "MONTHLY",
          nextRunOn: new Date(`${nextRunOn}T00:00:00.000Z`),
          template,
          active: true,
          createdById: actor.actorId ?? null,
        },
        select: { id: true },
      });
      recurringRuleId = rule.id;
    }

    const view = present(row);
    await recordAudit(tx, {
      actorId: actor.actorId,
      action: "expense.create",
      entityType: "Expense",
      entityId: row.id,
      after: { ...snapshot(view), recurringRuleId, repeatMonthly },
      ip: actor.ip,
    });
    await notifyExpensePending(tx, {
      createdById: row.createdById,
      vendorName: row.vendorName,
      categoryName: row.category.name,
      amountLabel: formatMoneyLabel(row.amountCents + row.taxCents, currency),
    });
    return view;
  });
}

export async function updateExpense(id: string, input: UpdateExpenseInput, actor: Actor) {
  const existing = await loadExpense(id);
  assertPending(existing);

  if (input.companyId !== undefined) await assertOptionalCompany(input.companyId);
  if (input.orderId !== undefined) await assertOptionalOrder(input.orderId);

  const amountCents = input.amountCents === undefined ? undefined : assertCents(input.amountCents);
  if (amountCents !== undefined && amountCents <= 0) {
    throw new AppError("Amount must be greater than zero", 400, "VALIDATION_ERROR");
  }
  const taxCents = input.taxCents === undefined ? undefined : assertCents(input.taxCents);

  return prisma.$transaction(async (tx) => {
    if (input.categoryId && input.categoryId !== existing.categoryId) {
      await requireActiveExpenseCategory(input.categoryId, tx);
    }
    if (input.paymentMethodId) {
      const method = await requireActivePaymentMethod(input.paymentMethodId, tx);
      if (method.type === "CREDIT") {
        throw new AppError("Client credit cannot be used on expenses", 400, "VALIDATION_ERROR");
      }
    }

    const row = await tx.expense.update({
      where: { id },
      data: {
        ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
        ...(input.vendorName !== undefined ? { vendorName: input.vendorName.trim() } : {}),
        ...(input.companyId !== undefined ? { companyId: input.companyId } : {}),
        ...(input.orderId !== undefined ? { orderId: input.orderId } : {}),
        ...(amountCents !== undefined ? { amountCents } : {}),
        ...(taxCents !== undefined ? { taxCents } : {}),
        ...(input.expenseDate !== undefined ? { expenseDate: parseDateOnly(input.expenseDate) } : {}),
        ...(input.paymentMethodId !== undefined ? { paymentMethodId: input.paymentMethodId } : {}),
        ...(input.notes !== undefined ? { notes: input.notes?.trim() || null } : {}),
      },
      include: expenseInclude,
    });
    const view = present(row);
    await recordAudit(tx, {
      actorId: actor.actorId,
      action: "expense.update",
      entityType: "Expense",
      entityId: row.id,
      before: snapshot(present(existing)),
      after: snapshot(view),
      ip: actor.ip,
    });
    return view;
  });
}

export async function decideExpense(id: string, input: DecideExpenseInput, actor: Actor) {
  const existing = await loadExpense(id);
  assertPending(existing, "decided");
  if (existing.createdById && existing.createdById === actor.actorId) {
    throw new AppError("You cannot decide an expense you created", 403, "CANNOT_APPROVE_OWN");
  }

  return prisma.$transaction(async (tx) => {
    const locked = await tx.expense.updateMany({
      where: liveWhere({ id, status: "PENDING" }),
      data: {
        status: input.decision,
        approvedById: actor.actorId ?? null,
        decidedAt: new Date(),
      },
    });
    if (locked.count !== 1) {
      throw new AppError("Only a pending expense can be decided", 409, "EXPENSE_NOT_PENDING");
    }

    if (input.decision === "APPROVED") {
      await writeApprovedExpenseLedger(tx, {
        expenseId: existing.id,
        expenseDate: existing.expenseDate,
        vendorName: existing.vendorName,
        categoryName: existing.category.name,
        amountCents: existing.amountCents,
        taxCents: existing.taxCents,
        companyId: existing.companyId,
        actorId: actor.actorId,
      });
    }

    const row = await loadExpense(id, tx);
    const view = present(row);
    await recordAudit(tx, {
      actorId: actor.actorId,
      action: "expense.decide",
      entityType: "Expense",
      entityId: row.id,
      before: snapshot(present(existing)),
      after: snapshot(view),
      ip: actor.ip,
    });
    return view;
  });
}
