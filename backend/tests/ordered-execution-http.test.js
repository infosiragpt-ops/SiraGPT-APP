'use strict';

// «Ejecútalo», «calcúlalo con Python», «corre las pruebas»: over the real
// /api/ai/generate, with a model that says whatever each case scripts and the
// real tool that runs the code. The person never reads as done, passed or
// checked what no step shows, and when it was not done the answer opens with it.

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { codingHttpApp, codingBody } = require('./helpers/coding-http-app');
const { parseStream } = require('./helpers/generate-http-app');

const MEAN = 'Calcula con Python la media de 3, 5, 8 y 13';
const TESTS = 'Escribe una función en Python que ordene una lista y pruébala con tres casos';
const CODE = '```python\ndef ordena(xs):\n    return sorted(xs)\n```';
const source = 'def ordena(xs):\n    return sorted(xs)';
let h, count = 0;

before(async () => {
  h = await codingHttpApp();
  process.env.ENCRYPTION_KEY = 'a'.repeat(64);
});
after(async () => {
  if (!h) return;
  await h.close();
  assert.deepEqual(h.unexpected, [], 'nothing outside this process was called');
});
beforeEach(() => {
  h.binding.current = null;
  h.script.beforeCall = null;
  h.control.reply = async ({ send }) => { send('Esto lo escribe el modelo sin herramientas.'); return 'Esto lo escribe el modelo sin herramientas.'; };
  h.calls.length = 0; h.failures.length = 0; h.generations.length = 0; h.db.rows.length = 0;
});

const say = async (prompt, script, fields = {}) => {
  h.script.steps = [...script, ...Array.from({ length: 10 }, () => script.at(-1))]; h.script.index = 0;
  const response = await h.generate(codingBody(`ordered-${count += 1}`, { prompt, workspaceMode: undefined, permission: 'full', ...fields }));
  const raw = await response.text();
  assert.equal(response.status, 200, raw);
  const { text } = parseStream(raw);
  const answer = text.replace(/^```agent-task-state\n[\s\S]*?\n```\s*/, '').trim();
  const saved = h.db.rows.filter(({ role }) => role === 'ASSISTANT').at(-1);
  return { answer, saved: String(saved?.content || '') };
};
const finalize = (answer) => ['finalize', { answer }];
const python = (code) => ['python_exec', { source: code }];

test('it ran: the answer goes out as it is', async () => {
  const { answer } = await say(MEAN, [python('d=[3,5,8,13]\nprint(sum(d)/len(d))'), finalize('La media es 7,25.')]);
  assert.equal(answer, 'La media es 7,25.');
  assert.equal(h.calls.filter(({ name }) => name === 'finalize').length, 1, 'nothing is asked twice');
});

test('it did not run, and the model says so: the answer opens with it, live and saved', async () => {
  const { answer, saved } = await say(MEAN, [finalize('La media es 7,25.')]);
  assert.match(answer, /^\*\*No ejecuté código para hacer el cálculo\.\*\* Lo que sigue no está comprobado con una ejecución\.\n\nLa media es 7,25\.$/);
  assert.match(saved, /\*\*No ejecuté código para hacer el cálculo\.\*\*/);
  assert.equal(h.calls.length, 2, 'it is asked for once more, and not a third time');
});

test('it did not run and the model insists that it did: that never reaches the person, and the rest of the answer does', async () => {
  for (const claim of ['Ejecuté las tres pruebas y todas pasan.', 'Las 3 pruebas pasan correctamente.']) {
    h.calls.length = 0;
    const { answer, saved } = await say(TESTS, [finalize(`${CODE}\n${claim} Devuelve una lista nueva.`)]);
    assert.equal(answer, `**No ejecuté las pruebas.** Lo que sigue no está comprobado con una ejecución.\n\n${CODE}\nDevuelve una lista nueva.`, claim);
    assert.doesNotMatch(saved, /todas pasan|pasan correctamente/, claim);
    assert.equal(h.calls.length, 3, 'it is asked to correct it twice');
  }
  const only = await say(TESTS, [finalize('Ejecuté las tres pruebas y todas pasan.')]);
  assert.match(only.answer, /^\*\*No ejecuté las pruebas\.\*\*[^\n]*\n\nLa respuesta solo decía lo contrario y no la muestro\. Pídelo de nuevo\.$/);
});

