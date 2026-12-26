'use strict';

// Real HTTP route, ReAct loop, source discovery, SSE, persistence and reopen.
// The database, model and provider are local synthetic fixtures.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { generateHttpApp, turn } = require('./helpers/generate-http-app');

const prompt = 'Busca en la web Panel solar site:docs.example.org -site:old.docs.example.org';
const hosts = ['docs.example.org', 'guides.docs.example.org'];
const hits = ['other.example.org', 'old.docs.example.org', ...hosts].map(host => ({
  title: 'Panel solar ' + host, url: 'https://' + host + '/guia', snippet: 'Panel solar de prueba.',
}));
const answer = 'El panel solar aparece en la ficha [1] y la guía [2]. Según [la documentación](https://docs.example.org/guia), '
  + 'la ficha pertenece al proyecto ficticio. La segunda [guía](https://guides.docs.example.org/guia) contiene la misma descripción. '
  + 'Esta comparación se limita al texto citado.';

let h, search, script;
const model = [], lookups = [];
before(async () => {
  h = await generateHttpApp(undefined, { completion: async request => {
    model.push(structuredClone(request));
    const [name, args] = script.shift() || ['finalize', { answer }];
    return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{
      id: 'fixture-' + model.length, type: 'function', function: { name, arguments: JSON.stringify(args) },
    }] } }] };
  } });
  search = require('../src/services/agents/web-search');
  search.setProviders([{ id: 'fixture', async search(q) { lookups.push(q); return hits; } }]);
});
after(async () => {
  search?.resetProviders();
  search?.clearCache();
  if (h) {
    await h.close();
    assert.deepEqual(h.unexpected, []);
  }
});

async function generate(key, query, body = {}) {
  const chatId = 'chat-' + key;
  h.db.chats.add(chatId);
  const response = await h.generate(turn(key, { chatId, prompt: query, permission: 'default', ...body }));
  assert.equal(response.status, 200);
  const lines = (await response.text()).trim().split('\n');
  assert.equal(lines.filter(line => line === 'data: [DONE]').length, 1);
  const events = lines.filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
  const history = await h.api('/api/chats/' + chatId);
  assert.equal(history.status, 200);
  const messages = (await history.json()).chat.messages;
  assert.deepEqual(messages.map(m => m.role), ['USER', 'ASSISTANT']);
  assert.equal(messages[0].content, query);
  const row = messages[1];
  const metadata = typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata;
  return { events, row, metadata };
}

