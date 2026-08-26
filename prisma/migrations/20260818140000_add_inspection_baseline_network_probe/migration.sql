CREATE TABLE "inspection_templates" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "builtin" BOOLEAN NOT NULL DEFAULT false,
  "checks" JSONB NOT NULL DEFAULT '[]',
  "created_by" TEXT NOT NULL DEFAULT 'system',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "inspection_templates_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "inspection_runs" (
  "id" TEXT NOT NULL,
  "template_id" TEXT,
  "template_name" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "operator" TEXT NOT NULL,
  "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "inspection_runs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "inspection_run_items" (
  "id" TEXT NOT NULL,
  "run_id" TEXT NOT NULL,
  "check_key" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "evidence" JSONB NOT NULL DEFAULT '{}',
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "inspection_run_items_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "config_baselines" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "host_id" TEXT NOT NULL,
  "target_directory" TEXT NOT NULL,
  "file_name" TEXT NOT NULL,
  "expected_md5" TEXT NOT NULL,
  "expected_content_base64" TEXT,
  "max_file_size" INTEGER NOT NULL DEFAULT 1048576,
  "interval_minutes" INTEGER NOT NULL DEFAULT 60,
  "cooldown_minutes" INTEGER NOT NULL DEFAULT 30,
  "alert_level" TEXT NOT NULL DEFAULT '警告',
  "last_checked_at" TIMESTAMP(3),
  "last_triggered_at" TIMESTAMP(3),
  "last_status" TEXT NOT NULL DEFAULT 'unknown',
  "last_actual_md5" TEXT,
  "last_error" TEXT,
  "created_by" TEXT NOT NULL DEFAULT 'system',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "config_baselines_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "config_baseline_checks" (
  "id" TEXT NOT NULL,
  "baseline_id" TEXT NOT NULL,
  "batch_job_id" TEXT,
  "status" TEXT NOT NULL,
  "expected_md5" TEXT NOT NULL,
  "actual_md5" TEXT,
  "detail" TEXT NOT NULL,
  "error_message" TEXT,
  "alert_id" TEXT,
  "notification_results" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "config_baseline_checks_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "network_probe_rules" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "type" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "port" INTEGER,
  "url" TEXT,
  "method" TEXT NOT NULL DEFAULT 'GET',
  "keyword" TEXT NOT NULL DEFAULT '',
  "expected_status" INTEGER,
  "expected_address" TEXT,
  "source_host_id" TEXT,
  "timeout_ms" INTEGER NOT NULL DEFAULT 5000,
  "interval_seconds" INTEGER NOT NULL DEFAULT 60,
  "failure_threshold" INTEGER NOT NULL DEFAULT 3,
  "cooldown_minutes" INTEGER NOT NULL DEFAULT 30,
  "alert_level" TEXT NOT NULL DEFAULT '警告',
  "last_checked_at" TIMESTAMP(3),
  "last_triggered_at" TIMESTAMP(3),
  "last_healthy_at" TIMESTAMP(3),
  "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
  "trigger_count" INTEGER NOT NULL DEFAULT 0,
  "last_status" TEXT NOT NULL DEFAULT 'unknown',
  "last_latency_ms" INTEGER,
  "last_resolved_address" TEXT,
  "last_status_code" INTEGER,
  "last_response_snippet" TEXT NOT NULL DEFAULT '',
  "last_error" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "network_probe_rules_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "network_probe_histories" (
  "id" TEXT NOT NULL,
  "rule_id" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "latency_ms" INTEGER,
  "resolved_address" TEXT,
  "status_code" INTEGER,
  "response_snippet" TEXT NOT NULL DEFAULT '',
  "error_message" TEXT,
  "alert_id" TEXT,
  "notification_results" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "checked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "network_probe_histories_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "inspection_templates_enabled_idx" ON "inspection_templates"("enabled");
CREATE INDEX "inspection_templates_builtin_idx" ON "inspection_templates"("builtin");
CREATE INDEX "inspection_runs_template_id_started_at_idx" ON "inspection_runs"("template_id", "started_at");
CREATE INDEX "inspection_runs_status_started_at_idx" ON "inspection_runs"("status", "started_at");
CREATE INDEX "inspection_run_items_run_id_sort_order_idx" ON "inspection_run_items"("run_id", "sort_order");
CREATE INDEX "inspection_run_items_status_idx" ON "inspection_run_items"("status");
CREATE INDEX "config_baselines_enabled_last_checked_at_idx" ON "config_baselines"("enabled", "last_checked_at");
CREATE INDEX "config_baselines_host_id_idx" ON "config_baselines"("host_id");
CREATE INDEX "config_baselines_last_status_idx" ON "config_baselines"("last_status");
CREATE INDEX "config_baseline_checks_baseline_id_started_at_idx" ON "config_baseline_checks"("baseline_id", "started_at");
CREATE INDEX "config_baseline_checks_status_started_at_idx" ON "config_baseline_checks"("status", "started_at");
CREATE INDEX "config_baseline_checks_batch_job_id_idx" ON "config_baseline_checks"("batch_job_id");
CREATE INDEX "config_baseline_checks_alert_id_idx" ON "config_baseline_checks"("alert_id");
CREATE INDEX "network_probe_rules_enabled_last_checked_at_idx" ON "network_probe_rules"("enabled", "last_checked_at");
CREATE INDEX "network_probe_rules_type_idx" ON "network_probe_rules"("type");
CREATE INDEX "network_probe_rules_source_host_id_idx" ON "network_probe_rules"("source_host_id");
CREATE INDEX "network_probe_rules_last_status_idx" ON "network_probe_rules"("last_status");
CREATE INDEX "network_probe_histories_rule_id_checked_at_idx" ON "network_probe_histories"("rule_id", "checked_at");
CREATE INDEX "network_probe_histories_status_checked_at_idx" ON "network_probe_histories"("status", "checked_at");
CREATE INDEX "network_probe_histories_alert_id_idx" ON "network_probe_histories"("alert_id");

ALTER TABLE "inspection_runs" ADD CONSTRAINT "inspection_runs_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "inspection_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "inspection_run_items" ADD CONSTRAINT "inspection_run_items_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "inspection_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "config_baselines" ADD CONSTRAINT "config_baselines_host_id_fkey" FOREIGN KEY ("host_id") REFERENCES "hosts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "config_baseline_checks" ADD CONSTRAINT "config_baseline_checks_baseline_id_fkey" FOREIGN KEY ("baseline_id") REFERENCES "config_baselines"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "network_probe_rules" ADD CONSTRAINT "network_probe_rules_source_host_id_fkey" FOREIGN KEY ("source_host_id") REFERENCES "hosts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "network_probe_histories" ADD CONSTRAINT "network_probe_histories_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "network_probe_rules"("id") ON DELETE CASCADE ON UPDATE CASCADE;
