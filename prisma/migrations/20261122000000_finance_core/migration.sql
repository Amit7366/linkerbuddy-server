-- CreateEnum
CREATE TYPE "PaymentMethodType" AS ENUM ('CASH', 'BANK', 'CARD', 'BKASH', 'NAGAD', 'PAYPAL', 'STRIPE', 'CHEQUE', 'OTHER');

-- CreateTable
CREATE TABLE "PaymentMethod" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "PaymentMethodType" NOT NULL,
    "details" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentMethod_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PaymentMethod_active_idx" ON "PaymentMethod"("active");

-- At most one default payment method.
CREATE UNIQUE INDEX "PaymentMethod_one_default_idx" ON "PaymentMethod" ("isDefault") WHERE "isDefault" = true;

-- Seed inactive starters. Cash is the default once a human activates it.
INSERT INTO "PaymentMethod" ("id", "name", "type", "details", "active", "isDefault", "createdAt", "updatedAt")
VALUES
  ('pm_seed_cash', 'Cash', 'CASH', NULL, false, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('pm_seed_bank', 'Bank transfer', 'BANK', NULL, false, false, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('pm_seed_card', 'Card', 'CARD', NULL, false, false, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
