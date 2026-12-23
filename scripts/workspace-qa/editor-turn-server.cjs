'use strict';

// Process-local test identity. The editor, HTTP transport and PostgreSQL
// transactions are real. RPC commands are available only to the test parent.
const fs = require('node:fs');
const path = require('node:path');
const { load, agentClient } = require('./private-store.cjs');
const [dir, pgSocket] = process.argv.slice(2);
if (!process.send || process.env.NODE_ENV !== 'test' || !path.isAbsolute(dir) || dir !== process.cwd() ||
    !/^sira-pdf-turn-[a-zA-Z0-9]{6}$/.test(path.basename(dir)) || !fs.lstatSync(dir).isDirectory()) {
  throw new Error('Isolated document fixture only');
}

async function start() {
  const client = agentClient(pgSocket);
  await client.$connect();
  const { generateHttpApp } = load('./tests/helpers/generate-http-app');
  const { frames } = load('./tests/helpers/word-http-app');
  const h = await generateHttpApp(() => {}, { traceDatabase: client, sharedArtifacts: path.join(dir, 'artifacts') });
  for (const key of ['chat', 'message', 'file', 'fileVersion', 'agentStep']) h.prisma[key] = client[key];
  h.prisma.$transaction = client.$transaction.bind(client);
  let gate;
  h.editControl.beforeEdit = async () => { if (gate) await gate.promise; };

  async function handle({ op, target }) {
    if (op === 'hold') { gate = Promise.withResolvers(); return true; }
    if (op === 'release') { gate.resolve(); gate = null; return true; }
    if (op === 'stats') return { ...h.counts, unexpected: h.unexpected, generations: h.generations.length };
    if (op === 'edit') {
      const response = await h.edit(target.prompt, target.fileIds, target.key, {
        ...target.options, chatId: target.chatId || 'chat-1',
      });
      const status = response.status;
      if (!response.ok) return { status, data: await response.json() };
      return { status, data: (await frames(response)).at(-1) };
    }
    if (op === 'receipt') {
      const response = await h.api('/api/chats/' + (target.chatId || 'chat-1') + '/document-edit/receipt',
        { headers: { 'Idempotency-Key': target.key } });
      return { status: response.status, data: await response.json() };
    }
    if (op === 'download') {
      if (!/^\/api\/agent\/artifact\/[a-f0-9]{16}(?:\?name=[\w.%()!'*~-]{1,900})?$/.test(target)) throw Error('Expected an artifact');
      const response = await h.api(target);
      return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()).toString('base64') };
    }
    if (op === 'end') {
      gate?.resolve();
      await h.close();
      await client.$disconnect();
      return true;
    }
    throw Error('Unknown test operation');
  }
  process.on('message', async request => {
    try {
      const result = await handle(request);
      process.send({ id: request.id, result }, () => { if (request.op === 'end') process.exit(0); });
    } catch (error) { process.send({ id: request.id, failure: error.message }); }
  });
  process.send({ ready: true });
}
start().catch(error => { process.send({ failure: error.message }, () => process.exit(1)); });
