import { z } from "zod";

export const expenseRecurringTemplateSchema = z.object({
  categoryId: z.string().min(1),
  vendorName: z.string().trim().min(1).max(160),
  amountCents: z.number().int().positive(),
  taxCents: z.number().int().min(0).default(0),
  paymentMethodId: z.string().min(1).nullable().optional(),
  companyId: z.string().min(1).nullable().optional(),
  orderId: z.string().min(1).nullable().optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
});

export type ExpenseRecurringTemplate = z.infer<typeof expenseRecurringTemplateSchema>;

export function parseExpenseRecurringTemplate(value: unknown): ExpenseRecurringTemplate {
  return expenseRecurringTemplateSchema.parse(value);
}

const invoiceRecurringLineSchema = z.object({
  description: z.string().trim().min(1).max(500),
  quantity: z.number().int().positive(),
  unitPriceCents: z.number().int().min(0),
  discountCents: z.number().int().min(0).optional(),
  taxBps: z.number().int().min(0).max(100_000).optional(),
  listingId: z.number().int().positive().nullable().optional(),
  serviceType: z
    .enum(["GUEST_POST", "LINK_INSERT", "BRAND_PROMOTION", "PRESS_NEWS", "SIDEBAR_LINK", "BANNER_ADS"])
    .nullable()
    .optional(),
});

export const invoiceRecurringTemplateSchema = z.object({
  companyId: z.string().min(1),
  contactId: z.string().min(1).nullable().optional(),
  leadId: z.string().min(1).nullable().optional(),
  currency: z.string().trim().min(3).max(8),
  notes: z.string().trim().max(4000).nullable().optional(),
  terms: z.string().trim().max(2000).nullable().optional(),
  /** Days after issue date for the due date. */
  paymentTermsDays: z.number().int().min(0).max(3650),
  /** Default false: create a draft only (F-047). */
  autoSend: z.boolean().default(false),
  lines: z.array(invoiceRecurringLineSchema).min(1),
});

export type InvoiceRecurringTemplate = z.infer<typeof invoiceRecurringTemplateSchema>;

export function parseInvoiceRecurringTemplate(value: unknown): InvoiceRecurringTemplate {
  return invoiceRecurringTemplateSchema.parse(value);
}
