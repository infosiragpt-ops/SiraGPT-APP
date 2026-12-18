'use strict';

const { createHash } = require('node:crypto');

// The user's existing message is the reservation. The chat row serializes the
// short claim/commit transactions across API workers. Never hold the lock
// while opening files, rendering or contacting a model.
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const requestId = ({ userId, chatId, idempotencyKey }) => 'deu' + digest([userId, chatId, idempotencyKey]);
const replyId = id => 'dea' + id.slice(3);
const scope = ({ userId, chatId }) => ({ chatId, deletedAt: null, chat: { userId, deletedAt: null } });
const reject = (status, error, message) => ({ status, body: { error, code: error, message, retryable: false } });
const busy = () => reject(409, 'DOCUMENT_EDIT_BUSY', 'Hay una edición en curso en este chat. Espera a que termine para continuar.');
const conflict = () => reject(409, 'DOCUMENT_EDIT_CONFLICT', 'El identificador ya corresponde a otra solicitud. Revisa el historial antes de enviar otra edición.');
const missing = () => reject(404, 'chat_not_found', 'La conversación no está disponible.');
const history = () => reject(409, 'DOCUMENT_EDIT_INTERRUPTED', 'No hay una copia confirmada para este pedido. Revisa la conversación antes de enviar una nueva edición.');

function displayFiles(files) {
  return files.map(({ id, name, originalName, type, mimeType, attachmentKind, size }) => ({
    id, name, originalName, type, mimeType, attachmentKind, size,
  }));
}

async function lockChat(tx, { userId, chatId }) {
  const rows = await tx.$queryRaw`SELECT id FROM "chats" WHERE id = ${chatId} AND "userId" = ${userId}
    AND "deletedAt" IS NULL FOR UPDATE`;
  return rows.length === 1;
}

async function running(db, who) {
  const row = await db.message.findFirst({
    where: { ...scope(who), role: 'USER', id: { startsWith: 'deu' },
      metadata: { path: ['documentEdit', 'state'], equals: 'active' } },
    select: { id: true, metadata: true },
  });
  if (!row) return null;
  if (row.id !== requestId({ ...who, idempotencyKey: row.metadata?.idempotencyKey })) throw new Error('INVALID_DOCUMENT_TURN');
  return row;
}

function closed(row, state) {
  const { trace, ...info } = row.metadata.documentEdit;
  return { ...row.metadata, documentEdit: { ...info, state, finishedAt: Date.now() } };
}

async function expireLocked(tx, who, row) {
  const info = row.metadata.documentEdit;
  if (!(Date.now() > info.expiresAt)) return false;
  const stopped = Boolean(info.cancelRequested);
  const code = stopped ? 'CANCELLED' : 'INTERRUPTED';
  await tx.message.create({ data: {
    id: replyId(row.id), chatId: who.chatId, role: 'ASSISTANT',
    content: stopped ? 'Edición detenida. No se confirmó ninguna copia.'
      : 'Se interrumpió la edición antes de confirmar la copia. El documento original se conserva.',
    metadata: { idempotencyKey: row.metadata.idempotencyKey, source: 'document-editor',
      streamId: row.metadata.streamId, documentResult: { code, ok: false } },
    ...(info.trace ? { agentMetadata: { ...info.trace, terminal: code } } : {}),
  } });
  await tx.message.update({ where: { id: row.id }, data: { metadata: closed(row, 'interrupted') } });
  return true;
}

async function readReply(db, who, id) {
  const saved = await db.message.findFirst({ where: { ...scope(who), id: replyId(id), role: 'ASSISTANT' },
    select: { id: true, files: true, metadata: true, content: true } });
  if (!saved?.metadata?.documentResult) return null;
  const files = typeof saved.files === 'string' ? JSON.parse(saved.files) : (saved.files || []);
  if (!Array.isArray(files)) throw new Error('INVALID_DOCUMENT_RESULT');
  const { ok, code } = saved.metadata.documentResult;
  return { type: 'done', chatId: who.chatId, userMessageId: id, assistantMessageId: saved.id, content: saved.content,
    files, ok: ok === true, ...(code ? { code } : {}), ...(!ok && files.length ? { partial: true } : {}), replayed: true };
}

