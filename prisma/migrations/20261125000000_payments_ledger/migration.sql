-- CreateEnum
CREATE TYPE "ClientPaymentKind" AS ENUM ('PAYMENT', 'REFUND');
CREATE TYPE "LedgerDirection" AS ENUM ('INCOME', 'EXPENSE');
CREATE TYPE "LedgerPolarity" AS ENUM ('NORMAL', 'REVERSAL');
CREATE TYPE "LedgerSourceType" AS ENUM ('PAYMENT', 'REFUND', 'EXPENSE', 'CREDIT_NOTE', 'ADJUSTMENT');

-- CreateTable
CREATE TABLE "ClientPayment" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "kind" "ClientPaymentKind" NOT NULL DEFAULT 'PAYMENT',
    "amountCents" INTEGER NOT NULL,
    "paidAt" TIMESTAMP(3) NOT NULL,
    "paymentMethodId" TEXT NOT NULL,
    "reference" TEXT,
    "notes" TEXT,
    "createdById" TEXT,
    "refundOfId" TEXT,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientPayment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ClientPayment_amountCents_positive" CHECK ("amountCents" > 0)
);

CREATE TABLE "FinancialTransaction" (
    "id" TEXT NOT NULL,
    "postedOn" DATE NOT NULL,
    "direction" "LedgerDirection" NOT NULL,
    "polarity" "LedgerPolarity" NOT NULL DEFAULT 'NORMAL',
    "category" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "sourceType" "LedgerSourceType" NOT NULL,
    "sourceId" TEXT NOT NULL,
    "companyId" TEXT,
    "paymentMethodId" TEXT,
    "createdById" TEXT,
    "memo" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinancialTransaction_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FinancialTransaction_amountCents_positive" CHECK ("amountCents" > 0)
);

-- CreateIndex
CREATE UNIQUE INDEX "ClientPayment_idempotencyKey_key" ON "ClientPayment"("idempotencyKey");
CREATE INDEX "ClientPayment_invoiceId_idx" ON "ClientPayment"("invoiceId");
CREATE INDEX "ClientPayment_companyId_idx" ON "ClientPayment"("companyId");
CREATE INDEX "ClientPayment_paidAt_idx" ON "ClientPayment"("paidAt");
CREATE UNIQUE INDEX "FinancialTransaction_sourceType_sourceId_key" ON "FinancialTransaction"("sourceType", "sourceId");
CREATE INDEX "FinancialTransaction_postedOn_idx" ON "FinancialTransaction"("postedOn");
CREATE INDEX "FinancialTransaction_direction_idx" ON "FinancialTransaction"("direction");
CREATE INDEX "FinancialTransaction_companyId_idx" ON "FinancialTransaction"("companyId");

-- AddForeignKey
ALTER TABLE "ClientPayment" ADD CONSTRAINT "ClientPayment_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClientPayment" ADD CONSTRAINT "ClientPayment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClientPayment" ADD CONSTRAINT "ClientPayment_paymentMethodId_fkey" FOREIGN KEY ("paymentMethodId") REFERENCES "PaymentMethod"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClientPayment" ADD CONSTRAINT "ClientPayment_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ClientPayment" ADD CONSTRAINT "ClientPayment_refundOfId_fkey" FOREIGN KEY ("refundOfId") REFERENCES "ClientPayment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_paymentMethodId_fkey" FOREIGN KEY ("paymentMethodId") REFERENCES "PaymentMethod"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
