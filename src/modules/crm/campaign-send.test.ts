import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  memberUpdateMany: vi.fn(),
  memberUpdate: vi.fn(),
  memberCount: vi.fn(),
  campaignFindMany: vi.fn(),
  campaignUpdateMany: vi.fn(),
  sendMail: vi.fn(),
  isMailerConfigured: vi.fn(),
}));

vi.mock("@/lib/prisma.js", () => ({
  prisma: {
    $queryRaw: m.queryRaw,
    campaignMember: { updateMany: m.memberUpdateMany, update: m.memberUpdate, count: m.memberCount },
    campaign: { findMany: m.campaignFindMany, updateMany: m.campaignUpdateMany },
  },
}));
vi.mock("@/lib/mailer.js", () => ({ sendMail: m.sendMail, isMailerConfigured: m.isMailerConfigured }));
vi.mock("./company-settings.js", () => ({ getCompanySettings: vi.fn(async () => ({ legalName: "Linkerbuddy LLC" })) }));

import { hashUnsubscribeToken, isRetryableSmtpError, sendCampaigns, unsubscribeHeaders } from "./campaign-send.js";

const campaign = { id: "c1", subject: "Hi {{contact.firstName}}", body: "Slots are open at {{company.name}}." };
const member = (id: string, reach = "reachable", email: string | null = `${id}@example.test`) => ({
  memberId: id,
  name: `Person ${id}`,
  companyName: "Acme",
  email,
  reach,
});

beforeEach(() => {
  vi.clearAllMocks();
  m.isMailerConfigured.mockReturnValue(true);
  m.campaignFindMany.mockResolvedValue([campaign]);
  m.memberUpdateMany.mockResolvedValue({ count: 1 });
  m.memberUpdate.mockResolvedValue({});
  m.memberCount.mockResolvedValue(0);
  m.campaignUpdateMany.mockResolvedValue({ count: 1 });
  m.sendMail.mockResolvedValue(undefined);
});

/** The data passed to the claim for one member (PENDING → SENDING). */
const claimFor = (memberId: string) =>
  m.memberUpdateMany.mock.calls.find(([arg]) => arg.where.id === memberId && arg.data.status === "SENDING")?.[0];

