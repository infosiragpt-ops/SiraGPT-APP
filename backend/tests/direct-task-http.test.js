'use strict';

/**
 * A voice, a song or a web page belongs to its chat, not to the page that
 * asked for it. The real /api/ai and /api/agent routes run here; the
 * providers, the account and the database are local fixtures.
 */
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
console.log = console.info = console.warn = console.error = () => {};
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');
const { generateHttpApp } = require('./helpers/generate-http-app');

const PAGE = `<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width"><title>Café</title><style>body{color:#111;background:#fff}@media(max-width:600px){main{padding:8px}}</style></head><body><header><nav><a href="#menu">Menú</a></nav></header><main><h1>Café Luna</h1><section id="menu"><h2>Menú</h2><p>${'Café de altura. '.repeat(60)}</p><button>Reservar</button></section></main><footer aria-label="Lugar">Lima</footer><script>document.querySelector('button').addEventListener('click', () => alert('Listo'))</script></body></html>`;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, what) {
  for (let i = 0; i < 400; i += 1) {
    const value = await read();
    if (value) return value;
    await wait(10);
  }
  throw new Error(`never happened: ${what}`);
}

let h; let tasks; let direct; let store; let provider; let charged; let saves; let titles; let count = 0;
before(async () => {
  h = await generateHttpApp();
  tasks = require('../src/routes/agent-task').INTERNAL;
  direct = require('../src/services/agents/direct-task');
  store = require('../src/services/agents/task-store');

  // The chat's messages, with the filters the task store really sends.
  const chat = { id: 'chat-1', userId: 'owner', deletedAt: null, title: 'Nuevo chat' };
  const matches = (row, where) => Object.entries(where).every(([key, value]) => {
    if (value === undefined) return true;
    if (key === 'AND') return value.every((filter) => matches(row, filter));
    if (key === 'metadata') return isDeepStrictEqual(value.path ? row.metadata?.[value.path[0]] : row.metadata, value.equals);
    if (key === 'chat') return row.chatId === chat.id && matches(chat, value);
    if (key === 'messages') return h.db.rows.some((message) => message.chatId === row.id && matches(message, value.some));
    if (value?.in) return value.in.includes(row[key]);
    return (row[key] ?? null) === value;
  });
  Object.assign(h.prisma.message, {
    findMany: async ({ where, take }) => structuredClone(h.db.rows.filter((row) => matches(row, where)).slice(0, take)),
    findFirst: async ({ where }) => structuredClone(h.db.rows.find((row) => matches(row, where)) || null),
    create: async ({ data }) => {
      const row = { deletedAt: null, timestamp: new Date(), ...structuredClone(data), id: data.id || `row-${count += 1}` };
      assert.ok(!h.db.rows.some(({ id }) => id === row.id), 'written once');
      h.db.rows.push(row);
      return row;
    },
    update: async ({ where, data }) => {
      const row = h.db.rows.find((one) => matches(one, where));
      if (!row) throw Object.assign(new Error('missing'), { code: 'P2025' });
      await saves?.(row, data);
      return Object.assign(row, structuredClone(data));
    },
  });
  Object.assign(h.prisma.chat, {
    findFirst: async ({ where, include }) => (matches(chat, { id: where.id, userId: where.userId })
      ? { ...chat, ...(include?.messages ? { messages: structuredClone(h.db.rows) } : {}) } : null),
    findUnique: async ({ where }) => ({ ...chat, id: where.id, userId: where.id === chat.id ? 'owner' : 'other' }),
    update: async ({ data }) => { if (data.title) titles.push(data.title); return {}; },
  });
  h.prisma.$transaction = async (fn) => fn({ ...h.prisma, $transaction: undefined, $queryRaw: async () => [{ id: chat.id }] });
  require('../src/services/usage-service').recordUsage = async (userId, model) => { charged.push([userId, model]); };

  // The engines. Each one waits for the test and obeys its signal.
  const engine = (file) => async (input) => {
    provider.asked.push(input);
    await new Promise((resolve, reject) => {
      provider.finish = resolve;
      provider.fail = (code) => reject(Object.assign(new Error('engine sk-secret-value said no'), { code }));
      input.signal.addEventListener('abort', () => { provider.aborted += 1; reject(input.signal.reason); }, { once: true });
      if (provider.instant) resolve();
    });
    return { audioPath: '/nowhere', audioUrl: `/uploads/audio/${file}`, filename: file, mime: 'audio/mpeg', format: 'mp3', sizeBytes: 9000, durationSeconds: 20 };
  };
  const ai = (name) => require(`../src/services/ai/${name}`);
  Object.assign(ai('elevenlabs-tts'), { isElevenLabsConfigured: () => true, generateSpeechFile: engine('voz.mp3') });
  Object.assign(ai('gemini-tts'), { isGeminiTtsConfigured: () => false });
  Object.assign(ai('voicestudio-client'), { isConfigured: () => false });
  Object.assign(ai('elevenlabs-music'), { isElevenLabsConfigured: () => true, generateMusicFile: engine('tema.mp3') });
  for (const [name, check] of [['suno-music', 'isSunoConfigured'], ['minimax-music', 'isMinimaxConfigured'],
    ['openrouter-music', 'isOpenRouterMusicConfigured'], ['lyria-music', 'isLyriaConfigured']]) ai(name)[check] = () => false;
  h.control.reply = async ({ signal, fail, ...input }) => {
    provider.asked.push(input);
    await new Promise((resolve, reject) => {
      provider.finish = resolve;
      signal.addEventListener('abort', () => { provider.aborted += 1; reject(signal.reason); }, { once: true });
      if (provider.instant || provider.says) resolve();
    });
    const draft = provider.drafts?.shift();
    if (provider.says || draft === null) return fail({ message: provider.says || 'cortado', code: 'provider_credits', recovered: false });
    return `\`\`\`html\n${draft || PAGE}\n\`\`\``;
  };
});
after(async () => { await h.close(); });
beforeEach(async () => {
  await direct.closeDirectTasks({ graceMs: 0 });
  h.db.rows.length = 0;
  [charged, titles, saves] = [[], [], null];
  provider = { asked: [], aborted: 0 };
});

