import { createHmac, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { env } from "@/config/env.js";
import { recordAudit } from "@/lib/audit.js";
import { logger } from "@/lib/logger.js";
import { prisma } from "@/lib/prisma.js";
import { AppError } from "@/utils/appError.js";

/**
 * F-063 / T-100: outbound webhooks for `invoice.paid` and `lead.converted`.
 *
 * - Database triggers queue one `WebhookDelivery` per active subscribed endpoint when an invoice
 *   becomes PAID or a lead becomes CONVERTED, whatever code path wrote it.
 * - `dispatchWebhooks()` sends queued deliveries. The API runs it every few seconds; the daily job
 *   runs it with `retries: true`, which resends a failed delivery up to 3 more times (4 attempts).
 * - Each POST carries `X-Webhook-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`
 *   keyed by the endpoint secret, and `X-Webhook-Id` (the delivery id, the same on every retry).
 * - Payloads are an explicit allow-list. They never carry publisher cost, rate, or margin.
 */

export const WEBHOOK_EVENTS = ["invoice.paid", "lead.converted"] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
export const MAX_ATTEMPTS = 4; // The first send plus 3 retries.
export const MAX_ENDPOINTS = 10;
const SECRET_PREFIX = "whsec_";
const DISPLAY_LENGTH = SECRET_PREFIX.length + 4;
const TIMEOUT_MS = 10_000;
/** A SENDING row older than this was cut off (crash, restart) and is treated as failed. */
const STALE_SENDING_MS = 10 * 60 * 1000;
/** A cron that fires twice in one day does not spend two retries. */
const RETRY_GAP_MS = 60 * 60 * 1000;

export function generateWebhookSecret() {
  const secret = `${SECRET_PREFIX}${randomBytes(32).toString("base64url")}`;
  return { secret, secretPrefix: secret.slice(0, DISPLAY_LENGTH) };
}

/** `t=<seconds>,v1=<hex>`. Receivers recompute the HMAC over `${t}.${rawBody}` and compare. */
export function signWebhook(secret: string, body: string, timestamp: number) {
  const digest = createHmac("sha256", secret).update(`${timestamp}.${body}`, "utf8").digest("hex");
  return `t=${timestamp},v1=${digest}`;
}

const urlSchema = z
  .string()
  .trim()
  .max(500, "Use 500 characters or fewer")
  .url("Enter a full URL, e.g. https://example.com/hooks")
  .refine((value) => {
    if (!URL.canParse(value)) return true; // `.url()` already reported it.
    const { protocol } = new URL(value);
    return protocol === "https:" || (protocol === "http:" && env.NODE_ENV !== "production");
  }, "Use an https:// URL");

const eventsSchema = z
  .array(z.enum(WEBHOOK_EVENTS))
  .min(1, "Pick at least one event")
  .transform((events) => [...new Set(events)]);

export const createWebhookSchema = z.object({ url: urlSchema, events: eventsSchema }).strict();
export const updateWebhookSchema = z
  .object({ url: urlSchema.optional(), events: eventsSchema.optional(), active: z.boolean().optional() })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "Nothing to change");

type Actor = { actorId: string | null; ip?: string | null };

const endpointSelect = {
  id: true,
  url: true,
  secretPrefix: true,
  events: true,
  active: true,
  createdAt: true,
  deliveries: {
    orderBy: { createdAt: "desc" },
    take: 1,
    select: { status: true, lastStatusCode: true, lastAttemptAt: true, attempts: true },
  },
} as const;

type EndpointRow = Prisma.WebhookEndpointGetPayload<{ select: typeof endpointSelect }>;

function presentEndpoint(row: EndpointRow) {
  const last = row.deliveries[0];
  return {
    id: row.id,
    url: row.url,
    secretPrefix: row.secretPrefix,
    events: row.events,
    active: row.active,
    createdAt: row.createdAt.toISOString(),
    lastDelivery: last
      ? {
          status: last.status,
          statusCode: last.lastStatusCode,
          attempts: last.attempts,
          at: last.lastAttemptAt?.toISOString() ?? null,
        }
      : null,
  };
}

