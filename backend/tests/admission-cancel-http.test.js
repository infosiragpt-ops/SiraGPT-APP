'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateHttpApp, turn } = require('./helpers/generate-http-app');

test('HTTP with full admission buckets stops only the requested chat and claims task cancellation once',
  { timeout: 25_000 }, async () => {
    const h = await generateHttpApp(undefined, { admission: { api: 2, expensive: 5 } });
    const tasks = require('../src/routes/agent-task').INTERNAL;
    const store = require('../src/services/agents/task-store');
    const gate = Promise.withResolvers();
    const started = Promise.withResolvers();
    const body = turn('bounded-stop');
    let chatSignal, response, follower, taskStops = 0, chatStops = 0;
    const create = (taskId, userId) => tasks.createTaskRecord({
      taskId, userId, chatId: 'chat-1', displayGoal: 'Tarea de prueba',
      controller: new AbortController(), streamState: tasks.initialAgentState(),
    });
    const own = create('own-task', 'owner');
    own.controller.signal.addEventListener('abort', () => { taskStops++; });
    const other = create('other-task', 'different');
    h.control.reply = async ({ signal, send, replace }) => {
      chatSignal = signal;
      signal.addEventListener('abort', () => { chatStops++; });
      send('Antes');
      // A correction replaces the earlier draft before the user stops.
      // The fixture deliberately resolves late despite its abort signal.
      // Replacements and deltas after that point must be ignored.
      send(' de prueba');
      replace('Inicio');
      started.resolve();
      await gate.promise;
      send(' final tardío');
      replace('Respuesta posterior');
      return 'Respuesta posterior';
    };
    try {
      response = await h.generate(body);
      assert.equal(response.status, 200);
      await started.promise;
      const get = async path => {
        const res = await h.api(path);
        await res.text();
        return res.status;
      };
      assert.equal(response.headers.get('ratelimit-limit'), '5');
      assert.equal(response.headers.get('ratelimit-remaining'), '4');
      for (let i = 0; i < 4; i++) assert.equal(await get('/api/agent/unused-fixture'), 404);
      assert.equal(await get('/api/agent/unused-fixture'), 429);
      // One ordinary task read leaves exactly one read for the chat. Both
      // must work when the generation bucket is already exhausted.
      assert.equal(await get('/api/agent/task/own-task'), 200);
      const cursor = response.headers.get('x-stream-cursor');
      assert.ok(cursor);
      follower = await h.replay(body.chatId, cursor);
      assert.equal(follower.status, 200);
      assert.equal(follower.headers.get('x-stream-replay'), 'get');
      assert.equal(follower.headers.get('x-stream-id'), response.headers.get('x-stream-id'));
      assert.equal(follower.headers.get('ratelimit-limit'), '2');
      assert.equal(follower.headers.get('ratelimit-remaining'), '0');
      const blocked = await h.replay(body.chatId, cursor);
      assert.equal(blocked.status, 429);
      assert.equal(blocked.headers.get('ratelimit-limit'), '2');
      assert.equal(await blocked.text(), 'Too many requests, please try again later.');
      assert.equal(await get('/api/agent/task/own-task'), 429);
      const wrong = await h.post('/api/ai/stop-stream', { streamId: body.streamId, chatId: 'other-chat' });
      assert.equal((await wrong.json()).stopped, false);
      assert.equal(chatSignal.aborted, false);
      const foreign = await h.post('/api/agent/task/other-task/cancel', {});
      assert.equal(foreign.status, 404);
      assert.equal(other.controller.signal.aborted, false);

      const acks = await Promise.all([1, 2].map(async () => {
        const res = await h.post('/api/agent/task/own-task/cancel', {});
        assert.equal(res.status, 200);
        return res.json();
      }));
      assert.deepEqual(acks.map(x => x.already).sort(), [false, true]);
      assert.equal(taskStops, 1);
      assert.equal(own.status, 'cancelled');
      assert.equal(chatSignal.aborted, false);
      const snapshot = store.getTaskSnapshotForUser(own.taskId, 'owner');
      assert.equal(snapshot.status, 'cancelled');
      assert.equal(snapshot.events.filter(e => e.code === 'E_CANCELLED').length, 1);
      assert.equal(other.controller.signal.aborted, false);

      const target = { streamId: body.streamId, chatId: body.chatId, scope: 'chat' };
      const stop = await h.post('/api/ai/stop-stream', target);
      assert.equal(stop.status, 200);
      assert.equal((await stop.json()).stopped, true);
      assert.equal(chatSignal.aborted, true);
      assert.equal((await h.post('/api/ai/stop-stream', target)).status, 429);
      assert.equal(chatStops, 1);
      gate.resolve();
      const output = await response.text();
      assert.doesNotMatch(output, /final tardío|Respuesta posterior/);
      assert.equal(output.split('data: [DONE]').length, 2);
      const resumed = await follower.text();
      assert.match(resumed, /Inicio/);
      assert.doesNotMatch(resumed, /Antes|final tardío|Respuesta posterior/);
      assert.equal(resumed.split('data: [DONE]').length, 2);
      assert.equal(resumed.split('turn_stopped').length, 2);
      assert.equal(h.counts.quota, 1);
      assert.equal(h.generations.length, 1);
      const persisted = h.db.rows.filter(row => row.role === 'ASSISTANT');
      assert.equal(persisted.length, 1);
      assert.equal(persisted[0].content, 'Inicio');
      assert.equal(persisted[0].metadata?.stoppedByUser, true);
    } finally {
      gate.resolve();
      if (response && !response.bodyUsed) await response.text();
      if (follower && !follower.bodyUsed) await follower.text();
      tasks.ACTIVE_AGENT_TASKS.clear();
      await h.close();
      assert.deepEqual(h.unexpected, []);
    }
  });
