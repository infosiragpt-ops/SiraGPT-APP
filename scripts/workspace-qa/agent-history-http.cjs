'use strict';

// HTTP through the generator with the real Chat, Message and AgentStep
// delegates. Identity, project binding, inference and metering are fixtures.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { load, postgres, ownsPgSocket } = require('./private-store.cjs');
const { seedConversation } = require('./agent-trace-tables.cjs');

test('an HTTP Coding turn commits durable activity once and never re-executes on stream replay', { timeout: 90_000 }, async t => {
  const start = await postgres(t);
  const { db, sql, client, pgSocket } = await start(t, 'qa_http_trace');
  const observer = client();
  t.after(() => observer.$disconnect());
  const chatId = 'chat-1';
  await seedConversation(sql);
  assert.equal(await observer.message.count(), 0);
  assert.ok(ownsPgSocket(db, pgSocket + '/.s.PGSQL.5432'));
  assert.equal(ownsPgSocket({}, pgSocket + '/.s.PGSQL.5432'), false);
  assert.equal(ownsPgSocket(db, pgSocket + '/not-the-database'), false);
  const { codingHttpApp, codingBody, steps, initial, update, answer } = load('./tests/helpers/coding-http-app');
  const h = await codingHttpApp(() => {}, chatId, db);
  try {
    for (const name of ['message', 'chat', 'agentStep']) h.prisma[name] = db[name];
    h.prisma.$transaction = db.$transaction.bind(db);
    const snapshots = async () => ({
      calls: h.calls.length, generations: h.generations.length, reads: h.reads.length,
      effects: h.effects.map(item => item.action),
      quota: h.counts.quota, usage: h.counts.usage, messages: await observer.message.count(),
      steps: await observer.agentStep.count(), content: fs.readFileSync(h.file, 'utf8'),
    });
    const replies = () => observer.message.findMany({
      where: { role: 'ASSISTANT', chatId }, orderBy: { timestamp: 'asc' },
      select: { id: true, content: true, agentMetadata: true },
    });
    for (const fail of [false, true]) {
      const name = fail ? 'partial' : 'complete';
      await t.test('transaction ' + name, async () => {
        const before = await snapshots();
        h.script.index = 0;
        fs.writeFileSync(h.file, initial);
        const body = codingBody('pg-' + name);
        if (fail) await sql.query(
          "ALTER TABLE messages ADD CONSTRAINT deny_new_trace CHECK (NOT (agent_metadata ? 'traceId')) NOT VALID");
        try {
          const response = await h.generate(body);
          const text = await response.text();
          assert.equal(response.status, 200);
          assert.equal(text.split('[DONE]').length, 2);
          const cursor = text.split('\n').find(line => line.startsWith('id: '))?.slice(4);
          assert.ok(cursor);
          const saved = (await replies()).at(-1);
          assert.ok(saved?.agentMetadata, 'a separate Prisma client should see the saved reply and progress');
          assert.equal(saved.content, answer);
          assert.equal(saved.agentMetadata.status, 'completed');
          const after = await snapshots();
          assert.equal(after.content, update);
          assert.deepEqual(after.effects.slice(before.effects.length), ['list', 'inspect', 'save', 'test', 'inspect']);
          assert.equal(after.calls - before.calls, steps.length);
          assert.equal(after.messages - before.messages, 2);
          assert.equal(after.quota - before.quota, 1);
          assert.equal(after.usage - before.usage, 1);
          const rows = await observer.agentStep.findMany({
            where: { messageId: saved.id }, orderBy: { stepIndex: 'asc' },
          });
          assert.equal(after.steps - before.steps, rows.length);
          const projection = saved.agentMetadata;
          const names = list => list.filter(s => s.type === 'tool_call').map(s => s.toolName);
          assert.deepEqual(names(projection.steps), steps.slice(0, -1).map(([name]) => name));
          if (fail) {
            assert.ok(projection.pendingTrace);
            assert.equal(projection.traceId, undefined);
            assert.equal(rows.length, 0);
            assert.doesNotMatch(JSON.stringify(projection), /argsPreview|resultPreview|app\.js|module\.exports|model/);
          } else {
            assert.ok(projection.traceId);
            assert.equal(projection.pendingTrace, undefined);
            assert.equal(rows.length, projection.steps.length);
            assert.ok(rows.every(step => step.traceId === projection.traceId));
            assert.deepEqual(names(rows), names(projection.steps));
          }
          const replay = await h.generate(body, cursor);
          assert.equal(replay.status, 200);
          const resumed = await replay.text();
          assert.match(resumed, /\[DONE\]/);
          assert.deepEqual(await snapshots(), after);
          assert.equal(h.db.rows.length, 0, 'the in-memory message adapter must be idle');
          assert.equal(h.trace.length, 0, 'the in-memory step adapter must be idle');
        } finally {
          if (fail) await sql.query('ALTER TABLE messages DROP CONSTRAINT deny_new_trace');
        }
      });
    }

    await t.test('conversation prefetch failure is distinct from a provider or action failure', async () => {
      const before = await snapshots();
      await sql.query('ALTER TABLE custom_gpts RENAME TO unavailable_gpts');
      try {
        const response = await h.generate(codingBody('pg-context-missing'));
        const text = await response.text();
        assert.equal(response.status, 200);
        assert.deepEqual(await snapshots(), { ...before, quota: before.quota + 1 });
        const errors = text.split('\n').filter(line => line.startsWith('data: {'))
          .map(line => JSON.parse(line.slice(6))).filter(event => event.type === 'error');
        assert.equal(errors.length, 1);
        assert.equal(errors[0].code, 'E_CONTEXT_UNAVAILABLE');
        assert.match(errors[0].message, /cargar.+conversación.+intentarlo/);
        assert.doesNotMatch(text, /modelo|prisma|custom_gpts|unavailable_gpts|SELECT|P2021|E_PROVIDER/i);
        assert.equal(text.split('[DONE]').length, 2);
        const cursor = response.headers.get('x-stream-cursor');
        assert.ok(cursor);
        const replay = await h.generate(codingBody('pg-context-missing'), cursor);
        assert.equal(replay.status, 200);
        const resumed = await replay.text();
        assert.match(resumed, /"code":"E_CONTEXT_UNAVAILABLE"/);
        assert.ok(resumed.includes(errors[0].message));
        assert.deepEqual(await snapshots(), { ...before, quota: before.quota + 1 });
      } finally {
        await sql.query('ALTER TABLE unavailable_gpts RENAME TO custom_gpts');
      }
    });

    await t.test('after restoring context two matching sends edit once and persist exactly one question and one answer', async () => {
      const body = codingBody('pg-context-missing');
      h.script.index = 0;
      fs.writeFileSync(h.file, initial);
      const before = await snapshots();
      const requests = await Promise.all([h.generate(body), h.generate(body)]);
      const results = await Promise.all(requests.map(async res => ({ status: res.status, text: await res.text() })));
      for (const result of results) {
        assert.equal(result.status, 200);
        assert.equal(result.text.split('[DONE]').length, 2);
        assert.ok(result.text.includes(answer));
      }
      const after = await snapshots();
      assert.equal(after.messages - before.messages, 2);
      assert.equal(after.calls - before.calls, steps.length);
      assert.deepEqual(after.effects.slice(before.effects.length), ['list', 'inspect', 'save', 'test', 'inspect']);
      assert.equal(after.quota - before.quota, 1);
      assert.equal(after.usage - before.usage, 1);
      assert.equal(after.content, update);
      const messages = await observer.message.findMany({
        where: { chatId, metadata: { path: ['idempotencyKey'], equals: body.idempotencyKey } },
        select: { id: true, content: true, role: true },
      });
      assert.equal(messages.length, 2);
      assert.equal(messages.find(m => m.role === 'USER')?.content, body.prompt);
      const reply = messages.find(m => m.role === 'ASSISTANT');
      assert.equal(reply?.content, answer);
      const count = await observer.agentStep.count({ where: { messageId: reply.id } });
      assert.equal(count, after.steps - before.steps);
      assert.equal(count, steps.length - 1);
      for (const patch of [
        { prompt: 'Cambia otro archivo distinto.' },
        { prompt: 'Cambia otro archivo distinto.', streamId: 'stream-other' },
        { permission: 'read', workspaceMode: 'chat' },
      ]) {
        const conflict = await h.generate({ ...body, ...patch });
        assert.equal(conflict.status, 409);
        assert.match(conflict.headers.get('content-type'), /application\/json/);
        const raw = await conflict.text();
        assert.doesNotMatch(raw, /\[DONE\]|data:|app\.js|pg-context-missing|stream-other/);
        const error = JSON.parse(raw);
        assert.equal(error.code, 'idempotency_conflict');
        assert.equal(error.retryable, false);
      }
      const original = await h.generate({ ...body, streamId: 'stream-other' });
      assert.equal(original.status, 200);
      const replay = await original.text();
      assert.match(replay, /duplicate_turn_replay/);
      assert.ok(replay.includes(answer));
      assert.deepEqual(await snapshots(), after);
    });

    await t.test('an unverified turn identity never starts generation if both history queries fail', async () => {
      const before = await snapshots();
      await sql.query('ALTER TABLE messages RENAME TO unavailable_messages');
      try {
        const response = await h.generate(codingBody('pg-lookup-failure'));
        const raw = await response.text();
        assert.equal(response.status, 503);
        assert.match(response.headers.get('content-type'), /application\/json/);
        const json = JSON.parse(raw);
        assert.equal(json.code, 'turn_lookup_unavailable');
        assert.equal(json.retryable, false);
        assert.doesNotMatch(raw, /\[DONE\]|data:|prisma|messages|P2021/i);
      } finally {
        await sql.query('ALTER TABLE unavailable_messages RENAME TO messages');
      }
      assert.deepEqual(await snapshots(), before);
    });

    await t.test('Stop closes owner and follower while a real context query is waiting on a PostgreSQL lock', async () => {
      const body = codingBody('pg-stop-prefetch');
      const before = await snapshots();
      const blocked = async () => (await sql.query(
        "SELECT count(*)::int AS n FROM pg_locks WHERE relation = 'custom_gpts'::regclass AND NOT granted"
      )).rows[0].n;
      const waitForLock = async n => {
        const until = Date.now() + 5000;
        while (Date.now() < until) {
          if (await blocked() === n) return;
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        assert.equal(await blocked(), n);
      };
      const verifyStop = async response => {
        assert.equal(response.status, 200);
        const text = await response.text();
        assert.equal(text.split('"type":"turn_stopped"').length, 2);
        assert.equal(text.split('[DONE]').length, 2);
        assert.doesNotMatch(text, /"type":"error"|E_PROVIDER|E_CONTEXT_UNAVAILABLE/);
      };
      const expected = { ...before, messages: before.messages + 2, quota: before.quota + 1 };
      await sql.query('BEGIN');
      try {
        await sql.query('LOCK TABLE custom_gpts IN ACCESS EXCLUSIVE MODE');
        const owner = await h.generate(body);
        await waitForLock(1);
        const cursor = owner.headers.get('x-stream-cursor');
        assert.ok(cursor);
        const follower = await h.generate(body, cursor);
        const stop = await h.post('/api/ai/stop-stream', { streamId: body.streamId, chatId });
        assert.equal((await stop.json()).stopped, true);
        await Promise.all([verifyStop(owner), verifyStop(follower)]);
        assert.equal(await blocked(), 1, 'both streams must close before the pending read resolves');
        assert.deepEqual(await snapshots(), expected);
        const saved = await observer.message.findFirst({ where: { role: 'ASSISTANT', chatId }, orderBy: { timestamp: 'desc' } });
        assert.equal(saved.metadata.stoppedByUser, true);
        assert.equal(saved.metadata.stoppedEmpty, true);
        await verifyStop(await h.generate(body, cursor));
      } finally {
        await sql.query('ROLLBACK');
      }
      await waitForLock(0);
      await verifyStop(await h.generate(body));
      assert.deepEqual(await snapshots(), expected);
    });

    await t.test('deletion between admission and context loading stops before inference and tools', async () => {
      const before = await snapshots();
      const chat = h.prisma.chat;
      let admitted = false, revoked = false;
      h.prisma.chat = new Proxy(chat, {
        get(target, name) {
          if (name !== 'findUnique') return target[name];
          return async query => {
            if (query.select?.userId && query.select?.deletedAt) admitted = true;
            if (admitted && query.select?.project && !revoked) {
              await observer.chat.update({ where: { id: chatId }, data: { deletedAt: new Date() } });
              revoked = true;
            }
            return target.findUnique(query);
          };
        },
      });
      try {
        const response = await h.generate(codingBody('pg-context-revoked'));
        const text = await response.text();
        assert.equal(revoked, true);
        assert.equal(response.status, 200);
        assert.match(text, /"code":"E_CONTEXT_UNAVAILABLE"/);
        assert.equal(text.split('[DONE]').length, 2);
        assert.deepEqual(await snapshots(), { ...before, quota: before.quota + 1 });
      } finally {
        h.prisma.chat = chat;
      }
    });

    await t.test('a deleted conversation cannot start a new edit, including through a fresh stream', async () => {
      await db.chat.update({ where: { id: chatId }, data: { deletedAt: new Date() } });
      h.script.index = 0;
      fs.writeFileSync(h.file, initial);
      const before = await snapshots();
      const response = await h.generate(codingBody('pg-deleted'));
      await response.text();
      assert.equal(response.status, 404);
      assert.deepEqual(await snapshots(), before);
    });
    const { turn } = load('./tests/helpers/generate-http-app');
    for (const unavailable of [chatId, 'peer-chat']) {
      await t.test('a deleted or foreign chat cannot start a web read (' + unavailable + ')', async () => {
        const before = await snapshots();
        const response = await h.generate(turn('pg-web-' + unavailable, { chatId: unavailable }));
        await response.text();
        assert.deepEqual({ status: response.status, ...await snapshots() }, { status: 404, ...before });
      });
    }
    await t.test('a new chat can start but an admitted conversation cannot disappear before context loading', async () => {
      const { loadConversationContext } = load('./src/services/ai/conversation-context');
      const fetch = (id, existingChat) => loadConversationContext(h.prisma, { userId: 'owner', chatId: id, existingChat });
      assert.equal((await fetch('new-chat', false))[0], null);
      for (const id of [chatId, 'peer-chat', 'new-chat']) {
        await assert.rejects(fetch(id, true), { code: 'E_CONTEXT_UNAVAILABLE' });
      }
    });
    await t.test('only active GPTs, projects and attachments enter the conversation snapshot', async () => {
      const { loadConversationContext } = load('./src/services/ai/conversation-context');
      const { projectTurn, currentProjectTurn, readFacts } = load('./src/services/ai/project-turn');
      const { automaticMemoryAllowed } = load('./src/services/memory/automatic');
      await sql.query(`
        ALTER TABLE users ADD COLUMN settings jsonb, ADD COLUMN locale text,
          ADD COLUMN "preferredTone" text, ADD COLUMN "customInstructions" text, ADD COLUMN name text;
        UPDATE users SET settings = '{"capabilities":{"memories":false}}' WHERE id = 'owner';
        INSERT INTO projects (id, "userId", name, instructions, type, "hostingProvider", "isStarred", "createdAt", "updatedAt")
          VALUES ('team', 'owner', 'Test team', 'Project instructions', 'general', 'sira-cloud', false, now(), now());
        INSERT INTO project_memories VALUES ('fact', 'team', 'Stored project fact', now());
        INSERT INTO custom_gpts (id, "creatorId", name, instructions, "modelName", temperature,
          visibility, "shareId", "isFeatured", "createdAt", "updatedAt") VALUES
          ('assistant', 'owner', 'Test assistant', 'GPT instructions', 'test', 0.7, 'PRIVATE', 'fixture', false, now(), now());
        ALTER TABLE files ALTER COLUMN "userId" SET NOT NULL;
        INSERT INTO files (id, "userId", "projectId", "customGptId", "deletedAt",
          filename, "originalName", "mimeType", size, path, "extractedText", "createdAt")
        SELECT id, owner, project, gpt, removed, id, id, 'text/plain', 4, id, 'Text', now()
        FROM (VALUES
          ('p-present', 'owner', 'team', null, null), ('p-removed', 'owner', 'team', null, now()),
          ('p-other', 'other', 'team', null, null),
          ('g-present', 'owner', null, 'assistant', null), ('g-removed', 'owner', null, 'assistant', now())
        ) AS files(id, owner, project, gpt, removed);
        UPDATE chats SET "projectId" = 'team', "customGptId" = 'assistant' WHERE id IN ('chat-1', 'other-chat');
        UPDATE chats SET "projectId" = 'team' WHERE id = 'peer-chat';
      `);
      const snapshot = () => loadConversationContext(db, {
        userId: 'owner', chatId: 'other-chat', existingChat: true,
      });
      const [first, profile] = await snapshot();
      assert.deepEqual(first.project.files.map(f => f.id), ['p-present']);
      assert.equal(first.project._count.files, 1);
      assert.equal(first.project._count.chats, 1);
      assert.deepEqual(first.customGpt.knowledgeFiles.map(f => f.id), ['g-present']);
      assert.equal(first.customGpt.instructions, 'GPT instructions');
      assert.equal(first.project.instructions, 'Project instructions');
      assert.equal(first.project.memories, undefined);
      assert.equal(first.project._count.memories, undefined);
      const { receipt } = projectTurn(first, 'owner', 'other-chat');
      assert.deepEqual(receipt.fileIds, ['p-present']);
      assert.equal(automaticMemoryAllowed(profile), false);
      assert.equal(await currentProjectTurn(db, receipt), false);
      assert.equal(await currentProjectTurn(db, receipt, { automatic: false }), true);

      // Only explicit material belongs to prefetch even when the next
      // turn can recall learned facts. Test the later decision separately.
      await sql.query(`UPDATE users SET settings = '{"capabilities":{"memories":true}}' WHERE id = 'owner'`);
      const [active, enabled] = await snapshot();
      assert.equal(active.project.memories, undefined);
      assert.equal(automaticMemoryAllowed(enabled, { disableMemory: true }), false);
      assert.equal(automaticMemoryAllowed(enabled), true);
      const scope = projectTurn(active, 'owner', 'other-chat');
      const facts = await readFacts(db, scope.receipt);
      assert.deepEqual(facts, [{ id: 'fact', fact: 'Stored project fact' }]);
      scope.receipt.factIds = facts.map(f => f.id);
      assert.equal(await currentProjectTurn(db, scope.receipt), true);
      await sql.query("DELETE FROM project_memories WHERE id = 'fact'");
      assert.equal(await currentProjectTurn(db, scope.receipt), false);
      assert.equal(await currentProjectTurn(db, scope.receipt, { automatic: false }), true);

      const [peer] = await loadConversationContext(db, { userId: 'other', chatId: 'peer-chat', existingChat: true });
      assert.equal(peer.project, null);
      await sql.query('UPDATE projects SET "deletedAt" = now(); UPDATE custom_gpts SET "deletedAt" = now()');
      const [second] = await snapshot();
      assert.equal(second.project, null);
      assert.equal(second.customGpt, null);
      assert.equal(await currentProjectTurn(db, receipt, { automatic: false }), false);
    });
    assert.deepEqual(h.unexpected, []);
    assert.deepEqual(h.failures, []);
  } finally {
    await h.close();
  }
});
