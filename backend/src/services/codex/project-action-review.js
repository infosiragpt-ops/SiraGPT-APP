'use strict';

const { createHash } = require('node:crypto');
const { redactPayloadDeep } = require('../../utils/log-redaction');

const COMMANDS = new Set(['project_exec', 'project_preview_start', 'project_preview_stop']);
const isProjectCommand = name => COMMANDS.has(name);
const isProjectAction = name => isProjectCommand(name) || name === 'project_open_pull_request';
const needsProjectReview = name => name === 'project_write' || name === 'project_edit' || isProjectAction(name);

// Arguments can contain source code, build settings and draft PR text. Keep
// them off SSE and audit rows, bind a snapshot to a single private approval.
// Replay only the serialized snapshot, even if the original object mutates.
function prepareProjectAction({ action, args, projectId, chatId, signal, stillBound }) {
  const denied = { ok: false, code: 'review_unavailable', message: 'No se pudo revisar la acción. Comprueba los parámetros y elimina cualquier dato privado.' };
  if (!isProjectAction(action) || !args || typeof args !== 'object' || Array.isArray(args)
    || !projectId || !chatId || typeof stillBound !== 'function') return denied;
  let details;
  try {
    details = JSON.stringify(args);
    if (details !== JSON.stringify(redactPayloadDeep(args)) || /[\u202a-\u202e\u2066-\u2069]/.test(details)
        || details.includes('\\u0000') || Buffer.byteLength(details) > 128 * 1024) return denied;
  } catch { return denied; }
  const display = Object.freeze({ projectId, chatId, action,
    output: createHash('sha256').update(details).digest('hex'), bytes: Buffer.byteLength(details) });
  return {
    ok: true,
    display,
    load: async () => {
      if (signal?.aborted || !(await stillBound()) || signal?.aborted) return null;
      return { ...display, details };
    },
    arguments: () => JSON.parse(details),
  };
}

module.exports = { isProjectCommand, isProjectAction, needsProjectReview, prepareProjectAction };
