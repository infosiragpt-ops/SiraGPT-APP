'use strict';

const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');

const { mockResolvedModule } = require('./http-test-utils');

const restoreAuth = mockResolvedModule(require.resolve('../src/middleware/auth'), {
  authenticateToken(req, _res, next) { req.user = { id: 'u-1', isAdmin: true, isSuperAdmin: false }; next(); },
});

class RunServiceError extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}
const calls = [];
let createImpl = async (args) => ({ id: 'run-1', projectId: args.projectId, mode: args.mode, status: 'queued' });
const restoreRunService = mockResolvedModule(require.resolve('../src/services/codex/run-service'), {
  RunServiceError,
  createRun: async (args) => { calls.push(['createRun', args]); return createImpl(args); },
  resolveToolPermission: async args => { calls.push(['resolve', args]); return { id: args.runId }; },
  cancelRun: async (args) => { calls.push(['cancelRun', args]); return { id: args.runId, status: 'cancelled' }; },
  cancelRunFamily: async (args) => {
    calls.push(['cancelRunFamily', args]);
    return {
      runs: [{ id: args.runId, status: 'cancelled' }],
      cancelledRunIds: [args.runId],
    };
  },
  getRun: async (args) => { calls.push(['getRun', args]); return args.runId === 'run-1' ? { id: 'run-1', projectId: 'p1', status: 'done' } : null; },
  listRuns: async (args) => { calls.push(['listRuns', args]); return [{ id: 'run-1', projectId: args.projectId, status: 'done' }]; },
});

// Other route imports — stub the ones that would hit IO; leave them inert.
mockResolvedModule(require.resolve('../src/services/codex/project-service'), { createProject: async () => ({}), listProjects: async () => [], getProject: async () => null });
mockResolvedModule(require.resolve('../src/services/codex/runner-client'), { createRunnerClient: () => ({}), runnerDevUrl: () => 'http://localhost:5173', RunnerError: class extends Error {} });
mockResolvedModule(require.resolve('../src/services/codex/event-store'), { createSeqGate: () => ({ shouldEmit: () => true }), listEvents: async () => [] });
mockResolvedModule(require.resolve('../src/services/codex/run-access'), { findOwnedRun: async () => null, isTerminalStatus: () => true });
mockResolvedModule(require.resolve('../src/services/codex/redis-pubsub'), { createRunSubscriber: async () => null, publishEvent: async () => false });

const codexRoutes = require('../src/routes/codex');

after(() => { restoreAuth(); restoreRunService(); delete process.env.CODEX_AGENT_V2; });
beforeEach(() => { process.env.CODEX_AGENT_V2 = '1'; calls.length = 0; createImpl = async (args) => ({ id: 'run-1', projectId: args.projectId, mode: args.mode, status: 'queued' }); });

function app() {
  const a = express();
  a.use(express.json());
  a.use('/api/codex', codexRoutes);
  return a;
}

test('flag off ⇒ run routes are 404', async () => {
  delete process.env.CODEX_AGENT_V2;
  const r1 = await request(app()).post('/api/codex/projects/p1/runs').send({ mode: 'plan' });
  assert.equal(r1.status, 404);
  const r2 = await request(app()).post('/api/codex/runs/run-1/cancel');
  assert.equal(r2.status, 404);
});

test('POST /projects/:id/runs validates mode and forwards userId+projectId', async () => {
  const bad = await request(app()).post('/api/codex/projects/p1/runs').send({});
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'validation_failed');

  const res = await request(app()).post('/api/codex/projects/p1/runs').send({ mode: 'plan', prompt: 'hola' });
  assert.equal(res.status, 201);
  assert.equal(res.body.run.id, 'run-1');
  const call = calls.find((c) => c[0] === 'createRun')[1];
  assert.equal(call.userId, 'u-1');
  assert.equal(call.projectId, 'p1');
  assert.equal(call.mode, 'plan');
  assert.equal(call.prompt, 'hola');
});

test('POST /projects/:id/runs forwards backend-owned auto execution', async () => {
  const res = await request(app())
    .post('/api/codex/projects/p1/runs')
    .send({ mode: 'plan', prompt: 'construye', autoExecute: true });
  assert.equal(res.status, 201);
  const call = calls.find((c) => c[0] === 'createRun')[1];
  assert.equal(call.autoExecute, true);
});

