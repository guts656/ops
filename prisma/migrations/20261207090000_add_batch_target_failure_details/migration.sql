ALTER TABLE "batch_job_targets"
  ADD COLUMN "failure_kind" TEXT,
  ADD COLUMN "outcome_unknown" BOOLEAN NOT NULL DEFAULT false;
