'use strict';

/**
 * SiraGPT Agent Gateway (OpenClaw-inspired rewrite, no source copied).
 * chat → injected `runner` (executeAgentRunnerTurn / /api/ai/generate)
 * code → injected `codex`  (/api/codex/projects/:id/runs)
 * Do not assume app/api/agents/run is live.
 * sessionKey = serial lane; sessionId = transcript. DeepSeek V4 only.
 */

const crypto = require('crypto');
const {
  METHODS, EVENTS, encodeRes, decode,
  validateFirstFrame, isKnownMethod,
} = require('./protocol');
const { createSessionQueue } = require('./queue');
const { createEventLog, DEFAULT_TTL_MS } = require('./event-log');
const { createSessionDlq } = require('./session-dlq');
const { SIDE_EFFECT_METHODS } = require('./protocol');
const { createIdempotencyStore, payloadHash } = require('../agent-runner/engine-advance');
const {
  authorizeSessionAbort,
  recordDenialAudit,
} = require('../agents/session-isolation');

const SURFACES = Object.freeze(['chat', 'code']);
const ALLOWED_MODELS = Object.freeze({
  'deepseek-v4-flash': 'deepseek-v4-flash',
  'deepseek-v4-pro': 'deepseek-v4-pro',
});

function newId(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

function fail(message, code) {
  const err = new Error(message);
  err.code = code;
  err.gatewayError = true;
  return err;
}

function resolveModel(model, env = process.env) {
  assertNativeGatewayGenerate(model, env);
  const raw = String(model || env.SIRAGPT_GATEWAY_MODEL || 'deepseek-v4-flash').trim();
  if (/openrouter/i.test(raw)) throw fail('OpenRouter no está permitido. Usa DeepSeek nativo (V4 Flash o V4 Pro).', 'model_forbidden');
  const key = raw.toLowerCase();
  if (ALLOWED_MODELS[key]) return ALLOWED_MODELS[key];
  if (key.includes('pro')) return 'deepseek-v4-pro';
  if (key.includes('flash') || key.includes('v4')) return 'deepseek-v4-flash';
  throw fail(`Modelo no soportado: ${raw}. Solo DeepSeek V4 Flash o V4 Pro.`, 'model_unsupported');
}

function asRunner(obj) {
  if (!obj) return null;
  if (typeof obj.run === 'function') return obj;
  if (typeof obj === 'function') return { run: obj };
  return null;
}

function pickAdapter(surface, runner, codex) {
  if (surface === 'code') return asRunner(codex);
  return asRunner(runner);
}

function createGateway({
  runner = null, codex = null, skills = null, memory = null, cron = null, env = process.env,
} = {}) {
  const queue = createSessionQueue();
  const eventLog = createEventLog();
  const sessionDlq = createSessionDlq();
  const idempotency = createIdempotencyStore();
  const pendingRequests = new Map();
  const restoring = new Map();
  function restore(key, uid) {
    checkLane(key, uid);
    touched.set(key, Date.now());
    if (restoring.has(key)) return restoring.get(key);
    if (eventLog.watermark(key)) return Promise.resolve();
    const ready = eventLog.hydrate(key, 0, { actorUserId: uid, requireOwner: true })
      .finally(() => restoring.delete(key));
    restoring.set(key, ready);
    return ready;
  }
  function requestScope(kind, uid, lane, token) {
    if (token.length > 256) throw fail('idempotency_conflict', 'idempotency_conflict');
    return crypto.createHash('sha256').update(JSON.stringify([kind, uid, lane, token])).digest('hex');
  }
  const subscribers = new Map();
  const runs = new Map();
  const sessions = new Map();
  const touched = new Map();
  let nextSweep = 0;
  function sweep() {
    const now = Date.now();
    if (now < nextSweep) return;
    nextSweep = now + 60_000;
    const cutoff = now - DEFAULT_TTL_MS;
    idempotency.sweep(now);
    const busy = new Set();
    for (const [id, run] of runs) {
      if (run.settledAt && run.settledAt <= cutoff) runs.delete(id);
      else busy.add(run.sessionKey);
    }
    for (const [key, seen] of touched) {
      if (seen > cutoff || busy.has(key) || subscribers.has(key) || restoring.has(key)) continue;
      if (!queue.forgetIdle(key)) continue;
      touched.delete(key);
      sessions.delete(key);
      eventLog.clear(key);
    }
  }
  const mem = memory || { search: async () => [], persistEpisode: async (ep) => ep };
  const sk = skills || { list: async () => [], load: async (n) => ({ name: n, loaded: false }) };
  const jobs = [];

  function checkLane(key, userId) {
    if (!key || key.length > 256 || /[\r\n\0]/.test(key)) throw fail('bad_request', 'bad_request');
    if (!userId) throw fail('user_required', 'user_required');
    const owner = sessions.get(key)?.userId || eventLog.ownerOf(key);
    if (owner && owner !== userId) throw fail('forbidden', 'forbidden');
  }

  function emitTo(sessionKey, event, payload) {
    const owner = sessions.get(String(sessionKey || ''));
    const ownerUserId = owner?.userId || eventLog.ownerOf(sessionKey);
    if (!ownerUserId) return;
    let stored;
    try {
      eventLog.remember(sessionKey, { type: 'event', event, payload }, {
        ownerUserId, onStored: saved => { stored = saved; },
      });
    } catch { return; }
    if (!stored) return;
    touched.set(sessionKey, Date.now());
    const set = subscribers.get(String(sessionKey || ''));
    if (!set) return;
    for (const fn of set) { try { fn(stored); } catch (_) { /* isolate */ } }
  }

  const cronSvc = cron || {
    // 3H15 leftover: default stub never lists/creates unscoped jobs.
    list: async (userId) => {
      const uid = String(userId || '').trim();
      if (!uid) return [];
      return jobs.filter((j) => String(j.userId || '') === uid);
    },
    create: async (spec) => {
      const uid = String(spec && spec.userId || '').trim();
      if (!uid) return { ok: false, error: 'user_required', code: 'user_required' };
      const job = {
        id: newId('cron'), name: spec.name || 'aprendizaje',
        schedule: spec.schedule || '0 * * * *', prompt: spec.prompt || '',
        sessionKey: spec.sessionKey || null, createdAt: new Date().toISOString(),
        userId: uid,
      };
      jobs.push(job);
      emitTo(job.sessionKey, EVENTS.CRON, { phase: 'created', job });
      return job;
    },
  };

  function subscribe(sessionKey, emitFn, actorUserId) {
    const key = String(sessionKey || '').trim();
    checkLane(key, readerIdentity(actorUserId));
    if (!sessions.has(key) && !eventLog.ownerOf(key)) throw fail('forbidden', 'forbidden');
    if (!key || typeof emitFn !== 'function') throw new Error('subscribe requiere sessionKey y emitFn');
    if (!subscribers.has(key)) subscribers.set(key, new Set());
    subscribers.get(key).add(emitFn);
    return () => {
      const set = subscribers.get(key);
      if (!set) return;
      set.delete(emitFn);
      if (set.size === 0) subscribers.delete(key);
    };
  }

  function startAgent({ sessionKey, sessionId, surface, userId, message, model, idempotencyKey, disableMemory } = {}, { replay = false } = {}) {
    const key = String(sessionKey || '').trim();
    if (!key) throw fail('sessionKey es obligatorio', 'bad_request');
    sweep();
    if (surface !== 'chat' && surface !== 'code') throw fail('surface debe ser "chat" o "code"', 'bad_request');
    // 3H14 leftover: HTTP generate already requires user; startAgent also fail-closed on empty/oversized prompt.
    // 3H15 leftover: never unscoped generate — startAgent requires userId.
    userId = String(userId || '').trim();
    checkLane(key, userId);
    if (sessionId != null && (typeof sessionId !== 'string' || sessionId.length > 256)) {
      throw fail('bad_request', 'bad_request');
    }
    const prompt = String(message || '').trim();
    if (!prompt) throw fail('empty_prompt', 'empty_prompt');
    if (prompt.length > 8000) throw fail('prompt_too_long', 'prompt_too_long');
    const idem = String(idempotencyKey || '').trim();
    const resolvedModel = resolveModel(model, env);
    const requestId = idem ? requestScope('agent', userId, key, idem) : null;
    let reservation;
    if (requestId) {
      const claim = idempotency.claim({
        key: requestId, method: METHODS.AGENT, params: {
          userId, sessionKey: key, sessionId: sessionId || null, surface, prompt, model: resolvedModel,
          ...(disableMemory === true ? { disableMemory: true } : {}),
        },
      });
      if (!claim.ok) throw fail('idempotency_conflict', 'idempotency_conflict');
      if (claim.status === 'replay' && replay) return claim.response;
      if (claim.status !== 'first') throw fail('duplicate_turn', 'duplicate_turn');
      reservation = claim.hash;
    }
    const runId = newId('run');
    const acceptedAt = new Date().toISOString();
    const sid = sessionId || (sessions.get(key) && sessions.get(key).sessionId) || newId('sess');
    const ac = new AbortController();
    const record = {
      runId, sessionKey: key, sessionId: sid, surface,
      userId: userId || null, message: prompt,
      model: resolvedModel, acceptedAt, status: 'queued', result: null, superseded: false,
      abortController: ac,
    };
    // Capture the memory lifecycle when the turn is accepted, not after
    // another queued turn finishes. A rejected job must release it too.
    const lease = require('../memory/erasure').begin(userId);
    // Capture a veto at admission so a queued turn cannot gain access by
    // waiting for another turn to finish. Manual /memory operations stay
    // independent of the automatic policy.
    const admission = disableMemory !== true && lease.current() && mayRemember(userId);
    let admitted;
    try {
      admitted = queue.enqueueWriter(key, () => executeTurn(record, lease, admission), { userId, runId, prompt });
    } catch (error) {
      lease.close();
      if (requestId) idempotency.abandon(requestId, reservation);
      const code = ['identical_prompt_inflight', 'duplicate_turn'].includes(error.code) ? 'duplicate_turn' : 'queue_rejected';
      throw fail(code, code);
    }
    sessions.set(key, Object.freeze({ sessionId: sid, surface, lastRunId: runId, userId }));
    eventLog.stampOwner(key, userId);
    runs.set(runId, record);
    record.ready = restore(key, userId).then(() => { record.hydrated = true; });
    record.ready.catch(() => {});
    record.done = admitted
      .catch(error => {
        if (record.aborted || error?.code === 'session_aborted') return finishFailed(record, 'aborted');
        return finishFailed(record, 'queue_rejected');
      })
      .finally(() => {
        lease.close();
        record.message = null;
        record.settledAt = Date.now();
        queue.releaseWriter(key, runId);
      });
    // A request can be delivered without a subsequent /wait. Observe the
    // rejection now and leave the original promise available to waiters.
    record.done.catch(() => { record.status = 'error'; });
    const accepted = Object.freeze({ runId, acceptedAt, sessionKey: key, sessionId: sid, surface });
    if (requestId) idempotency.remember(requestId, accepted);
    return accepted;
  }

  function abortSession(sessionKey, reason, actorUserId) {
    const key = String(sessionKey || '').trim();
    if (!key) throw fail('sessionKey es obligatorio', 'bad_request');
    const sess = sessions.get(key);
    const owner = sess && sess.userId ? String(sess.userId) : '';
    const actorProvided = actorUserId !== undefined && actorUserId !== null;
    const actor = actorProvided ? String(actorUserId).trim() : '';
    // 3H5 leftover: HTTP abort passes actorUserId. Internal abortSession(key, reason) stays compatible.
    if (actorProvided) {
      if (owner && actor && owner !== actor) throw fail('forbidden', 'forbidden');
      if (owner && !actor) throw fail('forbidden', 'forbidden');
    }
    const isolation = authorizeSessionAbort({
      ownerUserId: owner,
      actorUserId,
      sessionKnown: Boolean(sess),
    });
    if (!isolation.allowed) {
      recordDenialAudit({
        kind: 'abort',
        code: isolation.code,
        reason: isolation.reason,
        label: isolation.message,
      });
      throw fail(isolation.message, isolation.code);
    }
    const out = queue.abortSession(key, reason || 'user_abort');
    for (const rec of runs.values()) {
      if (rec.sessionKey !== key || rec.userId !== owner || !['queued', 'running'].includes(rec.status)) continue;
      rec.aborted = true;
      rec.abortController && rec.abortController.abort();
      finishFailed(rec, 'aborted');
    }
    return out;
  }

  function finishFailed(record, code) {
    if (record.result) return record.result;
    const { runId, sessionKey: key, userId, surface } = record;
    const aborted = code === 'aborted';
    const timeout = code === 'turn_timeout';
    const superseded = code === 'turn_superseded';
    record.status = aborted ? 'aborted' : superseded ? 'superseded' : 'error';
    record.error = code;
    record.result = { ok: false, code, surface, aborted, timeout, superseded };
    if (!superseded) {
      // Preserve the original cancellation classification (3H10 leftover abort DLQ).
      const outcome = aborted ? { error: 'user_abort' } : { error: code };
      sessionDlq.push({ sessionKey: key, runId, surface, userId, ...outcome });
    }
    const publish = () => {
      if (!superseded) emitTo(key, EVENTS.LIFECYCLE, {
        phase: aborted ? 'abort' : 'error', sessionKey: key, runId, surface, message: code, code,
      });
      emitTo(key, EVENTS.LIFECYCLE, { phase: 'end', runId, ...record.result });
    };
    // A cancelled turn can arrive before the replay cursor is known. Do
    // not allocate a new event number over a previously saved event.
    if (record.hydrated) publish();
    else record.ready.then(publish, () => {});
    return record.result;
  }

  async function mayRemember(userId) {
    if (typeof mem.canUseAutomatically !== 'function') return true;
    try { return await mem.canUseAutomatically(userId) === true; }
    catch { return false; }
  }

  async function executeTurn(record, memoryLease, admission) {
    const { runId, sessionKey: key, sessionId, surface, userId, abortController: ac } = record;
    const timeoutMs = Math.max(1, Number.parseInt(String(env.SIRAGPT_GATEWAY_TURN_TIMEOUT_MS || '180000'), 10) || 180000);
    let timeoutFired = false;
    let onAbort;
    const abortPromise = new Promise(resolve => {
      onAbort = () => resolve(null);
      if (ac.signal.aborted) onAbort();
      else ac.signal.addEventListener('abort', onAbort, { once: true });
    });
    const timer = setTimeout(() => {
      timeoutFired = true;
      ac.abort();
    }, timeoutMs);
    const stopped = () => timeoutFired ? 'turn_timeout' :
      ac.signal.aborted ? 'aborted' : !queue.canCommit(key, runId) ? 'turn_superseded' : '';
    const onEvent = ev => {
      if (record.status !== 'running' || stopped() || !['tool', 'tool_call', 'tool_result'].includes(ev?.type)) return;
      emitTo(key, EVENTS.TOOL, { ...ev, runId, surface });
    };
    try {
      const ready = await Promise.race([Promise.all([record.ready, admission]), abortPromise]);
      if (stopped()) return finishFailed(record, stopped());
      const remember = ready?.[1] === true && memoryLease.current();
      const adapter = pickAdapter(surface, runner, codex);
      if (!adapter) return finishFailed(record, 'adapter_unavailable');
      record.status = 'running';
      emitTo(key, EVENTS.LIFECYCLE, {
        phase: 'start', runId, sessionKey: key, sessionId, surface,
      });
      if (stopped()) return finishFailed(record, stopped());
      const runPromise = adapter.run({
        runId, sessionKey: key, sessionId, surface, userId, message: record.message,
        model: record.model, onEvent, signal: ac.signal, timeoutMs,
        ...(!remember ? { disableMemory: true } : {}),
      });
      const result = await Promise.race([runPromise, abortPromise]);
      if (stopped()) return finishFailed(record, stopped());
      const text = result?.text || result?.finalText || result?.summary;
      if (result?.ok === false || result?.stub || typeof text !== 'string' || !text.trim()) {
        const code = ['adapter_unavailable', 'coding_project_required'].includes(result?.code)
          ? result.code : 'turn_failed';
        return finishFailed(record, code);
      }
      if (remember && typeof mem.persistEpisode === 'function') {
        await Promise.race([abortPromise, memoryLease.commit(async () => {
          if (!await mayRemember(userId) || !memoryLease.current() || stopped()) return;
          return mem.persistEpisode({
            userId, sessionKey: key, sessionId, chatId: sessionId || key,
            runId, surface, text, at: new Date().toISOString(),
          });
        })]);
      }
      if (stopped()) return finishFailed(record, stopped());
      record.result = result;
      record.status = 'done';
      emitTo(key, EVENTS.ASSISTANT, { runId, text, surface });
      emitTo(key, EVENTS.LIFECYCLE, { phase: 'end', runId, ok: true, surface });
      return record.result;
    } catch {
      return finishFailed(record, stopped() || 'turn_failed');
    } finally {
      clearTimeout(timer);
      ac.signal.removeEventListener('abort', onAbort);
    }
  }

  function getSession(sessionKey) {
    sweep();
    return sessions.get(String(sessionKey || '').trim()) || null;
  }

  async function waitForRun(runId, timeoutMs = 30_000, actorUserId) {
    const actor = readerIdentity(actorUserId);
    if (!actor) throw fail('user_required', 'user_required');
    sweep();
    const rec = runs.get(String(runId));
    if (!rec) throw fail('runId desconocido', 'not_found');
    // 3H10 leftover: wait must not leak another user's in-flight generate.
    if (!rec.userId || rec.userId !== actor) throw fail('forbidden', 'forbidden');
    if (!rec.done) return rec.result;
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(fail('Tiempo de espera agotado', 'timeout')), timeoutMs);
      if (timer.unref) timer.unref();
    });
    try { return await Promise.race([rec.done, timeout]); } finally { clearTimeout(timer); }
  }

  function status() {
    sweep();
    const bySurface = { chat: 0, code: 0 };
    for (const rec of runs.values()) {
      if (bySurface[rec.surface] != null) bySurface[rec.surface] += 1;
    }
    const dlqSnap = sessionDlq.snapshot();
    const qh = typeof queue.snapshot === 'function' ? queue.snapshot() : { lanes: queue.size() };
    let abortedRuns = 0;
    for (const rec of runs.values()) {
      if (rec && (rec.aborted || rec.status === 'aborted')) abortedRuns += 1;
    }
    return {
      ok: true, surfaces: SURFACES.slice(), models: Object.keys(ALLOWED_MODELS),
      adapters: { runner: Boolean(runner), codex: Boolean(codex) },
      sessions: sessions.size, runs: runs.size, bySurface, lanes: queue.size(),
      queueHonesty: { lanes: qh.lanes || 0, writers: qh.writers || 0, aborted: qh.aborted || 0, abortedRuns, pending: qh.pending || 0, maxPending: qh.maxPending || 8, order: qh.order || 'fifo' },
      scoped: { memory: true, skills: true, cron: true },
      protocolIdempotency: true,
      idempotencySize: idempotency.size(),
      deadLetterCount: dlqSnap.deadLetterCount,
      retryableDeadLetterCount: (typeof sessionDlq.retryable === 'function' ? sessionDlq.retryable({ limit: 100 }).length : 0),
      // 3H14 leftover: public status never leaks sessionKey/userId (PII-adjacent).
      deadLetter: (Array.isArray(dlqSnap.recent) ? dlqSnap.recent.map((r) => ({
        error: String(r && r.error || 'turn_failed').slice(0, 80),
        at: Number(r && r.at) || 0,
        surface: r && r.surface || null,
      })) : []),
      turnTimeoutMs: Number.parseInt(String(env.SIRAGPT_GATEWAY_TURN_TIMEOUT_MS || '180000'), 10) || 180000,
    };
  }

  async function handleFrame(conn, frame) {
    sweep();
    const c = conn || {};
    let decoded;
    try {
      decoded = decode(frame);
    } catch (err) {
      return encodeRes((frame && frame.id) || '?', false, { code: 'bad_frame', message: err.message });
    }
    try {
      if (!c.handshakeDone) validateFirstFrame({ ...c }, decoded);
    } catch (err) {
      return encodeRes(decoded.id || '?', false, { code: err.code || 'handshake_required', message: err.message });
    }
    if (decoded.type !== 'req') return encodeRes(decoded.id || '?', false, { code: 'bad_frame', message: 'Se esperaba un frame req' });
    if (!isKnownMethod(decoded.method)) {
      return encodeRes(decoded.id, false, { code: 'unknown_method', message: `Método desconocido: ${decoded.method}` });
    }
    try {
      const method = decoded.method;
      const actor = String(c.userId || '').trim();
      if (decoded.params != null && (Array.isArray(decoded.params) || typeof decoded.params !== 'object')) {
        throw fail('bad_frame', 'bad_frame');
      }
      const params = { ...decoded.params };
      // Identity comes from the authenticated transport, including on
      // reconnect. Never copy identity or a successful handshake from a
      // request until account and lane checks have succeeded.
      if (params.userId != null && params.userId !== actor) {
        const code = actor ? 'forbidden' : 'user_required';
        throw fail(code, code);
      }
      if (!actor && (method === METHODS.CONNECT || method === METHODS.AGENT_WAIT || SIDE_EFFECT_METHODS.includes(method))) {
        throw fail('user_required', 'user_required');
      }
      params.userId = actor;
      const lane = String(params.sessionKey || c.sessionKey || '').trim();
      if (lane && actor) checkLane(lane, actor);
      const token = params.idempotencyKey == null ? '' : String(params.idempotencyKey).trim();
      if (token && method !== METHODS.AGENT && SIDE_EFFECT_METHODS.includes(method)) {
        const key = requestScope('rpc', actor, lane, token);
        const hash = payloadHash(method, params);
        const pending = pendingRequests.get(key);
        if (pending) {
          if (pending.hash !== hash) throw fail('idempotency_conflict', 'idempotency_conflict');
          return encodeRes(decoded.id, true, await pending.operation);
        }
        const claim = idempotency.claim({ key, method, params, hash });
        if (!claim.ok) throw fail('idempotency_conflict', 'idempotency_conflict');
        if (claim.status === 'replay') return encodeRes(decoded.id, true, claim.response);
        const operation = Promise.resolve().then(() => dispatch(c, method, params));
        pendingRequests.set(key, { hash, operation });
        try {
          const payload = await operation;
          idempotency.remember(key, payload);
          return encodeRes(decoded.id, true, payload);
        } finally { pendingRequests.delete(key); }
      }
      return encodeRes(decoded.id, true, await dispatch(c, method, params));
    } catch (err) {
      const code = err?.gatewayError ? err.code : 'operation_failed';
      return encodeRes(decoded.id, false, { code, message: code });
    }
  }

  async function dispatch(conn, method, params) {
    if (method === METHODS.CONNECT) {
      const sessionKey = String(params.sessionKey || conn.sessionKey || newId('lane')).trim();
      const userId = String(conn.userId || '').trim();
      checkLane(sessionKey, userId);
      if (params.sessionId != null && (typeof params.sessionId !== 'string' || params.sessionId.length > 256)) {
        throw fail('bad_request', 'bad_request');
      }
      eventLog.stampOwner(sessionKey, userId);
      await restore(sessionKey, userId);
      if (conn.sessionKey !== sessionKey) conn.sessionId = null;
      conn.sessionKey = sessionKey;
      conn.userId = userId;
      conn.handshakeDone = true;
      if (params.sessionId) conn.sessionId = params.sessionId;
      emitTo(sessionKey, EVENTS.PRESENCE, { phase: 'online', sessionKey });
      return { sessionKey, sessionId: conn.sessionId || null, protocol: 1, surfaces: SURFACES.slice() };
    }
    if (method === METHODS.AGENT) {
      return startAgent({
        sessionKey: params.sessionKey || conn.sessionKey,
        sessionId: params.sessionId || (!params.sessionKey || params.sessionKey === conn.sessionKey ? conn.sessionId : null),
        surface: params.surface, userId: conn.userId,
        message: params.message, model: params.model,
        disableMemory: params.disableMemory === true,
        idempotencyKey: params.idempotencyKey,
      }, { replay: true });
    }
    if (method === METHODS.AGENT_WAIT) return waitForRun(params.runId, params.timeoutMs, conn.userId);
    if (method === METHODS.STATUS) return status();
    if (method === METHODS.SKILLS_LIST) {
      const userId = conn.userId || null;
      if (!userId) return { skills: [], error: 'user_required' };
      return { skills: await (sk.list ? sk.list(userId) : []) };
    }
    if (method === METHODS.SKILLS_LOAD) {
      const loader = sk.load_skill || sk.load;
      const userId = conn.userId || null;
      if (!userId) return { name: params.name, loaded: false, error: 'user_required' };
      return loader ? loader(params.name, userId) : { name: params.name, loaded: false };
    }
    if (method === METHODS.SKILLS_DELETE) {
      const userId = conn.userId || null;
      if (!userId) return { deleted: false, error: 'user_required' };
      if (typeof sk.delete === 'function') return sk.delete(params.name, userId);
      return { deleted: false, error: 'delete_unavailable' };
    }
    if (method === METHODS.AGENT_ABORT) {
      return abortSession(params.sessionKey || conn.sessionKey, params.reason, conn.userId);
    }
    if (method === METHODS.MEMORY_SEARCH) {
      const q = String(params.q || params.query || '').slice(0, 200);
      const userId = conn.userId || null;
      if (!userId) return { hits: [], error: 'user_required' };
      try {
        const hits = mem.search ? await mem.search(q, userId) : await mem.recallForTurn?.({ query: q, userId });
        const rows = Array.isArray(hits) ? hits : hits?.hits || [];
        return { hits: rows.filter(row => !row?.userId || row.userId === userId) };
      } catch (err) {
        return { hits: [], omitted: true, error: 'memory_search_failed' };
      }
    }
    if (method === METHODS.CRON_LIST) {
      const userId = conn.userId || null;
      if (!userId) return { jobs: [], error: 'user_required' };
      const listed = typeof cronSvc.list === 'function' ? await cronSvc.list(userId) : [];
      return { jobs: listed };
    }
    if (method === METHODS.CRON_CREATE) {
      const userId = conn.userId || null;
      if (!userId) return { ok: false, error: 'user_required', code: 'user_required' };
      const prompt = String(params.prompt || params.message || '').trim();
      if (!prompt) return { ok: false, error: 'empty_prompt', code: 'empty_prompt' };
      if (prompt.length > 8000) return { ok: false, error: 'prompt_too_long', code: 'prompt_too_long' };
      const jobId = params.id || params.jobId || null;
      if (jobId && String(jobId).length > 128) return { ok: false, error: 'cron_job_id_too_long', code: 'cron_job_id_too_long' };
      return cronSvc.create({ ...params, userId, prompt });
    }
    if (method === METHODS.CRON_DELETE) {
      const userId = conn.userId || null;
      if (!userId) return { deleted: false, error: 'user_required' };
      if (typeof cronSvc.delete === 'function') return cronSvc.delete(params.id, userId);
      return { deleted: false, error: 'delete_unavailable' };
    }
    if (method === METHODS.SKILLS_PERSIST) {
      const userId = conn.userId || null;
      if (!userId) return { persisted: false, error: 'user_required' };
      const skillName = String(params.name || '').trim();
      if (!skillName) return { persisted: false, error: 'invalid_skill_name', code: 'invalid_skill_name' };
      if (String(params.body || '').length > 16000) return { persisted: false, error: 'payload_too_long', code: 'payload_too_long' };
      if (typeof sk.persist === 'function') return sk.persist(params.name, userId, params.body, params.description);
      return { persisted: false, error: 'persist_unavailable' };
    }
    if (method === METHODS.MEMORY_PERSIST) {
      const userId = conn.userId || null;
      if (!userId) return { indexed: 0, error: 'user_required' };
      const text = String(params.text || params.q || '').trim();
      if (!text) return { indexed: 0, error: 'empty_text', code: 'empty_text' };
      if (text.length > 4000) return { indexed: 0, error: 'payload_too_long', code: 'payload_too_long' };
      if (typeof mem.persistEpisode === 'function') {
        return require('../memory/erasure').write(userId, () => (
          mem.persistEpisode({ userId, chatId: params.chatId, text })
        ), { indexed: 0, error: 'memory_clear_in_progress' });
      }
      return { indexed: 0, error: 'persist_unavailable' };
    }
    if (method === METHODS.MEMORY_DELETE) {
      const userId = conn.userId || null;
      if (!userId) return { deleted: 0, error: 'user_required' };
      if (typeof mem.delete === 'function') return mem.delete(userId, params.chatId);
      return { deleted: 0, error: 'delete_unavailable' };
    }
    throw fail(`Método desconocido: ${method}`, 'unknown_method');
  }

  return { handleFrame, startAgent, abortSession, subscribe, ready: restore, status, waitForRun, getSession, queue, eventLog, sessionDlq, SURFACES };
}

