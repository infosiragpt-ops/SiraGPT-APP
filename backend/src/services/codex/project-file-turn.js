'use strict';

const { createHash } = require('node:crypto');
const { EDITOR_MAX_BYTES } = require('./editor-file-contract');
const { validText, applyEdits } = require('./project-edits');

function digest(value) { return createHash('sha256').update(value, 'utf8').digest('hex'); }
const error = (code, message) => ({ ok: false, code, message });
const conflict = () => error('file_conflict', 'El archivo cambió durante la edición. Vuelve a abrirlo para revisar la versión actual.');
const unavailable = () => error('runner_unreachable', 'El ejecutor no pudo confirmar la versión del archivo.');
const cancelled = () => error('cancelled', 'Se canceló el trabajo en el proyecto.');

function editorError(cause, { writing = false, existing = false } = {}) {
  const code = cause?.body?.error || cause?.publicCode || cause?.code;
  if (code === 'file_conflict' && writing && !existing) {
    return error('file_conflict', 'La ruta ya existe y no se ha leído la versión actual.');
  }
  if (code === 'file_conflict' || (existing && code === 'file_not_found')) return conflict();
  if (code === 'file_busy') return error(code, 'El archivo está ocupado. Vuelve a comprobar la versión actual.');
  if (code === 'file_not_found' && !writing) return error(code, 'No hay archivo en esta ruta.');
  if (['unsafe_path', 'protected_path', 'file_read_only', 'binary_file', 'file_too_large'].includes(code)) {
    return error(code, 'Solo se pueden editar archivos de texto permitidos de hasta 500 KB.');
  }
  // A transport failure can arrive after the runner committed. Do not retry
  // the write or use a blind batch operation to "recover" it.
  return writing ? error('incomplete_write', 'No pude confirmar el guardado. Comprueba el archivo antes de reintentar.') : unavailable();
}

// Retain ranges and digests for this turn, never complete source files. Byte
// revisions are issued by the runner, never accepted in model tool arguments.
function includeRange(entry, start, end) {
  const combined = [];
  for (const [from, to] of [...entry.ranges, [start, end]].sort((a, b) => a[0] - b[0])) {
    const prior = combined.at(-1);
    if (prior && from <= prior[1]) prior[1] = Math.max(prior[1], to);
    else combined.push([from, to]);
  }
  entry.ranges = combined;
  entry.complete = combined.length === 1 && combined[0][0] === 0 && combined[0][1] === entry.length;
}

function pageOf(content, { offset, column, limit, maxChars, maxResult }) {
  const lines = content.split('\n');
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(column) || !Number.isSafeInteger(limit)
    || offset < 0 || column < 0 || offset >= lines.length || column > lines[offset].length
    || (column && /[\uDC00-\uDFFF]/.test(lines[offset][column] || ''))) return null;
  let start = column;
  for (let i = 0; i < offset; i++) start += lines[i].length + 1;
  const desired = lines.slice(offset, offset + limit).join('\n').slice(column);
  // The observation limit is lower than the file limit. Page the serialized
  // content instead of counting an omitted middle as reviewed by the model.
  let end = Math.min(maxChars, desired.length);
  if (JSON.stringify(desired.slice(0, end)).length > maxResult) {
    let low = 0;
    while (low < end) {
      const mid = Math.ceil((low + end) / 2);
      if (JSON.stringify(desired.slice(0, mid)).length > maxResult) end = mid - 1;
      else low = mid;
    }
    if (/[\uD800-\uDBFF]/.test(desired[end - 1] || '')) end--;
  }
  if (end < desired.length && /[\uDC00-\uDFFF]/.test(desired[end] || '')) end--;
  if (desired.length && !end) return null;
  let next;
  if (end < desired.length) {
    const visible = desired.slice(0, end).split('\n');
    next = { offset: offset + visible.length - 1, column: visible.at(-1).length + (visible.length === 1 ? column : 0) };
  } else if (offset + limit < lines.length) next = { offset: offset + limit, column: 0 };
  // A line-limit boundary omits one newline from the visible slice, while
  // a character-limit boundary may end immediately *after* a visible newline.
  const lineBreakAfter = Boolean(next && end === desired.length);
  return { start, stop: start + end + Number(lineBreakAfter),
    data: { offset, ...(column ? { column } : {}), limit, totalLines: lines.length,
      content: desired.slice(0, end), truncated: Boolean(offset || column || next), ...(next ? { next, lineBreakAfter } : {}) } };
}

