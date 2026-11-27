import { createHash, randomBytes } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import rateLimit from "express-rate-limit";
import { clientIpKey } from "@/middleware/rateLimiter.js";
import { z } from "zod";
import { claimRoundRobinOwner } from "@/lib/assignment.js";
import { recordAudit } from "@/lib/audit.js";
import { leadScore } from "@/lib/lead-score.js";
import { prisma } from "@/lib/prisma.js";
import { successResponse } from "@/utils/apiResponse.js";
import { AppError } from "@/utils/appError.js";
import { saveCustomFields } from "./custom-fields.js";

/**
 * F-063 / T-099: server-to-server API keys that can create leads.
 *
 * - A key looks like `lb_live_` + 43 base64url characters (32 random bytes). Only its SHA-256 hash
 *   is stored, so the raw key is shown once, in the response that issues it, and never again.
 * - `POST /api/v1/crm/leads` with `Authorization: Bearer lb_live_…` creates a lead as that key.
 *   Any other bearer token falls through to the normal signed-in route.
 * - A revoked or unknown key gets 401. Revoking is final; issue a new key to replace one.
 */

export const API_KEY_PREFIX = "lb_live_";
const KEY_BYTES = 32;
const DISPLAY_LENGTH = API_KEY_PREFIX.length + 4;
export const MAX_ACTIVE_KEYS = 20;
export const API_LEADS_PER_15_MIN = 300;
export const API_KEY_FAILURES_PER_15_MIN = 30;

export function hashApiKey(raw: string) {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

/** A new raw key, its display prefix, and its hash. Only the last two are stored. */
export function generateApiKey() {
  const raw = `${API_KEY_PREFIX}${randomBytes(KEY_BYTES).toString("base64url")}`;
  return { raw, prefix: raw.slice(0, DISPLAY_LENGTH), keyHash: hashApiKey(raw) };
}

/** Shape check before touching the database: right prefix and exactly 43 base64url characters. */
export function looksLikeApiKey(value: string) {
  return new RegExp(`^${API_KEY_PREFIX}[A-Za-z0-9_-]{43}$`).test(value);
}

export const createApiKeySchema = z
  .object({ name: z.string().trim().min(1, "Name the key").max(80, "Use 80 characters or fewer") })
  .strict();

type Actor = { actorId: string | null; ip?: string | null };

const keySelect = {
  id: true,
  name: true,
  prefix: true,
  lastUsedAt: true,
  revokedAt: true,
  createdAt: true,
  createdBy: { select: { name: true, email: true } },
  revokedBy: { select: { name: true, email: true } },
} as const;

type KeyRow = {
  id: string;
  name: string;
  prefix: string;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  createdBy: { name: string | null; email: string } | null;
  revokedBy: { name: string | null; email: string } | null;
};

const personName = (user: { name: string | null; email: string } | null) => (user ? user.name?.trim() || user.email : null);

function presentKey(row: KeyRow) {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    status: row.revokedAt ? ("revoked" as const) : ("active" as const),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    createdBy: personName(row.createdBy),
    revokedBy: personName(row.revokedBy),
  };
}

export async function listApiKeys() {
  const rows = await prisma.apiKey.findMany({
    select: keySelect,
    orderBy: [{ revokedAt: { sort: "asc", nulls: "first" } }, { createdAt: "desc" }],
  });
  return { keys: rows.map(presentKey) };
}

/** Issues a key. The raw `secret` is in this response only. */
export async function issueApiKey(input: z.infer<typeof createApiKeySchema>, actor: Actor) {
  const active = await prisma.apiKey.count({ where: { revokedAt: null } });
  if (active >= MAX_ACTIVE_KEYS) {
    throw new AppError(`You can have up to ${MAX_ACTIVE_KEYS} active keys. Revoke one first.`, 400, "VALIDATION_ERROR");
  }
  const { raw, prefix, keyHash } = generateApiKey();
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.apiKey.create({
      data: { name: input.name, prefix, keyHash, createdById: actor.actorId },
      select: keySelect,
    });
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "apikey.issue",
      entityType: "ApiKey",
      entityId: created.id,
      after: { name: created.name, prefix },
    });
    return created;
  });
  return { key: presentKey(row), secret: raw };
}

export async function revokeApiKey(id: string, actor: Actor) {
  return prisma.$transaction(async (tx) => {
    // Only an active key changes; a second revoke is refused rather than moving the revoke time.
    const { count } = await tx.apiKey.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: new Date(), revokedById: actor.actorId },
    });
    if (!count) {
      const exists = await tx.apiKey.findUnique({ where: { id }, select: { id: true } });
      if (!exists) throw new AppError("API key not found", 404, "NOT_FOUND");
      throw new AppError("This key is already revoked", 409, "ALREADY_REVOKED");
    }
    const row = await tx.apiKey.findUniqueOrThrow({ where: { id }, select: keySelect });
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "apikey.revoke",
      entityType: "ApiKey",
      entityId: id,
      after: { name: row.name, prefix: row.prefix },
    });
    return { key: presentKey(row) };
  });
}

export type ApiKeyCaller = { id: string; name: string; prefix: string };

/** The active key for a raw value, or a 401. The same message for unknown and revoked keys. */
export async function authenticateApiKey(raw: string): Promise<ApiKeyCaller> {
  const refused = new AppError("Invalid or revoked API key", 401, "UNAUTHORIZED");
  if (!looksLikeApiKey(raw)) throw refused;
  const key = await prisma.apiKey.findUnique({
    where: { keyHash: hashApiKey(raw) },
    select: { id: true, name: true, prefix: true, revokedAt: true },
  });
  if (!key || key.revokedAt) throw refused;
  return { id: key.id, name: key.name, prefix: key.prefix };
}

