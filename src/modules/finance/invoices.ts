import type { Invoice, InvoiceLine, InvoiceStatus, Lead, Prisma, Role } from "@prisma/client";
import { prisma } from "@/lib/prisma.js";
import { recordAudit } from "@/lib/audit.js";
import { allocateNumber } from "@/lib/document-sequence.js";
import { sendQuietMail } from "@/lib/mailer.js";
import { hasPermission } from "@/lib/permissions.js";
import { AppError } from "@/utils/appError.js";
import { getCompanySettings } from "@/modules/crm/company-settings.js";
import { renderInvoiceSentEmail } from "@/modules/crm/email-templates.js";
import { addOneMonthKey, dateKeyFromUtcDate } from "@/lib/calendar-date.js";
import { invoicePdfFilename, renderInvoicePdf } from "./invoice-pdf.js";
import { resolveInvoiceRecipient } from "./invoice-recipient.js";
import { issuePublicInvoiceToken } from "./public-invoices.js";
import { assertTotalsMatch, computeInvoiceTotals } from "./invoice-totals.js";
import type { InvoiceRecurringTemplate } from "./recurring-template.js";
import type {
  CreateInvoiceFromOrderInput,
  CreateInvoiceInput,
  ListInvoicesQuery,
  UpdateInvoiceInput,
} from "./finance.validation.js";

type Actor = { actorId?: string | null; ip?: string | null };
type Viewer = { userId: string; role: Role };

export type InvoiceListItem = {
  id: string;
  number: string | null;
  status: InvoiceStatus;
  companyId: string;
  companyName: string;
  currency: string;
  issueDate: string;
  dueDate: string;
  totalCents: number;
  paidCents: number;
  creditedCents: number;
  createdAt: string;
};

export type InvoiceLineView = {
  id: string;
  position: number;
  description: string;
  quantity: number;
  unitPriceCents: number;
  discountCents: number;
  taxBps: number;
  lineTotalCents: number;
  listingId: number | null;
  serviceType: InvoiceLine["serviceType"];
};

export type InvoiceView = {
  id: string;
  number: string | null;
  status: InvoiceStatus;
  companyId: string;
  contactId: string | null;
  leadId: string | null;
  orderId: string | null;
  quoteId: string | null;
  currency: string;
  issueDate: string;
  dueDate: string;
  notes: string | null;
  terms: string | null;
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  paidCents: number;
  creditedCents: number;
  createdById: string | null;
  createdAt: string;
  updatedAt: string;
  lines: InvoiceLineView[];
};

function dateOnly(value: Date) {
  return value.toISOString().slice(0, 10);
}

