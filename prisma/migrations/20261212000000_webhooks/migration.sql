-- CreateEnum
CREATE TYPE "WebhookDeliveryStatus" AS ENUM ('PENDING', 'SENDING', 'SUCCEEDED', 'FAILED');

-- CreateTable
CREATE TABLE "WebhookEndpoint" (
    "id" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "secretPrefix" TEXT NOT NULL,
    "events" TEXT[],
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WebhookEndpoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookDelivery" (
    "id" TEXT NOT NULL,
    "endpointId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "payload" TEXT,
    "status" "WebhookDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastStatusCode" INTEGER,
    "lastError" TEXT,
    "lastAttemptAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WebhookEndpoint_active_idx" ON "WebhookEndpoint"("active");

-- CreateIndex
CREATE INDEX "WebhookDelivery_status_attempts_idx" ON "WebhookDelivery"("status", "attempts");

-- CreateIndex
CREATE INDEX "WebhookDelivery_endpointId_createdAt_idx" ON "WebhookDelivery"("endpointId", "createdAt");

-- AddForeignKey
ALTER TABLE "WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_endpointId_fkey" FOREIGN KEY ("endpointId") REFERENCES "WebhookEndpoint"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Only the two events F-063 defines.
ALTER TABLE "WebhookEndpoint" ADD CONSTRAINT "WebhookEndpoint_events_check"
  CHECK (cardinality("events") > 0 AND "events" <@ ARRAY['invoice.paid', 'lead.converted']::TEXT[]);

-- Queue one delivery per active subscribed endpoint when a row enters the event's state. Triggers run
-- inside the writing transaction, so a rolled-back payment or stage move queues nothing.
CREATE OR REPLACE FUNCTION webhook_enqueue(event_name TEXT, entity_id TEXT) RETURNS VOID AS $$
BEGIN
  -- Timestamps are UTC like the rest of Prisma's columns, whatever the session time zone.
  INSERT INTO "WebhookDelivery" ("id", "endpointId", "event", "entityId", "createdAt")
  SELECT gen_random_uuid()::TEXT, e."id", event_name, entity_id, now() AT TIME ZONE 'UTC'
  FROM "WebhookEndpoint" e
  WHERE e."active" AND event_name = ANY(e."events");
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION webhook_invoice_paid() RETURNS TRIGGER AS $$
BEGIN
  IF NEW."status" = 'PAID' AND (TG_OP = 'INSERT' OR OLD."status" IS DISTINCT FROM 'PAID') THEN
    PERFORM webhook_enqueue('invoice.paid', NEW."id");
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "webhook_invoice_paid"
  AFTER INSERT OR UPDATE OF "status" ON "Invoice"
  FOR EACH ROW EXECUTE FUNCTION webhook_invoice_paid();

CREATE OR REPLACE FUNCTION webhook_lead_converted() RETURNS TRIGGER AS $$
BEGIN
  IF NEW."status" = 'CONVERTED' AND (TG_OP = 'INSERT' OR OLD."status" IS DISTINCT FROM 'CONVERTED') THEN
    PERFORM webhook_enqueue('lead.converted', NEW."id");
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "webhook_lead_converted"
  AFTER INSERT OR UPDATE OF "status" ON "Lead"
  FOR EACH ROW EXECUTE FUNCTION webhook_lead_converted();
