'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { runAgentLoop } = require('../src/services/agent-runner/loop');
const { createScriptedClient } = require('../src/services/agent-runner/evals/scripted-llm');
const { BASE_TOOL_DEFINITIONS, OFFICE_TOOL_DEFINITIONS, WEB_TOOL_DEFINITIONS } = require('../src/services/agent-runner/tools');
const { makeWebToolExecutors, UNTRUSTED_BEGIN, UNTRUSTED_END } = require('../src/services/agent-runner/browser');

const tools = [...BASE_TOOL_DEFINITIONS, ...OFFICE_TOOL_DEFINITIONS, ...WEB_TOOL_DEFINITIONS];
const query = 'Observatorio de ejemplo';
const search = (args = {}) => ({ name: 'web_search', args: { query, ...args } });
const page = (args = {}) => ({ name: 'web_fetch', args: { url: 'https://docs.example.org/abril', ...args } });
const inspect = { name: 'inspect_document', args: { path: 'uploads/lectura.docx', query: 'Resumen' } };
const result = title => ({ provider: 'fixture', results: [{ title, url: page().args.url, snippet: 'Resumen de abril' }] });

// Only the model, local reads and external transports are doubles. Capture
// the observations on the *next* request, separately from any progress UI.
function play(actions, executors, options = {}) {
  const script = actions.map(call => ({ toolCalls: [call].flat() }));
  const client = createScriptedClient([...script, { content: 'Fin de prueba' }]);
  const send = client.chat.completions.create;
  const events = [], observations = [], replies = [];
  client.chat.completions.create = async payload => {
    const previous = payload.messages.findLast(m => m.role === 'tool');
    if (previous) observations.push(previous.content);
    replies.push(payload.messages.filter(m => m.role === 'tool').map(m => [m.tool_call_id, m.content]));
    return { ...await send(payload), usage: { prompt_tokens: 8, completion_tokens: 3 } };
  };
  const calls = actions.flat();
  const declared = tools.filter(t => calls.some(a => a.name === t.function.name));
  for (const action of calls) assert.ok(declared.some(t => t.function.name === action.name));
  const promise = runAgentLoop({
    messages: [{ role: 'user', content: 'Revisa las lecturas de abril.' }],
    model: 'synthetic-test', client, tools: declared, executors, maxIterations: 8,
    onEvent: e => events.push(e), ...options,
  });
  return { promise, events, observations, replies, calls: client.calls };
}

function checkCut(log, out) {
  assert.equal(out.stoppedReason, 'loop_fingerprint_cut');
  assert.equal(log.calls.length, 3);
  assert.equal(out.usage.totalTokens, 33);
  assert.equal(log.events.filter(e => e.type === 'error' && e.code === out.stoppedReason && !e.retryable).length, 1);
  assert.equal(log.events.filter(e => e.type === 'final').length, 0);
  assert.equal(out.steps.length, 2);
}

test('identical searches replay the actual source only within the same turn and stop on the third request', async () => {
  const terms = [];
  const web = makeWebToolExecutors({ search: async q => result('Fuente ' + terms.push(q)) });
  const first = search({ site: 'docs.example.org', max_results: 2 });
  const reordered = { name: 'web_search', args: { max_results: 2, query, site: 'docs.example.org' } };
  for (const [index, chatId] of ['chat-a', 'chat-b', 'chat-a'].entries()) {
    const log = play([first, reordered, first], web, { userId: 'owner', chatId });
    const out = await log.promise;
    checkCut(log, out);
    assert.equal(terms.length, index + 1);
    const [original, replay] = log.observations;
    assert.ok(original.includes(UNTRUSTED_BEGIN) && original.includes(UNTRUSTED_END));
    assert.ok(original.includes('Fuente ' + (index + 1)));
    assert.equal(replay, original);
  }
});

test('a failed search cannot become success or evade the error budget when requested again', async () => {
  let attempts = 0;
  const web = makeWebToolExecutors({ search: async () => { attempts++; throw Error('offline'); } });
  const log = play([search(), search(), search()], web, { errorBudgetMax: 2 });
  const out = await log.promise;
  assert.equal(attempts, 1);
  assert.deepEqual(out.steps.map(s => s.ok), [false, false]);
  assert.equal(out.stoppedReason, 'error_budget');
  assert.equal(log.calls.length, 2);
  assert.deepEqual(log.events.filter(e => e.type === 'tool_result').map(e => e.preview),
    ['ERROR: web_search failed', 'ERROR: web_search failed']);
});

