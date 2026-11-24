import { describe, expect, it } from "vitest";
import { paymentReceiptPdfFilename, renderPaymentReceiptPdf } from "./payment-receipt-pdf.js";

const seller = {
  legalName: "Linkerbuddy Ltd",
  email: "billing@example.com",
  phone: "+1 555 0100",
  addressLine1: "1 Market St",
  addressLine2: null,
  city: "Dhaka",
  state: "",
  postalCode: "1200",
  country: "BD",
};

/** PDFKit stores WinAnsi glyphs as hex strings inside TJ operators. */
function pdfPlainText(buffer: Buffer) {
  const raw = buffer.toString("latin1");
  const parts: string[] = [];
  for (const match of raw.matchAll(/<([0-9A-Fa-f]+)>/g)) {
    parts.push(Buffer.from(match[1], "hex").toString("latin1"));
  }
  return parts.join("");
}

describe("renderPaymentReceiptPdf", () => {
  it("builds a PDF that includes amount, method, invoice number, and date", async () => {
    const buffer = await renderPaymentReceiptPdf({
      receiptNumber: "RCP-2026-001",
      kind: "PAYMENT",
      amountCents: 12500,
      currency: "usd",
      paidAt: "2026-11-24T00:00:00.000Z",
      paymentMethodName: "Cash",
      invoiceNumber: "INV-2026-004",
      companyName: "Acme Co",
      reference: "CHK-9",
      notes: null,
      seller,
    });

    expect(buffer.subarray(0, 4).toString("utf8")).toBe("%PDF");
    const text = pdfPlainText(buffer);
    expect(text).toContain("RCP-2026-001");
    expect(text).toContain("$125.00");
    expect(text).toContain("Cash");
    expect(text).toContain("INV-2026-004");
    expect(text).toContain("Nov 24, 2026");
  });
});

describe("paymentReceiptPdfFilename", () => {
  it("sanitizes the receipt number for download", () => {
    expect(paymentReceiptPdfFilename("RCP-2026-001", "abc")).toBe("RCP-2026-001.pdf");
  });
});
