CREATE TABLE IF NOT EXISTS "self_healing_approvals" (
    "id" TEXT NOT NULL,
    "rule_id" TEXT NOT NULL,
    "rule_name" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "context" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "approved_by" TEXT,
    "approved_at" TIMESTAMP(3),
    "execution_id" TEXT,
    "rollback_status" TEXT,
    "rollback_results" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "self_healing_approvals_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "self_healing_approvals_status_created_at_idx" ON "self_healing_approvals"("status", "created_at");
CREATE INDEX IF NOT EXISTS "self_healing_approvals_rule_id_service_status_idx" ON "self_healing_approvals"("rule_id", "service", "status");
ALTER TABLE "self_healing_approvals" ADD CONSTRAINT "self_healing_approvals_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "self_healing_rules"("id") ON DELETE CASCADE ON UPDATE CASCADE;
