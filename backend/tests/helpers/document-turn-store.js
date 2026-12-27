'use strict';

// Explicit simulation of the existing Prisma boundary. Two handlers share
// this store. Tests exercise the production claim/commit functions, not
// PostgreSQL isolation, indexing, constraints or crash recovery.
const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');

/** One message filter, as the production queries write them. `owns(chatId, userId)` knows the live chats, `rows` holds their messages. */
function matchesMessage(row, { chat, metadata, AND = [], ...columns }, owns, rows = []) {
  if (!owns(row.chatId, chat?.userId)) return false;
  if (chat?.messages && !rows.some(other => other.chatId === row.chatId && matchesMessage(other, chat.messages.some, owns, rows))) return false;
  if (metadata && 'equals' in metadata &&
      !isDeepStrictEqual((metadata.path || []).reduce((value, key) => value?.[key], row.metadata), metadata.equals)) return false;
  if (!AND.every(filter => matchesMessage(row, filter, owns, rows))) return false;
  return Object.entries(columns).every(([key, value]) => {
    if (value === undefined) return true;
    if (value === null || typeof value !== 'object') return (row[key] ?? null) === value;
    if (Array.isArray(value.in)) return value.in.includes(row[key]);
    if (value.gt) return row[key] > value.gt;
    return !value.startsWith || row[key].startsWith(value.startsWith);
  });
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
        if (select?.messages) {
          const { where: { role } = {}, take = 1 } = select.messages;
          const newest = history.filter((row) => !role || row.role === role).reverse().slice(0, take);
          return { ...chat, messages: structuredClone(newest), _count: { messages: history.length } };
        }
        return chat;
      },
      update: async () => ({}),
      updateMany: async ({ where }) => ({ count: chats.has(where.id) && where.userId === owner ? 1 : 0 }),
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
      updateMany: async ({ where, data }) => {
        const found = rows.filter(r => matches(r, where));
        for (const row of found) Object.assign(row, structuredClone(data));
        return { count: found.length };
      },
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
