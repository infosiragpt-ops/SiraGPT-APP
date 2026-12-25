'use strict';

// Only in a disposable test process. Exercise the real /ai/generate route,
// session middleware, router, prompt, source selection, vault and SSE. The DB,
// web content, model and usage sink are fixtures. Never allow provider I/O.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { wordHttpApp } = require('./word-http-app');
const { createFakePrisma } = require('./fake-memory-prisma');

const fixtureUrl = 'https://docs.example.org/atlas';
const fixtureAnswer = 'El atlas confirma el valor de 71.';
function turn(key, fields = {}) {
  return {
    model: 'deepseek-v4-flash', provider: 'DeepSeek', streamId: 'stream-' + key,
    idempotencyKey: 'request-' + key, chatId: 'chat-1', webSearchMode: 'dedicated',
    prompt: 'Resume las conclusiones de esta fuente pública.\nFuente ' + fixtureUrl,
    workspaceMode: 'chat', ...fields,
  };
}

async function generateHttpApp(report = () => {}, { completion, admission, traceDatabase, sharedArtifacts } = {}) {
  if (process.env.NODE_ENV === 'production' || (!process.env.NODE_TEST_CONTEXT && process.env.NODE_ENV !== 'test')) {
    throw new Error('Offline test only');
  }
  const here = process.cwd();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sira-generate-'));
  const unexpected = [];
  const connect = net.Socket.prototype.connect;
  const blocked = operation => {
    unexpected.push(operation);
    report({ failure: operation });
    throw new Error('unexpected_' + operation);
  };
  net.Socket.prototype.connect = function localOnly(...args) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (first?.host !== '127.0.0.1') {
      const address = typeof first === 'string' ? first : first?.path;
      if (!traceDatabase || !require('../../../scripts/workspace-qa/private-store.cjs').ownsPgSocket(traceDatabase, address)) {
        return blocked('outbound_connection');
      }
    }
    return connect.apply(this, args);
  };
  process.chdir(tmp);
  const previousContext = process.env.NODE_TEST_CONTEXT;
  const previousSearch = process.env.SIRAGPT_MEMORY_SEARCH_PATH;
  process.env.SIRAGPT_MEMORY_SEARCH_PATH = path.join(tmp, 'sessions.json');
  process.env.NODE_TEST_CONTEXT ||= 'offline-http'; // in-memory KV, including in the Playwright child
  const db = Object.assign(createFakePrisma(), {
    session: { findUnique: async () => null },
    file: {}, fileVersion: {}, documentAnalysis: {}, documentChunk: {}, documentTable: {},
    generatedArtifact: {}, message: {}, chat: {},
    aiModel: { findUnique: async () => null }, adminConnection: { findMany: async () => [] },
    user: { findUnique: async ({ where }) => where.id === 'owner' ? {
      id: 'owner', plan: 'ENTERPRISE', name: 'Ficticio', email: 'fake@example.test', apiUsage: 0, isAdmin: false,
    } : null },
  });
  function stub(name, exports) {
    const filename = require.resolve(name);
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
  }
  stub('../../src/config/database', db);
  class LocalModel {
    constructor() {
      this.chat = { completions: { create: completion || (async () => blocked('completion')) } };
    }
  }
  stub('openai', Object.assign(LocalModel, { OpenAI: LocalModel, default: LocalModel }));
  require('../../src/services/ai/provider-inference').providerConnectionReady = name => name === 'DeepSeek';
  const h = await wordHttpApp({ admission, sharedArtifacts });
  process.env.SIRAGPT_COWORK_STORE_DIR = h.root;
  const vault = require('../../src/services/memory/vault');
  vault.setDeps({ prisma: db, log: { warn() {}, info() {} } });
  require('../../src/services/memory-document').getDocument = () => ({ entries: [] });
  require('../../src/services/model-pricing-service').resolvePricing = async () => null;
  db.chat.findUnique = async ({ where }) => ({
    id: where.id, userId: h.db.chats.has(where.id) ? 'owner' : 'other',
    createdAt: new Date('2026-01-01T00:00:00Z'), deletedAt: null,
    projectId: null, customGptId: null, coworkWorkspaceId: null, organizationId: null,
    isShared: false, shareId: null, sharedAt: null,
    isWordConnectorChat: false, isExcelConnectorChat: false,
    title: 'Atlas', model: 'deepseek-v4-flash', messages: h.db.rows.filter(m => m.chatId === where.id),
  });
  db.message.count = async ({ where }) => h.db.rows.filter(m => m.chatId === where.chatId).length;
  const create = db.message.create;
  db.message.create = async ({ data, ...rest }) =>
    create({ ...rest, data: { ...data, id: data.id || 'message-' + (h.db.rows.length + 1) } });
  const reads = [];
  const generations = [];
  const control = {
    read: async url => ({ title: 'Atlas solar', url, status: 200, text: 'Un valor ficticio de 71.' }),
    reply: async ({ send }) => { send(fixtureAnswer); return fixtureAnswer; },
  };
  require('../../src/services/agent-harness/tools/web-fetch-tool').executeAgentWebFetch = async ({ url }, options) => {
    reads.push({ url, signal: options.signal });
    report({ read: url });
    return control.read(url);
  };
  require('../../src/services/ai-service').generateStream = async args => {
    const context = JSON.stringify([args.messages, args.systemBlocks]);
    const details = { chatId: args.chatId, context, tools: args.toolChoice, deferredClose: args.skipDoneSentinel, files: (args.files || []).map(file => file.name) };
    generations.push(details);
    report({ generation: args.chatId, atlas: context.includes('ficticio de 71'), memory: context.includes('Nimbo') });
    const frame = value => args.res.write('data: ' + JSON.stringify(value) + '\n\n');
    const send = content => frame({ content });
    const replace = content => frame({ replace: true, content });
    const fail = options => {
      args.onProviderFailure?.({ code: 'provider_failure' });
      return require('../../src/services/ai/generate-sse-close').closeGenerateSseWithError(args.res, options);
    };
    return control.reply({ ...details, frame, send, replace, fail, signal: args.signal, progress: args.onProgress });
  };
  const generate = (body, cursor, signal) => h.api('/api/ai/generate', {
    method: 'POST', headers: { 'content-type': 'application/json', ...(cursor ? { 'last-event-id': cursor } : {}) },
    body: JSON.stringify(body), signal: signal || AbortSignal.timeout(20000),
  });
  const replay = (chatId, cursor, options = {}) => h.api('/api/ai/generate/replay?chatId=' + encodeURIComponent(chatId), {
    method: 'GET', ...options, signal: options.signal || AbortSignal.timeout(20000),
    headers: { ...(cursor ? { 'last-event-id': cursor } : {}), ...options.headers },
  });
  async function close() {
    try { await h.close(); }
    finally {
      net.Socket.prototype.connect = connect;
      if (previousContext === undefined) delete process.env.NODE_TEST_CONTEXT;
      else process.env.NODE_TEST_CONTEXT = previousContext;
      if (previousSearch === undefined) delete process.env.SIRAGPT_MEMORY_SEARCH_PATH;
      else process.env.SIRAGPT_MEMORY_SEARCH_PATH = previousSearch;
      process.chdir(here);
      fs.rmSync(tmp, { force: true, recursive: true });
    }
  }
  return { ...h, close, generate, replay, control, editControl: h.control, vault, generations, reads, unexpected, prisma: db };
}

function parse(text) {
  const lines = text.trim().split('\n');
  const frames = lines.filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
  return {
    lines, frames,
    cursor: lines.find(line => line.startsWith('id: '))?.slice(4),
    text: frames.reduce((all, frame) => frame.replace ? frame.content : all + (frame.content || ''), ''),
  };
}

function terminal(output) {
  assert.equal(output.lines.filter(line => line === 'data: [DONE]').length, 1, 'one terminal sentinel');
  assert.equal(output.lines.at(-1), 'data: [DONE]', 'all updates precede termination');
}

module.exports = { generateHttpApp, turn, fixtureUrl, fixtureAnswer, parseStream: parse, assertTerminal: terminal };