async function currentText({ runner, path, projectId }, revision) {
  try {
    const current = await runner.readEditorFile(projectId, path);
    if (current?.ok !== true || current.error || current.readOnly || current.truncated || current.path !== path
        || !validText(current.content) || current.sizeBytes !== Buffer.byteLength(current.content)
        || !revision || current.revision !== revision || digest(current.content) !== revision) return null;
    return current.content;
  } catch (cause) {
    return !revision && (cause?.body?.error || cause?.publicCode) === 'file_not_found' ? '' : null;
  }
}

function createProjectFileTurn(maxObservationChars = 8000) {
  const entries = new Map();
  const checked = new WeakMap();
  const savedEdits = new WeakMap();
  const keyFor = ({ userId, chatId, projectId, path }) => JSON.stringify([userId, chatId, projectId, path]);
  async function read(input) {
    const { runner, projectId, path, signal } = input;
    const key = keyFor(input);
    if (signal?.aborted) return cancelled();
    if (typeof runner?.readEditorFile !== 'function') return unavailable();
    let output;
    try { output = await runner.readEditorFile(projectId, path); }
    catch (cause) { return editorError(cause, { existing: entries.has(key) }); }
    if (signal?.aborted) return cancelled();
    if (output?.readOnly || output?.truncated) return editorError({ code: 'file_read_only' });
    const content = output?.content;
    if (output?.ok !== true || output.error || output.path !== path || !validText(content)
      || output.sizeBytes !== Buffer.byteLength(content, 'utf8') || output.sizeBytes > EDITOR_MAX_BYTES
      || output.revision !== digest(content)) return unavailable();
    const entry = entries.get(key) || { revision: output.revision, length: content.length, ranges: [], complete: false };
    if (entry.revision !== output.revision || entry.saving) return conflict();
    const maxResult = maxObservationChars - JSON.stringify(path).length - 390;
    if (maxResult < 8) return error('observation_limit', 'La ruta supera el espacio disponible para la lectura.');
    const page = pageOf(content, { ...input, maxResult });
    if (!page) return error('invalid_range', 'Indica una posición válida dentro del archivo.');
    includeRange(entry, page.start, page.stop);
    entries.set(key, entry);
    const result = { ok: true, path, ...page.data, complete: entry.complete, revision: output.revision };
    if (entry.complete) checked.set(result, { revision: entry.revision, path });
    return result;
  }

  async function write(input) {
    const { runner, projectId, path, signal, content } = input;
    if (signal?.aborted) return cancelled();
    if (typeof runner?.saveEditorFile !== 'function') return unavailable();
    if (!validText(content)) {
      return error('invalid_content', 'Se requiere texto UTF-8 válido de hasta 500 KB.');
    }
    const key = keyFor(input);
    const entry = entries.get(key);
    if (entry?.saving) return conflict();
    if (entry && !entry.complete) return error('read_required',
      'La lectura fue parcial. Lee las páginas restantes con project_read antes de sustituir el archivo.');
    const expectedRevision = entry?.revision ?? null;
    if (input.baseRevision && input.baseRevision !== expectedRevision) return conflict();
    const approved = input.approved;
    if (approved && (approved.path !== path || approved.projectId !== projectId || approved.chatId !== input.chatId
      || approved.revision !== expectedRevision || approved.output !== digest(content))) return conflict();
    const pending = { saving: true };
    entries.set(key, pending);
    try {
      const output = await runner.saveEditorFile(projectId, { path, content, expectedRevision });
      const bytes = Buffer.byteLength(content, 'utf8');
      if (output?.ok !== true || output.error || output.truncated || output.readOnly || output.written !== 1 || output.path !== path
        || output.sizeBytes !== bytes || output.revision !== digest(content)) return editorError(null, { writing: true });
      entries.set(key, { revision: output.revision, length: content.length, ranges: [[0, content.length]], complete: true });
      return { ok: true, path, bytes, revision: output.revision };
    } catch (cause) {
      return editorError(cause, { writing: true, existing: Boolean(entry) });
    } finally {
      if (entries.get(key) === pending) {
        if (entry) entries.set(key, entry);
        else entries.delete(key);
      }
    }
  }
  // An in-process receipt binds the bounded model page to the digest of
  // every byte just read by the server. A copied result, model argument or
  // old checkpoint cannot manufacture that association.
  function verifies(observation, expected) {
    const proof = checked.get(observation);
    if (!proof || proof.path !== observation.path || proof.revision !== observation.revision) return false;
    return expected === undefined || (typeof expected === 'string' && digest(expected) === proof.revision);
  }
  async function planEdits(input) {
    if (input.signal?.aborted) return cancelled();
    const entry = entries.get(keyFor(input));
    if (entry?.saving) return conflict();
    if (!entry?.complete) return error('read_required', 'Lee el archivo completo en este turno antes de editarlo.');
    if (typeof input.runner?.readEditorFile !== 'function') return unavailable();
    const source = await currentText(input, entry.revision);
    if (input.signal?.aborted) return cancelled();
    if (source == null || entries.get(keyFor(input)) !== entry) return conflict();
    const draft = applyEdits(source, input.edits);
    if (!draft.ok) return draft;
    return { ok: true, content: draft.content, baseRevision: entry.revision,
      signature: digest(JSON.stringify(input.edits)), changes: input.edits.length };
  }

  async function edit(input, stillBound) {
    const planned = await planEdits(input);
    if (!planned.ok) return planned;
    if (!(await stillBound())) return error('project_changed', 'El proyecto cambió durante la revisión.');
    const saved = await write({ ...input, baseRevision: planned.baseRevision, content: planned.content });
    if (!saved.ok) return saved;
    const result = Object.freeze({ ...saved, changes: planned.changes });
    savedEdits.set(result, planned.signature);
    return result;
  }

  function verifiesEdit(result, args) {
    if (!savedEdits.has(result) || !Array.isArray(args?.edits) || result.path !== args.path) return false;
    return savedEdits.get(result) === digest(JSON.stringify(args.edits));
  }

  async function prepareEditReview(input, stillBound) {
    const planned = await planEdits(input);
    if (!planned.ok) return planned;
    return prepareReview({ ...input, baseRevision: planned.baseRevision, content: planned.content }, stillBound);
  }

  // The review carries only a descriptor through SSE. Read the actual input
  // on demand after checking both the permission and current project binding.
  async function prepareReview(input, stillBound) {
    const { signal, path, content, projectId, chatId, runner } = input;
    if (signal?.aborted) return cancelled();
    if (!validText(content) || typeof runner?.readEditorFile !== 'function') return unavailable();
    const entry = entries.get(keyFor(input));
    if (entry?.saving) return conflict();
    if (entry && !entry.complete) return error('read_required', 'Lee todo el archivo antes de pedir permiso para sustituirlo.');
    const revision = entry?.revision ?? null;
    if (input.baseRevision && input.baseRevision !== revision) return conflict();
    const display = Object.freeze({ projectId, chatId, path, revision, output: digest(content), bytes: Buffer.byteLength(content) });
    const inspect = () => currentText(input, revision);
    if (!entry && await inspect() == null) return error('read_required', 'Comprueba la ruta con project_read antes de editarla.');
    return { ok: true, display, load: async () => {
      if (signal?.aborted || !(await stillBound())) return null;
      const before = await inspect();
      if (before == null || signal?.aborted || !(await stillBound())) return null;
      return { ...display, before, after: content };
    } };
  }
  return { read, write, edit, verifies, verifiesEdit, prepareReview, prepareEditReview };
}

