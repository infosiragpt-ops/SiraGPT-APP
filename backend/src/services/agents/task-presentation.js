'use strict';

// A recoverable task contains private inputs, tool arguments and checkpoints.
// Do not spread those objects into a message, an HTTP response or an SSE frame.
// Project both live and historical data, without mutating the runner's snapshot.
const { stopCode } = require('../agent-harness/trace-values');
const { presentTaskError, TASK_ERROR_LABELS, formatRateLimitUserMessage } = require('../../utils/task-error-classifier');

const array = value => Array.isArray(value) ? value : [];
const strings = value => array(value).filter(item => typeof item === 'string');

function fields(row, keys) {
  const result = {};
  for (const key of keys.split(' ')) {
    const value = row?.[key];
    if (value === null || ['string', 'boolean', 'number'].includes(typeof value)) result[key] = value;
    else if (value instanceof Date) result[key] = value.toISOString();
  }
  return result;
}

const { publicStepLabel, publicActivity } = require('./public-step-labels');

function stepLabel(row) {
  if (publicActivity(row.label)) return row.label;
  if (row.id === 'media_transcription') return 'Transcripción de archivos';
  if (row.id === 'media_translation') return 'Traducción';
  return publicStepLabel(row.toolCalls?.[0]?.tool || row.tool);
}

const policy = item => item && fields(item, 'mode format autoGenerate template complexity');
const progressKeys = 'percent etaMs etaLabel phase phaseLabel honest';
const statsKeys = 'steps artifacts durationMs';
const queueKeys = 'status queue jobId position estimatedWaitMs updatedAt';
const frameKeys = 'aspectRatio label sourceUrl url';
const waitKeys = 'startedAt expectedMs';
const approvalKeys = 'id status tool action reason decision ts';
const gateKeys = 'id gate label passed score overallScore summary ts';
const checkpointKeys = 'id label status ts';
const referenceKeys = 'id documentId analysisId fileId page section title';
const repairKeys = 'attempt status message ts';
const projectList = (list, keys) => array(list).map(item => fields(item, keys));

function publicArtifact(item) {
  const result = fields(item, 'id filename mime format category kind durationSeconds sizeBytes downloadUrl sourceFileId');
  // The player of a voice or a song names the engine the person chose. The
  // next change of it starts from all that it was asked to be.
  if (item?.category === 'audio') Object.assign(result, fields(item, 'model brief'));
  if (item?.documentVersion) result.documentVersion = fields(item.documentVersion, 'id version sourceFileId');
  if (item?.validation) result.validation = fields(item.validation, 'ok passed status score pages rows sheets slides');
  return result;
}

// The card of a picture that is being drawn, and the request that draws it again.
function publicPicture({ request, ...card }) {
  const again = fields(request, 'prompt userText fileId operation background aspectRatio quality imageCount target replyToImage');
  for (const key of ['referenceFileIds', 'documentFileIds']) if (request?.[key]) again[key] = strings(request[key]);
  if (request?.selection) again.selection = fields(request.selection, 'x y width height');
  return { ...fields(card, 'aspectRatio imageCount sourceUrl'), request: again };
}

// What a voice, a song or a search was asked with, besides its text.
function publicRequest(request) {
  const again = fields(request, 'model modelId language accent effect stability voiceId durationSeconds style mood influence topK target batchSize topic others repliedId');
  if (request?.voiceSettings) again.voiceSettings = fields(request.voiceSettings, 'stability similarity_boost style use_speaker_boost');
  return again;
}