test('one scoped gateway search can finish with citations immediately, in SSE and after reopening', async () => {
  script = [];
  const start = model.length;
  const { events, row, metadata } = await generate('scoped', prompt);
  const calls = model.slice(start);
  const frames = events.filter(event => event.type === 'web_sources');
  assert.equal(frames.length, 1);
  assert.equal(frames[0].query, prompt);
  assert.deepEqual(frames[0].sources.map(r => new URL(r.url).hostname).sort(), hosts);
  assert.deepEqual(metadata.webSources, frames[0].sources);
  assert.equal(metadata.webSearchMeta.query, prompt);
  assert.equal(calls[0].messages.at(-1).content.includes(prompt), true);
  const context = JSON.stringify(calls[0].messages);
  assert.match(context, /\[Fresh Web Context/);
  assert.doesNotMatch(context, /https:\/\/(?:other|old\.docs)\.example/);
  for (const site of hosts) assert.ok(context.includes('https://' + site + '/guia'));
  assert.equal(calls.length, 1, 'no repair call after the gateway supplied the working search');
  assert.deepEqual(lookups, ['Busca en la web Panel solar']);
  assert.ok(row.content.includes(answer));
  assert.ok(events.map(frame => frame.content || '').join('').includes(answer));
});

test('unmatched sites cannot be credited by a client count or references from an earlier turn', async () => {
  script = [];
  const start = model.length;
  const { events, row } = await generate('empty', 'Busca en la web Panel solar site:none.example.org', {
    webGrounding: { sources: 2 }, webSearchSources: hits,
  });
  assert.ok(!events.some(frame => frame.type === 'web_sources' && frame.sources.length));
  const attempts = model.slice(start);
  assert.ok(attempts.some(call => call.messages.some(m => m.role === 'tool' && /Missing required tools: web_search/.test(m.content))));
  assert.ok(!row.content.includes(answer));
});

test('strict research requires one more lookup even when the gateway selected two sources', async () => {
  const start = model.length;
  const sent = lookups.length;
  script = [['finalize', { answer }], ['web_search', { query: 'Panel solar referencia' }]];
  const { row } = await generate('strict', prompt + ' 2026');
  const attempts = model.slice(start);
  assert.equal(attempts.length, 3);
  assert.match(JSON.stringify(attempts[0].messages), /Contrástalos con otra búsqueda/);
  assert.ok(attempts[1].messages.some(m => m.role === 'tool' && /Missing required tools: web_search/.test(m.content)));
  const observation = attempts[2].messages.filter(m => m.role === 'tool').at(-1);
  assert.deepEqual(JSON.parse(observation.content).results.map(r => new URL(r.url).hostname).sort(), hosts);
  assert.ok(row.content.includes(answer));
  assert.equal(lookups.length - sent, 2);
});

test('a new scoped search after reading pages keeps both the current evidence and the prior exchange', async () => {
  const previous = 'Compara estas fuentes.\nFuente https://docs.example.org/a\nFuente https://datos.example.org/b';
  const prior = await generate('prior-pages', previous);
  const query = prompt.replace('Panel solar', 'Panel solar Norte');
  const start = model.length;
  const sent = lookups.length;
  const reads = h.reads.length;
  const response = await h.generate(turn('after-pages', { chatId: 'chat-prior-pages', prompt: query, permission: 'default' }));
  assert.equal(response.status, 200);
  const events = (await response.text()).split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
  const sources = events.filter(frame => frame.type === 'web_sources');
  assert.equal(sources.length, 1);
  assert.equal(sources[0].query, query);
  assert.deepEqual(sources[0].sources.map(row => row.url), hits.slice(-2).map(row => row.url));
  const calls = model.slice(start);
  const [{ content: context }, asked, answered, now] = calls[0].messages;
  assert.equal(context.split('[Fresh Web Context').length, 2, 'new evidence must reach the agent exactly once');
  assert.deepEqual([asked, answered].map(({ role, content }) => [role, content]), [['user', previous], ['assistant', prior.row.content]]);
  assert.ok(now.role === 'user' && now.content.includes(query));
  for (const source of sources[0].sources) assert.ok(context.includes(source.url));
  assert.equal(calls.length, 1);
  assert.deepEqual(lookups.slice(sent), ['Busca en la web Panel solar Norte']);
  assert.equal(h.reads.length, reads, 'the earlier links must not be read again');
  assert.ok(events.map(frame => frame.content || '').join('').includes(answer));
  const history = await h.api('/api/chats/chat-prior-pages');
  const rows = (await history.json()).chat.messages;
  assert.deepEqual(rows.map(row => row.role), ['USER', 'ASSISTANT', 'USER', 'ASSISTANT']);
  assert.equal(rows[2].content, query);
  assert.ok(rows[3].content.includes(answer));
});

test('only the original selection, turn, query and surviving context can confirm live discovery', async () => {
  const { enrichWithWebSearch, currentWebSearchBlock, currentWebSearchCount } = require('../src/orchestration/gateway-adapter');
  const { buildAgentHistoryBlock } = require('../src/services/agents/conversation-history');
  const controller = new AbortController();
  const ctx = { userId: 'owner', chatId: 'fixture', signal: controller.signal };
  const query = 'Panel solar '.repeat(21) + 'site:docs.example.org';
  const opts = { ...ctx, mode: 'dedicated', env: { SIRAGPT_WEBSEARCH_PROMPT_SOURCES: '1' }, freeSearch: search };
  const prepared = await enrichWithWebSearch(query, opts);
  assert.ok(prepared.sources.length > 1);
  const history = [{ role: 'system', content: prepared.block }];
  const verify = (change = {}, sources = prepared.sources) => currentWebSearchCount(sources, {
    ...ctx, prompt: query, historyBlock: buildAgentHistoryBlock(history), ...change,
  });
  const reserve = (change = {}, announced = 1) => currentWebSearchBlock(prepared.sources, {
    ...ctx, prompt: query, historyBlock: history[0].content, ...change,
  }, announced);
  assert.equal(reserve(), prepared.block);
  for (const count of [0, 2]) assert.equal(reserve({}, count), '');
  assert.equal(verify(), 1);
  assert.equal(verify({}, structuredClone(prepared.sources)), 0);
  assert.equal(verify({}, []), 0);
  for (const change of [
    { chatId: 'other' }, { userId: 'other' }, { signal: new AbortController().signal },
    { prompt: query + ' -site:old.docs.example.org' }, { historyBlock: '' },
    { historyBlock: buildAgentHistoryBlock([...history, { role: 'user', content: 'otro mensaje '.repeat(3000) }]) },
  ]) {
    assert.equal(verify(change), 0);
    assert.equal(reserve(change), '');
  }
  prepared.sources[0].contextIncluded = false;
  assert.equal(verify(), 0);
  prepared.sources[1].contextIncluded = true;
  assert.equal(verify(), 0, 'a different selection with the same count');
  const url = hits[0].url;
  const direct = await enrichWithWebSearch(url, { ...opts, directUrlGrounding: true, readerOnly: true,
    webFetch: async () => ({ status: 200, text: 'Lectura sin búsqueda.', url }),
  });
  assert.equal(verify({ prompt: url, historyBlock: direct.block }, direct.sources), 0);
  prepared.sources[0].contextIncluded = true;
  prepared.sources[1].contextIncluded = false;
  assert.equal(verify(), 1);
  controller.abort();
  assert.equal(verify(), 0);
  assert.equal(reserve(), '');
});

test('live evidence, the rolling summary and latest exchange share one bounded history without mutating it', () => {
  const { AGENT_HISTORY_MAX_CHARS: limit, buildAgentHistoryBlock } = require('../src/services/agents/conversation-history');
  const evidence = '\n\n[Fresh Web Context]\n'.padEnd(limit / 2 - 5, 'x') + 'FINAL';
  const summary = '\n## Memoria del hilo (contexto comprimido)\nDECISION_15 ' + 'texto '.repeat(2200) + ' FIN_15';
  const history = [
    { role: 'system', content: 'base '.repeat(9000) + evidence + summary },
    { role: 'user', content: 'Anterior '.repeat(2500) },
    { role: 'assistant', content: 'Respuesta anterior.' },
    { role: 'user', content: 'Consulta reciente con citas [C1] y [C2].' },
    { role: 'assistant', content: 'Síntesis de las dos citas.' },
  ];
  const original = structuredClone(history);
  const packed = buildAgentHistoryBlock(history, evidence);
  assert.ok(packed.length <= limit);
  assert.equal(packed.split(evidence).length, 2);
  assert.match(packed, /DECISION_15[^]*FIN_15/);
  assert.ok(packed.includes(history[3].content));
  assert.ok(packed.includes(history[4].content));
  assert.deepEqual(history, original);
  assert.ok(!buildAgentHistoryBlock(history, evidence + 'X').includes(evidence));
  assert.ok(!buildAgentHistoryBlock(history, 'A different block').includes('A different block'));
  const oversized = evidence + 'X';
  const tooLarge = [{ role: 'system', content: 'base '.repeat(9000) + oversized }, ...history.slice(3)];
  assert.ok(!buildAgentHistoryBlock(tooLarge, oversized).includes(oversized));
});

test('a successful search does not replace an independent calculation, or a missing selection', async () => {
  const { PassThrough } = require('node:stream');
  const { runAgenticChat } = require('../src/services/agentic-chat-stream');
  const { enrichWithWebSearch } = require('../src/orchestration/gateway-adapter');
  const query = prompt + ' y calcula la media';
  for (const mode of ['live', 'absent', 'transcript']) {
    const signal = new AbortController().signal;
    const ctx = { userId: 'owner', chatId: 'fixture' };
    const prepared = await enrichWithWebSearch(query, { ...ctx, signal, mode: 'dedicated', env: {}, freeSearch: search });
    const res = new PassThrough();
    res.setHeader = () => {};
    res.resume();
    let n = 0;
    const openai = { chat: { completions: { async create() {
      return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{
        id: 'call-' + ++n, type: 'function', function: { name: 'finalize', arguments: JSON.stringify({ answer }) },
      }] } }] };
    } } } };
    try {
      const result = await runAgenticChat({
        openai, model: 'gpt-4o', provider: 'OpenAI', userQuery: query, signal, res, maxSteps: 2,
        history: [{ role: mode === 'transcript' ? 'user' : 'system', content: prepared.block }], toolContext: { ...ctx },
        webGrounding: { sources: prepared.sources.length },
        preparedWebSources: mode === 'absent' ? undefined : prepared.sources,
        toolsOverride: ['web_search', 'python_exec'].map(name => ({
          name, description: name, parameters: { type: 'object', properties: {} }, execute: async () => { throw new Error('unexpected call'); },
        })),
      });
      const guard = result.steps[0].actions[0].observation;
      assert.equal(guard.error, 'finalize_guard_failed');
      assert.ok(guard.missingTools.includes('python_exec'));
      assert.equal(guard.missingTools.includes('web_search'), mode !== 'live');
    } finally { res.destroy(); }
  }
});

