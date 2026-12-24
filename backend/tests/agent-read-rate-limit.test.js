'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createApp, mountLimits } = require('./helpers/limiter-app');
const policy = require('../src/middleware/rate-limit-policy');

const taskId = '63bf271e-7620-4635-9708-ffabc1a9fd17';
const artifactId = 'ab12cd34';
const reads = [
  `/api/agent/task/${taskId}/events?after=10`,
  `/api/agent/task/${taskId}`,
  '/api/agent/artifacts?limit=20',
  `/api/agent/artifact/${artifactId}?name=Prueba-PDF.pdf`,
  '/api/agent/task-launch?kind=task&chatId=chat-1',
  '/api/agent/task-launch/?kind=document-cycle&chatId=chat-2',
];

test('many task polls and artifact reads do not spend generation admission', async () => {
  const client = createApp();
  for (let n = 0; n < 200; n += 1) {
    const response = await client.get(reads[n % reads.length]);
    assert.equal(response.status, 200, `read ${n + 1} must remain available`);
    assert.equal(response.headers['ratelimit-limit'], '3000');
    assert.equal(response.headers['ratelimit-remaining'], String(2999 - n));
  }
  for (let n = 0; n < 2; n += 1) {
    const response = await client.post('/api/agent/task');
    assert.equal(response.status, 200);
    assert.equal(response.headers['ratelimit-limit'], '2');
    assert.equal(response.headers['ratelimit-remaining'], String(1 - n));
  }
  const blocked = await client.post('/api/agent/task');
  assert.equal(blocked.status, 429);
  assert.equal(blocked.text, 'Too many expensive operations, please slow down.');
  assert.ok(Number(blocked.headers['retry-after']) > 0);
  assert.equal((await client.get(reads[0])).status, 200, 'generation exhaustion does not block recovery');
});

test('known reads remain bounded by the general API quota including HEAD', async () => {
  const client = createApp({ api: 3 });
  assert.equal((await client.get(reads[0])).status, 200);
  assert.equal((await client.head(reads[3])).status, 200);
  assert.equal((await client.get(reads[2])).status, 200);
  const blocked = await client.get(reads[1]);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.text, 'Too many requests, please try again later.');
  assert.equal(blocked.headers['ratelimit-limit'], '3');
  assert.equal((await client.post('/api/agent/task')).status, 200);
});

test('preview conversion and unknown GET routes still spend the expensive quota', async () => {
  const client = createApp();
  const preview = await client.get(`/api/agent/artifact/${artifactId}/preview.pdf?name=test.pptx`);
  assert.equal(preview.status, 200);
  assert.equal(preview.headers['ratelimit-limit'], '2');
  assert.equal(preview.headers['ratelimit-remaining'], '1');
  assert.equal((await client.get('/api/agent/unknown-operation')).status, 200);
  assert.equal((await client.post('/api/agent/task')).status, 429);
  assert.equal((await client.get(reads[3])).status, 200);
});

test('only exact known GET/HEAD routes can use the read quota', () => {
  for (const url of reads) {
    assert.equal(policy.isAgentTaskReadRequest({ method: 'GET', originalUrl: url }), true, url);
    assert.equal(policy.isAgentTaskReadRequest({ method: 'HEAD', originalUrl: url }), true, url);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      assert.equal(policy.isAgentTaskReadRequest({ method, originalUrl: url }), false, `${method} ${url}`);
    }
  }
  for (const url of [
    '/api/agent/task',
    '/api/agent/tasks',
    '/api/agent/task-launch/extra',
    '/api/agent/task-launches',
    '/api/agent/task-launch%2Fretry',
    '/api/agent/artifacts/create',
    `/api/agent/task/${taskId}/retry`,
    `/api/agent/task/${taskId}/events/extra`,
    `/api/agent/artifact/${artifactId}/preview.pdf`,
    `/api/agent/artifact/${artifactId}%2fpreview.pdf`,
    '/api/agent/artifact/invalid-id',
    `/api/agent-runs/task/${taskId}`,
    `/api/rag/task/${taskId}`,
  ]) {
    assert.equal(policy.isAgentTaskReadRequest({ method: 'GET', originalUrl: url }), false, url);
  }
  assert.equal(policy.isAgentTaskReadRequest({ method: 'GET', originalUrl: `${reads[1]}/` }), true);
  assert.equal(policy.isAgentTaskReadRequest({}), false);
  assert.equal(policy.isAgentTaskReadRequest(null), false);
});

