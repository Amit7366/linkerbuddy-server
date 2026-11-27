import { z } from "zod";
import { FulfillmentStage, LeadStatus, PaymentStatus } from "@prisma/client";
import { BODY_MAX, EMAIL_TEMPLATE_KEYS, SUBJECT_MAX } from "@/lib/email-template-tokens.js";

export const listTasksQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(100),
  page: z.coerce.number().int().min(1).default(1),
  sort: z.enum(["dueOn", "-dueOn"]).default("dueOn"),
  filter: z.enum(["open", "done", "overdue", "all", "archived"]).default("open"),
  q: z.string().optional(),
  trashed: z.literal("1").optional(),
});

export const calendarQuerySchema = z
  .object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })
  .superRefine((value, ctx) => {
    if (value.from > value.to) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "The start date must be on or before the end date", path: ["from"] });
    }
    const span = Math.round((Date.parse(`${value.to}T00:00:00Z`) - Date.parse(`${value.from}T00:00:00Z`)) / 86_400_000);
    if (span > 61) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Choose a range of 62 days or less", path: ["to"] });
    }
  });

export const createTaskSchema = z.object({
  title: z.string().trim().min(1).max(180),
  leadId: z.string().min(1).nullable().optional(),
  ownerId: z.string().min(1).nullable().optional(),
  dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  priority: z.enum(["LOW", "MEDIUM", "HIGH"]).default("MEDIUM"),
  description: z.string().trim().max(4000).nullable().optional(),
});

export const taskIdParamSchema = z.object({
  id: z.string().min(1),
});

export const updateTaskSchema = z
  .object({
    title: z.string().trim().min(1).max(180).optional(),
    dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    ownerId: z.string().min(1).nullable().optional(),
    priority: z.enum(["LOW", "MEDIUM", "HIGH"]).optional(),
    description: z.string().trim().max(4000).nullable().optional(),
    done: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: "No task fields to update" });

const leadWriteSchema = z.object({
  contact: z.string().trim().min(1).max(120),
  email: z.string().trim().email().max(200),
  company: z.string().trim().max(120).nullable().optional(),
  country: z.string().trim().max(80).nullable().optional(),
  clientType: z.string().trim().max(80).nullable().optional(),
  niche: z.string().trim().max(80).nullable().optional(),
  channel: z.string().trim().max(40).nullable().optional(),
  source: z.string().trim().max(80).nullable().optional(),
  value: z.coerce.number().int().min(0).max(10_000_000).optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
  nextFollowUp: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  ownerId: z.string().min(1).nullable().optional(),
  companyId: z.string().min(1).nullable().optional(),
  contactId: z.string().min(1).nullable().optional(),
  customFields: z.record(z.string().trim().min(1).max(40), z.union([z.string().max(500), z.number().finite(), z.null()])).optional(),
});

export const WON_REASONS = ["Accepted quote", "Budget approved", "Repeat client", "Referral", "Other"] as const;
export const LOST_REASONS = ["Price", "Timing", "No inventory fit", "Went quiet", "Chose a competitor", "Duplicate", "Other"] as const;

export const createLeadSchema = leadWriteSchema.extend({
  confirmDuplicate: z.boolean().optional(),
});

export const leadDuplicatesQuerySchema = z.object({
  email: z.string().trim().email(),
});

export const updateAssignmentSchema = z.object({
  userIds: z.array(z.string().min(1)).max(100),
});

export const importLeadsSchema = z.object({
  csv: z.string().trim().min(1).max(2_000_000),
});

export const convertLeadSchema = z
  .object({
    companyId: z.string().min(1).optional(),
    contactId: z.string().min(1).optional(),
    companyName: z.string().trim().min(1).max(160).optional(),
    wonReason: z.enum(WON_REASONS),
    reasonNote: z.string().trim().max(200).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.wonReason === "Other" && !value.reasonNote) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Add a short note for Other", path: ["reasonNote"] });
    }
  });

export const updateLeadSchema = leadWriteSchema
  .partial()
  .extend({
    stage: z.nativeEnum(LeadStatus).optional(),
    wonReason: z.enum(WON_REASONS).optional(),
    lostReason: z.enum(LOST_REASONS).optional(),
    reasonNote: z.string().trim().max(200).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.stage === "CONVERTED" && !value.wonReason) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Choose a won reason", path: ["wonReason"] });
    }
    if (value.stage === "LOST" && !value.lostReason) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Choose a lost reason", path: ["lostReason"] });
    }
    const other = value.stage === "CONVERTED" ? value.wonReason === "Other" : value.stage === "LOST" && value.lostReason === "Other";
    if (other && !value.reasonNote) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Add a short note for Other", path: ["reasonNote"] });
    }
  });