test('POST /projects/:id/runs forwards model, tier and reasoning effort', async () => {
  const res = await request(app())
    .post('/api/codex/projects/p1/runs')
    .send({
      mode: 'plan',
      prompt: 'planifica una app',
      model: 'claude-sonnet-4-5',
      tier: 'power',
      reasoningEffort: 'max',
    });
  assert.equal(res.status, 201);
  const call = calls.find((c) => c[0] === 'createRun')[1];
  assert.equal(call.model, 'claude-sonnet-4-5');
  assert.equal(call.tier, 'power');
  assert.equal(call.reasoningEffort, 'max');
});

test('createRun service errors are mapped to their HTTP status', async () => {
  createImpl = async () => { throw new RunServiceError('run_in_progress', 'busy', 409); };
  const res = await request(app()).post('/api/codex/projects/p1/runs').send({ mode: 'plan' });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'run_in_progress');
});

test('POST /runs/:id/cancel calls the service', async () => {
  const res = await request(app()).post('/api/codex/runs/run-1/cancel');
  assert.equal(res.status, 200);
  assert.equal(res.body.run.status, 'cancelled');
  assert.deepEqual(calls.find((c) => c[0] === 'cancelRun')[1], { userId: 'u-1', runId: 'run-1' });
});

test('POST /runs/:id/cancel-family calls the atomic family service', async () => {
  const res = await request(app()).post('/api/codex/runs/plan-1/cancel-family');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.cancelledRunIds, ['plan-1']);
  assert.deepEqual(calls.find((c) => c[0] === 'cancelRunFamily')[1], {
    userId: 'u-1',
    runId: 'plan-1',
  });
});

test('GET /projects/:id/runs/:runId 404s when the run is not in that project', async () => {
  const ok = await request(app()).get('/api/codex/projects/p1/runs/run-1');
  assert.equal(ok.status, 200);
  const mismatch = await request(app()).get('/api/codex/projects/OTHER/runs/run-1');
  assert.equal(mismatch.status, 404);
});

test('GET /projects/:id/runs lists project runs', async () => {
  const res = await request(app()).get('/api/codex/projects/p1/runs');
  assert.equal(res.status, 200);
  assert.equal(res.body.runs.length, 1);
  assert.equal(res.headers['cache-control'], 'no-store');
});

test('reviewing an interrupted approval uses a distinct request with no vote', async () => {
  const path = '/api/codex/runs/run-1/tool-permission';
  const body = { permissionId: 'perm-one', userId: 'other' };
  await request(app()).post(path).send({ ...body, decision: 'review' }).expect(400);
  await request(app()).post(path + '/review').send({ ...body, decision: 'allow' }).expect(400);
  await request(app()).post(path + '/review').send(body).expect(200);
  await request(app()).post(path).send({ ...body, decision: 'deny' }).expect(200);
  assert.deepEqual(calls.filter(row => row[0] === 'resolve').map(row => row[1]),
    ['review', 'deny'].map(decision => ({ userId: 'u-1', runId: 'run-1', permissionId: 'perm-one', decision })));
});

test('Apps plan receipts accept only a scoped plan UUID and ignore client-selected ownership/internal keys', async () => {
  const path = '/api/codex/projects/p1/runs';
  const clientRequestId = 'c925658a-12a7-48a5-bba2-e3a26b9f8c55';
  const access = await request(app()).get('/api/codex/access').expect(200);
  assert.equal(access.body.planReceipts, true);
  assert.equal(access.body.toolPermissionReview, true);
  await request(app()).post(path).send({ mode: 'plan', clientRequestId: 'invalid' }).expect(400);
  await request(app()).post(path).send({ mode: 'build', planRunId: 'p', clientRequestId }).expect(400);
  await request(app()).post(path).send({ mode: 'plan', clientRequestId,
    userId: 'other', projectId: 'other', idempotencyKey: 'internal' }).expect(201);
  const runs = calls.filter(c => c[0] === 'createRun');
  assert.equal(runs.length, 1);
  assert.equal(runs[0][1].clientRequestId, clientRequestId);
  assert.equal(runs[0][1].userId, 'u-1');
  assert.equal(runs[0][1].projectId, 'p1');
  assert.equal(runs[0][1].idempotencyKey, undefined);
});
