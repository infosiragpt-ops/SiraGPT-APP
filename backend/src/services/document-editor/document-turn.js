'use strict';

const { createHash } = require('node:crypto');
const { MAX_TRACE_EVENTS } = require('../agent-runner/activity-trace');

// The user's existing message is the reservation. The chat row serializes the
// short claim/commit transactions across API workers. Never hold the lock
// while opening files, rendering or contacting a model.
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const requestId = ({ userId, chatId, idempotencyKey }) => 'deu' + digest([userId, chatId, idempotencyKey]);
const replyId = id => 'dea' + id.slice(3);
const scope = ({ userId, chatId }) => ({ chatId, deletedAt: null, chat: { userId, deletedAt: null } });
const reject = (status, error, message) => ({ status, body: { error, code: error, message, retryable: false } });
const busy = source => reject(409, 'DOCUMENT_EDIT_BUSY', (creates(source) ? 'Hay un documento en preparación' : 'Hay una edición en curso')
  + ' en este chat. Espera a que termine para continuar.');
const conflict = () => reject(409, 'DOCUMENT_EDIT_CONFLICT', 'El identificador ya corresponde a otra solicitud. Revisa el historial antes de enviar otra edición.');
const missing = () => reject(404, 'chat_not_found', 'La conversación no está disponible.');
const history = () => reject(409, 'DOCUMENT_EDIT_INTERRUPTED', 'No hay una copia confirmada para este pedido. Revisa la conversación antes de enviar una nueva edición.');

// Work whose question row is its reservation: an edit, or a new document.
const SOURCES = new Set(['document-editor', 'doc.generate']);
const creates = source => source === 'doc.generate';
const STOPPED_CREATION = 'Creación detenida. No se entregó ningún archivo.';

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

// Answers a reservation nobody will finish: stopped, out of time or cut by a restart.
async function answerLocked(tx, who, row, code) {
  const { source, idempotencyKey, streamId, documentEdit: { trace } } = row.metadata;
  const stopped = code === 'CANCELLED';
  await tx.message.create({ data: {
    id: replyId(row.id), chatId: who.chatId, role: 'ASSISTANT',
    content: creates(source)
      ? stopped ? STOPPED_CREATION : 'Se interrumpió la creación del documento antes de terminarlo. Vuelve a pedirlo.'
      : stopped ? 'Edición detenida. No se confirmó ninguna copia.'
        : 'Se interrumpió la edición antes de confirmar la copia. El documento original se conserva.',
    metadata: { idempotencyKey, source, ...(creates(source) ? { questionId: row.id, outcome: 'error' } : {}),
      streamId, documentResult: { code, ok: false } },
    ...(trace ? { agentMetadata: { ...trace, terminal: code } } : {}),
  } });
  await tx.message.update({ where: { id: row.id }, data: { metadata: closed(row, 'interrupted') } });
}

async function expireLocked(tx, who, row) {
  const info = row.metadata.documentEdit;
  if (!(Date.now() > info.expiresAt)) return false;
  await answerLocked(tx, who, row, info.cancelRequested ? 'CANCELLED' : 'INTERRUPTED');
  return true;
}

async function readReply(db, who, id, { receiptStream } = {}) {
  const saved = await db.message.findFirst({ where: { ...scope(who), id: replyId(id), role: 'ASSISTANT' },
    select: { id: true, files: true, metadata: true, content: true, ...(receiptStream ? { agentMetadata: true } : {}) } });
  if (!saved?.metadata?.documentResult) return null;
  if (receiptStream && (saved.id !== replyId(id) || !SOURCES.has(saved.metadata.source)
    || saved.metadata.streamId !== receiptStream || saved.metadata.idempotencyKey !== who.idempotencyKey
    || typeof saved.metadata.documentResult.ok !== 'boolean')) return null;
  const files = typeof saved.files === 'string' ? JSON.parse(saved.files) : (saved.files || []);
  if (!Array.isArray(files)) throw new Error('INVALID_DOCUMENT_RESULT');
  const { ok, code } = saved.metadata.documentResult;
  return { type: 'done', chatId: who.chatId, userMessageId: id, assistantMessageId: saved.id, content: saved.content,
    ...(receiptStream ? { streamId: receiptStream, trace: traceForReceipt(saved.agentMetadata) } : {}),
    files, ok: ok === true, ...(code ? { code } : {}), ...(!ok && files.length ? { partial: true } : {}), replayed: true };
}

function traceForReceipt(meta) {
  if (!Array.isArray(meta?.activityTrace) || !meta.activityTrace.length) return undefined;
  return { activityTrace: meta.activityTrace.slice(-MAX_TRACE_EVENTS) };
}

