'use strict';

/**
 * Prod 2026-12-23: with GPT 6 Luna picked, every agent task (a deck, a
 * question about an attached Word) ended in «El modelo elegido no pudo
 * responder». OpenAI's Chat Completions takes function tools on that model
 * only at effort "none", and the task loop sent its tools without the field.
 *
 * These tests run the whole task (real react loop, real OpenAI client) against
 * a local server that answers the way the API does.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { withTaskEnv, rememberEnv, payload } = require('./helpers/agent-retry-runner.cjs');
const { buildDocumentDeliveryPolicy } = require('../src/services/agents/document-delivery-policy');
const sampling = require('../src/services/ai/openai-sampling-params');

const REJECTION = (model) => `Function tools with reasoning_effort are not supported for ${model} in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'.`;

/** api.openai.com for a model that takes tools only at effort "none". */
async function withOpenAIServer({ answer, reject = REJECTION, acceptNone = true }, fn) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      const tools = (body.tools || []).map((tool) => tool.function?.name);
      requests.push({ model: body.model, tools: tools.length, effort: body.reasoning_effort });
      res.setHeader('content-type', 'application/json');
      if (tools.length && !(acceptNone && body.reasoning_effort === 'none')) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: { message: reject(body.model), type: 'invalid_request_error', param: 'reasoning_effort', code: null } }));
        return;
      }
      const message = tools.includes('finalize')
        ? { role: 'assistant', content: '', tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'finalize', arguments: JSON.stringify({ answer }) } }] }
        : { role: 'assistant', content: answer };
      res.end(JSON.stringify({
        id: 'chatcmpl-1', object: 'chat.completion', model: body.model,
        choices: [{ index: 0, finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message }],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      }));
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const restoreEnv = rememberEnv(['OPENAI_BASE_URL', 'REDIS_URL']);
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  delete process.env.REDIS_URL;
  sampling.__resetForTests();
  try {
    return await fn(requests);
  } finally {
    restoreEnv();
    sampling.__resetForTests();
    server.closeAllConnections?.();
    await new Promise((resolve) => { server.close(resolve); });
  }
}

/** The attached Word of the capture, without a database behind it. */
async function withAttachedWord(taskId, fn) {
  const prisma = require('../src/config/database');
  const documentIntelligence = require('../src/services/document-intelligence');
  const file = {
    id: `file-${taskId}`, userId: `user-${taskId}`, filename: 'levantamiento.docx', originalName: 'LEVANTAMIENTO DE OBSERVACIONES.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 384000, path: '/tmp/levantamiento.docx',
    extractedText: [
      'Gestión administrativa y satisfacción del usuario en una municipalidad distrital, 2025.',
      'El objetivo fue determinar la relación entre la gestión administrativa y la satisfacción del usuario.',
      'La investigación fue aplicada, de enfoque cuantitativo, diseño no experimental y nivel correlacional, con una muestra de 120 usuarios.',
      'Se obtuvo un coeficiente Rho de Spearman de 0.742 con significancia de 0.000, lo que indica una correlación positiva alta.',
      'Se concluyó que una mejor gestión administrativa se asocia con una mayor satisfacción de los usuarios.',
    ].join(' '),
    openaiFileId: null, documentAnalysis: null,
  };
  const original = { many: prisma.file.findMany, first: prisma.file.findFirst, analyze: documentIntelligence.analyzeFile };
  prisma.file.findMany = async () => [file];
  prisma.file.findFirst = async () => file;
  documentIntelligence.analyzeFile = async () => null;
  try { return await fn(file); } finally {
    prisma.file.findMany = original.many;
    prisma.file.findFirst = original.first;
    documentIntelligence.analyzeFile = original.analyze;
  }
}

const nativeRun = () => {
  const { run } = require('../src/services/react-agent');
  return (client, args) => run(client, args);
};

test('GPT 6 Luna answers a task: the capture of 2026-12-23 (a Word and «dame un resumen com si fuera un antecedente de tesis»)', async () => {
  const taskId = 'task-gpt6-word';
  const answer = 'En una municipalidad distrital, el estudio de 2025 tuvo como objetivo determinar la relación entre la gestión administrativa y la satisfacción del usuario. Fue aplicado, cuantitativo, no experimental y correlacional, con 120 usuarios. Halló un Rho de Spearman de 0.742 (p = 0.000), una correlación positiva alta, y concluyó que una mejor gestión administrativa se asocia con mayor satisfacción.';
  await withOpenAIServer({ answer }, (requests) => withAttachedWord(taskId, (file) => withTaskEnv('gpt6-word', nativeRun(), async ({ runAgentTaskJob, taskStore }) => {
    const goal = 'dame un resumen com si fuera un antecedente de tesis';
    // The route's own reading of the turn: a summary of an attached Word is
    // delivered as a Word too, so it goes through the tool loop.
    const documentPolicy = buildDocumentDeliveryPolicy({ goal, displayGoal: goal, files: [file.id] });
    assert.equal(documentPolicy.mode, 'doc_required');
    const result = await runAgentTaskJob(payload(taskId, {
      model: 'gpt-6-luna', modelPinned: true, goal, displayGoal: goal, documentPolicy, maxSteps: 12,
      files: [file.id], fileMetadata: [{ id: file.id, name: file.originalName, mimeType: file.mimeType }],
    }));
    const { streamState } = taskStore.getTaskSnapshotForUser(taskId, `user-${taskId}`);
    assert.equal(result.status, 'completed', `${streamState.stoppedReason}: ${streamState.finalText}`);
    assert.match(streamState.finalText, /Rho de Spearman de 0\.742/);
    assert.doesNotMatch(streamState.finalText, /no pudo responder|No pude verificar/);
    const withTools = requests.filter((request) => request.tools > 0);
    assert.ok(withTools.length > 0, 'the task sends native tools');
    assert.ok(requests.every((request) => request.model === 'gpt-6-luna'), 'the picked model only');
    assert.ok(withTools.every((request) => request.effort === 'none'), 'no request is wasted on a 400');
  })));
});