function parseDateOnly(value: string | undefined, fallback: Date) {
  if (!value) return fallback;
  const day = value.includes("T") ? value.slice(0, 10) : value;
  const parsed = new Date(`${day}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError("Invalid date", 400, "VALIDATION_ERROR");
  }
  return parsed;
}

function addDays(base: Date, days: number) {
  const next = new Date(base);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function presentLine(row: InvoiceLine): InvoiceLineView {
  return {
    id: row.id,
    position: row.position,
    description: row.description,
    quantity: row.quantity,
    unitPriceCents: row.unitPriceCents,
    discountCents: row.discountCents,
    taxBps: row.taxBps,
    lineTotalCents: row.lineTotalCents,
    listingId: row.listingId,
    serviceType: row.serviceType,
  };
}

function present(
  row: Invoice & { lines: InvoiceLine[]; creditNotes?: Array<{ amountCents: number }> },
): InvoiceView {
  const creditedCents = (row.creditNotes ?? []).reduce((sum, note) => sum + note.amountCents, 0);
  return {
    id: row.id,
    number: row.number,
    status: row.status,
    companyId: row.companyId,
    contactId: row.contactId,
    leadId: row.leadId,
    orderId: row.orderId,
    quoteId: row.quoteId,
    currency: row.currency,
    issueDate: dateOnly(row.issueDate),
    dueDate: dateOnly(row.dueDate),
    notes: row.notes,
    terms: row.terms,
    subtotalCents: row.subtotalCents,
    discountCents: row.discountCents,
    taxCents: row.taxCents,
    totalCents: row.totalCents,
    paidCents: row.paidCents,
    creditedCents,
    createdById: row.createdById,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    lines: [...row.lines].sort((a, b) => a.position - b.position).map(presentLine),
  };
}

function snapshot(view: InvoiceView): Prisma.InputJsonObject {
  return {
    id: view.id,
    number: view.number,
    status: view.status,
    companyId: view.companyId,
    totalCents: view.totalCents,
    subtotalCents: view.subtotalCents,
    discountCents: view.discountCents,
    taxCents: view.taxCents,
    lineCount: view.lines.length,
  };
}

async function assertCompany(companyId: string) {
  const company = await prisma.company.findFirst({
    where: { id: companyId, deletedAt: null },
    select: { id: true },
  });
  if (!company) throw new AppError("Company not found", 404, "NOT_FOUND");
}

async function assertOptionalRefs(input: {
  contactId?: string | null;
  leadId?: string | null;
}) {
  if (input.contactId) {
    const contact = await prisma.contact.findFirst({
      where: { id: input.contactId, deletedAt: null },
      select: { id: true },
    });
    if (!contact) throw new AppError("Contact not found", 404, "NOT_FOUND");
  }
  if (input.leadId) {
    const lead = await prisma.lead.findUnique({ where: { id: input.leadId }, select: { id: true } });
    if (!lead) throw new AppError("Lead not found", 404, "NOT_FOUND");
  }
}

async function assertCanViewInvoice(invoice: Invoice, viewer: Viewer) {
  if (hasPermission(viewer.role, "finance:read") || hasPermission(viewer.role, "finance:write")) {
    return;
  }
  if (!hasPermission(viewer.role, "invoices:read")) {
    throw new AppError("Insufficient permissions", 403, "FORBIDDEN");
  }
  if (invoice.createdById === viewer.userId) return;
  if (invoice.leadId) {
    const lead = await prisma.lead.findUnique({
      where: { id: invoice.leadId },
      select: { ownerId: true },
    });
    if (lead?.ownerId === viewer.userId) return;
  }
  throw new AppError("Insufficient permissions", 403, "FORBIDDEN");
}

/** Bake quote markup into unit prices and nudge the last line so the sum equals amountCents. */
function unitPricesMatchingQuoteAmount(
  lines: { priceCents: number }[],
  markup: number,
  amountCents: number,
): number[] {
  const factor = 1 + markup / 100;
  const prices = lines.map((line) => Math.round(line.priceCents * factor));
  if (!prices.length) return prices;
  const sum = prices.reduce((total, value) => total + value, 0);
  const last = prices.length - 1;
  prices[last] = prices[last]! + (amountCents - sum);
  if (prices[last]! < 0) {
    throw new AppError("Could not allocate quote markup to invoice lines", 500, "QUOTE_TOTAL_MISMATCH");
  }
  return prices;
}

async function findOrCreateCompanyByName(input: {
  name: string;
  website?: string | null;
  email?: string | null;
  phone?: string | null;
  country?: string | null;
  ownerId?: string | null;
}) {
  const name = input.name.trim().slice(0, 160);
  if (!name) {
    throw new AppError("Link a company before creating an invoice", 400, "COMPANY_REQUIRED");
  }
  const existing = await prisma.company.findFirst({
    where: { name: { equals: name, mode: "insensitive" }, deletedAt: null },
    orderBy: { id: "asc" },
    select: { id: true },
  });
  if (existing) return existing.id;
  const created = await prisma.company.create({
    data: {
      name,
      website: input.website ?? null,
      email: input.email ?? null,
      phone: input.phone ?? null,
      country: input.country ?? null,
      type: "BUYER",
      ownerId: input.ownerId ?? null,
    },
    select: { id: true },
  });
  return created.id;
}

async function resolveCompanyIdForLead(lead: Lead, actorId: string | null | undefined) {
  if (lead.companyId) {
    const linked = await prisma.company.findFirst({
      where: { id: lead.companyId, deletedAt: null },
      select: { id: true },
    });
    if (linked) return linked.id;
  }

  const name = lead.company?.trim() || lead.name.trim();
  const companyId = await findOrCreateCompanyByName({
    name,
    website: lead.website,
    email: lead.email,
    phone: lead.phone,
    country: lead.country,
    ownerId: lead.ownerId ?? actorId ?? null,
  });
  if (lead.companyId !== companyId) {
    await prisma.lead.update({ where: { id: lead.id }, data: { companyId } });
  }
  return companyId;
}

async function resolveCompanyIdForOrder(
  order: {
    billingCompany: string | null;
    billingName: string;
    billingEmail: string;
    billingPhone: string;
    country: string;
    crmLead: Lead | null;
  },
  actorId: string | null | undefined,
) {
  if (order.crmLead) {
    return resolveCompanyIdForLead(order.crmLead, actorId);
  }
  return findOrCreateCompanyByName({
    name: order.billingCompany?.trim() || order.billingName.trim(),
    email: order.billingEmail,
    phone: order.billingPhone,
    country: order.country,
    ownerId: actorId ?? null,
  });
}

const invoiceInclude = {
  lines: { orderBy: [{ position: "asc" as const }, { id: "asc" as const }] },
  creditNotes: { select: { amountCents: true } },
};

function paymentTermsDaysBetween(issueDate: Date, dueDate: Date) {
  const ms = dueDate.getTime() - issueDate.getTime();
  return Math.max(0, Math.round(ms / 86_400_000));
}

export async function createDraftInvoice(input: CreateInvoiceInput, actor: Actor) {
  await assertCompany(input.companyId);
  await assertOptionalRefs(input);

  const settings = await getCompanySettings();
  const issueDate = parseDateOnly(input.issueDate, new Date());
  const dueDate = parseDateOnly(input.dueDate, addDays(issueDate, settings.paymentTermsDays));
  if (dueDate < issueDate) {
    throw new AppError("Due date cannot be before the issue date", 400, "VALIDATION_ERROR");
  }

  const totals = computeInvoiceTotals(input.lines, { defaultTaxBps: settings.defaultTaxBps });
  assertTotalsMatch(totals, input);
  const repeatMonthly = Boolean(input.repeatMonthly);
  const notes = input.notes === undefined ? null : input.notes?.trim() || null;
  const terms = input.terms === undefined ? null : input.terms?.trim() || null;
  const currency = (input.currency ?? settings.currency).toLowerCase();

  const created = await prisma.$transaction(async (tx) => {
    const row = await tx.invoice.create({
      data: {
        status: "DRAFT",
        number: null,
        companyId: input.companyId,
        contactId: input.contactId ?? null,
        leadId: input.leadId ?? null,
        currency,
        issueDate,
        dueDate,
        notes,
        terms,
        subtotalCents: totals.subtotalCents,
        discountCents: totals.discountCents,
        taxCents: totals.taxCents,
        totalCents: totals.totalCents,
        paidCents: 0,
        createdById: actor.actorId ?? null,
        lines: {
          create: totals.lines.map((line) => ({
            position: line.position,
            description: line.description,
            quantity: line.quantity,
            unitPriceCents: line.unitPriceCents,
            discountCents: line.discountCents,
            taxBps: line.taxBps,
            lineTotalCents: line.lineTotalCents,
            listingId: line.listingId,
            serviceType: line.serviceType,
          })),
        },
      },
      include: invoiceInclude,
    });

    let recurringRuleId: string | null = null;
    if (repeatMonthly) {
      const template: InvoiceRecurringTemplate = {
        companyId: input.companyId,
        contactId: input.contactId ?? null,
        leadId: input.leadId ?? null,
        currency,
        notes,
        terms,
        paymentTermsDays: paymentTermsDaysBetween(issueDate, dueDate),
        autoSend: false,
        lines: input.lines.map((line) => ({
          description: line.description,
          quantity: line.quantity,
          unitPriceCents: line.unitPriceCents,
          discountCents: line.discountCents,
          taxBps: line.taxBps,
          listingId: line.listingId,
          serviceType: line.serviceType,
        })),
      };
      const nextRunOn = addOneMonthKey(dateKeyFromUtcDate(issueDate));
      const rule = await tx.recurringRule.create({
        data: {
          target: "INVOICE",
          interval: "MONTHLY",
          nextRunOn: new Date(`${nextRunOn}T00:00:00.000Z`),
          template,
          active: true,
          createdById: actor.actorId ?? null,
        },
        select: { id: true },
      });
      recurringRuleId = rule.id;
    }

    const view = present(row);
    await recordAudit(tx, {
      actorId: actor.actorId,
      action: "invoice.create",
      entityType: "Invoice",
      entityId: row.id,
      after: { ...snapshot(view), recurringRuleId, repeatMonthly },
      ip: actor.ip,
    });
    return view;
  });

  return created;
}

export async function createInvoiceFromQuote(quoteId: string, actor: Actor) {
  const quote = await prisma.crmQuote.findUnique({
    where: { id: quoteId },
    include: {
      lines: { orderBy: [{ id: "asc" }] },
      lead: true,
    },
  });
  if (!quote) throw new AppError("Quotation not found", 404, "NOT_FOUND");
  if (quote.status !== "ACCEPTED") {
    throw new AppError("Accept the quotation before creating an invoice", 400, "INVALID_STATUS");
  }
  if (!quote.lines.length) {
    throw new AppError("Quotation has no lines", 400, "EMPTY_QUOTE");
  }

  const companyId = await resolveCompanyIdForLead(quote.lead, actor.actorId);
  await assertOptionalRefs({ contactId: quote.lead.contactId, leadId: quote.leadId });

  const settings = await getCompanySettings();
  const issueDate = parseDateOnly(undefined, new Date());
  const dueDate = addDays(issueDate, settings.paymentTermsDays);

  const unitPrices = unitPricesMatchingQuoteAmount(quote.lines, quote.markup, quote.amountCents);
  const lineInputs = quote.lines.map((line, index) => ({
    description: line.domain,
    quantity: 1,
    unitPriceCents: unitPrices[index]!,
    discountCents: 0,
    taxBps: 0,
    listingId: line.listingId,
    serviceType: "GUEST_POST" as const,
  }));

  const totals = computeInvoiceTotals(lineInputs, { defaultTaxBps: 0 });
  if (totals.totalCents !== quote.amountCents) {
    throw new AppError(
      `Invoice total ${totals.totalCents} does not match quote amount ${quote.amountCents}`,
      500,
      "QUOTE_TOTAL_MISMATCH",
    );
  }

  const created = await prisma.$transaction(async (tx) => {
    const row = await tx.invoice.create({
      data: {
        status: "DRAFT",
        number: null,
        companyId,
        contactId: quote.lead.contactId,
        leadId: quote.leadId,
        quoteId: quote.id,
        currency: settings.currency.toLowerCase(),
        issueDate,
        dueDate,
        notes: quote.note?.trim() || null,
        terms: null,
        subtotalCents: totals.subtotalCents,
        discountCents: totals.discountCents,
        taxCents: totals.taxCents,
        totalCents: totals.totalCents,
        paidCents: 0,
        createdById: actor.actorId ?? null,
        lines: {
          create: totals.lines.map((line) => ({
            position: line.position,
            description: line.description,
            quantity: line.quantity,
            unitPriceCents: line.unitPriceCents,
            discountCents: line.discountCents,
            taxBps: line.taxBps,
            lineTotalCents: line.lineTotalCents,
            listingId: line.listingId,
            serviceType: line.serviceType,
          })),
        },
      },
      include: invoiceInclude,
    });

    const view = present(row);
    await recordAudit(tx, {
      actorId: actor.actorId,
      action: "invoice.create.from_quote",
      entityType: "Invoice",
      entityId: row.id,
      after: { ...snapshot(view), quoteId: quote.id, quoteAmountCents: quote.amountCents },
      ip: actor.ip,
    });
    return view;
  });

  return created;
}

export async function createInvoiceFromOrder(
  orderId: string,
  input: CreateInvoiceFromOrderInput,
  actor: Actor,
) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      items: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
      crmLead: true,
    },
  });
  if (!order) throw new AppError("Order not found", 404, "NOT_FOUND");
  if (!order.items.length) {
    throw new AppError("Order has no lines", 400, "EMPTY_ORDER");
  }

  const zeroPriced = order.items.find((item) => item.unitPriceCents === 0);
  if (zeroPriced) {
    throw new AppError(
      `Order line "${zeroPriced.domain}" has a unit price of 0. Set a price before creating an invoice.`,
      400,
      "ZERO_PRICE",
    );
  }

  const openInvoices = await prisma.invoice.count({
    where: { orderId: order.id, status: { not: "CANCELLED" } },
  });
  if (openInvoices > 0 && !input.allowAnother) {
    throw new AppError(
      "This order already has an open invoice. Confirm to create another.",
      409,
      "OPEN_INVOICE_EXISTS",
    );
  }

  const companyId = await resolveCompanyIdForOrder(order, actor.actorId);
  const leadId = order.crmLeadId;
  const contactId = order.crmLead?.contactId ?? null;
  await assertOptionalRefs({ contactId, leadId });

  const settings = await getCompanySettings();
  const issueDate = parseDateOnly(undefined, new Date());
  const dueDate = addDays(issueDate, settings.paymentTermsDays);

  const lineInputs = order.items.map((item) => ({
    description: item.domain,
    quantity: item.quantity,
    unitPriceCents: item.unitPriceCents,
    discountCents: 0,
    taxBps: 0,
    listingId: item.listingId,
    serviceType: item.serviceType,
  }));

  const totals = computeInvoiceTotals(lineInputs, { defaultTaxBps: 0 });

  const created = await prisma.$transaction(async (tx) => {
    const row = await tx.invoice.create({
      data: {
        status: "DRAFT",
        number: null,
        companyId,
        contactId,
        leadId,
        orderId: order.id,
        quoteId: order.crmQuoteId,
        currency: (order.currency || settings.currency).toLowerCase(),
        issueDate,
        dueDate,
        notes: order.notes?.trim() || null,
        terms: null,
        subtotalCents: totals.subtotalCents,
        discountCents: totals.discountCents,
        taxCents: totals.taxCents,
        totalCents: totals.totalCents,
        paidCents: 0,
        createdById: actor.actorId ?? null,
        lines: {
          create: totals.lines.map((line) => ({
            position: line.position,
            description: line.description,
            quantity: line.quantity,
            unitPriceCents: line.unitPriceCents,
            discountCents: line.discountCents,
            taxBps: line.taxBps,
            lineTotalCents: line.lineTotalCents,
            listingId: line.listingId,
            serviceType: line.serviceType,
          })),
        },
      },
      include: invoiceInclude,
    });

    const view = present(row);
    await recordAudit(tx, {
      actorId: actor.actorId,
      action: "invoice.create.from_order",
      entityType: "Invoice",
      entityId: row.id,
      after: { ...snapshot(view), orderId: order.id, allowAnother: Boolean(input.allowAnother) },
      ip: actor.ip,
    });
    return view;
  });

  return created;
}

export function canReadAllInvoices(role: Role) {
  return hasPermission(role, "finance:read") || hasPermission(role, "finance:write");
}

export function ownInvoiceWhere(userId: string): Prisma.InvoiceWhereInput {
  return {
    OR: [{ createdById: userId }, { lead: { is: { ownerId: userId } } }],
  };
}

export async function listInvoices(query: ListInvoicesQuery, viewer: Viewer) {
  if (!canReadAllInvoices(viewer.role) && !hasPermission(viewer.role, "invoices:read")) {
    throw new AppError("Insufficient permissions", 403, "FORBIDDEN");
  }

  const filters: Prisma.InvoiceWhereInput[] = [];
  if (query.status) filters.push({ status: query.status });
  if (query.q?.trim()) {
    const q = query.q.trim();
    filters.push({
      OR: [
        { number: { contains: q, mode: "insensitive" } },
        { company: { name: { contains: q, mode: "insensitive" } } },
      ],
    });
  }
  if (!canReadAllInvoices(viewer.role)) {
    filters.push(ownInvoiceWhere(viewer.userId));
  }

  const where: Prisma.InvoiceWhereInput = filters.length ? { AND: filters } : {};
  const skip = (query.page - 1) * query.limit;
  const [total, rows] = await Promise.all([
    prisma.invoice.count({ where }),
    prisma.invoice.findMany({
      where,
      include: {
        company: { select: { name: true } },
        creditNotes: { select: { amountCents: true } },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip,
      take: query.limit,
    }),
  ]);

  return {
    items: rows.map(
      (row): InvoiceListItem => ({
        id: row.id,
        number: row.number,
        status: row.status,
        companyId: row.companyId,
        companyName: row.company.name,
        currency: row.currency,
        issueDate: dateOnly(row.issueDate),
        dueDate: dateOnly(row.dueDate),
        totalCents: row.totalCents,
        paidCents: row.paidCents,
        creditedCents: row.creditNotes.reduce((sum, note) => sum + note.amountCents, 0),
        createdAt: row.createdAt.toISOString(),
      }),
    ),
    page: query.page,
    limit: query.limit,
    total,
  };
}

export async function getInvoice(id: string, viewer: Viewer) {
  const row = await prisma.invoice.findUnique({
    where: { id },
    include: invoiceInclude,
  });
  if (!row) throw new AppError("Invoice not found", 404, "NOT_FOUND");
  await assertCanViewInvoice(row, viewer);
  return present(row);
}

export async function getInvoicePdf(id: string, viewer: Viewer) {
  const row = await prisma.invoice.findUnique({
    where: { id },
    include: {
      ...invoiceInclude,
      company: { select: { name: true, email: true, phone: true, website: true, country: true } },
      contact: { select: { name: true, title: true } },
    },
  });
  if (!row) throw new AppError("Invoice not found", 404, "NOT_FOUND");
  await assertCanViewInvoice(row, viewer);

  const settings = await getCompanySettings();
  const billToLines: string[] = [];
  if (row.contact?.name && row.contact.name !== row.company.name) {
    billToLines.push(row.contact.name + (row.contact.title ? ` · ${row.contact.title}` : ""));
  }
  if (row.company.email) billToLines.push(row.company.email);
  if (row.company.phone) billToLines.push(row.company.phone);
  if (row.company.website) billToLines.push(row.company.website);
  if (row.company.country) billToLines.push(row.company.country);

  const buffer = await renderInvoicePdf({
    number: row.number,
    status: row.status,
    currency: row.currency,
    issueDate: dateOnly(row.issueDate),
    dueDate: dateOnly(row.dueDate),
    notes: row.notes,
    terms: row.terms,
    subtotalCents: row.subtotalCents,
    discountCents: row.discountCents,
    taxCents: row.taxCents,
    totalCents: row.totalCents,
    billToName: row.company.name,
    billToLines,
    lines: [...row.lines]
      .sort((a, b) => a.position - b.position)
      .map((line) => ({
        description: line.description,
        quantity: line.quantity,
        unitPriceCents: line.unitPriceCents,
        discountCents: line.discountCents,
        taxBps: line.taxBps,
        lineTotalCents: line.lineTotalCents,
      })),
    seller: settings,
  });

  return {
    buffer,
    filename: invoicePdfFilename(row.number, row.id),
  };
}

function moneyLabel(cents: number, currency: string) {
  const code = currency.trim().toUpperCase() || "USD";
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: code }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${code}`;
  }
}

