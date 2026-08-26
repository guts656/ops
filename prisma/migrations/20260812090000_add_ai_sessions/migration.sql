CREATE TABLE "ai_sessions" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'active',
  "context_type" TEXT,
  "context_id" TEXT,
  "next_sequence" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ai_sessions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ai_messages" (
  "id" TEXT NOT NULL,
  "session_id" TEXT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "role" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "prompt_tokens" INTEGER,
  "completion_tokens" INTEGER,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ai_messages_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ai_tool_calls" (
  "id" TEXT NOT NULL,
  "session_id" TEXT NOT NULL,
  "message_id" TEXT,
  "provider_call_id" TEXT,
  "tool_name" TEXT NOT NULL,
  "arguments" JSONB NOT NULL,
  "result" JSONB,
  "status" TEXT NOT NULL,
  "duration_ms" INTEGER,
  "trace_id" TEXT,
  "error" TEXT,
  "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completed_at" TIMESTAMP(3),
  CONSTRAINT "ai_tool_calls_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ai_sessions_user_id_updated_at_idx" ON "ai_sessions"("user_id", "updated_at");
CREATE INDEX "ai_sessions_user_id_status_updated_at_idx" ON "ai_sessions"("user_id", "status", "updated_at");
CREATE UNIQUE INDEX "ai_messages_session_id_sequence_key" ON "ai_messages"("session_id", "sequence");
CREATE INDEX "ai_messages_session_id_created_at_idx" ON "ai_messages"("session_id", "created_at");
CREATE INDEX "ai_tool_calls_session_id_started_at_idx" ON "ai_tool_calls"("session_id", "started_at");
CREATE INDEX "ai_tool_calls_message_id_idx" ON "ai_tool_calls"("message_id");
CREATE INDEX "ai_tool_calls_trace_id_idx" ON "ai_tool_calls"("trace_id");

ALTER TABLE "ai_sessions"
ADD CONSTRAINT "ai_sessions_user_id_fkey"
FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ai_messages"
ADD CONSTRAINT "ai_messages_session_id_fkey"
FOREIGN KEY ("session_id") REFERENCES "ai_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ai_tool_calls"
ADD CONSTRAINT "ai_tool_calls_session_id_fkey"
FOREIGN KEY ("session_id") REFERENCES "ai_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ai_tool_calls"
ADD CONSTRAINT "ai_tool_calls_message_id_fkey"
FOREIGN KEY ("message_id") REFERENCES "ai_messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;
