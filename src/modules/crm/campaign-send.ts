import { createHash, randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { env } from "@/config/env.js";
import { firstNameOf, renderTemplateText } from "@/lib/email-template-tokens.js";
import { campaignEmail } from "@/lib/email-templates.js";
import { logger } from "@/lib/logger.js";
import { isMailerConfigured, sendMail } from "@/lib/mailer.js";
import { prisma } from "@/lib/prisma.js";
import { memberReachSql, type MemberReach } from "./campaigns.js";
import { getCompanySettings } from "./company-settings.js";

/**
 * F-061 / T-103: sends queued campaigns from the daily job.
 *
 * Each member is emailed at most once:
 * - A member is claimed (PENDING → SENDING, with the address and an unsubscribe token) before the
 *   email goes out, and the claim only succeeds for a PENDING row, so two runs never both send.
 * - A member left in SENDING (the process stopped mid-send) is marked FAILED, never retried: we
 *   cannot tell whether the server took the message.
 * - A failure the mail server explicitly rejected as temporary (4xx), or a connection or sign-in
 *   failure before any message was handed over, puts the member back to PENDING and stops the run;
 *   the next daily run resumes. Any other failure is FAILED for good.
 *
 * Members with no email, an unsubscribed address, or a trashed contact are SKIPPED with a reason.
 * At most `CAMPAIGN_SENDS_PER_RUN` emails go out per run, so a provider's daily limit (Gmail allows
 * about 500) is respected; the rest go out on following days. A campaign becomes SENT when nobody
 * is left to send.
 */

export const CAMPAIGN_SENDS_PER_RUN = 400;
const CONCURRENCY = 3;
const BATCH = 30;
const STALE_SENDING_MS = 15 * 60 * 1000;

export const hashUnsubscribeToken = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");
export const UNSUBSCRIBE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function unsubscribeLinks(token: string) {
  const page = `${env.CLIENT_URL.replace(/\/$/, "")}/unsubscribe/${token}`;
  const oneClick = env.PUBLIC_API_URL ? `${env.PUBLIC_API_URL.replace(/\/$/, "")}/public/unsubscribe/${token}` : null;
  return { page, oneClick };
}

/** `List-Unsubscribe` for mail apps; one-click only when the API's public URL is known. */
export function unsubscribeHeaders(token: string): Record<string, string> {
  const { page, oneClick } = unsubscribeLinks(token);
  return oneClick
    ? { "List-Unsubscribe": `<${oneClick}>, <${page}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }
    : { "List-Unsubscribe": `<${page}>` };
}

/** True when the server certainly did not accept the message, so sending again later is safe. */
export function isRetryableSmtpError(error: unknown) {
  const failure = error as { responseCode?: unknown; code?: unknown } | null;
  if (typeof failure?.responseCode === "number") return failure.responseCode >= 400 && failure.responseCode < 500;
  return typeof failure?.code === "string" && ["EAUTH", "ECONNECTION", "EDNS"].includes(failure.code);
}

const SKIP_REASON: Record<Exclude<MemberReach, "reachable">, string> = {
  no_email: "NO_EMAIL",
  unsubscribed: "UNSUBSCRIBED",
  trashed: "TRASHED",
};

export type SendCampaignsResult = {
  mailerConfigured: boolean;
  campaigns: number;
  sent: number;
  skipped: number;
  failed: number;
  /** Put back for the next run after a temporary mail-server failure. */
  deferred: number;
  interrupted: number;
  completed: number;
  stoppedEarly: string | null;
};

type PendingMember = {
  memberId: string;
  name: string;
  companyName: string | null;
  email: string | null;
  reach: MemberReach;
};

type Outcome = "sent" | "skipped" | "failed" | "deferred" | "lost";

async function sendOne(
  campaign: { id: string; subject: string; body: string },
  member: PendingMember,
  sellerName: string,
): Promise<Outcome> {
  const now = new Date();
  if (member.reach !== "reachable" || !member.email) {
    const { count } = await prisma.campaignMember.updateMany({
      where: { id: member.memberId, status: "PENDING" },
      data: { status: "SKIPPED", skipReason: SKIP_REASON[member.reach as Exclude<MemberReach, "reachable">] ?? "NO_EMAIL", attemptedAt: now },
    });
    return count ? "skipped" : "lost";
  }

  const token = randomBytes(32).toString("base64url");
  const claimed = await prisma.campaignMember.updateMany({
    where: { id: member.memberId, status: "PENDING" },
    data: { status: "SENDING", email: member.email, unsubscribeTokenHash: hashUnsubscribeToken(token), attemptedAt: now, lastError: null },
  });
  if (!claimed.count) return "lost";

  const values = {
    "contact.name": member.name,
    "contact.firstName": firstNameOf(member.name),
    "contact.company": member.companyName ?? "",
    "company.name": sellerName,
  };
  const { page } = unsubscribeLinks(token);
  const email = campaignEmail({
    subject: renderTemplateText(campaign.subject, values),
    body: renderTemplateText(campaign.body, values),
    unsubscribeUrl: page,
  });

  try {
    await sendMail({ to: member.email, subject: email.subject, text: email.text, html: email.html, headers: unsubscribeHeaders(token) });
    await prisma.campaignMember.update({ where: { id: member.memberId }, data: { status: "SENT", sentAt: new Date() } });
    return "sent";
  } catch (error) {
    const message = (error instanceof Error ? error.message : "Send failed").slice(0, 300);
    const retry = isRetryableSmtpError(error);
    await prisma.campaignMember.update({
      where: { id: member.memberId },
      data: retry
        ? { status: "PENDING", email: null, unsubscribeTokenHash: null, lastError: message }
        : { status: "FAILED", lastError: message },
    });
    logger.warn({ campaignId: campaign.id, memberId: member.memberId, retry, err: error }, "Campaign email failed");
    return retry ? "deferred" : "failed";
  }
}

async function nextPending(campaignId: string, take: number) {
  return prisma.$queryRaw<PendingMember[]>`
    SELECT r."memberId", r."name", r."companyName", r."email", r."reach"
    FROM (${memberReachSql(Prisma.sql`${campaignId}`)}) r
    WHERE r."status" = 'PENDING'
    ORDER BY r."createdAt" ASC, r."memberId" ASC
    LIMIT ${take}
  `;
}

export async function sendCampaigns(now = new Date(), { limit = CAMPAIGN_SENDS_PER_RUN } = {}): Promise<SendCampaignsResult> {
  const result: SendCampaignsResult = {
    mailerConfigured: isMailerConfigured(),
    campaigns: 0,
    sent: 0,
    skipped: 0,
    failed: 0,
    deferred: 0,
    interrupted: 0,
    completed: 0,
    stoppedEarly: null,
  };

  // A claim older than this was cut off mid-send. Its email may have gone out, so it is not retried.
  const stale = await prisma.campaignMember.updateMany({
    where: { status: "SENDING", attemptedAt: { lt: new Date(now.getTime() - STALE_SENDING_MS) } },
    data: { status: "FAILED", lastError: "The send stopped before this email was confirmed; not retried so nobody gets it twice." },
  });
  result.interrupted = stale.count;

  const campaigns = await prisma.campaign.findMany({
    where: { status: "SENDING" },
    orderBy: [{ sentAt: "asc" }, { id: "asc" }],
    select: { id: true, subject: true, body: true },
  });
  result.campaigns = campaigns.length;
  if (!campaigns.length) return result;
  if (!result.mailerConfigured) {
    result.stoppedEarly = "Email is not configured";
    return result;
  }

  const settings = await getCompanySettings();
  let budget = limit;

  for (const campaign of campaigns) {
    if (result.stoppedEarly) break;
    if (!campaign.subject || !campaign.body) continue;
    const content = { id: campaign.id, subject: campaign.subject, body: campaign.body };

    let budgetSpent = false;
    while (budget > 0 && !budgetSpent && !result.stoppedEarly) {
      const batch = await nextPending(campaign.id, BATCH);
      if (!batch.length) break;
      for (let index = 0; index < batch.length && !result.stoppedEarly; index += CONCURRENCY) {
        // Skips cost nothing; only real sends count against the run's budget.
        const slice: PendingMember[] = [];
        let sendable = 0;
        for (const member of batch.slice(index, index + CONCURRENCY)) {
          if (member.reach === "reachable") {
            if (sendable >= budget) break;
            sendable += 1;
          }
          slice.push(member);
        }
        if (!slice.length) {
          budgetSpent = true;
          break;
        }
        const outcomes = await Promise.all(slice.map((member) => sendOne(content, member, settings.legalName)));
        for (const outcome of outcomes) {
          if (outcome === "sent") result.sent += 1;
          else if (outcome === "skipped") result.skipped += 1;
          else if (outcome === "failed") result.failed += 1;
          else if (outcome === "deferred") result.deferred += 1;
          if (outcome === "sent" || outcome === "failed") budget -= 1;
        }
        if (outcomes.includes("deferred")) result.stoppedEarly = "The mail server refused for now; the next run resumes";
      }
    }

    const left = await prisma.campaignMember.count({ where: { campaignId: campaign.id, status: { in: ["PENDING", "SENDING"] } } });
    if (!left) {
      const done = await prisma.campaign.updateMany({
        where: { id: campaign.id, status: "SENDING" },
        data: { status: "SENT", completedAt: new Date() },
      });
      result.completed += done.count;
    }
  }
  if (!result.stoppedEarly && budget <= 0) result.stoppedEarly = `Reached ${limit} emails for this run; the next run continues`;
  return result;
}
