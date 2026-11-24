-- AlterTable
ALTER TABLE "CrmActivity" ADD COLUMN "type" TEXT,
ADD COLUMN "body" TEXT,
ADD COLUMN "actorId" TEXT,
ADD COLUMN "metadata" JSONB;

-- CreateIndex
CREATE INDEX "CrmActivity_actorId_idx" ON "CrmActivity"("actorId");

-- AddForeignKey
ALTER TABLE "CrmActivity" ADD CONSTRAINT "CrmActivity_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
