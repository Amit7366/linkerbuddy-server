import { Prisma, type CallStatus, type FulfillmentStage, type LeadStatus, type PaymentStatus, type Role } from "@prisma/client";
import { recordAudit } from "@/lib/audit.js";
import { allocateNumber } from "@/lib/document-sequence.js";
import type { RecordScope } from "@/lib/permissions.js";
import { prisma } from "@/lib/prisma.js";
import { AppError } from "@/utils/appError.js";
import { leadScore } from "@/lib/lead-score.js";
import { whatsappIntegrationStatus } from "@/lib/messaging/provider.js";
import { writePaymentStatusAdjustment } from "@/modules/finance/ledger.js";
import { customFieldsByEntity, saveCustomFields, type CustomFieldView } from "./custom-fields.js";
import { runLeadWonWorkflows } from "./workflow-runner.js";

export const LEAD_STAGES: LeadStatus[] = [
  "NEW",
  "CONTACTED",
  "REPLIED",
  "QUALIFIED",
  "PROPOSAL",
  "NEGOTIATION",
  "CONVERTED",
  "LOST",
];

export const STAGE_LABEL: Record<LeadStatus, string> = {
  NEW: "New",
  CONTACTED: "Contacted",
  REPLIED: "Replied",
  QUALIFIED: "Qualified",
  PROPOSAL: "Proposal",
  NEGOTIATION: "Negotiation",
  CONVERTED: "Won",
  LOST: "Lost",
};

export const FULFILLMENT_STAGES: FulfillmentStage[] = [
  "CONFIRMED",
  "CONTENT_PENDING",
  "PUBLISHER_SUBMITTED",
  "LIVE_URL_RECEIVED",
  "QC_REVIEW",
  "DELIVERED",
];

const CALL_STATUS_LABEL: Record<CallStatus, string> = {
  SCHEDULED: "Scheduled",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
  NO_SHOW: "No show",
};

const QUOTE_STATUS_LABEL = {
  DRAFT: "Draft",
  SENT: "Sent",
  ACCEPTED: "Accepted",
} as const;

export const FULFILLMENT_LABEL: Record<FulfillmentStage, string> = {
  CONFIRMED: "Confirmed",
  CONTENT_PENDING: "Content Pending",
  PUBLISHER_SUBMITTED: "Publisher Submitted",
  LIVE_URL_RECEIVED: "Live URL Received",
  QC_REVIEW: "QC Review",
  DELIVERED: "Delivered",
};

const leadSelect = {
  id: true,
  name: true,
  email: true,
  phone: true,
  company: true,
  website: true,
  country: true,
  clientType: true,
  niche: true,
  channel: true,
  source: true,
  status: true,
  score: true,
  dealValue: true,
  notes: true,
  nextFollowUp: true,
  isCustomer: true,
  highValue: true,
  createdAt: true,
  updatedAt: true,
  owner: { select: { id: true, name: true, email: true } },
  companyId: true,
  companyAccount: { select: { id: true, name: true } },
  contactId: true,
  contactRecord: { select: { id: true, name: true } },
  wonReason: true,
  lostReason: true,
} satisfies Prisma.LeadSelect;

type LeadRow = Prisma.LeadGetPayload<{ select: typeof leadSelect }>;

function personLabel(person: { name: string | null; email: string } | null) {
  if (!person) return null;
  return person.name?.trim() || person.email;
}

function dateKey(value: Date | null) {
  if (!value) return null;
  return value.toISOString().slice(0, 10);
}

async function tagsByEntity(entityType: "Lead" | "Contact" | "Company", entityIds: string[]) {
  const grouped = new Map<string, { id: string; name: string }[]>();
  if (!entityIds.length) return grouped;
  const rows = await prisma.tagging.findMany({
    where: { entityType, entityId: { in: entityIds } },
    select: { entityId: true, tag: { select: { id: true, name: true } } },
    orderBy: [{ tag: { name: "asc" } }, { id: "asc" }],
  });
  for (const row of rows) {
    const list = grouped.get(row.entityId) ?? [];
    list.push(row.tag);
    grouped.set(row.entityId, list);
  }
  return grouped;
}

function presentLead(lead: LeadRow, tags: { id: string; name: string }[] = [], customFields: CustomFieldView[] = []) {
  return {
    id: lead.id,
    contact: lead.name,
    email: lead.email,
    phone: lead.phone,
    company: lead.company?.trim() || lead.name,
    website: lead.website,
    country: lead.country,
    clientType: lead.clientType,
    niche: lead.niche,
    channel: lead.channel,
    source: lead.source,
    stage: lead.status,
    stageLabel: STAGE_LABEL[lead.status],
    score: lead.score,
    value: lead.dealValue ?? 0,
    notes: lead.notes,
    nextFollowUp: dateKey(lead.nextFollowUp),
    isCustomer: lead.isCustomer || lead.status === "CONVERTED",
    highValue: lead.highValue,
    createdAt: lead.createdAt.toISOString(),
    updatedAt: lead.updatedAt.toISOString(),
    owner: lead.owner
      ? { id: lead.owner.id, name: personLabel(lead.owner) }
      : null,
    companyId: lead.companyId,
    linkedCompany: lead.companyAccount,
    contactId: lead.contactId,
    linkedContact: lead.contactRecord,
    wonReason: lead.wonReason,
    lostReason: lead.lostReason,
    tags,
    customFields,
  };
}

async function presentedLead(lead: LeadRow, tags: { id: string; name: string }[] = []) {
  const fields = await customFieldsByEntity("Lead", [lead.id]);
  return presentLead(lead, tags, fields.get(lead.id) ?? []);
}

async function logActivity(leadId: string, label: string) {
  await prisma.crmActivity.create({ data: { leadId, label } });
}

type AuditActor = {
  actorId?: string | null;
  ip?: string | null;
  role?: Role;
};

export type AccessScope = {
  userId: string;
  scope: RecordScope;
};

type StageReasons = { wonReason?: string; lostReason?: string; reasonNote?: string };

/** Lead fields a move to `stage` sets, shared by the single and bulk stage changes. */
function stageData(stage: LeadStatus, reasons: StageReasons): Prisma.LeadUpdateInput {
  if (stage === "CONVERTED") return { status: stage, isCustomer: true, wonReason: reasons.wonReason, lostReason: null };
  if (stage === "LOST") return { status: stage, lostReason: reasons.lostReason, wonReason: null };
  return { status: stage, wonReason: null, lostReason: null };
}

