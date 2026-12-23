'use strict';

const { performance } = require('node:perf_hooks');

// Never load the model, a storage client, a workspace or a browser to serve a
// probe. Keep all optional engine dependencies out of the liveness path.
function loadContracts() {
  return {
    contract: require('../agent-runner/tool-contract'),
    control: require('../agent-runner/engine-control'),
    cancellation: require('../agent-runner/turn-cancellation'),
    durability: require('../agent-runner/engine-durability'),
    hardening: require('../agent-runner/engine-hardening'),
    next: require('../agent-runner/engine-next'),
    layer: require('../agent-runner/engine-layer'),
    ops: require('../agent-runner/engine-ops'),
    parity: require('../agent-runner/engine-parity'),
  };
}

// Capability inventory, not an assertion about a configured service. Do not
// copy snapshot flags wholesale. For example, CAS needs both reads and writes.
function capabilities({ durability: d, hardening: h, next: n, layer: l, ops: o, parity: p }) {
  const supports = (mod, ...keys) => keys.every(key => typeof mod?.[key] === 'function');
  return {
    durableCheckpoint: supports(d, 'createDurableCheckpointStore', 'restoreMessagesFromCheckpoint'),
    memoryRetrieve: supports(d, 'retrieveMemoryForLoop'),
    heartbeat: supports(d, 'createSseHeartbeat'),
    resumeLock: supports(h, 'createResumeLock', 'assertResumeSafe'),
    coercionBounds: supports(n, 'coerceToolArgs'),
    turnFence: supports(n, 'createSessionFence', 'assertFenceSafe'),
    scoreThreshold: supports(n, 'filterMemoryByScore'),
    blobCompact: supports(n, 'compactCheckpointBlobs'),
    replayWindow: supports(n, 'capSseReplayWindow'),
    creditAudit: supports(n, 'createCreditAuditLog', 'auditUsage'),
    eventHash: supports(n, 'eventContentHash', 'dropDuplicateByHash'),
    deadLetterRetry: supports(n, 'createRetryTracker'),
    fenceHeartbeat: supports(l, 'heartbeatFence'),
    staleFenceSteal: supports(l, 'stealStaleFence'),
    scoreRecency: supports(l, 'rankMemoryByScoreRecency'),
    blobGzip: supports(l, 'gzipCheckpointBlob', 'gunzipCheckpointBlob'),
    replayMetrics: supports(l, 'replayWindowMetrics'),
    hashTtl: supports(l, 'pruneHashTtl', 'rememberHashTtl'),
    auditLedger: supports(l, 'reconcileAuditVsLedger'),
    toolTimeoutOverride: supports(l, 'toolTimeoutMs', 'withToolTimeout'),
    tmpfsCap: supports(l, 'sandboxTmpfsCap', 'assertTmpfsBudget'),
    dlqReplay: supports(l, 'scheduleDlqReplay'),
    pgvectorFailClosed: supports(l, 'isPgvectorError', 'retrieveMemoryFailClosed'),
    creditCeiling: supports(l, 'assertCreditCeiling'),
    dlqMaxAttempts: supports(o, 'capDlqReplayAttempts', 'scheduleDlqReplayCapped'),
    fenceStealMetrics: supports(o, 'fenceStealMetrics', 'recordFenceSteal'),
    creditCeilingEnforce: supports(o, 'enforceCreditCeiling'),
    sseReplayHealth: supports(o, 'replayMetricsSnapshot', 'recordReplayMetrics'),
    tmpfsCleanupCancel: supports(o, 'cleanupTmpfsOnCancel'),
    gzipVersion: supports(o, 'gzipCheckpointBlobVersioned', 'gunzipCheckpointBlobVersioned'),
    hashSweepInterval: supports(o, 'hashSweepDue', 'sweepHashTtl'),
    retrieveMemoryFailClosed: supports(o, 'retrieveMemoryToolFailClosed'),
    toolAlias: supports(p, 'mapToolAlias'),
    parallelIsolate: supports(p, 'isolateParallelTools'),
    ckptCas: supports(p, 'casPutCheckpoint', 'casGetCheckpoint'),
    toolCircuit: supports(p, 'createToolCircuit'),
    sseWatermark: supports(p, 'watermarkLastEventId', 'readWatermark'),
    queueCancel: supports(p, 'cancelQueuedJob'),
    creditHold: supports(p, 'createCreditHold'),
    processGroupKill: supports(p, 'createProcessGroup'),
  };
}

const tool = [{ function: {
  name: 'read_file',
  parameters: {
    type: 'object', additionalProperties: false, required: ['path'],
    properties: { path: { type: 'string', minLength: 1 } },
  },
} }];

function attempt(fn) {
  try { return fn() === true; }
  catch { return false; }
}

