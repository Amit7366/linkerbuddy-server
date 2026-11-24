import type { Prisma, Role } from "@prisma/client";
import { prisma } from "@/lib/prisma.js";
import { recordAudit } from "@/lib/audit.js";
import { AppError } from "@/utils/appError.js";

const RULE_ID = "default";
const CRM_ROLES: Role[] = ["STAFF", "ADMIN", "SUPER_ADMIN"];

function poolFrom(value: Prisma.JsonValue): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((id): id is string => typeof id === "string" && id.length > 0);
}

function present(userIds: string[], cursor: number) {
  return { strategy: "ROUND_ROBIN" as const, userIds, cursor };
}

export async function getAssignmentSettings() {
  const rule = await prisma.assignmentRule.findUnique({ where: { id: RULE_ID } });
  if (!rule) return present([], 0);
  return present(poolFrom(rule.userIds), rule.cursor);
}

export async function updateAssignmentSettings(
  userIds: string[],
  actor?: { actorId?: string | null; ip?: string | null },
) {
  const ordered = [...new Set(userIds)];
  if (ordered.length) {
    const users = await prisma.user.findMany({
      where: { id: { in: ordered } },
      select: { id: true, role: true },
    });
    const byId = new Map(users.map((user) => [user.id, user]));
    for (const id of ordered) {
      const user = byId.get(id);
      if (!user) throw new AppError("User not found", 404, "NOT_FOUND");
      if (!CRM_ROLES.includes(user.role)) {
        throw new AppError("Only CRM users can receive new leads", 400, "VALIDATION_ERROR");
      }
    }
  }

  return prisma.$transaction(async (tx) => {
    const current = await tx.assignmentRule.findUnique({ where: { id: RULE_ID } });
    const before = current ? poolFrom(current.userIds) : [];
    const same = before.length === ordered.length && before.every((id, index) => id === ordered[index]);
    if (!ordered.length) {
      if (current) await tx.assignmentRule.delete({ where: { id: RULE_ID } });
    } else if (!current) {
      await tx.assignmentRule.create({
        data: { id: RULE_ID, strategy: "ROUND_ROBIN", userIds: ordered, cursor: 0 },
      });
    } else if (!same) {
      await tx.assignmentRule.update({
        where: { id: RULE_ID },
        data: { userIds: ordered, strategy: "ROUND_ROBIN", cursor: 0 },
      });
    }
    if (!same) {
      await recordAudit(tx, {
        actorId: actor?.actorId,
        ip: actor?.ip,
        action: "assignment.update",
        entityType: "AssignmentRule",
        entityId: RULE_ID,
        before: { userIds: before },
        after: { userIds: ordered },
      });
    }
    const saved = await tx.assignmentRule.findUnique({ where: { id: RULE_ID } });
    return present(saved ? poolFrom(saved.userIds) : [], saved?.cursor ?? 0);
  });
}

/** Next owner for a public lead or call lead. Advances the cursor in this transaction. */
export async function claimRoundRobinOwner(tx: Prisma.TransactionClient): Promise<string | null> {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "AssignmentRule" WHERE "id" = ${RULE_ID} FOR UPDATE
  `;
  if (!locked.length) return null;

  const rule = await tx.assignmentRule.findUnique({ where: { id: RULE_ID } });
  if (!rule || rule.strategy !== "ROUND_ROBIN") return null;

  const userIds = poolFrom(rule.userIds);
  if (!userIds.length) return null;

  const existing = await tx.user.findMany({
    where: { id: { in: userIds } },
    select: { id: true },
  });
  const live = new Set(existing.map((user) => user.id));
  const pool = userIds.filter((id) => live.has(id));
  if (!pool.length) return null;

  const index = ((rule.cursor % pool.length) + pool.length) % pool.length;
  await tx.assignmentRule.update({
    where: { id: RULE_ID },
    data: { cursor: rule.cursor + 1 },
  });
  return pool[index] ?? null;
}