function publicTaskMetadata(input) {
  let row = input;
  if (typeof input === 'string') {
    try { row = JSON.parse(input); } catch { return input; }
  }
  if (row?.source !== 'agent-task') return input;
  const result = fields(row, 'source kind taskId displayGoal status updatedAt errorCode pickedModelUnavailable ' +
    'mediaDeliveryAmended mediaDeliveryHandoff mediaDeliveryCopy imageVision generatedPairEdit ' +
    'recentArtifactEdit sourcePreservingEdit clarification sourceWords usefulWords bibliographyRows');
  if (row.stoppedReason) result.stoppedReason = stopCode(row.stoppedReason);
  if (row.artifacts) result.artifacts = array(row.artifacts).map(publicArtifact);
  if (row.documentPolicy) result.documentPolicy = policy(row.documentPolicy);
  if (row.picture) result.picture = publicPicture(row.picture);
  if (row.request) result.request = publicRequest(row.request);
  if (row.styleNoted) result.styleNoted = { ...fields(row.styleNoted, 'title'), notes: strings(row.styleNoted.notes) };
  // What an academic search found is shown with its report, as the search made it.
  if (row.kind === 'research' && row.selectedSources) Object.assign(result, { selectedSources: row.selectedSources, stats: row.stats });
  if (row.workspaceDelivery) result.workspaceDelivery = fields(row.workspaceDelivery, 'status workspaceId imported');
  for (const key of ['transcriptionFileIds', 'sourceFileIds', 'companionFileIds', 'stoppedFileIds', 'mediaDeliveryChanges']) {
    if (Array.isArray(row[key])) result[key] = strings(row[key]);
  }
  if (row.mediaBatch) result.mediaBatch = fields(row.mediaBatch, 'total ready failed pending stopped partial analyzed translated');
  if (row.mediaRefine) result.mediaRefine = fields(row.mediaRefine, 'fileId range queued reason');
  return typeof input === 'string' ? JSON.stringify(result) : result;
}

function meta(row) {
  const result = fields(row, 'taskId assistantMessageId goal');
  if (typeof row.model === 'string' && /^Sira(?: [\p{L}\d.+ -]{1,35})?$/u.test(row.model)) result.model = row.model;
  result.tools = strings(row.tools).filter(name => /^[a-z][a-z0-9_.-]{0,63}$/i.test(name));
  return result;
}

// Chat uses short activity cards, while queued tasks persist resumable events.
// Both share the same visible metadata and file handoff references.
function chatProgressMeta(input = {}) {
  const result = meta(input);
  if (input.mediaDeliveryHandoff) {
    result.mediaDeliveryHandoff = input.mediaDeliveryHandoff;
    result.transcriptionFileIds = strings(input.transcriptionFileIds);
  }
  if (input.runtime?.turnPolicy) {
    result.runtime = { turnPolicy: fields(input.runtime.turnPolicy, 'toolCallMode shouldRunAgentic') };
  }
  return result;
}

function checkpoint(row) {
  const result = fields(row, checkpointKeys);
  if (/^(LangGraph durable|Grafo durable|OpenClaw)/i.test(result.label)) result.label = 'Preparación de la tarea';
  if (row?.status === 'resumed' && row.resumedWebSearch === true) result.resumedWebSearch = true;
  return result;
}

const allowedErrors = {
  queue_outcome_unknown: 'No se confirmó el estado de la tarea. Revisa el chat antes de volver a enviarla.',
  E_ATTEMPT_UNCONFIRMED: 'La tarea se detuvo porque no pude confirmar el último paso. Revisa el resultado antes de repetir el pedido.',
  E_HISTORY_UNAVAILABLE: 'No se pudo leer el historial de la conversación.',
  E_TASK_CONTEXT_CHANGED: 'La conversación cambió. Revisa los últimos mensajes antes de volver a intentarlo.',
  E_MESSAGE_PERSISTENCE: 'No se pudo confirmar el guardado del mensaje.',
  E_SERVER_RESTART: 'El servidor se reinició antes de terminar. Vuelve a enviarlo.',
  E_IMAGE: 'No se pudo crear la imagen. Intenta de nuevo en unos segundos.',
  E_MODEL_3D: 'No se pudo crear el modelo 3D. Intenta de nuevo en unos minutos.',
  E_VOICE: 'No se pudo generar el audio. Intenta de nuevo en unos segundos.',
  E_VOICE_BUSY: 'Sira Voz está ocupado con otra generación. Intenta de nuevo en unos segundos.',
  E_MUSIC: 'No se pudo generar la música. Intenta de nuevo en unos segundos.',
  E_MUSIC_CREDITS: 'No hay créditos suficientes para una pista de esta duración. Prueba con una más corta.',
  E_MUSIC_MODEL: 'El modelo de música elegido no está disponible. Elige otro y vuelve a intentarlo.',
  E_WEB_PAGE: 'No se pudo crear la página web. Intenta de nuevo en unos segundos.',
  E_RESEARCH: 'No se pudo completar la búsqueda académica. Intenta de nuevo en unos segundos.',
};

