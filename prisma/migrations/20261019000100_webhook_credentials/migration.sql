CREATE TABLE IF NOT EXISTS "webhook_credentials" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "last_used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "webhook_credentials_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "webhook_credentials_token_hash_key" ON "webhook_credentials"("token_hash");
CREATE INDEX IF NOT EXISTS "webhook_credentials_source_revoked_at_idx" ON "webhook_credentials"("source", "revoked_at");
