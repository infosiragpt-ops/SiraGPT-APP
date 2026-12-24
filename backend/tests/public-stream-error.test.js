'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const metrics = require('../src/utils/metrics');
const {
  buildPublicStreamError,
  classifyPublicStreamError,
  sanitizePublicStoppedReason,
  sanitizePublicStreamEvent,
} = require('../src/services/observability/public-stream-error');

test('stream errors expose stable diagnostics without leaking provider, token, or filesystem details', () => {
  metrics._reset();
  const secret = 'Bearer sk-prod-secret /opt/siragpt/.env ECONNREFUSED';
  const payload = buildPublicStreamError(new Error(secret), {
    req: { requestId: 'req-safe-123' },
    surface: 'agent.batch',
    traceId: 'trace-safe-456',
  });

  assert.equal(payload.code, 'provider_unavailable');
  assert.equal(payload.retryable, true);
  assert.equal(payload.requestId, 'req-safe-123');
  assert.equal(payload.traceId, 'trace-safe-456');
  assert.doesNotMatch(JSON.stringify(payload), /Bearer|sk-prod-secret|\/opt\/siragpt|ECONNREFUSED/);

  const exposition = metrics.renderText();
  assert.match(
    exposition,
    /siragpt_stream_failures_total\{surface="agent\.batch",code="provider_unavailable"\} 1/,
  );
});

test('timeouts, cancellation, persistence, and validation map to bounded public codes', () => {
  assert.equal(classifyPublicStreamError(Object.assign(new Error('late'), { name: 'TimeoutError' })).code, 'timeout');
  assert.equal(classifyPublicStreamError(Object.assign(new Error('cancelled'), { name: 'AbortError' })).code, 'aborted');
  assert.equal(classifyPublicStreamError(Object.assign(new Error('db details'), { code: 'PERSISTENCE_FAILED' })).code, 'persistence_failed');
  assert.equal(classifyPublicStreamError(Object.assign(new Error('bad output'), { code: 'DOCUMENT_VALIDATION_FAILED' })).code, 'validation_failed');
});

test('final and nested agent events cannot expose raw stopped reasons or error details', () => {
  const secret = 'model_error: Bearer sk-prod-secret /opt/siragpt/.env';
  assert.equal(sanitizePublicStoppedReason(secret), 'failed');
  const sanitized = sanitizePublicStreamEvent({
    type: 'final',
    stoppedReason: secret,
    plan: [{ stoppedReason: `provider_failed: ${secret}`, lastError: secret }],
    error: { message: secret, stack: `/opt/siragpt/src/agent.js:1 ${secret}` },
  }, { surface: 'agent.run.final' });

  assert.equal(sanitized.stoppedReason, 'failed');
  assert.equal(sanitized.plan[0].stoppedReason, 'failed');
  assert.equal(sanitized.error.code, 'internal_error');
  assert.doesNotMatch(JSON.stringify(sanitized), /Bearer|sk-prod-secret|\/opt\/siragpt|model_error/);
});

test('normal public completion is restricted to recognized successful stops', () => {
  for (const reason of ['finalized', 'plain_text_finalize', 'done', 'final', 'completed']) {
    assert.equal(sanitizePublicStoppedReason(reason), 'completed', reason);
  }
  for (const reason of [null, undefined, '', 'degraded_no_finalize:web_search', 'no_message', 'tool_circuit_open',
    'finalized_guard_breaker', 'finalized_guard_breaker:step_budget', 'finalized_last_step_guard_override',
    'tool_outcome_unknown', 'invalid_tool_calls', 'invalid_resume_checkpoint', 'unknown_end', 'finalized:wrong']) {
    assert.equal(sanitizePublicStoppedReason(reason), 'failed', String(reason));
  }
  for (const reason of ['budget_exceeded', 'loop_cut', 'loop_fingerprint_cut', 'max_iterations', 'resume_budget_exhausted']) {
    assert.equal(sanitizePublicStoppedReason(reason), 'limit_reached', reason);
  }
});

test('an uncertain effect must not become a retryable timeout in direct or nested errors', () => {
  for (const code of ['tool_outcome_unknown', 'queue_outcome_unknown', 'write_hash_mismatch']) {
    const err = Object.assign(new Error('provider timeout; fixture information'), { code, status: 503 });
    const nested = sanitizePublicStreamEvent({ trace: { error: { code, message: err.message } } });
    for (const event of [buildPublicStreamError(err), nested.trace.error]) {
      assert.equal(event.code, code);
      assert.equal(event.retryable, false);
      assert.doesNotMatch(JSON.stringify(event), /fixture|provider timeout/);
    }
  }
});

