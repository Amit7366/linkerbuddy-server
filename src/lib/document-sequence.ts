import type { Prisma } from "@prisma/client";
import { AppError } from "@/utils/appError.js";

type SequenceRow = {
  prefix: string;
  nextNumber: number;
  padding: number;
};

/**
 * Take the next document number inside the caller's transaction.
 * The row lock makes two concurrent callers receive different numbers.
 */
export async function allocateNumber(
  tx: Prisma.TransactionClient,
  key: "quote" | "invoice" | "receipt" | "credit_note" | "ticket",
): Promise<string> {
  let current = await lockSequence(tx, key);
  if (!current && key === "quote") {
    await ensureQuoteSequence(tx);
    current = await lockSequence(tx, key);
  }
  if (!current && key === "invoice") {
    await ensureInvoiceSequence(tx);
    current = await lockSequence(tx, key);
  }
  if (!current && key === "receipt") {
    await ensureReceiptSequence(tx);
    current = await lockSequence(tx, key);
  }
  if (!current && key === "credit_note") {
    await ensureCreditNoteSequence(tx);
    current = await lockSequence(tx, key);
  }
  if (!current && key === "ticket") {
    await ensureTicketSequence(tx);
    current = await lockSequence(tx, key);
  }
  if (!current) {
    throw new AppError("Could not allocate a document number", 500, "SEQUENCE_FAILED");
  }

  await tx.$executeRaw`
    UPDATE "DocumentSequence"
    SET "nextNumber" = "nextNumber" + 1, "updatedAt" = CURRENT_TIMESTAMP
    WHERE "key" = ${key}
  `;

  const allocated = Number(current.nextNumber);
  const padding = Number(current.padding);
  if (!Number.isSafeInteger(allocated) || allocated < 1 || !Number.isSafeInteger(padding) || padding < 1) {
    throw new AppError("Could not allocate a document number", 500, "SEQUENCE_FAILED");
  }

  const year = new Date().getFullYear();
  return `${current.prefix}-${year}-${String(allocated).padStart(padding, "0")}`;
}

async function lockSequence(tx: Prisma.TransactionClient, key: string) {
  const rows = await tx.$queryRaw<SequenceRow[]>`
    SELECT "prefix", "nextNumber", "padding"
    FROM "DocumentSequence"
    WHERE "key" = ${key}
    FOR UPDATE
  `;
  return rows[0];
}

async function ensureQuoteSequence(tx: Prisma.TransactionClient) {
  await tx.$executeRaw`
    INSERT INTO "DocumentSequence" ("key", "prefix", "nextNumber", "padding", "updatedAt")
    SELECT
      'quote',
      'QT',
      COALESCE(
        MAX(
          CASE
            WHEN "number" ~ '^QT-[0-9]{4}-[0-9]+$'
            THEN (regexp_replace("number", '^QT-[0-9]{4}-', ''))::integer
            ELSE NULL
          END
        ),
        0
      ) + 1,
      3,
      CURRENT_TIMESTAMP
    FROM "CrmQuote"
    ON CONFLICT ("key") DO NOTHING
  `;
}

async function ensureInvoiceSequence(tx: Prisma.TransactionClient) {
  await tx.$executeRaw`
    INSERT INTO "DocumentSequence" ("key", "prefix", "nextNumber", "padding", "updatedAt")
    SELECT
      'invoice',
      COALESCE((SELECT "invoicePrefix" FROM "CompanySettings" WHERE "id" = 'default'), 'INV'),
      1,
      3,
      CURRENT_TIMESTAMP
    ON CONFLICT ("key") DO NOTHING
  `;
}

async function ensureReceiptSequence(tx: Prisma.TransactionClient) {
  await tx.$executeRaw`
    INSERT INTO "DocumentSequence" ("key", "prefix", "nextNumber", "padding", "updatedAt")
    VALUES ('receipt', 'RCP', 1, 3, CURRENT_TIMESTAMP)
    ON CONFLICT ("key") DO NOTHING
  `;
}

async function ensureCreditNoteSequence(tx: Prisma.TransactionClient) {
  await tx.$executeRaw`
    INSERT INTO "DocumentSequence" ("key", "prefix", "nextNumber", "padding", "updatedAt")
    VALUES ('credit_note', 'CN', 1, 3, CURRENT_TIMESTAMP)
    ON CONFLICT ("key") DO NOTHING
  `;
}

async function ensureTicketSequence(tx: Prisma.TransactionClient) {
  await tx.$executeRaw`
    INSERT INTO "DocumentSequence" ("key", "prefix", "nextNumber", "padding", "updatedAt")
    VALUES ('ticket', 'TKT', 1, 3, CURRENT_TIMESTAMP)
    ON CONFLICT ("key") DO NOTHING
  `;
}