test('search results and errors respect query, site, freshness and result count', async () => {
  const seen = [];
  const web = makeWebToolExecutors({ search: async (term, opts) => {
    seen.push([term, opts.domains, opts.freshness, opts.maxResults]);
    return seen.length === 1 ? { results: [], attempts: [{ ok: false }] } : result('Dato ' + seen.length);
  } });
  const site = 'docs.example.org';
  const log = play([search(), search(), search({ site }), search({ site, freshness: 'day' }),
    search({ site, freshness: 'month' }), search({ site, freshness: 'month', max_results: 2 }),
    search({ query: 'Abril' })], web);
  const out = await log.promise;
  assert.equal(out.stoppedReason, 'final');
  assert.deepEqual(seen, [[query, [], undefined, 5], [query, [site], undefined, 5], [query, [site], 'day', 5],
    [query, [site], 'month', 5], [query, [site], 'month', 2], ['Abril', [], undefined, 5]]);
  assert.deepEqual(log.observations.slice(0, 2), ['ERROR: web_search unavailable', 'ERROR: web_search unavailable']);
  for (const i of [2, 3, 4, 5, 6]) assert.ok(log.observations[i].includes('Dato ' + i));
});

test('a second page read preserves HTTP failure, and a different text cap obtains its own evidence', async () => {
  let requests = 0;
  const web = makeWebToolExecutors({
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    fetch: async () => ({
      status: ++requests === 1 ? 503 : 200,
      headers: { get: () => 'text/html' }, body: null,
      text: async () => '<article><p>' + 'Lectura '.repeat(95) + 'Dato final.</p></article>',
    }),
  });
  const narrow = page({ max_chars: 500 }), wide = page({ max_chars: 1000 });
  const log = play([narrow, narrow, wide, wide], web);
  const out = await log.promise;
  assert.equal(requests, 2);
  assert.deepEqual(out.steps.map(s => s.ok), [false, false, true, true]);
  assert.match(log.observations[0], /^ERROR: web_fetch HTTP 503/);
  assert.equal(log.observations[1], log.observations[0]);
  assert.match(log.observations[2], /Dato final/);
  assert.equal(log.observations[3], log.observations[2]);
});

test('a live browser observation is read again and is never replaced by the web cache', async () => {
  let attempts = 0;
  const web = makeWebToolExecutors({ browserAct: async () => ++attempts === 1 ? 'ERROR: sin página' : 'Página dos' });
  const snap = { name: 'browser_act', args: { action: 'snapshot' } };
  const log = play([snap, snap, snap], web);
  const out = await log.promise;
  checkCut(log, out);
  assert.equal(attempts, 2);
  assert.deepEqual(log.observations, ['ERROR: sin página', 'Página dos']);
});

for (const action of [inspect, { name: 'read_file', args: { path: 'uploads/notas.txt' } }]) {
  test(action.name + ' reads again after failure and refuses the third identical request', async () => {
    let reads = 0;
    const log = play([action, action, action], { [action.name]: async () => ++reads === 1 ? 'ERROR: pendiente' : 'Abril' });
    const out = await log.promise;
    checkCut(log, out);
    assert.equal(reads, 2);
    assert.deepEqual(out.steps.map(s => s.ok), [false, true]);
    assert.deepEqual(log.observations, ['ERROR: pendiente', 'Abril']);
  });
}

test('an expired inspection cannot overwrite a fresh second read or bypass the turn allowance', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const started = Promise.withResolvers(), reply = Promise.withResolvers();
  let reads = 0;
  const log = play([inspect, inspect, inspect], {
    inspect_document: async (_, { signal }) => {
      if (++reads > 1) return 'Segunda lectura';
      started.resolve(signal);
      return reply.promise;
    },
  }, { toolTimeoutOverrides: { inspect_document: 35 }, tokenBudget: 32 });
  try {
    const signal = await Promise.race([started.promise, log.promise]);
    t.mock.timers.tick(35);
    const out = await log.promise;
    assert.equal(signal.aborted, true);
    assert.equal(out.stoppedReason, 'token_budget');
    assert.equal(log.calls.length, 3);
    assert.match(log.observations[0], /^ERROR: tool_timeout/);
    assert.equal(log.observations[1], 'Segunda lectura');
  } finally {
    reply.resolve('Resultado obsoleto');
    await nextTurn();
  }
  assert.equal(reads, 2);
  assert.deepEqual(log.events.filter(e => e.type === 'tool_result').map(e => e.ok), [false, true]);
});

test('Stop cancels a pending search before any duplicate, late response or false success', async () => {
  const controller = new AbortController();
  const started = Promise.withResolvers(), reply = Promise.withResolvers();
  let requests = 0;
  const web = makeWebToolExecutors({ search: async (_, { signal }) => {
    requests++;
    started.resolve(signal);
    return reply.promise;
  } });
  const log = play([search(), search()], web, { signal: controller.signal });
  try {
    const signal = await Promise.race([started.promise, log.promise]);
    controller.abort();
    await assert.rejects(log.promise, { name: 'AbortError' });
    assert.equal(signal.aborted, true);
  } finally {
    reply.resolve(result('Respuesta tardía'));
    await nextTurn();
  }
  assert.equal(requests, 1);
  assert.equal(log.calls.length, 1);
  assert.equal(log.events.filter(e => e.type === 'cancelled').length, 1);
  assert.ok(!log.events.some(e => ['tool_result', 'final'].includes(e.type)));
});