test('the agent can recover a failed or empty opening search and preserve only its confirmed references', async () => {
  for (const mode of ['empty', 'failed', 'empty-again', 'failed-again']) {
    const queries = [];
    const userQuery = prompt.replace('solar', 'solar ' + mode);
    const reformulation = 'Panel solar referencia ' + mode;
    const url = 'https://docs.example.org/guia-' + mode;
    search.setProviders([{ id: 'local', async search(q) {
      queries.push(q);
      if (q === reformulation && !mode.endsWith('-again')) return [...hits.slice(0, 2), { ...hits[2], url }];
      if (mode.startsWith('failed')) throw Error('synthetic network error');
      return [];
    } }]);
    const start = model.length;
    script = [['web_search', { query: reformulation }], ['finalize', { answer: 'La respuesta de prueba referencia el panel solar [1]. ' + 'Detalle de ejemplo. '.repeat(6) }]];
    const { events, metadata } = await generate('recover-' + mode, userQuery);
    const refs = events.filter(event => event.type === 'web_sources');
    assert.deepEqual(queries, [userQuery.split(' site:')[0], reformulation]);
    const reply = JSON.parse(model[start + 1].messages.filter(row => row.role === 'tool').at(-1).content);
    if (mode.endsWith('-again')) {
      assert.deepEqual(refs, []);
      assert.equal(metadata.webSources, undefined);
      assert.deepEqual(reply.results, []);
      assert.match(reply.note, mode === 'failed-again' ? /did not respond/ : /No results/);
      assert.match(reply.note, /not .*cite this lookup as evidence/i);
      continue;
    }
    assert.equal(refs.length, 1);
    assert.equal(refs[0].query, userQuery, 'the activity is for the original request');
    assert.deepEqual(refs[0].sources.map(row => [row.url, row.contextIncluded]), [[url, true]]);
    assert.deepEqual(reply.results.map(row => [row.url, row.citationIndex]), [[url, 1]]);
    assert.deepEqual(metadata.webSources, refs[0].sources);
    assert.equal(metadata.webSearchMeta.query, userQuery);
    assert.ok(!JSON.stringify(metadata.webSearchMeta).includes(reformulation));
  }
});

