-- AlterTable
ALTER TABLE "Lead" ADD COLUMN "score" INTEGER NOT NULL DEFAULT 0;

-- Backfill. Keep the points in sync with server/src/lib/lead-score.ts.
UPDATE "Lead"
SET "score" =
  CASE "status"
    WHEN 'CONTACTED' THEN 5
    WHEN 'REPLIED' THEN 10
    WHEN 'QUALIFIED' THEN 20
    WHEN 'PROPOSAL' THEN 30
    WHEN 'NEGOTIATION' THEN 40
    WHEN 'CONVERTED' THEN 50
    ELSE 0
  END
  + CASE "monthlyBudget"
    WHEN 'under_500' THEN 5
    WHEN '500_2k' THEN 15
    WHEN '2k_5k' THEN 25
    WHEN '5k_plus' THEN 40
    ELSE 0
  END
  + CASE regexp_replace(lower(trim(replace("source", '_', ' '))), '\s+', ' ', 'g')
    WHEN 'schedule call' THEN 20
    WHEN 'whatsapp' THEN 15
    WHEN 'referral' THEN 15
    WHEN 'linkedin' THEN 15
    WHEN 'manual' THEN 10
    WHEN 'email outreach' THEN 10
    WHEN 'website form' THEN 5
    WHEN 'contact form' THEN 5
    ELSE 0
  END;

-- CreateIndex
CREATE INDEX "Lead_score_idx" ON "Lead"("score");