async function claimDocumentTurn(prisma, request, admit) {
  const { userId, chatId, idempotencyKey, streamId, prompt, fileIds, model, provider, permission,
    followLatest, processedFiles, budgetMs } = request;
  const id = requestId(request);
  const fingerprint = digest([prompt, fileIds, model, provider, permission, !!followLatest]);
  return prisma.$transaction(async tx => {
    if (!await lockChat(tx, request)) return missing();
    const active = await running(tx, request);
    if (active && !await expireLocked(tx, request, active)) {
      if (active.id === id && active.metadata.documentEdit.fingerprint !== fingerprint) return conflict();
      return busy();
    }
    const prior = await tx.message.findFirst({ where: { chatId, id }, select: { metadata: true, deletedAt: true } });
    if (prior) {
      if (prior.deletedAt || prior.metadata?.documentEdit?.fingerprint !== fingerprint) return conflict();
      const replay = await readReply(tx, request, id);
      return replay ? { replay } : history();
    }
    // Old, copied and non-editor turns have no trustworthy input digest.
    // Never re-run a request under an identity already used in history.
    if (await tx.message.findFirst({ where: { chatId, metadata: { path: ['idempotencyKey'], equals: idempotencyKey } },
      select: { id: true } })) return conflict();
    const admission = await admit(tx);
    if (!admission.ok) return admission;
    const startedAt = Date.now();
    const documentEdit = { state: 'active', fingerprint, startedAt, budgetMs, expiresAt: startedAt + budgetMs + 30_000 };
    const files = displayFiles(processedFiles);
    await tx.message.create({ data: { id, role: 'USER', chatId, content: prompt,
      files: files.length ? JSON.stringify(files) : null,
      metadata: { source: 'document-editor', idempotencyKey, streamId, documentEdit } } });
    await tx.chat.update({ where: { id: chatId }, data: { updatedAt: new Date() } });
    return { turn: { id, userId, chatId, idempotencyKey, streamId, startedAt, budgetMs } };
  });
}

async function commitDocumentReply(prisma, turn, data) {
  return prisma.$transaction(async tx => {
    if (!await lockChat(tx, turn)) throw new Error('DOCUMENT_CHAT_MISSING');
    const active = await running(tx, turn);
    if (active?.id !== turn.id || active.metadata.streamId !== turn.streamId) throw new Error('DOCUMENT_TURN_CLOSED');
    const info = active.metadata.documentEdit;
    if (Date.now() > info.expiresAt) throw new Error('DOCUMENT_TURN_EXPIRED');
    if (info.cancelRequested && data.metadata?.documentResult?.code !== 'CANCELLED') {
      data = { ...data, files: null, content: 'Edición detenida. No se entregó una copia.',
        metadata: { ...data.metadata, documentResult: { ok: false, code: 'CANCELLED' } },
        ...(data.agentMetadata ? { agentMetadata: { ...data.agentMetadata, terminal: 'CANCELLED' } } : {}) };
    }
    const reply = await tx.message.create({ data: { ...data, id: replyId(turn.id) } });
    await tx.message.update({ where: { id: turn.id }, data: { metadata: closed(active, 'closed') } });
    return reply;
  });
}

async function pendingDocumentEdit(prisma, who) {
  let row = await running(prisma, who);
  if (!row) return null;
  if (Date.now() > row.metadata.documentEdit.expiresAt) {
    row = await prisma.$transaction(async tx => {
      if (!await lockChat(tx, who)) return null;
      const current = await running(tx, who);
      return current && !await expireLocked(tx, who, current) ? current : null;
    });
    if (!row) return null;
  }
  const { trace, startedAt, budgetMs, cancelRequested } = row.metadata.documentEdit;
  return { userMessageId: row.id, assistantMessageId: replyId(row.id), streamId: row.metadata.streamId, idempotencyKey: row.metadata.idempotencyKey,
    startedAt, budgetMs, elapsedMs: Math.max(0, Date.now() - startedAt), stopping: Boolean(cancelRequested), trace };
}

// Only the owning stream can update its status. Progress writes cannot revive
// a closed turn or erase a concurrent stop request.
async function updateDocumentTurn(prisma, who, { stop = false, trace } = {}) {
  return prisma.$transaction(async tx => {
    if (!await lockChat(tx, who)) return null;
    const row = await running(tx, who);
    if (!row || row.metadata.streamId !== who.streamId || (who.id && row.id !== who.id)) return null;
    const documentEdit = { ...row.metadata.documentEdit };
    if (trace) documentEdit.trace = trace;
    if (stop) documentEdit.cancelRequested = true;
    if (stop || trace) await tx.message.update({ where: { id: row.id }, data: { metadata: { ...row.metadata, documentEdit } } });
    return documentEdit.cancelRequested ? 'stop' : 'active';
  });
}

module.exports = { claimDocumentTurn, commitDocumentReply, pendingDocumentEdit, updateDocumentTurn, readReply, displayFiles };
