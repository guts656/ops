ALTER TABLE "hosts" ADD COLUMN "market_type" TEXT NOT NULL DEFAULT 'CN_INTERNAL';

CREATE INDEX "hosts_market_type_idx" ON "hosts"("market_type");