export type SendInvoiceResult = InvoiceView & {
  emailSent: boolean;
  emailError: string | null;
  publicUrl: string | null;
};

export async function sendInvoice(id: string, actor: Actor, viewer: Viewer): Promise<SendInvoiceResult> {
  const existing = await prisma.invoice.findUnique({
    where: { id },
    include: {
      ...invoiceInclude,
      company: { select: { name: true, email: true } },
      contact: { select: { name: true } },
    },
  });
  if (!existing) throw new AppError("Invoice not found", 404, "NOT_FOUND");
  if (existing.status === "CANCELLED") {
    throw new AppError("A cancelled invoice cannot be sent", 400, "INVALID_STATUS");
  }
  if (!existing.lines.length) {
    throw new AppError("Add at least one invoice line before sending", 400, "VALIDATION_ERROR");
  }

  const firstSend = existing.status === "DRAFT";
  const previousNumber = existing.number;
  const previousStatus = existing.status;
  const issuedToken = existing.publicTokenHash ? null : await issuePublicInvoiceToken();

  const sent = await prisma.$transaction(async (tx) => {
    const number = existing.number ?? (await allocateNumber(tx, "invoice"));
    const row = await tx.invoice.update({
      where: { id },
      data: {
        number,
        status: firstSend ? "SENT" : undefined,
        sentAt: firstSend || !existing.sentAt ? new Date() : undefined,
        publicTokenHash: issuedToken?.hash,
      },
      include: invoiceInclude,
    });

    if (existing.leadId) {
      await tx.crmActivity.create({
        data: {
          leadId: existing.leadId,
          label: firstSend ? `Invoice ${number} sent` : `Invoice ${number} resent`,
        },
      });
    }

    const view = present(row);
    await recordAudit(tx, {
      actorId: actor.actorId,
      action: firstSend ? "invoice.send" : "invoice.resend",
      entityType: "Invoice",
      entityId: row.id,
      before: { status: previousStatus, number: previousNumber },
      after: { status: view.status, number: view.number },
      ip: actor.ip,
    });
    return view;
  });

  const recipient = await resolveInvoiceRecipient(existing);
  let emailSent = false;
  let emailError: string | null = null;

  if (!recipient.to) {
    emailError = "No email address on the contact, company, or lead";
  } else {
    try {
      const { buffer, filename } = await getInvoicePdf(id, viewer);
      const settings = await getCompanySettings();
      const copy = await renderInvoiceSentEmail({
        recipientName: recipient.name,
        invoiceNumber: sent.number ?? "Invoice",
        issueDate: sent.issueDate,
        dueDate: sent.dueDate,
        totalLabel: moneyLabel(sent.totalCents, sent.currency),
        sellerName: settings.legalName,
        publicUrl: issuedToken?.publicUrl,
      });
      emailSent = await sendQuietMail({
        to: recipient.to,
        subject: copy.subject,
        text: copy.text,
        html: copy.html,
        attachments: [{ filename, content: buffer, contentType: "application/pdf" }],
      });
      if (!emailSent) {
        emailError = "The invoice was saved, but the email could not be sent";
      }
    } catch (error) {
      emailSent = false;
      emailError = error instanceof Error ? error.message : "The invoice was saved, but the email could not be sent";
    }
  }

  return { ...sent, emailSent, emailError, publicUrl: issuedToken?.publicUrl ?? null };
}

