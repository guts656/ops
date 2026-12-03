ALTER TABLE "self_healing_rules"
ADD COLUMN "scope" JSONB NOT NULL DEFAULT '{}'::jsonb;