function taskError(message, code) {
  if (Object.hasOwn(allowedErrors, code)) return allowedErrors[code];
  if (/^(Tarea detenida por el usuario\.|Tarea detenida\.|Se canceló la tarea\.?)$/.test(message)) return message;
  // The legacy classifier can preserve arbitrary sentences containing a known
  // phrase. Only canonical labels and a bounded retry duration cross the wire.
  if (Object.values(TASK_ERROR_LABELS).includes(message) || Object.values(allowedErrors).includes(message)) return message;
  if (Object.hasOwn(TASK_ERROR_LABELS, code)) return TASK_ERROR_LABELS[code];
  const named = presentTaskError({ message, code });
  if (named.code === 'E_RATE_LIMITED') return formatRateLimitUserMessage(named.retryAfterMs);
  return TASK_ERROR_LABELS[named.code] || TASK_ERROR_LABELS.E_PROVIDER;
}

// Retain only the public result fields of a finished search. Tool inputs,
// raw previews and provider diagnostics must stay out of the saved message.
function publicToolOutput(tool, evt) {
  const output = { ok: evt.ok === true };
  if (tool !== 'web_search' || evt.ok !== true) return output;
  if (Number.isSafeInteger(evt.resultCount) && evt.resultCount >= 0) output.resultCount = evt.resultCount;
  if (Array.isArray(evt.sources)) {
    output.sources = evt.sources.slice(0, 8).flatMap(source => {
      if (typeof source?.url !== 'string' || source.url.length > 2048) return [];
      try {
        const url = new URL(source.url);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return [];
        return [{ url: url.href, title: typeof source.title === 'string' ? source.title.slice(0, 300) : '' }];
      } catch { return []; }
    });
  }
  return output;
}

const eventFields = Object.freeze({
  queue_status: queueKeys,
  repair_attempt: repairKeys,
  quality_gate: gateKeys,
  human_approval_required: approvalKeys + ' approvalId',
  human_approval_resolved: 'approvalId decision',
  resume_advisory: 'resumeStatus resumeLabel sinceSeq gapFrom gapTo',
  cycle_init: 'documentType field citationStyle code',
  cycle_stage: 'stage status label',
  'run.started': 'runId assistantMessageId',
  step_done: 'ok',
  'step.finished': 'ok',
  final_text: 'markdown',
  heartbeat: 'at',
  cowork_file_changed: 'workspaceId',
  tool_call: 'tool language',
  tool_output: 'tool partial',
  error: 'code retryAfterMs retryable removedBeforeDispatch',
  'run.failed': 'code retryAfterMs retryable',
});

function publicTaskEvent(event) {
  const result = fields(event, 'type id seq ts taskId stepId ' + progressKeys);
  if (event?.progress) result.progress = fields(event.progress, progressKeys);
  if (Object.hasOwn(eventFields, result.type)) Object.assign(result, fields(event, eventFields[result.type]));
  switch (result.type) {
    case 'meta':
      return { ...result, ...meta(event) };
    case 'document_policy':
      result.policy = policy(event.policy || event.documentPolicy);
      break;
    case 'document_analysis':
      result.analysisIds = strings(event.analysisIds);
      result.evidenceRefs = projectList(event.evidenceRefs, referenceKeys);
      break;
    case 'cycle_init':
      result.stages = projectList(event.stages, 'id label');
      break;
    case 'checkpoint':
      return { ...result, ...checkpoint(event) };
    case 'step_start':
    case 'step.started':
    case 'step.updated':
      if (event.label || result.type !== 'step.updated') result.label = stepLabel(event);
      if (typeof event.icon === 'string') result.icon = event.icon;
      break;
    case 'tool_output':
      return { ...result, ...publicToolOutput(result.tool, event) };
    case 'file_artifact':
      if (event.artifact) result.artifact = publicArtifact(event.artifact);
      break;
    case 'research':
      result.step = event.step; // already only what its card draws (chat-task.js)
      break;
    case 'pictures':
      result.pictures = projectList(event.pictures, frameKeys);
      break;
    case 'wait':
      result.wait = fields(event.wait, waitKeys);
      break;
    case 'cowork_file_changed':
      result.file = fields(event.file, 'id path version mime size artifactId');
      break;
    case 'done':
    case 'run.succeeded':
      result.stats = fields(event.stats, statsKeys);
      result.stoppedReason = stopCode(event.stoppedReason);
      if (event.dbMessageId != null) result.dbMessageId = event.dbMessageId;
      break;
    case 'error':
    case 'run.failed':
      result.message = taskError(event.message, result.code);
      break;
  }
  // Unknown event families still advance the cursor. Their arbitrary payloads
  // are private until a presentation contract is defined.
  return result;
}