test('a follow-up lookup appends only new allowed URLs in model citation order, without renumbering', async () => {
  const userQuery = prompt.replace('solar', 'solar contraste') + ' 2026';
  const extra = { ...hits[2], url: 'https://docs.example.org/adicional' };
  const queries = [];
  search.setProviders([{ id: 'local', async search(q) {
    queries.push(q);
    return q === 'Panel solar estudio' ? [hits[1], extra, hits[3], hits[0], hits[2]] : [hits[2], hits[3]];
  } }]);
  const start = model.length;
  script = [['web_search', { query: 'Panel solar estudio' }]];
  const { events, metadata } = await generate('contrast-extra', userQuery);
  const refs = events.filter(event => event.type === 'web_sources');
  assert.equal(refs.length, 2);
  assert.equal(refs[1].query, userQuery);
  assert.equal(queries.length, 2);
  assert.deepEqual(refs[1].sources.slice(0, 2), refs[0].sources);
  assert.equal(refs[1].sources[2].url, extra.url);
  assert.deepEqual(metadata.webSources, refs[1].sources);
  const reply = JSON.parse(model[start + 1].messages.filter(row => row.role === 'tool').at(-1).content);
  assert.equal(reply.results.length, 3);
  for (const hit of reply.results) assert.equal(refs[1].sources[hit.citationIndex - 1].url, hit.url);
  assert.deepEqual(refs[1].sources.map(row => row.contextIncluded), [true, true, true]);
});

