'use strict';

// One private Express replica. The capture, cursor authentication and Redis
// client are production code. The model, web reader, account and DB are fakes.
const fs = require('node:fs');
const path = require('node:path');
const { load } = require('./private-store.cjs');
const socket = process.argv[2];
if (!process.send || process.env.NODE_ENV !== 'test' ||
    !/^\/tmp\/sira-redis-[A-Za-z0-9]{6}\/redis\.sock$/.test(socket) ||
    fs.realpathSync(socket) !== socket || !fs.lstatSync(socket).isSocket() ||
    fs.statSync(path.dirname(socket)).uid !== process.getuid() ||
    (fs.statSync(path.dirname(socket)).mode & 0o077) !== 0) throw Error('Private Redis fixture only');

function verifyReplayOffer(response, cursor) {
  const owner = cursor.slice(0, cursor.lastIndexOf(':'));
  const head = response.headers.get('X-Stream-Cursor');
  if (response.headers.get('X-Stream-Replay') !== 'get' || response.headers.get('X-Stream-Id') !== owner ||
      !head?.startsWith(owner + ':') || !/^\d+$/.test(head.slice(owner.length + 1)) ||
      !/^text\/event-stream\b/i.test(response.headers.get('Content-Type') || '')) {
    throw Error('Invalid stream replay headers');
  }
}

function summary(wire) {
  const lines = wire.split('\n');
  const frames = lines.filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
  const ids = lines.filter(line => line.startsWith('id: ')).map(line => line.slice(4));
  const text = frames.reduce((value, item) => item.replace ? item.content : value + (item.content || ''), '');
  const error = frames.find(item => item.type === 'error' || item.error);
  return {
    status: 200, error: error?.error || null, retryable: error?.retryable ?? null,
    warnings: frames.filter(item => item.type === 'stream_resume_degraded').length,
    done: lines.filter(line => line === 'data: [DONE]').length,
    count: ids.length, last: ids.at(-1), beforeLast: ids.at(-2),
    text: text.length <= 64 ? text : text.slice(-12), size: text.length,
  };
}

