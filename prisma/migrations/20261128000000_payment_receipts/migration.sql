-- Seed receipt document numbers (F-039 / T-073).
INSERT INTO "DocumentSequence" ("key", "prefix", "nextNumber", "padding", "updatedAt")
VALUES ('receipt', 'RCP', 1, 3, CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;

-- Persist the allocated receipt number on first PDF download.
ALTER TABLE "ClientPayment" ADD COLUMN "receiptNumber" TEXT;

CREATE UNIQUE INDEX "ClientPayment_receiptNumber_key" ON "ClientPayment"("receiptNumber");
