'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { serializeMessage, serializeBigIntFields } = require('../src/utils/bigint-serializer');
const {
  publicTaskView, publicTaskEvent, publicTaskMetadata, publicTaskState, publicStepLabel,
} = require('../src/services/agents/task-presentation');

const hidden = 'sample-internal-do-not-project';
const privateParts = { agentGoal: hidden, executionProfile: { step: hidden }, systemContract: hidden };
const answer = 'Dos más dos son cuatro.';
const source = { title: 'Página de prueba', url: 'https://example.org/resultado' };
const file = {
  id: 'out', filename: 'Ensayo.docx', mime: 'application/msword', sizeBytes: 120,
  downloadUrl: '/api/agent/artifacts/out', sourceFileId: 'before',
  documentVersion: { id: 'v2', version: 2, sourceFileId: 'before' },
};
const queue = { queue: 'local', jobId: 'job1', position: 2, status: 'queued' };
const progress = { percent: 18, phase: 'working', etaMs: null, honest: true };
const step = {
  id: 's1', label: hidden, reasoning: hidden, status: 'done',
  toolCalls: [{
    stepId: 's1', tool: 'web_search', args: hidden, preview: hidden,
    output: { ok: true, resultCount: 3, sources: [{ ...source, snippet: hidden },
      { url: 'file:///private' }, { url: 'http://account@example.org/' }], raw: hidden },
  }],
};
const legacy = {
  ...privateParts, finalText: answer, done: true,
  meta: { taskId: 'a1', runtimeProvider: hidden, runtimeModel: hidden, model: hidden, openclawRuntime: hidden },
  steps: [step], artifacts: [{ ...file, prompt: hidden, model: hidden, debug: hidden }],
  repairs: [{ status: 'queued', ...privateParts }],
  approvals: [{ id: 'a', decision: 'approve', payload: privateParts }],
  checkpoints: [{ id: 'cp', status: 'resumed', resumedWebSearch: true, payload: privateParts }],
  queue: { ...queue, ...privateParts }, progress: { ...progress, ...privateParts },
  stoppedReason: 'final_answer:' + hidden,
};

function isPublic(value) {
  assert.ok(!JSON.stringify(value).includes(hidden));
}

test('project historical snapshots with public sources, truthful steps, resume, files and positions', () => {
  const raw = structuredClone(legacy);
  const receipt = publicTaskView({
    ...privateParts, status: 'completed', streamState: raw,
    stats: { steps: 1, trace: hidden }, lastError: null,
    lastEventSeq: 5, sinceSeq: 3, skippedSideEffects: 1, ackedTerminal: false,
    events: [
      { type: 'final_text', markdown: answer, seq: 4, ...privateParts },
      { type: 'done', dbMessageId: 'msg-2', stats: { artifacts: 1, ...privateParts }, seq: 5, stoppedReason: 'final_answer:' + hidden },
    ],
  });
  isPublic(receipt);
  assert.deepEqual(raw, legacy);
  assert.deepEqual(receipt.events.map(event => event.seq), [4, 5]);
  assert.equal(receipt.lastError, null);
  assert.equal(receipt.events[1].dbMessageId, 'msg-2');
  assert.equal(receipt.events[1].stoppedReason, 'final_answer');
  assert.equal(receipt.skippedSideEffects, 1);
  assert.equal(receipt.ackedTerminal, false);
  const state = receipt.streamState;
  assert.equal(state.steps[0].label, 'Búsqueda web');
  assert.equal(state.steps[0].status, 'done');
  assert.deepEqual(state.steps[0].toolCalls[0].output, { ok: true, resultCount: 3, sources: [source] });
  assert.deepEqual(state.artifacts, [file]);
  assert.deepEqual(state.queue, queue);
  assert.deepEqual(state.progress, progress);
  assert.equal(state.checkpoints[0].resumedWebSearch, true);
  assert.equal(state.approvals[0].decision, 'approve');
  assert.equal(state.finalText, answer);
  assert.deepEqual(publicTaskState(state), state);
});

