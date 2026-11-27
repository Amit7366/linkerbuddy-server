import { Prisma } from "@prisma/client";
import { z } from "zod";
import { recordAudit } from "@/lib/audit.js";
import { findTokens } from "@/lib/email-template-tokens.js";
import { isMailerConfigured } from "@/lib/mailer.js";
import { prisma } from "@/lib/prisma.js";
import { AppError } from "@/utils/appError.js";

/**
 * F-061: campaigns. T-102 builds the list; T-103 writes the email and sends it from the daily job.
 *
 * - A contact is on a campaign at most once (unique campaignId + contactId).
 * - Each member is emailed at the contact's primary email (or first email). A member is skipped
 *   and counted apart when that address is missing, unsubscribed (`EmailSuppression`), or the
 *   contact is in the trash. Reachability is worked out from current data each time, not stored,
 *   until the send fixes it per member.
 * - Members and the email change only while the campaign is a DRAFT. Pressing Send locks both.
 */

export const MAX_CONTACTS_PER_ADD = 500;
export const MAX_COMPANIES_PER_ADD = 50;
export const CAMPAIGN_SUBJECT_MAX = 200;
export const CAMPAIGN_BODY_MAX = 20_000;

/** Tokens a campaign subject or body may use. Anything else fails validation. */
export const CAMPAIGN_TOKENS = [
  { token: "contact.name", description: "Recipient full name" },
  { token: "contact.firstName", description: "Recipient first name" },
  { token: "contact.company", description: "Recipient's company (empty if none)" },
  { token: "company.name", description: "Your legal name from company settings" },
] as const;

const allowedTokens = new Set<string>(CAMPAIGN_TOKENS.map((entry) => entry.token));

/** Error messages for a subject or body; empty when valid. */
export function campaignTextErrors(field: "subject" | "body", text: string) {
  const { tokens, malformed } = findTokens(text);
  const unknown = [...new Set(tokens.filter((token) => !allowedTokens.has(token)))];
  const errors: string[] = [];
  if (unknown.length) {
    errors.push(`Unknown token${unknown.length > 1 ? "s" : ""} in ${field}: ${unknown.map((token) => `{{${token}}}`).join(", ")}`);
  }
  if (malformed) errors.push(`The ${field} has unmatched {{ or }}`);
  return errors;
}

const id = z.string().min(1).max(64);

function tokenChecked(field: "subject" | "body", schema: z.ZodString) {
  return schema.superRefine((text, ctx) => {
    for (const message of campaignTextErrors(field, text)) ctx.addIssue({ code: z.ZodIssueCode.custom, message });
  });
}

