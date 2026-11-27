import type { Prisma, Role } from "@prisma/client";
import { z } from "zod";
import { hasPermission } from "@/lib/permissions.js";
import { prisma } from "@/lib/prisma.js";
import { canReadAllInvoices, ownInvoiceWhere } from "@/modules/finance/invoices.js";
import { ownerWhere, type AccessScope } from "./crm.records.js";

/**
 * F-058 / T-092: one search box in the top bar across leads, companies, contacts, invoices, and
 * orders. Each group follows the same rules as that module's own list: a group is left out when
 * the caller cannot read the module, and record scope narrows leads, companies, contacts, and
 * invoices exactly as their list pages do. Orders have no owner, so the orders list rule
 * (`orders:read` sees every order) applies here too.
 */

export const SEARCH_MIN_LENGTH = 2;
export const SEARCH_GROUP_LIMIT = 5;

export const crmSearchQuerySchema = z.object({
  q: z
    .string()
    .trim()
    .min(SEARCH_MIN_LENGTH, `Type at least ${SEARCH_MIN_LENGTH} characters`)
    .max(100, "Search is too long"),
});

export type SearchModule = "leads" | "companies" | "contacts" | "invoices" | "orders";

export type SearchHit = { id: string; title: string; subtitle: string | null };
export type SearchGroup = { module: SearchModule; label: string; items: SearchHit[] };
export type CrmSearchResult = { q: string; groups: SearchGroup[] };

type Searcher = (q: string, viewer: SearchViewer) => Promise<SearchHit[]>;
export type SearchViewer = { role: Role; access: AccessScope };

const insensitive = (q: string) => ({ contains: q, mode: "insensitive" as const });
const joinParts = (...parts: (string | null | undefined)[]) =>
  parts.map((part) => part?.trim()).filter(Boolean).join(" · ") || null;

const searchLeads: Searcher = async (q, { access }) => {
  const rows = await prisma.lead.findMany({
    where: {
      ...(await ownerWhere(access)),
      OR: [{ name: insensitive(q) }, { email: insensitive(q) }, { company: insensitive(q) }],
    },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    take: SEARCH_GROUP_LIMIT,
    select: { id: true, name: true, email: true, company: true },
  });
  return rows.map((row) => ({ id: row.id, title: row.name, subtitle: joinParts(row.email, row.company) }));
};

const searchCompanies: Searcher = async (q, { access }) => {
  const rows = await prisma.company.findMany({
    where: {
      ...(await ownerWhere(access)),
      deletedAt: null,
      OR: [{ name: insensitive(q) }, { email: insensitive(q) }],
    },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: SEARCH_GROUP_LIMIT,
    select: { id: true, name: true, email: true, country: true },
  });
  return rows.map((row) => ({ id: row.id, title: row.name, subtitle: joinParts(row.email, row.country) }));
};

const searchContacts: Searcher = async (q, { access }) => {
  const rows = await prisma.contact.findMany({
    where: {
      ...(await ownerWhere(access)),
      deletedAt: null,
      OR: [{ name: insensitive(q) }, { points: { some: { kind: "EMAIL", value: insensitive(q) } } }],
    },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: SEARCH_GROUP_LIMIT,
    select: {
      id: true,
      name: true,
      company: { select: { name: true } },
      points: { where: { kind: "EMAIL" }, select: { value: true }, orderBy: { isPrimary: "desc" }, take: 1 },
    },
  });
  return rows.map((row) => ({
    id: row.id,
    title: row.name,
    subtitle: joinParts(row.points[0]?.value, row.company?.name),
  }));
};

const searchInvoices: Searcher = async (q, { role, access }) => {
  const filters: Prisma.InvoiceWhereInput[] = [{ OR: [{ number: insensitive(q) }, { company: { name: insensitive(q) } }] }];
  if (!canReadAllInvoices(role)) filters.push(ownInvoiceWhere(access.userId));
  const rows = await prisma.invoice.findMany({
    where: { AND: filters },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: SEARCH_GROUP_LIMIT,
    select: { id: true, number: true, status: true, company: { select: { name: true } } },
  });
  return rows.map((row) => ({
    id: row.id,
    title: row.number ?? "Draft invoice",
    subtitle: joinParts(row.company.name, row.status.charAt(0) + row.status.slice(1).toLowerCase()),
  }));
};

const searchOrders: Searcher = async (q) => {
  const rows = await prisma.order.findMany({
    where: {
      OR: [
        { orderNumber: insensitive(q) },
        { billingName: insensitive(q) },
        { billingCompany: insensitive(q) },
        { billingEmail: insensitive(q) },
      ],
    },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: SEARCH_GROUP_LIMIT,
    select: { id: true, orderNumber: true, billingName: true, billingCompany: true },
  });
  return rows.map((row) => ({ id: row.id, title: row.orderNumber, subtitle: joinParts(row.billingCompany, row.billingName) }));
};

const GROUPS: { module: SearchModule; label: string; canRead: (role: Role) => boolean; run: Searcher }[] = [
  { module: "leads", label: "Leads", canRead: (role) => hasPermission(role, "leads:read"), run: searchLeads },
  { module: "companies", label: "Companies", canRead: (role) => hasPermission(role, "companies:read"), run: searchCompanies },
  { module: "contacts", label: "Contacts", canRead: (role) => hasPermission(role, "contacts:read"), run: searchContacts },
  {
    module: "invoices",
    label: "Invoices",
    canRead: (role) => canReadAllInvoices(role) || hasPermission(role, "invoices:read"),
    run: searchInvoices,
  },
  { module: "orders", label: "Orders", canRead: (role) => hasPermission(role, "orders:read"), run: searchOrders },
];

export async function crmSearch(q: string, viewer: SearchViewer): Promise<CrmSearchResult> {
  const term = q.trim();
  if (term.length < SEARCH_MIN_LENGTH) return { q: term, groups: [] };
  const readable = GROUPS.filter((group) => group.canRead(viewer.role));
  const results = await Promise.all(readable.map((group) => group.run(term, viewer)));
  return {
    q: term,
    groups: readable
      .map((group, index) => ({ module: group.module, label: group.label, items: results[index]! }))
      .filter((group) => group.items.length > 0),
  };
}
