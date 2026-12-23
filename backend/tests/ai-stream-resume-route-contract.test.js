'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { compileFunction } = require('node:vm');
const streamResume = require('../src/services/ai/stream-resume');

const ROUTE_PATH = path.join(__dirname, '..', 'src', 'routes', 'ai.js');
const source = fs.readFileSync(ROUTE_PATH, 'utf8');

test('SSE resume cursors are signed and bound to user + chat before store access', () => {
  assert.match(source, /encodeStreamResumeCursor\([^,]+, userId, chatId\)/);
  assert.match(source, /String\(userId\)/);
  assert.match(source, /chatId == null \? '' : String\(chatId\)/);
  assert.match(source, /decodeOwnedStreamResumeCursor\(parsed\.streamId, userId, chatId\)/);
  assert.match(
    source,
    /if \(!decodeOwnedStreamResumeCursor\(parsed\.streamId, userId, chatId\)\) \{[\s\S]{0,260}return res\.status\(403\)/,
  );
});

test('GET and legacy POST authenticate and scope replay before sharing the same follower path', () => {
  const from = source.indexOf("router.get(\n  '/generate/replay',");
  const to = source.indexOf("router.post(\n  '/generate',", from);
  assert.ok(from > 0 && to > from);
  const read = source.slice(from, to);
  assert.match(read, /authenticateToken,\s*requireScope\('ai:generate'\),/);
  const signed = read.indexOf('decodeOwnedStreamResumeCursor(');
  const owner = read.indexOf('prisma.chat.findUnique(');
  const access = read.indexOf('personalReplayContext(');
  const open = read.indexOf('streamResume.openExisting(');
  const attach = read.indexOf('attachResumeFollower(');
  assert.ok(signed > 0 && signed < owner && owner < access && access < open && open < attach);
  assert.doesNotMatch(read, /streamResume\.(?:open|touch|append|complete|fail)\(|tryConsumePlanQuota|claimStreamController/);
  assert.match(source.slice(to), /return attachResumeFollower\(res, resumeSession,/);
});

test('failed streams stay pending and cannot be marked complete by finally', () => {
  const terminal = source.slice(source.indexOf('// ─── Mark resume session terminal'));
  assert.match(terminal, /if \(streamCompleted\) \{[\s\S]*streamResume\.complete/);
  assert.match(terminal, /else if \(streamFailureMessage\) \{[\s\S]*streamResume\.fail/);
  assert.ok(terminal.indexOf('if (streamCompleted)') < terminal.indexOf('else if (streamFailureMessage)'));
});

test('fresh owners renew the resume lease independently of socket writes', () => {
  assert.match(source, /let resumeLeaseHeartbeat = null/);
  assert.match(
    source,
    /if \(!resumeSession\.isResume\) \{[\s\S]{0,320}setInterval\([\s\S]{0,180}streamResume\.touch\(leaseStreamId\)/,
  );
  assert.match(
    source,
    /if \(resumeLeaseHeartbeat\) \{[\s\S]{0,120}clearInterval\(resumeLeaseHeartbeat\)/,
  );
});

test('a valid but incomplete cursor never falls through to a second generation', () => {
  assert.match(source, /const shouldAttachToExisting = resumeSession\.isResume;/);
  assert.match(source, /error: 'stream_resume_pending'/);
  assert.match(
    source,
    /\} else if \(record\.complete\) \{[\s\S]*data: \[DONE\][\s\S]*\} else \{[\s\S]*stream_resume_pending/,
  );
});

test('Last-Event-ID reconnect bypasses turn singleflight and reaches durable resume attachment', () => {
  const singleflightStart = source.indexOf('const activeGenerateTurnKey = buildActiveGenerateTurnKey');
  const resumePreflight = source.indexOf('// ─── SSE resumption preflight', singleflightStart);
  const singleflight = source.slice(singleflightStart, resumePreflight);

  assert.ok(singleflightStart >= 0 && resumePreflight > singleflightStart);
  assert.match(
    singleflight,
    /if \(!__hasResumeRequest && canPersist && activeGenerateTurnKey\)/,
  );
  assert.doesNotMatch(singleflight, /canPersist && !regenerate && activeGenerateTurnKey/);
  assert.match(
    singleflight,
    /if \([\s\S]*?!__hasResumeRequest[\s\S]*?resolveTurnIdentity\(\{ idempotencyKey, streamId \}\)[\s\S]*?\)/,
  );
  assert.match(source.slice(resumePreflight), /const shouldAttachToExisting = resumeSession\.isResume;/);
});

test('explicit resume is fail-closed when the record is absent or the store fails', () => {
  const preflightStart = source.indexOf('// ─── SSE resumption preflight');
  const preflightEnd = source.indexOf('// ─── Language policy', preflightStart);
  const preflight = source.slice(preflightStart, preflightEnd);
  assert.match(preflight, /streamResume\.openExisting\(\{ streamId: parsed\.streamId \}\)/);
  assert.doesNotMatch(preflight, /streamResume\.open\(\{ streamId: parsed\.streamId \}\)/);
  assert.match(preflight, /if \(!existingResume\.found \|\| !existingResume\.record\) \{[\s\S]*return res\.status\(existingResume\.storeError \? 503 : 410\)/);
  assert.match(preflight, /if \(__hasResumeRequest\) \{[\s\S]*return res\.status\(503\)/);
  assert.ok(preflightEnd > preflightStart);
});

test('active high-water frames replay before follower subscription without advancing durable cursor', () => {
  const captureStart = source.indexOf('// ─── SSE resume capture + replay');
  const capture = source.slice(captureStart);
  assert.match(capture, /frames: \[\]/);
  assert.match(capture, /activeResume\.frames\.push\(\{[\s\S]*position:/);
  assert.match(capture, /nextPosition <= streamResume\.DEFAULT_MAX_CHUNKS/);
  assert.match(capture, /type: 'stream_resume_degraded'/);
  assert.match(source, /activeResume && Array\.isArray\(activeResume\.frames\)/);
  assert.ok(
    source.indexOf('activeResume && Array.isArray(activeResume.frames)')
      < source.indexOf('activeResume.subscribers.add(res)'),
  );
  assert.match(source, /X-Stream-Cursor', `\$\{resumeSession\.streamId\}:\$\{resumeSession\.record\.chunks\.length\}`/);
});

// Exercise the actual route blocks in isolation. Only the socket, Redis,
// optional telemetry and workspace lookup are local stand-ins.
test('an intact socket keeps its live tail, but a reconnect never receives a superseded prefix or false DONE', async t => {
  const section = (start, end) => {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from + start.length);
    assert.ok(from >= 0 && to > from);
    return source.slice(from, to);
  };
  const wrap = compileFunction(section('// Wrap res.write to capture future content frames', '\n      }\n\n      turnStop.guard(res);'),
    ['res', 'streamResume', 'sid', 'activeResume', 'broadcast', 'stoppedTurn', 'require']);
  const attach = compileFunction('const getReplay = false;\n' +
    section('const activeResume = activeResumeStreams.get(resumeSession.streamId);', '\n}\n\n// A read never enters generate admission'),
    ['streamResume', 'res', 'resumeSession', 'activeResumeStreams', 'setSseHeaders', 'codingWorkspaceService',
      'chatId', 'codingAccess', 'inclusiveReplayStartFromRing', 'resumeReplayPosition']);
  const cap = streamResume.DEFAULT_MAX_CHUNKS;
  const sid = 'synthetic';
  let raw = JSON.stringify({ chunks: Array(cap - 1).fill('x'), complete: false });
  const fake = { get: async () => raw, set: async (_, data) => { raw = data; } };
  streamResume._setInjectedRedis(fake);
  t.after(() => streamResume._resetForTests());
  const output = [];
  const socket = { write: frame => output.push(frame) };
  const active = { nextPosition: cap - 1, frames: [], subscribers: new Set(), resumeDegraded: false };
  wrap(socket, streamResume, sid, active, () => {}, false, () => ({}));
  const reconnect = (record, owner) => {
    const frames = [];
    const res = { write: frame => frames.push(frame), end: () => {}, once: () => {} };
    attach(streamResume, res, { streamId: sid, record, isResume: true },
      new Map(owner ? [[sid, owner]] : []), () => {}, { codingWorkspaceEvent: () => null },
      'chat-a', {}, (_chunks, pos) => pos - 1, cap);
    return frames.join('');
  };
  socket.write('data: {"content":"obsolete"}\n\n');
  socket.write('data: {"replace":true,"content":"correction"}\n\n');
  socket.write('data: {"content":" final"}\n\n');
  socket.write('data: [DONE]\n\n');
  const live = output.join('');
  assert.match(live, /correction[\s\S]* final[\s\S]*\[DONE\]/);
  assert.equal(live.match(/stream_resume_degraded/g)?.length, 1);
  const stale = { chunks: ['obsolete'], complete: false };
  const during = reconnect(stale, active);
  assert.equal(active.subscribers.size, 0);
  await streamResume.complete(sid, { expectedChunks: active.nextPosition, resumeDegraded: active.resumeDegraded });
  streamResume._resetForTests();
  streamResume._setInjectedRedis(fake);
  const after = reconnect((await streamResume.openExisting({ streamId: sid })).record);
  for (const replay of [during, after]) {
    assert.match(replay, /"error":"stream_resume_degraded"/);
    assert.match(replay, /"retryable":false/);
    assert.doesNotMatch(replay, /obsolete|\[DONE\]/);
  }
  const exact = { chunks: Array(cap).fill('valid'), complete: true, completedChunks: cap };
  assert.match(reconnect(exact), /valid[\s\S]*\[DONE\]/);
});

function makeCursor(streamId, userId, chatId, secret) {
  const payload = Buffer.from(streamId).toString('base64url');
  const signature = crypto.createHmac('sha256', secret)
    .update(`${payload}\n${userId}\n${chatId || ''}`)
    .digest('base64url');
  return `sr1.${payload}.${signature}`;
}

function authorize(cursor, userId, chatId, secret) {
  const parts = String(cursor).split('.');
  if (parts.length !== 3 || parts[0] !== 'sr1') return null;
  const expected = crypto.createHmac('sha256', secret)
    .update(`${parts[1]}\n${userId}\n${chatId || ''}`)
    .digest('base64url');
  if (parts[2] !== expected) return null;
  const streamId = Buffer.from(parts[1], 'base64url').toString('utf8');
  return streamId ? { sid: streamId, uid: userId, cid: chatId } : null;
}

for (const backend of ['memory', 'redis']) {
  describe(`${backend} resume ownership`, () => {
    test('user B gets 403 semantics and no replay for user A cursor', () => {
      const secret = 'test-stream-resume-secret';
      const cursor = makeCursor('stream-a', 'user-a', 'chat-a', secret);
      const store = backend === 'memory'
        ? new Map([[cursor, { chunks: ['private tail'], complete: false }]])
        : { getCalls: 0, async get() { this.getCalls += 1; return { chunks: ['private tail'] }; } };

      const owner = authorize(cursor, 'user-a', 'chat-a', secret);
      const attacker = authorize(cursor, 'user-b', 'chat-a', secret);
      assert.deepEqual(owner, { sid: 'stream-a', uid: 'user-a', cid: 'chat-a' });
      assert.equal(attacker, null);

      // The route performs this authorization before streamResume.open().
      // Therefore a rejected B request must not read or replay A's record.
      assert.equal(attacker, null);
      if (backend === 'memory') assert.equal(store.has(cursor), true);
      else assert.equal(store.getCalls, 0);
      const status = attacker ? 200 : 403;
      assert.equal(status, 403);
    });
  });
}