/** Timeline entry, audit row, and lead-won workflows for one stage move, inside the caller's transaction. */
async function recordStageChange(
  tx: Prisma.TransactionClient,
  input: {
    lead: { id: string; name: string; ownerId: string | null; companyId: string | null };
    from: LeadStatus;
    to: LeadStatus;
    reasons: StageReasons;
    actor?: AuditActor;
    access?: AccessScope;
    bulk?: boolean;
  },
) {
  const { lead, from, to, reasons, actor, access } = input;
  const reason = to === "CONVERTED" ? reasons.wonReason : to === "LOST" ? reasons.lostReason : undefined;
  const reasonNote = reasons.reasonNote?.trim();
  await tx.crmActivity.create({
    data: {
      leadId: lead.id,
      label: `Pipeline stage moved to ${STAGE_LABEL[to]}`,
      type: "stage",
      body: `${STAGE_LABEL[from]} → ${STAGE_LABEL[to]}${reason ? ` · ${reason}` : ""}${reasonNote ? ` — ${reasonNote}` : ""}`,
      actorId: actor?.actorId ?? null,
      metadata: {
        from,
        to,
        ...(reason ? { reason } : {}),
        ...(reasonNote ? { reasonNote } : {}),
        ...(input.bulk ? { bulk: true } : {}),
      },
    },
  });
  await recordAudit(tx, {
    actorId: actor?.actorId,
    ip: actor?.ip,
    action: input.bulk ? "lead.stage.bulk" : "lead.stage",
    entityType: "Lead",
    entityId: lead.id,
    before: { status: from },
    after: { status: to },
  });
  if (to === "CONVERTED") {
    await runLeadWonWorkflows(tx, {
      leadId: lead.id,
      leadName: lead.name,
      ownerId: lead.ownerId,
      companyId: lead.companyId,
      actorId: actor?.actorId ?? access?.userId ?? null,
      ip: actor?.ip ?? null,
    });
  }
}

/** Owner filter for list and detail. Team scope is the caller plus anyone on their teams. */
export async function ownerWhere(access?: AccessScope): Promise<{ ownerId?: string | { in: string[] } }> {
  if (!access || access.scope === "all") return {};
  if (access.scope === "own") return { ownerId: access.userId };
  const shared = await prisma.teamMember.findMany({
    where: { team: { members: { some: { userId: access.userId } } } },
    select: { userId: true },
  });
  const ownerIds = [...new Set([access.userId, ...shared.map((member) => member.userId)])];
  return { ownerId: { in: ownerIds } };
}

function sortDirection(sort: string): "asc" | "desc" {
  return sort.startsWith("-") ? "desc" : "asc";
}

function pageSkip(page: number, limit: number) {
  return (page - 1) * limit;
}

function startOfDay(key: string) {
  return new Date(`${key}T00:00:00.000Z`);
}

function titleCase(value: string) {
  const text = value.replace(/_/g, " ").toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function formatInZone(value: Date, timeZone: string) {
  try {
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    }).format(value);
  } catch {
    return value.toISOString();
  }
}

