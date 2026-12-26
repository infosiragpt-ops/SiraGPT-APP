'use strict';

const { TERMINAL_TOOL_FAILURES } = require('./terminal-outcome');
const { resolveTurnFiles, assertSelectedSavXlsxInputs } = require('./artifacts');
const { loadConversationContext, withThread } = require('./conversation-context');
const { createExecutionLimits, ExecutionLimit, stopAtLimit, serializableOptions } = require('./execution-limits');

class SelectedFilesUnavailable extends Error {
  constructor() {
    super(TERMINAL_TOOL_FAILURES.selected_files_unavailable);
    this.code = 'selected_files_unavailable';
  }
}

// Only race side-effect-free reads here. Storage writes retain the queue's
// writer slot until confirmed, failed, or explicitly marked indeterminate.
function readInputs(params, operation) {
  const limits = createExecutionLimits({
    startedAtMs: params.startedAtMs, turnDeadlineMs: params.turnDeadlineMs,
    turnWallMs: params.turnDeadlineMs || 120_000,
  });
  return limits.run(params.signal, operation);
}

function readTurnContext(params) {
  if (params.standaloneDocument) return null;
  return readInputs(params, async () => withThread(params.conversationContext === undefined
    ? await loadConversationContext(params) : params.conversationContext, params));
}

async function prepareTurnSources(params, loadFilesByIds) {
  const {
    prisma, userId, chatId, instruction, attachedFiles = [], fileIds = [], fileMetadata = [],
    standaloneDocument = false, skills = [],
  } = params;
  if (standaloneDocument && (attachedFiles?.length || fileIds?.length || skills?.length)) {
    throw new Error('Una creación independiente no admite archivos ni habilidades anteriores.');
  }
  const turn = { ...params, ...serializableOptions(params) };
  return readInputs(turn, async (signal, check) => {
    // A selected ID is authoritative. Re-read it under the authenticated
    // owner, even when the caller also supplied a buffer without lineage.
    const ids = [...new Set((Array.isArray(fileIds) ? fileIds : []).map(String).filter(Boolean))];
    const loaded = ids.length
      ? await loadFilesByIds({ prisma, userId, fileIds: ids, fileMetadata, signal })
      : attachedFiles;
    check();
    assertSelectedSavXlsxInputs({ instruction, fileIds: ids, loadedFiles: loaded });
    if (ids.length) {
      const present = new Set(loaded.filter(file => file.buffer?.length).map(file => String(file.fileId)));
      if (ids.some(id => !present.has(id))) throw new SelectedFilesUnavailable();
    }

    const conversationContext = standaloneDocument ? null : turn.conversationContext === undefined
      ? await loadConversationContext(turn) : turn.conversationContext;
    check();
    const resolved = await resolveTurnFiles({
      prisma, userId, chatId, attachedFiles: loaded, standaloneDocument, instruction, signal,
      documents: conversationContext?.documents,
      another: conversationContext?.asks === 'new',
    });
    check();
    return { ...turn, sourceFiles: resolved.files, priorArtifactId: resolved.latest?.id || null, conversationContext };
  });
}

function inputFailure(error, onEvent, orchestrated = false) {
  const base = { ok: false, skipped: false, summary: '', artifacts: [],
    ...(orchestrated ? { orchestrated, nodes: [], tokensUsed: 0, estimatedResponses: 0 } : {}) };
  if (error instanceof ExecutionLimit) return { ...base, ...stopAtLimit(error.code, onEvent) };
  if (!(error instanceof SelectedFilesUnavailable)) throw error;
  onEvent?.({ type: 'error', code: error.code, message: error.message, iteration: 0, retryable: false });
  return { ...base, steps: [], iterations: 0, stoppedReason: error.code, errorMessage: error.message };
}

module.exports = { prepareTurnSources, readTurnContext, inputFailure };
