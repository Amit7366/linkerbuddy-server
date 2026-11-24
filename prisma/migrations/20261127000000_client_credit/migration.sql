-- AlterEnum
ALTER TYPE "PaymentMethodType" ADD VALUE 'CREDIT';

-- CreateTable
CREATE TABLE "ClientCredit" (
    "companyId" TEXT NOT NULL,
    "balanceCents" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientCredit_pkey" PRIMARY KEY ("companyId"),
    CONSTRAINT "ClientCredit_balanceCents_nonneg" CHECK ("balanceCents" >= 0)
);

-- AddForeignKey
ALTER TABLE "ClientCredit" ADD CONSTRAINT "ClientCredit_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Seed an active client-credit method for applying prepaid balances.
INSERT INTO "PaymentMethod" ("id", "name", "type", "details", "active", "isDefault", "createdAt", "updatedAt")
VALUES
  ('pm_seed_credit', 'Client credit', 'CREDIT', 'Apply prepaid credit without a second income row', true, false, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;
