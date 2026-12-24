'use strict';

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const { recoverCodexRunsAfterBoot, INTERRUPTED_MSG, RESUME_MARKER, MAX_BOOT_RESUMES } = require('../src/services/codex/boot-recovery');

afterEach(() => { delete process.env.CODEX_AGENT_V2; });

const EMPTY = { erroredRunning: 0, resumedRunning: 0, reenqueuedQueued: 0, scanned: 0 };

function makeDeps(runs, priorEvents = []) {
  const events = [];
  const enqueued = [];
  const prisma = {
    codexRun: {
      async findMany({ where }) { return runs.filter((r) => r.status === where.status); },
      async update({ where, data }) { const r = runs.find((x) => x.id === where.id); Object.assign(r, data); return r; },
    },
  };
  const queue = {
    peekCodexJob: async (runId) => (runs.find((r) => r.id === runId)?._hasJob ? { id: runId } : null),
    // Mirror the real contract: jobId arrives in the FIRST argument.
    enqueueCodexRun: async ({ runId, jobId }) => { enqueued.push({ runId, jobId }); return { id: jobId || runId }; },
  };
  const eventStore = {
    appendEvent: async (runId, type, data) => { events.push({ runId, type, data }); },
    listEvents: async (runId) => priorEvents.filter((e) => e.runId === runId),
  };
  return { prisma, queue, eventStore, events, enqueued };
}

test('flag off ⇒ recovery is a no-op', async () => {
  delete process.env.CODEX_AGENT_V2;
  const d = makeDeps([{ id: 'r1', status: 'running' }]);
  const res = await recoverCodexRunsAfterBoot({ prisma: d.prisma, queue: d.queue, eventStore: d.eventStore, env: { NODE_ENV: 'test' } });
  assert.deepEqual(res, EMPTY);
});

test('interrupted running runs RESUME: re-queued with resume narrative, error cleared', async () => {
  const runs = [{ id: 'r1', status: 'running' }, { id: 'r2', status: 'running' }];
  const d = makeDeps(runs);
  const res = await recoverCodexRunsAfterBoot({
    prisma: d.prisma, queue: d.queue, eventStore: d.eventStore, env: { CODEX_AGENT_V2: '1', NODE_ENV: 'test' },
  });
  assert.equal(res.resumedRunning, 2);
  assert.equal(res.erroredRunning, 0);
  assert.equal(runs[0].status, 'queued');
  assert.equal(runs[0].error, null);
  const byRun = d.enqueued.map((e) => e.runId).sort();
  assert.deepEqual(byRun, ['r1', 'r2']);
  // The resume MUST carry a unique jobId (runId alone is a BullMQ no-op while
  // the dead original job record lingers in Redis).
  for (const e of d.enqueued) {
    assert.equal(e.jobId, e.runId + '-boot-r1');
    assert.equal(runs.find(row => row.id === e.runId).jobId, e.jobId);
  }
  const resumeNotes = d.events.filter((e) => e.type === 'narrative_delta' && String(e.data.text).includes(RESUME_MARKER));
  assert.equal(resumeNotes.length, 2);
  const queuedEvents = d.events.filter((e) => e.type === 'run_status' && e.data.status === 'queued');
  assert.equal(queuedEvents.length, 2);
});

test(`after ${MAX_BOOT_RESUMES} resumes the run is marked error (no infinite requeue)`, async () => {
  const runs = [{ id: 'r1', status: 'running' }];
  const prior = Array.from({ length: MAX_BOOT_RESUMES }, () => ({
    runId: 'r1', type: 'narrative_delta', data: { text: `${RESUME_MARKER} — continúo el build donde quedó.` },
  }));
  const d = makeDeps(runs, prior);
  const res = await recoverCodexRunsAfterBoot({
    prisma: d.prisma, queue: d.queue, eventStore: d.eventStore, env: { CODEX_AGENT_V2: '1', NODE_ENV: 'test' },
  });
  assert.equal(res.erroredRunning, 1);
  assert.equal(res.resumedRunning, 0);
  assert.equal(runs[0].status, 'error');
  assert.equal(runs[0].error, INTERRUPTED_MSG);
  assert.ok(runs[0].finishedAt);
  assert.deepEqual(d.enqueued, []);
});

test('no queue available ⇒ falls back to marking error (never leaves a zombie)', async () => {
  const runs = [{ id: 'r1', status: 'running' }];
  const d = makeDeps(runs);
  const res = await recoverCodexRunsAfterBoot({
    prisma: d.prisma, queue: null, eventStore: d.eventStore, env: { CODEX_AGENT_V2: '1', NODE_ENV: 'test' },
  });
  assert.equal(res.erroredRunning, 1);
  assert.equal(runs[0].status, 'error');
});

test('queued runs with no live job are re-enqueued; those with a job are left alone', async () => {
  const runs = [
    { id: 'q1', status: 'queued', _hasJob: false },
    { id: 'q2', status: 'queued', _hasJob: true },
  ];
  const d = makeDeps(runs);
  const res = await recoverCodexRunsAfterBoot({
    prisma: d.prisma, queue: d.queue, eventStore: d.eventStore, env: { CODEX_AGENT_V2: '1', NODE_ENV: 'test' },
  });
  assert.equal(res.reenqueuedQueued, 1);
  assert.equal(d.enqueued.length, 1);
  assert.equal(d.enqueued[0].runId, 'q1');
  assert.match(d.enqueued[0].jobId, /^q1-boot-q-[a-f0-9]{20}$/);
  assert.equal(runs[0].jobId, d.enqueued[0].jobId);
});