// A disconnected reader can inspect this exact reservation without acquiring a
// lock, expiring work, starting the engine or consuming another unit of quota.
// Keep the two identities paired even if the history has since been edited.
async function documentEditReceipt(db, who, expectedFingerprint) {
  const id = requestId(who);
  const row = await db.message.findFirst({ where: { ...scope(who), role: 'USER', id },
    select: { id: true, metadata: true } });
  const meta = row?.metadata;
  const edit = meta?.documentEdit;
  if (row?.id !== id || !edit || !SOURCES.has(meta.source) || !meta.streamId
    || meta.idempotencyKey !== who.idempotencyKey) {
    return { status: 404, body: { code: 'DOCUMENT_EDIT_UNCONFIRMED' } };
  }
  if (expectedFingerprint && edit.fingerprint !== expectedFingerprint) return conflict();
  if (edit.state === 'active') {
    if (!Number.isFinite(edit.expiresAt) || Date.now() > edit.expiresAt) return history();
    return { status: 202, body: { type: 'active', chatId: who.chatId, ...progress(row, false) } };
  }
  if (!['closed', 'interrupted'].includes(edit.state)) return history();
  const reply = await readReply(db, who, id, { receiptStream: meta.streamId });
  return reply ? { status: 200, body: reply } : history();
}

// A pinned instruction is a new copy of a known selection. Allocate its
// ordinal under the same chat lock as admission, after replay detection.
// Read only prior receipt metadata. Filenames never select the source.
async function copyIdentity(tx, request) {
  const { userId, chatId, fileIds } = request;
  const copySet = digest([userId, chatId, [...fileIds].sort()]);
  const [last] = await tx.message.findMany({
    where: { ...scope(request), role: 'USER', id: { startsWith: 'deu' },
      metadata: { path: ['documentEdit', 'copySet'], equals: copySet } },
    orderBy: { timestamp: 'desc' }, take: 1, select: { id: true, metadata: true },
  });
  if (!last) return { copySet, copyNumber: 2 };
  const previous = last.metadata?.documentEdit?.copyNumber;
  if (last.id !== requestId({ userId, chatId, idempotencyKey: last.metadata?.idempotencyKey })
      || !Number.isSafeInteger(previous) || previous < 2 || previous >= Number.MAX_SAFE_INTEGER) {
    throw new Error('INVALID_DOCUMENT_COPY');
  }
  return { copySet, copyNumber: previous + 1 };
}

// Keep historical keys compatible. For an explicitly chosen original,
// identify what the user submitted, not the upload resolved at runtime.
function requestFingerprint({ prompt, fileIds, model, provider, permission, followLatest, sourceVersion }) {
  const selection = sourceVersion === 'attached' ? [{ sourceVersion }] : [];
  return digest([prompt, fileIds, model, provider, permission, !!followLatest, ...selection]);
}

// A read-only fast path for the SAME operation only. The paired stream,
// reservation, caller, chat and reply must all match. A miss never permits
// work on its own. claimDocumentTurn repeats the decision under the lock.
async function completedDocumentRetry(db, request) {
  const check = await documentEditReceipt(db, request, requestFingerprint(request));
  if (check.status === 200) return { replay: check.body };
  if (check.body?.code === 'DOCUMENT_EDIT_CONFLICT') return check;
  return null;
}

