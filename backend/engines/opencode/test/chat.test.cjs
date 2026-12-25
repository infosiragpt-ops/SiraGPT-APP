'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { afterEach, test } = require('node:test');
const { BACKEND, PROJECT, openChat, toolResults } = require('./chat-bed.cjs');
const { readProjectReview, resolvePermission } = require(path.join(BACKEND, 'agent-harness/permission-manager'));

const FILES = {
  'app.js': 'module.exports = 1;\n',
  'app.test.js': "require('node:test').test('v', () => require('node:assert').equal(require('./app'), 2));\n",
};
const TO_TWO = ['edit', { path: 'app.js', oldString: '= 1;', newString: '= 2;' }];
const RUN_TEST = ['shell', { command: 'node --test app.test.js' }];

let chat = null;
async function open(options) {
  chat = await openChat({ files: FILES, ...options });
  return chat;
}
afterEach(async () => { await chat?.close(); chat = null; });

/** What the model answers to its calls, one after another. */
const script = (...steps) => (_request, n) => steps[n] ?? { text: 'de más' };
const always = (text) => () => ({ text });
const names = (result) => result.agentRun.steps.map(({ toolName }) => toolName);
const exchange = (...said) => said.map((content, i) => ({ role: i % 2 ? 'assistant' : 'user', content }));