describe("sending a campaign", () => {
  it("claims each member before emailing, then marks it sent and finishes the campaign", async () => {
    m.queryRaw.mockResolvedValueOnce([member("a"), member("b")]).mockResolvedValueOnce([]);
    const order: string[] = [];
    m.memberUpdateMany.mockImplementation(async ({ data }: { data: { status: string } }) => {
      order.push(`claim:${data.status}`);
      return { count: 1 };
    });
    m.sendMail.mockImplementation(async () => {
      order.push("send");
    });

    const result = await sendCampaigns(new Date("2026-11-28T03:00:00Z"));

    expect(result).toMatchObject({ sent: 2, failed: 0, skipped: 0, completed: 1, stoppedEarly: null });
    expect(order.indexOf("claim:SENDING")).toBeLessThan(order.indexOf("send"));
    expect(claimFor("a")).toMatchObject({ where: { id: "a", status: "PENDING" }, data: { email: "a@example.test" } });
    expect(m.memberUpdate).toHaveBeenCalledWith({ where: { id: "a" }, data: { status: "SENT", sentAt: expect.any(Date) } });
    expect(m.campaignUpdateMany).toHaveBeenCalledWith({
      where: { id: "c1", status: "SENDING" },
      data: { status: "SENT", completedAt: expect.any(Date) },
    });
  });

  it("puts a personal unsubscribe link in the email and stores only its hash", async () => {
    m.queryRaw.mockResolvedValueOnce([member("a")]).mockResolvedValueOnce([]);
    await sendCampaigns();
    const mail = m.sendMail.mock.calls[0]![0];
    const token = /\/unsubscribe\/([A-Za-z0-9_-]{43})/.exec(mail.text)![1]!;
    expect(claimFor("a")!.data.unsubscribeTokenHash).toBe(hashUnsubscribeToken(token));
    expect(mail.headers["List-Unsubscribe"]).toContain(`/unsubscribe/${token}`);
    expect(mail.html).toContain(`/unsubscribe/${token}`);
    expect(mail.subject).toBe("Hi Person");
    expect(mail.text).toContain("Slots are open at Linkerbuddy LLC.");
  });

  it("never emails the same member twice: a member another run claimed is left alone", async () => {
    m.queryRaw.mockResolvedValueOnce([member("a")]).mockResolvedValueOnce([]);
    m.memberUpdateMany.mockResolvedValue({ count: 0 });
    const result = await sendCampaigns();
    expect(m.sendMail).not.toHaveBeenCalled();
    expect(result.sent).toBe(0);
  });

  it("skips no-email and unsubscribed members with a reason, and counts them", async () => {
    m.queryRaw.mockResolvedValueOnce([member("a", "no_email", null), member("b", "unsubscribed"), member("c", "trashed")]).mockResolvedValueOnce([]);
    const result = await sendCampaigns();
    expect(result).toMatchObject({ sent: 0, skipped: 3 });
    expect(m.sendMail).not.toHaveBeenCalled();
    const reasons = m.memberUpdateMany.mock.calls
      .filter(([arg]) => arg.data.status === "SKIPPED")
      .map(([arg]) => [arg.where.id, arg.data.status, arg.data.skipReason]);
    expect(reasons).toEqual([
      ["a", "SKIPPED", "NO_EMAIL"],
      ["b", "SKIPPED", "UNSUBSCRIBED"],
      ["c", "SKIPPED", "TRASHED"],
    ]);
  });

  it("marks a permanent rejection failed for good", async () => {
    m.queryRaw.mockResolvedValueOnce([member("a")]).mockResolvedValueOnce([]);
    m.sendMail.mockRejectedValue(Object.assign(new Error("550 mailbox unavailable"), { responseCode: 550 }));
    const result = await sendCampaigns();
    expect(result).toMatchObject({ failed: 1, deferred: 0 });
    expect(m.memberUpdate).toHaveBeenCalledWith({ where: { id: "a" }, data: { status: "FAILED", lastError: "550 mailbox unavailable" } });
  });

  it("puts a member back and stops the run when the server refuses for now", async () => {
    m.queryRaw.mockResolvedValueOnce([member("a"), member("b"), member("c"), member("d")]);
    m.memberCount.mockResolvedValue(3);
    m.sendMail.mockRejectedValueOnce(Object.assign(new Error("421 try later"), { responseCode: 421 }));
    const result = await sendCampaigns();
    expect(result.deferred).toBeGreaterThanOrEqual(1);
    expect(result.stoppedEarly).toMatch(/next run resumes/);
    expect(m.memberUpdate).toHaveBeenCalledWith({
      where: { id: "a" },
      data: { status: "PENDING", email: null, unsubscribeTokenHash: null, lastError: "421 try later" },
    });
    // The fourth member is not tried in this run, and the campaign is not finished.
    expect(claimFor("d")).toBeUndefined();
    expect(m.campaignUpdateMany).not.toHaveBeenCalled();
  });

  it("sends at most the run's limit and leaves the rest for the next run", async () => {
    m.queryRaw.mockResolvedValue([member("a"), member("b"), member("c")]);
    m.memberCount.mockResolvedValue(1);
    const result = await sendCampaigns(new Date(), { limit: 2 });
    expect(result.sent).toBe(2);
    expect(m.sendMail).toHaveBeenCalledTimes(2);
    expect(result.stoppedEarly).toMatch(/Reached 2 emails/);
    expect(m.campaignUpdateMany).not.toHaveBeenCalled();
  });

  it("marks members cut off mid-send as failed instead of retrying them", async () => {
    m.campaignFindMany.mockResolvedValue([]);
    m.memberUpdateMany.mockResolvedValueOnce({ count: 2 });
    const now = new Date("2026-11-28T03:00:00Z");
    const result = await sendCampaigns(now);
    expect(result.interrupted).toBe(2);
    expect(m.memberUpdateMany).toHaveBeenCalledWith({
      where: { status: "SENDING", attemptedAt: { lt: new Date("2026-11-28T02:45:00Z") } },
      data: expect.objectContaining({ status: "FAILED" }),
    });
  });

  it("does nothing when email is not configured", async () => {
    m.isMailerConfigured.mockReturnValue(false);
    const result = await sendCampaigns();
    expect(result).toMatchObject({ mailerConfigured: false, sent: 0, stoppedEarly: "Email is not configured" });
    expect(m.queryRaw).not.toHaveBeenCalled();
  });
});

describe("mail server errors", () => {
  it("retries only when the server certainly did not take the message", () => {
    expect(isRetryableSmtpError({ responseCode: 421 })).toBe(true);
    expect(isRetryableSmtpError({ responseCode: 550 })).toBe(false);
    expect(isRetryableSmtpError({ code: "EAUTH" })).toBe(true);
    expect(isRetryableSmtpError({ code: "ECONNECTION" })).toBe(true);
    expect(isRetryableSmtpError({ code: "ETIMEDOUT" })).toBe(false);
    expect(isRetryableSmtpError(new Error("boom"))).toBe(false);
  });

  it("offers a List-Unsubscribe link to mail apps", () => {
    expect(unsubscribeHeaders("t".repeat(43))["List-Unsubscribe"]).toMatch(/^<https?:\/\/.+\/unsubscribe\/t{43}>/);
  });
});
