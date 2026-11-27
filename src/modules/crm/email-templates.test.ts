import { beforeEach, describe, expect, it, vi } from "vitest";

const { findUnique, findMany, upsert, remove, transaction, recordAudit, getCompanySettings } = vi.hoisted(() => ({
  findUnique: vi.fn(),
  findMany: vi.fn(),
  upsert: vi.fn(),
  remove: vi.fn(),
  transaction: vi.fn(),
  recordAudit: vi.fn(),
  getCompanySettings: vi.fn(),
}));

vi.mock("@/lib/prisma.js", () => ({
  prisma: {
    emailTemplate: { findUnique, findMany },
    $transaction: transaction,
  },
}));
vi.mock("@/lib/audit.js", () => ({ recordAudit }));
vi.mock("./company-settings.js", () => ({ getCompanySettings }));

import {
  listEmailTemplates,
  renderInvoiceReminderEmail,
  renderInvoiceSentEmail,
  renderLeadReplyClientEmail,
  resetEmailTemplate,
  updateEmailTemplate,
} from "./email-templates.js";

const invoice = {
  recipientName: "Ada Lovelace",
  invoiceNumber: "INV-0042",
  issueDate: "2026-11-01",
  dueDate: "2026-11-15",
  totalLabel: "$100.00",
  sellerName: "Linkerbuddy Ltd",
  publicUrl: "https://example.test/invoice/abc",
};

describe("email template store", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ emailTemplate: { findUnique, upsert, delete: remove } }),
    );
    getCompanySettings.mockResolvedValue({ legalName: "Linkerbuddy Ltd" });
  });

  it("falls back to the TypeScript invoice email when no row exists", async () => {
    findUnique.mockResolvedValue(null);
    const email = await renderInvoiceSentEmail(invoice);
    expect(email.subject).toBe("Invoice INV-0042 from Linkerbuddy Ltd");
    expect(email.html).toContain("How to pay");
  });

  it("uses the stored subject and body on the next invoice email", async () => {
    findUnique.mockResolvedValue({
      subject: "Your bill {{invoice.number}} ({{invoice.total}})",
      body: "Dear {{client.firstName}}, <b>pay</b> by {{invoice.dueDate}}. {{invoice.url}}",
    });
    const email = await renderInvoiceSentEmail(invoice);
    expect(email.subject).toBe("Your bill INV-0042 ($100.00)");
    expect(email.text).toContain("Dear Ada, <b>pay</b> by 2026-11-15. https://example.test/invoice/abc");
    expect(email.html).toContain("Dear Ada, &lt;b&gt;pay&lt;/b&gt;");
    expect(email.html).toContain("View invoice");
    expect(email.html).not.toContain("How to pay");
  });

  it("falls back when loading the row fails", async () => {
    findUnique.mockRejectedValue(new Error("db down"));
    const email = await renderInvoiceReminderEmail({
      recipientName: "Ada",
      invoiceNumber: "INV-1",
      dueDate: "2026-11-01",
      balanceLabel: "$5.00",
      totalLabel: "$10.00",
      sellerName: "Linkerbuddy Ltd",
    });
    expect(email.subject).toBe("Reminder: invoice INV-1 is overdue");
  });

  it("renders the reminder balance token", async () => {
    findUnique.mockResolvedValue({ subject: "Still due: {{invoice.balance}}", body: "Balance {{invoice.balance}}" });
    const email = await renderInvoiceReminderEmail({
      recipientName: "Ada",
      invoiceNumber: "INV-1",
      dueDate: "2026-11-01",
      balanceLabel: "$5.00",
      totalLabel: "$10.00",
      sellerName: "Linkerbuddy Ltd",
    });
    expect(email.subject).toBe("Still due: $5.00");
  });

  it("wraps the typed lead reply in the stored template", async () => {
    findUnique.mockResolvedValue({ subject: "Re: {{reply.subject}}", body: "Hello {{lead.firstName}}\n\n{{reply.body}}\n\n{{company.name}}" });
    const email = await renderLeadReplyClientEmail({ name: "Grace Hopper", subject: "Pricing", body: "Here are our rates." });
    expect(email.subject).toBe("Re: Pricing");
    expect(email.text).toContain("Hello Grace\n\nHere are our rates.\n\nLinkerbuddy Ltd");
  });

  it("rejects unknown tokens on save and writes nothing", async () => {
    await expect(
      updateEmailTemplate("invoice.sent", { subject: "Hi {{client.email}}", body: "ok" }, { actorId: "u1" }),
    ).rejects.toMatchObject({ statusCode: 400, code: "VALIDATION_ERROR" });
    expect(transaction).not.toHaveBeenCalled();
  });

  it("saves a valid template with an audit row", async () => {
    findUnique.mockResolvedValue(null);
    upsert.mockResolvedValue({
      key: "invoice.sent",
      subject: "New {{invoice.number}}",
      body: "Body",
      updatedAt: new Date("2026-11-26T00:00:00.000Z"),
    });
    const view = await updateEmailTemplate(
      "invoice.sent",
      { subject: "New {{invoice.number}}", body: "Body" },
      { actorId: "u1", ip: "1.2.3.4" },
    );
    expect(view).toMatchObject({ key: "invoice.sent", subject: "New {{invoice.number}}", customized: true });
    expect(recordAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "email_template.update", entityId: "invoice.sent", actorId: "u1" }),
    );
  });

  it("reset deletes the row, audits, and returns the defaults", async () => {
    findUnique.mockResolvedValue({ key: "lead.reply", subject: "x", body: "y", updatedAt: new Date() });
    const view = await resetEmailTemplate("lead.reply", { actorId: "u1" });
    expect(remove).toHaveBeenCalledWith({ where: { key: "lead.reply" } });
    expect(recordAudit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "email_template.reset" }));
    expect(view).toMatchObject({ customized: false, subject: "{{reply.subject}}" });
  });

  it("lists every template, marking stored ones as customized", async () => {
    findMany.mockResolvedValue([{ key: "invoice.reminder", subject: "S", body: "B", updatedAt: new Date() }]);
    const list = await listEmailTemplates();
    expect(list.map((item) => [item.key, item.customized])).toEqual([
      ["invoice.sent", false],
      ["invoice.reminder", true],
      ["lead.reply", false],
    ]);
  });
});