export const createCampaignSchema = z
  .object({
    name: z.string().trim().min(1, "Name the campaign").max(120, "Use 120 characters or fewer"),
    description: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();

export const updateCampaignSchema = z
  .object({
    name: z.string().trim().min(1, "Name the campaign").max(120, "Use 120 characters or fewer").optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    subject: tokenChecked("subject", z.string().trim().max(CAMPAIGN_SUBJECT_MAX, `Use ${CAMPAIGN_SUBJECT_MAX} characters or fewer`))
      .nullable()
      .optional(),
    body: tokenChecked("body", z.string().trim().max(CAMPAIGN_BODY_MAX, "The email is too long")).nullable().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "Nothing to update");

export const addMembersSchema = z
  .object({
    contactIds: z.array(id).max(MAX_CONTACTS_PER_ADD).default([]),
    companyIds: z.array(id).max(MAX_COMPANIES_PER_ADD).default([]),
  })
  .strict()
  .refine((value) => value.contactIds.length + value.companyIds.length > 0, "Pick at least one contact or company");

export const MEMBER_REACH = ["reachable", "no_email", "unsubscribed", "trashed"] as const;
export type MemberReach = (typeof MEMBER_REACH)[number];

export const listMembersQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  reach: z.enum(["reachable", "skipped"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const memberParamsSchema = z.object({ id, contactId: id });

type Actor = { actorId: string | null; ip?: string | null };

export type CampaignCounts = {
  /** Who would be (or was) emailed: has an address, not unsubscribed, not in the trash. */
  members: number;
  noEmail: number;
  unsubscribed: number;
  trashed: number;
  skipped: number;
  total: number;
};

export type SendProgress = { pending: number; sending: number; sent: number; skipped: number; failed: number };

const zeroCounts = (): CampaignCounts => ({ members: 0, noEmail: 0, unsubscribed: 0, trashed: 0, skipped: 0, total: 0 });
const zeroProgress = (): SendProgress => ({ pending: 0, sending: 0, sent: 0, skipped: 0, failed: 0 });

/**
 * One row per member with the address a send would use and why it would be skipped. Shared by the
 * counts, the member list, and the send, so all three agree.
 */
export function memberReachSql(campaignIds: Prisma.Sql) {
  return Prisma.sql`
    SELECT cm."id" AS "memberId", cm."campaignId", cm."contactId", cm."status"::TEXT AS "status",
      cm."email" AS "sentTo", cm."skipReason", cm."createdAt", c."name", c."companyId", co."name" AS "companyName",
      e."value" AS "email",
      CASE
        WHEN c."deletedAt" IS NOT NULL THEN 'trashed'
        WHEN e."value" IS NULL THEN 'no_email'
        WHEN s."id" IS NOT NULL THEN 'unsubscribed'
        ELSE 'reachable'
      END AS "reach"
    FROM "CampaignMember" cm
    JOIN "Contact" c ON c."id" = cm."contactId"
    LEFT JOIN "Company" co ON co."id" = c."companyId"
    LEFT JOIN LATERAL (
      SELECT btrim(p."value") AS "value" FROM "ContactPoint" p
      WHERE p."contactId" = c."id" AND p."kind" = 'EMAIL' AND btrim(p."value") <> ''
      ORDER BY p."isPrimary" DESC, p."id" ASC
      LIMIT 1
    ) e ON TRUE
    LEFT JOIN "EmailSuppression" s ON s."email" = lower(e."value")
    WHERE cm."campaignId" IN (${campaignIds})
  `;
}

/** List size by reach, and send progress by member status, per campaign. */
export async function campaignCounts(ids: string[]) {
  const counts = new Map<string, { counts: CampaignCounts; progress: SendProgress }>();
  if (!ids.length) return counts;
  const rows = await prisma.$queryRaw<Array<{ campaignId: string; reach: MemberReach; status: string; n: bigint }>>`
    SELECT r."campaignId", r."reach", r."status", COUNT(*) AS "n"
    FROM (${memberReachSql(Prisma.join(ids))}) r
    GROUP BY 1, 2, 3
  `;
  for (const campaignId of ids) counts.set(campaignId, { counts: zeroCounts(), progress: zeroProgress() });
  for (const row of rows) {
    const entry = counts.get(row.campaignId);
    if (!entry) continue;
    const n = Number(row.n);
    entry.counts.total += n;
    if (row.reach === "reachable") entry.counts.members += n;
    else if (row.reach === "no_email") entry.counts.noEmail += n;
    else if (row.reach === "unsubscribed") entry.counts.unsubscribed += n;
    else entry.counts.trashed += n;
    const key = row.status.toLowerCase() as keyof SendProgress;
    if (key in entry.progress) entry.progress[key] += n;
  }
  for (const entry of counts.values()) {
    entry.counts.skipped = entry.counts.noEmail + entry.counts.unsubscribed + entry.counts.trashed;
  }
  return counts;
}

type CampaignRow = {
  id: string;
  name: string;
  description: string | null;
  subject: string | null;
  body: string | null;
  status: "DRAFT" | "SENDING" | "SENT";
  sentAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

const campaignSelect = {
  id: true,
  name: true,
  description: true,
  subject: true,
  body: true,
  status: true,
  sentAt: true,
  completedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

function present(row: CampaignRow, extra: { counts: CampaignCounts; progress: SendProgress } | undefined) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    subject: row.subject,
    body: row.body,
    status: row.status,
    sentAt: row.sentAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    counts: extra?.counts ?? zeroCounts(),
    progress: extra?.progress ?? zeroProgress(),
  };
}

export async function listCampaigns() {
  const rows = await prisma.campaign.findMany({ select: campaignSelect, orderBy: { createdAt: "desc" } });
  const counts = await campaignCounts(rows.map((row) => row.id));
  return {
    campaigns: rows.map((row) => present(row, counts.get(row.id))),
    tokens: CAMPAIGN_TOKENS,
    mailerConfigured: isMailerConfigured(),
  };
}

const notFound = () => new AppError("Campaign not found", 404, "NOT_FOUND");
const notDraft = () => new AppError("This campaign has been sent, so its list and email can no longer change.", 409, "CAMPAIGN_LOCKED");

export async function getCampaign(campaignId: string) {
  const row = await prisma.campaign.findUnique({ where: { id: campaignId }, select: campaignSelect });
  if (!row) throw notFound();
  const counts = await campaignCounts([campaignId]);
  return present(row, counts.get(campaignId));
}

export async function createCampaign(input: z.infer<typeof createCampaignSchema>, actor: Actor) {
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.campaign.create({
      data: { name: input.name, description: input.description || null, createdById: actor.actorId },
      select: campaignSelect,
    });
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "campaign.create",
      entityType: "Campaign",
      entityId: created.id,
      after: { name: created.name },
    });
    return created;
  });
  return present(row, undefined);
}

/** Locks the campaign row for the rest of the transaction and refuses anything but a draft. */
async function lockDraft(tx: Prisma.TransactionClient, campaignId: string) {
  const rows = await tx.$queryRaw<Array<{ status: string; name: string; subject: string | null; body: string | null }>>`
    SELECT "status"::TEXT AS "status", "name", "subject", "body" FROM "Campaign" WHERE "id" = ${campaignId} FOR UPDATE
  `;
  const row = rows[0];
  if (!row) throw notFound();
  if (row.status !== "DRAFT") throw notDraft();
  return row;
}

export async function updateCampaign(campaignId: string, input: z.infer<typeof updateCampaignSchema>, actor: Actor) {
  await prisma.$transaction(async (tx) => {
    const before = await tx.campaign.findUnique({
      where: { id: campaignId },
      select: { name: true, description: true, subject: true, body: true, status: true },
    });
    if (!before) throw notFound();
    // The name and notes stay editable; the email is fixed once the send starts.
    if ((input.subject !== undefined || input.body !== undefined) && before.status !== "DRAFT") throw notDraft();
    const blankToNull = (value: string | null | undefined) => (value === undefined ? undefined : value || null);
    const after = await tx.campaign.update({
      where: { id: campaignId },
      data: {
        name: input.name,
        description: blankToNull(input.description),
        subject: blankToNull(input.subject),
        body: blankToNull(input.body),
      },
      select: { name: true, description: true, subject: true, body: true },
    });
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: input.subject !== undefined || input.body !== undefined ? "campaign.email" : "campaign.update",
      entityType: "Campaign",
      entityId: campaignId,
      before: { name: before.name, description: before.description, subject: before.subject },
      after: { name: after.name, description: after.description, subject: after.subject },
    });
  });
  return getCampaign(campaignId);
}

