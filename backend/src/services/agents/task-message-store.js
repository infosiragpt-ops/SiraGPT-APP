'use strict';

const { BulkheadPool } = require('./bulkhead');
const { admittedTransaction, TransactionAdmissionError } = require('../transaction-admission');
const { publicTaskMetadata } = require('./task-presentation');
const { createHash } = require('node:crypto');

function contextChanged() {
  return Object.assign(new Error('La conversación cambió. Revisa los mensajes antes de continuar.'), { code: 'E_TASK_CONTEXT_CHANGED' });
}

function unavailable() {
  return Object.assign(new Error('No pude recuperar el contexto de esta conversación. Reintenta antes de continuar.'), { code: 'E_HISTORY_UNAVAILABLE' });
}

// A retry and a concurrent worker must propose the same primary key, even
// after an INSERT succeeded but its acknowledgement was lost. Existing rows
// are found by their task metadata and retain their original server IDs.
function messageId({ userId, chatId, taskId }, role) {
  return 'c' + createHash('sha256').update(JSON.stringify(['agent-message-v1', userId, chatId, taskId, role]))
    .digest('hex').slice(0, 24);
}

function matchesFiles(actual, expected) {
  return Array.isArray(actual) && Array.isArray(expected) && actual.length === expected.length &&
    actual.every((value, i) => typeof value === 'string' && value === expected[i]);
}

async function readTaskMessages(db, task, { requireUser = false, forUpdate = false } = {}) {
  const { userId, chatId, taskId, displayGoal, userMessageId, assistantMessageId, fileIds = [] } = task;
  if (!userId || !chatId || !taskId) throw contextChanged();
  const owner = { userId, deletedAt: null };
  let chat, rows;
  try {
    chat = await db.chat.findFirst({ where: { id: chatId, ...owner }, select: { id: true } });
    if (chat?.id === chatId) {
      // Include tombstones and conflicting sources. Neither is permission
      // to create a replacement. Three rows suffice to prove ambiguity.
      rows = await db.message.findMany({
        where: { chatId, chat: owner, role: { in: ['USER', 'ASSISTANT'] },
          metadata: { path: ['taskId'], equals: taskId } },
        select: { id: true, role: true, chatId: true, content: true, metadata: true, deletedAt: true },
        take: 3,
      });
    }
  } catch { throw unavailable(); }
  if (chat?.id !== chatId) throw contextChanged();
  if (!Array.isArray(rows)) throw unavailable();
  let user = null, assistant = null;
  for (const row of rows) {
    if (!row?.id || row.deletedAt != null || row.chatId !== chatId || row.metadata?.taskId !== taskId) throw contextChanged();
    if (row.role === 'USER' && row.metadata.source === 'agent-task-user') {
      if (user || row.content !== displayGoal || !matchesFiles(row.metadata.fileIds ?? [], fileIds)) throw contextChanged();
      user = { id: row.id };
      if (forUpdate && row.metadata.fileIds == null) user.legacyMetadata = row.metadata;
    } else if (row.role === 'ASSISTANT' && row.metadata.source === 'agent-task') {
      if (assistant || row.metadata.status === 'completed' ||
          (row.metadata.displayGoal != null && row.metadata.displayGoal !== displayGoal)) throw contextChanged();
      assistant = { id: row.id };
      if (forUpdate) {
        if (row.metadata.status == null) assistant.legacyMetadata = row.metadata;
        else assistant.status = row.metadata.status;
      }
    } else throw contextChanged();
  }
  if ((requireUser || assistant) && !user) throw contextChanged();
  if (userMessageId && user?.id !== userMessageId) throw contextChanged();
  if (assistantMessageId && assistant?.id !== assistantMessageId) throw contextChanged();
  return { user, assistant };
}

// Limit simultaneous attempts *before* Prisma's connection queue. Keep
// capacity for history and Stop requests. These slots are per client,
// not locks on a task, and are never held while a model or tool is running.
const writers = new WeakMap();

