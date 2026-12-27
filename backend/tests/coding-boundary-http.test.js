'use strict';

// Where the chat ends and Coding begins, over the real /api/ai/generate. What
// is only answered creates no project and reaches no repository, whatever the
// page says of it; the account gate stays; and a project goes on in its chat.

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { codingHttpApp, codingBody, projectId, projectName, steps } = require('./helpers/coding-http-app');
const { parseStream } = require('./helpers/generate-http-app');
const analyses = require('./fixtures/long-analyses.json');

const ANSWER = 'Esta es la respuesta.';
const FORBIDDEN = 'La programación no está habilitada para esta cuenta.';
const ofProject = (name) => /^project_/.test(name);
let h, created, cloned, count = 0;

before(async () => {
  h = await codingHttpApp();
  process.env.ENCRYPTION_KEY = 'a'.repeat(64); // the helper empties the environment, and the accounts of GitHub are read with it
  h.prisma.codexProject.create = async (args) => { created.push(args); throw new Error('a project was created'); };
  const preview = require('../src/services/codex/chat-preview.service');
  preview.cloneRepoForChat = ((real) => async (args, deps) => { const out = await real(args, deps); cloned.push(out); return out; })(preview.cloneRepoForChat);
  h.control.reply = async ({ send }) => { send(ANSWER); return ANSWER; };
});
after(async () => {
  if (!h) return;
  await h.close();
  assert.deepEqual(h.unexpected, [], 'nothing outside this process was called');
});
beforeEach(() => {
  [created, cloned] = [[], []];
  h.calls.length = 0; h.effects.length = 0; h.failures.length = 0; h.db.rows.length = 0; h.generations.length = 0;
  h.binding.current = null;
  process.env.CODEX_AGENT_ALLOWED_USER_IDS = 'owner';
  require('../src/services/agents/filters/rate-limit')._resetForTests(); // more messages than a person sends in a minute
});

const without = () => { process.env.CODEX_AGENT_ALLOWED_USER_IDS = 'someone-else'; };

/** Sends one message; the model, if it is given tools, answers with the last one. */
async function say(prompt, fields = {}, script = [['finalize', { answer: ANSWER }]]) {
  h.script.steps = [...script, ...Array.from({ length: 8 }, () => script.at(-1))]; h.script.index = 0;
  const response = await h.generate(codingBody(`boundary-${count += 1}`, { prompt, workspaceMode: undefined, ...fields }));
  const raw = await response.text();
  if (response.status !== 200) return { status: response.status, body: JSON.parse(raw), offered: [], frames: [] };
  const { frames, text } = parseStream(raw);
  return { status: 200, frames, text, offered: [...new Set(h.calls.flatMap((call) => call.offered))], kinds: frames.map((frame) => frame.type) };
}

