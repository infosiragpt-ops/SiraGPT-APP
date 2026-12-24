'use strict';

// Explicit simulation of the existing Prisma boundary. Two handlers share
// this store. Tests exercise the production claim/commit functions, not
// PostgreSQL isolation, indexing, constraints or crash recovery.
const assert = require('node:assert/strict');

/** One message filter, as the production queries write them. `owns(chatId, userId)` knows the live chats. */
function matchesMessage(row, where, owns) {
  if (!owns(row.chatId, where.chat?.userId)) return false;
  if (where.chatId && row.chatId !== where.chatId) return false;
  if (where.role && where.role !== row.role) return false;
  if (where.id?.startsWith && typeof where.id !== 'string' && !row.id.startsWith(where.id.startsWith)) return false;
  if (typeof where.id === 'string' && where.id !== row.id) return false;
  if (Array.isArray(where.id?.in) && !where.id.in.includes(row.id)) return false;
  if (where.metadata?.path && where.metadata.path.reduce((v, k) => v?.[k], row.metadata) !== where.metadata.equals) return false;
  if (where.deletedAt === null && row.deletedAt) return false;
  return true;
}

function turnStore(chatId = 'chat-1', owner = 'owner') {
  let rows = [];
  const chats = new Set([chatId]);
  let tail = Promise.resolve();
  const matches = (row, where) => matchesMessage(row, where, (id, user) => (!user || user === owner) && (!where.chatId || chats.has(id)));
  const db = {
    chats,
    get rows() { return rows; },
    chat: {
      findFirst: async ({ where, select, include }) => {
        if (!chats.has(where.id) || where.userId !== owner) return null;
        const chatId = where.id;
        const history = rows.filter(r => r.chatId === chatId);
        const chat = { id: chatId, title: 'Plan', userId: owner, createdAt: new Date(0), updatedAt: new Date(),
          model: 'deepseek-v4-flash', customGpt: null, project: null };
        if (include?.messages) return { ...chat, messages: structuredClone(history) };
        if (select?.messages) return { ...chat, messages: structuredClone(history.slice(-1)), _count: { messages: history.length } };
        return chat;
      },
      update: async () => ({}),
    },
    message: {
      findFirst: async ({ where }) => structuredClone(rows.find(r => matches(r, where)) || null),
      findMany: async ({ where, orderBy, take }) => {
        const history = rows.filter(r => matches(r, where));
        // The conversation builder requests chronological turns. Keep the
        // fixture's newest-first default for document lookups and apply the
        // limit after ordering, as Prisma does.
        if (orderBy?.timestamp === 'asc') {
          history.sort((a, b) => +new Date(a.timestamp ?? 0) - +new Date(b.timestamp ?? 0));
        } else history.reverse();
        return structuredClone(history.slice(0, take));
      },
      create: async ({ data }) => {
        assert.ok(!rows.some(r => r.id === data.id), 'unique message id');
        rows.push({ ...structuredClone(data), timestamp: new Date() });
        return rows.at(-1);
      },
      update: async ({ where, data }) => Object.assign(rows.find(r => matches(r, where)), structuredClone(data)),
    },
    $queryRaw: async (sql, id, uid) => {
      assert.match(sql.join('?'), /FROM "chats"[^]*"userId"[^]*"deletedAt" IS NULL FOR UPDATE/);
      return chats.has(id) && uid === owner ? [{ id }] : [];
    },
    $transaction: async fn => {
      const execute = async () => {
        const before = structuredClone(rows);
        try { return await fn(db); } catch (err) { rows = before; throw err; }
      };
      const done = tail.then(execute);
      tail = done.catch(() => {});
      return done;
    },
  };
  return db;
}

module.exports = { matchesMessage, turnStore };
