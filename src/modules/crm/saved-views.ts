import { InvoiceStatus, LeadStatus, Prisma, type Role, type SavedViewModule } from "@prisma/client";
import { z } from "zod";
import { hasPermission } from "@/lib/permissions.js";
import { prisma } from "@/lib/prisma.js";
import { AppError } from "@/utils/appError.js";

/**
 * F-059 / T-093: personal saved views for the lead and invoice lists. A view stores the list's
 * filters and the columns the person hid. Filters and column keys are whitelisted per list, so a
 * view can only hold values that list page already accepts. Views are private to their creator.
 */

export const MAX_VIEWS_PER_LIST = 50;

export const LEAD_VIEW_COLUMNS = ["country", "source", "stage", "score", "value", "owner", "followUp"] as const;
export const INVOICE_VIEW_COLUMNS = ["company", "total", "status", "issue", "due"] as const;

const text = (max: number) => z.string().trim().max(max);

function hiddenColumns<T extends readonly [string, ...string[]]>(keys: T) {
  return z
    .object({
      hidden: z
        .array(z.enum(keys, { message: `Unknown column. Allowed: ${keys.join(", ")}` }))
        .max(keys.length)
        .refine((list) => new Set(list).size === list.length, "A column is listed twice"),
    })
    .strict();
}

const viewName = z.string().trim().min(1, "Name the view").max(60, "Use 60 characters or fewer");

const leadsView = z
  .object({
    name: viewName,
    module: z.literal("leads"),
    filters: z
      .object({
        q: text(200).optional(),
        stage: z.nativeEnum(LeadStatus).optional(),
        source: text(100).optional(),
        tag: text(64).optional(),
        sort: z.enum(["-updatedAt", "-score"]).optional(),
      })
      .strict(),
    columns: hiddenColumns(LEAD_VIEW_COLUMNS),
  })
  .strict();

const invoicesView = z
  .object({
    name: viewName,
    module: z.literal("invoices"),
    filters: z
      .object({
        q: text(200).optional(),
        status: z.nativeEnum(InvoiceStatus).optional(),
      })
      .strict(),
    columns: hiddenColumns(INVOICE_VIEW_COLUMNS),
  })
  .strict();

export const createSavedViewSchema = z.discriminatedUnion("module", [leadsView, invoicesView]);
export const listSavedViewsQuerySchema = z.object({ module: z.enum(["leads", "invoices"]) });

export type ViewModule = "leads" | "invoices";
type CreateSavedView = z.infer<typeof createSavedViewSchema>;

const TO_DB: Record<ViewModule, SavedViewModule> = { leads: "LEADS", invoices: "INVOICES" };
const FROM_DB: Record<SavedViewModule, ViewModule> = { LEADS: "leads", INVOICES: "invoices" };

/** Same read rule as each list page: no view menu for a list the role cannot open. */
export function canUseViews(role: Role, module: ViewModule) {
  if (module === "leads") return hasPermission(role, "leads:read");
  return hasPermission(role, "invoices:read") || hasPermission(role, "finance:read");
}

function assertCanUse(role: Role, module: ViewModule) {
  if (!canUseViews(role, module)) throw new AppError("Insufficient permissions", 403, "FORBIDDEN");
}

type Row = { id: string; module: SavedViewModule; name: string; filters: Prisma.JsonValue; columns: Prisma.JsonValue; updatedAt: Date };

/** Drop anything a stored view holds that the whitelist no longer allows, rather than failing the menu. */
function present(row: Row) {
  const module = FROM_DB[row.module];
  const parsed = createSavedViewSchema.safeParse({ name: row.name, module, filters: row.filters, columns: row.columns });
  return {
    id: row.id,
    module,
    name: row.name,
    filters: parsed.success ? parsed.data.filters : {},
    columns: parsed.success ? parsed.data.columns : { hidden: [] },
    updatedAt: row.updatedAt.toISOString(),
  };
}

const select = { id: true, module: true, name: true, filters: true, columns: true, updatedAt: true } as const;

export async function listSavedViews(module: ViewModule, viewer: { userId: string; role: Role }) {
  assertCanUse(viewer.role, module);
  const rows = await prisma.savedView.findMany({
    where: { userId: viewer.userId, module: TO_DB[module] },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select,
  });
  return { views: rows.map(present) };
}

/** Saving under a name the person already used for this list replaces that view. */
export async function saveView(input: CreateSavedView, viewer: { userId: string; role: Role }) {
  assertCanUse(viewer.role, input.module);
  const module = TO_DB[input.module];
  const key = { userId_module_name: { userId: viewer.userId, module, name: input.name } };
  const existing = await prisma.savedView.findUnique({ where: key, select: { id: true } });
  if (!existing) {
    const count = await prisma.savedView.count({ where: { userId: viewer.userId, module } });
    if (count >= MAX_VIEWS_PER_LIST) {
      throw new AppError(`You can keep up to ${MAX_VIEWS_PER_LIST} views per list. Delete one first.`, 400, "VALIDATION_ERROR");
    }
  }
  const data = {
    filters: input.filters as Prisma.InputJsonValue,
    columns: input.columns as Prisma.InputJsonValue,
  };
  const row = await prisma.savedView.upsert({
    where: key,
    create: { userId: viewer.userId, module, name: input.name, ...data },
    update: data,
    select,
  });
  return { view: present(row), replaced: Boolean(existing) };
}

export async function deleteSavedView(id: string, userId: string) {
  const { count } = await prisma.savedView.deleteMany({ where: { id, userId } });
  if (!count) throw new AppError("Saved view not found", 404, "NOT_FOUND");
  return { id };
}
