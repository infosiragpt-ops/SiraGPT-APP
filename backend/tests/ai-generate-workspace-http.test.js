'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { generateHttpApp, turn, fixtureUrl, fixtureAnswer, parseStream: parse, assertTerminal: terminal } = require('./helpers/generate-http-app');

let h;
before(async () => {
  h = await generateHttpApp(undefined, { completion: async ({ messages }) => {
    // The only question of these turns: what a search about this chat looks for.
    if (/^You write the web search/.test(messages[0].content)) return { choices: [{ message: { content: 'SEARCH: precio de hoy de la serie' } }] };
    h.unexpected.push('completion');
    throw new Error('unexpected completion');
  } });
});
after(async () => {
  if (!h) return;
  await h.close();
  assert.deepEqual(h.unexpected, []);
});

function expectSavedActivity(row) {
  const saved = row.agentMetadata;
  assert.equal(saved?.kind, 'agent_runner_trace');
  assert.equal(saved.version, 2);
  assert.ok(Array.isArray(saved.activityTrace) && saved.activityTrace.length > 0);
  assert.ok(Number.isFinite(saved.durationMs) && saved.durationMs >= 0);
}

test('generate HTTP: a selected source and only the owner’s saved preference reach the model before persistence and close', async () => {
  assert.ok((await h.vault.write('owner', { text: 'Prefiero resúmenes con la palabra Nimbo.', topic: 'preference' })).ok);
  assert.ok((await h.vault.write('other', { text: 'Prefiero resúmenes con la palabra Cúmulo.', topic: 'preference' })).ok);
  const response = await h.generate(turn('atlas', { progressProtocol: 2 }));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /event-stream/);
  assert.equal(response.headers.get('content-encoding'), null);
  assert.equal(response.headers.get('x-accel-buffering'), 'no');
  assert.match(response.headers.get('cache-control'), /private, no-store/);
  assert.match(response.headers.get('cache-control'), /no-transform/);
  const output = parse(await response.text());
  assert.equal(h.generations.length, 1);
  const { context, deferredClose } = h.generations[0];
  assert.equal(deferredClose, true);
  assert.ok(context.includes('ficticio de 71'), 'reader text reached model');
  assert.ok(context.includes('Nimbo'), 'current user memory reached model');
  assert.ok(!context.includes('Cúmulo'), 'other user memory excluded');
  assert.deepEqual(h.reads.map(read => read.url), [fixtureUrl]);
  assert.ok(h.reads[0].signal instanceof AbortSignal);
  const sources = output.frames.find(frame => frame.type === 'web_sources');
  assert.equal(sources.provider, 'web_fetch');
  assert.equal(sources.readerCoverage.fetched, 1);
  assert.equal(output.text, fixtureAnswer);
  assert.deepEqual(h.db.rows.map(row => row.role), ['USER', 'ASSISTANT']);
  assert.equal(h.db.rows[1].content, fixtureAnswer);
  expectSavedActivity(h.db.rows[1]);
  assert.equal(h.counts.usage, 1);
  assert.equal(h.counts.quota, 1);
  assert.ok(output.cursor);
  terminal(output);
});


function effects() {
  return [h.generations.length, h.reads.length, h.db.rows.length, h.counts.usage, h.counts.quota];
}

function delta(start) {
  return effects().map((count, i) => count - start[i]);
}

test('generate HTTP: concurrent identical turns and later delivery retry produce one durable turn and one metering call', async () => {
  const start = effects();
  const body = turn('concurrent');
  const callers = [body, { ...body, streamId: 'stream-reconnect' }, { ...body }];
  const outputs = await Promise.all(callers.map(async fields => {
    const res = await h.generate(fields);
    assert.equal(res.status, 200);
    return parse(await res.text());
  }));
  const retry = await h.generate(body);
  assert.equal(retry.status, 200);
  outputs.push(parse(await retry.text()));
  for (const output of outputs) {
    terminal(output);
    assert.equal(output.text, fixtureAnswer);
  }
  assert.equal(outputs.filter(out => out.frames.some(x => x.duplicate)).length, 3);
  assert.deepEqual(delta(start), [1, 1, 2, 1, 1]);
});

test('generate HTTP: a foreign chat, bad workspace and an unowned resume cursor stop before tool or model access', async () => {
  const start = effects();
  assert.equal((await h.generate(turn('foreign', { chatId: 'other' }))).status, 404);
  assert.equal((await h.generate(turn('bad', { workspaceMode: 'unknown' }))).status, 400);
  assert.equal((await h.generate(turn('unowned'), 'unknown:2')).status, 403);
  assert.deepEqual(delta(start), [0, 0, 0, 0, 0]);
});

