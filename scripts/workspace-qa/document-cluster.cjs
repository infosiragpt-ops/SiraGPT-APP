'use strict';

// Two real web processes, shared socket-only PostgreSQL and Redis, and an
// independent worker. No hosted provider, account or persistent services.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isolatedWorker } = require('./office-process.cjs');
const { withCluster, countRequests } = require('./office-cluster.cjs');

test('shared document admission and recovery across web processes', { timeout: 170_000 }, async t => {
  await withCluster(t, async ({ connection, sql, queue, web }) => {
    let initial;
    await t.test('two servers, one job, one assistant answer and one quota admission', async () => {
      await isolatedWorker('officehttp', connection, async () => web((first, worker1) => web(async (second, worker2) => {
        const batch = await Promise.all([first.post(), second.post()]);
        assert.deepEqual(batch.map(r => r.status).sort(), [200, 409], JSON.stringify(batch));
        initial = batch.find(r => r.status === 200).frame;
        assert.equal(initial.type, 'final', JSON.stringify(initial));
        assert.equal(initial.file.filename, 'vivero.docx');
        const jobs = await queue.getCompleted();
        assert.equal(jobs.length, 1);
        assert.equal(jobs[0].attemptsMade, 1);
        assert.equal(jobs[0].returnvalue.artifacts[0].downloadUrl, initial.file.url);
        const download = await second.download(initial.file.url);
        assert.equal(download.status, 200);
        assert.match(download.headers.get('content-disposition'), /vivero\.docx/);
        assert.equal(Buffer.from(await download.arrayBuffer()).subarray(0, 2).toString(), 'PK');
        assert.deepEqual(await connection.lrange('effects-officehttp', 0, -1), [first.prompt]);
        const { rows } = await sql.query('SELECT * FROM messages ORDER BY "timestamp"');
        assert.deepEqual(rows.map(row => [row.chatId, row.role]), [['alpha', 'USER'], ['alpha', 'ASSISTANT']]);
        assert.equal(rows[0].content, first.prompt);
        assert.equal(rows[1].id, initial.assistantMessage.id);
        assert.equal(rows[1].metadata.questionId, rows[0].id);
        assert.equal(rows[1].metadata.idempotencyKey, first.idempotencyKey);
        const a = await countRequests(worker1), b = await countRequests(worker2);
        assert.deepEqual([a.runner + b.runner, a.fallback + b.fallback, a.quota + b.quota], [1, 0, 1]);
      })));
    });
    if (initial?.type !== 'final') return;
    await t.test('a fresh web process without a worker recovers the same file and detects changed inputs', async () => {
      await web(async (api, child) => {
        const receipt = await api.receipt();
        assert.equal(receipt.status, 200);
        const repeated = await api.post();
        assert.equal(repeated.frame.replayed, true);
        for (const frame of [await receipt.json(), repeated.frame]) {
          assert.equal(frame.type, 'final');
          assert.equal(frame.file.url, initial.file.url);
          assert.equal(frame.assistantMessage.id, initial.assistantMessage.id);
        }
        assert.equal((await api.post({ prompt: 'Crea un Word distinto.' })).status, 409);
        assert.deepEqual(await countRequests(child), { runner: 0, fallback: 0, quota: 0 });
      });
    });
    await t.test('a different chat, different owner or edited message cannot recover the receipt', async () => {
      await web(async (api, child) => {
        const reject = async (response, status) => {
          assert.equal(response.status, status);
          assert.doesNotMatch(await response.text(), /vivero|doc-a-|418|\.docx/i);
        };
        await reject(await api.receipt('foreign'), 404);
        const ownChat = await api.receipt('beta');
        assert.equal(ownChat.status, 202);
        assert.deepEqual(await ownChat.json(), { code: 'DOCUMENT_RECEIPT_UNCONFIRMED' });
        await sql.query("UPDATE chats SET \"userId\" = 'other' WHERE id = 'alpha'");
        await reject(await api.receipt(), 404);
        assert.equal((await api.post()).status, 404);
        await sql.query("UPDATE chats SET \"userId\" = 'owner' WHERE id = 'alpha'");
        await sql.query("UPDATE messages SET content = 'cambio' WHERE role = 'ASSISTANT'");
        await reject(await api.receipt(), 409);
        assert.equal((await api.post()).status, 409);
        assert.deepEqual(await countRequests(child), { runner: 0, fallback: 0, quota: 0 });
        assert.equal(await connection.llen('effects-officehttp'), 1);
        assert.equal((await sql.query('SELECT * FROM messages')).rowCount, 2);
      });
    });

    await t.test('a failed assistant insert rolls back the pair and cannot launch another job after restart', async () => {
      const operation = { chatId: 'beta', idempotencyKey: 'office-qa-rollback-1' };
      await sql.query("ALTER TABLE messages ADD CONSTRAINT forced_rollback CHECK (role <> 'ASSISTANT' OR \"chatId\" <> 'beta')");
      try {
        await isolatedWorker('officehttp', connection, async () => {
          await web(async api => {
            const reply = await api.post(operation);
            assert.equal(reply.frame.type, 'final');
            assert.equal(reply.frame.assistantMessage, null);
            assert.ok(reply.frame.persistenceError);
            assert.equal(reply.frame.file.filename, 'vivero.docx');
            assert.doesNotMatch(JSON.stringify(reply.frame), /forced_rollback/);
          });
          await sql.query('ALTER TABLE messages DROP CONSTRAINT forced_rollback');
          await web(async (api, child) => {
            const read = await api.receipt(operation.chatId, operation.idempotencyKey);
            assert.equal(read.status, 202);
            assert.deepEqual(await read.json(), { code: 'DOCUMENT_RECEIPT_UNCONFIRMED' });
            const replay = await api.post(operation);
            assert.equal(replay.status, 409);
            assert.equal(JSON.parse(replay.frame).code, 'DOCUMENT_OPERATION_UNCONFIRMED');
            assert.doesNotMatch(replay.frame, /docx|vivero/);
            assert.deepEqual(await countRequests(child), { runner: 0, fallback: 0, quota: 0 });
          });
        });
      } finally {
        await sql.query('ALTER TABLE messages DROP CONSTRAINT IF EXISTS forced_rollback');
      }
      assert.equal((await sql.query("SELECT * FROM messages WHERE \"chatId\" = 'beta'")).rowCount, 0);
      assert.equal(await connection.llen('effects-officehttp'), 2);
      assert.equal(await queue.getCompletedCount(), 2);
    });
  });
});