async function inMessageTransaction(db, operation) {
  if (typeof db.$transaction !== 'function') return operation(db);
  const { poolTimeoutMs, poolMax } = db.databasePoolConfig || {};
  let slots = writers.get(db);
  if (!slots) {
    const capacity = Number.isSafeInteger(poolMax) && poolMax > 0 ? Math.max(1, poolMax - 1) : 6;
    slots = new BulkheadPool('task-messages', { maxConcurrent: Math.min(8, capacity), queueCapacity: 256 });
    writers.set(db, slots);
  }

  // Waiting for a slot and both possible acquisitions share one deadline.
  // Never race or retry the work once inside the database transaction.
  const maxWait = Number.isSafeInteger(poolTimeoutMs) && poolTimeoutMs > 0 ? Math.min(poolTimeoutMs, 10_000) : 10_000;
  const deadline = performance.now() + 2 * maxWait;
  const pending = new AbortController();
  const timer = setTimeout(() => pending.abort(), 2 * maxWait);
  let release;
  try {
    release = await slots.acquire({ signal: pending.signal });
  } catch {
    throw unavailable();
  } finally {
    clearTimeout(timer);
  }
  try {
    return await admittedTransaction(db, operation, () => {
      const remaining = Math.floor(deadline - performance.now());
      if (remaining <= 0) throw new TransactionAdmissionError();
      return { isolationLevel: 'ReadCommitted', maxWait: Math.min(maxWait, remaining) };
    });
  } catch (error) {
    if (error instanceof TransactionAdmissionError) throw unavailable();
    throw error;
  } finally {
    release();
  }
}

// An edited question that is sent again is already in the chat. It becomes
// this task's question as it is, so it is never written twice.
async function adoptQuestion(db, { userId, chatId, taskId }, questionId) {
  const where = { id: questionId, chatId, role: 'USER', deletedAt: null, chat: { userId, deletedAt: null } };
  const row = await db.message.findFirst({ where, select: { id: true, content: true, metadata: true } });
  if (!row) throw contextChanged();
  await db.message.update({ where: { id: row.id }, data: {
    metadata: { ...row.metadata, source: 'agent-task-user', taskId, fileIds: [] },
  } });
  return row.content;
}

async function ensureTaskMessages(db, task, { requireUser, files, content, documentPolicy, assistantMetadata, canStart }) {
  const { userId, chatId, taskId, displayGoal, fileIds = [] } = task;
  const prepare = async tx => {
    // Hold the chat ownership check through both inserts. Neither task
    // identity nor correctness depends on a particular worker's local queue.
    if (typeof tx.$queryRaw === 'function') {
      const locked = await tx.$queryRaw`SELECT id FROM chats
        WHERE id = ${chatId} AND "userId" = ${userId} AND "deletedAt" IS NULL FOR SHARE`;
      if (locked.length !== 1) throw contextChanged();
    }
    const pair = await readTaskMessages(tx, task, { requireUser, forUpdate: true });
    // Synchronous local check after pool/row waits and before any insert.
    // Once the first write starts, keep the pair and its commit together.
    if (canStart && canStart() !== true) throw contextChanged();
    if (!pair.user) {
      pair.user = await tx.message.create({ data: {
        id: messageId(task, 'USER'), chatId, role: 'USER', content: displayGoal,
        files: files?.length ? files : null, timestamp: new Date(),
        metadata: { source: 'agent-task-user', taskId, fileIds },
      }, select: { id: true } });
    }
    if (!pair.assistant) {
      // Later than its question, also within its millisecond: asked again, the
      // question drops what came after it.
      pair.assistant = await tx.message.create({ data: {
        id: messageId(task, 'ASSISTANT'), chatId, role: 'ASSISTANT', content, timestamp: new Date(Date.now() + 1),
        metadata: publicTaskMetadata({ ...assistantMetadata, source: 'agent-task', taskId, displayGoal, status: 'running', documentPolicy }),
      }, select: { id: true } });
      pair.assistant = { id: pair.assistant?.id, status: 'running' };
    }
    if (!pair.user?.id || !pair.assistant?.id || pair.user.id === pair.assistant.id) throw unavailable();
    return pair;
  };
  // Reconcile an uncertain commit before allowing any model or tool work.
  // Never retry a read error, replace a missing reviewed id, or retry the
  // model here. A legacy partial pair may need one missing assistant.
  for (let attempt = 0; ; attempt++) {
    try {
      return await inMessageTransaction(db, prepare);
    } catch (err) {
      if (['E_TASK_CONTEXT_CHANGED', 'E_HISTORY_UNAVAILABLE'].includes(err?.code)) throw err;
      const observed = await readTaskMessages(db, task, { requireUser, forUpdate: true });
      if (observed.assistant) return observed;
      if (attempt || err?.code === 'P2028' || err?.code === 'P2024' ||
          (!observed.user && err?.code !== 'P2034')) throw unavailable();
    }
  }
}