test('an answer about an attached file is sent back once for the lookup tools, then stands', () => {
  const { createFinalizeGuard } = require('../src/services/agents/agent-task-runner');
  const steps = [{ actions: [{ tool: 'finalize', observation: { answer: 'x' } }] }];
  const reading = { requiredTools: ['docintel_analyze', 'rag_retrieve', 'self_rag_answer'] };
  const guard = createFinalizeGuard({ finalizeProfile: reading, attachmentsInPrompt: true });
  assert.deepEqual(guard({ steps }).missingTools, reading.requiredTools, 'the model gets its chance to read more');
  assert.equal(guard({ steps }).ok, true, 'the prompt carries the text: the answer is not thrown away');

  const unread = createFinalizeGuard({ finalizeProfile: reading });
  assert.equal(unread({ steps }).ok, false);
  assert.equal(unread({ steps }).ok, false, 'without the text the lookup stays mandatory');
  const read = [{ actions: [{ tool: 'rag_retrieve', observation: { ok: true, passages: ['…'] } }] }, ...steps];
  assert.equal(unread({ steps: [{ actions: [{ tool: 'rag_retrieve', observation: { error: 'no index' } }] }, ...steps] }).ok, false, 'a failed lookup reads nothing');
  assert.equal(unread({ steps: read }).ok, true, 'one of the four is enough');

  const research = createFinalizeGuard({ finalizeProfile: { requiredTools: ['web_search', 'rag_retrieve'] }, attachmentsInPrompt: true });
  assert.equal(research({ steps }).ok, false);
  assert.deepEqual(research({ steps }).missingTools, ['web_search', 'rag_retrieve'], 'any other evidence stays mandatory');
});

test('the prompt holds the attachments only when every file is there whole', async () => {
  const { buildUploadedFileContext } = require('../src/services/message-attachments');
  const documentIntelligence = require('../src/services/document-intelligence');
  const analyze = documentIntelligence.analyzeFile;
  documentIntelligence.analyzeFile = async () => null;
  const short = 'La investigación fue aplicada, de enfoque cuantitativo y nivel correlacional, con 120 usuarios. ';
  const row = (id, name, text) => ({ id, userId: 'u', filename: name, originalName: name, mimeType: 'application/pdf', size: 10, path: `/tmp/none/${name}`, extractedText: text, openaiFileId: null, documentAnalysis: null });
  const complete = async (...rows) => {
    let coverage = null;
    await buildUploadedFileContext({ file: { findMany: async () => rows, findFirst: async ({ where }) => rows.find((item) => item.id === where.id) } }, { userId: 'u', fileIds: rows.map((item) => item.id), query: 'dame un resumen', onCoverage: (value) => { coverage = value; } });
    return coverage?.complete === true;
  };
  try {
    assert.equal(await complete(row('a', 'tesis.pdf', short.repeat(3))), true);
    assert.equal(await complete(row('a', 'tesis.pdf', short.repeat(3)), row('b', 'informe del asesor.pdf', '')), false, 'one of the two is unreadable');
    assert.equal(await complete(row('a', 'acta 1.pdf', ''), row('b', 'acta 2.pdf', '')), false, 'an inventory of scans is not their text');
    assert.equal(await complete(row('a', 'tesis.pdf', short.repeat(4000))), false, 'an excerpt is not the whole thesis');
  } finally { documentIntelligence.analyzeFile = analyze; }
});

test('a model that starts rejecting tools is repaired once and remembered', async () => {
  await withOpenAIServer({ answer: 'Listo.' }, (requests) => withTaskEnv('gpt6-memo', nativeRun(), async ({ runAgentTaskJob }) => {
    for (const taskId of ['task-gpt6-memo-1', 'task-gpt6-memo-2']) {
      const result = await runAgentTaskJob(payload(taskId, { model: 'gpt-6.5-terra', modelPinned: true }));
      assert.equal(result.status, 'completed');
    }
    const efforts = requests.filter((request) => request.tools > 0).map((request) => request.effort);
    assert.equal(efforts[0], undefined, 'the family is not known in advance');
    assert.ok(efforts.length > 2 && efforts.slice(1).every((effort) => effort === 'none'), JSON.stringify(efforts));
  }));
});

test('a cause nobody can repair names the picked model as the picker does, never «El modelo elegido»', async () => {
  const prisma = require('../src/config/database');
  const original = prisma.aiModel?.findFirst;
  prisma.aiModel.findFirst = async ({ where }) => (where.name === 'gpt-6-luna'
    ? { name: 'gpt-6-luna', displayName: 'GPT 6 Luna', provider: 'OpenAI', description: null } : null);
  try {
    await withOpenAIServer({ answer: '', acceptNone: false, reject: () => 'Invalid schema for function.' }, (requests) => withTaskEnv('gpt6-name', nativeRun(), async ({ runAgentTaskJob, taskStore }) => {
      const taskId = 'task-gpt6-name';
      const result = await runAgentTaskJob(payload(taskId, { model: 'gpt-6-luna', modelPinned: true }));
      const { streamState } = taskStore.getTaskSnapshotForUser(taskId, `user-${taskId}`);
      assert.equal(result.status, 'failed');
      assert.equal(streamState.finalText, 'GPT 6 Luna no pudo responder. No cambié de modelo; elige otro en el selector o inténtalo más tarde.');
      assert.ok(requests.every((request) => request.model === 'gpt-6-luna'), 'no other model answers');
    }));
  } finally {
    prisma.aiModel.findFirst = original;
  }
});
