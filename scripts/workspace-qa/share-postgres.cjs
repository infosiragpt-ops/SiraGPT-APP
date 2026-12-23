'use strict';

// Actual local HTTP and Prisma in two independent routers. Only the identities
// and the loss of a response after a successful INSERT are simulated.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { postgres } = require('./private-store.cjs');
const { seedConversation } = require('./agent-trace-tables.cjs');
const { router } = require('./shared-chat-http.cjs');

test('shared transcripts are isolated, versioned and atomic on two HTTP replicas', { timeout: 90_000 }, async t => {
  const start = await postgres(t);
  const { db, sql, client } = await start(t, 'shared_transcripts');
  const peer = client();
  t.after(() => peer.$disconnect());
  await seedConversation(sql);
  // Add only the share relationship and index used by these routes.
  await sql.query(`
    CREATE UNIQUE INDEX qa_shareid ON chats("shareId");
    CREATE TABLE message_shares (
      id text PRIMARY KEY, "messageId" text NOT NULL, "chatId" text NOT NULL REFERENCES chats(id),
      "userMessageId" text NOT NULL, "assistantMessageId" text NOT NULL, "sharedAt" timestamp NOT NULL DEFAULT now()
    );
    UPDATE chats SET "isShared"=true, "shareId"='full' WHERE id='chat-1';
    INSERT INTO messages (id,"chatId",role,content,files,metadata,timestamp) VALUES
      ('q','chat-1','USER','Pregunta','[{"name":"Estudio.pdf","extractedText":"HIDDEN_TEXT"}]',null,now()),
      ('r','chat-1','ASSISTANT','Respuesta',null,
       '{"webSources":[{"url":"https://docs.example.org/research","title":"Informe","contextIncluded":true}],
         "memory":[{"fact":"HIDDEN_FACT"}]}',now()+interval '1 second'),
      ('other','peer-chat','ASSISTANT','HIDDEN_OTHER',null,null,now());
    INSERT INTO message_shares(id,"messageId","chatId","userMessageId","assistantMessageId")
      VALUES ('pair','r','chat-1','q','r');`);
  const first = router(db, 'other');
  const second = router(peer, 'other');
  const lost = router({
    $transaction: async (...args) => {
      const result = await db.$transaction(...args);
      if (result?.reused === false) throw new Error('simulated lost acknowledgement after commit');
      return result;
    },
  }, 'other');
  const copies = async () => (await sql.query(`
    SELECT c.id, c."userId", c.xmin::text AS tx, m.xmin::text AS inserted, m.content, m.files, m.metadata
    FROM chats c LEFT JOIN messages m ON m."chatId"=c.id
    WHERE c.id NOT IN ('chat-1','other-chat','peer-chat') ORDER BY c.id, m.timestamp`)).rows;

  for (const type of ['complete', 'message']) {
    await t.test(type + ' can resolve its existing grant only as its live owner', async () => {
      await first.grant(type).expect(404);
      const active = await router(db, 'owner').grant(type).expect(200);
      assert.equal(active.body.shareableLink, type === 'message' ? 'pair' : 'full');
      assert.equal((await sql.query('SELECT count(*) FROM message_shares')).rows[0].count, '1');
    });
    const grant = type === 'complete' ? "chats WHERE id='chat-1'" : "message_shares WHERE id='pair'";
    const revoke = type === 'complete' ? `UPDATE chats SET "isShared"=false WHERE id='chat-1'` :
      `UPDATE message_shares SET "assistantMessageId"='other' WHERE id='pair'`;
    const restore = type === 'complete' ? `UPDATE chats SET "isShared"=true WHERE id='chat-1'` :
      `UPDATE message_shares SET "assistantMessageId"='r' WHERE id='pair'`;

    await t.test(type + ' retains the grant and both source rows until the copy commits', async () => {
      const { body } = await first.read(type).expect(200);
      const ready = Promise.withResolvers();
      const release = Promise.withResolvers();
      const copying = router({
        $transaction: (run, options) => db.$transaction(tx => run({
          $queryRaw: tx.$queryRaw.bind(tx), messageShare: tx.messageShare, message: tx.message,
          chat: {
            findUnique: query => tx.chat.findUnique(query),
            create: async query => {
              ready.resolve();
              await release.promise;
              return tx.chat.create(query);
            },
          },
        }), options),
      }, 'other');
      const saving = copying.save(body).then(r => r);
      try {
        await Promise.race([ready.promise, saving.then(() => assert.fail('save skipped the insert'))]);
        // PostgreSQL, rather than a timing assertion, proves a competing
        // writer cannot obtain any of the protected locks.
        for (const row of [grant, "chats WHERE id='chat-1'", "messages WHERE id='q'", "messages WHERE id='r'"]) {
          await assert.rejects(sql.query('SELECT id FROM ' + row + ' FOR UPDATE NOWAIT'), { code: '55P03' });
        }
      } finally {
        release.resolve();
      }
      assert.equal((await saving).status, 200);
      await sql.query(revoke);
      try { await second.save(body).expect(404); }
      finally { await sql.query(restore); }
    });

    await t.test(type + ' revocation during the snapshot prevents a stale copy', async () => {
      const before = await copies();
      const { body } = await first.read(type).expect(200);
      const ready = Promise.withResolvers();
      const held = router({
        $transaction: (run, options) => db.$transaction(async tx => {
          await tx.$queryRaw`SELECT txid_current_snapshot()::text`;
          ready.resolve();
          return run(tx);
        }, options),
      }, 'other');
      await sql.query('BEGIN');
      let pending;
      try {
        await sql.query(revoke);
        pending = held.save(body).then(r => r);
        await Promise.race([ready.promise, pending.then(() => assert.fail('save skipped the snapshot'))]);
        await sql.query('COMMIT');
        const result = await pending;
        assert.equal(result.status, 409, result.text);
        assert.doesNotMatch(result.text, /HIDDEN/);
        assert.deepEqual(await copies(), before);
      } finally {
        await sql.query('ROLLBACK');
        await sql.query(restore);
      }
    });

    await t.test(type + ' has one commit for 12 same-intent requests, handles a lost ACK and checks recipient identity', async () => {
      const before = await copies();
      const { body } = await first.read(type).expect(200);
      assert.doesNotMatch(JSON.stringify(body), /HIDDEN/);
      // Let every replica finish and count the committed rows even if an
      // individual client receives an error instead of the expected ACK.
      const responses = await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? first : second).save(body)));
      const after = await copies();
      const newChats = new Set(after.map(row => row.id)).size - new Set(before.map(row => row.id)).size;
      assert.deepEqual({
        status: responses.map(r => r.status), newChats, rows: after.length - before.length,
      }, { status: Array(12).fill(200), newChats: 1, rows: 2 });
      const id = responses[0].body.chatId;
      assert.equal(responses.filter(r => r.body.reused === false).length, 1);
      for (const response of responses) assert.equal(response.body.chatId, id);
      const rows = after.filter(row => row.id === id);
      assert.equal(rows[0].userId, 'other');
      assert.deepEqual(rows.map(row => row.content), ['Pregunta', 'Respuesta']);
      assert.ok(rows.every(row => row.tx === row.inserted), 'chat and all messages committed together');
      assert.doesNotMatch(JSON.stringify(rows), /HIDDEN/);
      assert.equal(rows[0].files[0].name, 'Estudio.pdf');
      assert.equal(rows[1].metadata.webSources[0].title, 'Informe');

      const fresh = await second.read(type).expect(200);
      const recovered = await lost.save(fresh.body).expect(200);
      assert.equal(recovered.body.reused, true);
      assert.notEqual(recovered.body.chatId, id);
      const again = await second.save(fresh.body).expect(200);
      assert.equal(again.body.chatId, recovered.body.chatId);
      const another = await router(peer, 'owner').save(body).expect(200);
      assert.notEqual(another.body.chatId, id);
      const saved = await copies();
      assert.equal(saved.length, before.length + 6);
      assert.equal(saved.find(row => row.id === another.body.chatId).userId, 'owner');

      await sql.query("UPDATE messages SET content='HIDDEN_RECIPIENT_EDIT' WHERE \"chatId\"=$1 AND role='ASSISTANT'", [recovered.body.chatId]);
      const modified = await first.save(fresh.body).expect(409);
      assert.doesNotMatch(modified.text, /HIDDEN/);
      await sql.query('UPDATE chats SET "deletedAt"=now() WHERE id=$1', [id]);
      await first.save(body).expect(409);
      assert.equal((await copies()).length, saved.length);
    });
  }
  await t.test('a failure on the second row rolls back the whole copy before a successful retry', async () => {
    const { body } = await first.read('message').expect(200);
    const before = await copies();
    await sql.query("ALTER TABLE messages ADD CONSTRAINT qa_fail CHECK (role <> 'ASSISTANT') NOT VALID");
    try {
      await first.save(body).expect(500);
      assert.deepEqual(await copies(), before);
    } finally {
      await sql.query('ALTER TABLE messages DROP CONSTRAINT qa_fail');
    }
    await second.save(body).expect(200);
    assert.equal((await copies()).length, before.length + 2);
  });
  await t.test('edited content, inactive grants and a cross-chat message cannot be imported', async () => {
    const before = await copies();
    const full = await first.read('complete').expect(200);
    const pair = await first.read('message').expect(200);
    await sql.query("UPDATE messages SET content = 'HIDDEN_EDIT' WHERE id='r'");
    assert.doesNotMatch((await second.save(full.body).expect(409)).text, /HIDDEN/);
    assert.doesNotMatch((await second.save(pair.body).expect(409)).text, /HIDDEN/);
    await sql.query(`UPDATE chats SET "isShared"=false WHERE id='chat-1';
      UPDATE message_shares SET "assistantMessageId"='other' WHERE id='pair'`);
    await first.read('complete').expect(404);
    await first.read('message').expect(404);
    await second.save(full.body).expect(404);
    await second.save(pair.body).expect(404);
    assert.deepEqual(await copies(), before);
  });
});