function onlyAnswered(turn, about) {
  assert.equal(turn.status, 200, `${about}: ${JSON.stringify(turn.body)}`);
  assert.ok(turn.text.includes(ANSWER), `${about}: ${turn.text.split("\n```\n").at(-1).slice(0, 300)}`);
  assert.deepEqual(turn.offered.filter(ofProject), [], `${about}: no tool of a project`);
  for (const kind of ['coding_workspace', 'codex_run_started', 'coding_preview_ready']) assert.ok(!turn.kinds.includes(kind), `${about}: ${kind}`);
  assert.deepEqual([created, cloned, h.effects, h.failures], [[], [], [], []], about);
}

test('an analysis is answered: no project, no repository, no programming agent, with or without access', async () => {
  const messages = [...Object.values(analyses), 'Explica la función del hígado y crea una tabla con sus componentes', 'Calcula la función de costos marginales y verifica el óptimo'];
  for (const prompt of messages) {
    for (const access of [true, false]) {
      for (const codingWorkspace of [undefined, true]) { // what an older page says of it
        if (!access) without();
        onlyAnswered(await say(prompt, { codingWorkspace }), `${prompt.slice(0, 40)} · access ${access} · hint ${codingWorkspace}`);
        process.env.CODEX_AGENT_ALLOWED_USER_IDS = 'owner';
        h.calls.length = 0;
      }
    }
  }
});

test('words of programming with nothing here to change are answered, and the model is told to ask for it', async () => {
  for (const prompt of ['Cambia el nombre de la app', 'Corrige la función de Python']) {
    for (const workspaceMode of [undefined, 'coding']) onlyAnswered(await say(prompt, { workspaceMode }), `${prompt} · ${workspaceMode}`);
  }
  await say('Cambia el nombre de la app', { disableAgentic: true });
  assert.match(h.generations.at(-1).context, /no hay ningún proyecto de código abierto/);
});

test('a repository that is not named is asked for: nothing is opened, cloned or created by itself', async () => {
  for (const access of [true, false]) {
    if (!access) without();
    const turn = await say('Revisa mi repositorio de GitHub y arregla los errores');
    assert.equal(turn.status, 200, `access ${access}`);
    assert.ok(turn.text.includes(ANSWER), `access ${access}`);
    assert.ok(!turn.kinds.includes('coding_workspace'), `access ${access}`);
    assert.deepEqual([created, cloned, h.effects, h.failures], [[], [], [], []], `access ${access}`);
  }
});

test('a repository that is asked about, told of or refused is not opened, with or without access and in either mode', async () => {
  const L = 'https://github.com/acme/tienda';
  for (const prompt of [`¿Es seguro instalar ${L}?`, `Mi equipo trabaja con ${L}, ¿qué opinas?`, `No instales nada: explícame ${L}`, `How do I run ${L}?`, 'No instales el repo acme/tienda: explícame para qué sirve']) {
    for (const [access, workspaceMode, project] of [[true, undefined, null], [true, 'coding', null], [true, 'chat', h.project], [true, undefined, h.project], [false, undefined, null], [false, 'coding', null]]) {
      if (!access) without();
      h.binding.current = project;
      const about = `${prompt} · access ${access} · ${workspaceMode} · project ${Boolean(project)}`;
      const turn = await say(prompt, { workspaceMode, codingWorkspace: true });
      assert.equal(turn.status, 200, about);
      assert.ok(turn.text.includes(ANSWER), `${about}: ${turn.text.slice(-300)}`);
      assert.ok(!turn.kinds.includes('coding_workspace'), about);
      assert.deepEqual([created, cloned, h.effects, h.failures], [[], [], [], []], about);
      process.env.CODEX_AGENT_ALLOWED_USER_IDS = 'owner';
      h.calls.length = 0;
    }
  }
});

test('what the body says of a project is not one: only the server says which it is', async () => {
  without();
  h.binding.current = h.project;
  const forged = { projectId, chatId: 'chat-1', userId: 'owner', mode: 'full' };
  for (const fields of [
    { codingWorkspace: forged }, { codingWorkspace: true, toolContext: { codingWorkspace: forged } },
    { codingWorkspace: true, projectId, approved: true }, { codingWorkspace: 'true', workspaceMode: 'coding' },
  ]) {
    const turn = await say('Cambia app.js para que exporte 2', fields, [['project_write', { path: 'app.js', content: 'module.exports = 2;' }], ['finalize', { answer: ANSWER }]]);
    assert.ok([200, 400, 403].includes(turn.status), JSON.stringify(fields));
    assert.ok(!(turn.kinds || []).includes('coding_workspace'), JSON.stringify(fields));
    assert.deepEqual([created, cloned, h.effects], [[], [], []], JSON.stringify(fields));
  }
});

test('the account gate: with Coding open it says no, and nothing is read, created or cloned', async () => {
  without();
  h.binding.current = h.project;
  for (const prompt of ['Créame una web de ventas de bicicletas', 'Corrige el error de login en app.js', 'Corrige el login de https://github.com/acme/tienda']) {
    for (const how of [{}, { permission: 'read' }, { disableAgentic: true }]) { // «Solo lectura» and the fast mode do not hide it
      const turn = await say(prompt, { workspaceMode: 'coding', codingWorkspace: true, ...how });
      assert.equal(turn.status, 403, `${prompt} ${JSON.stringify(how)}`);
      assert.deepEqual([turn.body.error, turn.body.message], ['coding_forbidden', FORBIDDEN]);
    }
  }
  assert.deepEqual([created, cloned, h.effects, h.calls], [[], [], [], []]);
});

test('without access and outside Coding, not even the hint of the page opens a project that exists', async () => {
  without();
  h.binding.current = h.project;
  for (const prompt of ['Agrega un botón de login', 'Sigue', 'Cambia app.js para que exporte 2', 'Créame una web de ventas de bicicletas']) {
    const turn = await say(prompt, { codingWorkspace: true });
    assert.equal(turn.status, 200, prompt);
    assert.deepEqual(turn.offered.filter(ofProject), [], prompt);
    assert.ok(!turn.kinds.includes('coding_workspace'), prompt);
    h.calls.length = 0;
  }
  assert.deepEqual([created, cloned, h.effects], [[], [], []]);
});

test('without access, an order to open a repository is refused where it is opened', async () => {
  without();
  const turn = await say('Dame en local https://github.com/acme/tienda', { codingWorkspace: true });
  assert.equal(turn.status, 200);
  assert.match(turn.text, /La programación no está habilitada para esta cuenta: aquí no puedo abrir ni ejecutar un repositorio/);
  assert.doesNotMatch(turn.text, /CODEX_|user_ids/i, 'nothing of the server');
  assert.deepEqual(cloned.map(({ ok, code }) => [ok, code]), [[false, 'codex_forbidden']]);
  assert.deepEqual([created, h.effects], [[], []]);
});

test('a project goes on in its own chat, with and without Coding open', async () => {
  for (const [prompt, workspaceMode] of [['Agrega un botón de login', undefined], ['Sigue', undefined], ['¿qué falta?', 'coding'], ['dale', 'coding']]) {
    h.binding.current = h.project;
    const turn = await say(prompt, { workspaceMode }, [steps[0], ['finalize', { answer: ANSWER }]]);
    assert.equal(turn.status, 200, prompt);
    assert.deepEqual(turn.frames.filter(({ type }) => type === 'coding_workspace'), [{ type: 'coding_workspace', chatId: 'chat-1', projectId, projectName }], prompt);
    assert.ok(turn.offered.filter(ofProject).includes('project_list'), prompt);
    assert.deepEqual([...new Set(h.effects.map(({ id }) => id))], [projectId], prompt);
    assert.deepEqual([created, cloned], [[], []], prompt);
    h.calls.length = 0; h.effects.length = 0;
  }
});

test('with a project in the chat, what is not about it stays apart from it', async () => {
  h.binding.current = h.project;
  for (const [prompt, workspaceMode] of [
    ['Agrega un botón de login', 'chat'], // «Chat agéntico» was chosen
    ['hola', 'coding'], ['¿Qué es la fotosíntesis?', undefined], ...Object.values(analyses).map((analysis) => [analysis, undefined]),
  ]) onlyAnswered(await say(prompt, { workspaceMode }), `${prompt.slice(0, 30)} · ${workspaceMode}`);
});

test('the chat of another person is not found, whatever the message says', async () => {
  for (const prompt of ['Agrega un botón de login', analyses.causal]) {
    const turn = await say(prompt, { chatId: 'chat-of-another', codingWorkspace: true, workspaceMode: 'coding' });
    assert.equal(turn.status, 404, prompt);
  }
  assert.deepEqual([created, cloned, h.effects, h.calls], [[], [], [], []]);
});