test('generate HTTP: first socket lost, active follower and completed replay do not start another generation', async () => {
  const start = effects();
  const body = turn('lost');
  const owner = new AbortController();
  const { promise: wait, resolve: release } = Promise.withResolvers();
  const reply = h.control.reply;
  const first = 'Norte ';
  const last = 'y Sur.';
  h.control.reply = async ({ send }) => {
    send(first);
    await wait;
    send(last);
    return first + last;
  };
  try {
    const initial = await h.generate(body, null, owner.signal);
    assert.equal(initial.status, 200);
    const reader = initial.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    while (!pending.includes('"content":"Norte "}\n\n')) {
      const { value, done } = await reader.read();
      assert.equal(done, false);
      pending += decoder.decode(value, { stream: true });
    }
    const cursor = parse(pending).cursor;
    assert.ok(cursor);
    owner.abort();
    const follow = await h.generate(body, cursor);
    assert.equal(follow.status, 200);
    release();
    const resumed = parse(await follow.text());
    terminal(resumed);
    // The protocol replays the last observed position inclusively.
    assert.equal(resumed.text, first + last);
    assert.equal(resumed.cursor, cursor);
    const complete = await h.generate(body, cursor);
    const completed = parse(await complete.text());
    terminal(completed);
    assert.equal(completed.text, first + last);
    assert.equal(completed.cursor, cursor);
    assert.equal(h.db.rows.at(-1).content, first + last);
    h.db.chats.add('chat-2');
    assert.equal((await h.generate({ ...body, chatId: 'chat-2' }, cursor)).status, 403);
    assert.deepEqual(delta(start), [1, 1, 2, 1, 1]);
  } finally {
    owner.abort();
    release();
    h.control.reply = reply;
  }
});

for (const available of [true, false]) test('generate HTTP: unavailable URLs and partial coverage, with readable evidence=' + available, async () => {
  const start = effects();
  const read = h.control.read;
  const reply = h.control.reply;
  const first = fixtureUrl + '?lang=es';
  const second = 'https://datos.example.org/informe';
  const prompt = 'Compara los dos datos de este borrador.\nFuente ' + first + '\nFuente ' + second;
  h.control.read = async url => {
    if (available && url === first) return { status: 200, url, text: 'El texto del atlas indica 8172.', truncated: true };
    throw Error('offline-only');
  };
  h.control.reply = async ({ send }) => {
    const result = available ? 'Encontré 8172 en la lectura parcial.' : 'No pude leer estas páginas.';
    send(result);
    return result;
  };
  try {
    const response = await h.generate(turn('coverage-' + available, { prompt, permission: 'read' }));
    assert.equal(response.status, 200);
    const output = parse(await response.text());
    terminal(output);
    assert.deepEqual(h.reads.slice(start[1]).map(read => read.url), [first, second]);
    const info = output.frames.find(frame => frame.type === 'web_sources');
    const expected = { requested: 2, fetched: +available, partial: +available, skipped: 0 };
    assert.deepEqual(info.readerCoverage, expected);
    assert.equal(info.sources.length, +available);
    assert.doesNotMatch(JSON.stringify(info), /offline-only|lang=es|borrador|datos\.example/);
    assert.equal(h.generations.at(-1).context.includes('texto del atlas indica 8172'), available);
    const history = await h.api('/api/chats/chat-1');
    assert.equal(history.status, 200);
    const row = (await history.json()).chat.messages.at(-1);
    const meta = typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata;
    assert.deepEqual(meta.webSearchMeta.readerCoverage, expected);
    assert.equal(meta.webSearchMeta.query, '');
    assert.deepEqual(delta(start), [1, 2, 2, 1, 1]);
  } finally {
    h.control.read = read;
    h.control.reply = reply;
  }
});

