import type { NextFunction, Request, Response } from "express";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { recordAudit } from "@/lib/audit.js";
import { prisma } from "@/lib/prisma.js";
import { clientIpKey } from "@/middleware/rateLimiter.js";
import { successResponse } from "@/utils/apiResponse.js";
import { AppError } from "@/utils/appError.js";
import { hashUnsubscribeToken, UNSUBSCRIBE_TOKEN_PATTERN } from "./campaign-send.js";
import { normalizeEmail } from "./campaigns.js";

/**
 * F-061 / T-103: the public unsubscribe link in campaign mail.
 *
 * `GET /public/unsubscribe/:token` says which address the link is for (masked) and whether it is
 * already unsubscribed. `POST` unsubscribes it; mail apps also POST here for one-click unsubscribe
 * (RFC 8058), so any body is accepted and ignored. Unsubscribing twice is fine. The address is
 * added to `EmailSuppression`, which every later campaign skips.
 */

/** `jane@example.com` → `j***@example.com`, so a forwarded link does not reveal the address. */
export function maskEmail(email: string) {
  const [local = "", domain = ""] = email.split("@");
  return `${local.slice(0, 1)}***@${domain}`;
}

const unknownLink = () => new AppError("This unsubscribe link is not valid.", 404, "NOT_FOUND");

async function memberFor(token: string) {
  if (!UNSUBSCRIBE_TOKEN_PATTERN.test(token)) throw unknownLink();
  const member = await prisma.campaignMember.findUnique({
    where: { unsubscribeTokenHash: hashUnsubscribeToken(token) },
    select: { id: true, email: true, campaignId: true },
  });
  if (!member?.email) throw unknownLink();
  return { ...member, email: normalizeEmail(member.email) };
}

export async function unsubscribeStatus(token: string) {
  const member = await memberFor(token);
  const existing = await prisma.emailSuppression.findUnique({ where: { email: member.email }, select: { id: true } });
  return { email: maskEmail(member.email), unsubscribed: Boolean(existing) };
}

export async function unsubscribe(token: string, ip: string | null) {
  const member = await memberFor(token);
  await prisma.$transaction(async (tx) => {
    const existing = await tx.emailSuppression.findUnique({ where: { email: member.email }, select: { id: true } });
    if (existing) return;
    await tx.emailSuppression.create({
      data: { email: member.email, source: "UNSUBSCRIBE_LINK", campaignId: member.campaignId },
    });
    await recordAudit(tx, {
      actorId: null,
      ip,
      action: "email.unsubscribe",
      entityType: "EmailSuppression",
      entityId: member.email,
      after: { campaignId: member.campaignId, memberId: member.id },
    });
  });
  return { email: maskEmail(member.email), unsubscribed: true };
}

const unsubscribeRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `unsubscribe:${clientIpKey(req)}`,
  message: { success: false, error: { code: "RATE_LIMIT", message: "Too many requests, please try again later" } },
});

export const unsubscribeRouter = Router();

unsubscribeRouter.get("/:token", unsubscribeRateLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    res.json(successResponse(await unsubscribeStatus(String(req.params.token))));
  } catch (error) {
    next(error);
  }
});

unsubscribeRouter.post("/:token", unsubscribeRateLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    res.json(successResponse(await unsubscribe(String(req.params.token), req.ip ?? null)));
  } catch (error) {
    next(error);
  }
});
