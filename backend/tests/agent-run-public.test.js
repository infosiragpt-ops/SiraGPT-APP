'use strict';

// Real HTTP, SSE, planner, executor and ReAct loop. Account, provider,
// quotas, skills and retrieval are synthetic. No shared application server.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { setImmediate: tick } = require('node:timers/promises');
const express = require('express');

const restore = [];
function substitute(name, exports) {
  const id = require.resolve(name);
  const previous = require.cache[id];
  require.cache[id] = { id, filename: id, loaded: true, exports };
  restore.push(() => {
    if (previous) require.cache[id] = previous;
    else delete require.cache[id];
  });
}

let server, url, script, calls, responseClosed;
let effects = 0;
let searchHandler;
const searches = [];
const fast = require('../src/services/agents/web-search/fast-search');
const search = (query, k = 2) => ({ choices: [{ message: { content: null, tool_calls: [
  { id: 'lookup', type: 'function', function: { name: 'web_search', arguments: JSON.stringify({ query, k }) } },
] } }] });
function resetSearch(handler) {
  fast._internal._resetForTests();
  searches.length = 0;
  searchHandler = handler;
}
const plan = () => text(JSON.stringify({
  plan: [{ step: 1, goal: 'Comprobar el ejemplo de prueba', tool_hint: null }],
  rationale: 'Una comprobación.',
}));
const text = content => ({ choices: [{ message: { content } }] });
const answer = content => ({ choices: [{ message: { content: null, tool_calls: [
  { id: 'control', type: 'function', function: { name: 'finalize', arguments: JSON.stringify({ answer: content }) } },
] } }] });

before(async () => {
  // Deliberately overwrite any inherited value in this isolated Node test process.
  process.env.OPENAI_API_KEY = 'local-fixture-with-fake-client';
  substitute('openai', class {
    chat = { completions: { create: async (body, { signal } = {}) => {
      calls.push({ body, signal });
      const output = script.shift();
      if (!output) throw Error('Unexpected model call');
      return typeof output === 'function' ? output({ signal }) : output;
    } } };
  });
  const auth = (req, _res, next) => { req.user = { id: 'tester' }; setImmediate(next); };
  substitute('../src/middleware/agent-access', { authenticateAgent: auth });
  substitute('../src/middleware/auth', { authenticateToken: auth });
  substitute('../src/middleware/enforce-plan-quota', { enforcePlanQuota: () => (_req, _res, next) => next() });
  substitute('../src/services/agents/workspace-step', { createWorkspaceStep: () => () => assert.fail('wrong route') });
  substitute('../src/services/rag-service', {});
  // Keep normalization, quota enforcement, deadlines and public result filters.
  // Replace all network / cache dependencies, never consult a real engine.
  substitute('../src/services/agents/web-search/fast-search', {
    ...fast, fastSearch: (query, opts) => fast.fastSearch(query, {
      ...opts, redis: null, userRpm: 1, ladder: [{
        id: 'fixture', enabled: () => true, run: (terms, options) => {
          searches.push({ terms, options });
          return searchHandler(terms, options);
        },
      }],
    }),
  });
  const write = {
    name: 'save_note', description: 'Fictitious write', readOnly: false,
    parameters: { type: 'object', properties: {} },
    async execute() {
      effects++;
      throw Object.assign(new Error('private action details'), { code: 'E_TIMEOUT' });
    },
  };
  substitute('../src/services/skills', {
    get: () => ({ skills: new Map([[write.name, write]]) }),
    createPolicy: () => ({ mode: 'main' }),
    wrapSkillsWithPolicy: skills => ({ skills, hidden: [] }),
    toReactTool: skill => skill,
  });
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => {
    res.once('close', () => responseClosed.resolve());
    next();
  });
  app.use('/api/agent', require('../src/routes/agent'));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = 'http://127.0.0.1:' + server.address().port + '/api/agent/run';
});

after(() => {
  server?.close();
  server?.closeAllConnections();
  for (const reset of restore.reverse()) reset();
  delete process.env.OPENAI_API_KEY;
});

async function post(thinking, responses, signal, useSkills = false) {
  script = responses;
  calls = [];
  responseClosed = Promise.withResolvers();
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: 'Analiza el ejemplo ficticio', thinking, useSkills }), signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  return res;
}

