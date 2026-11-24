-- AlterTable
ALTER TABLE "CrmTask" ADD COLUMN "deletedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "CrmTask_deletedAt_idx" ON "CrmTask"("deletedAt");