export const crmRecords = {
  async team() {
    const users = await prisma.user.findMany({
      where: { role: { in: ["STAFF", "ADMIN", "SUPER_ADMIN"] } },
      orderBy: { name: "asc" },
      select: { id: true, name: true, email: true, role: true },
    });
    return users.map((user) => ({
      id: user.id,
      name: personLabel(user),
      email: user.email,
      role: user.role,
    }));
  },

  async listLeads(
    query: {
      q?: string;
      stage?: LeadStatus;
      source?: string;
      customers?: boolean;
      tag?: string;
      page: number;
      limit: number;
      sort: "createdAt" | "-createdAt" | "updatedAt" | "-updatedAt" | "score" | "-score";
    },
    access?: AccessScope,
  ) {
    const q = query.q?.trim();
    const owner = await ownerWhere(access);
    const taggedIds = query.tag
      ? (
          await prisma.tagging.findMany({
            where: { tagId: query.tag, entityType: "Lead" },
            select: { entityId: true },
          })
        ).map((row) => row.entityId)
      : undefined;
    const where: Prisma.LeadWhereInput = {
      ...owner,
      ...(taggedIds ? { id: { in: taggedIds } } : {}),
      ...(query.stage ? { status: query.stage } : {}),
      ...(query.source ? { source: query.source } : {}),
      ...(query.customers ? { OR: [{ isCustomer: true }, { status: "CONVERTED" }] } : {}),
      ...(q
        ? {
            AND: [
              {
                OR: [
                  { name: { contains: q, mode: "insensitive" } },
                  { email: { contains: q, mode: "insensitive" } },
                  { company: { contains: q, mode: "insensitive" } },
                  { country: { contains: q, mode: "insensitive" } },
                  { source: { contains: q, mode: "insensitive" } },
                ],
              },
            ],
          }
        : {}),
    };
    const sortKey = query.sort.replace(/^-/, "") as "createdAt" | "updatedAt" | "score";
    const [rows, total, sources] = await Promise.all([
      prisma.lead.findMany({
        where,
        orderBy: [{ [sortKey]: sortDirection(query.sort) }, { id: "asc" }],
        skip: pageSkip(query.page, query.limit),
        take: query.limit,
        select: leadSelect,
      }),
      prisma.lead.count({ where }),
      prisma.lead.findMany({
        where: owner,
        distinct: ["source"],
        select: { source: true },
        orderBy: { source: "asc" },
      }),
    ]);
    const tagMap = await tagsByEntity("Lead", rows.map((row) => row.id));
    const fieldMap = await customFieldsByEntity("Lead", rows.map((row) => row.id));
    const leads = rows.map((row) => presentLead(row, tagMap.get(row.id) ?? [], fieldMap.get(row.id) ?? []));
    return {
      items: leads,
      leads,
      page: query.page,
      limit: query.limit,
      total,
      sources: sources.map((row) => row.source),
    };
  },

  async getLead(id: string, access?: AccessScope) {
    const lead = await prisma.lead.findFirst({
      where: { id, ...(await ownerWhere(access)) },
      select: leadSelect,
    });
    if (!lead) throw new AppError("Lead not found", 404, "NOT_FOUND");
    const [activities, replies, calls, quotes, orders, tasks] = await Promise.all([
      prisma.crmActivity.findMany({
        where: { leadId: id },
        orderBy: { createdAt: "desc" },
        take: 25,
        include: { actor: { select: { id: true, name: true, email: true } } },
      }),
      prisma.leadReply.findMany({
        where: { leadId: id },
        orderBy: { createdAt: "desc" },
        take: 10,
        select: { id: true, subject: true, createdAt: true },
      }),
      prisma.scheduledCall.findMany({
        where: { leadId: id },
        orderBy: { startsAt: "desc" },
        take: 10,
        select: { id: true, status: true, startsAt: true, timezone: true, createdAt: true },
      }),
      prisma.crmQuote.findMany({
        where: { leadId: id },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: { id: true, number: true, amountCents: true, status: true, createdAt: true },
      }),
      prisma.order.findMany({
        where: { OR: [{ crmLeadId: id }, { billingEmail: lead.email }] },
        orderBy: { createdAt: "desc" },
        take: 10,
        select: { id: true, orderNumber: true, totalCents: true, status: true, fulfillmentStage: true, createdAt: true },
      }),
      prisma.crmTask.count({ where: { leadId: id, deletedAt: null } }),
    ]);
    const timeline = [
      ...activities.map((item) => ({
        id: item.id,
        label: item.label,
        type: item.type,
        body: item.body,
        at: item.createdAt.toISOString(),
        actor: item.actor ? { id: item.actor.id, name: personLabel(item.actor) } : null,
        callId: null,
        callStatus: null,
      })),
      ...replies.map((item) => ({
        id: `reply-${item.id}`,
        label: `Reply sent: ${item.subject}`,
        type: null,
        body: null,
        at: item.createdAt.toISOString(),
        actor: null,
        callId: null,
        callStatus: null,
      })),
      ...calls.map((item) => ({
        id: `call-${item.id}`,
        label: "Strategy call",
        type: "call",
        body: `${CALL_STATUS_LABEL[item.status]} · ${formatInZone(item.startsAt, item.timezone)}`,
        at: item.startsAt.toISOString(),
        actor: null,
        callId: item.id,
        callStatus: item.status,
      })),
      ...quotes.map((item) => ({
        id: `quote-${item.id}`,
        label: `Quote ${item.number}`,
        type: "quote",
        body: QUOTE_STATUS_LABEL[item.status],
        at: item.createdAt.toISOString(),
        actor: null,
        callId: null,
        callStatus: null,
      })),
      ...orders.map((item) => ({
        id: `order-${item.id}`,
        label: `Order ${item.orderNumber}`,
        type: "order",
        body: item.fulfillmentStage ? FULFILLMENT_LABEL[item.fulfillmentStage] : titleCase(item.status),
        at: item.createdAt.toISOString(),
        actor: null,
        callId: null,
        callStatus: null,
      })),
    ]
      .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
      .slice(0, 25);

    return {
      lead: await presentedLead(lead, (await tagsByEntity("Lead", [lead.id])).get(lead.id) ?? []),
      timeline,
      quotes: quotes.map((quote) => ({
        id: quote.id,
        number: quote.number,
        amount: Math.round(quote.amountCents / 100),
        status: quote.status,
      })),
      orders: orders.map((order) => ({
        id: order.id,
        number: order.orderNumber,
        amount: Math.round(order.totalCents / 100),
        status: order.status,
      })),
      taskCount: tasks,
    };
  },

  async leadDuplicates(email: string, access?: AccessScope) {
    return { warnings: await leadDuplicateWarnings(email, access) };
  },

  async createLead(input: LeadWrite & { confirmDuplicate?: boolean }, actorId: string, access?: AccessScope) {
    const email = input.email.trim().toLowerCase();
    if (!input.confirmDuplicate) {
      const warnings = await leadDuplicateWarnings(email, access);
      if (warnings.length) return { warnings };
    }
    await assertLeadLinks(input, access);
    const lead = await prisma.$transaction(async (tx) => {
      const created = await tx.lead.create({
        data: leadData(input, email),
        select: leadSelect,
      });
      await saveCustomFields(tx, "Lead", created.id, input.customFields ?? {});
      return created;
    });
    await logActivity(lead.id, "Lead created");
    void actorId;
    return presentedLead(lead);
  },

  async updateLead(
    id: string,
    input: Partial<LeadWrite> & { stage?: LeadStatus; wonReason?: string; lostReason?: string; reasonNote?: string },
    actor?: AuditActor,
    access?: AccessScope,
  ) {
    const current = await prisma.lead.findFirst({ where: { id, ...(await ownerWhere(access)) } });
    if (!current) throw new AppError("Lead not found", 404, "NOT_FOUND");
    const data: Prisma.LeadUpdateInput = {};
    if (input.contact !== undefined) data.name = input.contact.trim();
    if (input.email !== undefined) data.email = input.email.trim().toLowerCase();
    if (input.company !== undefined) data.company = emptyToNull(input.company);
    if (input.country !== undefined) data.country = emptyToNull(input.country);
    if (input.clientType !== undefined) data.clientType = emptyToNull(input.clientType);
    if (input.niche !== undefined) data.niche = emptyToNull(input.niche);
    if (input.channel !== undefined) data.channel = emptyToNull(input.channel);
    if (input.source !== undefined) data.source = input.source?.trim() || current.source;
    if (input.value != null) data.dealValue = Math.max(0, Math.round(input.value));
    if (input.notes !== undefined) data.notes = emptyToNull(input.notes);
    if (input.nextFollowUp !== undefined) {
      data.nextFollowUp = input.nextFollowUp ? startOfDay(input.nextFollowUp) : null;
    }
    if (input.ownerId) data.owner = { connect: { id: input.ownerId } };
    else if (input.ownerId === null && current.ownerId) data.owner = { disconnect: true };
    if (input.companyId !== undefined || input.contactId !== undefined) {
      await assertLeadLinks(input, access);
    }
    if (input.companyId) data.companyAccount = { connect: { id: input.companyId } };
    else if (input.companyId === null && current.companyId) data.companyAccount = { disconnect: true };
    if (input.contactId) data.contactRecord = { connect: { id: input.contactId } };
    else if (input.contactId === null && current.contactId) data.contactRecord = { disconnect: true };
    const stageChanged = Boolean(input.stage && input.stage !== current.status);
    const nextStatus = stageChanged && input.stage ? input.stage : current.status;
    const nextSource = input.source !== undefined ? input.source?.trim() || current.source : current.source;
    data.score = leadScore({ status: nextStatus, source: nextSource, monthlyBudget: current.monthlyBudget });
    if (stageChanged && input.stage) Object.assign(data, stageData(input.stage, input));
    const nextStage = input.stage;
    const lead = await prisma.$transaction(async (tx) => {
      const updated = await tx.lead.update({ where: { id }, data, select: leadSelect });
      if (input.customFields) await saveCustomFields(tx, "Lead", id, input.customFields);
      if (stageChanged && nextStage) {
        await recordStageChange(tx, {
          lead: { id, name: updated.name, ownerId: updated.owner?.id ?? null, companyId: updated.companyId },
          from: current.status,
          to: nextStage,
          reasons: input,
          actor,
          access,
        });
      } else {
        await tx.crmActivity.create({ data: { leadId: id, label: "Contact details updated" } });
      }
      return updated;
    });
    return presentedLead(lead);
  },

  /**
   * F-059 / T-094: move up to 100 leads to one stage, all or nothing. Every id must be a lead the
   * caller may edit under their record scope; if even one is missing or out of scope, nothing
   * changes. Leads already in the target stage are left as they are.
   */
  async bulkUpdateLeadStage(input: BulkLeadStageInput, actor?: AuditActor, access?: AccessScope) {
    const ids = [...new Set(input.ids)];
    const owner = await ownerWhere(access);
    return prisma.$transaction(
      async (tx) => {
        // Lock the rows so a concurrent edit cannot slip between the check and the update.
        await tx.$queryRaw`SELECT "id" FROM "Lead" WHERE "id" IN (${Prisma.join(ids)}) FOR UPDATE`;
        const leads = await tx.lead.findMany({
          where: { id: { in: ids }, ...owner },
          select: { id: true, name: true, status: true, source: true, monthlyBudget: true, ownerId: true, companyId: true },
        });
        if (leads.length !== ids.length) {
          const missing = ids.length - leads.length;
          throw new AppError(
            `${missing} of the selected leads ${missing === 1 ? "is" : "are"} not available to you. No leads were changed.`,
            403,
            "FORBIDDEN",
          );
        }
        const changed: string[] = [];
        for (const lead of leads) {
          if (lead.status === input.stage) continue;
          await tx.lead.update({
            where: { id: lead.id },
            data: {
              ...stageData(input.stage, input),
              score: leadScore({ status: input.stage, source: lead.source, monthlyBudget: lead.monthlyBudget }),
            },
          });
          await recordStageChange(tx, {
            lead: { id: lead.id, name: lead.name, ownerId: lead.ownerId, companyId: lead.companyId },
            from: lead.status,
            to: input.stage,
            reasons: input,
            actor,
            access,
            bulk: true,
          });
          changed.push(lead.id);
        }
        return { stage: input.stage, changed: changed.length, unchanged: ids.length - changed.length, ids: changed };
      },
      { timeout: 30_000 },
    );
  },

  async convertLead(id: string, input: ConvertLeadInput, actor?: AuditActor, access?: AccessScope) {
    const owner = await ownerWhere(access);
    const actorId = actor?.actorId || access?.userId || null;
    const lead = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Lead" WHERE "id" = ${id} FOR UPDATE`;
      const current = await tx.lead.findFirst({
        where: { id, ...owner },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          company: true,
          website: true,
          country: true,
          status: true,
          isCustomer: true,
          ownerId: true,
          companyId: true,
          contactId: true,
          source: true,
          monthlyBudget: true,
          wonReason: true,
          lostReason: true,
        },
      });
      if (!current) throw new AppError("Lead not found", 404, "NOT_FOUND");

      const company = await resolveConvertCompany(tx, current, input, owner, actorId);
      const contact = await resolveConvertContact(tx, current, input, owner, company.id, actorId);
      if (contact.attachCompany) {
        await tx.contact.update({ where: { id: contact.id }, data: { companyId: company.id } });
      }

      const unchanged =
        current.status === "CONVERTED" &&
        current.isCustomer &&
        current.companyId === company.id &&
        current.contactId === contact.id &&
        current.wonReason === input.wonReason &&
        current.lostReason == null &&
        !contact.attachCompany;
      const wonContext = {
        leadId: id,
        leadName: current.name,
        ownerId: current.ownerId,
        companyId: company.id,
        actorId,
        ip: actor?.ip ?? null,
      };
      if (unchanged) {
        // A repeat convert still calls the runner; rules that already ran for this lead are skipped.
        await runLeadWonWorkflows(tx, wonContext);
        const lead = await tx.lead.findFirst({ where: { id }, select: leadSelect });
        if (!lead) throw new AppError("Lead not found", 404, "NOT_FOUND");
        return lead;
      }

      const stageChanged = current.status !== "CONVERTED";
      const reasonNote = input.reasonNote?.trim();
      const lead = await tx.lead.update({
        where: { id },
        data: {
          status: "CONVERTED",
          isCustomer: true,
          score: leadScore({ status: "CONVERTED", source: current.source, monthlyBudget: current.monthlyBudget }),
          wonReason: input.wonReason,
          lostReason: null,
          companyAccount: { connect: { id: company.id } },
          contactRecord: { connect: { id: contact.id } },
          ...(current.company?.trim() ? {} : { company: company.name }),
        },
        select: leadSelect,
      });
      await tx.crmActivity.create({
        data: {
          leadId: id,
          label: stageChanged ? `Pipeline stage moved to ${STAGE_LABEL.CONVERTED}` : "Lead converted",
          type: stageChanged ? "stage" : "convert",
          body: stageChanged
            ? `${STAGE_LABEL[current.status]} → ${STAGE_LABEL.CONVERTED} · ${input.wonReason}${reasonNote ? ` — ${reasonNote}` : ""}`
            : `Linked ${company.name} and ${contact.name}`,
          actorId,
          metadata: {
            ...(stageChanged ? { from: current.status, to: "CONVERTED" } : {}),
            reason: input.wonReason,
            ...(reasonNote ? { reasonNote } : {}),
            companyId: company.id,
            contactId: contact.id,
          },
        },
      });
      await recordAudit(tx, {
        actorId,
        ip: actor?.ip,
        action: "lead.convert",
        entityType: "Lead",
        entityId: id,
        before: {
          status: current.status,
          companyId: current.companyId,
          contactId: current.contactId,
          isCustomer: current.isCustomer,
        },
        after: { status: "CONVERTED", companyId: company.id, contactId: contact.id, isCustomer: true },
      });
      await runLeadWonWorkflows(tx, wonContext);
      return lead;
    });
    return presentedLead(lead);
  },

  async listQuotes(query: {
    q?: string;
    status?: "DRAFT" | "SENT" | "ACCEPTED";
    page: number;
    limit: number;
    sort: "createdAt" | "-createdAt";
  }) {
    const q = query.q?.trim();
    const where: Prisma.CrmQuoteWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(q
        ? {
            OR: [
              { number: { contains: q, mode: "insensitive" } },
              { lead: { company: { contains: q, mode: "insensitive" } } },
              { lead: { name: { contains: q, mode: "insensitive" } } },
            ],
          }
        : {}),
    };
    const [rows, total, sent, accepted] = await Promise.all([
      prisma.crmQuote.findMany({
        where,
        orderBy: [{ createdAt: sortDirection(query.sort) }, { id: "asc" }],
        skip: pageSkip(query.page, query.limit),
        take: query.limit,
        include: {
          lead: { select: { company: true, name: true } },
          lines: { select: { id: true } },
        },
      }),
      prisma.crmQuote.count({ where }),
      prisma.crmQuote.count({ where: { status: "SENT" } }),
      prisma.crmQuote.aggregate({
        where: { status: "ACCEPTED" },
        _sum: { amountCents: true },
      }),
    ]);
    const quotes = rows.map((quote) => ({
      id: quote.id,
      number: quote.number,
      client: quote.lead.company?.trim() || quote.lead.name,
      leadId: quote.leadId,
      placements: quote.lines.length,
      amount: Math.round(quote.amountCents / 100),
      status: quote.status,
      createdAt: quote.createdAt.toISOString(),
    }));
    return {
      items: quotes,
      quotes,
      page: query.page,
      limit: query.limit,
      total,
      sent,
      acceptedAmount: Math.round((accepted._sum.amountCents ?? 0) / 100),
    };
  },

  async getQuote(id: string) {
    const quote = await prisma.crmQuote.findUnique({
      where: { id },
      include: {
        lead: { select: { id: true, company: true, name: true } },
        lines: true,
        order: { select: { id: true, orderNumber: true } },
      },
    });
    if (!quote) throw new AppError("Quotation not found", 404, "NOT_FOUND");
    return {
      id: quote.id,
      number: quote.number,
      status: quote.status,
      markup: quote.markup,
      amount: Math.round(quote.amountCents / 100),
      note: quote.note,
      createdAt: quote.createdAt.toISOString(),
      client: quote.lead.company?.trim() || quote.lead.name,
      leadId: quote.lead.id,
      order: quote.order,
      lines: quote.lines.map((line) => ({
        id: line.id,
        listingId: line.listingId,
        domain: line.domain,
        niche: line.niche,
        country: line.country,
        dr: line.dr,
        price: Math.round(line.priceCents / 100),
      })),
    };
  },

  async createQuote(input: {
    leadId: string;
    listingIds: number[];
    markup: number;
    note?: string;
  }) {
    if (!input.listingIds.length) {
      throw new AppError("Select at least one website", 400, "EMPTY_QUOTE");
    }
    const lead = await prisma.lead.findUnique({ where: { id: input.leadId } });
    if (!lead) throw new AppError("Lead not found", 404, "NOT_FOUND");
    const listings = await prisma.marketplaceListing.findMany({
      where: { id: { in: input.listingIds } },
    });
    if (listings.length !== new Set(input.listingIds).size) {
      throw new AppError("One of the selected websites is no longer in the catalog", 400, "LISTING_MISSING");
    }
    const markup = Math.max(0, Math.min(200, Math.round(input.markup)));
    const subtotal = listings.reduce((sum, listing) => sum + listing.guestPostRegular * 100, 0);
    const amountCents = Math.round(subtotal * (1 + markup / 100));
    const quote = await prisma.$transaction(async (tx) => {
      const number = await allocateNumber(tx, "quote");
      return tx.crmQuote.create({
        data: {
          number,
          leadId: lead.id,
          markup,
          amountCents,
          note: emptyToNull(input.note),
          lines: {
            create: listings.map((listing) => ({
              listingId: listing.id,
              domain: listing.domain,
              niche: listing.niche,
              country: listing.country,
              dr: listing.dr,
              priceCents: listing.guestPostRegular * 100,
            })),
          },
        },
      });
    });
    await logActivity(lead.id, `Quotation ${quote.number} drafted`);
    return this.getQuote(quote.id);
  },

  async markQuote(id: string, status: "SENT" | "ACCEPTED", actor?: AuditActor) {
    const quote = await prisma.crmQuote.findUnique({ where: { id } });
    if (!quote) throw new AppError("Quotation not found", 404, "NOT_FOUND");
    if (status === "SENT" && quote.status !== "DRAFT") {
      throw new AppError("Only a draft quotation can be marked sent", 400, "INVALID_STATUS");
    }
    if (status === "ACCEPTED" && quote.status !== "SENT") {
      throw new AppError("Only a sent quotation can be accepted", 400, "INVALID_STATUS");
    }
    const previous = quote.status;
    await prisma.$transaction(async (tx) => {
      await tx.crmQuote.update({ where: { id }, data: { status } });
      await tx.crmActivity.create({
        data: {
          leadId: quote.leadId,
          label: status === "SENT" ? `Quotation ${quote.number} marked sent` : `Quotation ${quote.number} accepted`,
        },
      });
      await recordAudit(tx, {
        actorId: actor?.actorId,
        ip: actor?.ip,
        action: status === "SENT" ? "quote.sent" : "quote.accepted",
        entityType: "CrmQuote",
        entityId: id,
        before: { status: previous },
        after: { status },
      });
    });
    return this.getQuote(id);
  },

  async convertQuote(id: string, actorId: string) {
    const quote = await prisma.crmQuote.findUnique({
      where: { id },
      include: { lines: true, lead: true, order: true },
    });
    if (!quote) throw new AppError("Quotation not found", 404, "NOT_FOUND");
    if (quote.status !== "ACCEPTED") {
      throw new AppError("Accept the quotation before creating an order", 400, "INVALID_STATUS");
    }
    if (quote.order) {
      throw new AppError("An order already exists for this quotation", 409, "ORDER_EXISTS");
    }
    const matched = quote.lead.userId
      ? quote.lead.userId
      : (
          await prisma.user.findFirst({
            where: { email: { equals: quote.lead.email, mode: "insensitive" } },
            select: { id: true },
          })
        )?.id;
    const userId = matched ?? actorId;
    const subtotal = quote.lines.reduce((sum, line) => sum + line.priceCents, 0);
    const stamp = new Date();
    const orderNumber = `LB-${stamp.getFullYear()}${String(stamp.getMonth() + 1).padStart(2, "0")}${String(stamp.getDate()).padStart(2, "0")}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const deadline = new Date(stamp.getTime() + 7 * 24 * 60 * 60 * 1000);
    const order = await prisma.order.create({
      data: {
        orderNumber,
        userId,
        status: "ACCEPTED",
        paymentStatus: "UNPAID",
        fulfillmentStage: "CONFIRMED",
        currency: "usd",
        subtotalCents: subtotal,
        totalCents: quote.amountCents,
        billingName: quote.lead.name,
        billingEmail: quote.lead.email,
        billingPhone: quote.lead.phone?.trim() || "Not provided",
        billingCompany: quote.lead.company,
        addressLine1: "Recorded from CRM quotation",
        city: quote.lead.country || "Not provided",
        state: "Not provided",
        postalCode: "00000",
        country: quote.lead.country || "Not provided",
        notes: `Created from ${quote.number}`,
        deadline,
        crmLeadId: quote.leadId,
        crmQuoteId: quote.id,
        assigneeId: actorId,
        items: {
          create: quote.lines.map((line) => ({
            listingId: line.listingId,
            domain: line.domain,
            niche: line.niche,
            serviceType: "GUEST_POST",
            nicheType: "REGULAR",
            unitPriceCents: line.priceCents,
            quantity: 1,
            lineTotalCents: line.priceCents,
          })),
        },
        statusEvents: {
          create: {
            toStatus: "ACCEPTED",
            changedById: actorId,
            note: `Created from quotation ${quote.number}`,
          },
        },
      },
    });
    await prisma.lead.update({
      where: { id: quote.leadId },
      data: {
        status: "CONVERTED",
        isCustomer: true,
        score: leadScore({
          status: "CONVERTED",
          source: quote.lead.source,
          monthlyBudget: quote.lead.monthlyBudget,
        }),
      },
    });
    await logActivity(quote.leadId, `Accepted quote converted to order ${order.orderNumber}`);
    return { id: order.id, number: order.orderNumber };
  },

  async inventory(query: {
    q?: string;
    niche?: string;
    country?: string;
    dr?: "30-49" | "50-69" | "70+";
    ids?: string;
    page: number;
    limit: number;
    sort: "domain" | "-domain";
  }) {
    const ids = query.ids
      ?.split(",")
      .map((part) => Number(part))
      .filter((id) => Number.isInteger(id) && id > 0)
      .slice(0, 40);
    const q = query.q?.trim();
    const where: Prisma.MarketplaceListingWhereInput = {
      ...(ids?.length ? { id: { in: ids } } : {}),
      ...(query.niche ? { niche: query.niche } : {}),
      ...(query.country ? { country: query.country } : {}),
      ...(query.dr === "30-49" ? { dr: { gte: 30, lte: 49 } } : {}),
      ...(query.dr === "50-69" ? { dr: { gte: 50, lte: 69 } } : {}),
      ...(query.dr === "70+" ? { dr: { gte: 70 } } : {}),
      ...(q
        ? {
            OR: [
              { domain: { contains: q, mode: "insensitive" } },
              { niche: { contains: q, mode: "insensitive" } },
              { country: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    };
    const [rows, total, niches, countries] = await Promise.all([
      prisma.marketplaceListing.findMany({
        where,
        orderBy: [{ domain: sortDirection(query.sort) }, { id: "asc" }],
        skip: ids?.length ? 0 : pageSkip(query.page, query.limit),
        take: ids?.length ? ids.length : query.limit,
        select: {
          id: true,
          domain: true,
          niche: true,
          country: true,
          dr: true,
          traffic: true,
          guestPostRegular: true,
          tat: true,
          owner: true,
        },
      }),
      prisma.marketplaceListing.count({ where }),
      prisma.marketplaceListing.findMany({ distinct: ["niche"], select: { niche: true }, orderBy: { niche: "asc" } }),
      prisma.marketplaceListing.findMany({
        distinct: ["country"],
        select: { country: true },
        orderBy: { country: "asc" },
      }),
    ]);
    const sites = rows.map((site) => ({
      id: site.id,
      domain: site.domain,
      niche: site.niche,
      country: site.country,
      dr: site.dr,
      traffic: site.traffic,
      price: site.guestPostRegular,
      publishing: site.tat,
      adminAccess: site.owner === "Admin",
    }));
    return {
      items: sites,
      sites,
      page: ids?.length ? 1 : query.page,
      limit: ids?.length ? sites.length : query.limit,
      total,
      niches: niches.map((row) => row.niche),
      countries: countries.map((row) => row.country),
    };
  },

  async listOrders(query: {
    q?: string;
    stage?: FulfillmentStage;
    page: number;
    limit: number;
    sort: "createdAt" | "-createdAt";
  }) {
    const q = query.q?.trim();
    const where: Prisma.OrderWhereInput = {
      ...(query.stage ? { fulfillmentStage: query.stage } : {}),
      ...(q
        ? {
            OR: [
              { orderNumber: { contains: q, mode: "insensitive" } },
              { billingName: { contains: q, mode: "insensitive" } },
              { billingCompany: { contains: q, mode: "insensitive" } },
              { billingEmail: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    };
    const [rows, total, active, delivered, unpaid] = await Promise.all([
      prisma.order.findMany({
        where,
        orderBy: [{ createdAt: sortDirection(query.sort) }, { id: "asc" }],
        skip: pageSkip(query.page, query.limit),
        take: query.limit,
        select: {
          id: true,
          orderNumber: true,
          totalCents: true,
          status: true,
          paymentStatus: true,
          fulfillmentStage: true,
          deadline: true,
          billingName: true,
          billingCompany: true,
          createdAt: true,
        },
      }),
      prisma.order.count({ where }),
      prisma.order.count({
        where: {
          status: { notIn: ["CANCELLED", "REJECTED", "FAILED", "COMPLETE"] },
          OR: [{ fulfillmentStage: null }, { fulfillmentStage: { not: "DELIVERED" } }],
        },
      }),
      prisma.order.count({
        where: { OR: [{ fulfillmentStage: "DELIVERED" }, { status: "COMPLETE" }] },
      }),
      prisma.order.aggregate({
        where: { paymentStatus: { in: ["UNPAID", "PARTIAL"] }, status: { notIn: ["CANCELLED", "REJECTED"] } },
        _sum: { totalCents: true },
      }),
    ]);
    const orders = rows.map((order) => ({
      id: order.id,
      number: order.orderNumber,
      client: order.billingCompany?.trim() || order.billingName,
      amount: Math.round(order.totalCents / 100),
      stage: order.fulfillmentStage,
      stageLabel: order.fulfillmentStage ? FULFILLMENT_LABEL[order.fulfillmentStage] : order.status,
      payment: order.paymentStatus,
      deadline: dateKey(order.deadline),
      createdAt: order.createdAt.toISOString(),
    }));
    return {
      items: orders,
      orders,
      page: query.page,
      limit: query.limit,
      total,
      active,
      delivered,
      unpaidAmount: Math.round((unpaid._sum.totalCents ?? 0) / 100),
    };
  },

  async getOrder(id: string) {
    const order = await prisma.order.findUnique({
      where: { id },
      include: {
        items: true,
        assignee: { select: { id: true, name: true, email: true } },
        _count: { select: { invoices: true } },
      },
    });
    if (!order) throw new AppError("Order not found", 404, "NOT_FOUND");
    return {
      id: order.id,
      number: order.orderNumber,
      client: order.billingCompany?.trim() || order.billingName,
      email: order.billingEmail,
      amount: Math.round(order.totalCents / 100),
      status: order.status,
      payment: order.paymentStatus,
      paymentLocked: order._count.invoices > 0,
      stage: order.fulfillmentStage,
      deadline: dateKey(order.deadline),
      liveUrl: order.liveUrl,
      notes: order.notes,
      createdAt: order.createdAt.toISOString(),
      assignee: personLabel(order.assignee),
      items: order.items.map((item) => ({
        id: item.id,
        domain: item.domain,
        niche: item.niche,
        price: Math.round(item.lineTotalCents / 100),
      })),
    };
  },

  async updateOrder(
    id: string,
    input: { stage?: FulfillmentStage; payment?: PaymentStatus; liveUrl?: string },
    actor?: AuditActor,
  ) {
    const order = await prisma.order.findUnique({ where: { id } });
    if (!order) throw new AppError("Order not found", 404, "NOT_FOUND");
    const liveUrl = input.liveUrl?.trim() ?? order.liveUrl ?? "";
    if (input.stage === "DELIVERED" && !liveUrl) {
      throw new AppError("Add a live URL before marking the order delivered", 400, "LIVE_URL_REQUIRED");
    }
    if (input.liveUrl !== undefined && input.liveUrl.trim() && !/^https?:\/\//i.test(input.liveUrl.trim())) {
      throw new AppError("Enter a URL starting with https:// or http://", 400, "INVALID_URL");
    }
    const stageChanged = Boolean(input.stage && input.stage !== order.fulfillmentStage);
    const paymentChanged = Boolean(input.payment && input.payment !== order.paymentStatus);
    const nextStage = input.stage;
    const invoice = paymentChanged
      ? await prisma.invoice.findFirst({
          where: { orderId: id },
          select: { companyId: true },
          orderBy: { createdAt: "asc" },
        })
      : null;
    if (paymentChanged && invoice && actor?.role !== "SUPER_ADMIN") {
      throw new AppError(
        "Payment status follows recorded invoices. A super admin can override this.",
        403,
        "PAYMENT_LOCKED",
      );
    }
    await prisma.$transaction(async (tx) => {
      await tx.order.update({
        where: { id },
        data: {
          ...(input.stage ? { fulfillmentStage: input.stage } : {}),
          ...(paymentChanged ? { paymentStatus: input.payment } : {}),
          ...(input.liveUrl !== undefined ? { liveUrl: input.liveUrl.trim() } : {}),
        },
      });
      if (stageChanged && nextStage) {
        if (order.crmLeadId) {
          await tx.crmActivity.create({
            data: {
              leadId: order.crmLeadId,
              label: `Order ${order.orderNumber} moved to ${FULFILLMENT_LABEL[nextStage]}`,
            },
          });
        }
        await recordAudit(tx, {
          actorId: actor?.actorId,
          ip: actor?.ip,
          action: "order.stage",
          entityType: "Order",
          entityId: id,
          before: { status: order.fulfillmentStage },
          after: { status: nextStage },
        });
      }
      if (paymentChanged && input.payment) {
        if (invoice) {
          await writePaymentStatusAdjustment(tx, {
            orderNumber: order.orderNumber,
            amountCents: order.totalCents,
            companyId: invoice.companyId,
            before: order.paymentStatus,
            after: input.payment,
            actorId: actor?.actorId,
          });
        }
        await recordAudit(tx, {
          actorId: actor?.actorId,
          ip: actor?.ip,
          action: "order.payment",
          entityType: "Order",
          entityId: id,
          before: { paymentStatus: order.paymentStatus },
          after: { paymentStatus: input.payment },
        });
      }
    });
    return this.getOrder(id);
  },

  async advanceOrder(id: string, actor?: AuditActor) {
    const order = await prisma.order.findUnique({ where: { id } });
    if (!order) throw new AppError("Order not found", 404, "NOT_FOUND");
    const current = order.fulfillmentStage ?? "CONFIRMED";
    const index = FULFILLMENT_STAGES.indexOf(current);
    if (index < 0 || index >= FULFILLMENT_STAGES.length - 1) {
      return this.getOrder(id);
    }
    const next = FULFILLMENT_STAGES[index + 1]!;
    return this.updateOrder(id, { stage: next }, actor);
  },

  async listAudit(query: { entityType?: string; entityId?: string; page: number; limit: number }) {
    const where = {
      ...(query.entityType ? { entityType: query.entityType } : {}),
      ...(query.entityId ? { entityId: query.entityId } : {}),
    };
    const [rows, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: { actor: { select: { id: true, name: true, email: true } } },
      }),
      prisma.auditLog.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        action: row.action,
        entityType: row.entityType,
        entityId: row.entityId,
        before: row.before,
        after: row.after,
        ip: row.ip,
        createdAt: row.createdAt.toISOString(),
        actor: row.actor ? { id: row.actor.id, name: personLabel(row.actor) } : null,
      })),
      page: query.page,
      limit: query.limit,
      total,
    };
  },

  settings() {
    return {
      roles: [
        {
          role: "SUPER_ADMIN",
          title: "Super admin",
          detail: "Opens the CRM, the catalog, finance, and platform configuration.",
        },
        {
          role: "ADMIN",
          title: "Admin",
          detail: "Can manage orders and user records. The CRM screens stay closed.",
        },
        {
          role: "STAFF",
          title: "Staff",
          detail: "Can use the lead and call APIs. The CRM screens stay closed.",
        },
        {
          role: "CUSTOMER",
          title: "Customer",
          detail: "Buyer account only. A signed-in customer who opens the CRM is turned away.",
        },
      ],
      integrations: [
        { name: "Gmail / Microsoft 365", detail: "Thread linking is not connected.", connected: false, label: "Not connected" },
        whatsappIntegrationStatus(),
        { name: "Website lead forms", detail: "The contact form and booked calls already create leads.", connected: true, label: "Already live" },
        { name: "Billing", detail: "Card checkout is built and switched off. Orders stay unpaid until marked here.", connected: false, label: "Checkout off" },
      ],
    };
  },
};

export type BulkLeadStageInput = {
  action: "stage";
  ids: string[];
  stage: LeadStatus;
  wonReason?: string;
  lostReason?: string;
  reasonNote?: string;
};

type ConvertLeadInput = {
  companyId?: string;
  contactId?: string;
  companyName?: string;
  wonReason: string;
  reasonNote?: string;
};

type ConvertLeadRow = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  company: string | null;
  website: string | null;
  country: string | null;
  status: LeadStatus;
  isCustomer: boolean;
  ownerId: string | null;
  companyId: string | null;
  contactId: string | null;
  wonReason: string | null;
  lostReason: string | null;
};

async function resolveConvertCompany(
  tx: Prisma.TransactionClient,
  current: ConvertLeadRow,
  input: ConvertLeadInput,
  owner: { ownerId?: string | { in: string[] } },
  actorId: string | null,
) {
  if (input.companyId) {
    const company = await tx.company.findFirst({
      where: { id: input.companyId, deletedAt: null, ...owner },
      select: { id: true, name: true },
    });
    if (!company) throw new AppError("Company not found", 404, "NOT_FOUND");
    return company;
  }
  if (current.companyId) {
    const linked = await tx.company.findUnique({
      where: { id: current.companyId },
      select: { id: true, name: true, deletedAt: true },
    });
    if (linked && !linked.deletedAt) return { id: linked.id, name: linked.name };
  }
  const name = (input.companyName?.trim() || current.company?.trim() || "").slice(0, 160);
  if (!name) throw new AppError("Company name is required", 400, "VALIDATION_ERROR");
  const existing = await tx.company.findFirst({
    where: { name: { equals: name, mode: "insensitive" }, deletedAt: null, ...owner },
    orderBy: { id: "asc" },
    select: { id: true, name: true },
  });
  if (existing) return existing;
  return tx.company.create({
    data: {
      name,
      website: current.website,
      email: current.email,
      phone: current.phone,
      country: current.country,
      type: "BUYER",
      ownerId: current.ownerId ?? actorId,
    },
    select: { id: true, name: true },
  });
}

async function resolveConvertContact(
  tx: Prisma.TransactionClient,
  current: ConvertLeadRow,
  input: ConvertLeadInput,
  owner: { ownerId?: string | { in: string[] } },
  companyId: string,
  actorId: string | null,
) {
  const present = (contact: { id: string; name: string; companyId: string | null }) => ({
    id: contact.id,
    name: contact.name,
    attachCompany: contact.companyId == null,
  });
  if (input.contactId) {
    const contact = await tx.contact.findFirst({
      where: { id: input.contactId, deletedAt: null, ...owner },
      select: { id: true, name: true, companyId: true },
    });
    if (!contact) throw new AppError("Contact not found", 404, "NOT_FOUND");
    return present(contact);
  }
  if (current.contactId) {
    const linked = await tx.contact.findUnique({
      where: { id: current.contactId },
      select: { id: true, name: true, companyId: true, deletedAt: true },
    });
    if (linked && !linked.deletedAt) return present(linked);
  }
  const email = current.email.trim().toLowerCase();
  const existing = await tx.contact.findFirst({
    where: { deletedAt: null, ...owner, points: { some: { kind: "EMAIL", value: email } } },
    orderBy: { id: "asc" },
    select: { id: true, name: true, companyId: true },
  });
  if (existing) return present(existing);
  const phone = current.phone?.trim();
  const created = await tx.contact.create({
    data: {
      name: current.name.trim() || email,
      companyId,
      ownerId: current.ownerId ?? actorId,
      points: {
        create: [
          { kind: "EMAIL", value: email, isPrimary: true },
          ...(phone ? [{ kind: "PHONE" as const, value: phone, isPrimary: true }] : []),
        ],
      },
    },
    select: { id: true, name: true, companyId: true },
  });
  return { id: created.id, name: created.name, attachCompany: false };
}

type LeadWrite = {
  contact: string;
  email: string;
  company?: string | null;
  country?: string | null;
  clientType?: string | null;
  niche?: string | null;
  channel?: string | null;
  source?: string | null;
  value?: number | null;
  notes?: string | null;
  nextFollowUp?: string | null;
  ownerId?: string | null;
  companyId?: string | null;
  contactId?: string | null;
  wonReason?: string;
  lostReason?: string;
  reasonNote?: string;
  customFields?: Record<string, string | number | null>;
};

async function assertLeadLinks(
  input: { companyId?: string | null; contactId?: string | null },
  access?: AccessScope,
) {
  const owner = await ownerWhere(access);
  if (input.companyId) {
    const company = await prisma.company.findFirst({
      where: { id: input.companyId, deletedAt: null, ...owner },
      select: { id: true },
    });
    if (!company) throw new AppError("Company not found", 404, "NOT_FOUND");
  }
  if (input.contactId) {
    const contact = await prisma.contact.findFirst({
      where: { id: input.contactId, deletedAt: null, ...owner },
      select: { id: true },
    });
    if (!contact) throw new AppError("Contact not found", 404, "NOT_FOUND");
  }
}

type LeadDuplicateWarning = {
  code: "DUPLICATE_LEAD" | "DUPLICATE_CONTACT";
  message: string;
  lead?: { id: string; contact: string; email: string; company: string; stage: LeadStatus; stageLabel: string };
  contact?: { id: string; name: string; email: string };
};

function seesOwner(ownerId: string | null, filter: { ownerId?: string | { in: string[] } }) {
  if (!filter.ownerId) return true;
  if (typeof filter.ownerId === "string") return ownerId === filter.ownerId;
  return ownerId != null && filter.ownerId.in.includes(ownerId);
}

async function leadDuplicateWarnings(email: string, access?: AccessScope): Promise<LeadDuplicateWarning[]> {
  const normalized = email.trim().toLowerCase();
  const owner = await ownerWhere(access);
  const [leads, contacts] = await Promise.all([
    prisma.lead.findMany({
      where: { email: { equals: normalized, mode: "insensitive" } },
      select: { id: true, name: true, email: true, company: true, status: true, ownerId: true },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      take: 8,
    }),
    prisma.contact.findMany({
      where: {
        deletedAt: null,
        ...owner,
        points: { some: { kind: "EMAIL", value: { equals: normalized, mode: "insensitive" } } },
      },
      select: { id: true, name: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      take: 5,
    }),
  ]);
  const warnings: LeadDuplicateWarning[] = [];
  let hiddenLead = false;
  for (const lead of leads) {
    if (!seesOwner(lead.ownerId, owner)) {
      hiddenLead = true;
      continue;
    }
    warnings.push({
      code: "DUPLICATE_LEAD",
      message: "A lead with this email already exists.",
      lead: {
        id: lead.id,
        contact: lead.name,
        email: lead.email,
        company: lead.company?.trim() || lead.name,
        stage: lead.status,
        stageLabel: STAGE_LABEL[lead.status],
      },
    });
  }
  if (hiddenLead) {
    warnings.push({ code: "DUPLICATE_LEAD", message: "A lead with this email already exists." });
  }
  for (const contact of contacts) {
    warnings.push({
      code: "DUPLICATE_CONTACT",
      message: "A contact with this email already exists.",
      contact: { id: contact.id, name: contact.name, email: normalized },
    });
  }
  return warnings;
}

function emptyToNull(value: string | null | undefined) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function leadData(input: LeadWrite, email: string): Prisma.LeadCreateInput {
  return {
    name: input.contact.trim(),
    email,
    company: emptyToNull(input.company),
    country: emptyToNull(input.country),
    clientType: emptyToNull(input.clientType),
    niche: emptyToNull(input.niche),
    channel: emptyToNull(input.channel),
    source: input.source?.trim() || "Manual",
    score: leadScore({ status: "NEW", source: input.source?.trim() || "Manual", monthlyBudget: null }),
    dealValue: Math.max(0, Math.round(input.value ?? 0)),
    notes: emptyToNull(input.notes),
    nextFollowUp: input.nextFollowUp ? startOfDay(input.nextFollowUp) : null,
    ...(input.ownerId ? { owner: { connect: { id: input.ownerId } } } : {}),
    ...(input.companyId ? { companyAccount: { connect: { id: input.companyId } } } : {}),
    ...(input.contactId ? { contactRecord: { connect: { id: input.contactId } } } : {}),
  };
}
