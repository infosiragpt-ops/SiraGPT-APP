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
const { wordHttpApp } = require('./helpers/word-http-app');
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
  // Node's t.after() executes hooks in FIFO order; maintain an explicit LIFO stack so
  // held edits always release & drain BEFORE userB.restore() and BEFORE h.close().
  const cleanups = [];
  const registerCleanup = (fn) => {
    cleanups.push(fn);
  };
  t.after(async () => {
    const errors = [];
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      try {
        await fn();
      } catch (err) {
        errors.push(err);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, 'Multiple teardown errors');
  });

  const h = await wordHttpApp();
  registerCleanup(() => h.close());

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
  registerCleanup(() => userB.restore());

  const src = F.word(F.heading('Informe Stop') + F.p(F.run('Prioridad inicial: baja.')) + F.last);
  const srcDigest = F.digest(src);
  const fileId = await h.upload(src, 'Informe_Stop_Ficticio.docx');

  // Helper to start a held document edit for User A and return its AbortSignal, release trigger,
  // tracked SSE frame reader, and idempotent LIFO cleanup.
  async function startHeldEdit(key, streamId, { enterTimeoutMs = 5_000, drainTimeoutMs = 5_000 } = {}) {
    const entered = deferred();
    const releaseGate = deferred();
    const fetchAbort = new AbortController();
    const DRAIN_TIMED_OUT = Symbol('DRAIN_TIMED_OUT');
    let enteredDone = false;
    let capturedSignal = null;
    let released = false;
    let editPromise = null;
    let responseRef = null;
    let bodyReadPromise = null;
    let bodyReadCompleted = false;
    let cleanupPromise = null;
    let cleanupCompletedOrThrownInCaller = false;

    const release = () => {
      if (released) return;
      released = true;
      h.control.beforeEdit = null;
      releaseGate.resolve();
    };

    const ensureBodyDraining = async () => {
      const res = responseRef || (await editPromise);
      responseRef = res;
      if (!bodyReadPromise) {
        bodyReadPromise = res.text().then((text) => {
          bodyReadCompleted = true;
          return text;
        });
      }
      return bodyReadPromise;
    };

    const readFrames = async () => {
      const res = responseRef || (await editPromise);
      responseRef = res;
      const text = await ensureBodyDraining();
      if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + text.slice(0, 180));
      return text.split('\n').filter((s) => s.startsWith('data: ')).map((s) => JSON.parse(s.slice(6)));
    };

    const runCleanup = () => {
      if (cleanupPromise) return cleanupPromise;
      cleanupPromise = (async () => {
        release();
        if (!editPromise) return;
        let timer = null;
        let outcome;
        try {
          outcome = await Promise.race([
            ensureBodyDraining().then(
              () => 'drained',
              (err) => ({ drainError: err }),
            ),
            new Promise((resolve) => {
              timer = setTimeout(() => resolve(DRAIN_TIMED_OUT), drainTimeoutMs);
              timer.unref();
            }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
        if (outcome === DRAIN_TIMED_OUT) {
          // Abort/cancel ONLY this test call's own client fetch/body resource inside a single
          // bounded settle window so a stuck body.cancel() can never hang teardown. Aborting the
          // client fetch does NOT prove server-side handler completion (serverCompletionConfirmed=false).
          fetchAbort.abort(new Error(`Cleanup drain timeout (${drainTimeoutMs}ms) for key=${key}`));
          let bodyCancelSettled = 'not_applicable';
          let cancelPromise = Promise.resolve();
          if (responseRef?.body && typeof responseRef.body.cancel === 'function') {
            bodyCancelSettled = false;
            try {
              cancelPromise = Promise.resolve(responseRef.body.cancel()).then(
                () => { bodyCancelSettled = true; },
                () => { bodyCancelSettled = 'rejected'; },
              );
            } catch {
              bodyCancelSettled = 'threw';
              cancelPromise = Promise.resolve();
            }
          }
          let clientSettled = false;
          const clientPromise = (bodyReadPromise || editPromise).then(
            () => { clientSettled = true; },
            () => { clientSettled = true; },
          );
          let settleTimer = null;
          try {
            await Promise.race([
              Promise.all([cancelPromise, clientPromise]),
              new Promise((resolve) => {
                settleTimer = setTimeout(resolve, 500);
                settleTimer.unref();
              }),
            ]);
          } finally {
            if (settleTimer) clearTimeout(settleTimer);
          }
          throw new Error(
            `Timed out after ${drainTimeoutMs}ms draining document-edit response `
            + `(key=${key}, bodyReadCompleted=${bodyReadCompleted}, clientAbortIssued=true, `
            + `bodyCancelSettled=${bodyCancelSettled}, clientSettled=${clientSettled}, serverCompletionConfirmed=false)`,
          );
        }
        if (outcome && typeof outcome === 'object' && outcome.drainError) {
          throw outcome.drainError;
        }
      })();
      return cleanupPromise;
    };

    const cleanup = async () => {
      try {
        await runCleanup();
      } finally {
        cleanupCompletedOrThrownInCaller = true;
      }
    };

    // Register BEFORE launching the request or evaluating any assertion so LIFO teardown
    // always releases and drains the held edit prior to userB.restore() and h.close().
    registerCleanup(async () => {
      if (cleanupCompletedOrThrownInCaller) return;
      await runCleanup();
    });

    h.control.beforeEdit = async (options) => {
      capturedSignal = options.signal;
      enteredDone = true;
      entered.resolve('entered');
      await releaseGate.promise;
    };

    try {
      editPromise = h.api('/api/ai/document-edit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          prompt: 'Cambia «baja» por «alta».',
          fileIds: [fileId],
          chatId: 'chat-1',
          idempotencyKey: key,
          streamId,
          model: 'gpt-6-luna',
          provider: 'OpenAI',
        }),
        signal: fetchAbort.signal,
      });

      // Bound wait on entered.promise without consuming an HTTP 200 SSE response body:
      // fail fast if /document-edit rejects or returns a non-2xx response before beforeEdit,
      // or if beforeEdit is never invoked within enterTimeoutMs.
      let enterTimer = null;
      let outcome;
      try {
        const earlyFailureBeforeEnter = editPromise.then(
          async (res) => {
            responseRef = res;
            if (res.ok) {
              // HTTP 200 SSE headers normally arrive BEFORE beforeEdit finishes; do not touch res.body here.
              return new Promise(() => {});
            }
            if (enteredDone) return new Promise(() => {});
            const body = (await ensureBodyDraining().catch(() => '')).slice(0, 200);
            return { earlyResponse: true, status: res.status, body };
          },
          (err) => ({ earlyError: true, err }),
        );
        outcome = await Promise.race([
          entered.promise,
          earlyFailureBeforeEnter,
          new Promise((resolve) => {
            enterTimer = setTimeout(() => resolve({ timedOut: true }), enterTimeoutMs);
            enterTimer.unref();
          }),
        ]);
      } finally {
        if (enterTimer) clearTimeout(enterTimer);
      }

      if (outcome !== 'entered') {
        if (outcome?.earlyResponse) {
          throw new Error(`document-edit settled before beforeEdit (HTTP ${outcome.status}: ${outcome.body})`);
        }
        if (outcome?.earlyError) {
          throw outcome.err;
        }
        // Let catch -> cleanup() release any held gate and drain cleanly first; if the route
        // truly never finishes, cleanup() itself aborts fetchAbort on DRAIN_TIMED_OUT and throws.
        throw new Error(`Timed out after ${enterTimeoutMs}ms waiting for document-edit to enter beforeEdit`);
      }

      assert.ok(capturedSignal, 'edit handler must pass an AbortSignal');
      assert.equal(capturedSignal.aborted, false);

      return {
        signal: capturedSignal,
        release,
        cleanup,
        readFrames,
        editPromise,
      };
    } catch (err) {
      try {
        await cleanup();
      } catch (cleanupErr) {
        throw new AggregateError([err, cleanupErr], `${err.message}; teardown also failed: ${cleanupErr.message}`);
      }
      throw err;
    }
  }

  // 1) Unauthenticated request (401) + 2) Cross-user isolation with SAME streamId + 3) Different chatId
  {
    const streamId = 'shared-stream-isolation-1';
    const held = await startHeldEdit('idem-iso-1', streamId);
    try {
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
      const evs = await held.readFrames();
      const done = evs.find((e) => e.type === 'done');
      assert.equal(done?.ok, true, 'unaborted edit must finish cleanly');
      assert.equal(F.digest(src), srcDigest);
    } finally {
      await held.cleanup();
    }
  }

  // 4) Persistence unavailable during stopPersistedDocumentTurn -> fail open, local abort & delete still execute
  {
    const streamId = 'doc-persistence-down-1';
    const held = await startHeldEdit('idem-db-down-1', streamId);
    try {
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
      }
      held.release();
      const evs = await held.readFrames();
      const done = evs.find((e) => e.type === 'done');
      assert.equal(done?.ok, false);
    } finally {
      await held.cleanup();
    }
  }

  // 5a) Proper cancellation of active local controller + persisted turn
  {
    const streamId = 'doc-cancel-happy-1';
    const held = await startHeldEdit('idem-cancel-ok-1', streamId);
    try {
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
      const evs = await held.readFrames();
      const done = evs.find((e) => e.type === 'done');
      assert.equal(done?.ok, false);
      assert.equal(done?.code, 'CANCELLED');
      assert.equal(F.digest(src), srcDigest);
    } finally {
      await held.cleanup();
    }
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
