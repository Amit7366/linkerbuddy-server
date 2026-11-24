import PDFDocument from "pdfkit";
import type { CompanySettingsView } from "@/modules/crm/company-settings.js";

export type PaymentReceiptPdfInput = {
  receiptNumber: string;
  kind: "PAYMENT" | "REFUND";
  amountCents: number;
  currency: string;
  paidAt: string;
  paymentMethodName: string;
  invoiceNumber: string | null;
  companyName: string;
  reference: string | null;
  notes: string | null;
  seller: Pick<
    CompanySettingsView,
    "legalName" | "email" | "phone" | "addressLine1" | "addressLine2" | "city" | "state" | "postalCode" | "country"
  >;
};

function money(cents: number, currency: string) {
  const code = currency.trim().toUpperCase() || "USD";
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: code }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${code}`;
  }
}

function formatDisplayDate(iso: string) {
  const day = iso.includes("T") ? iso.slice(0, 10) : iso;
  const parsed = new Date(`${day}T12:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return day;
  return parsed.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function sellerAddressLines(seller: PaymentReceiptPdfInput["seller"]) {
  const lines = [seller.addressLine1, seller.addressLine2].filter(Boolean) as string[];
  const cityLine = [seller.city, seller.state, seller.postalCode].filter(Boolean).join(", ");
  if (cityLine) lines.push(cityLine);
  if (seller.country) lines.push(seller.country);
  return lines;
}

/**
 * Builds a payment receipt PDF (F-039). Shows amount, method, invoice number, and date.
 */
export function renderPaymentReceiptPdf(input: PaymentReceiptPdfInput): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 50, compress: false });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const pageWidth = doc.page.width;
    const left = doc.page.margins.left;
    const right = pageWidth - doc.page.margins.right;
    const contentWidth = right - left;
    const title = input.kind === "REFUND" ? "PAYMENT REFUND RECEIPT" : "PAYMENT RECEIPT";

    doc.fillColor("#1f2937");
    doc.font("Helvetica-Bold").fontSize(18).text(input.seller.legalName, left, 50, { width: contentWidth * 0.55 });
    doc.font("Helvetica").fontSize(9).fillColor("#4b5563");
    for (const line of sellerAddressLines(input.seller)) {
      doc.text(line, { width: contentWidth * 0.55 });
    }
    doc.text(input.seller.email);
    doc.text(input.seller.phone);

    doc.font("Helvetica-Bold").fontSize(14).fillColor("#111827");
    doc.text(title, right - 200, 50, { width: 200, align: "right" });
    doc.font("Helvetica").fontSize(11).fillColor("#374151");
    doc.text(input.receiptNumber, right - 200, 72, { width: 200, align: "right" });
    doc.fontSize(9).fillColor("#6b7280");
    doc.text(`Date: ${formatDisplayDate(input.paidAt)}`, right - 200, 90, { width: 200, align: "right" });

    let y = 160;
    doc.moveTo(left, y).lineTo(right, y).strokeColor("#e5e7eb").stroke();
    y += 20;

    doc.font("Helvetica-Bold").fontSize(10).fillColor("#111827").text("Received from", left, y);
    y += 14;
    doc.font("Helvetica").fontSize(11).fillColor("#1f2937").text(input.companyName, left, y);
    y += 28;

    const rows: Array<[string, string]> = [
      ["Amount", money(input.amountCents, input.currency)],
      ["Payment method", input.paymentMethodName],
      ["Invoice", input.invoiceNumber?.trim() || "—"],
      ["Date", formatDisplayDate(input.paidAt)],
    ];
    if (input.reference?.trim()) {
      rows.push(["Reference", input.reference.trim()]);
    }

    const labelW = contentWidth * 0.35;
    const valueW = contentWidth * 0.65;
    for (const [label, value] of rows) {
      doc.font("Helvetica").fontSize(10).fillColor("#6b7280").text(label, left, y, { width: labelW });
      doc.font("Helvetica-Bold").fontSize(11).fillColor("#111827").text(value, left + labelW, y, {
        width: valueW,
      });
      y += 22;
    }

    if (input.notes?.trim()) {
      y += 12;
      doc.font("Helvetica-Bold").fontSize(10).fillColor("#111827").text("Notes", left, y);
      y += 14;
      doc.font("Helvetica").fontSize(9).fillColor("#4b5563").text(input.notes.trim(), left, y, {
        width: contentWidth,
      });
    }

    doc.end();
  });
}

export function paymentReceiptPdfFilename(receiptNumber: string, id: string) {
  const base = receiptNumber.trim() || `receipt-${id.slice(-8)}`;
  return `${base.replace(/[^\w.-]+/g, "_")}.pdf`;
}
