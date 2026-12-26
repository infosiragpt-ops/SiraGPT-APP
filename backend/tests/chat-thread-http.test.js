'use strict';

// The real /api/ai/generate with a whole conversation: what the second message
// is about is what the first one made. Only the model, the database and the
// engine that writes the file are fixtures.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { generateHttpApp, turn, parseStream } = require('./helpers/generate-http-app');

const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const card = (id, filename) => ({ type: 'doc', format: 'pptx', title: filename, filename, artifactId: id, url: `/api/agent/artifact/${id}`, mime: PPTX, size: 90_000 });
const DECK = card('abc123abc123abc1', 'Gestion_administrativa.pptx');

let h;
let ran; // turns that reached the engine of documents
let asked; // short questions put to the picked model
let seen; // what the model that answers received
let says;
let sent = 0;

before(async () => {
  h = await generateHttpApp(() => {}, { completion: async ({ messages }) => {
    const [system] = messages;
    if (/You read one message of a chat/.test(String(system.content))) { asked.push(messages[1].content); return { choices: [{ message: { content: says }, finish_reason: 'stop' }] }; }
    seen.push(messages);
    return { choices: [{ message: { content: 'Respuesta.' }, finish_reason: 'stop' }] };
  } });
  h.control.reply = async ({ send, context }) => { seen.push(JSON.parse(context)[0]); send('Respuesta.'); return 'Respuesta.'; };
  require('../src/services/agent-runner').executeAgentRunnerTurn = async (input) => {
    ran.push(input);
    const filename = `Entrega_${ran.length}.pptx`;
    return { ok: true, summary: 'Listo.', artifacts: [{ id: `def456def456de0${ran.length}`, filename, format: 'pptx', mime: PPTX, sizeBytes: 1, downloadUrl: `/api/agent/artifact/def456def456de0${ran.length}` }] };
  };
});
after(() => h.close());
beforeEach(() => { ran = []; asked = []; seen = []; says = ''; h.db.rows.length = 0; });

/** The chat so far: what the person said and what was answered, with its files. */
function talked(...pairs) {
  const add = (role, content, files) => h.db.rows.push({
    id: `row-${h.db.rows.length}`, chatId: 'chat-1', role, content, files: files ? JSON.stringify(files) : null, metadata: {},
    timestamp: new Date(Date.now() - 600_000 + h.db.rows.length * 1000),
  });
  for (const [said, answer, files] of pairs) { add('USER', said); add('ASSISTANT', answer, files); }
}
const say = async (prompt, fields = {}) => parseStream(await (await h.generate(turn(`thread-${sent += 1}`, { prompt, webSearchMode: 'auto', ...fields }))).text());
const HELLO = ['hola', '¡Hola! ¿En qué trabajamos?'];
const MADE = ['dame una PPT de la gestión administrativa', 'Listo: preparé la presentación con 10 diapositivas.', [DECK]];

test('hola → una PPT → «cámbialo a color rosado»: the same presentation goes to the engine, to be changed', async () => {
  talked(HELLO, MADE);
  const { text, frames } = await say('cámbialo a color rosado');
  assert.equal(ran.length, 1);
  const [{ documentTurn, instruction, chatId, userId }] = ran;
  assert.deepEqual([documentTurn.kind, documentTurn.documents], ['change', [{ id: DECK.artifactId, name: DECK.filename, format: 'pptx' }]]);
  assert.deepEqual([instruction, chatId, userId], ['cámbialo a color rosado', 'chat-1', 'owner']);
  assert.match(frames.find(({ type }) => type === 'request_brief').brief.summary, /Editar el archivo generado «Gestion_administrativa\.pptx» · rosado/);
  assert.match(text, /Listo/);
  assert.equal(asked.length, 0);
});

test('each change starts from the last version, also when the messages say very little', async () => {
  talked(HELLO, MADE);
  for (const prompt of ['hazlo rosado', 'ahora en azul', 'hazla más corta', 'ahora en word']) await say(prompt);
  assert.deepEqual(ran.map(({ documentTurn: { kind, documents: [{ name }] } }) => [kind, name]), [
    ['change', DECK.filename], ['change', 'Entrega_1.pptx'], ['change', 'Entrega_2.pptx'], ['change', 'Entrega_3.pptx'],
  ]);
});

test('when something is missing the chat asks, and the short answer completes the order', async () => {
  talked(HELLO, MADE);
  says = 'ASK ¿A qué color la cambio? | Rosado | Azul';
  const question = await say('cámbiale el color');
  assert.match(question.text, /^¿A qué color la cambio\?\s+1\. Rosado\s+2\. Azul/);
  assert.deepEqual(h.db.rows.at(-1).metadata.options, [{ label: 'Rosado' }, { label: 'Azul' }]);
  assert.equal(ran.length, 0);
  await say('Rosado');
  assert.deepEqual([ran[0].documentTurn.request, ran[0].documentTurn.documents[0].name], ['cámbiale el color. Rosado', DECK.filename]);
});

test('«una ppt» without a topic asks for it, and the topic is what the presentation is about', async () => {
  talked(HELLO);
  assert.match((await say('dame una ppt en color rosado')).text, /¿Sobre qué tema/);
  await say('la gestión administrativa');
  assert.deepEqual([ran.length, ran[0].documentTurn.kind, ran[0].documentTurn.request], [1, 'new', 'dame una ppt en color rosado. la gestión administrativa']);
});

test('«sí» to what the chat offered is an order, not a greeting', async () => {
  talked(HELLO, [MADE[0], 'Listo. ¿Quieres que la haga en color rosado?', [DECK]]);
  says = 'CHANGE cambia la presentación a color rosado';
  await say('sí');
  assert.deepEqual([ran[0].documentTurn.kind, ran[0].routingPrompt], ['change', 'cambia la presentación a color rosado']);
});

test('a question about the presentation is answered in words, by a model that knows it was made', async () => {
  talked(HELLO, MADE);
  await say('¿de qué trata?');
  assert.equal(ran.length, 0);
  const told = JSON.stringify(seen.at(-1));
  assert.match(told, /Entregó:\\n- la presentación «Gestion_administrativa\.pptx»/);
  assert.match(told, /dame una PPT de la gestión administrativa/);
});

test('«pásalo a word» after an explanation gives the engine that whole explanation', async () => {
  const EXPLAINED = `La gestión administrativa planifica, organiza, dirige y controla. ${'Cada etapa tiene su responsable y sus indicadores. '.repeat(60)}Fin.`;
  talked(HELLO, ['¿qué es la gestión administrativa?', EXPLAINED], ['gracias', '¡De nada!']);
  const { frames } = await say('pásalo a word');
  const [{ documentTurn, conversationContext }] = ran;
  assert.deepEqual([documentTurn.kind, documentTurn.from, conversationContext.content], ['new', true, EXPLAINED]);
  assert.match(frames.find(({ type }) => type === 'request_brief').brief.summary, /Crear un documento Word a partir de mi respuesta anterior/);
});

test('an order with its own topic is one more document, and what is no document goes on as always', async () => {
  talked(HELLO, MADE);
  await say('dame una ppt de marketing digital');
  assert.deepEqual([ran[0].documentTurn.kind, ran[0].documentTurn.documents], ['new', []]);
  await say('genera una contraseña segura');
  await say('gracias');
  assert.equal(ran.length, 1);
});