test('a lost first acknowledgement can be checked after the last generation, within the owner’s read limit', async t => {
  // Real admission, Express routes, disk receipts and event snapshots.
  // Authentication, the account lookup and the worker are synthetic.
  const request = require('supertest');
  const limits = require('express').Router();
  mountLimits(limits, { expensive: 1, api: 3, keyGenerator: req => req.get('x-test-actor') });
  const { createLaunchFixture } = require('./helpers/agent-launch.cjs');
  const { app, executions, close } = createLaunchFixture({ beforeRoute: limits });
  t.after(close);
  const { computeBodyHash } = require('../src/middleware/idempotency');
  const client = request(app);
  const idempotencyKey = 'chat-send-receipt';
  const payload = { goal: 'Analiza la tabla de ejemplo', files: ['file-demo'], chatId: 'alice-1', permission: 'default' };
  const submit = owner => client.post('/api/agent/task').set('x-test-actor', owner)
    .send({ ...payload, chatId: owner + '-1', idempotencyKey });
  const receipt = owner => client.get('/api/agent/task-launch').set('x-test-actor', owner).query({
    kind: 'task', chatId: payload.chatId, keyHash: computeBodyHash(idempotencyKey), requestHash: computeBodyHash(payload),
  });

  assert.equal((await submit('alice')).status, 200);
  assert.equal(executions.length, 1);
  const lookup = await receipt('alice');
  assert.equal(lookup.status, 200);
  assert.equal(lookup.body.taskId, executions[0]);
  assert.equal(lookup.headers['ratelimit-limit'], '3');
  const task = '/api/agent/task/' + lookup.body.taskId;
  assert.equal((await client.get(task + '/events').set('x-test-actor', 'alice')).status, 200);
  assert.equal((await receipt('alice')).status, 200);
  const exhausted = await receipt('alice');
  assert.equal(exhausted.status, 429);
  assert.equal(exhausted.headers['ratelimit-limit'], '3');
  assert.equal((await client.post(task + '/retry').set('x-test-actor', 'alice')).status, 429);
  assert.equal((await client.post(task + '/cancel').set('x-test-actor', 'alice')).status, 200);
  assert.equal(executions.length, 1);

  const foreign = await receipt('bob');
  assert.equal(foreign.status, 404);
  assert.equal(foreign.body.taskId, undefined);
  assert.equal((await submit('bob')).status, 200);
  assert.equal(new Set(executions).size, 2);
});

const controls = [
  '/api/ai/stop-stream',
  `/api/agent/task/${taskId}/cancel`,
  '/api/chats/chat1/run/task1/cancel',
  '/api/codex/runs/run-1/cancel',
  '/api/codex/runs/run-1/cancel-family',
  '/api/codex/projects/project_1/swarms/swarm-1/cancel',
  '/api/codex/projects/proj-1/preview/stop',
  '/api/agentes-coding/sessions/session1/harness/run1/cancel',
  '/api/opencode/session/id1/abort',
  '/api/opencode/run/stop',
  '/api/code-runner/run1/stop',
  '/api/goals/goal1/cancel',
  '/api/computer-use/stop',
  '/api/docs/jobs/job-7/cancel?from=chat',
];

test('a busy chat can stop a run after both generation and polling hit admission limits', async () => {
  const client = createApp({ expensive: 2, api: 1 });
  for (let n = 0; n < 2; n++) assert.equal((await client.post('/api/agent/task')).status, 200);
  assert.equal((await client.post('/api/agent/task')).status, 429);
  assert.equal((await client.get(reads[0])).status, 200);
  assert.equal((await client.get(reads[1])).status, 429);
  const task = await client.post(controls[1]);
  assert.equal(task.status, 200, 'cancel reaches the handler despite a full generation bucket');
  assert.equal(task.headers['ratelimit-remaining'], '1');
  const chat = await client.post(controls[0]);
  assert.equal(chat.status, 200, 'stop reaches the handler despite a full API bucket');
  assert.equal(chat.headers['ratelimit-remaining'], '0');
  const blocked = await client.post(controls[2]);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.text, 'Too many run control requests, please slow down.');
  assert.ok(Number(blocked.headers['retry-after']) > 0);
});

