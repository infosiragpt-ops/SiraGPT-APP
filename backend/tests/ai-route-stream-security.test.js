'use strict';

/**
 * Security regressions for two `backend/src/routes/ai.js` findings:
 *
 *  1. `POST /createVisualizeChart` was unauthenticated dead code that spun up
 *     an OpenAI Assistant + thread + run per ANONYMOUS request (token spend /
 *     DoS + a leaked Assistant object). It has been removed entirely.
 *
 *  2. `POST /stop-stream` aborted ANY user's stream because the streamId (a
 *     client-supplied string) keyed a process-global `streamControllers` Map
 *     with no ownership check. streamId is now namespaced by `req.user.id` at
 *     every set/get/delete site, so:
 *       - user B cannot abort user A's stream (cross-tenant abort), and
 *       - user B's /generate with the same streamId cannot overwrite user A's
 *         controller entry (key collision).
 *
 * The generate route is ~9k lines and pulls in Prisma + dozens of services,
 * so — like `ai-route-gateway-migration.test.js` and
 * `ai-generate-chat-idor-guard.test.js` — we assert the wiring on the source.
 * The ownership *behaviour* is tested below with the production resolver
 * and in ai-generate-workspace-http.test.js through a real Express listener.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const { streamControlKey, resolveStreamControl } = require('../src/services/ai/stream-control');
const ROUTE_PATH = path.join(__dirname, '..', 'src', 'routes', 'ai.js');
const src = fs.readFileSync(ROUTE_PATH, 'utf8');

// ── Finding 1: unauthenticated createVisualizeChart is gone ────────────────

test('POST /createVisualizeChart dead route is removed', () => {
  assert.doesNotMatch(
    src,
    /router\.post\(\s*["']\/createVisualizeChart["']/,
    'the unauthenticated createVisualizeChart handler must not exist',
  );
  // And no residual OpenAI Assistants-API usage from that handler.
  assert.doesNotMatch(
    src,
    /beta\.assistants\.create/,
    'removing the route must also remove the per-request Assistant creation',
  );
});

// ── Finding 2: stop-stream + generate namespace the map by user id ─────────

test('stop-stream handler is authenticated and namespaces the map by user id', () => {
  const idx = src.indexOf("router.post('/stop-stream'");
  assert.ok(idx > -1, '/stop-stream route must exist');
  const nextRoute = src.indexOf("\nrouter.", idx + 1);
  assert.ok(nextRoute > idx);
  const block = src.slice(idx, nextRoute);
  assert.match(block, /streamControllers\.get\([^\n]+\) === controller\) \{\s*streamControllers\.delete\(/);

  assert.match(
    block,
    /router\.post\('\/stop-stream',\s*authenticateToken,/,
    '/stop-stream must run authenticateToken',
  );
  assert.match(block, /const uid = req\.user\?\.id/);
  assert.match(block, /resolveStreamControl\(streamControllers, \{ userId: uid, streamId, chatId, scope \}\)/);
  assert.match(block, /streamControllers\.get\(key\) === controller\) \{\s*streamControllers\.delete\(key\)/);
  // No un-namespaced access remains anywhere in the file.
  assert.doesNotMatch(
    src,
    /streamControllers\.(get|set|delete)\(\s*streamId\s*[,)]/,
    'no streamControllers access may key on a bare (un-namespaced) streamId',
  );
});

test('generate registers/unregisters controllers under the namespaced key', () => {
  assert.match(
    src,
    /__streamControllerKey\s*=\s*streamControlKey\(req\.user\.id, streamId, req\.body\.chatId\)/,
    'main generate path must construct a caller-namespaced key',
  );
  assert.match(
    src,
    /__ownsStreamController\s*=\s*claimStreamController\([\s\S]{0,180}streamControllers,[\s\S]{0,80}__streamControllerKey,[\s\S]{0,80}controller/,
    'main generate path must claim the namespaced key without replacing an owner',
  );
  assert.match(
    src,
    /streamControllers\.get\(__streamControllerKey\)\s*===\s*controller[\s\S]*streamControllers\.delete\(__streamControllerKey\)/,
    'main generate path may only unregister its own controller',
  );
  assert.match(src, /streamControlKey\(req\.user\.id, streamId, req\.body\.chatId, 'webdev'\)/);
  assert.match(src, /claimStreamController\(streamControllers, controllerKey, controller\)/);
  assert.match(src, /streamControlKey\(userId, streamId, chatId, 'document'\)/);
  assert.match(src, /streamControllers\.get\(controllerKey\) === controller\) \{\s*streamControllers\.delete\(controllerKey\)/);
});

// ── Finding 3: URL grounding must stay read-only ───────────────────────────

test('public-web grounding returns through an isolated context-free stream', () => {
  assert.match(
    src,
    /body\('enableWebGrounding'\)\.optional\(\)\.isBoolean\(\)/,
    'the explicit web-grounding flag must be validated',
  );
  assert.match(
    src,
    /__publicWebReadonly\s*&&\s*\(chatId\s*\|\|\s*\(Array\.isArray\(files\)/,
    'read-only web grounding must reject chat history and private attachments',
  );
  assert.match(
    src,
    /__publicWebReadonly\s*&&\s*!__publicWebQuery/,
    'read-only web grounding must require a separate current-message query',
  );
  assert.match(
    src,
    /__publicWebReadonly\s*&&\s*\(typeof streamId\s*!==\s*'string'/,
    'read-only web grounding must require the stable stream id used for retry dedupe',
  );

  const branchStart = src.indexOf('// ── Public web read-only turn: isolated early-return path');
  const privatePrefetch = src.indexOf('// ── Parallel prefetch: chat context + user profile + org settings', branchStart);
  assert.ok(branchStart > -1 && privatePrefetch > branchStart, 'isolated branch must precede private prefetch');
  const branch = src.slice(branchStart, privatePrefetch);

  assert.match(branch, /enrichWithWebSearch\(__publicWebQuery,/);
  assert.match(
    src,
    /publicWebTurnDedupe\.acquire\(\{[\s\S]*?userId,[\s\S]*?streamId,[\s\S]*?query:\s*__publicWebQuery/,
    'full-turn retry dedupe must bind the authenticated user, stream and current query',
  );
  assert.match(branch, /chatId:\s*null/);
  assert.match(branch, /files:\s*\[\]/);
  assert.match(branch, /qualityGuard:\s*false/);
  assert.match(branch, /scrubPublicWebResponse\(fullResponseContent/);
  // The owner returns through the shared finally. A sentinel in this
  // branch would close the browser twice or hide the final usage update.
  assert.match(branch, /skipDoneSentinel:\s*true/);
  assert.doesNotMatch(branch, /\[DONE\]|res\.end\(/);
  assert.match(branch, /streamCompleted\s*=\s*true;\s*return;\s*}/);
  const finish = src.slice(privatePrefetch, src.indexOf('if (!res.writableEnded) {\n        res.end();', privatePrefetch));
  assert.match(finish, /if \(!res\.writableEnded && !res\._siraGenerateSseClosed\) \{[^]*?if \(stoppedTurn \|\| streamCompleted \|\| [^\n]*\) \{\s*try \{ turnStop\.writeTerminal\(res, 'data: \[DONE\]/);
  assert.doesNotMatch(branch, /activeMemory|userProfile|attributionSuite|saliencyTracker|ciraEngine|CREATE_DOCUMENT:/);

  assert.match(
    src,
    /if\s*\(!__publicWebReadonly\)\s*\{\s*req\._filterCtx\s*=/,
    'memory-capable pre/post filters must not run in the isolated branch',
  );
  assert.match(
    src,
    /if\s*\(!req\._githubConnectionTurn\s*&&\s*userId\s*&&\s*!__publicWebReadonly\s*&&\s*typeof prompt === 'string'\s*&&\s*fullResponseContent\)/,
    'untrusted web output and account connection copy must not be extracted into durable memory/profile state',
  );
  assert.match(
    src,
    /if\s*\(isAuth\s*&&\s*!__publicWebReadonly\)\s*\{\s*\/\/ Tolerant CREATE_DOCUMENT matcher/,
    'untrusted web output must not reach CREATE_DOCUMENT or file persistence',
  );
});

test('user B cannot abort user A\'s stream with or without a chat', () => {
  const controller = new AbortController();
  const streamId = 'shared-stream-id';
  const registry = new Map([[streamControlKey('userA', streamId, 'chat'), controller]]);
  for (const chatId of [undefined, 'chat']) {
    const foreign = resolveStreamControl(registry, { userId: 'userB', streamId, chatId });
    assert.equal(foreign.controller, null);
    assert.equal(foreign.key, null);
    assert.equal(resolveStreamControl(registry, { userId: 'userA', streamId, chatId }).controller, controller);
  }
});

test('same streamId from two users does not collide/overwrite, even with separators in ids', () => {
  const registry = new Map();
  const tuples = [['a', 'b:c'], ['a:b', 'c'], ['a:b', 'b:c'], ['a",', 'b:c'], ['a', 'b:c:1']];
  const controllers = tuples.map(([uid, sid]) => {
    const controller = new AbortController();
    registry.set(streamControlKey(uid, sid, 'chat'), controller);
    return controller;
  });
  assert.equal(registry.size, tuples.length);
  tuples.forEach(([userId, streamId], index) => {
    assert.equal(resolveStreamControl(registry, { userId, streamId }).controller, controllers[index]);
  });
});

test('a document, webdev and chat with a common id retain independent handles', () => {
  const registry = new Map();
  const owner = { userId: 'a', streamId: 'b', chatId: 'c' };
  for (const kind of ['chat', 'webdev', 'document']) {
    registry.set(streamControlKey('a', 'b', 'c', kind), new AbortController());
  }
  for (const chatId of ['c', undefined]) {
    const ambiguous = resolveStreamControl(registry, { ...owner, chatId });
    assert.equal(ambiguous.ambiguous, true);
    assert.equal(ambiguous.controller, null);
    for (const scope of ['chat', 'webdev', 'document']) {
      const found = resolveStreamControl(registry, { ...owner, chatId, scope });
      const expected = streamControlKey('a', 'b', 'c', scope);
      assert.equal(found.key, expected);
      assert.equal(found.controller, registry.get(expected));
      assert.equal(found.ambiguous, false);
    }
  }
  assert.equal(resolveStreamControl(registry, { ...owner, scope: 'unknown' }).controller, null);
  assert.equal(resolveStreamControl(registry, { ...owner, chatId: 'other' }).controller, null);
  assert.equal(streamControlKey('a', 'b', { toString: 1 }), null);
  assert.equal(streamControlKey('a', ' ', 'c'), null);
});
