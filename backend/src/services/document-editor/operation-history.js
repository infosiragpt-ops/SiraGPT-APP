'use strict';

const { randomUUID } = require('node:crypto');

// Pair only operations that actually execute. Callers supply a fixed label,
// never document excerpts, tool arguments or an estimate based on a timer.
function operationHistory(onEvent, signal) {
  const emit = event => { try { onEvent(event); } catch { /* A disconnected listener cannot authorize a result. */ } };
  return async function run(tool, label, kind, task, accepted = () => true) {
    signal?.throwIfAborted();
    const startedAt = Date.now();
    const op = { tool, callId: randomUUID(), kind, label, description: label, startedAt };
    emit({ ...op, step: 'tool_call', status: 'running' });
    let ok = false;
    try {
      const result = await task();
      signal?.throwIfAborted();
      ok = Boolean(accepted(result));
      return result;
    } finally {
      const endedAt = Date.now();
      emit({ ...op, step: 'tool_result', endedAt, durationMs: Math.max(0, endedAt - startedAt),
        status: ok ? 'done' : signal?.aborted ? 'cancelled' : 'error', ok });
    }
  };
}

module.exports = { operationHistory };

// Only fixed operation names are replayed. Never store descriptions, tool
// arguments, text previews, thumbnails or provider-generated identifiers.
const labels = {
  open_docx: 'Leyendo la estructura del documento', locate: 'Localizando los cambios en el documento',
  cover_pages: 'Revisando la primera página', cover_data: 'Reuniendo los datos de la portada', insert_cover: 'Armando la portada',
  request_edit: 'Consultando al modelo elegido', save_copy: 'Preparando la copia de Word',
  verify_scope: 'Comprobando ubicación, contenido y formato', verify_package: 'Verificando la copia',
  verify_intent: 'Comprobando la petición', verify_visual: 'Revisando las páginas',
  doc_outline: 'Leyendo la estructura del documento', doc_read: 'Revisando el documento',
  doc_find: 'Buscando en el documento', web_search: 'Buscando fuentes', web_fetch: 'Consultando una fuente',
  fill_field: 'Completando un campo', set_cell: 'Editando una celda', set_cells: 'Editando las celdas',
  set_slide_notes: 'Actualizando las notas del presentador',
  add_word_comment: 'Anclando el comentario al párrafo',
  replace_text: 'Reemplazando texto', insert_paragraph: 'Agregando un párrafo',
  insert_table_row: 'Agregando una fila', delete: 'Eliminando contenido', set_format: 'Aplicando formato',
  set_checkbox: 'Marcando una casilla', fill_content_control: 'Completando un control',
  undo: 'Deshaciendo un cambio', finish: 'Comparando la copia y el original',
  pdf_highlight: 'Resaltando la frase en una copia', pdf_verify: 'Verificando texto, página y resaltado',
  open: 'Abriendo el documento', exact: 'Aplicando el cambio exacto', publish: 'Guardando la copia',
};
const staticStages = new Set(['Abriendo el documento', 'Aplicando el cambio exacto', 'Verificando el archivo editado',
  'Comprobando que los cambios cumplen tu petición', 'Localizando la portada', 'Comparando la portada y el resto del documento',
  'Editando la imagen del documento']);
function privateStage(frame) {
  const tool = Object.hasOwn(labels, frame.tool) ? frame.tool : undefined;
  const label = tool ? labels[tool] : staticStages.has(frame.label) ? frame.label : 'Procesando el documento';
  const op = { type: 'stage', label, ...(tool ? { tool } : {}) };
  if (frame.callId) op.callId = require('node:crypto').createHash('sha256').update(String(frame.callId)).digest('hex').slice(0, 20);
  if (['tool_call', 'tool_result', 'tool_progress'].includes(frame.step)) op.step = frame.step;
  if (['document', 'check', 'edit', 'search'].includes(frame.kind)) op.kind = frame.kind;
  if (['done', 'error', 'running', 'cancelled', 'interrupted'].includes(frame.status)) op.status = frame.status;
  if (typeof frame.ok === 'boolean') op.ok = frame.ok;
  return op;
}

module.exports.privateStage = privateStage;