test('exact PDF highlights survive delivery, replay and an unrelated user file', { timeout: 70000 }, async t => {
  const fs = require('node:fs/promises');
  const { prompt, seedPdf, assertMarked } = require('./pdf-source.cjs');
  await withCluster(t, async ({ connection, sql, queue, web }) => {
    const { original, file, artifacts } = await seedPdf(sql, require('node:path').dirname(connection.options.path));
    const task = { inputScope: undefined, format: 'pdf', fileIds: ['pdf-owner'], prompt };
    let answer;
    await web(async (api, child) => {
      const reply = await api.post(task);
      assert.equal(reply.status, 200, JSON.stringify(reply.frame));
      answer = reply.frame;
      assert.equal(answer.type, 'final', JSON.stringify(answer));
      assert.match(answer.file.filename, /resaltado\.pdf$/);
      assert.deepEqual(await countRequests(child), { runner: 0, fallback: 0, quota: 1 });
    });
    await web(async (api, child) => {
      const read = await api.receipt();
      assert.equal(read.status, 200);
      const replay = await api.post(task);
      assert.equal(replay.frame.replayed, true);
      for (const frame of [await read.json(), replay.frame]) {
        assert.equal(frame.assistantMessage.id, answer.assistantMessage.id);
        assert.equal(frame.file.url, answer.file.url);
      }
      assert.deepEqual(await countRequests(child), { runner: 0, fallback: 0, quota: 0 });
      const result = await api.download(answer.file.url);
      assert.equal(result.status, 200);
      await assertMarked(Buffer.from(await result.arrayBuffer()));
      assert.equal((await sql.query("SELECT id FROM messages WHERE \"chatId\" = 'alpha'")).rowCount, 2);
      const foreign = await api.post({ ...task, chatId: 'beta', fileIds: ['pdf-other'], idempotencyKey: 'pdf-other-00000000002' });
      assert.equal(foreign.frame.type, 'error', JSON.stringify(foreign.frame));
      assert.equal(foreign.frame.code, 'clarification_required');
      assert.doesNotMatch(JSON.stringify(foreign.frame), /resaltado\.pdf|ventas\.pdf|artifactId/i);
      assert.equal((await api.post({ ...task, prompt: prompt.replace('segunda', 'primera') })).status, 409);
      await sql.query('UPDATE files SET "deletedAt"=now() WHERE id=$1', ['pdf-owner']);
      const trash = await api.post({ ...task, chatId: 'workspace-chat', idempotencyKey: 'pdf-trash-00000000001' });
      assert.equal(trash.frame.type, 'error');
      assert.equal(trash.frame.code, 'clarification_required');
      assert.doesNotMatch(JSON.stringify(trash.frame), /resaltado\.pdf|ventas\.pdf|artifactId/i);
    });
    const { rows } = await sql.query('SELECT * FROM messages WHERE "chatId" = $1 ORDER BY "timestamp"', ['alpha']);
    assert.deepEqual(rows.map(row => row.role), ['USER', 'ASSISTANT']);
    const rejected = await sql.query('SELECT * FROM messages WHERE "chatId" = $1 ORDER BY "timestamp"', ['beta']);
    assert.deepEqual(rejected.rows.map(row => row.role), ['USER', 'ASSISTANT']);
    assert.match(rejected.rows[1].content, /Adjunta un solo PDF/);
    assert.doesNotMatch(JSON.stringify(rejected.rows), /resaltado\.pdf|ventas\.pdf|\/api\/agent\/artifact/);
    assert.equal(rows[0].content, prompt);
    assert.equal(rows[1].id, answer.assistantMessage.id);
    assert.equal((await fs.readdir(artifacts)).filter(name => name.endsWith('.pdf')).length, 1);
    assert.ok((await fs.readFile(file)).equals(original));
    assert.equal((await queue.getJobs()).length, 0);
  });
});