// The prompt may have been edited while the model was running. Scope the
// final UPDATE to both messages and the still-live owner in one operation.
function assistantWhere(task, pair) {
  const { userId, chatId, taskId, displayGoal, userMessageId, assistantMessageId, fileIds = [] } = task;
  if (!userId || !chatId || !taskId || !userMessageId || !assistantMessageId) throw contextChanged();
  const tag = (field, equals) => ({ metadata: { path: [field], equals } });
  const turn = tag('taskId', taskId);
  // Older turns can lack fileIds or status. Pin their original metadata
  // instead of silently accepting a later addition of files or completion.
  const files = pair.user.legacyMetadata
    ? { metadata: { equals: pair.user.legacyMetadata } } : tag('fileIds', fileIds);
  const status = pair.assistant.legacyMetadata
    ? { metadata: { equals: pair.assistant.legacyMetadata } } : tag('status', pair.assistant.status);
  return {
    id: assistantMessageId, chatId, role: 'ASSISTANT', deletedAt: null,
    AND: [turn, tag('source', 'agent-task'), status],
    chat: { userId, deletedAt: null, messages: { some: {
      id: userMessageId, role: 'USER', deletedAt: null, content: displayGoal,
      AND: [turn, tag('source', 'agent-task-user'), files],
    } } },
  };
}

async function saveTaskAnswer(db, task, pair, data) {
  const failure = () => Object.assign(
    new Error('No pude guardar la respuesta en esta conversación. Reintenta antes de continuar.'),
    { code: 'E_MESSAGE_PERSISTENCE' },
  );
  if (!pair?.assistant?.id || !pair.user?.id || task.assistantMessageId !== pair.assistant.id ||
      task.userMessageId !== pair.user.id || data?.metadata?.source !== 'agent-task' ||
      data.metadata.taskId !== task.taskId || typeof data.content !== 'string') throw failure();
  data = { ...data, metadata: publicTaskMetadata(data.metadata) };
  const where = assistantWhere(task, pair);
  try {
    const saved = await inMessageTransaction(db, async tx => {
      // PostgreSQL may evaluate the related-row predicates of an UPDATE
      // before waiting on the answer lock. Lock all three identities first
      // and give the guarded UPDATE a fresh READ COMMITTED snapshot. No
      // file, tool or model operation runs inside this short transaction.
      if (typeof tx.$queryRaw === 'function') {
        const locked = await tx.$queryRaw`SELECT a.id FROM chats AS c
          JOIN messages AS q ON q."chatId" = c.id AND q.id = ${pair.user.id}
          JOIN messages AS a ON a."chatId" = c.id AND a.id = ${pair.assistant.id}
          WHERE c.id = ${task.chatId} AND c."userId" = ${task.userId} AND c."deletedAt" IS NULL
          AND q."deletedAt" IS NULL AND a."deletedAt" IS NULL
          FOR SHARE OF c, q FOR UPDATE OF a`;
        if (locked.length !== 1) throw failure();
      }
      return tx.message.update({ where, data, select: { id: true } });
    });
    if (saved?.id === task.assistantMessageId) return saved;
  } catch { /* The commit may have succeeded. Never replay an uncertain write. */ }
  try {
    // Replace the old status predicate with the exact committed receipt,
    // retaining ownership, live messages and the original prompt guard.
    const { AND: previous, ...scope } = where;
    const found = await db.message.findFirst({
      where: { ...scope, content: data.content, metadata: { equals: JSON.parse(JSON.stringify(data.metadata)) } },
      select: { id: true },
    });
    if (found?.id === task.assistantMessageId) return found;
  } catch { /* Never expose a driver error or turn it into a second INSERT. */ }
  throw failure();
}

module.exports = { readTaskMessages, adoptQuestion, ensureTaskMessages, saveTaskAnswer, contextChanged };
