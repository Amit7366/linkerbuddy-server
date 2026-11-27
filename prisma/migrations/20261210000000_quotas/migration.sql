-- AlterTable
ALTER TABLE "Lead" ADD COLUMN     "wonAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "Quota" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "teamId" TEXT,
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "targetCents" INTEGER NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Quota_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Quota_periodStart_idx" ON "Quota"("periodStart");

-- CreateIndex
CREATE UNIQUE INDEX "Quota_userId_periodStart_key" ON "Quota"("userId", "periodStart");

-- CreateIndex
CREATE UNIQUE INDEX "Quota_teamId_periodStart_key" ON "Quota"("teamId", "periodStart");

-- CreateIndex
CREATE INDEX "Lead_wonAt_idx" ON "Lead"("wonAt");

-- AddForeignKey
ALTER TABLE "Quota" ADD CONSTRAINT "Quota_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quota" ADD CONSTRAINT "Quota_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quota" ADD CONSTRAINT "Quota_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- A quota belongs to exactly one user or one team, has a positive target, and covers one month.
ALTER TABLE "Quota" ADD CONSTRAINT "Quota_owner_check" CHECK (("userId" IS NULL) <> ("teamId" IS NULL));
ALTER TABLE "Quota" ADD CONSTRAINT "Quota_target_check" CHECK ("targetCents" > 0);
ALTER TABLE "Quota" ADD CONSTRAINT "Quota_month_check" CHECK (
  EXTRACT(DAY FROM "periodStart") = 1
  AND "periodEnd" = ("periodStart" + INTERVAL '1 month' - INTERVAL '1 day')::date
);

-- Backfill: leads already won take the time of their last recorded move to Won, else their last update.
UPDATE "Lead" AS l
SET "wonAt" = COALESCE(
  (
    SELECT MAX(a."createdAt")
    FROM "AuditLog" a
    WHERE a."entityType" = 'Lead'
      AND a."entityId" = l."id"
      AND a."after"->>'status' = 'CONVERTED'
  ),
  l."updatedAt"
)
WHERE l."status" = 'CONVERTED';

-- Stamp "wonAt" on every write that moves a lead to Won, and clear it when the lead leaves Won.
-- Prisma stores timestamps as UTC without a zone, so use UTC regardless of the session time zone.
CREATE OR REPLACE FUNCTION lead_won_at() RETURNS trigger AS $$
BEGIN
  IF NEW."status" <> 'CONVERTED' THEN
    NEW."wonAt" := NULL;
  ELSIF TG_OP = 'INSERT' THEN
    NEW."wonAt" := COALESCE(NEW."wonAt", now() AT TIME ZONE 'UTC');
  ELSIF OLD."status" <> 'CONVERTED' THEN
    NEW."wonAt" := now() AT TIME ZONE 'UTC';
  ELSE
    NEW."wonAt" := COALESCE(OLD."wonAt", NEW."wonAt", now() AT TIME ZONE 'UTC');
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER lead_won_at
BEFORE INSERT OR UPDATE OF "status", "wonAt" ON "Lead"
FOR EACH ROW EXECUTE FUNCTION lead_won_at();