test('both provider breakers and the runner expose a bounded circuit diagnosis', () => {
  const { CircuitBreakerError } = require('../src/services/circuit-breaker');
  const { CircuitOpenError } = require('../src/utils/circuit-breaker');
  for (const err of [
    new CircuitBreakerError('private-timeout', 'open', new Date(0)),
    new CircuitOpenError('private-timeout'),
    { code: 'CIRCUIT_OPEN', status: 503, message: 'private-timeout' },
    { code: 'circuit_open', status: 429, message: 'private-timeout' },
  ]) {
    const event = buildPublicStreamError(err);
    assert.equal(event.code, 'circuit_open');
    assert.equal(event.retryable, false);
    assert.doesNotMatch(event.message, /private|timeout/i);
  }
  assert.equal(buildPublicStreamError(new Error('circuit_open')).code, 'internal_error');
});

test('an open tool gate preserves its public code without suggesting a retry', () => {
  const { presentCircuitDenial } = require('../src/services/agents/tool-failure-circuit');
  for (const scope of ['session', 'tool']) {
    const denial = presentCircuitDenial({ allowed: false, scope, reason: scope + '_circuit_open' });
    const result = sanitizePublicStreamEvent({
      error: denial.error, code: denial.code, message: 'private timeout', retryable: true,
    });
    assert.equal(result.code, 'E_TIMEOUT');
    assert.equal(result.errorCode, result.code);
    assert.equal(result.retryable, false);
    assert.equal(result.message, result.error);
    assert.match(result.error, /herramienta/);
    assert.doesNotMatch(JSON.stringify(result), /private timeout/);
  }
});

test('a search quota or provider failure never borrows a document queue diagnosis', () => {
  for (const code of ['E_QUOTA', 'E_PROVIDER', 'E_PARAMS', 'private_or_url_query']) {
    const observation = { error: code, code, sources: [], message: 'private timeout' };
    const trace = sanitizePublicStreamEvent({ actions: [{ tool: 'web_search', observation }] });
    const saved = trace.actions[0].observation;
    assert.equal(saved.errorCode, code);
    assert.equal(saved.message, saved.error);
    assert.equal(saved.retryable, false);
    assert.deepEqual(saved.sources, []);
    assert.doesNotMatch(JSON.stringify(saved), /ediciones pendientes|private timeout/);
    if (code === 'E_QUOTA') assert.match(saved.error, /límite|cuota/);
  }
});

test('a sibling retry hint or stale diagnostic cannot override a lost receipt', () => {
  for (const code of ['tool_outcome_unknown', 'queue_outcome_unknown', 'write_hash_mismatch']) {
    for (const event of [
      { error: code, code, retryable: true, message: 'private timeout', errorCode: 'timeout' },
      { retryable: true, message: 'private timeout', errorCode: 'timeout', code, error: new Error('timeout') },
      { error: { code, message: 'private timeout' }, errorCode: 'timeout', code: 'timeout', retryable: true },
    ]) {
      const result = sanitizePublicStreamEvent(event);
      assert.equal(result.retryable, false);
      assert.equal(result.code, code);
      if (event.message) assert.equal(result.message, buildPublicStreamError({ code }).message);
      assert.equal(result.errorCode, code);
      assert.doesNotMatch(JSON.stringify(result), /private timeout/);
    }
    const direct = buildPublicStreamError({ code: 'timeout', error: code, retryable: true });
    assert.equal(direct.code, code);
    assert.equal(direct.retryable, false);
  }
  const item = { message: 'tool_outcome_unknown', retryable: true, sources: [] };
  assert.deepEqual(sanitizePublicStreamEvent(item), item);
});

test('an explicit retry veto also removes the generic timeout retry instruction', () => {
  const failure = Object.freeze({ code: 'timeout', message: 'fixture', retryable: false });
  const nested = sanitizePublicStreamEvent({ error: failure, retryable: true });
  assert.equal(nested.retryable, false);
  for (const result of [buildPublicStreamError(failure), nested.error]) {
    assert.equal(result.code, 'timeout');
    assert.equal(result.retryable, false);
    assert.doesNotMatch(result.message, /fixture|inténtalo|reintenta/i);
  }
  assert.equal(buildPublicStreamError({ code: 'timeout' }).retryable, true);
});
