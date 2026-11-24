import { Prisma, type ExpenseCategory } from "@prisma/client";
import { recordAudit } from "@/lib/audit.js";
import { prisma } from "@/lib/prisma.js";
import { AppError } from "@/utils/appError.js";
import type { CreateExpenseCategoryInput, UpdateExpenseCategoryInput } from "./finance.validation.js";

export type ExpenseCategoryView = {
  id: string;
  name: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
};

type Actor = { actorId?: string | null; ip?: string | null };

function present(row: ExpenseCategory): ExpenseCategoryView {
  return {
    id: row.id,
    name: row.name,
    active: row.active,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function snapshot(view: ExpenseCategoryView): Prisma.InputJsonObject {
  return { id: view.id, name: view.name, active: view.active };
}

function isUniqueName(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

/** Active categories for the expense picker. Inactive rows stay on history only. */
export async function requireActiveExpenseCategory(
  id: string,
  tx: Prisma.TransactionClient | typeof prisma = prisma,
) {
  const row = await tx.expenseCategory.findUnique({ where: { id } });
  if (!row) throw new AppError("Expense category not found", 404, "NOT_FOUND");
  if (!row.active) throw new AppError("That expense category is inactive", 400, "INACTIVE_CATEGORY");
  return row;
}

export async function listExpenseCategories(activeOnly?: boolean) {
  const rows = await prisma.expenseCategory.findMany({
    where: activeOnly ? { active: true } : undefined,
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  return { categories: rows.map(present) };
}

export async function createExpenseCategory(input: CreateExpenseCategoryInput, actor: Actor) {
  const name = input.name.trim();
  try {
    return await prisma.$transaction(async (tx) => {
      const row = await tx.expenseCategory.create({
        data: { name, active: input.active !== false },
      });
      const view = present(row);
      await recordAudit(tx, {
        actorId: actor.actorId,
        action: "expense_category.create",
        entityType: "ExpenseCategory",
        entityId: row.id,
        after: snapshot(view),
        ip: actor.ip,
      });
      return view;
    });
  } catch (error) {
    if (isUniqueName(error)) {
      throw new AppError("A category with that name already exists", 409, "CATEGORY_EXISTS");
    }
    throw error;
  }
}

export async function updateExpenseCategory(id: string, input: UpdateExpenseCategoryInput, actor: Actor) {
  const existing = await prisma.expenseCategory.findUnique({ where: { id } });
  if (!existing) throw new AppError("Expense category not found", 404, "NOT_FOUND");
  const before = present(existing);
  try {
    return await prisma.$transaction(async (tx) => {
      const row = await tx.expenseCategory.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name.trim() } : {}),
          ...(input.active !== undefined ? { active: input.active } : {}),
        },
      });
      const view = present(row);
      await recordAudit(tx, {
        actorId: actor.actorId,
        action: "expense_category.update",
        entityType: "ExpenseCategory",
        entityId: row.id,
        before: snapshot(before),
        after: snapshot(view),
        ip: actor.ip,
      });
      return view;
    });
  } catch (error) {
    if (isUniqueName(error)) {
      throw new AppError("A category with that name already exists", 409, "CATEGORY_EXISTS");
    }
    throw error;
  }
}
