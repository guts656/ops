CREATE TABLE "host_protection_reports" (
    "host_id" TEXT NOT NULL,
    "sampled_at" TIMESTAMP(3) NOT NULL,
    "signals" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "host_protection_reports_pkey" PRIMARY KEY ("host_id")
);

CREATE INDEX "host_protection_reports_sampled_at_idx" ON "host_protection_reports"("sampled_at");

ALTER TABLE "host_protection_reports" ADD CONSTRAINT "host_protection_reports_host_id_fkey"
    FOREIGN KEY ("host_id") REFERENCES "hosts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
