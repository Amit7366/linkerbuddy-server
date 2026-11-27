import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  findMany,
  findFirst,
  createReminder,
  deleteReminder,
  resolveInvoiceRecipient,
  getCompanySettings,
  getInvoicePdf,
  sendQuietMail,
  transaction,
} = vi.hoisted(() => ({
  findMany: vi.fn(),
  findFirst: vi.fn(),
  createReminder: vi.fn(),
  deleteReminder: vi.fn(),
  resolveInvoiceRecipient: vi.fn(),
  getCompanySettings: vi.fn(),
  getInvoicePdf: vi.fn(),
  sendQuietMail: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("@/lib/prisma.js", () => ({
  prisma: {
    invoice: { findMany },
    invoiceReminder: { findFirst, create: createReminder, delete: deleteReminder },
    $transaction: transaction,
  },
}));

vi.mock("@/modules/crm/company-settings.js", () => ({ getCompanySettings }));
vi.mock("@/modules/finance/invoice-recipient.js", () => ({ resolveInvoiceRecipient }));
vi.mock("@/modules/finance/invoices.js", () => ({ getInvoicePdf }));
vi.mock("@/lib/mailer.js", () => ({ sendQuietMail }));
vi.mock("@/modules/crm/email-templates.js", () => ({
  renderInvoiceReminderEmail: async (input: { invoiceNumber: string }) => ({
    subject: `Reminder: invoice ${input.invoiceNumber} is overdue`,
    text: "Overdue reminder",
    html: "<p>Overdue reminder</p>",
  }),
}));

import { sendOverdueReminders } from "./send-overdue-reminders.js";

describe("sendOverdueReminders", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getCompanySettings.mockResolvedValue({ legalName: "Linkerbuddy Ltd" });
    getInvoicePdf.mockResolvedValue({ buffer: Buffer.from("%PDF"), filename: "INV.pdf" });
    transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        invoiceReminder: {
          findFirst,
          create: createReminder,
        },
      }),
    );
  });

  it("sends once and stores InvoiceReminder", async () => {
    findMany.mockResolvedValue([
      {
        id: "inv-1",
        number: "INV-2026-010",
        currency: "usd",
        dueDate: new Date("2026-11-01T00:00:00.000Z"),
        totalCents: 10000,
        paidCents: 0,
        contactId: "c1",
        leadId: null,
        company: { name: "Acme", email: null },
        contact: { name: "Ada" },
        creditNotes: [],
        reminders: [],
      },
    ]);
    findFirst.mockResolvedValue(null);
    createReminder.mockResolvedValue({ id: "rem-1" });
    resolveInvoiceRecipient.mockResolvedValue({ to: "ada@example.com", name: "Ada" });
    sendQuietMail.mockResolvedValue(true);

    const result = await sendOverdueReminders(new Date("2026-11-24T12:00:00.000Z"));

    expect(result).toMatchObject({ candidates: 1, sent: 1, skippedRecent: 0, failed: 0 });
    expect(createReminder).toHaveBeenCalledWith({
      data: { invoiceId: "inv-1", sentAt: expect.any(Date) },
      select: { id: true },
    });
    expect(sendQuietMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "ada@example.com",
        subject: "Reminder: invoice INV-2026-010 is overdue",
      }),
    );
    expect(deleteReminder).not.toHaveBeenCalled();
  });

  it("skips invoices reminded in the last 7 days", async () => {
    findMany.mockResolvedValue([
      {
        id: "inv-1",
        number: "INV-2026-010",
        currency: "usd",
        dueDate: new Date("2026-11-01T00:00:00.000Z"),
        totalCents: 10000,
        paidCents: 0,
        contactId: null,
        leadId: null,
        company: { name: "Acme", email: "a@example.com" },
        contact: null,
        creditNotes: [],
        reminders: [{ id: "rem-old" }],
      },
    ]);

    const result = await sendOverdueReminders(new Date("2026-11-24T12:00:00.000Z"));

    expect(result.skippedRecent).toBe(1);
    expect(result.sent).toBe(0);
    expect(sendQuietMail).not.toHaveBeenCalled();
    expect(createReminder).not.toHaveBeenCalled();
  });

  it("releases the claim when email fails so a later run can retry", async () => {
    findMany.mockResolvedValue([
      {
        id: "inv-1",
        number: "INV-2026-010",
        currency: "usd",
        dueDate: new Date("2026-11-01T00:00:00.000Z"),
        totalCents: 10000,
        paidCents: 0,
        contactId: null,
        leadId: null,
        company: { name: "Acme", email: "a@example.com" },
        contact: null,
        creditNotes: [],
        reminders: [],
      },
    ]);
    findFirst.mockResolvedValue(null);
    createReminder.mockResolvedValue({ id: "rem-1" });
    resolveInvoiceRecipient.mockResolvedValue({ to: "a@example.com", name: "Acme" });
    sendQuietMail.mockResolvedValue(false);
    deleteReminder.mockResolvedValue({});

    const result = await sendOverdueReminders(new Date("2026-11-24T12:00:00.000Z"));

    expect(result.failed).toBe(1);
    expect(result.sent).toBe(0);
    expect(deleteReminder).toHaveBeenCalledWith({ where: { id: "rem-1" } });
  });
});