export async function listWebhooks() {
  const rows = await prisma.webhookEndpoint.findMany({ select: endpointSelect, orderBy: { createdAt: "desc" } });
  return { endpoints: rows.map(presentEndpoint) };
}

/** Creates an endpoint. The raw `secret` is in this response only. */
export async function createWebhook(input: z.infer<typeof createWebhookSchema>, actor: Actor) {
  const count = await prisma.webhookEndpoint.count();
  if (count >= MAX_ENDPOINTS) {
    throw new AppError(`You can have up to ${MAX_ENDPOINTS} webhook endpoints. Delete one first.`, 400, "VALIDATION_ERROR");
  }
  const { secret, secretPrefix } = generateWebhookSecret();
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.webhookEndpoint.create({
      data: { url: input.url, events: input.events, secret, secretPrefix, createdById: actor.actorId },
      select: endpointSelect,
    });
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "webhook.create",
      entityType: "WebhookEndpoint",
      entityId: created.id,
      after: { url: created.url, events: created.events, secretPrefix },
    });
    return created;
  });
  return { endpoint: presentEndpoint(row), secret };
}

export async function updateWebhook(id: string, input: z.infer<typeof updateWebhookSchema>, actor: Actor) {
  return prisma.$transaction(async (tx) => {
    const before = await tx.webhookEndpoint.findUnique({ where: { id }, select: { url: true, events: true, active: true } });
    if (!before) throw new AppError("Webhook endpoint not found", 404, "NOT_FOUND");
    const row = await tx.webhookEndpoint.update({ where: { id }, data: input, select: endpointSelect });
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "webhook.update",
      entityType: "WebhookEndpoint",
      entityId: id,
      before,
      after: { url: row.url, events: row.events, active: row.active },
    });
    return { endpoint: presentEndpoint(row) };
  });
}

export async function deleteWebhook(id: string, actor: Actor) {
  await prisma.$transaction(async (tx) => {
    const before = await tx.webhookEndpoint.findUnique({ where: { id }, select: { url: true, events: true } });
    if (!before) throw new AppError("Webhook endpoint not found", 404, "NOT_FOUND");
    await tx.webhookEndpoint.delete({ where: { id } });
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "webhook.delete",
      entityType: "WebhookEndpoint",
      entityId: id,
      before,
    });
  });
  return { deleted: true };
}