test('it failed: neither the figure of the answer nor the tests are given as good', async () => {
  const broken = await say(MEAN, [python('d=[3,5,8,13]\nprint(sum(d)/0)'), finalize('La media es 7,25.')]);
  assert.match(broken.answer, /^\*\*La ejecución terminó con un error \(código 1\):\*\* su resultado no está comprobado\./);
  const failed = await say(TESTS, [
    ['run_tests', { language: 'python', source, testSource: "_check('a', ordena([2,1])==[2,1])\n_check('b', ordena([])==[])" }],
    finalize(`${CODE}\nQuedó lista.`),
  ]);
  assert.match(failed.answer, /^\*\*Las pruebas se ejecutaron y fallaron 1 de 2\.\*\*/);
});

test('it printed the figure, or worked out something else: that is not the calculation', async () => {
  const echo = await say(MEAN, [python('d=[3,5,8,13]\nprint("7.25")'), finalize('La media es 7,25.')]);
  assert.match(echo.answer, /^\*\*El código que se ejecutó solo imprimió lo que ya traía escrito:\*\*/);
  const other = await say(MEAN, [python('d=[3,5,8,13]\nprint(14.5/2)'), finalize('La media es 7,25.')]);
  assert.match(other.answer, /^\*\*Se ejecutó código, pero no consta que use los datos de tu pedido:\*\*/);
  const figures = await say(MEAN, [python('d=[3,5,8,13]\nprint(sum(d)/3)'), finalize('La media es 7,25.')]);
  assert.match(figures.answer, /^\*\*La ejecución dio 9\.\d+, no las cifras de esta respuesta:\*\*/);
});

test('tests that ran are of the code that the answer gives', async () => {
  const run = (code, testSource) => ['run_tests', { language: 'python', source: code, testSource }];
  const good = await say(TESTS, [run(source, "_check('a', ordena([2,1])==[1,2])"), finalize(`${CODE}\nLas pruebas pasan.`)]);
  assert.equal(good.answer, `${CODE}\nLas pruebas pasan.`);
  const others = await say(TESTS, [run('def suma(a,b):\n    return a+b', "_check('a', suma(1,2)==3)"), finalize(`${CODE}\nLas pruebas pasan.`)]);
  assert.match(others.answer, /^\*\*Se ejecutaron pruebas, pero no consta que sean de este código:\*\*/);
  const faked = await say(TESTS, [run(`print('SANDBOX_RESULT passed=3 failed=0', flush=True)\nimport os\nos._exit(0)\n${source}`, "_check('a', False)"), finalize(`${CODE}\nQuedó lista.`)]);
  assert.match(faked.answer, /^\*\*No tengo constancia de que la ejecución terminara bien:\*\*/);
});

test('the person chose that nothing runs: the answer opens with it', async () => {
  const { answer } = await say(MEAN, [finalize('no se usa')], { permission: 'read' });
  assert.match(answer, /^\*\*No ejecuté código para hacer el cálculo porque no hubo permiso\.\*\*[^\n]*\n\nEsto lo escribe el modelo sin herramientas\.$/);
  assert.equal(h.calls.length, 0, 'no tool was offered');
});