async function start() {
  // Establish the normal client before the HTTP fixture locks networking to
  // its own loopback listener. The two processes share no in-memory cache.
  process.env.REDIS_URL = socket;
  const resume = load('./src/services/ai/stream-resume');
  const probe = await resume.openExisting({ streamId: 'nonexistent-qa-probe' });
  delete process.env.REDIS_URL;
  if (probe.storeError || probe.found) throw Error('Unexpected private Redis state');
  const { generateHttpApp, turn } = load('./tests/helpers/generate-http-app');
  const h = await generateHttpApp();
  const chats = { pending: 'chat-1', exact: 'chat-2', overflow: 'chat-3' };
  for (const id of Object.values(chats)) h.db.chats.add(id);
  let current;
  h.control.reply = async ({ chatId, send, replace }) => {
    const step = current;
    if (!step || step.started || step.chatId !== chatId) throw Error('Unexpected model dispatch');
    step.started = true;
    send('inicio ');
    await step.advance.promise;
    let text = 'inicio ';
    if (step.kind === 'pending') {
      send('medio ');
      text += 'medio ';
    } else {
      // Use the actual production limit and the ordinary res.write path.
      for (let i = 2; i < resume.DEFAULT_MAX_CHUNKS; i++) send('x');
      send('fin');
      text += 'x'.repeat(resume.DEFAULT_MAX_CHUNKS - 2) + 'fin';
      if (step.kind === 'overflow') {
        replace('corrección');
        send(' final');
        text = 'corrección final';
      }
    }
    step.emitted.resolve();
    await step.release.promise;
    if (step.kind === 'pending') {
      send('final');
      text += 'final';
    }
    return text;
  };

  async function work({ op, kind, cursor, otherChat }) {
    if (op === 'stats') return {
      calls: h.generations.length, reads: h.reads.length, rows: h.db.rows.length,
      quota: h.counts.quota, usage: h.counts.usage, unexpected: h.unexpected,
    };
    if (op === 'end') {
      current?.advance.resolve();
      current?.release.resolve();
      await h.close();
      return true;
    }
    if (!Object.hasOwn(chats, kind)) throw Error('Unknown synthetic turn');
    const chatId = chats[kind];
    const body = turn('resume-' + kind, { chatId: otherChat ? 'chat-other' : chatId });
    if (op === 'history') {
      const response = await h.api('/api/chats/' + chatId);
      if (!response.ok) throw Error('History HTTP ' + response.status);
      const { chat } = await response.json();
      const rows = chat.messages.filter(row => row.metadata?.idempotencyKey === body.idempotencyKey);
      const agentStatus = rows[1]?.agentMetadata?.status;
      if (agentStatus != null && agentStatus !== 'completed') throw Error('Unexpected persisted agent status');
      return {
        own: chat.id === chatId && rows.every(row => row.chatId === chatId),
        roles: rows.map(row => row.role),
        reply: rows[1]?.content?.slice(-30),
      };
    }
    if (op === 'foreign' || op === 'foreignRead') {
      const auth = load('./tests/http-test-utils').installAuthSessionMock({ id: 'other' });
      try {
        const response = op === 'foreignRead'
          ? await h.replay(body.chatId, cursor, { headers: { authorization: auth.authHeader } })
          : await h.api('/api/ai/generate', {
          method: 'POST', signal: AbortSignal.timeout(8_000), body: JSON.stringify(body),
          headers: { authorization: auth.authHeader, 'content-type': 'application/json', 'last-event-id': cursor },
        });
        await response.body.cancel();
        return response.status;
      } finally { auth.restore(); }
    }
    if (op === 'follow' || op === 'read') {
      if (!cursor) throw Error('A follower needs a cursor');
      if (otherChat) h.db.chats.add('chat-other');
      const signal = AbortSignal.timeout(8_000);
      const response = op === 'read'
        ? await h.replay(body.chatId, cursor, { signal })
        : await h.generate(body, cursor, signal);
      if (response.status !== 200) return { status: response.status, error: (await response.json()).error };
      if (op === 'read') verifyReplayOffer(response, cursor);
      return summary(await response.text());
    }
    if (op === 'open') {
      if (current) throw Error('Owner already busy');
      const controller = new AbortController();
      current = {
        kind, chatId, controller, advance: Promise.withResolvers(),
        release: Promise.withResolvers(), emitted: Promise.withResolvers(),
      };
      const response = await h.generate(body, null, controller.signal);
      if (response.status !== 200) throw Error('Owner HTTP ' + response.status);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let wire = '';
      while (!wire.includes('"content":"inicio "}\n\n')) {
        const part = await reader.read();
        if (part.done) throw Error('Missing first token');
        wire += decoder.decode(part.value, { stream: true });
      }
      const first = summary(wire);
      if (!first.last || first.count !== 1) throw Error('Expected a signed cursor');
      verifyReplayOffer(response, first.last);
      if (kind === 'pending') {
        // The provider must keep running after a real browser-side abort.
        controller.abort();
      } else {
        current.drain = (async () => {
          for (;;) {
            const part = await reader.read();
            if (part.done) return summary(wire + decoder.decode());
            wire += decoder.decode(part.value, { stream: true });
          }
        })();
      }
      return { cursor: first.last, cap: resume.DEFAULT_MAX_CHUNKS };
    }
    if (!current || current.kind !== kind) throw Error('Owner mismatch');
    if (op === 'advance') {
      current.advance.resolve();
      await current.emitted.promise;
      return true;
    }
    if (op === 'finish') {
      current.release.resolve();
      const result = current.drain ? await current.drain : null;
      current = null;
      return result;
    }
    throw Error('Unknown test operation');
  }

  process.on('message', async request => {
    try {
      const result = await work(request);
      process.send({ result }, () => { if (request.op === 'end') process.exit(0); });
    } catch (error) {
      process.send({ failure: error.message });
    }
  });
  process.send({ result: 'ready' });
}

process.once('disconnect', () => process.exit(0));
start().catch(error => process.send({ failure: error.message }, () => process.exit(1)));