for (const path of ['archivo/rojo', 'documento', 'tesis.pdf']) test(
  'generate HTTP: a dedicated reader URL is not a file instruction (' + path + ')', async () => {
    const start = effects();
    const urls = ['https://atlas.example.org/' + path, 'https://datos.example.org/costa'];
    const prompt = 'Compara ambas mediciones y cita sus fuentes.\nFuente ' + urls.join('\nFuente ');
    const response = await h.generate(turn('reader-' + path.replace(/[^a-z]/g, '-'), { prompt, permission: 'read' }));
    assert.equal(response.status, 200);
    const output = parse(await response.text());
    terminal(output);
    assert.equal(output.frames.some(s => s.type === 'intent.clarify_options'), false);
    assert.equal(output.frames.find(s => s.type === 'request_brief')?.brief.summary, 'Analizar las 2 fuentes seleccionadas');
    assert.equal(output.text, fixtureAnswer);
    assert.deepEqual(delta(start), [1, 2, 2, 1, 1]);
    assert.deepEqual(h.reads.slice(start[1]).map(r => r.url), urls);
    assert.equal(h.db.rows.at(-2).content, prompt);
    assert.equal(/complex_academic_document_generation|DocumentPipeline/.test(h.generations.at(-1).context), false);
    assert.equal(h.counts.engine, 0);
  },
);

test('generate HTTP: an explicit PDF request remains in the reader plan without enabling the agent', async () => {
  const start = effects();
  const urls = ['https://atlas.example.org/serie', 'https://datos.example.org/costa'];
  const prompt = 'Compara ambas mediciones y genera una tabla en formato PDF.\nFuente ' + urls.join('\nFuente ');
  const response = await h.generate(turn('reader-explicit-pdf', { prompt, permission: 'read' }));
  assert.equal(response.status, 200);
  const output = parse(await response.text());
  terminal(output);
  const brief = output.frames.find(s => s.type === 'request_brief')?.brief;
  assert.deepEqual(brief.deliverable, { kind: 'pdf', format: 'pdf' });
  assert.equal(brief.target.source, 'reader');
  assert.ok(h.generations.at(-1).context.includes('DocumentPipeline'));
  assert.deepEqual(h.reads.slice(start[1]).map(r => r.url), urls);
  assert.deepEqual(delta(start), [1, 2, 2, 1, 1]);
  assert.equal(h.counts.engine, 0);
});

test('generate HTTP: a real file request in the reader question still needs a format before any read', async () => {
  const start = effects();
  const prompt = 'Crea un archivo.\nFuente https://atlas.example.org/serie';
  const response = await h.generate(turn('reader-file-intent', { prompt, permission: 'read' }));
  assert.equal(response.status, 200);
  const output = parse(await response.text());
  terminal(output);
  assert.match(output.frames.find(s => s.type === 'intent.clarify_options')?.question, /formato/);
  assert.equal(output.frames.find(s => s.type === 'done')?.reason, 'envelope_needs_clarification');
  assert.deepEqual(delta(start), [0, 0, 2, 0, 1]);
  assert.equal(h.counts.engine, 0);
});

test('generate HTTP: declining web access in a dedicated reader turn leaves the URL untouched', async () => {
  const start = effects();
  const prompt = 'Sin buscar en la web, dame un ejemplo sobre esta serie.\nFuente https://atlas.example.org/serie';
  const response = await h.generate(turn('reader-declined', { prompt, permission: 'read' }));
  assert.equal(response.status, 200);
  const output = parse(await response.text());
  terminal(output);
  assert.equal(output.frames.some(s => s.type === 'web_sources'), false);
  assert.deepEqual(delta(start), [1, 0, 2, 1, 1]);
  assert.equal(h.db.rows.at(-2).content, prompt);
  assert.equal(h.counts.engine, 0);
});

test('generate HTTP: a legacy dedicated chip cannot turn find in page into sources in SSE or in history', async t => {
  const adapter = require('../src/services/agents/web-search');
  const calls = [];
  adapter.setProviders([{ id: 'fixture', async search(query) {
    calls.push(query);
    return [{ title: 'Precio de hoy', url: 'https://datos.example.org/precio', snippet: query + ' Datos de prueba.' }];
  } }]);
  t.after(() => { adapter.resetProviders(); adapter.clearCache(); });
  const reads = h.reads.length;
  const prompts = ['Busca en esta página el precio de hoy', 'Encuentra en esta pestaña los avisos de hoy',
    'Busca en la web el precio de hoy'];
  for (const [i, prompt] of prompts.entries()) {
    const local = i < 2;
    const response = await h.generate(turn('reader-local-' + i, { prompt, permission: 'read' }));
    assert.equal(response.status, 200);
    const output = parse(await response.text());
    terminal(output);
    assert.equal(output.frames.some(frame => frame.type === 'web_sources'), !local, prompt);
    const reopened = await h.api('/api/chats/chat-1');
    assert.equal(reopened.status, 200);
    const messages = (await reopened.json()).chat.messages;
    assert.equal(messages.at(-2).content, prompt);
    const meta = messages.at(-1).metadata;
    const sources = (typeof meta === 'string' ? JSON.parse(meta) : meta)?.webSources || [];
    assert.deepEqual(sources.map(s => s.url), local ? [] : ['https://datos.example.org/precio']);
    assert.deepEqual(calls, local ? [] : ['precio de hoy de la serie']);
    assert.equal(h.reads.length, reads);
  }
});