test('duplicate inspections in a batch keep all call IDs and read distinct queries independently', async () => {
  const other = { name: inspect.name, args: { ...inspect.args, query: 'Anexo' } };
  const reordered = { name: inspect.name, args: { query: inspect.args.query, path: inspect.args.path } };
  const reads = [];
  const log = play([[inspect, reordered, inspect, other]], {
    inspect_document: async ({ query }) => { reads.push(query); return 'Dato de ' + query; },
  });
  const out = await log.promise;
  assert.equal(out.stoppedReason, 'final');
  assert.equal(log.calls.length, 2);
  assert.deepEqual(reads, ['Resumen', 'Anexo']);
  assert.deepEqual(log.replies[1], ['Resumen', 'Resumen', 'Resumen', 'Anexo'].map((q, i) =>
    ['scripted_0_' + i, 'Dato de ' + q]));
  assert.deepEqual(out.steps.map(s => s.callId), log.replies[1].map(([id]) => id));
});

test('trailing identical reads in one batch do not cut a fresh follow-up or mix files', async () => {
  const first = { name: 'read_file', args: { path: 'uploads/uno.txt' } };
  const second = { name: 'read_file', args: { path: 'uploads/dos.txt' } };
  const reads = [];
  const log = play([[first, second, second, second], second], {
    read_file: async ({ path }) => path + ' ' + reads.push(path),
  });
  const out = await log.promise;
  assert.equal(out.stoppedReason, 'final');
  assert.deepEqual(reads, [first.args.path, second.args.path, second.args.path]);
  assert.deepEqual(log.replies[1].map(([, text]) => text), ['uploads/uno.txt 1', ...Array(3).fill('uploads/dos.txt 2')]);
  assert.equal(log.observations.at(-1), 'uploads/dos.txt 3');
});

test('mixed batches never share inspections or writes and a later inspection reads the edited document', async () => {
  const edit = { name: 'office_edit', args: {
    src: 'uploads/lectura.docx', dst: 'outputs/copia.docx',
    ops: [{ op: 'replace_text', old: 'Antes', new: 'Después' }],
  } };
  const copy = { name: inspect.name, args: { path: edit.args.dst } };
  const reads = [];
  let version = 0;
  const log = play([[copy, copy, edit, edit], [copy, copy]], {
    inspect_document: async () => { reads.push(version); return 'Versión ' + version; },
    office_edit: async () => 'Edición ' + ++version,
  }, { maxIterations: 2 });
  const out = await log.promise;
  assert.equal(version, 2);
  assert.deepEqual(reads, [0, 0, 2]);
  assert.deepEqual(out.steps.map(s => s.resultPreview),
    ['Versión 0', 'Versión 0', 'Edición 1', 'Edición 2', 'Versión 2', 'Versión 2']);
});

test('a duplicate batch error stays an error, and an explicit next turn may recover', async () => {
  let reads = 0;
  const log = play([[inspect, inspect], inspect], {
    inspect_document: async () => ++reads === 1 ? 'ERROR: pendiente' : 'Listo',
  });
  const out = await log.promise;
  assert.equal(out.stoppedReason, 'final');
  assert.equal(reads, 2);
  assert.deepEqual(out.steps.map(s => s.ok), [false, false, true]);
  assert.deepEqual(log.replies[2].map(([, text]) => text), ['ERROR: pendiente', 'ERROR: pendiente', 'Listo']);
});

test('each new batch must read afresh and a third identical request still stops the turn', async () => {
  const batch = [inspect, inspect];
  let reads = 0;
  const log = play([batch, batch, batch], { inspect_document: async () => 'Dato ' + ++reads });
  const out = await log.promise;
  assert.equal(out.stoppedReason, 'loop_fingerprint_cut');
  assert.equal(log.calls.length, 3);
  assert.equal(reads, 2);
  assert.deepEqual(log.replies[2].map(([, text]) => text), ['Dato 1', 'Dato 1', 'Dato 2', 'Dato 2']);
});

test('duplicate reads in a batch still respect the tool circuit and error allowance', async () => {
  let reads = 0;
  const log = play([[inspect, inspect, inspect]], {
    inspect_document: async () => { reads++; return 'ERROR: pendiente'; },
  }, { toolCircuitThreshold: 1, errorBudgetMax: 2 });
  const out = await log.promise;
  assert.equal(out.stoppedReason, 'error_budget');
  assert.equal(reads, 1);
  assert.deepEqual(out.steps.map(s => s.ok), [false, false]);
  assert.match(out.steps[1].resultPreview, /^ERROR: circuit_open/);
});