/**
 * Fields an integration may send. Owner, company, and contact links are chosen inside the CRM, so
 * they are not accepted here; the owner comes from the lead assignment rule.
 */
export const apiLeadSchema = z
  .object({
    contact: z.string().trim().min(1).max(120),
    email: z.string().trim().email().max(200),
    company: z.string().trim().max(120).nullable().optional(),
    country: z.string().trim().max(80).nullable().optional(),
    clientType: z.string().trim().max(80).nullable().optional(),
    niche: z.string().trim().max(80).nullable().optional(),
    channel: z.string().trim().max(40).nullable().optional(),
    source: z.string().trim().max(80).nullable().optional(),
    value: z.number().int().min(0).max(10_000_000).optional(),
    notes: z.string().trim().max(4000).nullable().optional(),
    customFields: z
      .record(z.string().trim().min(1).max(40), z.union([z.string().max(500), z.number().finite(), z.null()]))
      .optional(),
  })
  .strict();

export type ApiLeadInput = z.infer<typeof apiLeadSchema>;

const blank = (value: string | null | undefined) => (value?.trim() ? value.trim() : null);

/**
 * Creates the lead even when the email is already known, because a server cannot answer the CRM's
 * "possible duplicate" prompt. `duplicates` says how many leads already use that email.
 */
export async function createLeadWithApiKey(input: ApiLeadInput, key: ApiKeyCaller, ip?: string | null) {
  const email = input.email.trim().toLowerCase();
  const source = blank(input.source) ?? "API";
  const duplicates = await prisma.lead.count({ where: { email } });
  const lead = await prisma.$transaction(async (tx) => {
    const ownerId = await claimRoundRobinOwner(tx);
    const created = await tx.lead.create({
      data: {
        name: input.contact.trim(),
        email,
        company: blank(input.company),
        country: blank(input.country),
        clientType: blank(input.clientType),
        niche: blank(input.niche),
        channel: blank(input.channel),
        source,
        score: leadScore({ status: "NEW", source, monthlyBudget: null }),
        dealValue: input.value ?? 0,
        notes: blank(input.notes),
        ownerId,
      },
      select: { id: true, name: true, email: true, source: true, status: true, ownerId: true, createdAt: true },
    });
    await saveCustomFields(tx, "Lead", created.id, input.customFields ?? {});
    await tx.crmActivity.create({ data: { leadId: created.id, label: `Lead created through API key “${key.name}”` } });
    await tx.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } });
    await recordAudit(tx, {
      actorId: null,
      ip,
      action: "lead.create.api",
      entityType: "Lead",
      entityId: created.id,
      after: { apiKeyId: key.id, apiKeyPrefix: key.prefix, source, ownerId },
    });
    return created;
  });
  return {
    id: lead.id,
    contact: lead.name,
    email: lead.email,
    source: lead.source,
    stage: lead.status,
    ownerAssigned: Boolean(lead.ownerId),
    duplicates,
    createdAt: lead.createdAt.toISOString(),
  };
}

const apiCallers = new WeakMap<Request, ApiKeyCaller>();

/** Per key, in memory like the other limiters. Runs only after the key is verified. */
export const apiKeyRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: API_LEADS_PER_15_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `apikey:${apiCallers.get(req)?.id ?? "none"}`,
  message: {
    success: false,
    error: { code: "RATE_LIMIT", message: "Too many leads from this API key. Try again later." },
  },
});

/**
 * Per caller IP, counting only refused key requests (401, 400). Key requests skip the anonymous
 * global limiter so a busy integration is bound by its per-key budget, so this keeps guessing in check.
 */
export const apiKeyFailureLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: API_KEY_FAILURES_PER_15_MIN,
  standardHeaders: false,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `apikey-fail:${clientIpKey(req)}`,
  message: {
    success: false,
    error: { code: "RATE_LIMIT", message: "Too many refused API key requests. Try again later." },
  },
});

function runLimiter(limiter: typeof apiKeyRateLimiter, req: Request, res: Response) {
  return new Promise<void>((resolve, reject) => {
    limiter(req, res, (error?: unknown) => (error ? reject(error) : resolve()));
  });
}

function bearer(req: Request) {
  const header = req.headers.authorization;
  return header?.startsWith("Bearer ") ? header.slice(7).trim() : null;
}

/** Mounted on `POST /crm/leads` before sign-in: claims the request only when it carries an API key. */
export function apiKeyLeadRoute(req: Request, res: Response, next: NextFunction) {
  const token = bearer(req);
  if (!token?.startsWith(API_KEY_PREFIX)) {
    next();
    return;
  }
  void (async () => {
    try {
      await runLimiter(apiKeyFailureLimiter, req, res);
      if (res.headersSent) return; // Too many refusals from this IP: 429.
      const key = await authenticateApiKey(token);
      apiCallers.set(req, key);
      await runLimiter(apiKeyRateLimiter, req, res);
      if (res.headersSent) return; // This key's budget is spent: 429.
      const parsed = apiLeadSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: { code: "VALIDATION_ERROR", message: parsed.error.issues.map((issue) => issue.message).join(", ") },
        });
        return;
      }
      const lead = await createLeadWithApiKey(parsed.data, key, req.ip ?? null);
      res.status(201).json(successResponse(lead));
    } catch (error) {
      next(error);
    }
  })();
}
