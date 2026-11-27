import type { Prisma, Role } from "@prisma/client";
import { z } from "zod";
import { recordAudit } from "@/lib/audit.js";
import { hasPermission } from "@/lib/permissions.js";
import { prisma } from "@/lib/prisma.js";
import { AppError } from "@/utils/appError.js";

/**
 * F-064 / T-101: internal knowledge-base articles.
 *
 * - Everyone with CRM access reads published articles. Drafts exist only for people with
 *   `articles:write` (admin and super admin): staff get no draft in a list and a 404 for its id,
 *   so they cannot tell a draft from a missing article.
 * - Search matches the title, case-insensitively.
 * - `body` is plain text; the client shows it as text, never as HTML.
 */

export const ARTICLE_TITLE_MAX = 200;
export const ARTICLE_BODY_MAX = 50_000;

const title = z.string().trim().min(1, "Add a title").max(ARTICLE_TITLE_MAX, `Use ${ARTICLE_TITLE_MAX} characters or fewer`);
const body = z.string().trim().min(1, "Write the article").max(ARTICLE_BODY_MAX, "The article is too long");

export const createArticleSchema = z.object({ title, body, published: z.boolean().default(false) }).strict();
export const updateArticleSchema = z
  .object({ title: title.optional(), body: body.optional(), published: z.boolean().optional() })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "Nothing to update");

export const listArticlesQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  /** Writers only; ignored for readers, who always get published articles. */
  status: z.enum(["published", "draft"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

type Viewer = { userId: string; role: Role };
type Actor = { actorId: string | null; ip?: string | null };

export const canWriteArticles = (role: Role) => hasPermission(role, "articles:write");

/** What the viewer may see: readers never see a draft. */
export function articleVisibility(viewer: Viewer, status?: "published" | "draft"): Prisma.ArticleWhereInput {
  if (!canWriteArticles(viewer.role)) return { published: true };
  if (status === "published") return { published: true };
  if (status === "draft") return { published: false };
  return {};
}

const EXCERPT_LENGTH = 180;

export function excerptOf(text: string) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > EXCERPT_LENGTH ? `${flat.slice(0, EXCERPT_LENGTH - 1).trimEnd()}…` : flat;
}

type ArticleRow = {
  id: string;
  title: string;
  body: string;
  published: boolean;
  publishedAt: Date | null;
  createdById: string | null;
  updatedById: string | null;
  createdAt: Date;
  updatedAt: Date;
};

async function namesFor(ids: Array<string | null>) {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (!unique.length) return new Map<string, string>();
  const users = await prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true, email: true } });
  return new Map(users.map((user) => [user.id, user.name?.trim() || user.email]));
}

function present(row: ArticleRow, names: Map<string, string>) {
  return {
    id: row.id,
    title: row.title,
    published: row.published,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    createdBy: row.createdById ? (names.get(row.createdById) ?? null) : null,
    updatedBy: row.updatedById ? (names.get(row.updatedById) ?? null) : null,
  };
}

export async function listArticles(query: z.infer<typeof listArticlesQuerySchema>, viewer: Viewer) {
  const where: Prisma.ArticleWhereInput = {
    ...articleVisibility(viewer, query.status),
    ...(query.q ? { title: { contains: query.q, mode: "insensitive" } } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.article.findMany({
      where,
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.article.count({ where }),
  ]);
  const names = await namesFor(rows.flatMap((row) => [row.createdById, row.updatedById]));
  return {
    items: rows.map((row) => ({ ...present(row, names), excerpt: excerptOf(row.body) })),
    total,
    page: query.page,
    limit: query.limit,
  };
}

const notFound = () => new AppError("Article not found", 404, "NOT_FOUND");

export async function getArticle(id: string, viewer: Viewer) {
  const row = await prisma.article.findFirst({ where: { id, ...articleVisibility(viewer) } });
  if (!row) throw notFound();
  const names = await namesFor([row.createdById, row.updatedById]);
  return { ...present(row, names), body: row.body };
}

export async function createArticle(input: z.infer<typeof createArticleSchema>, actor: Actor, viewer: Viewer) {
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.article.create({
      data: {
        title: input.title,
        body: input.body,
        published: input.published,
        publishedAt: input.published ? new Date() : null,
        createdById: actor.actorId,
        updatedById: actor.actorId,
      },
    });
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "article.create",
      entityType: "Article",
      entityId: created.id,
      after: { title: created.title, published: created.published },
    });
    return created;
  });
  return getArticle(row.id, viewer);
}

export async function updateArticle(id: string, input: z.infer<typeof updateArticleSchema>, actor: Actor, viewer: Viewer) {
  await prisma.$transaction(async (tx) => {
    const before = await tx.article.findUnique({ where: { id }, select: { title: true, published: true } });
    if (!before) throw notFound();
    const publishing = input.published === true && !before.published;
    const after = await tx.article.update({
      where: { id },
      data: {
        ...input,
        updatedById: actor.actorId,
        // `publishedAt` is when it last went live; unpublishing keeps it for the record.
        ...(publishing ? { publishedAt: new Date() } : {}),
      },
      select: { title: true, published: true },
    });
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: input.published === undefined || input.published === before.published ? "article.update" : input.published ? "article.publish" : "article.unpublish",
      entityType: "Article",
      entityId: id,
      before,
      after,
    });
  });
  return getArticle(id, viewer);
}

export async function deleteArticle(id: string, actor: Actor) {
  await prisma.$transaction(async (tx) => {
    const before = await tx.article.findUnique({ where: { id }, select: { title: true, published: true } });
    if (!before) throw notFound();
    await tx.article.delete({ where: { id } });
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "article.delete",
      entityType: "Article",
      entityId: id,
      before,
    });
  });
  return { deleted: true };
}
