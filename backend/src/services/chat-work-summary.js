'use strict';

const { buildChatListWhere } = require('./chat-scope');
const { activeStreamTimes } = require('./stream-cache');
const { listActiveTasksForChats } = require('./agents/task-store');
const { documentWorkSignal } = require('./document-editor/document-turn');

const ACTIVE_WINDOW_MS = 10 * 60_000;
const MAX_CHATS = 40;

function parseIds(value) {
  if (typeof value !== 'string' || value.length > MAX_CHATS * 129) return null;
  const ids = value.split(',');
  if (ids.length > MAX_CHATS || new Set(ids).size !== ids.length) return null;
  return ids.every(id => /^[a-zA-Z0-9_.:-]{1,128}$/.test(id)) ? ids : null;
}

function signal(kind, phase, time, now) {
  const updatedAt = typeof time === 'number' ? time : new Date(time).getTime();
  if (!Number.isSafeInteger(updatedAt) || updatedAt <= 0 || updatedAt > now + 60_000) return null;
  return { kind, phase: now - updatedAt > ACTIVE_WINDOW_MS ? 'stale' : phase, updatedAt: Math.min(now, updatedAt) };
}

// The sidebar shows one entry per conversation, never a worker count.
// A document reservation or durable task outranks a concurrent transport
// notification. An old signal cannot hide a more recent live response.
function activity(row, task, stream, userId, now) {
  const run = row.runs[0];
  const signals = [
    documentWorkSignal(row.messages[0], { userId, chatId: row.id }, now),
    task && signal('agent', task.status, task.updatedAt, now),
    stream && signal('response', 'running', stream, now),
    run?.userId === userId && ['pending', 'running'].includes(run.status) &&
      signal('response', run.status === 'pending' ? 'queued' : 'running', run.updatedAt, now),
  ].filter(Boolean);
  return signals.find(entry => entry.phase !== 'stale') || signals.sort((a, b) => b.updatedAt - a.updatedAt)[0];
}

async function readChatWork(prisma, userId, ids) {
  // Only unarchived, non-project conversations from the regular chat list.
  // Use one batched relational query rather than opening each chat, starting
  // recovery, or running the document expiry/receipt code.
  const candidates = await prisma.chat.findMany({
    where: { ...buildChatListWhere({ userId }), id: { in: ids } },
    select: {
      id: true, userId: true, deletedAt: true, projectId: true, isArchived: true,
      runs: {
        where: { userId, status: { in: ['pending', 'running'] } },
        orderBy: { updatedAt: 'desc' }, take: 1,
        select: { userId: true, status: true, updatedAt: true },
      },
      messages: {
        where: { deletedAt: null, role: 'USER', id: { startsWith: 'deu' },
          metadata: { path: ['documentEdit', 'state'], equals: 'active' } },
        orderBy: { timestamp: 'desc' }, take: 1, select: { id: true, metadata: true },
      },
    },
  });
  const allowed = new Map();
  for (const row of candidates) {
    if (ids.includes(row.id) && row.userId === userId && row.deletedAt === null &&
        row.projectId === null && row.isArchived === false) allowed.set(row.id, row);
  }
  const confirmed = ids.filter(id => allowed.has(id));
  const streams = await activeStreamTimes(userId, confirmed);
  const tasks = listActiveTasksForChats(confirmed, userId, { limitPerChat: 1 });
  const now = Date.now();
  const items = [];
  for (const chatId of confirmed) {
    const state = activity(allowed.get(chatId), tasks.get(chatId)?.[0], streams.get(chatId), userId, now);
    if (state) items.push({ chatId, ...state });
  }
  return { now, items };
}

function chatWorkRoute(prisma) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const ids = parseIds(req.query.ids);
    if (!ids) return res.status(400).json({ error: 'INVALID_CHAT_SELECTION' });
    if (!req.user?.id) return res.status(401).json({ error: 'UNAUTHORIZED' });
    try {
      return res.json(await readChatWork(prisma, req.user.id, ids));
    } catch {
      return res.status(503).json({ error: 'WORK_SUMMARY_UNAVAILABLE' });
    }
  };
}

module.exports = { chatWorkRoute, readChatWork };