test('generate HTTP: only previous sources wins over a manual web chip without disabling an explicit URL or a new lookup', async t => {
  const adapter = require('../src/services/agents/web-search');
  const calls = [];
  adapter.setProviders([{ id: 'fixture', async search(query) {
    calls.push(query);
    return [{ title: 'Clima de hoy', url: 'https://datos.example.org/clima', snippet: query + ' Datos de prueba.' }];
  } }]);
  t.after(() => { adapter.resetProviders(); adapter.clearCache(); });
  const reads = h.reads.length;
  for (const [i, prompt] of [
    '¿Y mañana en Cusco? Solo con lo anterior.',
    '¿Y mañana en Cusco, solo con lo ya leído?',
    '¿Y mañana en Cusco? No consultes otras fuentes.',
    '¿Y mañana en Cusco? Usa únicamente las fuentes disponibles.',
    'Resume solo esa fuente.\nFuente ' + fixtureUrl,
    'No uses solo lo anterior, busca en la web el clima de hoy.',
  ].entries()) {
    const response = await h.generate(turn('only-sources-' + i, { prompt, permission: 'read' }));
    assert.equal(response.status, 200);
    const output = parse(await response.text());
    terminal(output);
    const expected = i < 4 ? [] : [i === 4 ? fixtureUrl : 'https://datos.example.org/clima'];
    const sources = output.frames.filter(frame => frame.type === 'web_sources');
    assert.deepEqual(sources.flatMap(frame => frame.sources.map(row => row.url)), expected, prompt);
    assert.equal(sources.length, expected.length);
    assert.equal(calls.length, i < 5 ? 0 : 1, prompt);
    assert.deepEqual(h.reads.slice(reads).map(read => read.url), i < 4 ? [] : [fixtureUrl], prompt);
    const responseChat = await h.api('/api/chats/chat-1');
    assert.equal(responseChat.status, 200);
    const messages = (await responseChat.json()).chat.messages;
    assert.equal(messages.at(-2).content, prompt);
    const meta = messages.at(-1).metadata;
    const saved = (typeof meta === 'string' ? JSON.parse(meta) : meta)?.webSources || [];
    assert.deepEqual(saved.map(row => row.url), expected, prompt);
  }
});

test('generate HTTP: superseded draft content stays out of completed replay, including after a reset and extra tokens', async () => {
  const start = effects();
  const body = turn('corrected');
  const reply = h.control.reply;
  const prefix = 'La última edición';
  const suffix = ' sí aparece.';
  h.control.reply = async ({ send, replace }) => {
    send('Borrador antiguo.');
    replace('Otro borrador.');
    replace('');
    send('Versión de trabajo.');
    replace(prefix);
    send(suffix);
    return prefix + suffix;
  };
  try {
    const live = parse(await (await h.generate(body)).text());
    terminal(live);
    assert.equal(live.text, prefix + suffix);
    assert.equal(h.db.rows.at(-1).content, prefix + suffix);
    const output = parse(await (await h.generate(body, live.cursor)).text());
    terminal(output);
    assert.equal(output.text, live.text);
    assert.equal(output.frames.filter(f => f.replace).length, 1);
    assert.doesNotMatch(output.lines.join('\n'), /borrador|trabajo/i);
    const readOnly = parse(await (await h.replay(body.chatId, live.cursor)).text());
    assert.deepEqual(readOnly, output);
    assert.deepEqual(delta(start), [1, 1, 2, 1, 1]);
  } finally {
    h.control.reply = reply;
  }
});

