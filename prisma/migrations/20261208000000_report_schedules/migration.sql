-- CreateEnum
CREATE TYPE "ReportSchedule" AS ENUM ('WEEKLY');

-- AlterTable
ALTER TABLE "SavedReport" ADD COLUMN     "schedule" "ReportSchedule";

-- CreateTable
CREATE TABLE "SavedReportDelivery" (
    "id" TEXT NOT NULL,
    "savedReportId" TEXT NOT NULL,
    "weekKey" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SavedReportDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SavedReportDelivery_savedReportId_weekKey_key" ON "SavedReportDelivery"("savedReportId", "weekKey");

-- CreateIndex
CREATE INDEX "SavedReport_schedule_idx" ON "SavedReport"("schedule");

-- AddForeignKey
ALTER TABLE "SavedReportDelivery" ADD CONSTRAINT "SavedReportDelivery_savedReportId_fkey" FOREIGN KEY ("savedReportId") REFERENCES "SavedReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;