function publicTaskState(state) {
  if (!state) return null;
  const result = {
    steps: array(state.steps).filter(Boolean).map(step => ({
      ...fields(step, 'id activeStepId icon status'),
      label: stepLabel(step),
      toolCalls: array(step.toolCalls).filter(Boolean).map(call => ({
        ...fields(call, 'tool stepId'),
        ...(call.output ? { output: publicToolOutput(call.tool, call.output) } : {}),
      })),
    })),
    artifacts: array(state.artifacts).map(publicArtifact),
    finalText: typeof state.finalText === 'string' ? state.finalText : '',
    done: state.done === true,
    checkpoints: array(state.checkpoints).map(checkpoint),
    qualityGates: projectList(state.qualityGates, gateKeys),
    repairs: projectList(state.repairs, repairKeys),
    approvals: projectList(state.approvals, approvalKeys),
  };
  if (state.meta) result.meta = meta(state.meta);
  if (state.queue) result.queue = fields(state.queue, queueKeys);
  if (state.pictures) result.pictures = projectList(state.pictures, frameKeys);
  if (state.wait) result.wait = fields(state.wait, waitKeys);
  if (state.progress) result.progress = fields(state.progress, progressKeys);
  if (state.documentPolicy) result.documentPolicy = policy(state.documentPolicy);
  if (state.documentAnalysisIds) result.documentAnalysisIds = strings(state.documentAnalysisIds);
  if (state.evidenceRefs) result.evidenceRefs = projectList(state.evidenceRefs, referenceKeys);
  if (typeof state.retryable === 'boolean') result.retryable = state.retryable;
  if (state.stoppedReason) result.stoppedReason = stopCode(state.stoppedReason);
  if (typeof state.errorCode === 'string') result.errorCode = state.errorCode;
  if (state.error) result.error = taskError(state.error, result.errorCode);
  return result;
}

function publicTaskView(task) {
  const result = fields(task, 'ok taskId status displayGoal chatId assistantMessageId jobId queue traceId ' +
    'createdAt updatedAt lastEventAt completedAt cancelledAt failedAt lastEventSeq sinceSeq ' +
    'resumeStatus resumeLabel gapFrom gapTo firstRetainedSeq skippedCount skippedSideEffects ackedTerminal alive');
  if (task.fileIds) result.fileIds = strings(task.fileIds);
  if (task.stats) result.stats = fields(task.stats, statsKeys);
  if (task.checkpoints) result.checkpoints = array(task.checkpoints).map(checkpoint);
  if (Object.hasOwn(task, 'lastError')) result.lastError = task.lastError ? taskError(task.lastError, task.streamState?.errorCode) : task.lastError;
  result.documentPolicy = policy(task.documentPolicy);
  result.streamState = publicTaskState(task.streamState);
  result.events = array(task.events).map(publicTaskEvent);
  result.artifacts = array(task.artifacts).map(publicArtifact);
  return result;
}

module.exports = { chatProgressMeta, publicTaskEvent, publicTaskView, publicTaskMetadata, publicTaskState, publicStepLabel, publicToolOutput };
