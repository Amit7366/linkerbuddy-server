import { z } from "zod";

export const paymentMethodTypes = [
  "CASH",
  "BANK",
  "CARD",
  "BKASH",
  "NAGAD",
  "PAYPAL",
  "STRIPE",
  "CHEQUE",
  "OTHER",
  "CREDIT",
] as const;

export const listPaymentMethodsQuerySchema = z.object({
  active: z
    .enum(["1", "true", "0", "false"])
    .optional()
    .transform((value) => {
      if (value === undefined) return undefined;
      return value === "1" || value === "true";
    }),
});

export const createPaymentMethodSchema = z.object({
  name: z.string().trim().min(1).max(80),
  type: z.enum(paymentMethodTypes),
  details: z.string().trim().max(500).nullable().optional(),
  active: z.boolean().optional(),
  isDefault: z.boolean().optional(),
});

export const updatePaymentMethodSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    type: z.enum(paymentMethodTypes).optional(),
    details: z.string().trim().max(500).nullable().optional(),
    active: z.boolean().optional(),
    isDefault: z.boolean().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, { message: "Provide at least one field" });

export type CreatePaymentMethodInput = z.infer<typeof createPaymentMethodSchema>;
export type UpdatePaymentMethodInput = z.infer<typeof updatePaymentMethodSchema>;

const serviceTypes = [
  "GUEST_POST",
  "LINK_INSERT",
  "BRAND_PROMOTION",
  "PRESS_NEWS",
  "SIDEBAR_LINK",
  "BANNER_ADS",
] as const;

const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .or(z.string().datetime());

const invoiceLineSchema = z.object({
  description: z.string().trim().min(1).max(500),
  quantity: z.number().int().positive(),
  unitPriceCents: z.number().int().min(0),
  discountCents: z.number().int().min(0).optional(),
  taxBps: z.number().int().min(0).max(100_000).optional(),
  listingId: z.number().int().positive().nullable().optional(),
  serviceType: z.enum(serviceTypes).nullable().optional(),
});

const claimedTotalsSchema = {
  subtotalCents: z.number().int().min(0).optional(),
  discountCents: z.number().int().min(0).optional(),
  taxCents: z.number().int().min(0).optional(),
  totalCents: z.number().int().min(0).optional(),
};

export const createInvoiceSchema = z.object({
  companyId: z.string().min(1),
  contactId: z.string().min(1).nullable().optional(),
  leadId: z.string().min(1).nullable().optional(),
  currency: z.string().trim().min(3).max(8).optional(),
  issueDate: dateOnly.optional(),
  dueDate: dateOnly.optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
  terms: z.string().trim().max(2000).nullable().optional(),
  lines: z.array(invoiceLineSchema).min(1),
  /** When true, creates an active monthly RecurringRule (F-047). Drafts are not auto-sent. */
  repeatMonthly: z.boolean().optional(),
  ...claimedTotalsSchema,
});

export const updateInvoiceSchema = z
  .object({
    companyId: z.string().min(1).optional(),
    contactId: z.string().min(1).nullable().optional(),
    leadId: z.string().min(1).nullable().optional(),
    currency: z.string().trim().min(3).max(8).optional(),
    issueDate: dateOnly.optional(),
    dueDate: dateOnly.optional(),
    notes: z.string().trim().max(4000).nullable().optional(),
    terms: z.string().trim().max(2000).nullable().optional(),
    lines: z.array(invoiceLineSchema).min(1).optional(),
    ...claimedTotalsSchema,
  })
  .refine((body) => Object.keys(body).length > 0, { message: "Provide at least one field" });

export type CreateInvoiceInput = z.infer<typeof createInvoiceSchema>;
export type UpdateInvoiceInput = z.infer<typeof updateInvoiceSchema>;

export const invoiceStatuses = [
  "DRAFT",
  "SENT",
  "VIEWED",
  "PARTIALLY_PAID",
  "PAID",
  "OVERDUE",
  "CANCELLED",
] as const;

export const listInvoicesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(invoiceStatuses).optional(),
  q: z.string().trim().max(120).optional(),
});

export type ListInvoicesQuery = z.infer<typeof listInvoicesQuerySchema>;

export const createInvoiceFromOrderSchema = z
  .object({
    allowAnother: z.boolean().optional(),
  })
  .default({});

export type CreateInvoiceFromOrderInput = z.infer<typeof createInvoiceFromOrderSchema>;

export const createPaymentSchema = z.object({
  invoiceId: z.string().min(1),
  amountCents: z.number().int().positive(),
  paidAt: dateOnly.optional(),
  paymentMethodId: z.string().min(1),
  reference: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
  /** When true, cash above the invoice balance is held on ClientCredit. */
  holdRemainderAsCredit: z.boolean().optional(),
});

export type CreatePaymentInput = z.infer<typeof createPaymentSchema>;

export const refundPaymentSchema = z.object({
  amountCents: z.number().int().positive(),
  paidAt: dateOnly.optional(),
  paymentMethodId: z.string().min(1),
  reference: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
});

