import { z } from "zod";
import { FulfillmentStage, LeadStatus, PaymentStatus } from "@prisma/client";

export const listTasksQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(5),
  filter: z.enum(["open", "done", "overdue", "all"]).default("open"),
});

export const createTaskSchema = z.object({
  title: z.string().trim().min(1).max(180),
  leadId: z.string().min(1).nullable().optional(),
  ownerId: z.string().min(1).nullable().optional(),
  dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  priority: z.enum(["LOW", "MEDIUM", "HIGH"]).default("MEDIUM"),
});

export const taskIdParamSchema = z.object({
  id: z.string().min(1),
});

export const updateTaskSchema = z.object({
  done: z.boolean(),
});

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
});

export const createLeadSchema = leadWriteSchema;

export const updateLeadSchema = leadWriteSchema.partial().extend({
  stage: z.nativeEnum(LeadStatus).optional(),
});

export const listLeadsQuerySchema = z.object({
  q: z.string().optional(),
  stage: z.nativeEnum(LeadStatus).optional(),
  source: z.string().optional(),
  customers: z.enum(["1", "0"]).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export const listQuotesQuerySchema = z.object({
  q: z.string().optional(),
  status: z.enum(["DRAFT", "SENT", "ACCEPTED"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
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
  limit: z.coerce.number().int().min(1).max(60).default(60),
});

export const listCrmOrdersQuerySchema = z.object({
  q: z.string().optional(),
  stage: z.nativeEnum(FulfillmentStage).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export const updateCrmOrderSchema = z.object({
  stage: z.nativeEnum(FulfillmentStage).optional(),
  payment: z.nativeEnum(PaymentStatus).optional(),
  liveUrl: z.string().trim().max(2000).optional(),
});
