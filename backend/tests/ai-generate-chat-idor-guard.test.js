'use strict';

/**
 * Regression guard for the read-side IDOR fix in `/api/ai/generate`
 * (backend/src/routes/ai.js).
 *
 * The generate handler is ~5k lines and keys many chat/message reads on
 * `chatId` ALONE (context prefetch with the linked custom-GPT knowledge
 * files + project documents/memories, plus the conversation-history loads).
 * Without an early ownership gate, an authenticated user could pass another
 * user's `chatId` and have that victim's history + project docs + custom-GPT
 * knowledge injected into their own generation — a cross-user confidentiality
 * leak. The WRITE side was already owner-scoped (saveChatAndTrackUsage uses
 * `{ id, userId }`); this guards the matching READ-side fix.
 *
 * We don't load the route (it pulls in Prisma + dozens of services). Like
 * `ai-route-gateway-migration.test.js`, we assert the wiring on the source so
 * it can't silently regress.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const ROUTE_PATH = path.join(__dirname, '..', 'src', 'routes', 'ai.js');
const src = fs.readFileSync(ROUTE_PATH, 'utf8');

test('generate handler has an early chat-ownership (IDOR) gate', () => {
  // Owner and soft-deletion are checked before relation reads. The same
  // primary-key lookup collects only the scalars required for GET replay.
  const gate = src.slice(src.indexOf('IDOR guard'), src.indexOf('const codingWorkspaceService'));
  assert.match(gate, /prisma\.chat\.findUnique\(\{\s*where:\s*\{\s*id:\s*chatId\s*\},\s*select:\s*resumeChatSelect,\s*\}\)/);
  const select = src.match(/const resumeChatSelect = Object\.freeze\(\{([^}]+)\}\)/);
  assert.ok(select);
  assert.deepEqual(select[1].split(',').map(field => field.trim()).filter(Boolean).sort(), [
    'id', 'userId', 'createdAt', 'deletedAt', 'projectId', 'customGptId', 'coworkWorkspaceId',
    'organizationId', 'isShared', 'shareId', 'sharedAt', 'isWordConnectorChat', 'isExcelConnectorChat',
  ].map(field => field + ': true').sort());
});

test('gate rejects a foreign or deleted chat with 404 and aborts the stream', () => {
  // Pull the gate block and assert it compares owners and bails on mismatch.
  const gateIdx = src.indexOf('IDOR guard');
  assert.ok(gateIdx > -1, 'IDOR guard comment must be present');
  const gateBlock = src.slice(gateIdx, gateIdx + 1200);

  assert.match(
    gateBlock,
    /__chatOwner\s*&&\s*\(__chatOwner\.userId\s*!==\s*userId\s*\|\|\s*__chatOwner\.deletedAt\s*!=\s*null\)/,
    'gate must block on a different owner or soft deletion',
  );
  assert.match(
    gateBlock,
    /controller\.abort\(\)/,
    'gate must abort the in-flight stream controller on rejection',
  );
  assert.match(
    gateBlock,
    /res\.status\(404\)\.json\(/,
    'gate must respond 404 (matches the chats.js "Chat not found" convention)',
  );
});

test('gate only runs for persistable (authenticated + chatId) turns', () => {
  const gateIdx = src.indexOf('IDOR guard');
  const pre = src.slice(Math.max(0, gateIdx - 200), gateIdx + 1000);
  assert.match(
    pre,
    /if\s*\(canPersist\s*&&\s*chatId\)\s*\{/,
    'gate must be guarded by `canPersist && chatId` so anonymous / no-chat turns are unaffected',
  );
});

test('gate retries a transient DB error once and blocks on inconclusive ownership', () => {
  const gateBlock = src.slice(src.indexOf('IDOR guard'), src.indexOf('const codingWorkspaceService'));
  assert.match(gateBlock, /await lookupOwner\(\)\.catch/);
  assert.match(gateBlock, /if \(signal\.aborted\) throw error;\s*return lookupOwner\(\);/);
  assert.match(gateBlock, /catch \(ownerErr\)[^}]*controller\.abort\(\);\s*return res\.status\(503\)/);
});