// Synchronous, bounded behavioral checks on fresh, fictitious state. Exercise
// both sides of a policy so blanket acceptance or rejection cannot pass.
function exercise({ contract, control, cancellation, durability, hardening, next, ops, parity }) {
  return {
    repair: attempt(() => {
      const rejected = new Set();
      const call = name => ({ id: name, function: { name, arguments: '{"path":"report.txt"' } });
      const [read] = contract.prepareToolArguments([call('read_file'), call('write_file')], rejected, 0);
      const retries = control.createToolRepairBudget({ maxAttempts: 2 });
      return JSON.parse(read.function.arguments).path === 'report.txt'
        && rejected.size === 1 && rejected.has('write_file')
        && !retries.see('read_file').exhausted && retries.see('read_file').exhausted;
    }),
    schemaFailClosed: attempt(() => {
      const check = args => contract.validateArguments(tool, 'read_file', args);
      const rejected = args => {
        const error = check(args);
        return typeof error === 'string' && error.length > 0;
      };
      return check({ path: 'report.txt' }) === null && rejected({ path: 3 }) && rejected({})
        && rejected({ path: 'report.txt', extra: true });
    }),
    tokenLimit: attempt(() => {
      const meter = control.createTurnMeter(8);
      meter.charge({ total_tokens: 3 });
      if (meter.limit(20) !== 5 || meter.limit(20, 3) !== 2) return false;
      try { meter.limit(1, 5); } catch (error) { return error?.code === 'token_budget'; }
      return false;
    }),
    stopAccounting: attempt(() => {
      const turn = cancellation.createTurnCancellation();
      turn.start();
      turn.response({ prompt_tokens: 2, completion_tokens: 3 });
      turn.start();
      const stopped = turn.stop();
      turn.response({ total_tokens: 20 });
      return turn.stop() === stopped && stopped.usage.totalTokens === 5
        && stopped.usage.attempts === 2 && stopped.usage.responses === 1;
    }),
    checkpointTtl: attempt(() => {
      const expired = now => durability.isCheckpointExpired({ at: 100 }, { now, ttlSec: 10 });
      return !expired(1000) && expired(11000);
    }),
    memoryAcl: attempt(() => {
      const own = { userId: 'one' }, other = { userId: 'two' };
      const hits = hardening.aclMemoryHits([other, own], 'one');
      return hits.length === 1 && hits[0].userId === 'one';
    }),
    sseGapFill: attempt(() => {
      const { frames, gaps } = hardening.fillSseGaps([{ seq: 1 }, { seq: 3 }], 0);
      return gaps.length === 1 && frames.length === 3 && frames[1].type === 'sse_gap'
        && frames[1].from === 2 && frames[1].to === 2;
    }),
    networkDeny: attempt(() => {
      const host = 'reader.example.org';
      const denied = next.sandboxNetworkPolicy({ env: {} });
      const listed = next.sandboxNetworkPolicy({ allow: host });
      return next.assertSandboxNetwork(host, denied).ok === false
        && next.assertSandboxNetwork(host, listed).ok === true
        && next.assertSandboxNetwork('other.example.org', listed).ok === false;
    }),
    toolTimeoutTable: attempt(() => {
      const { ok, table } = ops.toolTimeoutDefaultsTable();
      return ok && table.read_file > 0 && table.edit_file > 0
        && Object.values(table).every(ms => Number.isFinite(ms) && ms > 0 && ms <= 120_000);
    }),
    turnWallClock: attempt(() => !parity.assertTurnWallClock(100, 110, 20).stop
      && parity.assertTurnWallClock(100, 120, 20).stop),
    errorBudget: attempt(() => {
      const budget = parity.createErrorBudget({ max: 2 });
      return !budget.record(false).stop && !budget.record(true).stop && budget.record(false).stop;
    }),
  };
}

function counters(get, fields) {
  try {
    const raw = get();
    return Object.fromEntries(fields.map(key => [key, Number.isSafeInteger(raw[key]) && raw[key] >= 0 ? raw[key] : null]));
  } catch { return null; }
}

function checkEngineLoop(load = loadContracts, includeCounters = true) {
  const start = performance.now();
  const result = { name: 'engine_loop', critical: false, status: 'degraded' };
  const scope = 'local_contracts';
  try {
    const engine = load();
    const available = capabilities(engine);
    const probes = exercise(engine);
    probes.exports = Object.values(available).every(Boolean);
    const checks = Object.values(probes);
    const failed = checks.filter(value => !value).length;
    const details = {
      scope, tested: checks.length, failed, probes, ...available, ...probes,
      hardening: probes.memoryAcl && probes.sseGapFill && probes.schemaFailClosed && available.resumeLock,
      timeoutTable: { ok: probes.toolTimeoutTable },
      scriptedLatency: { durationMs: performance.now() - start },
    };
    if (includeCounters) {
      details.stealCounters = counters(() => engine.ops.fenceStealMetrics(), ['stolen', 'refused', 'vacant']);
      details.replayCounters = counters(() => engine.ops.replayMetricsSnapshot(), ['dropped', 'truncated', 'kept', 'windows']);
    }
    return { ...result, status: failed ? 'degraded' : 'healthy', details };
  } catch {
    // Do not include a module path, exception, configuration or cause.
    return { ...result, details: { scope, tested: 1, failed: 1, probes: { exports: false } } };
  }
}

// This is the only view sent through the unauthenticated full-health route.
// A public report never reads live counters or reveals the tool inventory.
function engineLoopSummary(load) {
  const { name, status, critical, details: { scope, tested, failed } } = checkEngineLoop(load, false);
  return { name, status, critical, details: { scope, tested, failed } };
}

module.exports = { checkEngineLoop, engineLoopSummary, loadContracts };
