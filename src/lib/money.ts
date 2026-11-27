import { AppError } from "@/utils/appError.js";

const AMOUNT = /^(\d+)(?:\.(\d+))?$/;

function invalidAmount(): never {
  throw new AppError("Enter an amount with at most two decimal places", 400, "VALIDATION_ERROR");
}

/** Parse a dollar string such as "10.2" into integer cents. Rejects a third decimal place. */
export function parseMoneyToCents(input: string): number {
  const trimmed = input.trim();
  const match = AMOUNT.exec(trimmed);
  if (!match) invalidAmount();

  const dollars = match[1] ?? "";
  const fraction = match[2] ?? "";
  if (fraction.length > 2) invalidAmount();

  const dollarPart = Number(dollars);
  const centPart = Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(dollarPart) || !Number.isSafeInteger(centPart)) invalidAmount();

  return assertCents(dollarPart * 100 + centPart);
}

/** Accept a non-negative integer number of cents. */
export function assertCents(value: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new AppError("Amount must be a whole number of cents", 400, "VALIDATION_ERROR");
  }
  return value;
}

/** Display label for integer cents, e.g. 4900 + "usd" → "$49.00". Unknown codes fall back to "49.00 XYZ". */
export function formatMoneyLabel(cents: number, currency = "usd"): string {
  const code = currency.trim().toUpperCase() || "USD";
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: code }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${code}`;
  }
}
