'use strict';

// Loopback Express server with a synthetic account, memory, chat rows, reader
// and model. Use the private socket created by the parent test only.
const fs = require('node:fs');
const { load } = require('./private-store.cjs');
const socket = process.argv[2];
if (!process.send || process.env.NODE_ENV !== 'test' ||
    !/^\/tmp\/sira-redis-[A-Za-z0-9]{6}\/redis\.sock$/.test(socket) ||
    !fs.lstatSync(socket).isSocket() || fs.realpathSync(socket) !== socket) throw Error('Isolated fixture only');

async function start() {
  // Exercise the normal relay client and connection options. Start the
  // Unix-socket connection before the HTTP fixture removes env overrides
  // and restricts new network connections to its loopback port.
  process.env.REDIS_URL = socket;
  const { turnStopRelay } = load('./src/services/ai/turn-stop-relay');
  const result = await turnStopRelay.requestStop('fixture-startup', 'absent');
  delete process.env.REDIS_URL;
  if (result !== 'missing') throw Error('Redis connection failed');

  const { generateHttpApp, turn } = load('./tests/helpers/generate-http-app');
  const h = await generateHttpApp();
  h.db.chats.add('chat-2');
  const entries = new Map();
  h.control.reply = async ({ chatId, signal, send }) => {
    const entry = entries.get(chatId);
    if (!entry) throw Error('Unexpected second generation');
    entry.signal = signal;
    signal.addEventListener('abort', () => { entry.aborts++; });
    const text = 'Inicio ' + chatId;
    send(text);
    entry.enter.resolve();
    await entry.gate.promise;
    const last = signal.aborted ? ' respuesta tardía' : ' terminado';
    send(last);
    return text + last;
  };

  async function work({ op, target, foreign }) {
    if (op === 'start' || op === 'compete') {
      const entry = { enter: Promise.withResolvers(), gate: Promise.withResolvers(), aborts: 0 };
      entries.set(target.chatId, entry);
      entry.response = await h.generate(turn('shared', target));
      if (entry.response.status !== 200) {
        const result = await entry.response.json();
        entries.delete(target.chatId);
        return { status: entry.response.status, error: result.error };
      }
      await entry.enter.promise;
      return { status: 200 };
    }
    if (op === 'finish') {
      const entry = entries.get(target.chatId);
      entry.gate.resolve();
      const sse = await entry.response.text();
      entries.delete(target.chatId);
      const last = h.db.rows.filter(row => row.chatId === target.chatId && row.role === 'ASSISTANT').at(-1);
      return {
        aborts: entry.aborts,
        saved: last?.content,
        stopped: !!last?.metadata?.stoppedByUser,
        markers: (sse.match(/"type":"turn_stopped"/g) || []).length,
        terminals: (sse.match(/data: \[DONE\]/g) || []).length,
        late: sse.includes('respuesta tardía'),
      };
    }
    if (op === 'stop') {
      const auth = foreign && load('./tests/http-test-utils').installAuthSessionMock({ id: 'other' });
      try {
        const response = await h.api('/api/ai/stop-stream', {
          method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth.authHeader } : {}) },
          body: JSON.stringify(target),
        });
        if (response.status === 400) return { status: 400, ...(await response.json()) };
        if (response.status !== 200) throw Error('Stop status ' + response.status);
        return response.json();
      } finally { if (auth) auth.restore(); }
    }
    if (op === 'stats') return {
      active: [...entries.values()].map(e => e.aborts),
      model: h.generations.length, reads: h.reads.length, rows: h.db.rows.length, quota: h.counts.quota,
      usage: h.counts.usage,
      unexpected: h.unexpected,
    };
    if (op === 'end') {
      for (const entry of entries.values()) entry.gate.resolve();
      await Promise.allSettled([...entries.values()].map(e => e.response?.text()));
      await h.close();
      return true;
    }
    throw Error('Unknown test operation');
  }

  process.on('message', async request => {
    try {
      const result = await work(request);
      process.send({ id: request.id, result }, () => {
        if (request.op === 'end') process.exit(0);
      });
    } catch (e) {
      process.send({ id: request.id, failure: e.message });
    }
  });
  process.send({ ready: true });
}

start().catch(error => { process.send({ failure: error.message }, () => process.exit(1)); });