export async function listWebhookDeliveries(endpointId: string) {
  const exists = await prisma.webhookEndpoint.findUnique({ where: { id: endpointId }, select: { id: true } });
  if (!exists) throw new AppError("Webhook endpoint not found", 404, "NOT_FOUND");
  const rows = await prisma.webhookDelivery.findMany({
    where: { endpointId },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: {
      id: true,
      event: true,
      entityId: true,
      status: true,
      attempts: true,
      lastStatusCode: true,
      lastError: true,
      lastAttemptAt: true,
      deliveredAt: true,
      createdAt: true,
    },
  });
  return {
    deliveries: rows.map((row) => ({
      ...row,
      retriesLeft: row.status === "FAILED" ? Math.max(0, MAX_ATTEMPTS - row.attempts) : 0,
      lastAttemptAt: row.lastAttemptAt?.toISOString() ?? null,
      deliveredAt: row.deliveredAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// Payloads: explicit allow-lists, so a new column (publisher cost, margin) never leaks by default.

const day = (value: Date) => value.toISOString().slice(0, 10);

async function invoicePaidData(invoiceId: string) {
  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    select: {
      id: true,
      number: true,
      status: true,
      currency: true,
      issueDate: true,
      dueDate: true,
      subtotalCents: true,
      discountCents: true,
      taxCents: true,
      totalCents: true,
      paidCents: true,
      leadId: true,
      orderId: true,
      company: { select: { id: true, name: true } },
      contact: { select: { id: true, name: true } },
      lines: {
        orderBy: { position: "asc" },
        select: { description: true, quantity: true, unitPriceCents: true, discountCents: true, taxBps: true, lineTotalCents: true },
      },
      payments: { where: { kind: "PAYMENT" }, orderBy: { paidAt: "desc" }, take: 1, select: { paidAt: true } },
    },
  });
  if (!invoice) return null;
  return {
    invoice: {
      id: invoice.id,
      number: invoice.number,
      status: invoice.status,
      currency: invoice.currency,
      issueDate: day(invoice.issueDate),
      dueDate: day(invoice.dueDate),
      subtotalCents: invoice.subtotalCents,
      discountCents: invoice.discountCents,
      taxCents: invoice.taxCents,
      totalCents: invoice.totalCents,
      paidCents: invoice.paidCents,
      paidAt: invoice.payments[0]?.paidAt.toISOString() ?? null,
      company: invoice.company,
      contact: invoice.contact,
      leadId: invoice.leadId,
      orderId: invoice.orderId,
      lines: invoice.lines,
    },
  };
}

async function leadConvertedData(leadId: string) {
  const lead = await prisma.lead.findUnique({
    where: { id: leadId },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      company: true,
      country: true,
      source: true,
      dealValue: true,
      wonReason: true,
      wonAt: true,
      companyId: true,
      contactId: true,
      owner: { select: { id: true, name: true } },
    },
  });
  if (!lead) return null;
  return {
    lead: {
      id: lead.id,
      contact: lead.name,
      email: lead.email,
      phone: lead.phone,
      company: lead.company,
      country: lead.country,
      source: lead.source,
      value: lead.dealValue ?? 0,
      wonReason: lead.wonReason,
      wonAt: lead.wonAt?.toISOString() ?? null,
      companyId: lead.companyId,
      contactId: lead.contactId,
      owner: lead.owner ? { id: lead.owner.id, name: lead.owner.name } : null,
    },
  };
}

export async function buildWebhookPayload(delivery: { id: string; event: string; entityId: string; createdAt: Date }) {
  const data =
    delivery.event === "invoice.paid"
      ? await invoicePaidData(delivery.entityId)
      : delivery.event === "lead.converted"
        ? await leadConvertedData(delivery.entityId)
        : null;
  if (!data) return null;
  return { id: delivery.id, type: delivery.event, createdAt: delivery.createdAt.toISOString(), data };
}

// ---------------------------------------------------------------------------------------------
// Sending.

function isPrivateAddress(address: string): boolean {
  const mapped = address.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  const ip = mapped ? mapped[1]! : address.toLowerCase();
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return (
      a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224
    );
  }
  return ip === "::" || ip === "::1" || /^f[cd]/.test(ip) || /^fe[89ab]/.test(ip);
}

/** In production, refuse targets on this host or the private network. */
async function assertPublicTarget(url: string) {
  if (env.NODE_ENV !== "production") return;
  const { hostname, protocol } = new URL(url);
  if (protocol !== "https:") throw new Error("Only https:// URLs are delivered");
  const host = hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((entry) => entry.address);
  if (!addresses.length || addresses.some(isPrivateAddress)) throw new Error("The URL points to a private address");
}

type SendResult = { ok: boolean; statusCode: number | null; error: string | null };

async function postWebhook(url: string, secret: string, deliveryId: string, event: string, body: string): Promise<SendResult> {
  try {
    await assertPublicTarget(url);
    const timestamp = Math.floor(Date.now() / 1000);
    const response = await fetch(url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "LandingCRM-Webhooks/1",
        "X-Webhook-Id": deliveryId,
        "X-Webhook-Event": event,
        "X-Webhook-Timestamp": String(timestamp),
        "X-Webhook-Signature": signWebhook(secret, body, timestamp),
      },
      body,
    });
    await response.body?.cancel().catch(() => undefined);
    const ok = response.status >= 200 && response.status < 300;
    return { ok, statusCode: response.status, error: ok ? null : `HTTP ${response.status}` };
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    const cause = error instanceof Error && error.cause instanceof Error ? `: ${error.cause.message}` : "";
    const message = timedOut ? `No response within ${TIMEOUT_MS / 1000} s` : error instanceof Error ? `${error.message}${cause}` : "Send failed";
    return { ok: false, statusCode: null, error: message.slice(0, 300) };
  }
}