function interruption({ toolName, result }) {
  if (!toolName.startsWith('project_')) return null;
  if (typeof result?.error === 'string' && result.error.includes('permission_denied:')) {
    return { finalAnswer: 'Detuve el trabajo porque no se autorizó la acción del proyecto. No volví a intentarla.',
      stoppedReason: 'coding_interrupted' };
  }
  if (result?.ok !== false) return null;
  const messages = {
    project_changed: 'El proyecto de este chat cambió o ya no está disponible. Detuve el trabajo. Revisa el proyecto antes de continuar.',
    codex_forbidden: 'Tu cuenta ya no tiene permiso para programar y detuve el trabajo. Pide el acceso a un administrador.',
    file_conflict: 'El archivo cambió o ya existe en la ruta elegida. Detuve la edición para conservar la versión actual. Revisa los cambios antes de continuar.',
    file_busy: 'El archivo está ocupado. Detuve la edición para no sobrescribir otros cambios. Vuelve a abrirlo antes de continuar.',
    incomplete_write: 'No pude confirmar el guardado. Detuve el trabajo. Comprueba la versión del proyecto antes de reintentar.',
  };
  return Object.hasOwn(messages, result.code)
    ? { finalAnswer: messages[result.code], stoppedReason: 'coding_interrupted' } : null;
}

module.exports = { cancelled, conflict, createProjectFileTurn, digest, editorError, interruption };
