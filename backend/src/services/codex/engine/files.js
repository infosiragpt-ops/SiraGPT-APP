'use strict';

/**
 * codex/engine/files — what stands between the engine and a file that exists.
 *
 * The engine replaces a file without looking at it. Here a replacement needs
 * that the model has seen the version it is about to lose, and in «Protegido»
 * the user reads the exact result before it is written.
 */

const { validText } = require('../project-edits');
const { cancelled, conflict, digest, editorError } = require('../project-file-turn');

const BOM = '\uFEFF';
const refusal = (code, message) => ({ ok: false, code, message });

/** What the engine's `edit` leaves, for text that is in the file exactly as given. */
function applyEdit(source, { oldString, newString, replaceAll = false }) {
  const windows = source.includes('\r\n');
  if (windows ? /(?:^|[^\r])\n/.test(source) : source.includes('\r')) {
    return refusal('mixed_line_endings', 'Este archivo mezcla saltos de línea y no se puede mostrar el cambio exacto al usuario. Reescríbelo completo con write.');
  }
  const lines = (text) => text.replaceAll('\r\n', '\n');
  const [text, wanted, replacement] = [source, oldString, newString].map(lines);
  if (wanted === replacement) return refusal('no_change', 'El texto nuevo es igual al anterior.');
  const pieces = wanted ? text.split(wanted) : [text];
  if (pieces.length === 1) {
    return refusal('text_not_found', 'Ese texto no está en el archivo tal como lo escribiste. Vuelve a leerlo y copia el fragmento exacto, sin los números de línea.');
  }
  if (pieces.length > 2 && !replaceAll) {
    return refusal('text_repeated', `Ese texto aparece ${pieces.length - 1} veces. Añade más contexto para que sea único, o usa replaceAll.`);
  }
  const content = pieces.join(replacement);
  return { ok: true, content: windows ? content.replaceAll('\n', '\r\n') : content };
}

const applyWrite = (source, { content }) => ({ ok: true, content: source.startsWith(BOM) && !content.startsWith(BOM) ? BOM + content : content });

function createProjectFiles({ runner, projectId }) {
  /** path → the version the model has seen whole. */
  const seen = new Map();

  /** `revision` is null when there is no such file. Throws what the runner says. */
  async function current(path) {
    let file;
    try {
      file = await runner.readEditorFile(projectId, path);
    } catch (cause) {
      if ((cause?.body?.error || cause?.publicCode || cause?.code) === 'file_not_found') return { text: '', revision: null };
      throw cause;
    }
    if (file?.ok !== true || file.readOnly || file.truncated || !validText(file.content)) throw Object.assign(new Error('not an editable text'), { code: 'file_read_only' });
    return { text: file.content, revision: file.revision };
  }

  /** The model has just read or written all of it. Nobody waits for this until a replacement does. */
  function know(path) {
    seen.set(path, current(path).then(({ revision }) => revision, () => undefined));
  }

  async function unseen(path, revision) {
    if (revision === null || revision === await seen.get(path)) return null;
    return refusal('read_required', `${path} ya existe y no has leído completa su versión actual. Léelo con read y conserva lo que no te pidieron cambiar, o cambia solo lo necesario con edit.`);
  }

  /**
   * One change: `change(source)` gives the text it leaves, or why it cannot be.
   * @param {{ path: string, replaces: boolean, change: (source: string) => object }} request
   */
  function createChange({ path, replaces, change }) {
    /** Before it is written: `approved` is what the user saw. */
    async function refuses(approved) {
      if (!approved && !replaces) return null;
      try {
        const { text, revision } = await current(path);
        if (!approved) return await unseen(path, revision);
        const next = change(text);
        return revision === approved.revision && next.ok && digest(next.content) === approved.output ? null : conflict();
      } catch (cause) {
        return editorError(cause);
      }
    }

    /** Only an approved change promised an exact result. */
    async function written(approved) {
      if (approved && (await current(path).catch(() => ({}))).revision !== approved.output) return editorError(null, { writing: true });
      // After an edit the model still knows the file only if it did before.
      if (replaces || seen.has(path)) know(path);
      return null;
    }

    async function review({ chatId, signal }, stillBound) {
      if (signal?.aborted) return cancelled();
      let before;
      try { before = await current(path); } catch (cause) { return editorError(cause); }
      const next = (replaces && await unseen(path, before.revision)) || change(before.text);
      if (!next.ok) return next;
      const { revision } = before;
      const after = next.content;
      if (!validText(after)) return refusal('content_too_large', 'El archivo quedaría por encima de 500 KB. Divídelo.');
      const display = Object.freeze({ projectId, chatId, path, revision, output: digest(after), bytes: Buffer.byteLength(after) });
      return { ok: true, display, load: async () => {
        if (signal?.aborted || !(await stillBound())) return null;
        const now = await current(path).catch(() => null);
        if (!now || now.revision !== revision || signal?.aborted || !(await stillBound())) return null;
        return { ...display, before: now.text, after };
      } };
    }

    // The shape that agents/project-workspace-tools asks for a review.
    return { refuses, written, reviewer: { prepareReview: review, prepareEditReview: review } };
  }

  return {
    know,
    write: (path, input) => createChange({ path, replaces: true, change: (source) => applyWrite(source, input) }),
    edit: (path, input) => createChange({ path, replaces: false, change: (source) => applyEdit(source, input) }),
  };
}

module.exports = { applyEdit, createProjectFiles };
