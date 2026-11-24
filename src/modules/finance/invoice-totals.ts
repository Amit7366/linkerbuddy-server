import { AppError } from "@/utils/appError.js";

export type InvoiceLineInput = {
  description: string;
  quantity: number;
  unitPriceCents: number;
  discountCents?: number;
  taxBps?: number;
  listingId?: number | null;
  serviceType?: "GUEST_POST" | "LINK_INSERT" | "BRAND_PROMOTION" | "PRESS_NEWS" | "SIDEBAR_LINK" | "BANNER_ADS" | null;
};

export type ComputedInvoiceLine = {
  position: number;
  description: string;
  quantity: number;
  unitPriceCents: number;
  discountCents: number;
  taxBps: number;
  lineTotalCents: number;
  listingId: number | null;
  serviceType: InvoiceLineInput["serviceType"];
};

export type InvoiceTotals = {
  lines: ComputedInvoiceLine[];
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
};

export type ClaimedTotals = {
  subtotalCents?: number;
  discountCents?: number;
  taxCents?: number;
  totalCents?: number;
};

/**
 * Subtotal is the sum of quantity × unit price before line discounts.
 * Discount is the sum of line discount cents.
 * Tax is rounded per line from (base − discount) × taxBps / 10000.
 * Total is subtotal − discount + tax.
 */
export function computeInvoiceTotals(
  lines: InvoiceLineInput[],
  options: { defaultTaxBps?: number } = {},
): InvoiceTotals {
  if (!lines.length) {
    throw new AppError("Add at least one invoice line", 400, "VALIDATION_ERROR");
  }

  const defaultTaxBps = options.defaultTaxBps ?? 0;
  let subtotalCents = 0;
  let discountCents = 0;
  let taxCents = 0;
  const computed: ComputedInvoiceLine[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const description = line.description.trim();
    if (!description) {
      throw new AppError(`Line ${index + 1} needs a description`, 400, "VALIDATION_ERROR");
    }

    const quantity = line.quantity;
    const unitPriceCents = line.unitPriceCents;
    const lineDiscount = line.discountCents ?? 0;
    const taxBps = line.taxBps ?? defaultTaxBps;

    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new AppError(`Line ${index + 1} quantity must be a positive integer`, 400, "VALIDATION_ERROR");
    }
    if (!Number.isInteger(unitPriceCents) || unitPriceCents < 0) {
      throw new AppError(`Line ${index + 1} unit price must be cents >= 0`, 400, "VALIDATION_ERROR");
    }
    if (!Number.isInteger(lineDiscount) || lineDiscount < 0) {
      throw new AppError(`Line ${index + 1} discount must be cents >= 0`, 400, "VALIDATION_ERROR");
    }
    if (!Number.isInteger(taxBps) || taxBps < 0 || taxBps > 100_000) {
      throw new AppError(`Line ${index + 1} tax basis points are invalid`, 400, "VALIDATION_ERROR");
    }

    const base = quantity * unitPriceCents;
    if (lineDiscount > base) {
      throw new AppError(`Line ${index + 1} discount cannot exceed the line amount`, 400, "VALIDATION_ERROR");
    }

    const taxable = base - lineDiscount;
    const lineTax = Math.round((taxable * taxBps) / 10_000);
    const lineTotalCents = taxable + lineTax;

    subtotalCents += base;
    discountCents += lineDiscount;
    taxCents += lineTax;

    computed.push({
      position: index,
      description,
      quantity,
      unitPriceCents,
      discountCents: lineDiscount,
      taxBps,
      lineTotalCents,
      listingId: line.listingId ?? null,
      serviceType: line.serviceType ?? null,
    });
  }

  return {
    lines: computed,
    subtotalCents,
    discountCents,
    taxCents,
    totalCents: subtotalCents - discountCents + taxCents,
  };
}

export function assertTotalsMatch(computed: InvoiceTotals, claimed: ClaimedTotals) {
  const checks: Array<[keyof ClaimedTotals, number]> = [
    ["subtotalCents", computed.subtotalCents],
    ["discountCents", computed.discountCents],
    ["taxCents", computed.taxCents],
    ["totalCents", computed.totalCents],
  ];
  for (const [key, expected] of checks) {
    const value = claimed[key];
    if (value === undefined) continue;
    if (value !== expected) {
      throw new AppError(
        `Invoice ${key} mismatch: got ${value}, expected ${expected}`,
        400,
        "TOTALS_MISMATCH",
      );
    }
  }
}
