import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  deliveryFindMany: vi.fn(),
  deliveryUpdateMany: vi.fn(),
  deliveryUpdate: vi.fn(),
  invoiceFindUnique: vi.fn(),
  leadFindUnique: vi.fn(),
}));

vi.mock("@/lib/prisma.js", () => ({
  prisma: {
    webhookDelivery: { findMany: m.deliveryFindMany, updateMany: m.deliveryUpdateMany, update: m.deliveryUpdate },
    invoice: { findUnique: m.invoiceFindUnique },
    lead: { findUnique: m.leadFindUnique },
  },
}));
vi.mock("@/lib/audit.js", () => ({ recordAudit: vi.fn() }));

import { MAX_ATTEMPTS, buildWebhookPayload, createWebhookSchema, dispatchWebhooks, generateWebhookSecret, signWebhook } from "./webhooks.js";

const created = new Date("2026-11-27T10:00:00Z");
const invoiceRow = {
  id: "inv1",
  number: "INV-0007",
  status: "PAID",
  currency: "usd",
  issueDate: new Date("2026-11-01T00:00:00Z"),
  dueDate: new Date("2026-11-15T00:00:00Z"),
  subtotalCents: 50_000,
  discountCents: 0,
  taxCents: 0,
  totalCents: 50_000,
  paidCents: 50_000,
  leadId: "l1",
  orderId: null,
  company: { id: "c1", name: "Acme" },
  contact: null,
  lines: [{ description: "Guest post", quantity: 1, unitPriceCents: 50_000, discountCents: 0, taxBps: 0, lineTotalCents: 50_000 }],
  payments: [{ paidAt: new Date("2026-11-20T08:00:00Z") }],
  // Columns the payload must never pass through, even if a query starts returning them.
  publisherCostCents: 20_000,
  marginCents: 30_000,
};

function delivery(over: Record<string, unknown> = {}) {
  return {
    id: "d1",
    event: "invoice.paid",
    entityId: "inv1",
    payload: null,
    status: "PENDING",
    attempts: 0,
    createdAt: created,
    endpoint: { url: "https://hooks.example.test/crm", secret: "whsec_test" },
    ...over,
  };
}

describe("signing", () => {
  it("signs `<t>.<body>` with HMAC-SHA256 so the receiver can recompute it", () => {
    const body = JSON.stringify({ hello: "world" });
    const header = signWebhook("whsec_abc", body, 1_800_000_000);
    const expected = createHmac("sha256", "whsec_abc").update(`1800000000.${body}`).digest("hex");
    expect(header).toBe(`t=1800000000,v1=${expected}`);
    expect(signWebhook("whsec_other", body, 1_800_000_000)).not.toBe(header);
  });

  it("issues whsec_ secrets with a short display prefix", () => {
    const { secret, secretPrefix } = generateWebhookSecret();
    expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(secretPrefix).toBe(secret.slice(0, 10));
  });

  it("accepts only the two events and a full URL", () => {
    expect(createWebhookSchema.safeParse({ url: "https://x.test/h", events: ["invoice.paid", "invoice.paid"] }).data?.events).toEqual([
      "invoice.paid",
    ]);
    expect(createWebhookSchema.safeParse({ url: "https://x.test/h", events: ["order.created"] }).success).toBe(false);
    expect(createWebhookSchema.safeParse({ url: "https://x.test/h", events: [] }).success).toBe(false);
    expect(createWebhookSchema.safeParse({ url: "not a url", events: ["lead.converted"] }).success).toBe(false);
  });
});

describe("payloads", () => {
  beforeEach(() => vi.clearAllMocks());

  it("sends client-facing invoice amounts and never publisher cost, rate, or margin", async () => {
    m.invoiceFindUnique.mockResolvedValue(invoiceRow);
    const payload = await buildWebhookPayload({ id: "d1", event: "invoice.paid", entityId: "inv1", createdAt: created });
    expect(payload).toMatchObject({
      id: "d1",
      type: "invoice.paid",
      data: { invoice: { number: "INV-0007", totalCents: 50_000, paidAt: "2026-11-20T08:00:00.000Z", dueDate: "2026-11-15" } },
    });
    const text = JSON.stringify(payload);
    expect(text).not.toMatch(/cost|margin|publisher|rate/i);
    // The query itself does not ask for marketplace listing data.
    const select = m.invoiceFindUnique.mock.calls[0]![0].select;
    expect(JSON.stringify(select)).not.toMatch(/listing|cost|margin|publisher/i);
  });

  it("describes a won lead without owner contact details", async () => {
    m.leadFindUnique.mockResolvedValue({
      id: "l1",
      name: "Jane",
      email: "jane@example.test",
      phone: null,
      company: "Acme",
      country: "US",
      source: "API",
      dealValue: 1500,
      wonReason: "Price",
      wonAt: created,
      companyId: "c1",
      contactId: "p1",
      owner: { id: "u1", name: "Ana" },
    });
    const payload = await buildWebhookPayload({ id: "d2", event: "lead.converted", entityId: "l1", createdAt: created });
    expect(payload?.data).toEqual({
      lead: expect.objectContaining({ contact: "Jane", value: 1500, wonAt: created.toISOString(), owner: { id: "u1", name: "Ana" } }),
    });
  });
});

