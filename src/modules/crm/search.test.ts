import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  lead: vi.fn(),
  company: vi.fn(),
  contact: vi.fn(),
  invoice: vi.fn(),
  order: vi.fn(),
  teamMember: vi.fn(),
}));

vi.mock("@/lib/prisma.js", () => ({
  prisma: {
    lead: { findMany: db.lead },
    company: { findMany: db.company },
    contact: { findMany: db.contact },
    invoice: { findMany: db.invoice },
    order: { findMany: db.order },
    teamMember: { findMany: db.teamMember },
  },
}));

import { crmSearch, crmSearchQuerySchema } from "./search.js";

const admin = { role: "ADMIN" as const, access: { userId: "boss", scope: "all" as const } };
const staff = { role: "STAFF" as const, access: { userId: "u1", scope: "own" as const } };

describe("crmSearch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.lead.mockResolvedValue([]);
    db.company.mockResolvedValue([]);
    db.contact.mockResolvedValue([]);
    db.invoice.mockResolvedValue([]);
    db.order.mockResolvedValue([]);
  });

  it("returns the lead and the company with that name, grouped", async () => {
    db.lead.mockResolvedValue([{ id: "l1", name: "Acme Ltd", email: "hi@acme.test", company: "Acme" }]);
    db.company.mockResolvedValue([{ id: "c1", name: "Acme", email: null, country: "UK" }]);
    const result = await crmSearch("acme", admin);
    expect(result.groups.map((group) => group.module)).toEqual(["leads", "companies"]);
    expect(result.groups[0]!.items[0]).toEqual({ id: "l1", title: "Acme Ltd", subtitle: "hi@acme.test · Acme" });
    expect(result.groups[1]!.items[0]).toEqual({ id: "c1", title: "Acme", subtitle: "UK" });
    expect(db.company.mock.calls[0]![0].where).toMatchObject({ deletedAt: null });
  });

  it("limits a staff user to their own invoices, leads, companies, and contacts", async () => {
    await crmSearch("acme", staff);
    const invoiceWhere = db.invoice.mock.calls[0]![0].where;
    expect(invoiceWhere.AND).toContainEqual({ OR: [{ createdById: "u1" }, { lead: { is: { ownerId: "u1" } } }] });
    expect(db.lead.mock.calls[0]![0].where).toMatchObject({ ownerId: "u1" });
    expect(db.company.mock.calls[0]![0].where).toMatchObject({ ownerId: "u1" });
    expect(db.contact.mock.calls[0]![0].where).toMatchObject({ ownerId: "u1" });
  });

  it("does not narrow invoices for roles that read all finance", async () => {
    await crmSearch("INV-0", admin);
    expect(db.invoice.mock.calls[0]![0].where.AND).toHaveLength(1);
    expect(db.lead.mock.calls[0]![0].where.ownerId).toBeUndefined();
  });

  it("leaves out modules the role cannot read", async () => {
    const result = await crmSearch("acme", { role: "CUSTOMER", access: { userId: "c", scope: "own" } });
    expect(result.groups).toEqual([]);
    for (const query of Object.values(db)) expect(query).not.toHaveBeenCalled();
  });

  it("drops empty groups and labels draft invoices", async () => {
    db.invoice.mockResolvedValue([{ id: "i1", number: null, status: "DRAFT", company: { name: "Acme" } }]);
    const result = await crmSearch("acme", admin);
    expect(result.groups).toEqual([
      { module: "invoices", label: "Invoices", items: [{ id: "i1", title: "Draft invoice", subtitle: "Acme · Draft" }] },
    ]);
  });

  it("needs at least two characters", async () => {
    expect(crmSearchQuerySchema.safeParse({ q: " a " }).success).toBe(false);
    expect(crmSearchQuerySchema.safeParse({ q: "ac" }).success).toBe(true);
    expect(await crmSearch("a", admin)).toEqual({ q: "a", groups: [] });
    expect(db.lead).not.toHaveBeenCalled();
  });
});