test('apply the same projection to legacy chat messages with JSON metadata or a string', () => {
  const fence = '\x60\x60\x60';
  const content = fence + 'agent-task-state\n' + JSON.stringify(legacy) + '\n' + fence + '\n\n' + answer;
  const meta = {
    source: 'agent-task', status: 'completed', taskId: 'a1', displayGoal: '¿Cuánto suma?',
    ...privateParts, artifacts: legacy.artifacts,
    documentPolicy: { mode: 'doc_required', format: 'docx', reason: hidden },
    workspaceDelivery: { status: 'completed', imported: 1, ...privateParts },
    mediaDeliveryHandoff: 'handoff', transcriptionFileIds: ['source'], companionFileIds: ['second'],
  };
  for (const input of [meta, JSON.stringify(meta)]) {
    const message = { metadata: input, role: 'ASSISTANT', content, tokens: 5n };
    const direct = serializeMessage(message);
    const nested = serializeBigIntFields({ messages: [message] }).messages[0];
    assert.deepEqual(direct, nested);
    isPublic(direct);
    assert.equal(typeof direct.metadata, typeof input);
    const metadata = typeof input === 'string' ? JSON.parse(direct.metadata) : direct.metadata;
    assert.deepEqual(metadata.artifacts, [file]);
    assert.equal(metadata.mediaDeliveryHandoff, 'handoff');
    assert.deepEqual(metadata.companionFileIds, ['second']);
    assert.deepEqual(metadata.workspaceDelivery, { status: 'completed', imported: 1 });
    assert.equal(metadata.documentPolicy.format, 'docx');
    assert.deepEqual(JSON.parse(direct.content.split('\n')[1]), publicTaskState(legacy));
    assert.ok(direct.content.endsWith('\n\n' + answer));
    assert.equal(serializeMessage(direct).content, direct.content);
    assert.equal(serializeMessage({ ...message, role: 'USER' }).content, content);
    assert.equal(message.content, content);
  }
  const other = { source: 'media-delivery', ...privateParts };
  assert.equal(publicTaskMetadata(other), other);
});

test('SSE projects the action label and whitelisted fields, and never drops the sequence of an unfamiliar event', () => {
  const events = [
    { type: 'meta', taskId: 'a1', tools: ['web_search'], model: hidden, runtimeProvider: hidden },
    { type: 'step_start', id: 's1', label: hidden, reasoning: hidden },
    { type: 'tool_call', stepId: 's1', tool: 'web_search', preview: hidden },
    { type: 'tool_output', stepId: 's1', tool: 'web_search', ...step.toolCalls[0].output },
    { type: 'file_artifact', artifact: legacy.artifacts[0] },
    { type: 'human_approval_required', approvalId: 'p1', action: 'edit', reason: 'Guardar copia' },
    { type: 'checkpoint', status: 'saved', label: 'LangGraph durable listo' },
    { type: 'future_event', explanation: hidden },
    { type: 'resume_advisory', gapFrom: 5, gapTo: 20, resumeStatus: 'history_gap' },
    { type: 'error', message: hidden, code: 'E_TASK_CONTEXT_CHANGED' },
  ].map((event, i) => publicTaskEvent({ ...event, seq: i + 1, progress, payload: privateParts, ...privateParts }));
  isPublic(events);
  assert.deepEqual(events.map(e => e.seq), [1,2,3,4,5,6,7,8,9,10]);
  assert.deepEqual(events[3].sources, [source]);
  assert.deepEqual(events[4].artifact, file);
  assert.equal(events[5].approvalId, 'p1');
  assert.equal(events[6].label, 'Preparación de la tarea');
  assert.equal(events[7].type, 'future_event');
  assert.equal(events[8].gapTo, 20);
  assert.match(events[9].message, /conversación/);
  for (const tool of ['word_document', 'read_file', 'web_search', 'xlsx', 'finalize', 'memory_recall']) {
    const label = publicStepLabel(tool);
    assert.equal(publicTaskEvent({ type: 'step_start', label }).label, label);
  }
});

test('report an unconfirmed queue outcome without replay advice or a raw worker error', () => {
  const raw = 'La tarea se detuvo ' + hidden;
  const event = publicTaskEvent({ type: 'error', code: 'E_ATTEMPT_UNCONFIRMED', message: raw, retryable: false });
  assert.equal(event.retryable, false);
  assert.match(event.message, /Revisa el resultado/);
  const queued = publicTaskEvent({ type: 'error', code: 'queue_outcome_unknown', retryable: false, message: raw });
  assert.equal(queued.retryable, false);
  assert.match(queued.message, /Revisa el chat/);
  isPublic(queued);
  const failure = publicTaskView({ streamState: { error: raw, errorCode: event.code, retryable: false }, lastError: raw });
  assert.equal(failure.lastError, event.message);
  assert.equal(failure.streamState.error, event.message);
  assert.equal(failure.streamState.retryable, false);
  isPublic(failure);
  isPublic(publicTaskEvent({ type: 'error', message: raw }));
});

test('older ordinary chat artifacts retain their handoff and drop private execution data', () => {
  const fence = '\x60\x60\x60';
  const state = { ...legacy, meta: {
    ...legacy.meta, mediaDeliveryHandoff: 'job', transcriptionFileIds: ['clip'],
    runtime: { name: 'openclaw-level', routing: hidden }, ...privateParts,
  } };
  const row = serializeMessage({ role: 'ASSISTANT', content: fence + 'agent-task-state\n' + JSON.stringify(state) + '\n' + fence });
  isPublic(row);
  const receipt = JSON.parse(row.content.split('\n')[1]);
  assert.equal(receipt.meta.mediaDeliveryHandoff, 'job');
  assert.deepEqual(receipt.meta.transcriptionFileIds, ['clip']);
  assert.deepEqual(receipt.artifacts, [file]);
});
