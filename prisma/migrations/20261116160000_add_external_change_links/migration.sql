CREATE TABLE "external_changes" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "external_key" TEXT NOT NULL,
    "workspace_slug" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "state_id" TEXT,
    "state_group" TEXT,
    "priority" TEXT,
    "approval_status" TEXT,
    "planned_start" TIMESTAMP(3),
    "planned_end" TIMESTAMP(3),
    "snapshot" JSONB NOT NULL DEFAULT '{}',
    "last_synced_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "external_changes_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "change_associations" (
    "id" TEXT NOT NULL,
    "change_id" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "relation" TEXT NOT NULL DEFAULT 'affected',
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "change_associations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "external_webhook_events" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "delivery_id" TEXT,
    "event_type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "processed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "external_webhook_events_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "batch_jobs" ADD COLUMN "external_change_id" TEXT;
ALTER TABLE "hosts" ADD COLUMN "maintenance_change_id" TEXT;
ALTER TABLE "self_healing_approvals" ADD COLUMN "external_change_id" TEXT;

CREATE UNIQUE INDEX "external_changes_provider_external_id_key" ON "external_changes"("provider", "external_id");
CREATE INDEX "external_changes_external_key_idx" ON "external_changes"("external_key");
CREATE INDEX "external_changes_state_group_idx" ON "external_changes"("state_group");
CREATE UNIQUE INDEX "change_associations_change_id_entity_type_entity_id_relation_key" ON "change_associations"("change_id", "entity_type", "entity_id", "relation");
CREATE INDEX "change_associations_entity_type_entity_id_idx" ON "change_associations"("entity_type", "entity_id");
CREATE UNIQUE INDEX "external_webhook_events_provider_event_id_key" ON "external_webhook_events"("provider", "event_id");
CREATE INDEX "external_webhook_events_provider_delivery_id_idx" ON "external_webhook_events"("provider", "delivery_id");
CREATE INDEX "batch_jobs_external_change_id_idx" ON "batch_jobs"("external_change_id");
CREATE INDEX "hosts_maintenance_change_id_idx" ON "hosts"("maintenance_change_id");
CREATE INDEX "self_healing_approvals_external_change_id_idx" ON "self_healing_approvals"("external_change_id");

ALTER TABLE "batch_jobs" ADD CONSTRAINT "batch_jobs_external_change_id_fkey" FOREIGN KEY ("external_change_id") REFERENCES "external_changes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "hosts" ADD CONSTRAINT "hosts_maintenance_change_id_fkey" FOREIGN KEY ("maintenance_change_id") REFERENCES "external_changes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "self_healing_approvals" ADD CONSTRAINT "self_healing_approvals_external_change_id_fkey" FOREIGN KEY ("external_change_id") REFERENCES "external_changes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "change_associations" ADD CONSTRAINT "change_associations_change_id_fkey" FOREIGN KEY ("change_id") REFERENCES "external_changes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