for (const providerCloses of [false, true, 'remote-abort']) test('generate HTTP: a subscriber receives a terminal error if the model fails after a visible fragment, provider close=' + providerCloses, async () => {
  const start = effects();
  const body = turn('provider-fail-' + providerCloses);
  const original = h.control.reply;
  const gate = Promise.withResolvers();
  h.control.reply = async ({ send, fail }) => {
    send('Encontré una referencia.');
    await gate.promise;
    if (providerCloses === 'remote-abort') throw Object.assign(new Error('offline-test-internal-detail'), { name: 'AbortError' });
    if (!providerCloses) throw new Error('offline-test-internal-detail');
    const message = 'Se interrumpió la conexión con el proveedor.';
    fail({ code: 'E_PROVIDER', message, recovered: false });
    return message;
  };
  try {
    const owner = await h.generate(body);
    const cursor = owner.headers.get('x-stream-cursor');
    assert.ok(cursor);
    const follower = await h.generate(body, cursor);
    assert.equal(follower.status, 200);
    gate.resolve();
    const initial = parse(await owner.text());
    const resumed = parse(await follower.text());
    const again = parse(await (await h.generate(body, cursor)).text());
    assert.deepEqual(parse(await (await h.replay(body.chatId, cursor)).text()), again);
    assert.equal(h.db.rows.slice(start[2]).some(row => row.metadata?.stoppedByUser), false, 'a provider failure is not a user action');
    assert.doesNotMatch(initial.lines.join('\n'), /turn_stopped/);
    const visibleError = initial.frames.find(x => x.type === 'error');
    assert.ok(visibleError);
    assert.equal(resumed.frames.find(x => x.type === 'error')?.error, visibleError.error);
    assert.equal(again.frames.find(x => x.type === 'error')?.error, visibleError.error);
    for (const response of [initial, resumed, again]) {
      assert.doesNotMatch(response.lines.join('\n'), /offline-test-internal-detail/);
      assert.equal(response.frames.filter(x => x.type === 'error').length, 1);
    }
    terminal(initial);
    terminal(resumed);
    terminal(again);
    assert.deepEqual(delta(start).slice(0, 2), [1, 1]);
  } finally {
    gate.resolve();
    h.control.reply = original;
  }
});

test('generate HTTP: an explicitly refused public lookup cannot run on a retry, even with a pasted URL', async () => {
  const start = effects();
  const body = turn('no-public', {
    chatId: undefined, enableWebGrounding: true, prompt: 'Busca la información en la web',
    webGroundingQuery: 'Sin buscar en la web, dame un ejemplo de hoy sobre ' + fixtureUrl,
  });
  for (const fields of [{}, { streamId: 'other-stream' }, { disableWebSearch: true, webGroundingQuery: fixtureUrl }]) {
    const response = await h.generate({ ...body, ...fields });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, 'public_web_grounding_disabled');
  }
  assert.deepEqual(delta(start), [0, 0, 0, 0, 0]);
});

test('generate HTTP: public web uses just the current query, one final sentinel and one lookup across retries', async () => {
  const start = effects();
  const body = turn('public', {
    chatId: undefined, webSearchMode: 'auto', enableWebGrounding: true,
    prompt: 'Borrador ajeno de prueba, ruido privado',
    webGroundingQuery: 'Lee el atlas de prueba aquí ' + fixtureUrl,
  });
  for (const fields of [{ chatId: 'chat-1' }, { webGroundingQuery: '' }, { streamId: undefined }]) {
    const rejected = await h.generate({ ...body, ...fields });
    assert.equal(rejected.status, 400);
    await rejected.text();
  }
  assert.deepEqual(delta(start), [0, 0, 0, 0, 0]);
  const send = async () => {
    const res = await h.generate(body);
    const output = parse(await res.text());
    assert.equal(res.status, 200);
    terminal(output);
    assert.equal(output.text, fixtureAnswer);
    assert.equal(output.frames.filter(frame => frame.type === 'usage').length, 1);
    assert.equal(output.frames.filter(frame => frame.type === 'web_sources').length, 1);
    assert.doesNotMatch(output.lines.join('\n'), /Nimbo|Cúmulo|ruido privado/);
  };
  await Promise.all([send(), send()]);
  await send();
  const model = h.generations[start[0]];
  assert.equal(model.chatId, null);
  assert.equal(model.deferredClose, true);
  assert.deepEqual(JSON.parse(model.context)[0].map(x => x.role), ['system', 'user']);
  assert.equal(JSON.parse(model.context)[0][1].content, body.webGroundingQuery);
  assert.match(model.context, /PUBLIC WEB READ-ONLY/);
  assert.match(model.context, /ficticio de 71/);
  assert.doesNotMatch(model.context, /Nimbo|Cúmulo|ruido privado/);
  assert.deepEqual(delta(start), [1, 1, 0, 1, 1]);
});