describe("dispatch", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", fetchMock);
    m.invoiceFindUnique.mockResolvedValue(invoiceRow);
    m.deliveryUpdateMany.mockResolvedValue({ count: 1 });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("signs and sends, then stores the delivered status", async () => {
    m.deliveryFindMany.mockResolvedValue([delivery()]);
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    await expect(dispatchWebhooks()).resolves.toEqual({ sent: 1, failed: 0, skipped: 0 });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://hooks.example.test/crm");
    const { "X-Webhook-Signature": signature, "X-Webhook-Timestamp": t, "X-Webhook-Id": id } = init.headers;
    expect(id).toBe("d1");
    expect(signature).toBe(signWebhook("whsec_test", init.body, Number(t)));
    expect(init.redirect).toBe("manual");
    // The claim fixes the payload on the first attempt, so retries send the same data.
    expect(m.deliveryUpdateMany).toHaveBeenCalledWith({
      where: { id: "d1", status: "PENDING", attempts: 0 },
      data: expect.objectContaining({ status: "SENDING", attempts: { increment: 1 }, payload: init.body }),
    });
    expect(m.deliveryUpdate).toHaveBeenCalledWith({
      where: { id: "d1" },
      data: { status: "SUCCEEDED", lastStatusCode: 204, lastError: null, deliveredAt: expect.any(Date) },
    });
  });

  it("stores the failing status code, and a timeout as an error", async () => {
    m.deliveryFindMany.mockResolvedValue([delivery(), delivery({ id: "d2" })]);
    fetchMock
      .mockResolvedValueOnce(new Response("nope", { status: 500 }))
      .mockRejectedValueOnce(Object.assign(new Error("aborted"), { name: "TimeoutError" }));

    await expect(dispatchWebhooks()).resolves.toEqual({ sent: 0, failed: 2, skipped: 0 });
    expect(m.deliveryUpdate).toHaveBeenNthCalledWith(1, {
      where: { id: "d1" },
      data: { status: "FAILED", lastStatusCode: 500, lastError: "HTTP 500" },
    });
    expect(m.deliveryUpdate).toHaveBeenNthCalledWith(2, {
      where: { id: "d2" },
      data: { status: "FAILED", lastStatusCode: null, lastError: "No response within 10 s" },
    });
  });

  it("only the daily run retries, up to 3 times, resending the stored body byte for byte", async () => {
    m.deliveryFindMany.mockResolvedValue([]);
    await dispatchWebhooks();
    expect(m.deliveryFindMany.mock.calls[0]![0].where.OR).toEqual([{ status: "PENDING" }]);

    const now = new Date("2026-11-28T03:00:00Z");
    await dispatchWebhooks({ retries: true, now });
    expect(m.deliveryFindMany.mock.calls[1]![0].where.OR[1]).toEqual({
      status: "FAILED",
      attempts: { lt: MAX_ATTEMPTS },
      lastAttemptAt: { lt: new Date("2026-11-28T02:00:00Z") },
    });
    expect(MAX_ATTEMPTS).toBe(4);

    const stored = { id: "d1", type: "invoice.paid", createdAt: created.toISOString(), data: { invoice: { id: "inv1" } } };
    m.deliveryFindMany.mockResolvedValue([delivery({ status: "FAILED", attempts: 3, payload: JSON.stringify(stored) })]);
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    await dispatchWebhooks({ retries: true, now });
    expect(m.invoiceFindUnique).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls[0]![1].body).toBe(JSON.stringify(stored));
    expect(m.deliveryUpdateMany.mock.calls.at(-1)![0].data).not.toHaveProperty("payload");
  });

  it("skips a delivery another run already claimed", async () => {
    m.deliveryFindMany.mockResolvedValue([delivery()]);
    m.deliveryUpdateMany.mockResolvedValue({ count: 0 });
    await expect(dispatchWebhooks()).resolves.toEqual({ sent: 0, failed: 0, skipped: 1 });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
