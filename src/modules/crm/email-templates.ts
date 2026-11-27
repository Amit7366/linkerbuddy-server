import { recordAudit } from "@/lib/audit.js";
import { logger } from "@/lib/logger.js";
import { prisma } from "@/lib/prisma.js";
import {
  EMAIL_TEMPLATE_DEFINITIONS,
  EMAIL_TEMPLATE_KEYS,
  validateTemplateText,
  type EmailTemplateKey,
  type EmailTemplateToken,
} from "@/lib/email-template-tokens.js";
import {
  invoiceOverdueReminderEmail,
  invoiceOverdueReminderEmailFromTemplate,
  invoiceSentEmail,
  invoiceSentEmailFromTemplate,
  replyClientEmail,
  replyClientEmailFromTemplate,
  type InvoiceOverdueReminderEmailFields,
  type InvoiceSentEmailFields,
  type RenderedEmail,
  type StoredTemplate,
} from "@/lib/email-templates.js";
import { AppError } from "@/utils/appError.js";
import { getCompanySettings } from "./company-settings.js";

type Actor = { actorId?: string | null; ip?: string | null };

export type EmailTemplateView = {
  key: EmailTemplateKey;
  label: string;
  description: string;
  tokens: EmailTemplateToken[];
  subject: string;
  body: string;
  defaultSubject: string;
  defaultBody: string;
  customized: boolean;
  updatedAt: string | null;
};

type Row = { key: string; subject: string; body: string; updatedAt: Date };

function present(key: EmailTemplateKey, row: Row | null | undefined): EmailTemplateView {
  const def = EMAIL_TEMPLATE_DEFINITIONS[key];
  return {
    key,
    label: def.label,
    description: def.description,
    tokens: def.tokens,
    subject: row?.subject ?? def.defaultSubject,
    body: row?.body ?? def.defaultBody,
    defaultSubject: def.defaultSubject,
    defaultBody: def.defaultBody,
    customized: Boolean(row),
    updatedAt: row?.updatedAt.toISOString() ?? null,
  };
}

export async function listEmailTemplates(): Promise<EmailTemplateView[]> {
  const rows = await prisma.emailTemplate.findMany({ where: { key: { in: [...EMAIL_TEMPLATE_KEYS] } } });
  const byKey = new Map(rows.map((row) => [row.key, row]));
  return EMAIL_TEMPLATE_KEYS.map((key) => present(key, byKey.get(key)));
}

export async function updateEmailTemplate(
  key: EmailTemplateKey,
  input: { subject: string; body: string },
  actor: Actor,
): Promise<EmailTemplateView> {
  const errors = [
    ...validateTemplateText(key, "subject", input.subject),
    ...validateTemplateText(key, "body", input.body),
  ];
  if (errors.length) {
    throw new AppError(errors.join(". "), 400, "VALIDATION_ERROR");
  }

  return prisma.$transaction(async (tx) => {
    const existing = await tx.emailTemplate.findUnique({ where: { key } });
    const saved = await tx.emailTemplate.upsert({
      where: { key },
      create: { key, subject: input.subject, body: input.body, updatedById: actor.actorId ?? null },
      update: { subject: input.subject, body: input.body, updatedById: actor.actorId ?? null },
    });
    await recordAudit(tx, {
      actorId: actor.actorId,
      action: "email_template.update",
      entityType: "EmailTemplate",
      entityId: key,
      before: existing ? { subject: existing.subject, body: existing.body } : { default: true },
      after: { subject: saved.subject, body: saved.body },
      ip: actor.ip,
    });
    return present(key, saved);
  });
}

/** Delete the row so the TypeScript template is used again. */
export async function resetEmailTemplate(key: EmailTemplateKey, actor: Actor): Promise<EmailTemplateView> {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.emailTemplate.findUnique({ where: { key } });
    if (existing) {
      await tx.emailTemplate.delete({ where: { key } });
      await recordAudit(tx, {
        actorId: actor.actorId,
        action: "email_template.reset",
        entityType: "EmailTemplate",
        entityId: key,
        before: { subject: existing.subject, body: existing.body },
        after: { default: true },
        ip: actor.ip,
      });
    }
    return present(key, null);
  });
}

/**
 * The stored row for `key`, or null. A database error also returns null so mail still
 * goes out with the built-in copy instead of failing the send.
 */
async function storedTemplate(key: EmailTemplateKey): Promise<StoredTemplate | null> {
  try {
    const row = await prisma.emailTemplate.findUnique({ where: { key }, select: { subject: true, body: true } });
    return row ?? null;
  } catch (error) {
    logger.error({ err: error, key }, "Failed to load email template; using built-in copy");
    return null;
  }
}

export async function renderInvoiceSentEmail(input: InvoiceSentEmailFields): Promise<RenderedEmail> {
  const template = await storedTemplate("invoice.sent");
  return template ? invoiceSentEmailFromTemplate(input, template) : invoiceSentEmail(input);
}

export async function renderInvoiceReminderEmail(input: InvoiceOverdueReminderEmailFields): Promise<RenderedEmail> {
  const template = await storedTemplate("invoice.reminder");
  return template ? invoiceOverdueReminderEmailFromTemplate(input, template) : invoiceOverdueReminderEmail(input);
}

export async function renderLeadReplyClientEmail(input: {
  name: string;
  subject: string;
  body: string;
}): Promise<RenderedEmail> {
  const template = await storedTemplate("lead.reply");
  if (!template) return replyClientEmail(input);
  const settings = await getCompanySettings();
  return replyClientEmailFromTemplate({ ...input, sellerName: settings.legalName }, template);
}