module.exports = { createGateway, resolveModel, pickAdapter, SURFACES, ALLOWED_MODELS };


/** OLA200_WAVE_G BE-018 — generate only native DeepSeek; reject OpenRouter leftovers. */
function assertNativeGatewayGenerate(model, env = process.env) {
  const raw = String(model || env.SIRAGPT_GATEWAY_MODEL || "");
  if (/openrouter|openai\.com|generativelanguage|gpt-4o|claude/i.test(raw)) {
    throw fail("OpenRouter/OpenAI/Gemini leftovers are forbidden on generate. Use DeepSeek V4 Flash or Pro.", "model_forbidden");
  }
  return true;
}
module.exports.assertNativeGatewayGenerate = assertNativeGatewayGenerate;


function readerIdentity(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** 3H-BE-009 — replay gateway events after Last-Event-ID. */
function gatewayReplayFrom(gateway, sessionKey, lastId, actorUserId) {
  const actor = readerIdentity(actorUserId);
  if (!actor || !gateway || !gateway.eventLog || typeof gateway.eventLog.replayFrom !== 'function') return [];
  const sess = gateway.getSession && gateway.getSession(sessionKey);
  const stamped = gateway.eventLog.ownerOf && gateway.eventLog.ownerOf(sessionKey);
  return gateway.eventLog.replayFrom(sessionKey, lastId, {
    actorUserId: actor,
    ownerUserId: (sess && sess.userId) || stamped,
    requireOwner: true,
  });
}
module.exports.gatewayReplayFrom = gatewayReplayFrom;
