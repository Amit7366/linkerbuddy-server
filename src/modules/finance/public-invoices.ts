import { randomBytes } from "node:crypto";
import type { Invoice, InvoiceLine } from "@prisma/client";
import { env } from "@/config/env.js";
import { recordAudit } from "@/lib/audit.js";
import { compareToken, hashToken } from "@/lib/password.js";
import { prisma } from "@/lib/prisma.js";
import { AppError } from "@/utils/appError.js";
import { getCompanySettings } from "@/modules/crm/company-settings.js";

const SITE = env.CLIENT_URL.replace(/\/$/, "");

export type PublicInvoiceLine = {
  description: string;
  quantity: number;
  unitPriceCents: number;
  discountCents: number;
  lineTotalCents: number;
};

export type PublicInvoice = {
  number: string;
  status: Invoice["status"];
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
  viewedAt: string | null;
  billToName: string;
  billToLines: string[];
  seller: {
    legalName: string;
    email: string;
    phone: string;
    addressLine1: string;
    addressLine2: string | null;
    city: string;
    state: string;
    postalCode: string;
    country: string;
  };
  lines: PublicInvoiceLine[];
};

type InvoiceWithPublic = Invoice & {
  lines: InvoiceLine[];
  company: {
    name: string;
    email: string | null;
    phone: string | null;
    website: string | null;
    country: string | null;
  };
  contact: { name: string; title: string | null } | null;
};

const publicInclude = {
  lines: { orderBy: [{ position: "asc" as const }, { id: "asc" as const }] },
  company: { select: { name: true, email: true, phone: true, website: true, country: true } },
  contact: { select: { name: true, title: true } },
};

export async function issuePublicInvoiceToken() {
  const token = randomBytes(32).toString("hex");
  const hash = await hashToken(token);
  return { token, hash, publicUrl: `${SITE}/invoice/${token}` };
}

function dateOnly(value: Date) {
  return value.toISOString().slice(0, 10);
}

function publicNotFound(): never {
  throw new AppError("Invoice not found", 404, "NOT_FOUND");
}

async function findByPublicToken(token: string): Promise<InvoiceWithPublic> {
  if (!/^[a-f0-9]{64}$/i.test(token)) publicNotFound();
  const hash = await hashToken(token);
  const row = await prisma.invoice.findUnique({
    where: { publicTokenHash: hash },
    include: publicInclude,
  });
  if (!row?.publicTokenHash) publicNotFound();
  const matches = await compareToken(token, row.publicTokenHash);
  if (!matches) publicNotFound();
  if (row.status === "DRAFT" || row.status === "CANCELLED") publicNotFound();
  return row;
}

async function presentPublic(row: InvoiceWithPublic): Promise<PublicInvoice> {
  const settings = await getCompanySettings();
  const billToLines: string[] = [];
  if (row.contact?.name && row.contact.name !== row.company.name) {
    billToLines.push(row.contact.name + (row.contact.title ? ` · ${row.contact.title}` : ""));
  }
  if (row.company.email) billToLines.push(row.company.email);
  if (row.company.phone) billToLines.push(row.company.phone);
  if (row.company.website) billToLines.push(row.company.website);
  if (row.company.country) billToLines.push(row.company.country);

  return {
    number: row.number ?? "Invoice",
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
    paidCents: row.paidCents,
    viewedAt: row.viewedAt?.toISOString() ?? null,
    billToName: row.company.name,
    billToLines,
    seller: {
      legalName: settings.legalName,
      email: settings.email,
      phone: settings.phone,
      addressLine1: settings.addressLine1,
      addressLine2: settings.addressLine2,
      city: settings.city,
      state: settings.state,
      postalCode: settings.postalCode,
      country: settings.country,
    },
    lines: [...row.lines]
      .sort((a, b) => a.position - b.position)
      .map((line) => ({
        description: line.description,
        quantity: line.quantity,
        unitPriceCents: line.unitPriceCents,
        discountCents: line.discountCents,
        lineTotalCents: line.lineTotalCents,
      })),
  };
}

async function markSentAsViewed(row: InvoiceWithPublic): Promise<InvoiceWithPublic> {
  if (row.status !== "SENT") return row;
  const viewedAt = row.viewedAt ?? new Date();
  const updated = await prisma.$transaction(async (tx) => {
    const next = await tx.invoice.update({
      where: { id: row.id },
      data: { status: "VIEWED", viewedAt },
      include: publicInclude,
    });
    if (row.leadId) {
      await tx.crmActivity.create({
        data: {
          leadId: row.leadId,
          label: `Invoice ${next.number ?? next.id} viewed`,
        },
      });
    }
    await recordAudit(tx, {
      actorId: null,
      action: "invoice.viewed",
      entityType: "Invoice",
      entityId: next.id,
      before: { status: row.status, viewedAt: row.viewedAt?.toISOString() ?? null },
      after: { status: next.status, viewedAt: next.viewedAt?.toISOString() ?? null },
    });
    return next;
  });
  return updated;
}

export async function getPublicInvoice(token: string): Promise<PublicInvoice> {
  const row = await findByPublicToken(token);
  const viewed = await markSentAsViewed(row);
  return presentPublic(viewed);
}

export async function markPublicInvoiceViewed(token: string): Promise<PublicInvoice> {
  const row = await findByPublicToken(token);
  const viewed = await markSentAsViewed(row);
  return presentPublic(viewed);
}
