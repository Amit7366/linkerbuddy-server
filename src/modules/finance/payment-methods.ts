import type { PaymentMethod, PaymentMethodType, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma.js";
import { recordAudit } from "@/lib/audit.js";
import { AppError } from "@/utils/appError.js";
import type { CreatePaymentMethodInput, UpdatePaymentMethodInput } from "./finance.validation.js";

export type PaymentMethodView = {
  id: string;
  name: string;
  type: PaymentMethodType;
  details: string | null;
  active: boolean;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
};

type Actor = { actorId?: string | null; ip?: string | null };

function present(row: PaymentMethod): PaymentMethodView {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    details: row.details,
    active: row.active,
    isDefault: row.isDefault,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function snapshot(view: PaymentMethodView): Prisma.InputJsonObject {
  return {
    id: view.id,
    name: view.name,
    type: view.type,
    details: view.details,
    active: view.active,
    isDefault: view.isDefault,
  };
}

/** Active methods for payment/expense pickers. Inactive rows stay on history only. */
export async function requireActivePaymentMethod(id: string, tx: Prisma.TransactionClient | typeof prisma = prisma) {
  const row = await tx.paymentMethod.findUnique({ where: { id } });
  if (!row) throw new AppError("Payment method not found", 404, "NOT_FOUND");
  if (!row.active) throw new AppError("That payment method is inactive", 400, "INACTIVE_PAYMENT_METHOD");
  return row;
}

export async function listPaymentMethods(activeOnly?: boolean) {
  const rows = await prisma.paymentMethod.findMany({
    where: activeOnly ? { active: true } : undefined,
    orderBy: [{ isDefault: "desc" }, { name: "asc" }, { id: "asc" }],
  });
  return { methods: rows.map(present) };
}

export async function createPaymentMethod(input: CreatePaymentMethodInput, actor: Actor) {
  const name = input.name.trim();
  const details = input.details === undefined ? null : input.details?.trim() || null;
  const active = input.active !== false;
  const makeDefault = input.isDefault === true;

  const created = await prisma.$transaction(async (tx) => {
    if (makeDefault) {
      await tx.paymentMethod.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
    }
    const row = await tx.paymentMethod.create({
      data: {
        name,
        type: input.type,
        details,
        active,
        isDefault: makeDefault,
      },
    });
    const view = present(row);
    await recordAudit(tx, {
      actorId: actor.actorId,
      action: "payment_method.create",
      entityType: "PaymentMethod",
      entityId: row.id,
      after: snapshot(view),
      ip: actor.ip,
    });
    return view;
  });

  return created;
}

export async function updatePaymentMethod(id: string, input: UpdatePaymentMethodInput, actor: Actor) {
  const existing = await prisma.paymentMethod.findUnique({ where: { id } });
  if (!existing) throw new AppError("Payment method not found", 404, "NOT_FOUND");
  const before = present(existing);

  const updated = await prisma.$transaction(async (tx) => {
    const makeDefault = input.isDefault === true;
    if (makeDefault) {
      await tx.paymentMethod.updateMany({
        where: { isDefault: true, NOT: { id } },
        data: { isDefault: false },
      });
    }

    const row = await tx.paymentMethod.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.type !== undefined ? { type: input.type } : {}),
        ...(input.details !== undefined ? { details: input.details?.trim() || null } : {}),
        ...(input.active !== undefined ? { active: input.active } : {}),
        ...(input.isDefault !== undefined ? { isDefault: input.isDefault } : {}),
      },
    });
    const view = present(row);
    await recordAudit(tx, {
      actorId: actor.actorId,
      action: "payment_method.update",
      entityType: "PaymentMethod",
      entityId: row.id,
      before: snapshot(before),
      after: snapshot(view),
      ip: actor.ip,
    });
    return view;
  });

  return updated;
}