test('concurrent boot sweeps claim a running run only once', async () => {
  const runs = [{ id: 'r1', status: 'running' }];
  const enqueued = [];
  const prisma = {
    codexRun: {
      async findMany({ where }) { return runs.filter((run) => run.status === where.status); },
      async updateMany({ where, data }) {
        const run = runs.find((candidate) => candidate.id === where.id && candidate.status === where.status);
        if (!run) return { count: 0 };
        Object.assign(run, data);
        return { count: 1 };
      },
    },
  };
  const queue = { async enqueueCodexRun(payload) { enqueued.push(payload); } };
  const eventStore = { async listEvents() { return []; }, async appendEvent() {} };
  const options = { prisma, queue, eventStore, env: { CODEX_AGENT_V2: '1', NODE_ENV: 'test' } };
  const [first, second] = await Promise.all([
    recoverCodexRunsAfterBoot(options),
    recoverCodexRunsAfterBoot(options),
  ]);
  assert.equal(first.resumedRunning + second.resumedRunning, 1);
  assert.equal(enqueued.length, 1);
  assert.equal(runs[0].status, 'queued');
});

test('a DB failure never throws out of the sweep', async () => {
  const prisma = { codexRun: { async findMany() { throw new Error('db down'); } } };
  const res = await recoverCodexRunsAfterBoot({ prisma, env: { CODEX_AGENT_V2: '1', NODE_ENV: 'test' } });
  assert.deepEqual(res, EMPTY);
});

const enabled = { NODE_ENV: 'test', CODEX_AGENT_V2: '1' };
const saved = {
  version: 1, projectId: 'p1', sessionId: 'owner-run', cursorSeq: 77,
  loopState: { summary: 'Informe de ejemplo' }, checkpointSha: 'deadbee',
};

test('a lookup failure is not evidence of an abandoned delivery', async () => {
  const running = { id: 'r1', status: 'running', jobId: 'r1-boot-r1' };
  const queued = { id: 'q1', status: 'queued', jobId: 'q1-permission-5' };
  const d = makeDeps([running, queued]);
  const lookedUp = [];
  d.queue.peekLiveCodexJob = async key => { lookedUp.push(key); throw new Error('offline'); };
  const result = await recoverCodexRunsAfterBoot({ ...d, env: enabled });
  assert.deepEqual(result, { ...EMPTY, scanned: 2 });
  assert.deepEqual(lookedUp, [running.jobId, queued.jobId]);
  assert.equal(running.status, 'running');
  assert.equal(queued.status, 'queued');
  assert.deepEqual(d.events, []);
  assert.deepEqual(d.enqueued, []);
});

test('a failed enqueue retains the resume reference across a second boot', async () => {
  const run = { id: saved.sessionId, projectId: saved.projectId, status: 'running' };
  const d = makeDeps([run]);
  const issued = [];
  d.queue.enqueueCodexRun = async payload => {
    issued.push(payload);
    if (issued.length === 1) throw new Error('lost before enqueue');
  };
  const sessionService = { readSnapshot: async () => saved };
  const sweep = () => recoverCodexRunsAfterBoot({ ...d, env: enabled, sessionService });
  assert.equal((await sweep()).resumedRunning, 0);
  assert.equal(run.status, 'queued');
  assert.equal(run.jobId, 'owner-run-boot-r1');
  assert.equal((await sweep()).reenqueuedQueued, 1);
  assert.equal(issued.length, 2);
  assert.deepEqual(issued[0], issued[1]);
  assert.deepEqual(issued[1].resumeSnapshot, { sessionId: run.id, cursorSeq: 77, checkpointSha: 'deadbee' });
  assert.ok(!JSON.stringify(issued).includes('Informe'));
});

for (const status of ['running', 'queued']) {
  test('a ' + status + ' resume cannot use a snapshot from a different project, run or invalid checkpoint', async () => {
    for (const patch of [{ projectId: 'another' }, { sessionId: 'another' }, { checkpointSha: 'not-a-checkpoint' }]) {
      const run = { id: saved.sessionId, projectId: saved.projectId, status, jobId: 'owner-run-boot-r1' };
      const d = makeDeps([run]);
      const sessionService = {
        readSnapshot: async () => ({ ...saved, ...patch }),
        hasResumableSnapshot: async () => true,
      };
      const result = await recoverCodexRunsAfterBoot({ ...d, sessionService, env: enabled });
      assert.equal(status === 'running' ? result.erroredRunning : result.erroredQueued, 1);
      assert.equal(run.status, 'error');
      assert.deepEqual(d.enqueued, []);
      assert.deepEqual(d.events, [{ runId: run.id, type: 'run_status', data: { status: 'error' } }]);
    }
  });
}

test('an unrelated stall does not affect a newer claim or sweep the whole queue', async () => {
  const running = { id: 'r1', status: 'running', jobId: 'r1-boot-r1' };
  const d = makeDeps([running, { id: 'q1', status: 'queued' }]);
  await recoverCodexRunsAfterBoot({ ...d, env: enabled, stalledJob: { runId: 'r1', jobId: 'r1' } });
  assert.equal(running.status, 'running');
  assert.deepEqual(d.events, []);
  assert.deepEqual(d.enqueued, []);
});
