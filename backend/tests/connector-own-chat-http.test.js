'use strict';

// Gmail, Calendar with Drive, and Spotify save what was asked in the chat that
// the request names, and Gmail goes on from its last answer. That chat has to
// be the person's own, whether or not the app is connected.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const prisma = require('../src/config/database');
const spotify = require('../src/services/spotify-mcp');
const { installAuthSessionMock } = require('./http-test-utils');

const saved = {};
const swap = (owner, name, value) => {
  const model = owner === spotify ? 'spotify' : Object.keys(prisma).find((key) => prisma[key] === owner);
  saved[`${model}.${name}`] ??= [owner, name, owner[name]];
  owner[name] = value;
};
let session;
let app;
let written;
let commands;

before(() => {
  session = installAuthSessionMock({ id: 'owner', plan: 'ENTERPRISE' });
  app = express();
  app.use(express.json());
  app.use('/api/spotify', require('../src/routes/spotify'));
  app.use('/api/ai', require('../src/routes/ai'));
  const chats = [{ id: 'mine', userId: 'owner', deletedAt: null }, { id: 'theirs', userId: 'other', deletedAt: null }, { id: 'gone', userId: 'owner', deletedAt: new Date() }];
  swap(prisma.chat, 'findFirst', async ({ where }) => chats.find((chat) => Object.entries(where).every(([key, value]) => chat[key] === value)) || null);
  swap(prisma.message, 'create', async ({ data }) => { written.push(data); return { id: `m${written.length}`, ...data }; });
  swap(prisma.user, 'findUnique', async () => ({ id: 'owner', plan: 'ENTERPRISE', apiUsage: 0, gmailTokens: null, googleServicesTokens: null }));
  swap(prisma.user, 'update', async ({ data }) => data);
  swap(spotify, 'processCommand', async (prompt) => { commands.push(prompt); return { requiresConnection: true }; });
});
beforeEach(() => { written = []; commands = []; });
after(() => {
  for (const [owner, name, value] of Object.values(saved)) owner[name] = value;
  session.restore();
});

for (const path of ['/api/ai/generate-gmail', '/api/ai/generate-google-services', '/api/spotify/command']) {
  test(`${path} writes only in a chat of the person`, async () => {
    const send = (chatId) => request(app).post(path).set('Authorization', session.authHeader).send({ prompt: 'mis pendientes de hoy', model: 'gpt-6-luna', chatId });
    for (const chatId of ['theirs', 'gone', 'nowhere']) {
      const reply = await send(chatId);
      assert.deepEqual([reply.status, reply.body.error, written, commands], [404, 'Chat not found', [], []], chatId);
    }
    const reply = await send('mine');
    assert.equal(reply.status, 200);
    assert.equal(reply.body.requiresConnection, true);
    assert.deepEqual(written.map(({ chatId, role }) => [chatId, role]), [['mine', 'USER'], ['mine', 'ASSISTANT']]);
    // Without a chat there is nothing to write.
    written = [];
    assert.equal((await send(undefined)).status, 200);
    assert.deepEqual(written, []);
  });
}