const requests = {
  speech: ['/api/ai/generate-speech', (goal) => ({ text: goal, language: 'Spanish' })],
  music: ['/api/ai/generate-music', (goal) => ({ text: goal, durationSeconds: 20 })],
  webdev: ['/api/ai/generate-webdev', (goal) => ({ prompt: goal, provider: 'DeepSeek', model: 'deepseek-v4-flash' })],
};
async function launch(kind, fields = {}, goal = 'Buenos días, equipo.') {
  const [url, body] = requests[kind];
  const res = await h.api(url, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...body(goal), chatId: 'chat-1', background: true, idempotencyKey: `key-${count += 1}`, ...fields }) });
  return { status: res.status, body: await res.json() };
}
const card = ({ content }) => JSON.parse(content.split('\n')[1]);
const question = () => h.db.rows.filter(({ role }) => role === 'USER');
const reply = () => h.db.rows.filter(({ role }) => role === 'ASSISTANT').at(-1);
const task = async (id) => (await h.api(`/api/agent/task/${id}`)).json();
const ended = (id) => until(async () => { const t = await task(id); return t.status !== 'running' && t; }, 'the end of the task');
const opened = async () => (await (await h.api('/api/chats/chat-1')).json()).chat.messages.at(-1);
const stop = async (id) => (await h.api(`/api/agent/task/${id}/cancel`, { method: 'POST' })).json();

