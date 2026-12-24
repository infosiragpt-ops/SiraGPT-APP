'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const hc = require('../src/services/observability/health-check');

test('the private engine diagnostic exercises both acceptance and rejection, independently of provider or database readiness', () => {
  const check = hc.checkEngineLoop();
  assert.equal(check.critical, false);
  assert.equal(check.status, 'healthy', JSON.stringify(check));
  assert.equal(check.name, 'engine_loop');
  const { details } = check;
  assert.equal(details.scope, 'local_contracts');
  assert.ok(details.scriptedLatency.durationMs >= 0);
  for (const key of ['repair', 'schemaFailClosed', 'tokenLimit', 'stopAccounting', 'memoryAcl', 'sseGapFill',
    'checkpointTtl', 'networkDeny', 'errorBudget', 'turnWallClock', 'toolTimeoutTable']) {
    assert.equal(details.probes[key], true, key);
  }
  assert.equal(details.durableCheckpoint, true);
  assert.equal(details.memoryRetrieve, true);
  assert.equal(details.timeoutTable.ok, true);
  assert.equal(details.probes.durableCheckpoint, undefined, 'an export alone cannot establish database availability');
});


test('the full report exposes only a fixed scope and totals, outside readiness and liveness', async () => {
  const deps = { env: {}, prisma: { async $queryRawUnsafe() { return [] } } };
  const full = await hc.runFullHealthCheck(deps);
  const summary = full.checks.filter(c => c.name === 'engine_loop');
  assert.equal(summary.length, 1);
  const check = summary[0];
  assert.equal(check.status, 'healthy');
  assert.equal(check.critical, false);
  assert.deepEqual(Object.keys(check.details).sort(), ['failed', 'scope', 'tested']);
  assert.equal(check.details.scope, 'local_contracts');
  assert.ok(check.details.tested >= 11);
  assert.equal(check.details.failed, 0);
  assert.doesNotMatch(JSON.stringify(check), /toolTimeout|checkpoint|timeoutTable|counter|memoryAcl|scriptedLatency/i);
  for (const report of [hc.runLivenessCheck(), await hc.runReadinessCheck(deps)]) {
    assert.ok(!report.checks.some(c => c.name === check.name));
  }
});

const { loadContracts, engineLoopSummary } = require('../src/services/observability/engine-loop-health');

test('an unavailable dependency or a throwing check degrades locally without disclosing exception details', () => {
  const problem = () => { throw Error('synthetic-internal-error') };
  const unavailable = hc.checkEngineLoop(problem);
  assert.equal(unavailable.status, 'degraded');
  assert.equal(unavailable.details.probes.exports, false);
  const summary = engineLoopSummary(() => {
    const all = loadContracts();
    return { ...all, hardening: { ...all.hardening, fillSseGaps: problem } };
  });
  assert.equal(summary.status, 'degraded');
  assert.equal(summary.details.failed, 1);
  assert.equal(hc.reportToHttpStatus(hc.composeStatus([summary])), 200);
  assert.doesNotMatch(JSON.stringify([summary, unavailable]), /synthetic-internal|cause|path|stack/i);
});

test('a missing export is distinct from a failing behavior or a deceptive snapshot', () => {
  const load = () => {
    const base = loadContracts();
    return {
      ...base,
      parity: { ...base.parity, casPutCheckpoint: undefined },
      hardening: { ...base.hardening, aclMemoryHits: list => list },
      contract: { ...base.contract, validateArguments: () => null },
      next: { ...base.next, assertSandboxNetwork: () => ({ ok: true }) },
    };
  };
  const check = hc.checkEngineLoop(load);
  assert.equal(check.status, 'degraded');
  assert.equal(check.details.failed, 4);
  assert.equal(check.details.ckptCas, false);
  assert.equal(check.details.probes.exports, false);
  assert.equal(check.details.memoryAcl, false);
  assert.equal(check.details.hardening, false);
  assert.equal(check.details.networkDeny, false);
  assert.equal(check.details.schemaFailClosed, false);
  assert.equal(check.details.stopAccounting, true);
  assert.equal(hc.checkEngineLoop().status, 'healthy');
});

test('public diagnostics cannot read private counters or reach storage, a real executor, memory or an event publisher', () => {
  const calls = [];
  const never = () => { calls.push('unexpected-side-effect'); throw Error('unreachable') };
  const original = loadContracts();
  const load = () => ({
    ...original,
    durability: {
      ...original.durability, getSharedKv: never, getSharedPg: never,
      retrieveMemoryForLoop: never, createSseHeartbeat: never, persistEventFrame: never, createDurableCheckpointStore: never,
    },
    parity: { ...original.parity, createProcessGroup: never, cancelQueuedJob: never, createCreditHold: never },
    ops: { ...original.ops, fenceStealMetrics: never, replayMetricsSnapshot: never, cleanupTmpfsOnCancel: never },
  });
  assert.equal(engineLoopSummary(load).status, 'healthy');
  assert.deepEqual(calls, []);
  const check = hc.checkEngineLoop(() => ({
    ...original, ops: {
      ...original.ops,
      fenceStealMetrics: () => ({ stolen: 3, refused: 2, vacant: 1, value: 'private fixture' }),
      replayMetricsSnapshot: () => ({ dropped: 0, kept: 11, truncated: -1, windows: 'private fixture' }),
    },
  }));
  assert.deepEqual(check.details.stealCounters, { stolen: 3, refused: 2, vacant: 1 });
  assert.deepEqual(check.details.replayCounters, { dropped: 0, kept: 11, truncated: null, windows: null });
  assert.doesNotMatch(JSON.stringify(check), /private fixture/i);
});