async function claimDocumentTurn(prisma, request, admit) {
  const { userId, chatId, idempotencyKey, streamId, prompt, processedFiles, budgetMs } = request;
  const id = requestId(request);
  const selection = request.sourceVersion === 'attached' ? { sourceVersion: 'attached' } : null;
  const fingerprint = requestFingerprint(request.submitted || request);
  return prisma.$transaction(async tx => {
    if (!await lockChat(tx, request)) return missing();
    const active = await running(tx, request);
    if (active && !await expireLocked(tx, request, active)) {
      if (active.id === id && active.metadata.documentEdit.fingerprint !== fingerprint) return conflict();
      return busy(active.metadata.source);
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
    const copy = selection ? await copyIdentity(tx, request) : null;
    const admission = await admit(tx);
    if (!admission.ok) return admission;
    const startedAt = Date.now();
    const documentEdit = { state: 'active', ...selection, ...copy, fingerprint, startedAt, budgetMs, expiresAt: startedAt + budgetMs + 30_000 };
    const files = displayFiles(processedFiles);
    await tx.message.create({ data: { id, role: 'USER', chatId, content: prompt,
      files: files.length ? JSON.stringify(files) : null,
      metadata: { source: request.source || 'document-editor', idempotencyKey, streamId, documentEdit } } });
    await tx.chat.update({ where: { id: chatId }, data: { updatedAt: new Date() } });
    return { turn: { id, userId, chatId, idempotencyKey, streamId, startedAt, budgetMs,
      ...(copy ? { copyNumber: copy.copyNumber } : {}) } };
  });
}

async function commitDocumentReply(prisma, turn, data, question) {
  const saved = await prisma.$transaction(async tx => {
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
    await tx.message.update({ where: { id: turn.id }, data: { metadata: { ...closed(active, 'closed'), ...question } } });
    return reply;
  });
  if (saved?.files) {
    try { await require('../document-editing/index-delivery').indexDelivery(prisma, turn, saved); }
    catch { /* The committed message remains recoverable independently of the index. */ }
  }
  return saved;
}

// A dashboard read must never expire a reservation or produce a message.
// Return only a phase and its timestamp. Never expose the replay key.
function documentWorkSignal(row, who, now = Date.now()) {
  const key = row?.metadata?.idempotencyKey;
  const edit = row?.metadata?.documentEdit;
  if (!SOURCES.has(row?.metadata?.source) || edit?.state !== 'active' ||
      typeof key !== 'string' || !key || row.id !== requestId({ ...who, idempotencyKey: key }) ||
      !Number.isSafeInteger(edit.startedAt) || !Number.isSafeInteger(edit.expiresAt) ||
      edit.startedAt > now || edit.expiresAt <= edit.startedAt) return null;
  return {
    kind: 'document',
    phase: now > edit.expiresAt ? 'stale' : edit.cancelRequested ? 'stopping' : 'running',
    updatedAt: edit.startedAt,
  };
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
  return { type: 'active', chatId: who.chatId, ...progress(row, true) };
}

function progress(row, includeKey) {
  const { trace, startedAt, budgetMs, cancelRequested } = row.metadata.documentEdit;
  return { userMessageId: row.id, assistantMessageId: replyId(row.id), streamId: row.metadata.streamId,
    ...(creates(row.metadata.source) ? { creates: true } : {}),
    ...(includeKey ? { idempotencyKey: row.metadata.idempotencyKey } : {}),
    startedAt, budgetMs, elapsedMs: Math.max(0, Date.now() - startedAt), stopping: Boolean(cancelRequested),
    trace: traceForReceipt(trace) };
}

// Only the owning stream can update its status. Progress writes cannot revive
// a closed turn or erase a concurrent stop request.
async function updateDocumentTurn(prisma, who, { stop = false, trace } = {}) {
  return prisma.$transaction(async tx => {
    if (!await lockChat(tx, who)) return null;
    const row = await running(tx, who);
    if (!row || row.metadata.streamId !== who.streamId || (who.id && row.id !== who.id)) return null;
    // Nothing to protect in a document that does not exist yet: Stop answers
    // now, and the next request in this chat does not wait for the old work.
    if (stop && creates(row.metadata.source)) {
      await answerLocked(tx, who, row, 'CANCELLED');
      return 'stop';
    }
    const documentEdit = { ...row.metadata.documentEdit };
    if (trace) documentEdit.trace = trace;
    if (stop) documentEdit.cancelRequested = true;
    if (stop || trace) await tx.message.update({ where: { id: row.id }, data: { metadata: { ...row.metadata, documentEdit } } });
    return documentEdit.cancelRequested ? 'stop' : 'active';
  });
}

/** Answers work this process will not finish. False when it already has its reply. */
async function closeDocumentTurn(prisma, turn, code) {
  return prisma.$transaction(async tx => {
    if (!await lockChat(tx, turn)) return false;
    const row = await running(tx, turn);
    if (row?.id !== turn.id || row.metadata.streamId !== turn.streamId) return false;
    await answerLocked(tx, turn, row, code);
    return true;
  });
}

// The turns this process works on, by question: Stop and a restart reach them at once.
const here = new Map();

/** Keeps a claimed turn within reach. `abort(reason)` ends its work. Returns how to let it go. */
function holdDocumentTurn(prisma, turn, abort) {
  const held = { prisma, turn, abort };
  here.set(turn.id, held);
  return () => { if (here.get(turn.id) === held) here.delete(turn.id); };
}

/** Stop is already saved. End the work now instead of at its next progress write. */
function abortDocumentTurn({ userId, chatId, streamId }) {
  for (const { turn, abort } of here.values()) {
    if (turn.userId === userId && turn.chatId === chatId && turn.streamId === streamId) abort('user');
  }
}

/** A restart answers what it cuts, so nobody waits for the time limit. */
async function closeDocumentTurns() {
  const cut = [...here.values()];
  await Promise.allSettled(cut.map(async ({ prisma, turn, abort }) => {
    try { await closeDocumentTurn(prisma, turn, 'INTERRUPTED'); }
    finally { abort('restart'); }
  }));
  return cut.length;
}

module.exports = {
  STOPPED_CREATION, requestFingerprint, documentWorkSignal, documentEditReceipt, completedDocumentRetry, claimDocumentTurn,
  commitDocumentReply, pendingDocumentEdit, updateDocumentTurn, closeDocumentTurn, readReply, displayFiles,
  holdDocumentTurn, abortDocumentTurn, closeDocumentTurns,
};