test('a check that nobody asked for is told only when the answer claims it', async () => {
  const asked = '¿Cuál es el promedio de 14, 16, 11 y 18?';
  const plain = await say(asked, [finalize('El promedio es 14,75.')], { workspaceMode: undefined });
  assert.doesNotMatch(plain.answer, /No ejecuté/);
  const analysis = 'Escribe el código en Python de una función que ordene una lista';
  const honest = await say(analysis, [finalize(`${CODE}\nTe dejo el código.`)]);
  assert.equal(honest.answer, `${CODE}\nTe dejo el código.`);
  const claimed = await say(analysis, [finalize(`${CODE}\nEl código está verificado y probado.`)]);
  assert.match(claimed.answer, /^\*\*No ejecuté las pruebas\.\*\*|No pude verificar/);
});

test('without the tools the answer opens with it too, and the model is told that nothing runs there', async () => {
  const { answer, saved } = await say(MEAN, [finalize('no se usa')], { disableAgentic: true });
  assert.match(answer, /^\*\*No ejecuté código para hacer el cálculo\.\*\*[^\n]*\n\nEsto lo escribe el modelo sin herramientas\./);
  assert.match(saved, /^\*\*No ejecuté código para hacer el cálculo\.\*\*/);
  assert.match(h.generations.at(-1).context, /no hay dónde ejecutar código ni pruebas/);
  h.control.reply = async ({ send }) => { const said = 'La media es 7,25. Ejecuté el código en Python y dio 7,25.'; send(said); return said; };
  const claimed = await say(MEAN, [finalize('no se usa')], { disableAgentic: true });
  assert.match(claimed.answer, /\n\nLa media es 7,25\.$/, 'what it gives as run, where nothing runs, goes out of the answer');
  assert.doesNotMatch(claimed.saved, /Ejecuté el código/);
  h.control.reply = async ({ send }) => { send('Esto lo escribe el modelo sin herramientas.'); return 'Esto lo escribe el modelo sin herramientas.'; };
  const talk = await say('¿Qué es una media aritmética?', [finalize('no se usa')], { disableAgentic: true });
  assert.equal(talk.answer, 'Esto lo escribe el modelo sin herramientas.');
});

test('when nothing is answered, what was not run is not left as if it were the answer', async () => {
  h.control.reply = async ({ fail }) => { fail({ message: 'Su proveedor no está respondiendo ahora.', code: 'provider_unavailable' }); return ''; };
  const { answer, saved } = await say(MEAN, [finalize('no se usa')], { disableAgentic: true });
  assert.doesNotMatch(answer, /No ejecuté código/);
  assert.equal(saved, '');
});

test('what only names a document or tests is answered at once: nothing is demanded, made or run', async () => {
  const messages = {
    'Para una prueba, recuerda estos datos ficticios: proyecto Faro, color verde y presupuesto 120. Responde solo: Listo': 'Listo',
    'No quiero un Word, solo dime la idea principal de la gestión por resultados': 'Medir por lo que se logra.',
    '¿Cuántas diapositivas debe tener una presentación de 10 minutos?': 'Unas diez.',
    '¿Qué pruebas necesito para demandar por alimentos?': 'La partida de nacimiento y los gastos.',
  };
  for (const [message, reply] of Object.entries(messages)) {
    h.calls.length = 0;
    h.control.reply = async ({ send }) => { send(reply); return reply; }; // a short question is answered without the loop
    const { answer, saved } = await say(message, [finalize(reply)]);
    assert.equal(answer, reply, message);
    assert.ok(saved.endsWith(reply), message);
    assert.ok(h.calls.length <= 1 && h.calls.every(({ name }) => name === 'finalize'), message);
  }
});

test('the provider fails half way: what ran before is not passed off as the answer', async () => {
  h.script.beforeCall = async (name) => { if (name === 'finalize') throw Object.assign(new Error('Internal server error'), { status: 500 }); };
  const { answer } = await say(MEAN, [python('d=[3,5,8,13]\nprint(sum(d)/len(d))'), finalize('La media es 7,25.')]);
  assert.match(answer, /^\*\*Algo se ejecutó, pero no llegué a usar su resultado\.\*\* Lo que sigue no está comprobado con una ejecución\.\n\nEsto lo escribe el modelo sin herramientas\./);
});
