'use strict';

// Real Express routes over HTTP, no provider, user account or database access.
// The store double models atomic commit/rollback, not PostgreSQL isolation.
const express = require('express');
const { matchesMessage } = require('./document-turn-store');
const path = require('node:path');
const src = path.join(__dirname, '..', '..', 'src');
const article = { title: 'Investigación solar de prueba', source: 'índice', year: 2025, url: 'https://papers.example.org/solar' };
const result = query => query.includes('eólica') ? 'Resumen eólico de prueba.' : 'Resultado solar de prueba.';
const stats = { totalCollected: 4, dedupedCount: 3, selectedCount: 1, elapsedMs: 1200 };
const originUser = { id: 'owner', email: 'private-account@example.invalid' };

function stub(rel, exports) {
  const file = require.resolve(path.join(src, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

function researchApp(report = () => {}) {
  const control = { beforeSummary: null, beforeCommit: null, failAssistant: false, failRead: false, stop: false };
  const rows = [];
  const runs = [];
  const chats = new Map(['workspace-chat', 'followup-queue-chat', 'followup-other-chat', 'alpha', 'beta'].map(id =>
    [id, { id, userId: 'owner', deletedAt: null }]));
  chats.set('foreign', { id: 'foreign', userId: 'other', deletedAt: null });
  chats.set('removed', { id: 'removed', userId: 'owner', deletedAt: new Date() });
  const match = (row, where) => row && Object.entries(where).every(([key, value]) => row[key] === value);
  const chat = {
    async findFirst({ where }) {
      if (control.failRead) throw new Error('private-db-error');
      return [...chats.values()].find(row => match(row, where)) || null;
    },
    async updateMany({ where }) {
      return { count: Number(Boolean(await chat.findFirst({ where }))) };
    },
    async update() { return {}; },
  };
  const owns = (id, userId) => {
    const row = chats.get(id);
    return Boolean(row) && !row.deletedAt && (!userId || row.userId === userId);
  };
  const $queryRaw = async (sql, id, userId) => (owns(id, userId) ? [{ id }] : []);
  function message(store) {
    const found = where => store.filter(row => matchesMessage(row, where, owns));
    return {
      async findFirst({ where }) { return found(where)[0] || null; },
      async findUnique({ where }) { return found(where)[0] || null; },
      async findMany({ where }) { return found(where).reverse(); },
      async update({ where, data }) {
        const at = store.indexOf(found(where)[0]);
        return store[at] = { ...store[at], ...data };
      },
      async create({ data }) {
        if (control.failAssistant && data.role === 'ASSISTANT') throw new Error('private-rollback-error');
        if (data.id && store.some(row => row.id === data.id)) throw new Error('duplicate-id');
        const row = { deletedAt: null, id: 'row-' + (store.length + 1), ...data };
        store.push(row);
        return row;
      },
    };
  }
  const db = {
    message: message(rows), chat, $queryRaw,
    async $transaction(callback) {
      const pending = rows.slice();
      const response = await callback({ message: message(pending), chat, $queryRaw });
      // Hold the reply, never the question that a new document saves first.
      if (control.beforeCommit && pending.length > rows.length && pending.at(-1).role === 'ASSISTANT') await control.beforeCommit();
      rows.splice(0, rows.length, ...pending);
      report({ committed: rows.map(({ role, chatId, content, id, metadata, timestamp, files, agentMetadata }) => ({
        id, role, chatId, content, timestamp, metadata,
        ...(files ? { files: JSON.parse(files) } : {}), ...(agentMetadata ? { agentMetadata } : {}),
      })) });
      return response;
    },
  };
  stub('middleware/auth', { authenticateToken(req, res, next) {
    if (req.get('x-anonymous')) return res.status(401).json({ error: 'session' });
    req.user = originUser;
    next();
  } });
  stub('config/database', db);
  stub('services/searchBrain/agenticBatch', {
    DEFAULT_PROVIDERS: ['openalex'],
    async *runAgenticBatch(args) {
      const { query, signal, topK, target } = args;
      runs.push(args);
      report({ run: query, target, topK, mailto: args.mailto });
      signal.addEventListener('abort', () => report({ stopped: query }), { once: true });
      yield { type: 'start', query, providers: ['openalex'], target, topK, batchSize: 5, startedAt: 30 };
      yield { type: 'batch', provider: 'openalex', totalCollected: 4, target, unique: 4, batchN: 1, sources: [article] };
      if (control.beforeSummary) await control.beforeSummary(args);
      if (control.failProvider) throw new Error('private-provider-error');
      if (signal.aborted || control.stop) { yield { type: 'aborted', reason: 'client_disconnect' }; return; }
      yield { type: 'selected', sources: [article], topK: 1, rerankerWasUsed: false };
      yield { type: 'summary', markdown: result(query) };
      if (!control.incomplete) yield { type: 'done', stats };
    },
  });
  const app = express();
  app.use(express.json());
  app.use('/api/search', require('../../src/routes/search-agentic'));
  app.use('/api/search', require('../../src/routes/search'));
  return { app, chats, runs, rows, control, db };
}
module.exports = { researchApp, result, stats, article };
