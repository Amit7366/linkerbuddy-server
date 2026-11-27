import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  findMany: vi.fn(),
  findUnique: vi.fn(),
  count: vi.fn(),
  upsert: vi.fn(),
  deleteMany: vi.fn(),
}));

vi.mock("@/lib/prisma.js", () => ({ prisma: { savedView: db } }));

import { createSavedViewSchema, deleteSavedView, listSavedViews, saveView, MAX_VIEWS_PER_LIST } from "./saved-views.js";

const admin = { userId: "boss", role: "ADMIN" as const };
const leadsView = {
  name: "Hot referrals",
  module: "leads",
  filters: { q: "acme", stage: "QUALIFIED", source: "referral", sort: "-score" },
  columns: { hidden: ["country", "score"] },
} as const;

function row(over: Record<string, unknown> = {}) {
  return {
    id: "v1",
    module: "LEADS",
    name: leadsView.name,
    filters: leadsView.filters,
    columns: leadsView.columns,
    updatedAt: new Date("2026-11-27T00:00:00Z"),
    ...over,
  };
}

describe("saved view whitelist", () => {
  it("accepts lead and invoice views", () => {
    expect(createSavedViewSchema.safeParse(leadsView).success).toBe(true);
    expect(
      createSavedViewSchema.safeParse({ name: "Overdue", module: "invoices", filters: { status: "OVERDUE" }, columns: { hidden: [] } })
        .success,
    ).toBe(true);
  });

  it.each([
    ["an unknown filter", { ...leadsView, filters: { ownerId: "x" } }],
    ["a bad stage", { ...leadsView, filters: { stage: "WON_BIG" } }],
    ["an invoice filter on leads", { ...leadsView, filters: { status: "PAID" } }],
    ["an unknown column", { ...leadsView, columns: { hidden: ["email"] } }],
    ["a column listed twice", { ...leadsView, columns: { hidden: ["score", "score"] } }],
    ["an unknown list", { ...leadsView, module: "users" }],
    ["an empty name", { ...leadsView, name: "  " }],
    ["an extra key", { ...leadsView, sql: "x" }],
  ])("rejects %s", (_label, body) => {
    expect(createSavedViewSchema.safeParse(body).success).toBe(false);
  });
});

describe("saved views", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.findUnique.mockResolvedValue(null);
    db.count.mockResolvedValue(0);
    db.upsert.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => row({ ...create, module: "LEADS" }));
  });

  it("reloads the exact filter and hidden columns that were saved", async () => {
    const parsed = createSavedViewSchema.parse(leadsView);
    const saved = await saveView(parsed, admin);
    db.findMany.mockResolvedValue([row({ filters: db.upsert.mock.calls[0]![0].create.filters, columns: db.upsert.mock.calls[0]![0].create.columns })]);
    const { views } = await listSavedViews("leads", admin);
    expect(views[0]).toMatchObject({ module: "leads", name: "Hot referrals", filters: leadsView.filters, columns: leadsView.columns });
    expect(saved.replaced).toBe(false);
    expect(db.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: "boss", module: "LEADS" } }));
  });

  it("replaces a view saved under the same name without counting it again", async () => {
    db.findUnique.mockResolvedValue({ id: "v1" });
    db.count.mockResolvedValue(MAX_VIEWS_PER_LIST);
    const result = await saveView(createSavedViewSchema.parse(leadsView), admin);
    expect(result.replaced).toBe(true);
    expect(db.count).not.toHaveBeenCalled();
  });

  it("caps views per list", async () => {
    db.count.mockResolvedValue(MAX_VIEWS_PER_LIST);
    await expect(saveView(createSavedViewSchema.parse(leadsView), admin)).rejects.toMatchObject({ statusCode: 400 });
    expect(db.upsert).not.toHaveBeenCalled();
  });

  it("keeps the menu working when a stored view no longer validates", async () => {
    db.findMany.mockResolvedValue([row({ filters: { stage: "GONE" } })]);
    const { views } = await listSavedViews("leads", admin);
    expect(views[0]).toMatchObject({ filters: {}, columns: { hidden: [] } });
  });

  it("refuses lists the role cannot open", async () => {
    await expect(listSavedViews("leads", { userId: "c", role: "CUSTOMER" })).rejects.toMatchObject({ statusCode: 403 });
    expect(db.findMany).not.toHaveBeenCalled();
  });

  it("only deletes the creator's own view", async () => {
    db.deleteMany.mockResolvedValue({ count: 0 });
    await expect(deleteSavedView("v1", "intruder")).rejects.toMatchObject({ statusCode: 404 });
    expect(db.deleteMany).toHaveBeenCalledWith({ where: { id: "v1", userId: "intruder" } });
  });
});
