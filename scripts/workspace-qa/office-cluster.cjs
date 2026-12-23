'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { load, postgres, redis } = require('./private-store.cjs');
const { isolatedWorker, officeApi } = require('./office-process.cjs');
const { Queue } = load('bullmq');

// Fields used by documentChatTurn (including full Message.create results).
// This fixture exercises the checked-in Prisma mapping and PostgreSQL row
// locks, not a deployment of the complete application's migration history.
const tables = [
  'CREATE TYPE "MessageRole" AS ENUM (\'USER\', \'ASSISTANT\')',
  // Composer turns also load project context. Keep those relations real
  // and empty rather than changing the submitted request to skip them.
  'CREATE TABLE projects (id text PRIMARY KEY, "userId" text, "organizationId" text, name text, description text,' +
    'instructions text, type text, "hostingProvider" text, "isStarred" boolean, "shareId" text,' +
    '"createdAt" timestamp, "updatedAt" timestamp, "deletedAt" timestamp, "deleteAfter" timestamp)',
  'CREATE TABLE files (id text PRIMARY KEY, "projectId" text, "userId" text, filename text, path text, "originalName" text, "mimeType" text,' +
    'size int, "extractedText" text, "createdAt" timestamp, "deletedAt" timestamp)',
  'CREATE TABLE project_memories (id text PRIMARY KEY, "projectId" text, fact text, "createdAt" timestamp)',
  'CREATE TABLE project_documents (id text PRIMARY KEY, "projectId" text, title text, content text, "updatedAt" timestamp)',
  'CREATE TABLE chats (id text PRIMARY KEY, "userId" text NOT NULL, "projectId" text, "deletedAt" timestamp(3), "updatedAt" timestamp(3) NOT NULL DEFAULT now())',
  'CREATE TABLE messages (id text PRIMARY KEY, "chatId" text NOT NULL REFERENCES chats(id) ON DELETE CASCADE,' +
    'role "MessageRole" NOT NULL, content text NOT NULL, "timestamp" timestamp(3) NOT NULL DEFAULT now(),' +
    'tokens bigint, files jsonb, metadata jsonb, feedback text, reasoning text, reasoning_details jsonb,' +
    'agent_metadata jsonb, "deletedAt" timestamp(3), "runId" text)',
  "INSERT INTO chats (id, \"userId\") VALUES ('alpha','owner'),('beta','owner'),('foreign','other'),('workspace-chat','owner')",
].join(';\n');

async function countRequests(child) {
  child.send('counts');
  const [response] = await once(child, 'message', { signal: AbortSignal.timeout(5_000) });
  assert.ok(response.healthy);
  const [runner, fallback, , quota] = response.counts;
  return { runner, fallback, quota };
}

async function withCluster(t, run) {
  const pg = await postgres(t);
  const { sql, pgSocket } = await pg(t, 'documents');
  await sql.query(tables);
  const connection = (await redis(t))();
  const queue = new Queue('officehttp', { connection });
  const web = run => isolatedWorker('http', connection, proc => run(officeApi(proc.port), proc.child, proc.port), { pgSocket });
  try { return await run({ connection, sql, queue, web }); }
  finally {
    await queue.close();
    connection.disconnect();
  }
}

module.exports = { withCluster, countRequests };