for (const mode of ['other-chat', 'ambiguous', 'exact', 'legacy']) test(
  'generate HTTP: a Stop is scoped to its chat even if stream ids collide (' + mode + ')',
  { timeout: 12000 }, async () => {
    h.db.chats.add('chat-2');
    const body = turn('stop-' + mode);
    const reply = h.control.reply;
    const gate = Promise.withResolvers();
    const started = new Map(['chat-1', 'chat-2'].map(chat => [chat, Promise.withResolvers()]));
    const signals = new Map();
    const responses = [];
    const stop = async args => {
      const res = await h.post('/api/ai/stop-stream', { streamId: body.streamId, ...args });
      assert.equal(res.status, 200);
      return (await res.json()).stopped;
    };
    h.db.chats.add('chat-2');
    h.control.reply = async ({ chatId, signal, send }) => {
      signals.set(chatId, signal);
      send('Inicio ' + chatId);
      started.get(chatId).resolve();
      await gate.promise;
      if (!signal.aborted) send(' terminado');
      return 'Inicio ' + chatId + (signal.aborted ? '' : ' terminado');
    };
    try {
      const chats = ['chat-1'];
      if (mode === 'ambiguous' || mode === 'exact') chats.push('chat-2');
      for (const chatId of chats) {
        const response = await h.generate({ ...body, chatId });
        assert.equal(response.status, 200);
        responses.push(response);
        await started.get(chatId).promise;
        assert.ok(signals.get(chatId) instanceof AbortSignal);
      }
      if (mode === 'legacy') assert.equal(await stop({}), true);
      if (mode === 'ambiguous') assert.equal(await stop({}), false);
      if (mode === 'other-chat') assert.equal(await stop({ chatId: 'chat-2' }), false);
      if (mode === 'exact') assert.equal(await stop({ chatId: 'chat-1' }), true);
      assert.equal(signals.get('chat-1').aborted, mode === 'legacy' || mode === 'exact');
      if (chats.length === 2) assert.equal(signals.get('chat-2').aborted, false);
      gate.resolve();
      for (const [i, response] of responses.entries()) {
        const output = parse(await response.text());
        if (!signals.get(chats[i]).aborted) {
          terminal(output);
          assert.equal(output.text, 'Inicio ' + chats[i] + ' terminado');
        }
      }
    } finally {
      gate.resolve();
      h.control.reply = reply;
      await Promise.allSettled(responses.filter(res => !res.bodyUsed).map(res => res.text()));
    }
  },
);

test('generate HTTP: another request key must not displace a live Stop in the same chat', { timeout: 12000 }, async () => {
  const body = turn('same-chat-stop');
  const reply = h.control.reply;
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const signals = [];
  const responses = [];
  h.control.reply = async ({ signal, send }) => {
    signals.push(signal);
    send('Contenido');
    started.resolve();
    if (signals.length === 1) await gate.promise;
    return 'Contenido';
  };
  try {
    const first = await h.generate(body);
    responses.push(first);
    await started.promise;
    const collision = await h.generate({ ...body, idempotencyKey: 'different-live-turn' });
    responses.push(collision);
    assert.equal(collision.status, 409);
    assert.equal((await collision.json()).error, 'stream_in_progress');
    assert.equal(signals.length, 1);
    const target = { streamId: body.streamId, chatId: body.chatId, scope: 'chat' };
    const stale = await h.post('/api/ai/stop-stream', { ...target, idempotencyKey: 'different-live-turn' });
    assert.equal((await stale.json()).stopped, false);
    assert.equal(signals[0].aborted, false);
    const stop = await h.post('/api/ai/stop-stream', target);
    assert.equal((await stop.json()).stopped, true);
    assert.equal(signals[0].aborted, true);
  } finally {
    gate.resolve();
    h.control.reply = reply;
    await Promise.allSettled(responses.filter(res => !res.bodyUsed).map(res => res.text()));
  }
});

