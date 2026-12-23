'use strict';

const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');

// Exercise the actual Express route, run service, queue serialization,
// processor, native build loop and specialist. The profile, BullMQ transport,
// project files, model and memory stores all use in-process fixtures.
const owner = 'demo-owner';
const project = { id: 'solar-panel', userId: owner, name: 'Solar', deletedAt: null };
const runs = new Map();
const jobs = new Map();
const profile = {};
const calls = [];
const seen = [];
const events = [];
const worker = { NODE_ENV: 'test', CODEX_AUTO_VERIFY: '0', CODEX_AUTO_MEMORY: '0', CODEX_MCP: '0' };
const priorFlag = process.env.CODEX_AGENT_V2;
process.env.CODEX_AGENT_V2 = '1';
function stub(name, exports) {
  const id = require.resolve('../src/' + name);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
const matches = (row, where) => Object.entries(where).every(([key, value]) =>
  key === 'OR' ? value.some(branch => matches(row, branch)) :
  value?.in ? value.in.includes(row[key]) : value?.not ? value.not !== row[key] : value === row[key]);
const findProject = async ({ where }) => matches(project, where) ? project : null;
const db = {
  user: { async findUnique({ where, select }) {
    if (where.id !== owner) return null;
    if (!select?.settings) return { plan: 'PRO' };
    if (profile.offline) throw new Error('fixture unavailable');
    return { settings: { capabilities: { memories: profile.enabled } } };
  } },
  codexProject: { findFirst: findProject, findUnique: findProject },
  codexRun: {
    async findFirst({ where }) { return [...runs.values()].find(row => matches(row, where)) || null; },
    async findUnique({ where }) { return runs.has(where.id) ? { ...runs.get(where.id) } : null; },
    async count({ where }) { return [...runs.values()].filter(row => matches(row, where)).length; },
    async create({ data }) {
      const row = { jobId: null, ...data, id: 'demo-run-' + (1 + runs.size), createdAt: new Date() };
      runs.set(row.id, row);
      return { ...row };
    },
    async update({ where, data }) { return Object.assign(runs.get(where.id), data); },
    async updateMany({ where, data }) {
      const found = [...runs.values()].filter(row => matches(row, where));
      found.forEach(row => Object.assign(row, data));
      return { count: found.length };
    },
  },
};
stub('config/database', db);
stub('middleware/auth', { authenticateToken(req, res, next) {
  req.user = { id: owner, isAdmin: true };
  next();
} });
stub('services/agents/hermes-memory-bridge', { buildMemoryPrompt(id) {
  calls.push('Hermes-' + id);
  return 'Nimbo Hermes';
} });
stub('services/memory/vault', { async buildIndexBlock(id) {
  calls.push('Vault-' + id);
  if (profile.revokeDuringIndex) profile.enabled = false;
  return 'Nimbo Vault';
} });
const eventStore = {
  appendEvent: async (id, type, data) => { events.push({ id, type, data }); },
  listEvents: async () => [],
};
stub('services/codex/event-store', eventStore);
stub('services/codex/model-telemetry', { recordLlmTurn() {} });
const queue = require('../src/services/codex/run-queue');
const { processCodexRunJob } = require('../src/services/codex/run-processor');
const { runAgentLoop } = require('../src/services/codex/agent-loop');
const { runSubagent } = require('../src/services/codex/agent-sdk');
const app = express().use(express.json()).use('/api/codex', require('../src/routes/codex'));
const submit = body => request(app).post('/api/codex/projects/' + project.id + '/runs').send(body);
queue.__setQueueForTests({
  async add(_name, data, opts) {
    const job = { id: opts.jobId, data: structuredClone(data), async updateData(value) {
      if (profile.updateFails) throw new Error('receipt unavailable');
      this.data = structuredClone(value);
    } };
    jobs.set(job.id, job);
    return job;
  },
  getJob: async id => jobs.get(id) || null,
});
after(() => {
  queue.__setQueueForTests(null);
  if (priorFlag == null) delete process.env.CODEX_AGENT_V2;
  else process.env.CODEX_AGENT_V2 = priorFlag;
});
beforeEach(() => {
  calls.length = seen.length = events.length = 0;
  runs.clear();
  jobs.clear();
  Object.assign(profile, { enabled: true, offline: false, revokeDuringIndex: false, updateFails: false });
});

const runner = {
  exec: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
  readFile: async () => { throw new Error('file_not_found'); },
  writeFiles: async () => ({ ok: true }),
};
function buildDeps(llmTurn) {
  return {
    llmTurn, eventStore, prisma: db, runner, actionStore: { recordAction: async () => {} },
    fileTree: '', projectNotes: 'Proyecto Brisa', companySoul: '', env: worker,
    plan: { architecture: 'demo', pages: [], components: [], tasks: [] },
  };
}
const reply = { text: 'Terminado.', toolCalls: [] };
function record(messages) {
  const text = JSON.stringify(messages);
  seen.push({ memory: text.includes('Nimbo'), project: text.includes('Proyecto Brisa') });
}
function handler(onPlan = () => {}) {
  return queue.createDefaultCodexJobHandler({
    env: worker,
    processRun: input => processCodexRunJob({
      ...input, prisma: db, eventStore, runner,
      runAgentLoop: async args => {
        if (args.run.mode === 'plan') {
          onPlan();
          return { status: 'waiting_approval' };
        }
        return runAgentLoop({
          ...args, deps: { ...args.deps, ...buildDeps(async ({ messages }) => {
            record(messages);
            return reply;
          }) },
        });
      },
    }),
  });
}

for (const [scenario, flags, allowed] of [
  ['legacy account', { enabled: undefined }, true],
  ['opt-out pending on the client', { local: true }, false],
  ['off on admission, enabled later', { enabled: false }, false],
  ['off on the worker, enabled later', { disableOnWorker: true }, false],
  ['off on build', { disableOnBuild: true }, false],
  ['plan receipt unavailable', { missing: true }, false],
  ['check could not be stored', { writeFails: true }, false],
  ['attributed to another plan', { mismatched: true }, false],
  ['resumed without original job data', { recovered: true }, false],
  ['enabled from admission to delivery', {}, true],
]) {
  test('Apps HTTP to native worker, ' + scenario, async () => {
    if (Object.hasOwn(flags, 'enabled')) profile.enabled = flags.enabled;
    const res = await submit({
      mode: 'plan', prompt: 'Crea un panel solar', autoExecute: true, disableMemory: flags.local === true,
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const planId = res.body.run.id;
    assert.ok(!Object.hasOwn(res.body.run, 'disableMemory'));
    const planJob = jobs.get(planId);
    assert.deepEqual(planJob.data, { runId: planId, disableMemory: !!flags.local || flags.enabled === false });
    if (flags.missing) jobs.delete(planId);
    if (flags.mismatched) jobs.set(planId, { id: planId, data: { ...planJob.data, runId: 'other' } });
    profile.updateFails = flags.writeFails;
    profile.enabled = !flags.disableOnWorker;
    const start = await handler(() => { profile.enabled = true; })(planJob);
    assert.equal(start.status, 'waiting_approval', JSON.stringify(start));
    assert.ok(start.autoContinuedRunId, JSON.stringify(start));
    const build = jobs.get(start.autoContinuedRunId);
    if (flags.recovered) {
      assert.equal(build.data.disableMemory, false);
      delete build.data.disableMemory;
    }
    profile.enabled = !flags.disableOnBuild;
    const done = await handler()(build);
    assert.equal(done.status, 'done', JSON.stringify(done));
    assert.deepEqual(seen, [{ memory: allowed, project: true }]);
    assert.deepEqual(calls, allowed ? ['Hermes-' + owner] : []);
    assert.ok(!JSON.stringify(events).includes('Nimbo'));
  });
}

test('restored jobs without admission data keep the requested cursor and omit personal memory', async () => {
  const snapshot = { sessionId: 'demo-restore', cursorSeq: 5, checkpointSha: 'deadbee' };
  const job = await queue.enqueueCodexRun({ runId: 'demo-restore', resumeSnapshot: snapshot });
  assert.deepEqual(job.data, { runId: 'demo-restore', disableMemory: true, resumeSnapshot: snapshot });
});

test('a retained job receipt from a previous claim cannot unlock manual approval', async () => {
  const plan = (await submit({ mode: 'plan', prompt: 'Crea una página' })).body.run;
  const job = jobs.get(plan.id);
  assert.equal((await handler()(job)).status, 'waiting_approval');
  assert.equal(job.data.planCheckedAt, runs.get(plan.id).startedAt.getTime());
  runs.get(plan.id).startedAt = new Date(job.data.planCheckedAt + 1000);
  const approval = await submit({ mode: 'build', planRunId: plan.id });
  assert.equal(approval.status, 201);
  assert.equal(jobs.get(approval.body.run.id).data.disableMemory, true);
});

test('manual approval can tighten but cannot lift the plan restriction or request another project', async () => {
  const invalid = await submit({ mode: 'plan', disableMemory: 'false' });
  assert.equal(invalid.status, 400);
  assert.equal(jobs.size, 0);
  for (const [planVeto, approvalVeto, workerVeto] of [
    [true, false, false], [false, true, false], [false, false, true], [false, false, false],
  ]) {
    const plan = (await submit({ mode: 'plan', prompt: 'Crea una página', disableMemory: planVeto })).body.run;
    profile.enabled = !workerVeto;
    assert.equal((await handler(() => { profile.enabled = true; })(jobs.get(plan.id))).status, 'waiting_approval');
    const foreign = await request(app).post('/api/codex/projects/foreign/runs')
      .send({ mode: 'build', planRunId: plan.id });
    assert.equal(foreign.status, 404);
    const approval = await submit({ mode: 'build', planRunId: plan.id, disableMemory: approvalVeto });
    assert.equal(approval.status, 201);
    const job = jobs.get(approval.body.run.id);
    assert.equal(job.data.disableMemory, planVeto || approvalVeto || workerVeto);
    assert.equal((await handler()(job)).status, 'done');
  }
  assert.deepEqual(seen.map(call => call.memory), [false, false, false, true]);
});

for (const [scenario, expected] of [
  ['enabled', [true, true, true]],
  ['off on first request', [false, false, false]],
  ['revoked between steps', [true, false, false]],
  ['revoked during index read', [true, false, false]],
  ['operator flag off', [false, false, false]],
  ['profile unavailable', [false, false, false]],
  ['wrong owner', [false, false, false]],
]) {
  test('Apps delegates through run_subagent with the turn restriction, ' + scenario, async () => {
    profile.enabled = scenario !== 'off on first request';
    profile.offline = scenario === 'profile unavailable';
    profile.revokeDuringIndex = scenario === 'revoked during index read';
    const deps = buildDeps(async ({ messages }) => {
      record(messages);
      if (seen.length === 1) {
        profile.enabled = scenario !== 'revoked between steps';
        return { text: 'Consulto al especialista.', toolCalls: [
          { name: 'run_subagent', args: { agent: 'explorer', task: 'Revisa el panel solar' } },
        ] };
      }
      profile.enabled = true;
      return reply;
    });
    if (scenario === 'operator flag off') deps.env = { ...worker, CODEX_USER_MEMORY: '0' };
    const outcome = await runAgentLoop({
      deps, project: scenario === 'wrong owner' ? { ...project, userId: 'other' } : project,
      run: { id: 'build', mode: 'build', userId: owner, projectId: project.id, prompt: 'Prepara el panel' },
    });
    assert.equal(outcome.status, 'done');
    assert.deepEqual(seen.map(item => item.memory), expected);
    assert.equal(seen[0].project, true);
    assert.equal(seen[2].project, true);
    if (!expected[0]) assert.deepEqual(calls, []);
    if (profile.revokeDuringIndex) assert.ok(calls.includes('Vault-' + owner));
    assert.ok(!JSON.stringify(events).includes('Nimbo'));
  });
}

test('a standalone specialist cannot read another account or bypass an inaccessible profile', async () => {
  const deps = buildDeps(async ({ messages }) => { record(messages); return reply; });
  for (const options of [{ userId: 'another' }, { sharedMemory: false }, { prisma: null }, {}]) {
    const result = await runSubagent({
      name: 'explorer', task: 'Verifica el panel', deps: { ...deps, project, userId: owner, ...options },
    });
    assert.equal(result.ok, true);
  }
  assert.deepEqual(seen.map(call => call.memory), [false, false, false, true]);
  assert.deepEqual(calls, ['Vault-' + owner]);
});
