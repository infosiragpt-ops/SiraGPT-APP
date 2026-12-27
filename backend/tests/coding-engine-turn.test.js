'use strict';

/**
 * A turn of the chat in Coding, with an engine written here: what the backend
 * asks of it, allows it and makes of its answer. The real bundle has its own
 * tests (backend/engines/opencode/test).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { PassThrough } = require('node:stream');

const engineTurn = require('../src/services/codex/engine/turn');
const { conversationOnly } = require('../src/services/agents/conversation-history');
const { runAgenticChat } = require('../src/services/agentic-chat-stream');
const { accountOf, PROGRAMMER } = require('./helpers/programming-account');

const { runCodingTurn } = engineTurn;
test.after(() => { engineTurn.runCodingTurn = runCodingTurn; });

const PROJECT = { id: 'p1', userId: 'u1', chatId: 'c1', status: 'ready' };
const ROOT = '/workspace/projects/p1';
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const chat = (...said) => said.map((content, i) => ({ role: i % 2 ? 'assistant' : 'user', content }));

/**
 * `engine(e)` plays the engine: `e.model()` asks the model, `e.use(name, input, end)`
 * asks for permission and tells how the tool ended, `e.say(text)` writes the answer.
 */
async function turn(engine, { query = 'Revisa el proyecto', files = {}, answers = [], memory = null, permission = 'workspace', history = [], signal, toolCallMode = 'native', workMs, projectTools, prisma = PROGRAMMER, ...more } = {}) {
  const asked = [];
  const told = [];
  const saved = [];
  let removed = 0;
  let calls = 0;
  const host = { async run({ options, turn: message, handlers, signal: stop }) {
    asked.push({ options, ...message });
    const event = (type, data, child = false) => handlers.onEvent({ type, data, child });
    event('sira.session', { sessionID: message.sessionID ?? 's1' });
    const e = {
      message, options, handlers, event, stop,
      async model(messages = []) {
        const chunks = [];
        await handlers.model({ body: { messages }, main: true }, { signal: stop, progress: (chunk) => chunks.push(chunk) });
        return chunks;
      },
      async use(name, input, end = {}, id = `t${++calls}`) {
        event('session.step.started', {});
        event('session.tool.input.started', { name });
        const verdict = await handlers.gate({ call: id, name, input, agent: 'build' });
        told.push([name, verdict]);
        if (verdict.allow) {
          await end.does?.(verdict);
          event(end.error ? 'session.tool.failed' : 'session.tool.success', { id, ...end });
        }
        event('session.step.ended', {});
        return verdict;
      },
      say(text) {
        event('session.step.started', {});
        event('session.text.ended', { text });
        event('session.step.ended', {});
      },
    };
    return await engine(e, asked.length - 1) ?? { outcome: 'succeeded', sessionID: 's1' };
  } };
  const memoryOf = () => ({ database: '/x/chat.sqlite', read: async () => memory, write: async (state) => { saved.push(state); }, remove: async () => { removed++; } });
  engineTurn.runCodingTurn = (client, loop, context) => runCodingTurn(client, loop, context, { host, memoryOf, ...(workMs ? { workMs } : {}) });

  const runner = {
    async readEditorFile(_id, name) {
      if (!(name in files)) throw Object.assign(new Error('no'), { body: { error: 'file_not_found' } });
      return { ok: true, path: name, content: files[name], sizeBytes: Buffer.byteLength(files[name]), revision: sha(files[name]) };
    },
    exec: async () => ({ ok: true, stdout: '', exitCode: 0 }),
  };
  const requests = [];
  const create = async (request) => {
    requests.push(request);
    const next = answers[requests.length - 1] ?? { text: 'ok' };
    if (next instanceof Error) throw next;
    const calls_ = (next.calls ?? []).map(([name, args], i) => ({ id: `m${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }));
    return { choices: [{ message: { role: 'assistant', content: next.text ?? null, ...(calls_.length ? { tool_calls: calls_ } : {}) }, finish_reason: calls_.length ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 1 } };
  };
  const res = Object.assign(new PassThrough(), { setHeader() {} });
  res.resume();
  const result = await runAgenticChat({
    openai: { chat: { completions: { create } } }, model: 'grok-4.7', provider: 'xAI', userQuery: query, res, history, toolsOverride: [], toolCallMode, signal, ...more,
    toolContext: { userId: 'u1', chatId: 'c1', prisma, permission, codingWorkspace: { projectId: 'p1' }, projectTools: { runner, binding: { findProjectForChat: async () => PROJECT }, ...projectTools } },
  });
  return { ...result, asked, told, saved, requests, removed: () => removed };
}

test('the engine gets the project, the chosen model and what the chat already said', async () => {
  const system = { role: 'system', content: 'Eres SiraGPT, usa python_exec.\n## Memoria del hilo (contexto comprimido)\nQuiere todo en azul.' };
  const { asked: [message], saved, finalAnswer, stoppedReason } = await turn(async (e) => { await e.model(); e.say('Listo: es un módulo.'); }, { query: 'Mira el proyecto', history: [system, ...chat('Hablemos de café', 'Sí, de café.')] });
  assert.equal(message.options.directory, ROOT);
  assert.equal(message.options.model.id, 'grok-4.7');
  assert.equal(message.agent, 'build');
  assert.match(message.text, /Mira el proyecto$/);
  assert.match(message.preamble, /de café/);
  assert.match(message.preamble, /todo en azul/);
  assert.doesNotMatch(message.preamble, /python_exec/);
  assert.equal(message.sessionID, undefined);
  assert.equal(saved[0].text, 'Mira el proyecto');
  assert.deepEqual([stoppedReason, finalAnswer], ['finalized', 'Listo: es un módulo.']);
});

test('the session goes on, and hears what was said without it', async () => {
  const { asked: [message] } = await turn(async (e) => { await e.model(); e.say('Sigo.'); }, { query: '¿Qué hace?', memory: { sessionID: 's7', heard: ['uno'] }, history: chat('uno', 'A', 'un chiste', 'Un circo.') });
  assert.equal(message.sessionID, 's7');
  assert.match(message.missed, /Un circo/);
  assert.doesNotMatch(message.missed, /\buno\b/);
});

test('what the engine does are actions of the chat, one at a time and in order', async () => {
  let open = 0;
  let most = 0;
  const does = async () => { most = Math.max(most, ++open); await new Promise(setImmediate); open--; };
  const { steps, told } = await turn(async (e) => {
    await e.model();
    await Promise.all([e.use('read', { path: 'a.js' }, { does, content: [{ text: 'Read file a.js, lines 1-1' }], metadata: { truncated: false } }), e.use('glob', { pattern: '*' }, { does }), e.use('shell', { command: 'ls', workdir: 'sub dir' }, { does, content: [{ text: 'x' }], metadata: { exit: 0 } })]);
    e.say('Miré el proyecto.');
  });
  assert.equal(most, 1);
  assert.deepEqual(steps.map(({ actions: [{ tool }] }) => tool), ['project_read', 'project_list', 'project_exec']);
  assert.equal(told.find(([name]) => name === 'shell')[1].input.command, "cd 'sub dir' || exit\nls");
});

test('secrets, other folders and commands without an end are refused before anything runs', async () => {
  const { told, steps } = await turn(async (e) => {
    await e.model();
    for (const [name, input] of [['read', { path: '.env' }], ['write', { path: '../otro/a.js', content: 'x' }], ['shell', { command: 'npm run dev' }], ['execute', { code: '1' }], ['shell', { command: 'cat .env' }]]) await e.use(name, input);
    e.say('No se puede.');
  });
  assert.deepEqual(told.map(([, { allow }]) => allow), [false, false, false, false, false]);
  assert.match(told[2][1].message, /project_preview_start/);
  assert.equal(told[4][1].message, told[0][1].message);
  assert.equal(steps.filter(({ actions }) => actions.length).length, 0);
});

test('Solo lectura: the engine plans, and nothing it asks for can change the project', async () => {
  const { asked: [message], told } = await turn(async (e) => {
    await e.model();
    await e.use('shell', { command: 'ls' });
    await e.use('write', { path: 'a.js', content: 'x' });
    e.say('Cambiaría a.js.');
  }, { permission: 'read', query: 'Cambia a.js' });
  assert.equal(message.agent, 'plan');
  assert.deepEqual(told.map(([, { allow }]) => allow), [false, false]);
  assert.match(told[0][1].message, /Solo lectura/);
  assert.equal(message.options.tools.some(({ name }) => /preview_start|open_pull_request/.test(name)), false);
});

test('a false claim goes back to the engine, and the user never reads it', async () => {
  const { asked, finalAnswer } = await turn(async (e, round) => {
    await e.model();
    if (round === 0) return void e.say('Revisé todo y las pruebas pasan sin un solo error. '.repeat(6));
    await e.use('shell', { command: 'npm test' }, { content: [{ text: '# tests 1\n# pass 1\n# fail 0' }], metadata: { exit: 0 } });
    return void e.say('Ahora sí: las pruebas pasan.');
  });
  assert.equal(asked.length, 2);
  assert.equal(asked[1].sessionID, 's1');
  assert.match(asked[1].text, /ninguna acción demuestra: las pruebas/);
  assert.equal(finalAnswer, 'Ahora sí: las pruebas pasan.');
});

test('a question ends the turn with its options', async () => {
  const ask = (fields) => turn(async (e) => { await e.model(); return { outcome: 'question', sessionID: 's1', question: { fields } }; });
  const color = { title: 'Color', description: '¿Qué color?', options: [{ label: 'Azul', description: 'frío' }, { label: 'Rojo' }] };
  const one = await ask([color]);
  assert.deepEqual([one.stoppedReason, one.clarification], ['clarification', { question: '¿Qué color?', options: [{ label: 'Azul' }, { label: 'Rojo' }] }]);
  assert.equal(one.finalAnswer, '¿Qué color?\n- **Azul**: frío\n- **Rojo**');
  const two = await ask([color, { title: 'Nombre', description: '¿Cómo se llama?' }]);
  assert.equal(two.clarification, null, 'buttons answer one question');
  assert.match(two.finalAnswer, /^1\. ¿Qué color\?[^]*\n\n2\. ¿Cómo se llama\?$/);
});

test('without the engine the turn is the one of before, as long as nothing was done', async () => {
  const before = { query: '¿Qué hace?', files: { 'a.js': 'module.exports = 1;' }, answers: [{ calls: [['project_read', { path: 'a.js' }]] }, { calls: [['finalize', { answer: 'Es un módulo que exporta un número.' }]] }] };
  const gone = (code) => async () => { throw Object.assign(new Error('x'), { code }); };
  for (const code of ['engine_unavailable', 'runner_without_engine', 'runner_unreachable']) {
    const { finalAnswer, removed } = await turn(gone(code), before);
    assert.equal(finalAnswer, 'Es un módulo que exporta un número.', code);
    assert.equal(removed(), 0);
  }
  const broken = await turn(gone('E_ENGINE_RPC'), before);
  assert.equal(broken.removed(), 1, 'a memory it cannot open would keep it out of the project for good');
  const prompted = await turn(async () => assert.fail('a model without tools of its own never reaches the engine'), { query: '¿Qué hace?', toolCallMode: 'prompted', answers: [{ text: 'Exporta un número.' }] });
  assert.equal(prompted.asked.length, 0);
});

test('once it began, the turn tells what happened instead of starting again', async () => {
  const cut = (code) => async (e) => { await e.model(); throw Object.assign(new Error('x'), { code }); };
  for (const [code, text] of [['engine_ended', /continúa/], ['runner_unreachable', /dejó de responder/], ['project_changed', /cambió mientras trabajaba/]]) {
    const { stoppedReason, finalAnswer, requests } = await turn(cut(code));
    assert.equal(stoppedReason, 'coding_interrupted');
    assert.match(finalAnswer, text);
    assert.equal(requests.length, 1);
  }
  const busy = await turn(async () => { throw Object.assign(new Error('x'), { code: 'engine_busy' }); });
  assert.match(busy.finalAnswer, /todavía está con otro pedido/);
  assert.equal(busy.requests.length, 0);
});

test('the permission taken away while it works stops the project, and says why', async () => {
  const account = { isAdmin: true };
  const prisma = { user: { findUnique: (query) => accountOf(account).user.findUnique(query) } };
  const refused = [];
  const { stoppedReason, finalAnswer } = await turn(async (e) => {
    await e.model();
    await e.handlers.project.authorize();
    account.isAdmin = false;
    await e.handlers.project.authorize().catch((error) => { refused.push(error.code); throw error; });
  }, { prisma });
  assert.deepEqual(refused, ['codex_forbidden']);
  assert.equal(stoppedReason, 'coding_interrupted');
  assert.match(finalAnswer, /ya no tiene permiso para programar/);
  assert.doesNotMatch(finalAnswer, /cambió/, 'the project did not change');
});

test('the failure of the model is the one the user reads, with its own name', async () => {
  const unpaid = Object.assign(new Error('402 Insufficient Balance'), { status: 402 });
  const { stoppedReason, modelError, requests } = await turn(async (e) => { await e.model().catch(() => {}); return { outcome: 'failed', sessionID: 's1', error: { message: 'x' } }; }, { answers: [unpaid], model: 'deepseek-v4-pro', provider: 'DeepSeek' });
  assert.equal(stoppedReason, 'model_error: 402 Insufficient Balance');
  assert.equal(modelError.reason, 'billing');
  assert.equal(requests.length, 1);
});

test('Detener is Detener, and the time of a turn does not count what a person takes to decide', async () => {
  const stop = new AbortController();
  const stopped = await turn(async (e) => { await e.model(); stop.abort(); throw Object.assign(new Error('aborted'), { code: 'ABORTED' }); }, { signal: stop.signal });
  assert.equal(stopped.stoppedReason, 'aborted');
  const late = await turn(async (e) => {
    await e.model();
    await new Promise((_resolve, reject) => { e.stop.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { code: 'ABORTED' }))); setTimeout(() => {}, 3_000); });
  }, { workMs: 60 });
  assert.equal(late.stoppedReason, 'coding_interrupted');
  assert.match(late.finalAnswer, /más tiempo del que dura un turno/);
});

test('what the platform tells its own agent is not part of the conversation', () => {
  const [summary, ...rest] = conversationOnly([{ role: 'system', content: 'Reglas.\n## Memoria del hilo (contexto comprimido)\nQuiere azul.' }, ...chat('hola', 'Hola.')]);
  assert.match(summary.content, /Quiere azul/);
  assert.doesNotMatch(summary.content, /Reglas/);
  assert.deepEqual(rest, chat('hola', 'Hola.'));
  assert.deepEqual(conversationOnly([{ role: 'system', content: 'Reglas.' }, ...chat('hola')]), chat('hola'));
});
