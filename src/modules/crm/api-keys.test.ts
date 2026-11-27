import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  const tx = {
    apiKey: { create: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn() },
    lead: { create: vi.fn() },
    crmActivity: { create: vi.fn() },
  };
  return {
    tx,
    apiKeyFindUnique: vi.fn(),
    apiKeyCount: vi.fn(),
    leadCount: vi.fn(),
    recordAudit: vi.fn(),
    claimRoundRobinOwner: vi.fn(),
    saveCustomFields: vi.fn(),
  };
});

vi.mock("@/lib/prisma.js", () => ({
  prisma: {
    $transaction: vi.fn(async (fn: (client: typeof m.tx) => unknown) => fn(m.tx)),
    apiKey: { findUnique: m.apiKeyFindUnique, count: m.apiKeyCount },
    lead: { count: m.leadCount },
  },
}));
vi.mock("@/lib/audit.js", () => ({ recordAudit: m.recordAudit }));
vi.mock("@/lib/assignment.js", () => ({ claimRoundRobinOwner: m.claimRoundRobinOwner }));
vi.mock("./custom-fields.js", () => ({ saveCustomFields: m.saveCustomFields }));

import {
  MAX_ACTIVE_KEYS,
  apiLeadSchema,
  authenticateApiKey,
  createLeadWithApiKey,
  generateApiKey,
  hashApiKey,
  issueApiKey,
  looksLikeApiKey,
  revokeApiKey,
} from "./api-keys.js";

const actor = { actorId: "boss", ip: "127.0.0.1" };
const keyRow = {
  id: "k1",
  name: "Website form",
  prefix: "lb_live_Ab12",
  lastUsedAt: null,
  revokedAt: null,
  createdAt: new Date("2026-11-27T00:00:00Z"),
  createdBy: { name: "Boss", email: "boss@example.test" },
  revokedBy: null,
};

describe("key format", () => {
  it("issues lb_live_ keys with 256 random bits and keeps only a hash and a short prefix", () => {
    const a = generateApiKey();
    const b = generateApiKey();
    expect(a.raw).toMatch(/^lb_live_[A-Za-z0-9_-]{43}$/);
    expect(a.raw).not.toBe(b.raw);
    expect(a.prefix).toBe(a.raw.slice(0, 12));
    expect(a.keyHash).toBe(hashApiKey(a.raw));
    expect(a.keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.keyHash).not.toContain(a.raw.slice(8));
    expect(looksLikeApiKey(a.raw)).toBe(true);
    expect(looksLikeApiKey(`${a.raw}x`)).toBe(false);
    expect(looksLikeApiKey("lb_test_" + a.raw.slice(8))).toBe(false);
  });
});

describe("issue and revoke", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns the raw key once and stores only its hash", async () => {
    m.apiKeyCount.mockResolvedValue(0);
    m.tx.apiKey.create.mockResolvedValue(keyRow);
    const result = await issueApiKey({ name: "Website form" }, actor);
    const data = m.tx.apiKey.create.mock.calls[0]![0].data;
    expect(result.secret).toMatch(/^lb_live_/);
    expect(data.keyHash).toBe(hashApiKey(result.secret));
    expect(JSON.stringify(data)).not.toContain(result.secret);
    expect(JSON.stringify(m.recordAudit.mock.calls)).not.toContain(result.secret);
    expect(result.key).not.toHaveProperty("keyHash");
  });

  it("caps the number of active keys", async () => {
    m.apiKeyCount.mockResolvedValue(MAX_ACTIVE_KEYS);
    await expect(issueApiKey({ name: "One more" }, actor)).rejects.toMatchObject({ statusCode: 400 });
    expect(m.tx.apiKey.create).not.toHaveBeenCalled();
  });

  it("revokes an active key once and refuses a second revoke", async () => {
    m.tx.apiKey.updateMany.mockResolvedValueOnce({ count: 1 });
    m.tx.apiKey.findUniqueOrThrow.mockResolvedValue({ ...keyRow, revokedAt: new Date() });
    await expect(revokeApiKey("k1", actor)).resolves.toMatchObject({ key: { status: "revoked" } });
    expect(m.tx.apiKey.updateMany).toHaveBeenCalledWith({
      where: { id: "k1", revokedAt: null },
      data: { revokedAt: expect.any(Date), revokedById: "boss" },
    });

    m.tx.apiKey.updateMany.mockResolvedValueOnce({ count: 0 });
    m.tx.apiKey.findUnique.mockResolvedValueOnce({ id: "k1" });
    await expect(revokeApiKey("k1", actor)).rejects.toMatchObject({ statusCode: 409 });
  });
});