test('stop requests use one bounded allowance without consuming a generation or poll', async () => {
  const client = createApp({ expensive: controls.length, api: 1 });
  for (const [i, route] of controls.entries()) {
    const response = await client.post(route + '/?source=workspace');
    assert.equal(response.status, 200, route);
    assert.equal(Number(response.headers['ratelimit-remaining']), controls.length - i - 1, route);
  }
  assert.equal((await client.post(controls[0])).status, 429);
  const create = await client.post('/api/agent/task');
  assert.equal(create.headers['ratelimit-remaining'], String(controls.length - 1));
  assert.equal((await client.get(reads[1])).status, 200);
});

test('each expensive mount spends one admission, and similarly named services retain their general quota', async () => {
  const client = createApp({ expensive: 10, api: 2 });
  const paths = [
    '/api/agent/workspace-step', '/api/doc/generate', '/api/document-ai/export', '/api/rag/index',
    '/api/docs/jobs', '/api/doc-agent/run', '/api/ai/generate', '/api/research-agent/search',
    '/api/scientific-search/search', '/api/search/reader',
  ];
  for (const [i, route] of paths.entries()) {
    const response = await client.post(route);
    assert.equal(response.status, 200, route);
    assert.equal(Number(response.headers['ratelimit-remaining']), paths.length - i - 1, route);
  }
  assert.equal((await client.post('/api/agent/task')).status, 429);
  assert.equal((await client.get('/api/agent-runs')).headers['ratelimit-remaining'], '1');
  assert.equal((await client.get('/api/agentes-coding/sessions')).headers['ratelimit-remaining'], '0');
  assert.equal((await client.get('/api/agent-runs')).status, 429);
});

test('the chat stop button remains usable after the last API read succeeds', async () => {
  const client = createApp({ expensive: 2, api: 1 });
  assert.equal((await client.get('/api/chats')).status, 200);
  assert.equal((await client.get('/api/chats')).status, 429);
  assert.equal((await client.post('/api/ai/stop-stream')).status, 200);
});

test('only exact run termination POSTs use the control bucket', async () => {
  const { isRunControlRequest } = policy;
  for (const originalUrl of controls) {
    assert.equal(isRunControlRequest({ originalUrl, method: 'POST' }), true, originalUrl);
    for (const method of ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      assert.equal(isRunControlRequest({ originalUrl, method }), false, originalUrl);
    }
  }
  for (const originalUrl of [
    '/api/ai/generate?next=/api/ai/stop-stream', '/api/agent/permission', '/api/agent/task/id/cancel/preview',
    '/api/agent/task/id/cancel-all', '/api/agent/task/abc/retry', '/api/agent/task//cancel', '/api/agent/task/one/two/cancel',
    '/api/agent/task/id%2Fmore/cancel', '/api/agent/task/' + 'a'.repeat(201) + '/cancel', '/api/codex/runs/a/resume',
    '/api/payments/subscription/cancel', '/api/apps/stop', '/api/ai/stop-streams', '/api/agent-runs/id/cancel',
    '/api/goals/run/cancelled', null, {}, 55,
  ]) assert.equal(isRunControlRequest({ originalUrl, method: 'POST' }), false, String(originalUrl));

  const client = createApp({ api: 1, expensive: 1 });
  assert.equal((await client.post('/api/agent/task/id/cancel/preview')).status, 200);
  assert.equal((await client.post('/api/agent/task')).status, 429);
  assert.equal((await client.get('/api/ai/stop-stream')).status, 200);
  assert.equal((await client.get('/api/chats')).status, 429);
  assert.equal((await client.post('/api/ai/stop-stream')).status, 200);
});

test('two memory keys have independent per-user admission for stopping and creating tasks', async () => {
  const client = createApp({ expensive: 1, keyGenerator: req => req.get('x-test-key') });
  for (const route of [controls[1], '/api/agent/task']) {
    for (const key of ['one', 'two']) {
      assert.equal((await client.post(route).set('x-test-key', key)).status, 200);
      assert.equal((await client.post(route).set('x-test-key', key)).status, 429);
    }
  }
});

const documentReads = [
  '/api/doc/receipt?chatId=chat-1&key=doc-1',
  '/api/docs/jobs/capabilities?model=example',
  '/api/docs/jobs/by-key/word%3Aedit_4.1',
  '/api/docs/jobs/by-key/owner:key',
  '/api/docs/jobs/job-7',
  '/api/docs/jobs/job-7/events?cursor=11',
  '/api/docs/jobs/job-7/artifacts/edited_2?download=1',
  '/api/docs/jobs/job-7/artifacts/edited_2/download',
];