export async function deleteCampaign(campaignId: string, actor: Actor) {
  await prisma.$transaction(async (tx) => {
    const row = await lockDraft(tx, campaignId);
    const members = await tx.campaignMember.count({ where: { campaignId } });
    await tx.campaign.delete({ where: { id: campaignId } });
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "campaign.delete",
      entityType: "Campaign",
      entityId: campaignId,
      before: { name: row.name, members },
    });
  });
  return { deleted: true };
}

/**
 * Queues the campaign for the daily job: DRAFT → SENDING. Nothing is emailed here. Refused without
 * a subject and body, without anyone to email, or when SMTP is not set up.
 */
export async function sendCampaign(campaignId: string, actor: Actor) {
  await prisma.$transaction(async (tx) => {
    const row = await lockDraft(tx, campaignId);
    if (!row.subject?.trim() || !row.body?.trim()) {
      throw new AppError("Write the subject and the email before sending.", 400, "VALIDATION_ERROR");
    }
    const errors = [...campaignTextErrors("subject", row.subject), ...campaignTextErrors("body", row.body)];
    if (errors.length) throw new AppError(errors.join(" "), 400, "VALIDATION_ERROR");
    if (!isMailerConfigured()) {
      throw new AppError("Email is not set up on the server (SMTP_USER and SMTP_PASS), so nothing can be sent.", 400, "MAILER_NOT_CONFIGURED");
    }
    const reachable = await tx.$queryRaw<Array<{ n: bigint }>>`
      SELECT COUNT(*) AS "n" FROM (${memberReachSql(Prisma.sql`${campaignId}`)}) r WHERE r."reach" = 'reachable'
    `;
    const members = Number(reachable[0]?.n ?? 0);
    if (!members) throw new AppError("Nobody on this list can be emailed.", 400, "VALIDATION_ERROR");
    await tx.campaign.update({
      where: { id: campaignId },
      data: { status: "SENDING", sentAt: new Date(), sentById: actor.actorId },
    });
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "campaign.send",
      entityType: "Campaign",
      entityId: campaignId,
      after: { name: row.name, subject: row.subject, members },
    });
  });
  return getCampaign(campaignId);
}

