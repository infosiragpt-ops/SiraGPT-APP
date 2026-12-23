'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { shared } = require('./memory-tables.cjs');
const { backend } = require('./private-store.cjs');

async function seed(sql, chatId = 'primary') {
  await sql.query(shared);
  await sql.query('CREATE TABLE users (id text PRIMARY KEY); ALTER TABLE messages ' +
    'ADD COLUMN tokens bigint, ADD COLUMN files jsonb, ADD COLUMN feedback text, ' +
    'ADD COLUMN reasoning text, ADD COLUMN reasoning_details jsonb, ADD COLUMN "runId" text');
  for (const name of ['20260609190000_add_agent_steps_and_mcp_servers', '20260704053000_add_agent_steps_trace_id']) {
    await sql.query(fs.readFileSync(path.join(backend, 'prisma/migrations', name, 'migration.sql'), 'utf8'));
  }
  await sql.query("INSERT INTO users VALUES ('owner'), ('other')");
  await sql.query('INSERT INTO chats (id,"userId") VALUES ($1,$2), ($3,$2), ($4,$5)', [chatId, 'owner', 'other-chat', 'peer-chat', 'other']);
}

const chatFields = `ALTER TABLE chats
  ADD COLUMN model text NOT NULL DEFAULT 'test',
  ADD COLUMN "createdAt" timestamp NOT NULL DEFAULT now(),
  ADD COLUMN "updatedAt" timestamp NOT NULL DEFAULT now(),
  ADD COLUMN "isShared" boolean DEFAULT false,
  ADD COLUMN "shareId" text,
  ADD COLUMN "isArchived" boolean DEFAULT false,
  ADD COLUMN "isPinned" boolean DEFAULT false,
  ADD COLUMN "pinnedAt" timestamp,
  ADD COLUMN "draftText" text,
  ADD COLUMN context_summary text,
  ADD COLUMN context_summary_until timestamp,
  ADD COLUMN context_summary_meta jsonb,
  ADD COLUMN pinned_app_ids jsonb,
  ADD COLUMN pin_revision integer DEFAULT 0,
  ADD COLUMN "preferredResponseLanguage" text,
  ADD COLUMN "googleCalendarContext" jsonb,
  ADD COLUMN "isWordConnectorChat" boolean DEFAULT false,
  ADD COLUMN "wordContent" text,
  ADD COLUMN "isExcelConnectorChat" boolean DEFAULT false,
  ADD COLUMN "excelContent" jsonb,
  ADD COLUMN "customGptId" text,
  ADD COLUMN "projectId" text,
  ADD COLUMN cowork_workspace_id text,
  ADD COLUMN "organizationId" text,
  ADD COLUMN "sharedAt" timestamp;
UPDATE chats SET title = 'Ensayo de historial';
CREATE TABLE custom_gpts (
  id text PRIMARY KEY, "creatorId" text, name text, description text, "iconUrl" text,
  instructions text, "greetingMessage" text, "modelName" text, temperature real,
  "maxTokens" integer, actions jsonb, "conversationStarters" jsonb, capabilities jsonb,
  visibility text, "shareId" text, category text, "isFeatured" boolean,
  "createdAt" timestamp, "updatedAt" timestamp, "deletedAt" timestamp
);
CREATE TABLE files (
  id text PRIMARY KEY, "userId" text, "projectId" text, "customGptId" text, filename text, "originalName" text,
  "mimeType" text, size int, path text, "extractedText" text, "openaiFileId" text, "createdAt" timestamp,
  "processingStage" text, "processingError" text, "processingStageAt" timestamp, "deletedAt" timestamp
);
CREATE TABLE project_memories (id text PRIMARY KEY, "projectId" text, fact text, "createdAt" timestamp);
CREATE TABLE project_documents (id text PRIMARY KEY, "projectId" text, title text, content text, "updatedAt" timestamp);
CREATE TABLE projects (
  id text PRIMARY KEY, "userId" text, "organizationId" text, name text, description text,
  instructions text, type text, "hostingProvider" text, "isStarred" boolean,
  "shareId" text, "createdAt" timestamp, "updatedAt" timestamp, "deletedAt" timestamp, "deleteAfter" timestamp
);`;

async function seedConversation(sql) {
  await seed(sql, 'chat-1');
  await sql.query(chatFields);
}

module.exports = { seed, seedConversation };
