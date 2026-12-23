'use strict';

// Shared, minimal PostgreSQL tables for the isolated memory checks.
const current = `
  CREATE TABLE user_memories (
    id text PRIMARY KEY, user_id text NOT NULL, content text NOT NULL, content_hash text,
    embedding vector(1536), category text, importance_score float8 NOT NULL DEFAULT 0,
    confidence float8 NOT NULL DEFAULT 0.8, source text, last_accessed_at timestamp NOT NULL DEFAULT now(),
    access_count integer NOT NULL DEFAULT 0, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL,
    UNIQUE(user_id, content_hash)
  );
  CREATE TABLE user_memory_embeddings (
    id text PRIMARY KEY, memory_id text NOT NULL REFERENCES user_memories(id) ON DELETE CASCADE,
    embedding bytea NOT NULL, created_at timestamp NOT NULL DEFAULT now()
  );`;

const shared = `
  CREATE TABLE system_settings (id text PRIMARY KEY, key text UNIQUE NOT NULL, value text NOT NULL);
  CREATE TYPE "MessageRole" AS ENUM ('USER','ASSISTANT');
  CREATE TABLE chats (
    id text PRIMARY KEY, title text, "userId" text NOT NULL, "deletedAt" timestamp
  );
  CREATE TABLE messages (
    id text PRIMARY KEY, "chatId" text NOT NULL REFERENCES chats(id), role "MessageRole" NOT NULL,
    timestamp timestamp NOT NULL DEFAULT now(), "deletedAt" timestamp, content text NOT NULL, metadata jsonb
  );`;

module.exports = { current, shared };
