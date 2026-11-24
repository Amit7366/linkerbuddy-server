import PDFDocument from "pdfkit";
import type { CompanySettingsView } from "@/modules/crm/company-settings.js";

export type InvoicePdfLine = {
  description: string;
  quantity: number;
  unitPriceCents: number;
  discountCents: number;
  taxBps: number;
  lineTotalCents: number;
};

export type InvoicePdfInput = {
  number: string | null;
  status: string;
  currency: string;
  issueDate: string;
  dueDate: string;
  notes: string | null;
  terms: string | null;
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  billToName: string;
  billToLines: string[];
  lines: InvoicePdfLine[];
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

function formatDisplayDate(isoDay: string) {
  const day = isoDay.includes("T") ? isoDay.slice(0, 10) : isoDay;
  const parsed = new Date(`${day}T12:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return day;
  return parsed.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function sellerAddressLines(seller: InvoicePdfInput["seller"]) {
  const lines = [seller.addressLine1, seller.addressLine2].filter(Boolean) as string[];
  const cityLine = [seller.city, seller.state, seller.postalCode].filter(Boolean).join(", ");
  if (cityLine) lines.push(cityLine);
  if (seller.country) lines.push(seller.country);
  return lines;
}

/**
 * Builds an invoice PDF buffer from stored invoice fields and company settings.
 * Shared by download (T-056) and email send (T-057).
 */
export function renderInvoicePdf(input: InvoicePdfInput): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 50 });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const pageWidth = doc.page.width;
    const left = doc.page.margins.left;
    const right = pageWidth - doc.page.margins.right;
    const contentWidth = right - left;

    doc.fillColor("#1f2937");
    doc.font("Helvetica-Bold").fontSize(18).text(input.seller.legalName, left, 50, { width: contentWidth * 0.55 });
    doc.font("Helvetica").fontSize(9).fillColor("#4b5563");
    for (const line of sellerAddressLines(input.seller)) {
      doc.text(line, { width: contentWidth * 0.55 });
    }
    doc.text(input.seller.email);
    doc.text(input.seller.phone);

    const title = input.number ?? "DRAFT";
    doc.font("Helvetica-Bold").fontSize(16).fillColor("#111827");
    doc.text("INVOICE", right - 180, 50, { width: 180, align: "right" });
    doc.font("Helvetica").fontSize(11).fillColor("#374151");
    doc.text(title, right - 180, 72, { width: 180, align: "right" });
    doc.fontSize(9).fillColor("#6b7280");
    doc.text(`Status: ${input.status.replaceAll("_", " ")}`, right - 180, 90, { width: 180, align: "right" });
    doc.text(`Issued: ${formatDisplayDate(input.issueDate)}`, right - 180, 104, { width: 180, align: "right" });
    doc.text(`Due: ${formatDisplayDate(input.dueDate)}`, right - 180, 118, { width: 180, align: "right" });

    let y = 170;
    doc.moveTo(left, y).lineTo(right, y).strokeColor("#e5e7eb").stroke();
    y += 18;

    doc.font("Helvetica-Bold").fontSize(10).fillColor("#111827").text("Bill to", left, y);
    y += 14;
    doc.font("Helvetica-Bold").fontSize(11).text(input.billToName, left, y);
    y += 14;
    doc.font("Helvetica").fontSize(9).fillColor("#4b5563");
    for (const line of input.billToLines) {
      doc.text(line, left, y);
      y += 12;
    }

    y += 16;
    const cols = {
      description: left,
      qty: left + contentWidth * 0.46,
      unit: left + contentWidth * 0.54,
      discount: left + contentWidth * 0.68,
      total: left + contentWidth * 0.82,
    };
    const widths = {
      description: contentWidth * 0.44,
      qty: contentWidth * 0.08,
      unit: contentWidth * 0.14,
      discount: contentWidth * 0.14,
      total: contentWidth * 0.18,
    };

    doc.rect(left, y - 4, contentWidth, 18).fill("#f3f4f6");
    doc.fillColor("#111827").font("Helvetica-Bold").fontSize(8);
    doc.text("Description", cols.description + 2, y, { width: widths.description });
    doc.text("Qty", cols.qty, y, { width: widths.qty, align: "right" });
    doc.text("Unit", cols.unit, y, { width: widths.unit, align: "right" });
    doc.text("Discount", cols.discount, y, { width: widths.discount, align: "right" });
    doc.text("Total", cols.total, y, { width: widths.total, align: "right" });
    y += 20;

    doc.font("Helvetica").fontSize(9).fillColor("#1f2937");
    for (const line of input.lines) {
      const descriptionHeight = doc.heightOfString(line.description, { width: widths.description });
      const rowHeight = Math.max(14, descriptionHeight);
      if (y + rowHeight > doc.page.height - 120) {
        doc.addPage();
        y = 50;
      }
      doc.text(line.description, cols.description + 2, y, { width: widths.description });
      doc.text(String(line.quantity), cols.qty, y, { width: widths.qty, align: "right" });
      doc.text(money(line.unitPriceCents, input.currency), cols.unit, y, { width: widths.unit, align: "right" });
      doc.text(money(line.discountCents, input.currency), cols.discount, y, {
        width: widths.discount,
        align: "right",
      });
      doc.text(money(line.lineTotalCents, input.currency), cols.total, y, {
        width: widths.total,
        align: "right",
      });
      y += rowHeight + 6;
    }

    y += 8;
    doc.moveTo(left, y).lineTo(right, y).strokeColor("#e5e7eb").stroke();
    y += 14;

    const totalsX = left + contentWidth * 0.58;
    const totalsW = contentWidth * 0.42;
    const labelW = totalsW * 0.55;
    const valueW = totalsW * 0.45;

    const writeTotalRow = (label: string, value: string, bold = false) => {
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(bold ? 11 : 9).fillColor("#111827");
      doc.text(label, totalsX, y, { width: labelW });
      doc.text(value, totalsX + labelW, y, { width: valueW, align: "right" });
      y += bold ? 16 : 14;
    };

    writeTotalRow("Subtotal", money(input.subtotalCents, input.currency));
    if (input.discountCents > 0) writeTotalRow("Discount", money(input.discountCents, input.currency));
    if (input.taxCents > 0) writeTotalRow("Tax", money(input.taxCents, input.currency));
    writeTotalRow("Total", money(input.totalCents, input.currency), true);

    if (input.notes?.trim()) {
      y += 12;
      if (y > doc.page.height - 100) {
        doc.addPage();
        y = 50;
      }
      doc.font("Helvetica-Bold").fontSize(10).fillColor("#111827").text("Notes", left, y);
      y += 14;
      doc.font("Helvetica").fontSize(9).fillColor("#4b5563").text(input.notes.trim(), left, y, {
        width: contentWidth,
      });
      y = doc.y + 8;
    }

    if (input.terms?.trim()) {
      if (y > doc.page.height - 80) {
        doc.addPage();
        y = 50;
      }
      doc.font("Helvetica-Bold").fontSize(10).fillColor("#111827").text("Terms", left, y);
      y += 14;
      doc.font("Helvetica").fontSize(9).fillColor("#4b5563").text(input.terms.trim(), left, y, {
        width: contentWidth,
      });
    }

    doc.end();
  });
}

export function invoicePdfFilename(number: string | null, id: string) {
  const base = number?.trim() || `draft-${id.slice(-8)}`;
  return `${base.replace(/[^\w.-]+/g, "_")}.pdf`;
}