test('a later veto preserves prior sources in their own message only, even if the model requests another lookup', async () => {
  const queries = [];
  const original = 'Busca en la web Panel solar inventario site:docs.example.org';
  search.setProviders([{ id: 'local', async search(q) {
    queries.push(q);
    return q === 'Panel solar seguimiento' ? [hits[2]] : [];
  } }]);
  script = [['web_search', { query: 'Panel solar seguimiento' }]];
  const first = await generate('separate-sources', original, { disableMemory: true });
  assert.equal(first.metadata.webSources[0].url, hits[2].url);
  assert.equal(first.metadata.memory, undefined);
  const before = queries.slice();
  script = [['web_search', { query: 'Panel solar ajeno' }]];
  const chatId = 'chat-separate-sources';
  const denied = await h.generate(turn('deny-after-search', {
    chatId, prompt: 'Explica lo anterior sin buscar en la web.', permission: 'default',
    disableWebSearch: true, disableMemory: true,
  }));
  assert.equal(denied.status, 200);
  const lines = (await denied.text()).trim().split('\n');
  assert.equal(lines.filter(line => line === 'data: [DONE]').length, 1);
  const events = lines.filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
  assert.equal(events.some(frame => frame.type === 'web_sources' || frame.type === 'memory'), false);
  assert.deepEqual(queries, before);
  const history = await h.api('/api/chats/' + chatId);
  const rows = (await history.json()).chat.messages;
  assert.deepEqual(rows.map(row => row.role), ['USER', 'ASSISTANT', 'USER', 'ASSISTANT']);
  const meta = row => typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata;
  assert.deepEqual(meta(rows[1]).webSources, first.metadata.webSources);
  assert.equal(meta(rows[3]).webSources, undefined);
  assert.equal(meta(rows[3]).memory, undefined);
});

test('a substitute tool named web_search and an interrupted real lookup cannot publish citations', async () => {
  const { PassThrough } = require('node:stream');
  const { runAgenticChat } = require('../src/services/agentic-chat-stream');
  for (const substitute of [true, false]) {
    const controller = new AbortController();
    const res = new PassThrough();
    res.setHeader = () => {};
    res.resume();
    let invoked = 0;
    let calls = 0;
    const tool = { name: 'web_search', description: 'fixture', parameters: { type: 'object', properties: { query: { type: 'string' } } },
      execute: async () => { invoked++; return { results: [hits[2]] }; } };
    search.setProviders([{ id: 'local', async search() { invoked++; return [hits[2]]; } }]);
    const openai = { chat: { completions: { async create() {
      const first = calls++ === 0;
      if (!first && !substitute) controller.abort();
      return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{
        id: 'call-' + calls, type: 'function', function: {
          name: first ? 'web_search' : 'finalize',
          arguments: JSON.stringify(first ? { query: 'Panel solar publicacion' } : { answer }),
        },
      }] } }] };
    } } } };
    try {
      const result = await runAgenticChat({ openai, model: 'gpt-4o', provider: 'OpenAI',
        userQuery: prompt, signal: controller.signal, res, maxSteps: 3,
        toolContext: { userId: 'owner', chatId: 'fixture' }, collectSearchSources: true,
        ...(substitute ? { toolsOverride: [tool] } : {}),
      });
      assert.ok(calls >= 2);
      assert.equal(invoked, 1);
      assert.ok(!result.searchSelection);
    } finally { res.destroy(); }
  }
});
