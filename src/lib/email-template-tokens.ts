/**
 * Editable email templates (F-050): the keys, their allowed tokens, the default copy,
 * and the pure render/validate helpers. No database access here so it stays unit-testable.
 */

export const EMAIL_TEMPLATE_KEYS = ["invoice.sent", "invoice.reminder", "lead.reply"] as const;
export type EmailTemplateKey = (typeof EMAIL_TEMPLATE_KEYS)[number];

export type EmailTemplateToken = { token: string; description: string };

export type EmailTemplateDefinition = {
  key: EmailTemplateKey;
  label: string;
  description: string;
  tokens: EmailTemplateToken[];
  defaultSubject: string;
  defaultBody: string;
};

export const SUBJECT_MAX = 200;
export const BODY_MAX = 10_000;

const INVOICE_TOKENS: EmailTemplateToken[] = [
  { token: "client.name", description: "Recipient full name" },
  { token: "client.firstName", description: "Recipient first name" },
  { token: "company.name", description: "Your legal name from company settings" },
  { token: "invoice.number", description: "Invoice number, e.g. INV-0042" },
  { token: "invoice.dueDate", description: "Due date (YYYY-MM-DD)" },
  { token: "invoice.total", description: "Invoice total with currency" },
];

export const EMAIL_TEMPLATE_DEFINITIONS: Record<EmailTemplateKey, EmailTemplateDefinition> = {
  "invoice.sent": {
    key: "invoice.sent",
    label: "Invoice sent",
    description: "Sent with the PDF when an invoice is sent or resent.",
    tokens: [
      ...INVOICE_TOKENS,
      { token: "invoice.issueDate", description: "Issue date (YYYY-MM-DD)" },
      { token: "invoice.url", description: "Public invoice link (empty if none)" },
    ],
    defaultSubject: "Invoice {{invoice.number}} from {{company.name}}",
    defaultBody: [
      "Hi {{client.firstName}},",
      "",
      "Please find invoice {{invoice.number}} from {{company.name}} attached as a PDF.",
      "",
      "Total: {{invoice.total}}",
      "Due: {{invoice.dueDate}}",
      "",
      "Pay by the due date using the terms on the invoice, and reply to this email if anything looks wrong.",
      "",
      "Best regards,",
      "{{company.name}}",
    ].join("\n"),
  },
  "invoice.reminder": {
    key: "invoice.reminder",
    label: "Overdue reminder",
    description: "Sent by the daily job for overdue invoices, at most once every 7 days.",
    tokens: [...INVOICE_TOKENS, { token: "invoice.balance", description: "Amount still due with currency" }],
    defaultSubject: "Reminder: invoice {{invoice.number}} is overdue",
    defaultBody: [
      "Hi {{client.firstName}},",
      "",
      "This is a reminder that invoice {{invoice.number}} from {{company.name}} was due on {{invoice.dueDate}} and still has an open balance of {{invoice.balance}}.",
      "",
      "Please pay the outstanding balance as soon as you can. Reply to this email if you already paid or need updated payment details.",
      "",
      "Best regards,",
      "{{company.name}}",
    ].join("\n"),
  },
  "lead.reply": {
    key: "lead.reply",
    label: "Lead reply",
    description: "Wraps the reply typed on a lead. The internal copy to the business inbox is not editable.",
    tokens: [
      { token: "lead.name", description: "Lead full name" },
      { token: "lead.firstName", description: "Lead first name" },
      { token: "company.name", description: "Your legal name from company settings" },
      { token: "reply.subject", description: "Subject typed in the reply form" },
      { token: "reply.body", description: "Message typed in the reply form" },
    ],
    defaultSubject: "{{reply.subject}}",
    defaultBody: [
      "Hi {{lead.firstName}},",
      "",
      "Thank you for your interest in Linkerbuddy. Here is our response to your inquiry.",
      "",
      "{{reply.body}}",
      "",
      "Best regards,",
      "The Linkerbuddy team",
    ].join("\n"),
  },
};

export function isEmailTemplateKey(value: string): value is EmailTemplateKey {
  return (EMAIL_TEMPLATE_KEYS as readonly string[]).includes(value);
}

const TOKEN_PATTERN = /\{\{\s*([^{}]*?)\s*\}\}/g;

/** Every token used in `text`, plus braces that do not form a `{{token}}`. */
export function findTokens(text: string) {
  const tokens: string[] = [];
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    tokens.push(match[1] ?? "");
  }
  const leftover = text.replace(TOKEN_PATTERN, "");
  const malformed = leftover.includes("{{") || leftover.includes("}}");
  return { tokens, malformed };
}

/** Error messages for a subject or body. Empty array means it is valid for `key`. */
export function validateTemplateText(key: EmailTemplateKey, field: "subject" | "body", text: string): string[] {
  const allowed = new Set(EMAIL_TEMPLATE_DEFINITIONS[key].tokens.map((t) => t.token));
  const { tokens, malformed } = findTokens(text);
  const errors: string[] = [];
  const unknown = [...new Set(tokens.filter((token) => !allowed.has(token)))];
  if (unknown.length) {
    errors.push(`Unknown token${unknown.length > 1 ? "s" : ""} in ${field}: ${unknown.map((t) => `{{${t}}}`).join(", ")}`);
  }
  if (malformed) {
    errors.push(`The ${field} has unmatched {{ or }}`);
  }
  return errors;
}

export type TemplateValues = Record<string, string | null | undefined>;

/** Replace tokens with plain-text values. HTML escaping happens later in the layout. */
export function renderTemplateText(text: string, values: TemplateValues) {
  return text.replace(TOKEN_PATTERN, (_whole, token: string) => values[token] ?? "");
}

export function firstNameOf(name: string) {
  return name.trim().split(/\s+/)[0] || "there";
}
