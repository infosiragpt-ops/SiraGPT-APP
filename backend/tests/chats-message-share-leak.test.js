'use strict';

// Regression — POST /chats/:chatId/messages/:messageId/share must pair the
// correct adjacent message and must never expose a soft-deleted one.
//
// The handler loaded `include: { messages: true }` (no orderBy, no deletedAt
// filter) and then paired messages[index-1] / [index+1]. Prisma does not
// guarantee relation order without orderBy, so the adjacency could pick the
// wrong message; worse, a soft-deleted (deletedAt) message adjacent in the
// returned array got pulled into the public share. The SQL fixture applies
// only the ownership, tombstone and ordering clauses that the route sends.

const { describe, test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

const { buildRouteTestApp, installAuthSessionMock, reloadModule } = require('./http-test-utils');
const prisma = require('../src/config/database');

describe('POST /chats/:chatId/messages/:messageId/share · no soft-deleted leak', () => {
  let auth;
  let saved;
  let created;
  let chat;
  let messages;
  let existing;

  // A=USER(t1), B=ASSISTANT deleted(t2), C=ASSISTANT real(t3). Array (insertion)
  // order deliberately places the deleted B right before C, so an unordered
  // include pairs C with B.
  const CHAT_ID = 'chat-share-1';
  function buildMessages() {
    return [
      { id: 'mA', role: 'USER', content: 'real question', timestamp: new Date('2026-06-01T00:00:01Z'), deletedAt: null },
      { id: 'mB', role: 'ASSISTANT', content: 'DELETED SECRET ANSWER', timestamp: new Date('2026-06-01T00:00:02Z'), deletedAt: new Date('2026-06-02T00:00:00Z') },
      { id: 'mC', role: 'ASSISTANT', content: 'real answer', timestamp: new Date('2026-06-01T00:00:03Z'), deletedAt: null },
    ];
  }

  beforeEach(() => {
    auth = installAuthSessionMock();
    created = null;
    saved = prisma.$transaction;
    chat = { id: CHAT_ID, userId: auth.user.id, deletedAt: null, shareId: 'revoked', isShared: false };
    messages = buildMessages();
    existing = null;
    prisma.$transaction = async (run, options) => {
      assert.equal(options.isolationLevel, 'ReadCommitted');
      return run({
        $queryRaw: async (strings, ...params) => {
          const sql = strings.join('?');
          assert.match(sql, /"deletedAt" IS NULL/);
          if (sql.includes('FROM chats')) {
            assert.match(sql, /"userId" = \?/);
            assert.match(sql, /FOR UPDATE/);
            return params[0] === chat.id && params[1] === chat.userId && !chat.deletedAt ? [chat] : [];
          }
          assert.match(sql, /FROM messages/);
          assert.match(sql, /"chatId" = \?/);
          assert.match(sql, /ORDER BY "timestamp", id FOR SHARE/);
          assert.deepEqual(params, [CHAT_ID]);
          return messages.filter(m => !m.deletedAt).sort((a, b) => a.timestamp - b.timestamp);
        },
        chat: { update: async ({ data }) => { Object.assign(chat, data); } },
        messageShare: {
          findFirst: async ({ where }) => existing && Object.entries(where).every(([k, v]) => existing[k] === v) ? existing : null,
          create: async ({ data }) => { created = data; return data; },
        },
      });
    };
    delete require.cache[require.resolve('../src/routes/chats')];
  });

  afterEach(() => {
    prisma.$transaction = saved;
    auth.restore();
    delete require.cache[require.resolve('../src/routes/chats')];
  });

  function app() {
    return buildRouteTestApp('/chats', reloadModule('../src/routes/chats'));
  }

  test('sharing the assistant message pairs the real USER msg, not the deleted one', async () => {
    const res = await request(app())
      .post(`/chats/${CHAT_ID}/messages/mC/share`)
      .set('Authorization', auth.authHeader);

    assert.equal(res.status, 200);
    assert.ok(created, 'a message share was created');
    assert.equal(created.assistantMessageId, 'mC');
    // The paired user message MUST be the real one (mA), never the soft-deleted
    // assistant (mB) that was adjacent in insertion order.
    assert.equal(created.userMessageId, 'mA', 'must pair the real preceding USER message');
    assert.notEqual(created.userMessageId, 'mB', 'must never expose the soft-deleted message');
  });

  test('the soft-deleted message itself cannot be shared (404)', async () => {
    const res = await request(app())
      .post(`/chats/${CHAT_ID}/messages/mB/share`)
      .set('Authorization', auth.authHeader);

    assert.equal(res.status, 404);
  });

  test('only the live owner can grant either kind of share', async () => {
    for (const url of ['/chats/' + CHAT_ID + '/share', '/chats/' + CHAT_ID + '/messages/mA/share']) {
      await request(app()).post(url).expect(401);
      chat.userId = 'peer';
      await request(app()).post(url).set('Authorization', auth.authHeader).expect(404);
      chat.userId = auth.user.id;
      chat.deletedAt = new Date();
      await request(app()).post(url).set('Authorization', auth.authHeader).expect(404);
      chat.deletedAt = null;
      assert.equal(created, null);
    }
  });

  test('resharing a disabled chat does not reactivate an earlier link', async () => {
    const grant = () => request(app()).post('/chats/' + CHAT_ID + '/share').set('Authorization', auth.authHeader);
    const first = await grant().expect(200);
    assert.notEqual(first.body.shareableLink, 'revoked');
    assert.equal(first.body.shareableLink, chat.shareId);
    assert.equal(chat.isShared, true);
    const again = await grant().expect(200);
    assert.deepEqual(again.body, first.body);
  });

  test('consecutive roles never skip an intervening turn or reuse a stale grant', async () => {
    messages = ['USER', 'USER', 'ASSISTANT', 'ASSISTANT'].map((role, i) =>
      ({ role, id: 'row-' + i, timestamp: i, deletedAt: null }));
    const grant = i => request(app()).post('/chats/' + CHAT_ID + '/messages/row-' + i + '/share').set('Authorization', auth.authHeader);
    await grant(0).expect(400);
    await grant(3).expect(400);
    assert.equal(created, null);
    existing = { id: 'old', messageId: 'row-1', chatId: CHAT_ID, userMessageId: 'row-1', assistantMessageId: 'row-3' };
    const first = await grant(1).expect(200);
    assert.equal(created.assistantMessageId, 'row-2');
    assert.notEqual(first.body.shareableLink, 'old');
    existing = created;
    created = null;
    const again = await grant(1).expect(200);
    assert.deepEqual(again.body, first.body);
    assert.equal(created, null);
    await grant(2).expect(200);
    assert.equal(created.userMessageId, 'row-1');
  });
});
