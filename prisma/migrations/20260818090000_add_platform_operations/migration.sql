CREATE TABLE "notification_deliveries" (
    "id" TEXT NOT NULL,
    "event_type" TEXT NOT NULL DEFAULT 'monitor',
    "entity_type" TEXT,
    "entity_id" TEXT,
    "channel" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "final_attempt" BOOLEAN NOT NULL DEFAULT true,
    "http_status" INTEGER,
    "provider_code" TEXT,
    "provider_message" TEXT,
    "error_message" TEXT,
    "duration_ms" INTEGER,
    "content_preview" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_deliveries_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "notification_deliveries_created_at_idx" ON "notification_deliveries"("created_at");
CREATE INDEX "notification_deliveries_channel_created_at_idx" ON "notification_deliveries"("channel", "created_at");
CREATE INDEX "notification_deliveries_status_created_at_idx" ON "notification_deliveries"("status", "created_at");
CREATE INDEX "notification_deliveries_final_attempt_created_at_idx" ON "notification_deliveries"("final_attempt", "created_at");
CREATE INDEX "notification_deliveries_entity_type_entity_id_idx" ON "notification_deliveries"("entity_type", "entity_id");
