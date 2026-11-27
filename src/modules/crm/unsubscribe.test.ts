import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  const tx = { emailSuppression: { findUnique: vi.fn(), create: vi.fn() } };
  return { tx, memberFindUnique: vi.fn(), suppressionFindUnique: vi.fn(), recordAudit: vi.fn() };
});

vi.mock("@/lib/prisma.js", () => ({
  prisma: {
    $transaction: vi.fn(async (fn: (client: typeof m.tx) => unknown) => fn(m.tx)),
    campaignMember: { findUnique: m.memberFindUnique },
    emailSuppression: { findUnique: m.suppressionFindUnique },
  },
}));
vi.mock("@/lib/audit.js", () => ({ recordAudit: m.recordAudit }));

import { hashUnsubscribeToken } from "./campaign-send.js";
import { maskEmail, unsubscribe, unsubscribeStatus } from "./unsubscribe.js";

const token = "A".repeat(43);

beforeEach(() => {
  vi.clearAllMocks();
  m.memberFindUnique.mockResolvedValue({ id: "m1", email: " Jane@Example.test ", campaignId: "c1" });
  m.tx.emailSuppression.findUnique.mockResolvedValue(null);
});

describe("unsubscribe link", () => {
  it("looks the link up by hash and shows a masked address", async () => {
    m.suppressionFindUnique.mockResolvedValue(null);
    await expect(unsubscribeStatus(token)).resolves.toEqual({ email: "j***@example.test", unsubscribed: false });
    expect(m.memberFindUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { unsubscribeTokenHash: hashUnsubscribeToken(token) } }));
  });

  it("adds the lowercased address to the suppression list once", async () => {
    await expect(unsubscribe(token, "1.2.3.4")).resolves.toEqual({ email: "j***@example.test", unsubscribed: true });
    expect(m.tx.emailSuppression.create).toHaveBeenCalledWith({
      data: { email: "jane@example.test", source: "UNSUBSCRIBE_LINK", campaignId: "c1" },
    });
    expect(m.recordAudit).toHaveBeenCalledWith(m.tx, expect.objectContaining({ action: "email.unsubscribe", actorId: null }));

    m.tx.emailSuppression.findUnique.mockResolvedValue({ id: "s1" });
    await expect(unsubscribe(token, null)).resolves.toMatchObject({ unsubscribed: true });
    expect(m.tx.emailSuppression.create).toHaveBeenCalledTimes(1);
  });

  it("refuses a malformed or unknown link with 404", async () => {
    await expect(unsubscribe("short", null)).rejects.toMatchObject({ statusCode: 404 });
    expect(m.memberFindUnique).not.toHaveBeenCalled();
    m.memberFindUnique.mockResolvedValue(null);
    await expect(unsubscribeStatus(token)).rejects.toMatchObject({ statusCode: 404 });
  });

  it("masks addresses", () => {
    expect(maskEmail("bob@x.test")).toBe("b***@x.test");
  });
});