export async function updateDraftInvoice(id: string, input: UpdateInvoiceInput, actor: Actor) {
  const existing = await prisma.invoice.findUnique({
    where: { id },
    include: invoiceInclude,
  });
  if (!existing) throw new AppError("Invoice not found", 404, "NOT_FOUND");
  if (existing.status !== "DRAFT") {
    throw new AppError("Only draft invoices can be edited", 400, "NOT_DRAFT");
  }

  const companyId = input.companyId ?? existing.companyId;
  await assertCompany(companyId);
  await assertOptionalRefs({
    contactId: input.contactId === undefined ? existing.contactId : input.contactId,
    leadId: input.leadId === undefined ? existing.leadId : input.leadId,
  });

  const settings = await getCompanySettings();
  const issueDate = parseDateOnly(
    input.issueDate,
    existing.issueDate instanceof Date ? existing.issueDate : new Date(existing.issueDate),
  );
  const dueDate = parseDateOnly(
    input.dueDate,
    existing.dueDate instanceof Date ? existing.dueDate : new Date(existing.dueDate),
  );
  if (dueDate < issueDate) {
    throw new AppError("Due date cannot be before the issue date", 400, "VALIDATION_ERROR");
  }

  const lineSource =
    input.lines ??
    existing.lines.map((line) => ({
      description: line.description,
      quantity: line.quantity,
      unitPriceCents: line.unitPriceCents,
      discountCents: line.discountCents,
      taxBps: line.taxBps,
      listingId: line.listingId,
      serviceType: line.serviceType,
    }));
  const totals = computeInvoiceTotals(lineSource, {
    defaultTaxBps: input.lines ? settings.defaultTaxBps : 0,
  });
  assertTotalsMatch(totals, input);

  const before = present(existing);
  const updated = await prisma.$transaction(async (tx) => {
    await tx.invoiceLine.deleteMany({ where: { invoiceId: id } });
    const row = await tx.invoice.update({
      where: { id },
      data: {
        companyId,
        contactId: input.contactId === undefined ? undefined : input.contactId,
        leadId: input.leadId === undefined ? undefined : input.leadId,
        currency: input.currency === undefined ? undefined : input.currency.toLowerCase(),
        issueDate,
        dueDate,
        notes: input.notes === undefined ? undefined : input.notes?.trim() || null,
        terms: input.terms === undefined ? undefined : input.terms?.trim() || null,
        subtotalCents: totals.subtotalCents,
        discountCents: totals.discountCents,
        taxCents: totals.taxCents,
        totalCents: totals.totalCents,
        lines: {
          create: totals.lines.map((line) => ({
            position: line.position,
            description: line.description,
            quantity: line.quantity,
            unitPriceCents: line.unitPriceCents,
            discountCents: line.discountCents,
            taxBps: line.taxBps,
            lineTotalCents: line.lineTotalCents,
            listingId: line.listingId,
            serviceType: line.serviceType,
          })),
        },
      },
      include: invoiceInclude,
    });

    const view = present(row);
    await recordAudit(tx, {
      actorId: actor.actorId,
      action: "invoice.update",
      entityType: "Invoice",
      entityId: row.id,
      before: snapshot(before),
      after: snapshot(view),
      ip: actor.ip,
    });
    return view;
  });

  return updated;
}
