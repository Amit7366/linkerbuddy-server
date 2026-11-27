import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  const tx = { article: { findUnique: vi.fn(), update: vi.fn(), create: vi.fn(), delete: vi.fn() } };
  return {
    tx,
    findMany: vi.fn(),
    findFirst: vi.fn(),
    count: vi.fn(),
    userFindMany: vi.fn(),
    recordAudit: vi.fn(),
  };
});

vi.mock("@/lib/prisma.js", () => ({
  prisma: {
    $transaction: vi.fn(async (fn: (client: typeof m.tx) => unknown) => fn(m.tx)),
    article: { findMany: m.findMany, findFirst: m.findFirst, count: m.count },
    user: { findMany: m.userFindMany },
  },
}));
vi.mock("@/lib/audit.js", () => ({ recordAudit: m.recordAudit }));

import { articleVisibility, excerptOf, getArticle, listArticles, listArticlesQuerySchema, updateArticle } from "./articles.js";

const staff = { userId: "u1", role: "STAFF" as const };
const admin = { userId: "a1", role: "ADMIN" as const };
const boss = { userId: "s1", role: "SUPER_ADMIN" as const };
const actor = { actorId: "a1", ip: "127.0.0.1" };

const row = (over: Record<string, unknown> = {}) => ({
  id: "art1",
  title: "Sending invoice reminders",
  body: "Open the invoice.\n\nClick Send reminder.",
  published: true,
  publishedAt: new Date("2026-11-20T00:00:00Z"),
  createdById: "a1",
  updatedById: "a1",
  createdAt: new Date("2026-11-20T00:00:00Z"),
  updatedAt: new Date("2026-11-21T00:00:00Z"),
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  m.userFindMany.mockResolvedValue([{ id: "a1", name: "Ada Admin", email: "a@x.test" }]);
  m.findMany.mockResolvedValue([]);
  m.count.mockResolvedValue(0);
});

describe("draft visibility", () => {
  it("shows staff published articles only, even when they ask for drafts", () => {
    expect(articleVisibility(staff)).toEqual({ published: true });
    expect(articleVisibility(staff, "draft")).toEqual({ published: true });
  });

  it("lets admins and super admins see drafts and filter by status", () => {
    expect(articleVisibility(admin)).toEqual({});
    expect(articleVisibility(boss, "draft")).toEqual({ published: false });
    expect(articleVisibility(admin, "published")).toEqual({ published: true });
  });

  it("answers a staff request for a draft id with the same 404 as a missing article", async () => {
    m.findFirst.mockResolvedValue(null);
    await expect(getArticle("draft1", staff)).rejects.toMatchObject({ statusCode: 404, message: "Article not found" });
    expect(m.findFirst).toHaveBeenCalledWith({ where: { id: "draft1", published: true } });

    m.findFirst.mockResolvedValue(row({ id: "draft1", published: false, publishedAt: null }));
    await expect(getArticle("draft1", admin)).resolves.toMatchObject({ id: "draft1", published: false, updatedBy: "Ada Admin" });
    expect(m.findFirst).toHaveBeenLastCalledWith({ where: { id: "draft1" } });
  });
});

describe("search", () => {
  it("matches published titles case-insensitively for staff", async () => {
    m.findMany.mockResolvedValue([row()]);
    m.count.mockResolvedValue(1);
    const result = await listArticles(listArticlesQuerySchema.parse({ q: " INVOICE ", status: "draft" }), staff);
    const where = { published: true, title: { contains: "INVOICE", mode: "insensitive" } };
    expect(m.findMany).toHaveBeenCalledWith(expect.objectContaining({ where }));
    expect(m.count).toHaveBeenCalledWith({ where });
    expect(result).toMatchObject({ total: 1, items: [{ title: "Sending invoice reminders", excerpt: "Open the invoice. Click Send reminder." }] });
    expect(result.items[0]).not.toHaveProperty("body");
  });

  it("keeps excerpts short", () => {
    const excerpt = excerptOf("word ".repeat(100));
    expect(excerpt.length).toBeLessThanOrEqual(180);
    expect(excerpt.endsWith("…")).toBe(true);
  });
});

describe("publishing", () => {
  it("stamps publishedAt when a draft goes live and audits it as a publish", async () => {
    m.tx.article.findUnique.mockResolvedValue({ title: "Draft", published: false });
    m.tx.article.update.mockResolvedValue({ title: "Draft", published: true });
    m.findFirst.mockResolvedValue(row());
    await updateArticle("art1", { published: true }, actor, admin);
    expect(m.tx.article.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { published: true, updatedById: "a1", publishedAt: expect.any(Date) } }),
    );
    expect(m.recordAudit).toHaveBeenCalledWith(m.tx, expect.objectContaining({ action: "article.publish" }));
  });

  it("keeps publishedAt on a plain edit", async () => {
    m.tx.article.findUnique.mockResolvedValue({ title: "Live", published: true });
    m.tx.article.update.mockResolvedValue({ title: "Live, edited", published: true });
    m.findFirst.mockResolvedValue(row());
    await updateArticle("art1", { title: "Live, edited" }, actor, admin);
    expect(m.tx.article.update.mock.calls[0]![0].data).not.toHaveProperty("publishedAt");
    expect(m.recordAudit).toHaveBeenCalledWith(m.tx, expect.objectContaining({ action: "article.update" }));
  });
});