export type AddMembersResult = {
  /** Newly added contacts. */
  added: number;
  /** Of those, how many have no email and will be skipped. */
  addedWithoutEmail: number;
  /** Already on the list; nothing changed for them. */
  alreadyMembers: number;
  /** Ids that are not live contacts (unknown or in the trash). */
  notFound: number;
};

export async function addCampaignMembers(campaignId: string, input: z.infer<typeof addMembersSchema>, actor: Actor) {
  const result = await prisma.$transaction(async (tx) => {
    await lockDraft(tx, campaignId);
    const requested = [...new Set(input.contactIds)];
    const contacts = await tx.contact.findMany({
      where: {
        deletedAt: null,
        OR: [
          ...(requested.length ? [{ id: { in: requested } }] : []),
          ...(input.companyIds.length ? [{ companyId: { in: input.companyIds } }] : []),
        ],
      },
      select: { id: true, points: { where: { kind: "EMAIL", value: { not: "" } }, select: { id: true }, take: 1 } },
    });
    const found = new Set(contacts.map((contact) => contact.id));
    const existing = new Set(
      (
        await tx.campaignMember.findMany({
          where: { campaignId, contactId: { in: [...found] } },
          select: { contactId: true },
        })
      ).map((member) => member.contactId),
    );
    const fresh = contacts.filter((contact) => !existing.has(contact.id));
    if (fresh.length) {
      await tx.campaignMember.createMany({
        data: fresh.map((contact) => ({ campaignId, contactId: contact.id, addedById: actor.actorId })),
        skipDuplicates: true,
      });
    }
    const outcome: AddMembersResult = {
      added: fresh.length,
      addedWithoutEmail: fresh.filter((contact) => contact.points.length === 0).length,
      alreadyMembers: existing.size,
      notFound: requested.filter((contactId) => !found.has(contactId)).length,
    };
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "campaign.members.add",
      entityType: "Campaign",
      entityId: campaignId,
      after: { ...outcome, companyIds: input.companyIds },
    });
    return outcome;
  });
  return { result, campaign: await getCampaign(campaignId) };
}

export async function removeCampaignMember(campaignId: string, contactId: string, actor: Actor) {
  await prisma.$transaction(async (tx) => {
    await lockDraft(tx, campaignId);
    const { count } = await tx.campaignMember.deleteMany({ where: { campaignId, contactId } });
    if (!count) throw new AppError("That contact is not on this campaign", 404, "NOT_FOUND");
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "campaign.members.remove",
      entityType: "Campaign",
      entityId: campaignId,
      before: { contactId },
    });
  });
  return { campaign: await getCampaign(campaignId) };
}

