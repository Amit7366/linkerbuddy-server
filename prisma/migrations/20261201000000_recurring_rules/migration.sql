-- CreateEnum
CREATE TYPE "RecurringTarget" AS ENUM ('INVOICE', 'EXPENSE');

-- CreateEnum
CREATE TYPE "RecurringInterval" AS ENUM ('MONTHLY');

-- CreateTable
CREATE TABLE "RecurringRule" (
    "id" TEXT NOT NULL,
    "target" "RecurringTarget" NOT NULL,
    "interval" "RecurringInterval" NOT NULL DEFAULT 'MONTHLY',
    "nextRunOn" DATE NOT NULL,
    "template" JSONB NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecurringRule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RecurringRule_target_active_nextRunOn_idx" ON "RecurringRule"("target", "active", "nextRunOn");

-- CreateIndex
CREATE INDEX "RecurringRule_nextRunOn_idx" ON "RecurringRule"("nextRunOn");

-- AddForeignKey
ALTER TABLE "RecurringRule" ADD CONSTRAINT "RecurringRule_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
