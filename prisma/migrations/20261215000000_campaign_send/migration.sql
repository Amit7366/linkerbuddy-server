-- AlterEnum
ALTER TYPE "CampaignMemberStatus" ADD VALUE 'SENDING';

-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN     "body" TEXT,
ADD COLUMN     "completedAt" TIMESTAMP(3),
ADD COLUMN     "sentById" TEXT,
ADD COLUMN     "subject" TEXT;

-- AlterTable
ALTER TABLE "CampaignMember" ADD COLUMN     "attemptedAt" TIMESTAMP(3),
ADD COLUMN     "email" TEXT,
ADD COLUMN     "lastError" TEXT,
ADD COLUMN     "unsubscribeTokenHash" TEXT;

-- CreateTable
CREATE TABLE "EmailSuppression" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "campaignId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailSuppression_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EmailSuppression_email_key" ON "EmailSuppression"("email");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignMember_unsubscribeTokenHash_key" ON "CampaignMember"("unsubscribeTokenHash");


-- Addresses are stored trimmed and lowercased so a lookup never misses on case.
ALTER TABLE "EmailSuppression" ADD CONSTRAINT "EmailSuppression_email_normalized"
  CHECK ("email" = lower(btrim("email")) AND "email" <> '');
