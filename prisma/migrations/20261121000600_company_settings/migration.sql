-- CreateTable
CREATE TABLE "CompanySettings" (
    "id" TEXT NOT NULL,
    "legalName" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "addressLine1" TEXT NOT NULL,
    "addressLine2" TEXT,
    "city" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "postalCode" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "logoStorageKey" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'usd',
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Dhaka',
    "dateFormat" TEXT NOT NULL DEFAULT 'MMM D, YYYY',
    "invoicePrefix" TEXT NOT NULL DEFAULT 'INV',
    "paymentTermsDays" INTEGER NOT NULL DEFAULT 14,
    "defaultTaxBps" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompanySettings_pkey" PRIMARY KEY ("id")
);

-- Seed the singleton from the current Linkerbuddy company details.
INSERT INTO "CompanySettings" (
    "id",
    "legalName",
    "email",
    "phone",
    "addressLine1",
    "city",
    "state",
    "postalCode",
    "country",
    "currency",
    "timezone",
    "dateFormat",
    "invoicePrefix",
    "paymentTermsDays",
    "defaultTaxBps",
    "updatedAt"
) VALUES (
    'default',
    'Linkerbuddy',
    'admin@linkerbuddy.com',
    '+1 (606) 415-0230',
    '30 N GOULD ST STE R',
    'SHERIDAN',
    'WY',
    '82801',
    'USA',
    'usd',
    'Asia/Dhaka',
    'MMM D, YYYY',
    'INV',
    14,
    0,
    CURRENT_TIMESTAMP
);
