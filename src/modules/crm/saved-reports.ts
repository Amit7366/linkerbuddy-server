import { InvoiceStatus, LeadStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { recordAudit } from "@/lib/audit.js";
import { toCsv } from "@/lib/csv.js";
import { prisma } from "@/lib/prisma.js";
import { STAFF_TIMEZONE } from "@/modules/calls/calls.constants.js";
import { AppError } from "@/utils/appError.js";
import { reportCreatedAt } from "./crm-reports.js";
import { STAGE_LABEL, type AccessScope } from "./crm.records.js";

/**
 * Saved custom reports (F-056). A definition picks one data source, one or two group-by fields,
 * and optional filters, all from the fixed whitelist below. Nothing a user sends becomes SQL:
 * each whitelisted field maps to a hard-coded SQL fragment, and filter values are bound as
 * parameters. A definition that names anything else fails validation with a 400.
 *
 * V1 is creator-only: users list, run, and delete only their own saved reports.
 */

type Actor = { actorId?: string | null; ip?: string | null };

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a YYYY-MM-DD date");
const range = z
  .object({ from: day.optional(), to: day.optional() })
  .strict()
  .refine((value) => !value.from || !value.to || value.from <= value.to, {
    message: "The start date must be on or before the end date",
  })
  .default({});

export const LEAD_GROUP_FIELDS = ["source", "stage", "owner", "month"] as const;
export const INVOICE_GROUP_FIELDS = ["status", "month"] as const;

function groupBy<T extends readonly [string, ...string[]]>(fields: T) {
  return z
    .array(z.enum(fields, { message: `Unknown group-by field. Allowed: ${fields.join(", ")}` }))
    .min(1, "Pick at least one group-by field")
    .max(2, "Group by at most two fields")
    .refine((value) => new Set(value).size === value.length, { message: "A group-by field can be used once" });
}

const leadDefinition = z
  .object({
    source: z.literal("leads"),
    groupBy: groupBy(LEAD_GROUP_FIELDS),
    range,
    filters: z
      .object({
        stage: z.array(z.nativeEnum(LeadStatus)).max(10).optional(),
        source: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
        ownerId: z.array(z.string().trim().min(1).max(40)).max(50).optional(),
      })
      .strict()
      .default({}),
  })
  .strict();

const invoiceDefinition = z
  .object({
    source: z.literal("invoices"),
    groupBy: groupBy(INVOICE_GROUP_FIELDS),
    range,
    filters: z
      .object({ status: z.array(z.nativeEnum(InvoiceStatus)).max(10).optional() })
      .strict()
      .default({}),
  })
  .strict();

export const reportDefinitionSchema = z.discriminatedUnion("source", [leadDefinition, invoiceDefinition], {
  errorMap: (issue, ctx) =>
    issue.code === "invalid_union_discriminator"
      ? { message: "Unknown report source. Allowed: leads, invoices" }
      : { message: ctx.defaultError },
});

export type ReportDefinition = z.infer<typeof reportDefinitionSchema>;

export const createSavedReportSchema = z
  .object({
    name: z.string().trim().min(1, "Name is required").max(120, "Name can be at most 120 characters"),
    definition: reportDefinitionSchema,
  })
  .strict();

export type CreateSavedReportInput = z.infer<typeof createSavedReportSchema>;

export const runReportSchema = z.object({ definition: reportDefinitionSchema }).strict();

export const updateSavedReportScheduleSchema = z
  .object({ schedule: z.enum(["WEEKLY"]).nullable() })
  .strict();

/** Staff-timezone month of a timestamp column stored as UTC, e.g. "2026-11". */
function zonedMonth(column: string) {
  return Prisma.raw(`to_char(("${column}" AT TIME ZONE 'UTC') AT TIME ZONE '${STAFF_TIMEZONE}', 'YYYY-MM')`);
}

/** The only SQL each group-by field can produce. */
const LEAD_COLUMNS: Record<(typeof LEAD_GROUP_FIELDS)[number], Prisma.Sql> = {
  source: Prisma.raw(`"source"`),
  stage: Prisma.raw(`"status"::text`),
  owner: Prisma.raw(`"ownerId"`),
  month: zonedMonth("createdAt"),
};

const INVOICE_COLUMNS: Record<(typeof INVOICE_GROUP_FIELDS)[number], Prisma.Sql> = {
  status: Prisma.raw(`"status"::text`),
  // issueDate is a calendar date, so it needs no timezone shift.
  month: Prisma.raw(`to_char("issueDate", 'YYYY-MM')`),
};

export type ReportResult = {
  definition: ReportDefinition;
  columns: string[];
  measures: { key: "count" | "value"; label: string }[];
  rows: { keys: (string | null)[]; labels: string[]; count: number; value: number }[];
  totals: { count: number; value: number };
};

type RawRow = { k0: string | null; k1: string | null; count: bigint | number; value: bigint | number | string | null };

function asNumber(value: bigint | number | string | null) {
  return value === null ? 0 : Number(value);
}

function andAll(parts: Prisma.Sql[]) {
  return parts.length ? Prisma.sql`WHERE ${Prisma.join(parts, " AND ")}` : Prisma.empty;
}

const COLUMN_LABEL: Record<string, string> = {
  source: "Lead source",
  stage: "Stage",
  owner: "Owner",
  month: "Month",
  status: "Invoice status",
};

/**
 * Run a validated definition. Staff (anything but "all" scope) see only leads they own; the
 * routes keep saved reports to admins in V1, so this is a second fence, not the main one.
 */
export async function runReportDefinition(definition: ReportDefinition, access?: AccessScope): Promise<ReportResult> {
  const fields = definition.groupBy;
  let rows: RawRow[];
  let columns: Prisma.Sql[];

  if (definition.source === "leads") {
    columns = definition.groupBy.map((field) => LEAD_COLUMNS[field]);
    const where: Prisma.Sql[] = [];
    const createdAt = reportCreatedAt(definition.range);
    if (createdAt?.gte) where.push(Prisma.sql`"createdAt" >= ${createdAt.gte}`);
    if (createdAt?.lt) where.push(Prisma.sql`"createdAt" < ${createdAt.lt}`);
    const { stage, source, ownerId } = definition.filters;
    if (stage?.length) where.push(Prisma.sql`"status"::text IN (${Prisma.join(stage)})`);
    if (source?.length) where.push(Prisma.sql`"source" IN (${Prisma.join(source)})`);
    if (ownerId?.length) where.push(Prisma.sql`"ownerId" IN (${Prisma.join(ownerId)})`);
    if (access && access.scope !== "all") where.push(Prisma.sql`"ownerId" = ${access.userId}`);
    rows = await prisma.$queryRaw<RawRow[]>`
      SELECT ${columns[0]} AS k0, ${columns[1] ?? Prisma.sql`NULL::text`} AS k1,
             COUNT(*) AS count, COALESCE(SUM("dealValue"), 0) AS value
      FROM "Lead" ${andAll(where)}
      GROUP BY 1, 2 ORDER BY 1, 2`;
  } else {
    if (access && access.scope !== "all") {
      throw new AppError("You do not have permission to report on invoices", 403, "FORBIDDEN");
    }
    columns = definition.groupBy.map((field) => INVOICE_COLUMNS[field]);
    const where: Prisma.Sql[] = [];
    if (definition.range.from) where.push(Prisma.sql`"issueDate" >= ${definition.range.from}::date`);
    if (definition.range.to) where.push(Prisma.sql`"issueDate" <= ${definition.range.to}::date`);
    const { status } = definition.filters;
    if (status?.length) where.push(Prisma.sql`"status"::text IN (${Prisma.join(status)})`);
    rows = await prisma.$queryRaw<RawRow[]>`
      SELECT ${columns[0]} AS k0, ${columns[1] ?? Prisma.sql`NULL::text`} AS k1,
             COUNT(*) AS count, COALESCE(SUM("totalCents"), 0) AS value
      FROM "Invoice" ${andAll(where)}
      GROUP BY 1, 2 ORDER BY 1, 2`;
  }

  // Owner ids become names for display; everything else is shown as stored.
  const ownerIndex = fields.indexOf("owner" as never);
  const ownerIds = ownerIndex < 0 ? [] : [...new Set(rows.map((row) => (ownerIndex ? row.k1 : row.k0)).filter(Boolean))];
  const owners = ownerIds.length
    ? await prisma.user.findMany({ where: { id: { in: ownerIds as string[] } }, select: { id: true, name: true, email: true } })
    : [];
  const ownerName = new Map(owners.map((user) => [user.id, user.name?.trim() || user.email]));

  const label = (field: string, value: string | null) => {
    if (field === "owner") return value ? (ownerName.get(value) ?? "Former user") : "Unassigned";
    if (value === null) return "None";
    if (field === "stage") return STAGE_LABEL[value as LeadStatus] ?? value;
    if (field === "status") return value.charAt(0) + value.slice(1).toLowerCase().replace(/_/g, " ");
    return value;
  };

  // Invoices are summed in cents; report them in whole currency units like the lead deal value.
  const scale = definition.source === "invoices" ? 100 : 1;
  const result = rows.map((row) => {
    const keys = fields.length === 2 ? [row.k0, row.k1] : [row.k0];
    return {
      keys,
      labels: keys.map((key, index) => label(fields[index]!, key)),
      count: asNumber(row.count),
      value: Math.round(asNumber(row.value) / scale),
    };
  });

  return {
    definition,
    columns: fields.map((field) => COLUMN_LABEL[field]!),
    measures: [
      { key: "count", label: definition.source === "leads" ? "Leads" : "Invoices" },
      { key: "value", label: definition.source === "leads" ? "Deal value" : "Invoice total" },
    ],
    rows: result,
    totals: {
      count: result.reduce((sum, row) => sum + row.count, 0),
      value: result.reduce((sum, row) => sum + row.value, 0),
    },
  };
}

export type SavedReportView = {
  id: string;
  name: string;
  definition: ReportDefinition | null;
  /** Set when a stored definition no longer validates; such a report cannot run. */
  invalid: string | null;
  /** WEEKLY emails the CSV to the creator each Monday (staff timezone). */
  schedule: "WEEKLY" | null;
  lastSentAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type SavedRow = {
  id: string;
  name: string;
  definition: Prisma.JsonValue;
  schedule?: "WEEKLY" | null;
  deliveries?: { sentAt: Date }[];
  createdAt: Date;
  updatedAt: Date;
};

const lastDelivery = { deliveries: { orderBy: { sentAt: "desc" as const }, take: 1, select: { sentAt: true } } };

function present(row: SavedRow): SavedReportView {
  const parsed = reportDefinitionSchema.safeParse(row.definition);
  return {
    id: row.id,
    name: row.name,
    definition: parsed.success ? parsed.data : null,
    invalid: parsed.success ? null : parsed.error.issues.map((issue) => issue.message).join(", "),
    schedule: row.schedule ?? null,
    lastSentAt: row.deliveries?.[0]?.sentAt.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listSavedReports(userId: string) {
  const rows = await prisma.savedReport.findMany({
    where: { userId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 100,
    include: lastDelivery,
  });
  return { items: rows.map(present) };
}

export async function createSavedReport(input: CreateSavedReportInput, actor: Actor & { actorId: string }) {
  return prisma.$transaction(async (tx) => {
    const row = await tx.savedReport.create({
      data: { userId: actor.actorId, name: input.name, definition: input.definition as unknown as Prisma.InputJsonValue },
    });
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "savedReport.create",
      entityType: "SavedReport",
      entityId: row.id,
      after: { name: input.name, definition: input.definition as unknown as Prisma.InputJsonValue },
    });
    return present(row);
  });
}

async function ownReport(id: string, userId: string) {
  const row = await prisma.savedReport.findFirst({ where: { id, userId }, include: lastDelivery });
  // Someone else's report is "not found", so ids cannot be probed.
  if (!row) throw new AppError("Saved report not found", 404, "NOT_FOUND");
  return row;
}

export async function runSavedReport(id: string, userId: string, access?: AccessScope) {
  const report = present(await ownReport(id, userId));
  if (!report.definition) {
    throw new AppError(`This saved report is no longer valid (${report.invalid}). Save it again.`, 400, "VALIDATION_ERROR");
  }
  return { report, result: await runReportDefinition(report.definition, access) };
}

export async function deleteSavedReport(id: string, actor: Actor & { actorId: string }) {
  const row = await ownReport(id, actor.actorId);
  await prisma.$transaction(async (tx) => {
    await tx.savedReport.delete({ where: { id } });
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "savedReport.delete",
      entityType: "SavedReport",
      entityId: id,
      before: { name: row.name, definition: row.definition as Prisma.InputJsonValue },
    });
  });
  return { id };
}

export async function updateSavedReportSchedule(
  id: string,
  schedule: "WEEKLY" | null,
  actor: Actor & { actorId: string },
): Promise<SavedReportView> {
  const existing = await ownReport(id, actor.actorId);
  if (schedule && !present(existing).definition) {
    throw new AppError("This saved report is no longer valid. Save it again before scheduling it.", 400, "VALIDATION_ERROR");
  }
  return prisma.$transaction(async (tx) => {
    const row = await tx.savedReport.update({ where: { id }, data: { schedule }, include: lastDelivery });
    await recordAudit(tx, {
      actorId: actor.actorId,
      ip: actor.ip,
      action: "savedReport.schedule",
      entityType: "SavedReport",
      entityId: id,
      before: { schedule: existing.schedule ?? null },
      after: { schedule },
    });
    return present(row);
  });
}

/** CSV of a report result: the definition's range, then the grouped rows and a total. */
export function reportResultCsv(name: string, result: ReportResult) {
  const { from, to } = result.definition.range;
  const header = [...result.columns, ...result.measures.map((measure) => measure.label)];
  return toCsv([
    ["Report", name],
    ["Data", result.definition.source],
    ["From", from ?? "all time"],
    ["To", to ?? "today"],
    ["Time zone", STAFF_TIMEZONE],
    [],
    header,
    ...result.rows.map((row) => [...row.labels, row.count, row.value]),
    ["Total", ...result.columns.slice(1).map(() => ""), result.totals.count, result.totals.value],
  ]);
}
