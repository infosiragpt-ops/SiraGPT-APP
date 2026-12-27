'use strict';

// «crea una app de notas y un manual en Word», «en Word y en PDF»: what is
// asked for together, over the real /api/ai/generate. The project tools, the
// loop and the closing check are the real ones; the two tools of files leave a
// card and nothing else, and the model is a script.

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { codingHttpApp, codingBody, steps } = require('./helpers/coding-http-app');
const { parseStream } = require('./helpers/generate-http-app');
const { createDocument, verifyArtifact } = require('../src/services/agents/task-tools').INTERNAL;

const CHANGE = 'En este proyecto modifica app.js para que exporte 2 en vez de 1. Ejecuta la prueba de Node app.test.js y comprueba el archivo';
const DONE = 'Actualicé app.js para que exporte 2. Pasó la prueba de Node en app.test.js. Volví a leer el archivo después de la comprobación y confirmé que conserva el valor solicitado.';
const file = (filename) => ['create_document', { filename, python: 'pass' }];
const checked = (id) => ['verify_artifact', { artifactId: id }];
const end = (answer = DONE) => ['finalize', { answer }];
const work = steps.slice(0, -1);
const real = { create: createDocument.execute, verify: verifyArtifact.execute };
let h, count = 0, made;

before(async () => {
  h = await codingHttpApp();
  createDocument.execute = async ({ filename }, ctx) => {
    const id = `${'abcdef'[made.length]}`.repeat(12);
    made.push(filename);
    ctx.onEvent({ type: 'file_artifact', artifact: { id, filename, format: filename.split('.').pop(), mime: 'application/octet-stream', sizeBytes: 100, downloadUrl: `/api/agent/artifact/${id}` } });
    return { ok: true, id, artifactId: id, filename };
  };
  verifyArtifact.execute = async ({ artifactId }) => ({ ok: true, id: artifactId, artifactId });
});
after(async () => {
  Object.assign(createDocument, { execute: real.create });
  Object.assign(verifyArtifact, { execute: real.verify });
  if (h) await h.close();
  assert.deepEqual(h?.unexpected, [], 'nothing outside this process was called');
});
beforeEach(() => {
  made = [];
  for (const list of [h.calls, h.effects, h.failures, h.db.rows]) list.length = 0;
  h.restore?.();
  require('../src/services/agents/filters/rate-limit')._resetForTests();
});

async function say(prompt, script, project = h.project) {
  h.binding.current = project;
  h.script.steps = [...script, ...Array.from({ length: 8 }, () => script.at(-1))]; h.script.index = 0;
  const response = await h.generate(codingBody(`both-${count += 1}`, { prompt, workspaceMode: project ? 'coding' : undefined, permission: 'full' }));
  const raw = await response.text();
  assert.equal(response.status, 200, raw.slice(0, 300));
  const { text } = parseStream(raw);
  return { text, called: h.calls.map(({ name }) => name), offered: [...new Set(h.calls.flatMap((call) => call.offered))], cards: made.filter((name) => text.includes(name)) };
}

test('a change of the project and a manual in Word: one turn does both', async () => {
  const turn = await say(`${CHANGE}. Y hazme un manual en Word de cómo usarlo.`, [...work, file('Manual.docx'), checked('a'.repeat(12)), end()]);
  assert.deepEqual(h.failures, []);
  assert.deepEqual(turn.called.filter((name) => /^(?:project_write|create_document)$/.test(name)), ['project_write', 'create_document']);
  assert.deepEqual(turn.cards, ['Manual.docx']);
  assert.match(turn.text, /Pasó la prueba/);
  assert.doesNotMatch(turn.text, /Falta/);
});

test('without a document asked for, a turn of the project has no tool to make one', async () => {
  for (const prompt of [CHANGE, `${CHANGE}. Agrega también un botón para exportar a PDF y a Word.`]) {
    const turn = await say(prompt, [...work, end()]);
    assert.deepEqual(turn.offered.filter((name) => /document|artifact/.test(name)), [], prompt);
    assert.ok(turn.offered.includes('project_write'), prompt);
    h.calls.length = 0;
  }
});

test('a manual that is not made does not take the work of the project with it', async () => {
  const turn = await say(`${CHANGE}. Y hazme un manual en Word de cómo usarlo.`, [...work, end()]);
  assert.equal(turn.called.filter((name) => name === 'finalize').length, 3, 'it is asked for twice');
  assert.match(turn.text, /Pasó la prueba/);
  assert.match(turn.text, /Falta el Word/);
});

test('in Word and in PDF: both, or the one that is done and the name of the other', async () => {
  const ask = 'Necesito un acta de reunión. Entrégalo en un documento de Word y un PDF, los dos.';
  const both = await say(ask, [file('Acta.docx'), checked('a'.repeat(12)), file('Acta.pdf'), checked('b'.repeat(12)), end('Aquí están los dos archivos.')], null);
  assert.deepEqual(both.cards, ['Acta.docx', 'Acta.pdf']);
  assert.doesNotMatch(both.text, /Falta/);
  made = []; h.calls.length = 0;
  const one = await say(ask, [file('Acta.docx'), checked('a'.repeat(12)), end('Aquí está el informe.')], null);
  assert.equal(one.called.filter((name) => name === 'finalize').length, 3, 'the other one is asked for twice');
  assert.deepEqual(one.cards, ['Acta.docx']);
  assert.match(one.text, /Falta el PDF/);
  made = []; h.calls.length = 0;
  const alone = await say('Necesito un acta de reunión, en Word o en PDF, como prefieras.', [file('Acta.docx'), checked('a'.repeat(12)), end('Aquí está el informe.')], null);
  assert.equal(alone.called.filter((name) => name === 'finalize').length, 1, 'one of the two is enough');
  assert.doesNotMatch(alone.text, /Falta/);
});