type MemberRow = {
  memberId: string;
  contactId: string;
  status: string;
  sentTo: string | null;
  skipReason: string | null;
  createdAt: Date;
  name: string;
  companyId: string | null;
  companyName: string | null;
  email: string | null;
  reach: MemberReach;
};

export async function listCampaignMembers(campaignId: string, query: z.infer<typeof listMembersQuerySchema>) {
  const exists = await prisma.campaign.findUnique({ where: { id: campaignId }, select: { id: true } });
  if (!exists) throw notFound();
  const like = query.q ? `%${query.q.replace(/[\\%_]/g, (char) => `\\${char}`)}%` : null;
  const filters = Prisma.sql`
    WHERE TRUE
    ${query.reach === "reachable" ? Prisma.sql`AND r."reach" = 'reachable'` : Prisma.empty}
    ${query.reach === "skipped" ? Prisma.sql`AND r."reach" <> 'reachable'` : Prisma.empty}
    ${like ? Prisma.sql`AND (r."name" ILIKE ${like} OR r."email" ILIKE ${like} OR r."companyName" ILIKE ${like})` : Prisma.empty}
  `;
  const base = memberReachSql(Prisma.sql`${campaignId}`);
  const [rows, totals] = await Promise.all([
    prisma.$queryRaw<MemberRow[]>`
      SELECT * FROM (${base}) r ${filters}
      ORDER BY r."createdAt" DESC, r."memberId" ASC
      LIMIT ${query.limit} OFFSET ${(query.page - 1) * query.limit}
    `,
    prisma.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(*) AS "n" FROM (${base}) r ${filters}`,
  ]);
  return {
    items: rows.map((row) => ({
      contactId: row.contactId,
      name: row.name,
      // Once the send has claimed a member, show the address it used.
      email: row.sentTo ?? row.email,
      company: row.companyId && row.companyName ? { id: row.companyId, name: row.companyName } : null,
      reach: row.reach,
      status: row.status,
      skipReason: row.skipReason,
      addedAt: row.createdAt.toISOString(),
    })),
    total: Number(totals[0]?.n ?? 0),
    page: query.page,
    limit: query.limit,
  };
}

// ---------------------------------------------------------------------------------------------
// Unsubscribed addresses.

export const normalizeEmail = (value: string) => value.trim().toLowerCase();

export const suppressionSchema = z.object({ email: z.string().trim().email("Enter an email address").max(200) }).strict();
export const listSuppressionsQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export async function listSuppressions(query: z.infer<typeof listSuppressionsQuerySchema>) {
  const where: Prisma.EmailSuppressionWhereInput = query.q ? { email: { contains: query.q.toLowerCase() } } : {};
  const [rows, total] = await Promise.all([
    prisma.emailSuppression.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      select: { id: true, email: true, source: true, createdAt: true },
    }),
    prisma.emailSuppression.count({ where }),
  ]);
  return {
    items: rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
    total,
    page: query.page,
    limit: query.limit,
  };
}

export async function addSuppression(input: z.infer<typeof suppressionSchema>, actor: Actor) {
  const email = normalizeEmail(input.email);
  return prisma.$transaction(async (tx) => {
    const existing = await tx.emailSuppression.findUnique({ where: { email }, select: { id: true } });
    if (existing) return { email, alreadyUnsubscribed: true };
    await tx.emailSuppression.create({ data: { email, source: "MANUAL", createdById: actor.actorId } });
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "email.unsubscribe.manual",
      entityType: "EmailSuppression",
      entityId: email,
      after: { email },
    });
    return { email, alreadyUnsubscribed: false };
  });
}

export async function removeSuppression(suppressionId: string, actor: Actor) {
  await prisma.$transaction(async (tx) => {
    const row = await tx.emailSuppression.findUnique({ where: { id: suppressionId }, select: { email: true, source: true } });
    if (!row) throw new AppError("That address is not on the unsubscribe list", 404, "NOT_FOUND");
    await tx.emailSuppression.delete({ where: { id: suppressionId } });
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "email.resubscribe",
      entityType: "EmailSuppression",
      entityId: row.email,
      before: row,
    });
  });
  return { deleted: true };
}