for (const outcome of ['reject', 'resolve']) test(
  'generate HTTP: stopping freezes a corrected draft for owner, follower and replay after late ' + outcome,
  { timeout: 18_000 }, async () => {
    const start = effects();
    const body = turn('explicit-stop-' + outcome, { progressProtocol: 2 });
    const reply = h.control.reply;
    const gate = Promise.withResolvers();
    const prefix = 'Parte confirmada';
    const forbidden = /adicional|respuesta tardía|reescritura|callback posterior|sse_abort/i;
    let follower;
    h.control.reply = async ({ signal, send, replace }) => {
      send('Borrador');
      replace(prefix);
      signal.addEventListener('abort', () => send(' callback posterior'), { once: true });
      await gate.promise;
      send(' adicional');
      replace('reescritura');
      if (outcome === 'reject') throw Object.assign(new Error('stopped'), { name: 'AbortError' });
      return 'respuesta tardía';
    };
    const verify = raw => {
      const result = parse(raw);
      terminal(result);
      assert.doesNotMatch(raw, forbidden);
      assert.equal(result.text, prefix);
      assert.equal(result.frames.filter(f => f.type === 'turn_stopped' && f.stoppedByUser).length, 1);
    };
    try {
      const original = await h.generate(body);
      const reader = original.body.getReader();
      const decoder = new TextDecoder();
      let text = '';
      while (!text.includes(prefix)) {
        const { done, value } = await reader.read();
        assert.equal(done, false);
        text += decoder.decode(value, { stream: true });
      }
      const cursor = parse(text).cursor;
      assert.ok(cursor);
      follower = await h.generate(body, cursor);
      assert.equal(follower.status, 200);
      const readOnly = await h.replay(body.chatId, cursor);
      const stop = await h.post('/api/ai/stop-stream', { streamId: body.streamId, chatId: body.chatId });
      assert.equal((await stop.json()).stopped, true);
      gate.resolve();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
      verify(text);
      verify(await follower.text());
      verify(await readOnly.text());
      verify(await (await h.replay(body.chatId, cursor)).text());
      verify(await (await h.generate(body, cursor)).text());
      verify(await (await h.generate(body)).text());
      const persisted = h.db.rows.at(-1);
      assert.equal(persisted.content, prefix);
      assert.equal(persisted.metadata.stoppedByUser, true);
      assert.equal(persisted.metadata.stoppedEmpty, false);
      expectSavedActivity(persisted);
      // Older chat rows store the same metadata as JSON text.
      persisted.metadata = JSON.stringify(persisted.metadata);
      verify(await (await h.generate(body)).text());
      const snap = await require('../src/services/stream-cache').resume('owner', body.chatId);
      assert.equal(snap.status, 'cancelled');
      assert.equal(snap.content, prefix);
      assert.deepEqual(delta(start).slice(0, 3), [1, 1, 2]);
    } finally {
      gate.resolve();
      if (follower && !follower.bodyUsed) await follower.text();
      h.control.reply = reply;
    }
  },
);

test('generate HTTP: stop with no visible tokens records a user stop and one terminal event', { timeout: 16_000 }, async () => {
  const body = turn('stop-empty');
  const reply = h.control.reply;
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  h.control.reply = async ({ send }) => {
    started.resolve();
    await gate.promise;
    send('too late');
    return 'too late';
  };
  try {
    const original = await h.generate(body);
    await started.promise;
    const stop = await h.post('/api/ai/stop-stream', { chatId: body.chatId, streamId: body.streamId });
    assert.equal((await stop.json()).stopped, true);
    gate.resolve();
    const output = parse(await original.text());
    terminal(output);
    assert.equal(output.frames.filter(f => f.type === 'turn_stopped').length, 1);
    assert.equal(output.text, '');
    assert.equal(h.db.rows.at(-1).content, require('../src/services/chat-abort-persistence').STOPPED_BY_USER_MARKER);
    assert.equal(h.db.rows.at(-1).metadata.stoppedByUser, true);
    assert.equal(h.db.rows.at(-1).metadata.stoppedEmpty, true);
    for (const cursor of [undefined, output.cursor]) {
      const replay = parse(await (await h.generate(body, cursor)).text());
      terminal(replay);
      assert.equal(replay.text, '', 'placeholder must not become model output');
      assert.equal(replay.frames.filter(f => f.type === 'turn_stopped').length, 1);
    }
  } finally {
    gate.resolve();
    h.control.reply = reply;
  }
});

