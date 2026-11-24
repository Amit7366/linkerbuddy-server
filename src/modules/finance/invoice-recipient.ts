import { prisma } from "@/lib/prisma.js";

export type InvoiceRecipient = {
  to: string | null;
  name: string;
};

/** Resolve contact email, then company email, then lead email. */
export async function resolveInvoiceRecipient(row: {
  company: { name: string; email: string | null };
  contactId: string | null;
  contact: { name: string } | null;
  leadId: string | null;
}): Promise<InvoiceRecipient> {
  if (row.contactId) {
    const points = await prisma.contactPoint.findMany({
      where: { contactId: row.contactId, kind: "EMAIL" },
      orderBy: [{ isPrimary: "desc" }, { id: "asc" }],
      take: 1,
    });
    if (points[0]?.value.trim()) {
      return { to: points[0].value.trim(), name: row.contact?.name || row.company.name };
    }
  }
  if (row.company.email?.trim()) {
    return { to: row.company.email.trim(), name: row.company.name };
  }
  if (row.leadId) {
    const lead = await prisma.lead.findUnique({
      where: { id: row.leadId },
      select: { email: true, name: true },
    });
    if (lead?.email.trim()) {
      return { to: lead.email.trim(), name: lead.name || row.company.name };
    }
  }
  return { to: null, name: row.company.name };
}