describe("authenticating a key", () => {
  beforeEach(() => vi.clearAllMocks());
  const { raw } = generateApiKey();

  it("accepts an active key, looked up by hash", async () => {
    m.apiKeyFindUnique.mockResolvedValue({ id: "k1", name: "Website form", prefix: raw.slice(0, 12), revokedAt: null });
    await expect(authenticateApiKey(raw)).resolves.toMatchObject({ id: "k1" });
    expect(m.apiKeyFindUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { keyHash: hashApiKey(raw) } }));
  });

  it("rejects a revoked key, an unknown key, and a malformed one with the same 401", async () => {
    m.apiKeyFindUnique.mockResolvedValueOnce({ id: "k1", name: "x", prefix: "p", revokedAt: new Date() });
    await expect(authenticateApiKey(raw)).rejects.toMatchObject({ statusCode: 401, message: "Invalid or revoked API key" });
    m.apiKeyFindUnique.mockResolvedValueOnce(null);
    await expect(authenticateApiKey(raw)).rejects.toMatchObject({ statusCode: 401, message: "Invalid or revoked API key" });
    await expect(authenticateApiKey("lb_live_short")).rejects.toMatchObject({ statusCode: 401 });
    expect(m.apiKeyFindUnique).toHaveBeenCalledTimes(2);
  });
});

describe("lead create with a key", () => {
  beforeEach(() => vi.clearAllMocks());

  it("accepts only integration fields", () => {
    expect(apiLeadSchema.safeParse({ contact: "Jane", email: "jane@example.test" }).success).toBe(true);
    expect(apiLeadSchema.safeParse({ contact: "Jane", email: "jane@example.test", ownerId: "u1" }).success).toBe(false);
    expect(apiLeadSchema.safeParse({ contact: "Jane", email: "not-an-email" }).success).toBe(false);
  });

  it("creates the lead even for a known email, assigns by rule, and records the key", async () => {
    m.leadCount.mockResolvedValue(2);
    m.claimRoundRobinOwner.mockResolvedValue("u7");
    m.tx.lead.create.mockResolvedValue({
      id: "l1",
      name: "Jane",
      email: "jane@example.test",
      source: "API",
      status: "NEW",
      ownerId: "u7",
      createdAt: new Date("2026-11-27T00:00:00Z"),
    });
    const key = { id: "k1", name: "Website form", prefix: "lb_live_Ab12" };
    const result = await createLeadWithApiKey({ contact: " Jane ", email: "Jane@Example.test" }, key, "1.2.3.4");

    expect(m.tx.lead.create.mock.calls[0]![0].data).toMatchObject({
      name: "Jane",
      email: "jane@example.test",
      source: "API",
      ownerId: "u7",
    });
    expect(result).toMatchObject({ id: "l1", duplicates: 2, ownerAssigned: true });
    expect(m.tx.apiKey.update).toHaveBeenCalledWith({ where: { id: "k1" }, data: { lastUsedAt: expect.any(Date) } });
    expect(m.recordAudit).toHaveBeenCalledWith(
      m.tx,
      expect.objectContaining({ action: "lead.create.api", actorId: null, after: expect.objectContaining({ apiKeyId: "k1" }) }),
    );
  });
});