test('the last admitted document can still be recovered, downloaded or stopped', async () => {
  const client = createApp({ expensive: 1, api: documentReads.length });
  assert.equal((await client.post('/api/docs/jobs')).status, 200);
  assert.equal((await client.post('/api/doc/generate')).status, 429);
  for (const [i, url] of documentReads.entries()) {
    const response = await client.get(url);
    assert.equal(response.status, 200, url);
    assert.equal(Number(response.headers['ratelimit-remaining']), documentReads.length - i - 1, url);
  }
  assert.equal((await client.get(documentReads[0])).status, 429);
  assert.equal((await client.post('/api/docs/jobs/job-7/cancel')).status, 200);
  assert.equal((await client.post('/api/docs/jobs/job-7/cancel')).status, 429);
});

test('only known document receipt and job reads share the general request allowance', async () => {
  const client = createApp({ expensive: 1, api: 20 });
  assert.equal((await client.post('/api/doc/generate')).status, 200);
  for (const url of documentReads) {
    assert.equal((await client.head(url)).status, 200, url);
    assert.equal((await client.post(url)).status, 429, url);
  }
  for (const url of [
    '/api/docs/jobs', '/api/doc/generate?url=/api/doc/receipt', '/api/doc/receipts', '/api/doc/receipt/again',
    '/api/docs/jobs/job-7/retry', '/api/docs/jobs/job-7/artifacts/new/render',
    '/api/docs/jobs/by-key/a%2Fb', '/api/docs/jobs/by-key/' + 'a'.repeat(201),
    '/api/docs/jobs/job%2F7/events', '/api/docs/jobs/' + 'x'.repeat(129) + '/events',
  ]) assert.equal((await client.get(url)).status, 429, url);
  assert.equal((await client.delete('/api/docs/jobs/job-7')).status, 429);
  assert.equal((await client.post('/api/docs/jobs/job-7/cancel-all')).status, 429);
  assert.equal((await client.post('/api/docs/jobs/job-7/cancel/extra')).status, 429);
  assert.equal((await client.post('/api/docs/jobs/' + 'x'.repeat(129) + '/cancel')).status, 429);
});

test('the editor starts under the generation cap while receipts stay in the read lane', async () => {
  const client = createApp({ expensive: 2, api: 5 });
  const start = await client.post('/api/ai/document-edit');
  assert.equal(start.status, 200);
  assert.equal(start.headers['ratelimit-limit'], '2');
  assert.equal(start.headers['ratelimit-remaining'], '1');
  assert.equal((await client.post('/api/ai/generate')).status, 200);
  assert.equal((await client.post('/api/ai/document-edit')).status, 429);
  assert.equal((await client.get('/api/chats/chat-1/document-edit/receipt')).status, 200);
  assert.equal((await client.get('/api/doc/receipt')).status, 200);
  assert.equal((await client.post('/api/ai/stop-stream')).status, 200);
});

test('only the exact GET replay route spends one API read instead of a generation admission', async () => {
  const url = '/api/ai/generate/replay?chatId=chat-1';
  assert.equal(policy.isGenerateReplayRead({ method: 'GET', originalUrl: url }), true);
  assert.equal(policy.isGenerateReplayRead({ method: 'GET', originalUrl: '/API/ai/generate/replay/' }), true);
  assert.equal(policy.isGenerateReplayRead(null), false);
  const client = createApp({ expensive: 1, api: 1 });
  const admitted = await client.get(url);
  assert.equal(admitted.status, 200);
  assert.equal(admitted.headers['ratelimit-remaining'], '0');
  const blocked = await client.get(url);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.text, 'Too many requests, please try again later.');
  assert.equal((await client.post('/api/ai/generate')).status, 200);
  const legacy = await client.post('/api/ai/generate').set('Last-Event-ID', 'fixture:1');
  assert.equal(legacy.status, 429);
  assert.equal(legacy.text, 'Too many expensive operations, please slow down.');

  const paths = createApp({ expensive: 1, api: 1 });
  assert.equal((await paths.post('/api/ai/generate')).status, 200);
  for (const method of ['head', 'post', 'put', 'delete']) {
    assert.equal((await paths[method](url)).status, 429, method);
  }
  for (const path of ['/api/ai/generate', '/api/ai/generate/replay/extra',
    '/api/ai/generate/replay-more', '/api/ai/generate/other?path=/api/ai/generate/replay']) {
    assert.equal((await paths.get(path)).status, 429, path);
  }
  assert.equal((await paths.get(url)).status, 200);
});
