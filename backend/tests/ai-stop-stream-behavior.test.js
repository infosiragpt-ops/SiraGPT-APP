'use strict';

/**
 * Behavioral HTTP tests for POST /api/ai/stop-stream (real Express router +
 * real authenticateToken middleware + real document-turn persistence).
 *
 * Covers:
 *  1. Unauthenticated rejection (401) without aborting/stopping active edits.
 *  2. Real req.user shape populated by authenticateToken (Prisma User with `id`, no `userId`).
 *  3. Cross-user isolation when User B sends the exact same `streamId` (and `chatId`) as User A.
 *  4. Different `chatId` isolation for the same authenticated user.
 *  5. Fail-open behavior when persistence (`prisma`) throws during `stopPersistedDocumentTurn`
 *     (local AbortController still aborts and deletes its caller-namespaced map entry).
 *  6. Correct cancellation for both active local controllers and persisted-only document turns
 *     (post-reconnect without in-memory controller), while keeping `documentOnly` isolated from
 *     Cowork runs.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

const F = require('./helpers/synthetic-word');
const { wordHttpApp, frames } = require('./helpers/word-http-app');
const prisma = require('../src/config/database');
const { hashSessionToken } = require('../src/services/auth/session-token-persistence');
const { claimDocumentTurn, pendingDocumentEdit } = require('../src/services/document-editor/document-turn');

function addSecondAuthenticatedUser(userOverrides) {
  const user = {
    id: 'other-user-b',
    email: 'other-b@ficticio.local',
    name: 'Other User B',
    isAdmin: false,
    isSuperAdmin: false,
    plan: 'ENTERPRISE',
    ...userOverrides,
  };
  const token = jwt.sign({ id: user.id, email: user.email }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const tokenHash = hashSessionToken(token);
  const prevFindUnique = prisma.session.findUnique;
  prisma.session.findUnique = async (args) => {
    if (args?.where?.token === tokenHash) {
      return {
        id: 'http-session-user-b',
        token: tokenHash,
        userId: user.id,
        user,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      };
    }
    return prevFindUnique(args);
  };
  return {
    user,
    authHeader: `Bearer ${token}`,
    restore() {
      prisma.session.findUnique = prevFindUnique;
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

test('POST /api/ai/stop-stream behavioral security, isolation, fail-open persistence, req.user shape, and cancellation', async (t) => {
  const h = await wordHttpApp();
  t.after(() => h.close());

  // Verify the real req.user shape populated by authenticateToken on this mounted app.
  let observedUser = null;
  const { authenticateToken } = require('../src/middleware/auth');
  h.app.get('/api/_test_whoami', authenticateToken, (req, res) => {
    observedUser = { hasId: typeof req.user?.id === 'string', id: req.user?.id, hasUserId: Object.hasOwn(req.user || {}, 'userId') };
    res.json(observedUser);
  });
  const whoRes = await h.api('/api/_test_whoami');
  assert.equal(whoRes.status, 200);
  assert.deepEqual(await whoRes.json(), { hasId: true, id: 'owner', hasUserId: false });

  const userB = addSecondAuthenticatedUser({ id: 'other-user-b' });
  t.after(() => userB.restore());

  const src = F.word(F.heading('Informe Stop') + F.p(F.run('Prioridad inicial: baja.')) + F.last);
  const srcDigest = F.digest(src);
  const fileId = await h.upload(src, 'Informe_Stop_Ficticio.docx');

  // Helper to start a held document edit for User A and return its AbortSignal + release trigger.
  async function startHeldEdit(key, streamId) {
    const entered = deferred();
    const releaseGate = deferred();
    let capturedSignal = null;
    h.control.beforeEdit = async (options) => {
      capturedSignal = options.signal;
      entered.resolve();
      await releaseGate.promise;
    };
    const editPromise = h.edit('Cambia «baja» por «alta».', [fileId], key, { streamId });
    await entered.promise;
    assert.ok(capturedSignal, 'edit handler must pass an AbortSignal');
    assert.equal(capturedSignal.aborted, false);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      h.control.beforeEdit = null;
      releaseGate.resolve();
    };
    t.after(async () => {
      release();
      try {
        const res = await editPromise;
        if (res && !res.bodyUsed) await res.text().catch(() => {});
      } catch { /* ignore on cleanup */ }
    });
    return {
      signal: capturedSignal,
      release,
      editPromise,
    };
  }

  // 1) Unauthenticated request (401) + 2) Cross-user isolation with SAME streamId + 3) Different chatId
  {
    const streamId = 'shared-stream-isolation-1';
    const held = await startHeldEdit('idem-iso-1', streamId);

    // 1) Missing Authorization -> 401, active edit untouched.
    const unauthRes = await fetch(`${h.origin}/api/ai/stop-stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ streamId, chatId: 'chat-1', scope: 'document' }),
    });
    assert.equal(unauthRes.status, 401, 'unauthenticated /stop-stream must fail closed with 401');
    assert.equal(held.signal.aborted, false);

    // 2) User B sends the EXACT SAME streamId and chatId -> must NOT abort or stop User A's turn.
    const crossRes = await fetch(`${h.origin}/api/ai/stop-stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: userB.authHeader },
      body: JSON.stringify({ streamId, chatId: 'chat-1', scope: 'document' }),
    });
    assert.equal(crossRes.status, 200);
    const crossBody = await crossRes.json();
    assert.equal(crossBody.stopped, false);
    assert.equal(crossBody.alreadyFinished, true);
    assert.equal(held.signal.aborted, false, 'User B must never abort User A stream with identical streamId');
    const activeAfterCross = await pendingDocumentEdit(prisma, { userId: 'owner', chatId: 'chat-1' });
    assert.equal(activeAfterCross?.stopping, false, 'User B must never mark User A persisted turn stopped');

    // 3) User A sends a DIFFERENT chatId with the active document edit streamId -> must NOT abort chat-1.
    const wrongChatRes = await h.post('/api/ai/stop-stream', {
      streamId,
      chatId: 'chat-different-999',
      scope: 'document',
    });
    assert.equal(wrongChatRes.status, 200);
    const wrongChatBody = await wrongChatRes.json();
    assert.equal(wrongChatBody.stopped, false);
    assert.equal(held.signal.aborted, false, 'wrong chatId must not abort another chat document edit');
    const activeAfterWrongChat = await pendingDocumentEdit(prisma, { userId: 'owner', chatId: 'chat-1' });
    assert.equal(activeAfterWrongChat?.stopping, false);

    // Release hold: edit completes normally without corruption.
    held.release();
    const evs = await frames(await held.editPromise);
    const done = evs.find((e) => e.type === 'done');
    assert.equal(done?.ok, true, 'unaborted edit must finish cleanly');
    assert.equal(F.digest(src), srcDigest);
  }

  // 4) Persistence unavailable during stopPersistedDocumentTurn -> fail open, local abort & delete still execute
  {
    const streamId = 'doc-persistence-down-1';
    const held = await startHeldEdit('idem-db-down-1', streamId);

    const origTx = prisma.$transaction;
    prisma.$transaction = async () => {
      throw new Error('SIMULATED_PERSISTENCE_UNAVAILABLE');
    };
    try {
      const stopRes = await h.post('/api/ai/stop-stream', {
        streamId,
        chatId: 'chat-1',
        scope: 'document',
      });
      assert.equal(stopRes.status, 200, 'persistence outage must fail open without HTTP 500');
      const stopBody = await stopRes.json();
      assert.equal(stopBody.stopped, true);
      assert.equal(held.signal.aborted, true, 'local controller must still abort when DB is unavailable');

      // Repeating Stop proves streamControllers.delete(`${req.user.id}:${streamId}`) removed the entry.
      const repeatRes = await h.post('/api/ai/stop-stream', {
        streamId,
        chatId: 'chat-1',
        scope: 'document',
      });
      assert.equal(repeatRes.status, 200);
      const repeatBody = await repeatRes.json();
      assert.equal(repeatBody.stopped, false);
      assert.equal(repeatBody.alreadyFinished, true);
    } finally {
      prisma.$transaction = origTx;
      held.release();
    }
    const evs = await frames(await held.editPromise);
    const done = evs.find((e) => e.type === 'done');
    assert.equal(done?.ok, false);
  }

  // 5a) Proper cancellation of active local controller + persisted turn
  {
    const streamId = 'doc-cancel-happy-1';
    const held = await startHeldEdit('idem-cancel-ok-1', streamId);

    const stopRes = await h.post('/api/ai/stop-stream', {
      streamId,
      chatId: 'chat-1',
      scope: 'document',
    });
    assert.equal(stopRes.status, 200);
    const stopBody = await stopRes.json();
    assert.equal(stopBody.stopped, true);
    assert.equal(held.signal.aborted, true);
    const activeAfterStop = await pendingDocumentEdit(prisma, { userId: 'owner', chatId: 'chat-1' });
    assert.equal(activeAfterStop?.stopping, true, 'persisted document turn must record stop=true');

    held.release();
    const evs = await frames(await held.editPromise);
    const done = evs.find((e) => e.type === 'done');
    assert.equal(done?.ok, false);
    assert.equal(done?.code, 'CANCELLED');
    assert.equal(F.digest(src), srcDigest);
  }

  // 5b) Persisted-only document turn (no in-memory controller, e.g. post-reconnect) + Cowork run isolation
  {
    const streamId = 'doc-persisted-only-1';
    const claim = await claimDocumentTurn(
      prisma,
      {
        userId: 'owner',
        chatId: 'chat-1',
        idempotencyKey: 'idem-persisted-only-1',
        streamId,
        prompt: 'Edita párrafo',
        fileIds: [fileId],
        model: 'gpt-6-luna',
        provider: 'OpenAI',
        permission: 'edit',
        followLatest: false,
        processedFiles: [{ id: fileId, name: 'Informe_Stop_Ficticio.docx' }],
        budgetMs: 60_000,
      },
      async () => ({ ok: true }),
    );
    assert.ok(claim.turn, 'persisted active turn must be claimed');

    let coworkLookups = 0;
    const prevCowork = prisma.coworkRun;
    prisma.coworkRun = {
      findMany: async () => {
        coworkLookups += 1;
        return [];
      },
    };
    try {
      const stopRes = await h.post('/api/ai/stop-stream', {
        streamId,
        chatId: 'chat-1',
        scope: 'document',
      });
      assert.equal(stopRes.status, 200);
      const stopBody = await stopRes.json();
      assert.equal(stopBody.stopped, true);
      assert.deepEqual(stopBody.cancelledRunIds, []);
      assert.equal(coworkLookups, 0, 'document-scoped Stop must not touch Cowork runs');
      const activeAfterStop = await pendingDocumentEdit(prisma, { userId: 'owner', chatId: 'chat-1' });
      assert.equal(activeAfterStop?.stopping, true);
    } finally {
      prisma.coworkRun = prevCowork;
    }
  }
});
