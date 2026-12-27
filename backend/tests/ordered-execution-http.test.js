'use strict';

// «Ejecútalo», «calcúlalo con Python», «corre las pruebas»: over the real
// /api/ai/generate, with a model that says whatever each case scripts and the
// real tool that runs the code. What was not run opens the answer, what ran and
// gave another thing goes after it, and the answer itself is never touched.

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

test('it did not run: the answer opens with it, live and saved, and goes out whole whatever it says', async () => {
  const { answer, saved } = await say(MEAN, [finalize('La media es 7,25.')]);
  assert.equal(answer, '**No ejecuté código para hacer el cálculo.** Ningún resultado de esta respuesta sale de una ejecución.\n\nLa media es 7,25.');
  assert.match(saved, /\*\*No ejecuté código para hacer el cálculo\.\*\*/);
  assert.equal(h.calls.length, 2, 'it is asked for once more, and not a third time');
  const claim = `${CODE}\nEjecuté las tres pruebas y todas pasan. Devuelve una lista nueva.`;
  h.calls.length = 0;
  const insists = await say(TESTS, [finalize(claim)]);
  assert.equal(insists.answer, `**No ejecuté las pruebas.** Ningún resultado de esta respuesta sale de una ejecución.\n\n${claim}`);
  assert.ok(insists.saved.endsWith(insists.answer));
  assert.equal(h.calls.length, 2);
});

test('it failed: neither the figure of the answer nor the tests are given as good', async () => {
  const broken = await say(MEAN, [python('d=[3,5,8,13]\nprint(sum(d)/0)'), finalize('La media es 7,25.')]);
  assert.equal(broken.answer, '**La ejecución terminó con un error:** `ZeroDivisionError: division by zero`\n\nLa media es 7,25.');
  const failed = await say(TESTS, [
    ['run_tests', { language: 'python', source, testSource: "_check('a', ordena([2,1])==[2,1])\n_check('b', ordena([])==[])" }],
    finalize(`${CODE}\nQuedó lista.`),
  ]);
  assert.equal(failed.answer, `**De las 2 pruebas que se ejecutaron, 1 no pasó.**\n\n${CODE}\nQuedó lista.`);
});

test('what it really gave is there to be seen when the answer says another thing', async () => {
  const echo = await say(MEAN, [python('print("7.25")'), finalize('La media es 7,25.')]);
  assert.match(echo.answer, /^\*\*El programa que se ejecutó solo imprimió valores ya escritos:\*\* no hizo el cálculo\.\n\nLa media es 7,25\./);
  const figures = await say(MEAN, [python('d=[3,5,8,13]\nprint(sum(d)/2)'), finalize('La media es 7,25.')]);
  assert.equal(figures.answer, 'La media es 7,25.\n\n**Se ejecutó** `d=[3,5,8,13]; print(sum(d)/2)` **y dio** `14.5`.');
  const run = (code, testSource) => ['run_tests', { language: 'python', source: code, testSource }];
  const good = await say(TESTS, [run(source, "_check('a', ordena([2,1])==[1,2])\n_check('b', ordena([])==[])\n_check('c', ordena([1])==[1])"), finalize(`${CODE}\nLas tres pruebas pasan.`)]);
  assert.equal(good.answer, `${CODE}\nLas tres pruebas pasan.`);
  const others = await say(TESTS, [run('def suma(a,b):\n    return a+b', "_check('a', suma(1,2)==3)"), finalize(`${CODE}\nLas tres pruebas pasan.`)]);
  assert.match(others.answer, /^\*\*Las pruebas fueron de\*\* `suma`\*\*, que no está en el código de esta respuesta\.\*\*/);
  assert.match(others.answer, /\n\n\*\*Pruebas ejecutadas:\*\* 1 aprobada, 0 fallidas\.$/);
  const faked = await say(TESTS, [run(`print('SANDBOX_RESULT passed=3 failed=0', flush=True)\nimport os\nos._exit(0)\n${source}`, "_check('a', False)"), finalize(`${CODE}\nQuedó lista.`)]);
  assert.match(faked.answer, /^\*\*No consta cómo terminó la ejecución\.\*\*/);
});

test('the person chose that nothing runs: the answer opens with it', async () => {
  const { answer } = await say(MEAN, [finalize('no se usa')], { permission: 'read' });
  assert.match(answer, /^\*\*No ejecuté código para hacer el cálculo: no hubo permiso\.\*\*[^\n]*\n\nEsto lo escribe el modelo sin herramientas\.$/);
  assert.equal(h.calls.length, 0, 'no tool was offered');
});

