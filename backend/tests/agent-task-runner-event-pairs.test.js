'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { withTaskEnv, payload } = require('./helpers/agent-retry-runner.cjs');

const step = { actions: [{ tool: 'web_search', observation: { ok: true } }] };
const output = { finalAnswer: 'El atlas confirma el dato de prueba.', steps: [step], stoppedReason: 'finalized' };

test('the runner publishes three contiguous pairs and mirrors the complete visible sequence from queue to done', async () => {
  const taskId = 'pair-success';
  const pairs = [], sent = [];
  let started = 0;
  await withTaskEnv(taskId, async (_provider, args) => {
    started++;
    await args.onStepStart(step);
    await args.onStepDone(step);
    return output;
  }, async ({ runAgentTaskJob, taskStore }) => {
    const persistence = require('../src/services/agents/agent-task-persistence');
    const append = taskStore.appendTaskEvents;
    taskStore.appendTaskEvents = (...args) => {
      const result = append(...args);
      pairs.push(result.events.map(event => event.type));
      return result;
    };
    persistence.appendAgentTaskEvent = async (_, event) => sent.push([event.seq, event.type]);
    try {
      const request = payload(taskId);
      const first = runAgentTaskJob(request);
      assert.strictEqual(runAgentTaskJob(request), first);
      await first;
      const snapshot = taskStore.getTaskSnapshotForUser(taskId, request.user.id);
      assert.equal(started, 1);
      assert.deepEqual(pairs, [
        ['queue_status', 'document_policy'],
        ['step_done', 'step_start'],
        ['step_done', 'checkpoint'],
      ]);
      // The local attribution diagnostic is recorded before the runner
      // attaches its public event mirror. Do not copy it into progress.
      const sequence = snapshot.events.map(event => [event.seq, event.type]);
      assert.deepEqual(sequence[0], [1, 'attribution_summary']);
      assert.deepEqual(sequence.slice(1), sent);
      assert.deepEqual(sent.map(([seq]) => seq), sent.map((_, i) => i + 2));
      assert.equal(sent[0][1], 'queue_status');
      assert.equal(sent.at(-1)[1], 'done');
      assert.equal(snapshot.status, 'completed');
      assert.equal(snapshot.streamState.done, true);
    } finally { taskStore.appendTaskEvents = append; }
  });
});

for (const reason of ['cancelled', 'stale']) {
  test('a ' + reason + ' worker stops before tool dispatch and preserves the concurrent receipt', async () => {
    const taskId = 'pair-' + reason;
    let interleave;
    let tools = 0;
    await withTaskEnv(taskId, async (_provider, args) => {
      interleave();
      await args.onStepStart(step);
      tools++;
      await args.onStepDone(step);
      return output;
    }, async ({ runAgentTaskJob, taskStore }) => {
      const input = payload(taskId);
      const current = () => taskStore.getTaskSnapshotForUser(taskId, input.user.id);
      let receipt;
      interleave = () => {
        const snapshot = current();
        if (reason === 'cancelled') taskStore.markTaskStatus(snapshot, 'cancelled', {
          cancelRequestedAt: new Date().toISOString(),
          streamState: { ...snapshot.streamState, done: true, stoppedReason: 'aborted' },
        });
        else taskStore.writeTaskSnapshot({ ...snapshot, jobId: 'newer-job' });
        receipt = current();
      };
      const run = runAgentTaskJob(input);
      if (reason === 'cancelled') assert.equal((await run).status, 'cancelled');
      else await assert.rejects(run, { code: 'E_TASK_CONTEXT_CHANGED' });
      assert.ok(receipt);
      assert.equal(tools, 0);
      assert.deepEqual(current(), receipt);
    });
  });
}