for (const [kind, running, finished] of [
  ['speech', 'Generando audio', 'Audio generado'],
  ['music', 'Componiendo música', 'Música generada'],
  ['webdev', 'Creando la página web', 'Página web creada'],
]) {
  test(`${kind}: the answer is made in the chat while nobody waits for it`, async () => {
    const { status, body } = await launch(kind);
    assert.equal(status, 202);
    // At once: the question and the card that says what is being made.
    assert.deepEqual(h.db.rows.map(({ id, role }) => [id, role]), [[body.userMessageId, 'USER'], [body.assistantMessageId, 'ASSISTANT']]);
    assert.equal(question()[0].content, 'Buenos días, equipo.');
    assert.equal(reply().content, body.content);
    assert.deepEqual(card(reply()).steps.map(({ label, status: s }) => [label, s]), [[running, 'running']]);
    assert.equal(reply().metadata.status, 'running');
    assert.equal((await task(body.taskId)).status, 'running');
    assert.deepEqual(charged, []);

    // Saved first, announced after: a page that hears the end finds the reply.
    let seen;
    saves = (row) => { if (row.role === 'ASSISTANT') seen = store.getTaskSnapshotForUser(body.taskId, 'owner').status; };
    await until(() => provider.finish, 'the engine at work');
    provider.finish();
    const end = await ended(body.taskId);
    assert.equal(seen, 'running');
    assert.equal(end.status, 'completed');
    assert.deepEqual(end.streamState.steps.map(({ label, status: s }) => [label, s]), [[finished, 'done']]);
    assert.equal(reply().metadata.status, 'completed');
    // What a person who opens the chat later receives.
    const later = await opened();
    if (kind === 'webdev') assert.match(later.content, /^```html\n<!doctype html>[^]*Café Luna/);
    else {
      const [artifact] = card(later).artifacts;
      assert.deepEqual([artifact.kind, artifact.category, artifact.format], [kind, 'audio', 'mp3']);
      assert.match(artifact.model, /ElevenLabs/); // the engine the person chose is named in its player
    }
    await until(() => charged.length, 'the usage');
    assert.equal(charged.length, 1);
    assert.equal(titles.length, 1);
    assert.equal(h.db.rows.length, 2);
  });
}

test('Stop reaches the engine at once, from any page, and the chat says so', async () => {
  for (const kind of Object.keys(requests)) {
    h.db.rows.length = 0;
    provider.aborted = 0;
    const { body } = await launch(kind);
    await until(() => provider.finish, 'the engine at work');
    assert.equal((await stop(body.taskId)).ok, true);
    assert.equal(provider.aborted, 1, kind);
    await until(() => reply().metadata.status === 'cancelled', 'the closed card');
    assert.equal((await task(body.taskId)).status, 'cancelled');
    assert.equal(card(reply()).done, true);
    assert.deepEqual(card(reply()).artifacts, []);
    assert.equal(h.db.rows.length, 2);
    provider.finish = null;
  }
  assert.deepEqual(charged, []);
});

test('a Stop that arrives while the finished answer is being saved changes nothing', async () => {
  const { body } = await launch('speech');
  let open;
  saves = () => new Promise((resolve) => { open = resolve; });
  await until(() => provider.finish, 'the engine at work');
  provider.finish();
  await until(() => open, 'the answer being saved');
  assert.equal((await stop(body.taskId)).already, true);
  open();
  assert.equal((await ended(body.taskId)).status, 'completed');
  assert.equal(reply().metadata.status, 'completed');
  await until(() => charged.length === 1, 'the usage');
});

test('a failure says what happened without naming a company, and is never charged', async () => {
  for (const [kind, code, text] of [
    ['speech', 'API_ERROR', /No se pudo generar el audio/],
    ['speech', 'VOICESTUDIO_BUSY', /Sira Voz está ocupado/],
    ['music', 'INSUFFICIENT_CREDITS', /créditos suficientes/],
    ['music', 'MODEL_NOT_FOUND', /modelo de música elegido no está disponible/],
    ['music', 'PROMPT_REJECTED', /No se pudo generar la música/],
  ]) {
    h.db.rows.length = 0;
    provider = { asked: [], aborted: 0 };
    const { body } = await launch(kind);
    await until(() => provider.fail, 'the engine at work');
    provider.fail(code);
    const end = await ended(body.taskId);
    assert.equal(end.status, 'error', code);
    assert.match(end.streamState.error, text);
    assert.match(card(reply()).error, text);
    assert.doesNotMatch(JSON.stringify([end, reply()]), /sk-secret-value|said no/);
  }
  assert.deepEqual(charged, []);
});

test('web page: when the chosen model cannot answer, its own words are the reply', async () => {
  provider.says = 'DeepSeek V4 Flash no pudo responder: se quedó sin saldo. No cambié de modelo.';
  const { body } = await launch('webdev');
  assert.equal((await ended(body.taskId)).status, 'error');
  assert.equal((await opened()).content, provider.says);
  assert.equal(reply().metadata.status, 'error');
  assert.deepEqual(charged, []);
});

test('web page: the model that wrote it corrects it, and a correction that fails leaves the first version', async () => {
  const draft = PAGE.replace(/<script>.*<\/script>/, '').replace('Café Luna', 'Primera versión');
  for (const [drafts, title] of [[[draft, PAGE], /Café Luna/], [[draft, null], /Primera versión/], [[draft, '<p>roto</p>'], /Primera versión/]]) {
    h.db.rows.length = 0;
    provider = { asked: [], aborted: 0, instant: true, drafts };
    const { body } = await launch('webdev');
    assert.equal((await ended(body.taskId)).status, 'completed');
    assert.match(reply().content, title);
    assert.equal(provider.asked.length, 2);
    assert.match(provider.asked[1].context, /Primera versión[^]*missing_script|missing_script[^]*Primera versión/);
  }
});

test('a server that restarts closes the card instead of leaving it working for ever', async () => {
  const { body } = await launch('music');
  await until(() => provider.finish, 'the engine at work');
  await direct.closeDirectTasks({ graceMs: 5 });
  assert.equal(provider.aborted, 1);
  assert.equal((await task(body.taskId)).status, 'error');
  assert.match(card(reply()).error, /El servidor se reinició antes de terminar/);
  assert.deepEqual(charged, []);

  // What is almost ready is let finish.
  h.db.rows.length = 0;
  provider = { asked: [], aborted: 0 };
  const second = await launch('music');
  await until(() => provider.finish, 'the engine at work');
  setTimeout(() => provider.finish(), 30);
  await direct.closeDirectTasks({ graceMs: 2000 });
  assert.equal((await task(second.body.taskId)).status, 'completed');
});

test('the same request sent twice makes one answer', async () => {
  const [one, two] = await Promise.all([
    launch('speech', { idempotencyKey: 'twice' }), launch('speech', { idempotencyKey: 'twice' }),
  ]);
  assert.deepEqual([one.status, two.status], [202, 202]);
  assert.equal(one.body.taskId, two.body.taskId);
  assert.equal(one.body.assistantMessageId, two.body.assistantMessageId);
  await until(() => provider.finish, 'the engine at work');
  assert.equal(provider.asked.length, 1);
  assert.equal(h.db.rows.length, 2);
  // Another text with the same key is not the same request.
  const other = await launch('speech', { idempotencyKey: 'twice' }, 'Otro texto.');
  assert.equal(other.status, 409);
  provider.finish();
  await ended(one.body.taskId);
  await until(() => charged.length === 1, 'the usage');
});

test('a request that cannot start leaves nothing in the chat, and says so again if repeated', async () => {
  h.db.chats.delete('chat-2');
  for (const kind of ['speech', 'webdev']) {
    for (let i = 0; i < 2; i += 1) {
      const { status, body } = await launch(kind, { chatId: 'chat-2', idempotencyKey: `gone-${kind}` });
      assert.equal(status, 404, kind);
      assert.equal(body.taskId, undefined);
    }
  }
  assert.equal(h.db.rows.length, 0);
  assert.equal(provider.asked.length, 0);
  // A refusal gives its place back.
  provider.instant = true;
  for (let i = 0; i < 6; i += 1) {
    const { status, body } = await launch('speech');
    assert.equal(status, 202);
    await ended(body.taskId);
  }
});

test('three at once for each person: the fourth waits its turn, and Stop frees a place', async () => {
  const three = [];
  for (const kind of Object.keys(requests)) three.push((await launch(kind)).body.taskId);
  await until(() => provider.asked.length === 3, 'the three engines at work');
  const fourth = await launch('speech');
  assert.deepEqual([fourth.status, fourth.body.code], [429, 'inflight_cap']);
  assert.match(fourth.body.error, /[a-z]/);
  assert.equal(h.db.rows.length, 6, 'nothing of the fourth is left in the chat');
  assert.equal((await stop(three.shift())).ok, true);
  const again = await launch('speech');
  assert.equal(again.status, 202);
  for (const id of [...three, again.body.taskId]) await stop(id);
});

test('an edited question stays where it is, with its new words', async () => {
  h.db.rows.push({ id: 'asked', chatId: 'chat-1', role: 'USER', content: 'Buenas tardes, equipo.', deletedAt: null, files: null,
    metadata: { source: 'agent-task-user', taskId: 'an-old-task', fileIds: [] }, timestamp: new Date() });
  provider.instant = true;
  const { status, body } = await launch('speech', { regenerate: true, userMessageId: 'asked' }, 'Buenas tardes, equipo.');
  assert.equal(status, 202);
  assert.equal(body.userMessageId, 'asked');
  await ended(body.taskId);
  assert.deepEqual(h.db.rows.map(({ id, role }) => [id, role]), [['asked', 'USER'], [body.assistantMessageId, 'ASSISTANT']]);
  assert.equal(question()[0].content, 'Buenas tardes, equipo.');
  assert.equal(provider.asked[0].text, 'Buenas tardes, equipo.');
});

test('the engine receives the whole text', async () => {
  const text = `${'Una frase larga que se lee en voz alta. '.repeat(110)}Fin.`;
  provider.instant = true;
  const { body } = await launch('speech', {}, text);
  await ended(body.taskId);
  assert.equal(provider.asked[0].text, text);
  assert.equal(question()[0].content, text);
});

test('a page of an earlier version still gets the finished answer in the same request', async () => {
  provider.instant = true;
  for (const kind of ['speech', 'music']) {
    const { status, body } = await launch(kind, { background: undefined, idempotencyKey: undefined });
    assert.equal(status, 200, kind);
    assert.equal(body.taskId, undefined);
    assert.equal(body.artifact.kind, kind);
    assert.match(body.content, /^```agent-task-state/);
  }
  const [url, fields] = requests.webdev;
  const res = await h.post(url, { ...fields('Una página para mi café'), chatId: 'chat-1' });
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /Café Luna/);
  assert.match(text, /data: \[DONE\]/);
});