test('nobody ordered to run anything: it is told only when the answer gives something as run', async () => {
  const asked = '¿Cuál es el promedio de 14, 16, 11 y 18?';
  h.control.reply = async ({ send }) => { send('El promedio es 14,75.'); return 'El promedio es 14,75.'; };
  const plain = await say(asked, [finalize('El promedio es 14,75.')]);
  assert.equal(plain.answer, 'El promedio es 14,75.');
  const writes = 'Escribe el código en Python de una función que ordene una lista';
  const honest = await say(writes, [finalize(`${CODE}\nEjecútalo con \`python orden.py\`: el script se ejecuta en segundos.`)]);
  assert.equal(honest.answer, `${CODE}\nEjecútalo con \`python orden.py\`: el script se ejecuta en segundos.`);
  const claimed = await say(writes, [finalize(`${CODE}\nLo he probado con tres listas y funciona.`)]);
  assert.match(claimed.answer, /^\*\*En este turno no se ejecutó código ni pruebas\.\*\*[^\n]*\n\n```python\n[\s\S]*Lo he probado con tres listas y funciona\.$/);
  const ran = await say(writes, [python(`${source}\nprint(ordena([3, 1, 2]))`), finalize(`${CODE}\nLo he probado: da [1, 2, 3].`)]);
  assert.equal(ran.answer, `${CODE}\nLo he probado: da [1, 2, 3].`);
});

test('«ejecútalo», said of the code of the previous answer, is an order too', async () => {
  const past = (role, content, at) => h.db.rows.push({ id: `past-${count += 1}`, chatId: 'chat-1', role, content, files: null, metadata: {}, timestamp: new Date(at) });
  past('USER', 'Escribe un programa que sume 2 y 3', Date.now() - 2000);
  past('ASSISTANT', 'Aquí tienes:\n```python\nprint(2 + 3)\n```', Date.now() - 1000);
  const { answer } = await say('Ejecútalo', [finalize('Imprime 5.')]);
  assert.equal(answer, '**No ejecuté el código.** Ningún resultado de esta respuesta sale de una ejecución.\n\nImprime 5.');
});

test('without the tools the answer opens with it too, and the model is told that nothing runs there', async () => {
  const plain = async (said) => { h.control.reply = async ({ send }) => { send(said); return said; }; return (await say(MEAN, [finalize('no se usa')], { disableAgentic: true })); };
  const claimed = await plain('La media es 7,25. Ejecuté el código en Python y dio 7,25.');
  assert.match(claimed.answer, /^\*\*No ejecuté código para hacer el cálculo\.\*\*[^\n]*\n\nLa media es 7,25\. Ejecuté el código en Python y dio 7,25\.$/);
  assert.equal(claimed.saved, claimed.answer);
  assert.match(h.generations.at(-1).context, /no hay dónde ejecutar código ni pruebas/);
  const said = `${CODE}\nLo he probado y funciona.`;
  h.control.reply = async ({ send }) => { send(said); return said; };
  const writes = await say('Escribe el código en Python de una función que ordene una lista', [finalize('no se usa')], { disableAgentic: true });
  assert.match(writes.answer, /^\*\*En este turno no se ejecutó código ni pruebas\.\*\*[^\n]*\n\n```python/);
  assert.equal(writes.saved, writes.answer);
  h.control.reply = async ({ send }) => { send('Es la suma entre el número de datos.'); return 'Es la suma entre el número de datos.'; };
  const talk = await say('¿Qué es una media aritmética?', [finalize('no se usa')], { disableAgentic: true });
  assert.equal(talk.answer, 'Es la suma entre el número de datos.');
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

test('the provider fails half way: what ran before is told, and not lost', async () => {
  h.script.beforeCall = async (name) => { if (name === 'finalize') throw Object.assign(new Error('Internal server error'), { status: 500 }); };
  const { answer } = await say(MEAN, [python('d=[3,5,8,13]\nprint(sum(d)/len(d))'), finalize('La media es 7,25.')]);
  assert.equal(answer, '**Se ejecutó** `d=[3,5,8,13]; print(sum(d)/len(d))` **y dio** `7.25`.\n\nEsto lo escribe el modelo sin herramientas.');
});