export type RefundPaymentInput = z.infer<typeof refundPaymentSchema>;

export const createCreditNoteSchema = z.object({
  amountCents: z.number().int().positive(),
  reason: z.string().trim().min(1).max(500),
});

export type CreateCreditNoteInput = z.infer<typeof createCreditNoteSchema>;

export const listPaymentsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  invoiceId: z.string().min(1).optional(),
  companyId: z.string().min(1).optional(),
});

export type ListPaymentsQuery = z.infer<typeof listPaymentsQuerySchema>;

export const idempotencyKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(128);

export const listExpenseCategoriesQuerySchema = listPaymentMethodsQuerySchema;

export const createExpenseCategorySchema = z.object({
  name: z.string().trim().min(1).max(80),
  active: z.boolean().optional(),
});

export const updateExpenseCategorySchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    active: z.boolean().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, { message: "Provide at least one field" });

export type CreateExpenseCategoryInput = z.infer<typeof createExpenseCategorySchema>;
export type UpdateExpenseCategoryInput = z.infer<typeof updateExpenseCategorySchema>;

export const expenseStatuses = ["PENDING", "APPROVED", "REJECTED"] as const;

export const listExpensesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(expenseStatuses).optional(),
  categoryId: z.string().min(1).optional(),
  q: z.string().trim().max(120).optional(),
});

export type ListExpensesQuery = z.infer<typeof listExpensesQuerySchema>;

export const createExpenseSchema = z.object({
  categoryId: z.string().min(1),
  vendorName: z.string().trim().min(1).max(160),
  companyId: z.string().min(1).nullable().optional(),
  orderId: z.string().min(1).nullable().optional(),
  amountCents: z.number().int().positive(),
  taxCents: z.number().int().min(0).optional(),
  expenseDate: dateOnly.optional(),
  paymentMethodId: z.string().min(1).nullable().optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
  /** When true, also creates an active monthly RecurringRule (F-042). */
  repeatMonthly: z.boolean().optional(),
});

export const updateExpenseSchema = z
  .object({
    categoryId: z.string().min(1).optional(),
    vendorName: z.string().trim().min(1).max(160).optional(),
    companyId: z.string().min(1).nullable().optional(),
    orderId: z.string().min(1).nullable().optional(),
    amountCents: z.number().int().positive().optional(),
    taxCents: z.number().int().min(0).optional(),
    expenseDate: dateOnly.optional(),
    paymentMethodId: z.string().min(1).nullable().optional(),
    notes: z.string().trim().max(4000).nullable().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, { message: "Provide at least one field" });

export type CreateExpenseInput = z.infer<typeof createExpenseSchema>;
export type UpdateExpenseInput = z.infer<typeof updateExpenseSchema>;

export const listTransactionsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  sort: z.enum(["postedOn", "-postedOn", "amountCents", "-amountCents"]).optional(),
  q: z.string().trim().max(120).optional(),
  direction: z.enum(["INCOME", "EXPENSE"]).optional(),
  category: z.string().trim().min(1).max(120).optional(),
  paymentMethodId: z.string().min(1).optional(),
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
    .optional(),
  format: z.enum(["json", "csv"]).optional(),
});

export type ListTransactionsQuery = z.infer<typeof listTransactionsQuerySchema>;

export const decideExpenseSchema = z.object({
  decision: z.enum(["APPROVED", "REJECTED"]),
});

export type DecideExpenseInput = z.infer<typeof decideExpenseSchema>;

const adjustmentLineSchema = z.object({
  direction: z.enum(["INCOME", "EXPENSE"]),
  polarity: z.enum(["NORMAL", "REVERSAL"]).optional(),
  category: z.string().trim().min(1).max(80),
  amountCents: z.number().int().positive(),
});

export const createAdjustmentSchema = z.object({
  postedOn: dateOnly.optional(),
  memo: z.string().trim().min(1).max(500),
  companyId: z.string().min(1).nullable().optional(),
  paymentMethodId: z.string().min(1).nullable().optional(),
  lines: z.array(adjustmentLineSchema).min(1).max(2),
});

export type CreateAdjustmentInput = z.infer<typeof createAdjustmentSchema>;

export const overviewQuerySchema = z
  .object({
    from: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
      .optional(),
    to: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
      .optional(),
    period: z.enum(["month", "quarter", "year"]).optional(),
  })
  .superRefine((query, ctx) => {
    if ((query.from && !query.to) || (!query.from && query.to)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Provide both from and to" });
    }
    if (query.from && query.to && query.from > query.to) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "from must be on or before to" });
    }
  });

export type OverviewQuery = z.infer<typeof overviewQuerySchema>;

export const profitAndLossQuerySchema = overviewQuerySchema.and(
  z.object({
    format: z.enum(["json", "csv"]).optional(),
  }),
);

export type ProfitAndLossQuery = z.infer<typeof profitAndLossQuerySchema>;