test('generate HTTP: public web Stop reaches a waiting follower and later retry without a fresh lookup', { timeout: 16_000 }, async () => {
  const start = effects();
  const body = turn('stopped-public', {
    chatId: undefined, webSearchMode: 'auto', enableWebGrounding: true,
    webGroundingQuery: 'Consulta de prueba ' + fixtureUrl,
  });
  const reply = h.control.reply;
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  h.control.reply = async ({ send }) => {
    started.resolve();
    await gate.promise;
    send('fuera de plazo');
    return 'fuera de plazo';
  };
  try {
    const original = await h.generate(body);
    await started.promise;
    const follower = await h.generate(body);
    const stop = await h.post('/api/ai/stop-stream', { streamId: body.streamId });
    assert.equal((await stop.json()).stopped, true);
    gate.resolve();
    const ownerText = await original.text();
    const copyText = await follower.text();
    const retryText = await (await h.generate(body)).text();
    for (const raw of [ownerText, copyText, retryText]) {
      const output = parse(raw);
      terminal(output);
      assert.equal(output.frames.filter(f => f.type === 'turn_stopped').length, 1);
      assert.doesNotMatch(raw, /fuera de plazo|sse_abort/);
    }
    assert.deepEqual(delta(start).slice(0, 3), [1, 1, 0]);
  } finally {
    gate.resolve();
    h.control.reply = reply;
  }
});

for (const mode of ['dedicated', 'public']) test('generate HTTP: cancel during web read skips model and late sources in ' + mode, { timeout: 16_000 }, async () => {
  const start = effects();
  const body = turn('read-stop-' + mode, mode === 'public' ? {
    chatId: undefined, webSearchMode: 'auto', enableWebGrounding: true,
    webGroundingQuery: 'Consulta ficticia ' + fixtureUrl,
  } : {});
  const read = h.control.read;
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  h.control.read = async url => {
    started.resolve();
    // The reader can complete after the abort signal even if it honored it.
    await gate.promise;
    return { title: 'Resultado posterior', url, status: 200, text: 'No se debe atribuir.' };
  };
  try {
    const response = h.generate(body);
    await started.promise;
    const signal = h.reads.at(-1).signal;
    const stop = await h.post('/api/ai/stop-stream', { streamId: body.streamId });
    assert.equal((await stop.json()).stopped, true);
    assert.equal(signal.aborted, true);
    gate.resolve();
    const raw = await (await response).text();
    const result = parse(raw);
    terminal(result);
    assert.equal(result.frames.filter(f => f.type === 'turn_stopped').length, 1);
    assert.doesNotMatch(raw, /Resultado posterior|No se debe atribuir|sse_abort/);
    assert.deepEqual(delta(start).slice(0, 3), [0, 1, mode === 'public' ? 0 : 2]);
  } finally {
    gate.resolve();
    h.control.read = read;
  }
});

for (const outcome of ['loaded', 'failed']) {
  test('Stop during conversation prefetch closes once without reading or generating (' + outcome + ')', { timeout: 12_000 }, async () => {
    const body = turn('prefetch-' + outcome);
    const query = h.prisma.chat.findUnique;
    const entered = Promise.withResolvers();
    const gate = Promise.withResolvers();
    const effects = () => [h.reads.length, h.generations.length, h.counts.usage];
    const before = effects();
    h.prisma.chat.findUnique = async options => {
      if (options.select?.project) {
        entered.resolve();
        await gate.promise;
        if (outcome === 'failed') throw new Error('Fallo sintético privado durante la lectura');
      }
      return query(options);
    };
    try {
      const owner = await h.generate(body);
      const initial = owner.text();
      await Promise.race([entered.promise, initial.then(() => assert.fail('gate missed'))]);
      const cursor = owner.headers.get('x-stream-cursor');
      assert.ok(cursor);
      const follower = await h.generate(body, cursor);
      assert.equal(follower.status, 200);
      const readOnly = await h.replay(body.chatId, cursor);
      const stop = await h.post('/api/ai/stop-stream', { chatId: body.chatId, streamId: body.streamId });
      assert.equal((await stop.json()).stopped, true);
      const verify = raw => {
        const output = parse(raw);
        terminal(output);
        assert.equal(output.frames.filter(f => f.type === 'turn_stopped').length, 1);
        assert.equal(output.frames.some(f => f.type === 'error'), false);
        assert.equal(output.text, '');
      };
      verify(await initial);
      verify(await follower.text());
      verify(await readOnly.text());
      verify(await (await h.replay(body.chatId, cursor)).text());
      assert.equal(h.db.rows.at(-1).metadata.stoppedEmpty, true);
      const rows = h.db.rows.length;
      const checked = h.counts.quota;
      for (const position of [cursor, undefined]) verify(await (await h.generate(body, position)).text());
      gate.resolve();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(h.db.rows.length, rows);
      assert.equal(h.counts.quota, checked);
      assert.deepEqual(effects(), before);
    } finally {
      gate.resolve();
      h.prisma.chat.findUnique = query;
    }
  });
}