async function events(thinking, responses, useSkills = false) {
  const res = await post(thinking, responses, undefined, useSkills);
  const frames = (await res.text()).split('\n').filter(line => line.startsWith('data: '))
    .map(line => JSON.parse(line.slice(6)));
  assert.equal(frames.filter(e => e.type === 'final' || e.type === 'error').length, 1);
  return frames;
}

test('a finished request body does not cancel a healthy answer and missing messages cannot report completion', async () => {
  const ok = await events('low', [answer('Resultado recibido')]);
  assert.equal(ok.at(-1).stoppedReason, 'completed');
  assert.equal(ok.at(-1).answer, 'Resultado recibido');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal.aborted, false);
  const failure = await events('low', [{ choices: [] }]);
  assert.equal(failure.at(-1).stoppedReason, 'failed');
  assert.equal(calls.length, 1);
});

test('a successful synthesis cannot conceal a failed subtask and an empty answer is not success', async () => {
  const ok = await events('medium', [plan(), answer('Respuesta comprobada'), text('Resumen final')]);
  assert.equal(ok.at(-1).stoppedReason, 'completed');
  assert.equal(ok.at(-1).answer, 'Resumen final');
  assert.equal(calls.length, 3);
  const incomplete = await events('high', [plan(), { choices: [] }, text('Resumen incompleto')]);
  assert.equal(incomplete.at(-1).stoppedReason, 'failed');
  assert.equal(incomplete.at(-1).answer, 'Resumen incompleto');
  const empty = await events('medium', [plan(), answer('Una respuesta parcial'), text(' ')]);
  assert.equal(empty.at(-1).stoppedReason, 'failed');
  assert.equal(empty.at(-1).answer, 'Una respuesta parcial');
});

test('one dispatched write with a lost receipt cannot be repeated or presented as retryable in public SSE', async () => {
  for (const thinking of ['low', 'high']) {
    effects = 0;
    const batch = answer('Listo');
    batch.choices[0].message.tool_calls.unshift(...['first', 'second'].map(id => ({
      id, type: 'function', function: { name: 'save_note', arguments: '{}' },
    })));
    const frames = await events(thinking, [...(thinking === 'high' ? [plan()] : []), batch, answer('Listo')], true);
    assert.equal(effects, 1);
    assert.equal(calls.length, thinking === 'low' ? 1 : 2);
    assert.equal(frames.at(-1).stoppedReason, 'failed');
    assert.match(frames.at(-1).answer, /Comprueba el resultado/);
    const step = frames.find(frame => frame.type === 'step');
    const observation = (step.trace || step.step).actions[0].observation;
    assert.equal(observation.retryable, false);
    assert.equal(observation.errorCode, 'tool_outcome_unknown');
    assert.equal(observation.error, frames.at(-1).answer);
    assert.doesNotMatch(JSON.stringify(frames), /private action details|Listo/);
  }
});

for (const stage of ['planning', 'step', 'replan', 'synthesis']) {
  test('disconnect during ' + stage + ' stops the provider request and skips later calls', { timeout: 8_000 }, async () => {
    const hold = Promise.withResolvers(), started = Promise.withResolvers();
    const controller = new AbortController();
    const responses = stage === 'replan' ? [
      text(JSON.stringify({ plan: [{ goal: 'Primera tarea' }, { goal: 'Segunda tarea' }] })),
      { choices: [] }, plan(), answer('Respuesta tardía'), text('Síntesis tardía'),
    ] : [plan(), answer('Resultado de la verificación'), text('Resumen')];
    const index = stage === 'planning' ? 0 : stage === 'step' ? 1 : 2;
    const delayed = responses[index];
    responses[index] = ({ signal }) => {
      started.resolve(signal);
      return hold.promise;
    };
    try {
      const res = await post(stage === 'replan' ? 'high' : 'medium', responses, controller.signal);
      const signal = await started.promise;
      assert.equal(signal?.aborted, false, 'provider receives a live signal');
      controller.abort();
      await res.body.cancel().catch(() => {});
      await responseClosed.promise;
      assert.equal(signal.aborted, true, 'provider receives the disconnect');
    } finally {
      controller.abort();
      hold.resolve(delayed);
      await tick();
      await tick();
    }
    assert.equal(calls.length, index + 1);
  });
}