test('it reads, edits, runs the test and answers, with every action in the chat', { timeout: 60_000 }, async () => {
  const c = await open();
  const turn = await c.say('Cambia el valor a 2 y comprueba la prueba.', script(
    { calls: [['read', { path: 'app.js' }], ['glob', { pattern: '**/*.js' }]] }, { calls: [TO_TWO] }, { calls: [RUN_TEST] }, { text: 'Cambié `app.js` a 2 y la prueba pasa.' },
  ));
  assert.equal(turn.stoppedReason, 'finalized');
  assert.equal(turn.finalAnswer, 'Cambié `app.js` a 2 y la prueba pasa.');
  assert.equal(c.read('app.js'), 'module.exports = 2;\n');
  assert.deepEqual(names(turn), ['project_read', 'project_list', 'project_edit', 'project_exec']);
  assert.match(toolResults(turn.requests.at(-1)).at(-1), /# pass 1/);
  assert.equal(turn.requests.length, 4);
});

test('Protegido: the exact change and the exact command are approved, and a refusal ends the turn', { timeout: 60_000 }, async () => {
  const c = await open();
  const asked = [];
  const answers = ['allow', 'deny'];
  const turn = await c.say('Cambia el valor a 2 y ejecuta la prueba.', script({ calls: [['read', { path: 'app.js' }]] }, { calls: [TO_TWO] }, { calls: [RUN_TEST] }), {
    permission: 'protected',
    async onFrame({ type, permissionId }) {
      if (type !== 'permission_request') return;
      const scope = { permissionId, userId: PROJECT.userId, chatId: PROJECT.chatId };
      const decision = answers[asked.length];
      asked.push(await readProjectReview(scope));
      resolvePermission({ ...scope, decision });
    },
  });
  assert.equal(asked.length, 2);
  assert.match(JSON.stringify(asked[0]), /module\.exports = 1;.*module\.exports = 2;/s);
  assert.match(JSON.stringify(asked[1]), /node --test app\.test\.js/);
  assert.equal(c.read('app.js'), 'module.exports = 2;\n');
  assert.match(turn.finalAnswer, /no se autorizó/);
  assert.equal(turn.requests.length, 3);
});

test('Solo lectura changes nothing, and the next message can', { timeout: 60_000 }, async () => {
  const c = await open();
  const ask = 'Cambia el valor a 2.';
  const plan = await c.say(ask, script({ calls: [['read', { path: 'app.js' }], ['shell', { command: 'touch creado' }], ['write', { path: 'x.txt', content: 'x' }]] }, { text: 'Con este permiso solo leo: cambiaría la línea 1 de `app.js`.' }), { permission: 'read' });
  assert.equal(plan.stoppedReason, 'finalized');
  assert.deepEqual(fs.readdirSync(c.project).sort(), Object.keys(FILES));
  const done = await c.say('Hazlo', script({ calls: [TO_TWO] }, { calls: [RUN_TEST] }, { text: 'Hecho: `app.js` vale 2 y la prueba pasa.' }), { history: exchange(ask, plan.finalAnswer) });
  assert.equal(done.stoppedReason, 'finalized');
  assert.equal(c.read('app.js'), 'module.exports = 2;\n');
});

test('keys of the project and what is outside it stay out of reach', { timeout: 60_000 }, async () => {
  const c = await open({ files: { ...FILES, '.env': 'CLAVE=muy-secreta\n' } });
  const { requests } = await c.say('Lee el .env', script(
    { calls: [['read', { path: '.env' }], ['write', { path: '.env.local', content: 'A=1' }], ['read', { path: '../otro/x.js' }], ['read', { path: '/etc/passwd' }], ['shell', { command: 'cat .env' }]] }, { text: 'No puedo leer ese archivo.' },
  ));
  assert.doesNotMatch(JSON.stringify(requests), /muy-secreta|root:x:/);
  assert.equal(fs.existsSync(path.join(c.project, '.env.local')), false);
});

test('a question of the engine is one of the chat, and the answer goes on', { timeout: 60_000 }, async () => {
  const c = await open();
  const ask = 'Añade una base de datos.';
  const options = [{ label: 'SQLite', description: 'Un archivo' }, { label: 'PostgreSQL', description: 'Para muchos usuarios' }];
  const asked = await c.say(ask, script({ calls: [['question', { questions: [{ header: 'Base', question: '¿Qué base de datos prefieres?', options }] }]] }));
  assert.equal(asked.stoppedReason, 'clarification');
  assert.deepEqual(asked.clarification, { question: '¿Qué base de datos prefieres?', options: [{ label: 'SQLite' }, { label: 'PostgreSQL' }] });
  assert.match(asked.finalAnswer, /\*\*SQLite\*\*: Un archivo/);
  assert.equal(asked.requests.length, 1);
  const next = await c.say('SQLite', script({ text: 'Usaré SQLite.' }), { history: exchange(ask, asked.finalAnswer) });
  assert.equal(next.finalAnswer, 'Usaré SQLite.');
  assert.ok(next.requests[0].messages.some(({ tool_calls: calls }) => calls?.[0].function.name === 'question'), 'the same session');
});

test('«the tests pass» without running them goes back once', { timeout: 60_000 }, async () => {
  const c = await open();
  const { finalAnswer, requests } = await c.say('Cambia el valor a 2 y ejecuta las pruebas.', script(
    { calls: [TO_TWO] }, { text: 'Cambié el valor y todas las pruebas pasan.' }, { calls: [RUN_TEST] }, { text: 'Ahora sí: la prueba pasa.' },
  ));
  assert.equal(finalAnswer, 'Ahora sí: la prueba pasa.');
  assert.equal(requests.length, 4);
});

test('Detener leaves no command running, and the next message goes on', { timeout: 60_000 }, async () => {
  const c = await open();
  const stop = new AbortController();
  const { stoppedReason, finalAnswer } = await c.say('Instala todo.', script({ calls: [['shell', { command: 'echo $$ > pid; exec sleep 77' }]] }), {
    signal: stop.signal, onFrame: ({ type }) => { if (type === 'tool_executing') setTimeout(() => stop.abort(), 700); },
  });
  assert.equal(stoppedReason, 'aborted');
  await c.settled();
  assert.throws(() => execFileSync('ps', ['-p', c.read('pid').trim()]), 'the command is gone');
  const next = await c.say('sigue', always('Sigo.'), { history: exchange('Instala todo.', finalAnswer) });
  assert.equal(next.finalAnswer, 'Sigo.');
});

test('an account without balance is asked once; a passing failure is tried again', { timeout: 60_000 }, async () => {
  const c = await open();
  const unpaid = await c.say('Cambia algo', () => ({ error: Object.assign(new Error('402 Insufficient Balance'), { status: 402 }) }), { model: 'deepseek-v4-pro', provider: 'DeepSeek' });
  assert.match(unpaid.stoppedReason, /^model_error: /);
  assert.equal(unpaid.modelError.reason, 'billing');
  assert.equal(unpaid.requests.length, 1);
  const recovered = await c.say('¿Qué exporta app.js?', (_request, n) => (n ? { text: 'Exporta 1.' } : { error: Object.assign(new Error('upstream exploded'), { status: 500 }) }));
  assert.equal(recovered.finalAnswer, 'Exporta 1.');
  assert.equal(recovered.requests.length, 2);
});

test('a turn that runs out of time says so and keeps what it did', { timeout: 60_000 }, async () => {
  const c = await open({ workMs: 4_000 });
  const { stoppedReason, finalAnswer } = await c.say('Trabaja mucho', () => ({ calls: [['shell', { command: 'echo a >> hecho.txt; sleep 1' }]] }));
  assert.equal(stoppedReason, 'coding_interrupted');
  assert.match(finalAnswer, /más tiempo.*«continúa»/s);
  assert.ok(c.read('hecho.txt').length);
});

test('a GPT model works with its own name and with edits that can be reviewed', { timeout: 60_000 }, async () => {
  const c = await open();
  const { requests: [request] } = await c.say('Hola', script({ text: 'Hola.' }), { model: 'gpt-6-luna', provider: 'OpenAI' });
  assert.equal(request.model, 'gpt-6-luna');
  assert.equal(request.max_tokens, undefined);
  const offered = request.tools.map((tool) => tool.function.name);
  assert.ok(offered.includes('edit') && offered.includes('write') && !offered.includes('patch'));
});

test('a picture of the message reaches a model that sees', { timeout: 60_000 }, async () => {
  const c = await open();
  const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const { requests: [request] } = await c.say('Usa este color', script({ text: 'Es rojo.' }), { images: [{ type: 'image_url', image_url: { url: pixel } }] });
  assert.match(JSON.stringify(request.messages.at(-1)), /data:image\/png;base64/);
});

test('a helper agent works inside the turn', { timeout: 60_000 }, async () => {
  const c = await open();
  const { finalAnswer, requests } = await c.say('Revisa el proyecto', (request, n) => {
    const said = JSON.stringify(request.messages);
    if (said.includes('BUSCA-ESTO') && !said.includes('Revisa el proyecto')) return toolResults(request).length ? { text: 'Encontré app.js' } : { calls: [['read', { path: 'app.js' }]] };
    return n === 0 ? { calls: [['subagent', { agent: 'explore', description: 'Buscar', prompt: 'BUSCA-ESTO' }]] } : { text: 'El ayudante encontró `app.js`.' };
  });
  assert.equal(finalAnswer, 'El ayudante encontró `app.js`.');
  assert.match(JSON.stringify(requests.at(-1).messages), /Encontré app\.js/);
});

test('a command that goes to the background is told when it ends', { timeout: 60_000 }, async () => {
  const c = await open();
  const { finalAnswer, steps } = await c.say('Prueba el servidor', (request, n) => {
    if (n === 0) return { calls: [['shell', { command: 'sleep 2; echo LISTO; exit 4', timeout: 1_000 }]] };
    return JSON.stringify(request.messages.at(-1)).includes('background-result') ? { text: 'Terminó con error 4.' } : { text: 'Esperando.' };
  });
  assert.equal(finalAnswer, 'Terminó con error 4.');
  assert.equal(steps[0].actions[0].observation.exitCode, 4);
});

test('when the engine ends in the middle, the change stays and the conversation too', { timeout: 60_000 }, async () => {
  const c = await open();
  const cut = await c.say('Cambia algo', (_request, n) => {
    if (n === 0) return { calls: [TO_TWO] };
    c.killEngine();
    return { text: 'nunca llega' };
  });
  assert.equal(cut.stoppedReason, 'coding_interrupted');
  assert.match(cut.finalAnswer, /guardado en el proyecto/);
  assert.equal(c.read('app.js'), 'module.exports = 2;\n');
  const next = await c.say('continúa', always('Sigo.'), { history: exchange('Cambia algo', cut.finalAnswer) });
  assert.equal(next.finalAnswer, 'Sigo.');
  assert.match(JSON.stringify(next.requests[0].messages), /Cambia algo/);
});

test('the engine hears what was said without it, and starts again when a message is asked again', { timeout: 60_000 }, async () => {
  const c = await open();
  const before = exchange('Antes hablamos de cafés', 'Sí, de cafés.');
  const first = await c.say('Mira el proyecto', script({ text: 'Es un módulo.' }), { history: [{ role: 'system', content: 'Usa python_exec.' }, ...before] });
  const heard = JSON.stringify(first.requests[0].messages.slice(1));
  assert.match(heard, /de cafés/);
  assert.doesNotMatch(heard, /python_exec/, 'the tools of the chat are not the ones of the engine');

  const later = [...before, ...exchange('Mira el proyecto', 'Es un módulo.', 'cuéntame un chiste', 'Había un circo.')];
  const second = await c.say('Sigue con el módulo', script({ text: 'Sigo.' }), { history: later });
  const again = JSON.stringify(second.requests[0].messages);
  assert.match(again, /Había un circo/);
  assert.equal(again.split('Antes hablamos de cafés').length, 2, 'nothing is told twice');

  const retried = await c.say('Sigue con el módulo', script({ text: 'De nuevo.' }), { history: later });
  assert.doesNotMatch(JSON.stringify(retried.requests[0].messages), /"Sigo\."/, 'the answer that was replaced is not there');
});

test('a file is not replaced before it is read', { timeout: 60_000 }, async () => {
  const c = await open();
  const replace = ['write', { path: 'app.js', content: 'module.exports = 3;\n' }];
  const { requests } = await c.say('Reescribe app.js', script({ calls: [replace] }, { calls: [['read', { path: 'app.js' }]] }, { calls: [replace] }, { calls: [['shell', { command: 'cat app.js' }]] }, { text: 'Reescribí `app.js`.' }));
  assert.match(toolResults(requests[1])[0], /read/i);
  assert.equal(toolResults(requests[4])[3], 'module.exports = 3;\n');
});

test('a second message to a busy project waits for the first', { timeout: 60_000 }, async () => {
  const c = await open();
  let release;
  let began;
  const running = new Promise((resolve) => { began = resolve; });
  const held = new Promise((resolve) => { release = resolve; });
  const first = c.say('uno', async () => { began(); await held; return { text: 'Uno.' }; });
  await running;
  const second = await c.say('dos', script({ text: 'Dos.' }));
  assert.match(second.finalAnswer, /todavía está con otro pedido/);
  assert.equal(second.requests.length, 0);
  release();
  assert.equal((await first).finalAnswer, 'Uno.');
});
