import type { Prisma } from "@prisma/client";

export type AuditEntry = {
  actorId?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  before?: Prisma.InputJsonValue | null;
  after?: Prisma.InputJsonValue | null;
  ip?: string | null;
};

function jsonField(value: Prisma.InputJsonValue | null | undefined) {
  if (value === undefined || value === null) return undefined;
  return value;
}

/** Insert one audit row. A rolled-back transaction drops the row. There is no update or delete. */
export async function recordAudit(tx: Prisma.TransactionClient, entry: AuditEntry) {
  return tx.auditLog.create({
    data: {
      actorId: entry.actorId ?? null,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      before: jsonField(entry.before),
      after: jsonField(entry.after),
      ip: entry.ip ?? null,
    },
  });
}