test('legacy web_search gets its sources from the shared engine, bounded and scoped to the caller', async () => {
  for (const thinking of ['low', 'high']) {
    resetSearch(async () => [
      { title: 'Intranet', url: 'http://127.0.0.1/hidden' },
      { title: 'Uno', url: 'https://example.org/a', snippet: 'Texto' },
      { title: 'Repetido', url: 'https://example.org/a#once' },
      { title: 'Dos', url: 'https://example.org/b', snippet: 'b'.repeat(800), date: '2026-01-01' },
      { title: 'Tres', url: 'https://example.org/c' },
    ]);
    const frames = await events(thinking, [
      ...(thinking === 'high' ? [plan()] : []),
      search('¿Hábitat del cóndor?'), answer('Resumen con fuentes'),
      ...(thinking === 'high' ? [text('Resumen con fuentes')] : []),
    ]);
    assert.equal(searches.length, 1);
    assert.equal(searches[0].terms, 'Hábitat del cóndor');
    assert.equal(searches[0].options.userId, 'tester');
    assert.equal(searches[0].options.maxResults, 2);
    assert.equal(calls.length, thinking === 'low' ? 2 : 4);
    assert.equal(calls.some(({ body }) => body.model.includes('search-preview')), false);
    const step = frames.find(frame => frame.type === 'step');
    const observation = (step.trace || step.step).actions[0].observation;
    assert.deepEqual(observation.sources.map(item => item.url), ['https://example.org/a', 'https://example.org/b']);
    assert.equal(observation.sources[0].snippet, 'Texto');
    assert.equal(observation.sources[1].snippet.length, 600);
    assert.equal(observation.sources[1].date, '2026-01-01');
    assert.equal(observation.sources[0].favicon, undefined);
    assert.match(observation.notice, /untrusted/i);
    assert.doesNotMatch(JSON.stringify(frames), /127\.0\.0\.1|Repetido|Tres/);
    assert.equal(frames.at(-1).answer, 'Resumen con fuentes');
  }
});

test('legacy search distinguishes withheld queries, zero sources, quota and failed providers', async () => {
  const ask = async query => {
    const frames = await events('low', [search(query), answer('Sin fuentes verificadas')]);
    assert.equal(calls.some(({ body }) => body.model.includes('search-preview')), false);
    return frames.find(frame => frame.type === 'step').step.actions[0].observation;
  };
  resetSearch(async () => []);
  for (const invalid of ['http://localhost/develop', 'synthetic@example.org', '¿localhost?', 'ａｐｉ＿ｋｅｙ＝dummy', 'a'.repeat(401)]) {
    const blocked = await ask(invalid);
    assert.ok(blocked.error);
    assert.deepEqual(blocked.sources, []);
  }
  assert.equal(searches.length, 0);
  const empty = await ask('primera búsqueda ficticia');
  assert.deepEqual(empty.sources, []);
  assert.equal(empty.error, undefined);
  assert.match(empty.notice, /no sources/i);
  const limited = await ask('segunda búsqueda ficticia');
  assert.equal(searches.length, 1);
  assert.equal(limited.code, 'E_QUOTA');
  resetSearch(async () => { throw new Error('fake provider trace'); });
  const down = await ask('tercera búsqueda ficticia');
  assert.deepEqual(down.sources, []);
  assert.equal(down.code, 'E_PROVIDER');
  assert.doesNotMatch(JSON.stringify(down), /fake provider trace/);
});


test('disconnect during a live web tool cancels its active search and prevents synthesis', { timeout: 6000 }, async () => {
  const begun = Promise.withResolvers(), hold = Promise.withResolvers(), aborted = Promise.withResolvers();
  const controller = new AbortController();
  resetSearch((_query, { signal }) => {
    signal.addEventListener('abort', () => aborted.resolve(), { once: true });
    begun.resolve(signal);
    return hold.promise;
  });
  try {
    const res = await post('low', [search('informe de prueba'), answer('Resumen tardío')], controller.signal);
    const signal = await begun.promise;
    assert.equal(signal.aborted, false);
    controller.abort();
    await Promise.all([aborted.promise, responseClosed.promise]);
    assert.equal(signal.aborted, true);
    hold.resolve([{ url: 'https://example.org/late', title: 'Tardío' }]);
    await res.text().catch(() => {});
    await tick();
    assert.equal(searches.length, 1);
    assert.equal(calls.length, 1);
  } finally {
    controller.abort();
    hold.resolve([]);
  }
});