/** F-059 / T-094: the bulk stage body. Same reason rules as a single stage change. */
export const BULK_LEAD_LIMIT = 100;
export const bulkLeadStageSchema = z
  .object({
    action: z.literal("stage"),
    ids: z
      .array(z.string().min(1).max(64))
      .min(1, "Select at least one lead")
      .max(BULK_LEAD_LIMIT, `Select at most ${BULK_LEAD_LIMIT} leads`)
      .refine((ids) => new Set(ids).size === ids.length, "A lead is selected twice"),
    stage: z.nativeEnum(LeadStatus),
    wonReason: z.enum(WON_REASONS).optional(),
    lostReason: z.enum(LOST_REASONS).optional(),
    reasonNote: z.string().trim().max(200).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.stage === "CONVERTED" && !value.wonReason) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Choose a won reason", path: ["wonReason"] });
    }
    if (value.stage === "LOST" && !value.lostReason) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Choose a lost reason", path: ["lostReason"] });
    }
    const other = value.stage === "CONVERTED" ? value.wonReason === "Other" : value.stage === "LOST" && value.lostReason === "Other";
    if (other && !value.reasonNote) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Add a short note for Other", path: ["reasonNote"] });
    }
  });

export const listLeadsQuerySchema = z.object({
  q: z.string().optional(),
  stage: z.nativeEnum(LeadStatus).optional(),
  source: z.string().optional(),
  tag: z.string().min(1).optional(),
  customers: z.enum(["1", "0"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(100),
  sort: z.enum(["createdAt", "-createdAt", "updatedAt", "-updatedAt", "score", "-score"]).default("-updatedAt"),
});

export const listTagsQuerySchema = z.object({
  q: z.string().optional(),
});

export const createTagSchema = z.object({
  name: z.string().trim().min(1).max(40),
});

export const renameTagSchema = z.object({
  name: z.string().trim().min(1).max(40),
});

export const assignTagSchema = z.object({
  tagId: z.string().min(1),
  entityType: z.enum(["Lead", "Contact", "Company"]),
  entityId: z.string().min(1),
  remove: z.boolean().optional(),
});

export const listQuotesQuerySchema = z.object({
  q: z.string().optional(),
  status: z.enum(["DRAFT", "SENT", "ACCEPTED"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(100),
  sort: z.enum(["createdAt", "-createdAt"]).default("-createdAt"),
});

export const createQuoteSchema = z.object({
  leadId: z.string().min(1),
  listingIds: z.array(z.coerce.number().int().positive()).min(1).max(40),
  markup: z.coerce.number().min(0).max(200).default(0),
  note: z.string().trim().max(4000).optional(),
});

export const inventoryQuerySchema = z.object({
  q: z.string().optional(),
  niche: z.string().optional(),
  country: z.string().optional(),
  dr: z.enum(["30-49", "50-69", "70+"]).optional(),
  ids: z.string().regex(/^[\d,]+$/).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(100),
  sort: z.enum(["domain", "-domain"]).default("domain"),
});

export const listCrmOrdersQuerySchema = z.object({
  q: z.string().optional(),
  stage: z.nativeEnum(FulfillmentStage).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(100),
  sort: z.enum(["createdAt", "-createdAt"]).default("-createdAt"),
});

const reportDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a YYYY-MM-DD date")
  .optional();

export const reportsQuerySchema = z
  .object({ from: reportDay, to: reportDay })
  .strict()
  .refine((value) => !value.from || !value.to || value.from <= value.to, {
    message: "The start date must be on or before the end date",
    path: ["to"],
  });

export const listAuditQuerySchema = z.object({
  entityType: z.string().trim().min(1).max(40).optional(),
  entityId: z.string().trim().min(1).max(80).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const updateCrmOrderSchema = z.object({
  stage: z.nativeEnum(FulfillmentStage).optional(),
  payment: z.nativeEnum(PaymentStatus).optional(),
  liveUrl: z.string().trim().max(2000).optional(),
});

export const updateCompanySettingsSchema = z
  .object({
    legalName: z.string().trim().min(1).max(160).optional(),
    email: z.string().trim().email().max(160).optional(),
    phone: z.string().trim().min(1).max(40).optional(),
    addressLine1: z.string().trim().min(1).max(160).optional(),
    addressLine2: z.string().trim().max(160).nullable().optional(),
    city: z.string().trim().min(1).max(80).optional(),
    state: z.string().trim().min(1).max(80).optional(),
    postalCode: z.string().trim().min(1).max(20).optional(),
    country: z.string().trim().min(1).max(80).optional(),
    currency: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z]{3}$/, "Currency must be a 3-letter code")
      .optional(),
    timezone: z.string().trim().min(1).max(64).optional(),
    dateFormat: z.string().trim().min(1).max(40).optional(),
    invoicePrefix: z
      .string()
      .trim()
      .min(1)
      .max(12)
      .regex(/^[A-Za-z0-9-]+$/, "Invoice prefix can use letters, numbers, and hyphens")
      .optional(),
    paymentTermsDays: z.number().int().min(0).max(365).optional(),
    defaultTaxBps: z.number().int().min(0).max(10_000).optional(),
    staffRecordScope: z.enum(["own", "team"]).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: "No settings to update" });

export type UpdateCompanySettingsInput = z.infer<typeof updateCompanySettingsSchema>;

const commentEntityTypeSchema = z.enum(["Lead", "Company", "Invoice"], {
  message: "Comments are only available on leads, companies, and invoices",
});

export const commentParentQuerySchema = z.object({
  entityType: commentEntityTypeSchema,
  entityId: z.string().min(1),
});

export const createCommentSchema = z.object({
  entityType: commentEntityTypeSchema,
  entityId: z.string().min(1),
  body: z.string().trim().min(1, "Write a comment first").max(4000, "Comments can be at most 4000 characters"),
  mentionUserIds: z.array(z.string().min(1)).max(20, "Mention at most 20 people").optional(),
});

export const listNotificationsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  unread: z
    .enum(["1", "true", "0", "false"])
    .optional()
    .transform((value) => value === "1" || value === "true"),
});

export const emailTemplateKeyParam = z.object({
  key: z.enum(EMAIL_TEMPLATE_KEYS, { message: "Unknown email template" }),
});

export const updateEmailTemplateSchema = z.object({
  subject: z
    .string()
    .trim()
    .min(1, "Subject is required")
    .max(SUBJECT_MAX, `Subject must be at most ${SUBJECT_MAX} characters`)
    .refine((value) => !/[\r\n]/.test(value), "Subject must be one line"),
  body: z
    .string()
    .trim()
    .min(1, "Body is required")
    .max(BODY_MAX, `Body must be at most ${BODY_MAX} characters`),
});

export const createTeamSchema = z.object({
  name: z.string().trim().min(1).max(80),
});

export const teamMemberSchema = z.object({
  userId: z.string().min(1),
});

const companyTypeSchema = z.enum(["BUYER", "PUBLISHER", "BOTH", "OTHER"]);

const companyWriteSchema = z.object({
  name: z.string().trim().min(1).max(160),
  website: z.string().trim().max(200).nullable().optional(),
  email: z.string().trim().email().max(160).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  country: z.string().trim().max(80).nullable().optional(),
  type: companyTypeSchema.optional(),
  parentId: z.string().min(1).nullable().optional(),
  ownerId: z.string().min(1).nullable().optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
});

export const createCompanySchema = companyWriteSchema;

export const updateCompanySchema = companyWriteSchema
  .partial()
  .refine((value) => Object.keys(value).length > 0, { message: "No company fields to update" });

export const listCompaniesQuerySchema = z.object({
  q: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(100),
  sort: z.enum(["name", "-name"]).default("name"),
  trashed: z.literal("1").optional(),
});

const contactPointSchema = z
  .object({
    kind: z.enum(["EMAIL", "PHONE"]),
    value: z.string().trim().min(1).max(200),
    isPrimary: z.boolean().optional(),
  })
  .superRefine((point, ctx) => {
    if (point.kind === "EMAIL" && !z.string().email().safeParse(point.value).success) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Enter a valid email", path: ["value"] });
    }
  });

const contactWriteSchema = z.object({
  name: z.string().trim().min(1).max(160),
  title: z.string().trim().max(120).nullable().optional(),
  companyId: z.string().min(1).nullable().optional(),
  ownerId: z.string().min(1).nullable().optional(),
  points: z
    .array(contactPointSchema)
    .max(10)
    .optional()
    .superRefine((points, ctx) => {
      if (!points) return;
      for (const kind of ["EMAIL", "PHONE"] as const) {
        if (points.filter((point) => point.kind === kind && point.isPrimary).length > 1) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Only one primary ${kind === "EMAIL" ? "email" : "phone"} is allowed`,
          });
        }
      }
    }),
});

export const createContactSchema = contactWriteSchema;

export const updateContactSchema = contactWriteSchema
  .partial()
  .refine((value) => Object.keys(value).length > 0, { message: "No contact fields to update" });

export const listContactsQuerySchema = z.object({
  q: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(100),
  sort: z.enum(["name", "-name"]).default("name"),
  trashed: z.literal("1").optional(),
});

export const noteEntityTypeSchema = z.enum(["Lead", "Contact", "Company", "Quote", "Order"]);

export const fileEntityTypeSchema = z.enum(["Lead", "Contact", "Company", "Quote", "Order", "Expense"]);

export const listNotesQuerySchema = z.object({
  entityType: noteEntityTypeSchema,
  entityId: z.string().min(1),
  trashed: z.literal("1").optional(),
});

export const createNoteSchema = z.object({
  entityType: noteEntityTypeSchema,
  entityId: z.string().min(1),
  body: z.string().trim().min(1).max(4000),
});

export const uploadFileFieldsSchema = z.object({
  entityType: fileEntityTypeSchema,
  entityId: z.string().min(1),
});

export const listFilesQuerySchema = uploadFileFieldsSchema;

export const customFieldModuleSchema = z.enum(["Lead", "Contact", "Company"]);

export const listCustomFieldsQuerySchema = z.object({
  module: customFieldModuleSchema.optional(),
});

export const createCustomFieldSchema = z.object({
  module: customFieldModuleSchema,
  key: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(80),
  fieldType: z.enum(["TEXT", "NUMBER"]),
  required: z.boolean().optional(),
});

export const updateCustomFieldSchema = z
  .object({
    label: z.string().trim().min(1).max(80).optional(),
    required: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: "No field settings to update" });
