-- CreateTable
CREATE TABLE "DocumentSequence" (
    "key" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "nextNumber" INTEGER NOT NULL,
    "padding" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentSequence_pkey" PRIMARY KEY ("key")
);

-- Seed the quote counter one past the highest existing QT-year-n suffix.
-- An empty quote table starts at 1. Existing quote numbers are not changed.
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
FROM "CrmQuote";
