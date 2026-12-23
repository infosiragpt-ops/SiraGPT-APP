'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { wordHttpApp, frames } = require('./helpers/word-http-app');
const { word, p, run } = require('./helpers/synthetic-word');
const { isReviewOnlyRequest } = require('../src/services/document-editing/review-intent');

const comparisons = [
  'Compara ambos Word y dime si cambió la conclusión.',
  'Compara exactamente dos versiones del Word, sin modificar el archivo.',
  'Compara «Uno.docx» con «Dos.docx».',
];
const advice = '¿Qué cambiarías del documento y por qué?';
const questions = [
  ...comparisons, advice,
  'Revisa el párrafo sin modificar el archivo.',
  'Dame comentarios sobre este Word sin editar el archivo.',
  '¿Dónde agregarías un comentario en el archivo?',
  'No modifiques nada del Word. Analiza las contradicciones.',
  'No cambies nada; solo confirma que lo lees.',
  'No cambies nada, solo confirma que lo lees',
  'No cambies nada; solo confirma que puedes leer el documento.',
  'No cambiar nada. Confírmame si lo puedes leer.',
  'Confírmame si lo lees.',
  'CONFIRMAME SI LO LEES',
  'Confírmame si puedes leerlo',
  'Lee el Word y dime si la frase «Y agrega una firma en un Word» contradice las fechas.',
];

test('advice and comparison remain read-only, explicit changes and deliverables do not', () => {
  for (const prompt of questions) assert.equal(isReviewOnlyRequest(prompt), true, prompt);
  for (const prompt of [
    'No cambies nada; devuelve el documento original intacto.',
    'No cambies nada, solo confirma que lo lees y devuelve una copia idéntica.',
    'Confírmame si puedes leerlo y cambia el título.',
    'Confírmame si puedes leerlo en GitHub.',
    'Confirma si lo lees en mi correo.',
    'Confírmame si lees noticias.',
    'Revisa los cambios del Word y acepta todas las revisiones.',
    'Revisa el Word y cambia el título.',
    'Compara ambos documentos y redacta una nueva versión.',
    'Analiza los dos adjuntos y crea un informe en Word.',
    'Compara las versiones del contrato y dame un PDF con las diferencias.',
    'Agrega un comentario de revisión en el párrafo «Plazo» con el texto «Revisar».',
  ]) assert.equal(isReviewOnlyRequest(prompt), false, prompt);
});

test('the edit endpoint cannot mutate a review and both DOCX contents reach the chat model together', async t => {
  const h = await wordHttpApp();
  t.after(h.close);
  t.mock.method(require('../src/services/documentRenderer'), 'isConvertible', () => false);
  const provider = t.mock.method(require('../src/services/ai/custom-provider-client'),
    'resolveCustomConnectionForTurn', async () => assert.fail('review reached edit provider'));
  const prisma = require('../src/config/database');
  const { buildUploadedFileContext } = require('../src/services/message-attachments');
  const { buildDocumentDeliveryPolicy, isAttachedFactQuestion } = require('../src/services/agents/document-delivery-policy');
  const { buildLlmAttachmentRecoveryAnswer, shouldUseDeterministicAttachmentAnswer } = require('../src/services/agents/agent-task-runner');
  const files = [];
  for (const value of ['15', '20']) {
    files.push(await h.upload(word(p(run('Plazo DATO-' + value + ': ' + value + ' días naturales.'))), value + '.docx'));
  }
  const before = { ...h.counts };
  for (const prompt of questions) {
    const response = await h.edit(prompt, files, 'review-only', { model: 'offline', provider: 'testing' });
    assert.equal(response.status, 400, prompt);
    assert.equal((await response.json()).error, 'DOCUMENT_REVIEW_ONLY');
  }
  assert.equal(h.db.rows.length, 0);
  assert.equal(provider.mock.callCount(), 0);
  assert.deepEqual(h.counts, before);
  assert.equal(isAttachedFactQuestion('¿Qué fecha indica el Word?', files), true);

  // Use the worker's actual context builder and completion adapter. The
  // queue and model are not required for this boundary test.
  for (const goal of [...comparisons, advice]) {
    const documentPolicy = buildDocumentDeliveryPolicy({ goal, displayGoal: goal, files });
    assert.equal(documentPolicy.mode, 'chat_only', goal);
    assert.equal(documentPolicy.autoGenerate, false);
    const full = shouldUseDeterministicAttachmentAnswer({ goal, files, documentPolicy, env: {} });
    assert.equal(full, true, goal);
    const uploadedFileContext = await buildUploadedFileContext(prisma,
      { userId: 'owner', fileIds: files, query: full ? '' : goal, maxChars: full ? 120000 : 36000 });
    const calls = [];
    const client = { chat: { completions: { create: async payload => {
      calls.push(JSON.stringify(payload.messages));
      return { choices: [{ message: { content: 'Se ven dos plazos distintos en las versiones de prueba. Uno indica quince días y el otro veinte.' } }] };
    } } } };
    await buildLlmAttachmentRecoveryAnswer({ goal, uploadedFileContext,
      env: { NODE_ENV: 'test', AGENT_TASK_LLM_RECOVERY: '1' },
      pinnedRuntime: { model: 'offline', provider: 'testing', client } });
    assert.equal(calls.length, 1);
    for (const value of ['15', '20']) assert.match(calls[0], new RegExp('DATO-' + value));
  }
  assert.deepEqual(h.counts, before);
  provider.mock.restore();
  // The rejected requests must not have reserved the idempotency key.
  const result = (await frames(await h.edit('Cambia «DATO-15» por «DATO-25».', [files[0]], 'review-only'))).at(-1);
  assert.equal(result.ok, true);
  assert.equal(result.files.length, 1);
  assert.equal(h.counts.engine, before.engine + 1);
});