type Candidate = {
  id: string;
  event: string;
  entityId: string;
  /** The exact JSON body once the first attempt has fixed it. */
  payload: string | null;
  status: "PENDING" | "FAILED";
  attempts: number;
  createdAt: Date;
  endpoint: { url: string; secret: string };
};

/** One attempt for one delivery. Claims the row first, so two runs never send the same attempt. */
async function attempt(delivery: Candidate, now: Date): Promise<"sent" | "failed" | "skipped"> {
  let body = delivery.payload;
  if (body === null) {
    const payload = await buildWebhookPayload(delivery);
    if (payload === null) {
      await prisma.webhookDelivery.updateMany({
        where: { id: delivery.id, status: delivery.status, attempts: delivery.attempts },
        data: { status: "FAILED", attempts: MAX_ATTEMPTS, lastAttemptAt: now, lastError: "The record no longer exists" },
      });
      return "failed";
    }
    body = JSON.stringify(payload);
  }
  const claimed = await prisma.webhookDelivery.updateMany({
    where: { id: delivery.id, status: delivery.status, attempts: delivery.attempts },
    data: {
      status: "SENDING",
      attempts: { increment: 1 },
      lastAttemptAt: now,
      ...(delivery.payload === null ? { payload: body } : {}),
    },
  });
  if (!claimed.count) return "skipped";

  const result = await postWebhook(delivery.endpoint.url, delivery.endpoint.secret, delivery.id, delivery.event, body);
  await prisma.webhookDelivery.update({
    where: { id: delivery.id },
    data: result.ok
      ? { status: "SUCCEEDED", lastStatusCode: result.statusCode, lastError: null, deliveredAt: new Date() }
      : { status: "FAILED", lastStatusCode: result.statusCode, lastError: result.error },
  });
  if (!result.ok) {
    logger.warn({ deliveryId: delivery.id, event: delivery.event, attempt: delivery.attempts + 1, error: result.error }, "Webhook delivery failed");
  }
  return result.ok ? "sent" : "failed";
}

export type DispatchWebhooksResult = { sent: number; failed: number; skipped: number };

/**
 * Sends queued deliveries for active endpoints. With `retries`, also resends failed ones that have
 * attempts left (at most one retry per delivery per hour) and recovers rows cut off mid-send.
 */
export async function dispatchWebhooks({ retries = false, now = new Date(), limit = 100 } = {}): Promise<DispatchWebhooksResult> {
  const result: DispatchWebhooksResult = { sent: 0, failed: 0, skipped: 0 };
  if (retries) {
    await prisma.webhookDelivery.updateMany({
      where: { status: "SENDING", lastAttemptAt: { lt: new Date(now.getTime() - STALE_SENDING_MS) } },
      data: { status: "FAILED", lastError: "Cut off before a response" },
    });
  }
  const candidates = await prisma.webhookDelivery.findMany({
    where: {
      endpoint: { active: true },
      OR: [
        { status: "PENDING" },
        ...(retries
          ? [{ status: "FAILED" as const, attempts: { lt: MAX_ATTEMPTS }, lastAttemptAt: { lt: new Date(now.getTime() - RETRY_GAP_MS) } }]
          : []),
      ],
    },
    orderBy: { createdAt: "asc" },
    take: limit,
    select: {
      id: true,
      event: true,
      entityId: true,
      payload: true,
      status: true,
      attempts: true,
      createdAt: true,
      endpoint: { select: { url: true, secret: true } },
    },
  });
  for (const delivery of candidates) {
    const outcome = await attempt(delivery as Candidate, now);
    result[outcome === "sent" ? "sent" : outcome === "failed" ? "failed" : "skipped"] += 1;
  }
  return result;
}

let timer: NodeJS.Timeout | null = null;
let running = false;

/** Sends new deliveries every few seconds from the API process (one replica, like the daily job). */
export function startWebhookDispatcher(intervalMs = 10_000) {
  if (timer || env.NODE_ENV === "test") return;
  timer = setInterval(() => {
    if (running) return;
    running = true;
    dispatchWebhooks()
      .catch((error: unknown) => logger.error({ err: error }, "Webhook dispatch failed"))
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  timer.unref();
}

export function stopWebhookDispatcher() {
  if (timer) clearInterval(timer);
  timer = null;
}
