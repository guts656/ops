ALTER TABLE "inspection_templates"
ADD COLUMN "schedule_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "daily_time" TEXT NOT NULL DEFAULT '08:30',
ADD COLUMN "notify_on_abnormal" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "next_run_at" TIMESTAMP(3),
ADD COLUMN "last_scheduled_at" TIMESTAMP(3);

ALTER TABLE "inspection_runs"
ADD COLUMN "trigger" TEXT NOT NULL DEFAULT 'manual',
ADD COLUMN "notification_results" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
