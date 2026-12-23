'use strict';

// Local HTTP and SSE, with Prisma for the conversation, project, messages,
// account settings and final facts. Authentication, web pages, the two
// model responses and metering are fixtures. No provider connections.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { postgres, load } = require('./private-store.cjs');
const { current } = require('./memory-tables.cjs');
const { seedProjectConversation } = require('./project-memory-tables.cjs');

test('project memory follows the exact chat turn from HTTP to PostgreSQL', { timeout: 90_000 }, async t => {
  const pg = await postgres(t);
  const { db, sql } = await pg(t, 'project_memory_http');
  await seedProjectConversation(sql);
  await sql.query(current);

  const { generateHttpApp, turn } = load('./tests/helpers/generate-http-app');
  const h = await generateHttpApp(() => {}, { traceDatabase: db });
  try {
    for (const name of ['chat', 'message', 'file', 'agentStep', 'projectMemory']) h.prisma[name] = db[name];
    h.prisma.$transaction = db.$transaction.bind(db);
    h.prisma.$queryRawUnsafe = db.$queryRawUnsafe.bind(db);
    const account = h.prisma.user.findUnique;
    const fields = new Set(['id', 'name', 'settings', 'locale', 'preferredTone', 'customInstructions']);
    h.prisma.user.findUnique = query => query.select && Object.keys(query.select).every(k => fields.has(k))
      ? db.user.findUnique(query) : account(query);

    const memory = load('./src/services/project-memory');
    const extract = memory.extractAndSave;
    const normalRead = h.control.read;
    const normalReply = h.control.reply;
    const setMemory = enabled => sql.query("UPDATE users SET settings = $1 WHERE id = 'owner'",
      [{ capabilities: { memories: enabled } }]);
    let extractions = 0;
    const jobs = [];
    let scenario;
    const changes = [];
    t.mock.method(memory, 'extractAndSave', args => {
      const pending = extract(args, { chat: { completions: { create: async () => {
        extractions++;
        if (scenario === 'edit') {
          const changed = await sql.query('UPDATE messages SET content = $2 WHERE id = $1',
            [args.userMessageId, 'Pregunta corregida']);
          changes.push([scenario, changed.rowCount]);
        }
        if (scenario === 'delete') {
          const deleted = await sql.query('DELETE FROM messages WHERE id = $1', [args.assistantMessageId]);
          changes.push([scenario, deleted.rowCount]);
        }
        const content = JSON.stringify({ facts: ['Recuerdo de prueba ' + scenario] });
        return { choices: [{ message: { content } }] };
      } } } });
      jobs.push(pending);
      return pending;
    });
    h.control.read = async url => {
      if (scenario === 'web-off') await setMemory(false);
      if (scenario === 'move') await sql.query(`UPDATE chats SET "projectId" = 'q' WHERE id = 'chat-1'`);
      return normalRead(url);
    };
    h.control.reply = async args => {
      if (scenario === 'revoke') await setMemory(false);
      return normalReply(args);
    };
    const snapshot = async () => {
      const { rows: [messages] } = await sql.query(`SELECT
          COUNT(*) FILTER (WHERE role = 'USER')::int AS questions,
          COUNT(*) FILTER (WHERE role = 'ASSISTANT')::int AS answers
        FROM messages WHERE "chatId" = 'chat-1'`);
      const { rows: saved } = await sql.query(`SELECT "projectId", "sourceChatId", fact
        FROM project_memories WHERE "sourceChatId" IS NOT NULL ORDER BY id`);
      return { ...messages, saved, generations: h.generations.length, reads: h.reads.length, extractions };
    };
    const cases = [
      ['off', 'disabled profile retains instructions and attachments'],
      ['on', 'the next turn can see and store facts after re-enabling'],
      ['replay', 'an acknowledged request cannot repeat the turn or extraction'],
      ['revoke', 'revocation while answering prevents a second model call'],
      ['edit', 'editing the question during extraction discards the proposal'],
      ['delete', 'deleting the answer during extraction discards the proposal'],
      ['web-off', 'revocation while reading a page omits memory before dispatch'],
      ['move', 'moving the chat during a read stops dispatch without new messages'],
    ];
    const learned = [{ projectId: 'p', sourceChatId: 'chat-1', fact: 'Recuerdo de prueba on' }];
    for (const [label, title] of cases) {
      await t.test(title, async () => {
        scenario = label;
        await setMemory(label !== 'off');
        const web = label === 'web-off' || label === 'move';
        const key = label === 'replay' ? 'on' : label;
        const body = turn('pg-memory-' + key, web ? {} : {
          prompt: 'Explica la conclusión anterior.', disableWebSearch: true, webSearchMode: 'auto',
        });
        const before = await snapshot();
        const response = await h.generate(body);
        const output = await response.text();
        await new Promise(resolve => setImmediate(resolve));
        await Promise.all(jobs);
        const after = await snapshot();
        assert.equal(response.status, 200);
        if (label === 'move') {
          assert.match(output, /memory_context_changed/);
          assert.deepEqual(after, { ...before, reads: before.reads + 1 });
          return;
        }
        assert.match(output, /\[DONE\]/);
        if (label === 'replay') {
          assert.deepEqual(after, before);
          return;
        }
        assert.deepEqual(after, {
          questions: before.questions + 1,
          answers: before.answers + Number(label !== 'delete'),
          generations: before.generations + 1,
          reads: before.reads + Number(web),
          extractions: before.extractions + Number(['on', 'edit', 'delete'].includes(label)),
          saved: label === 'off' ? [] : learned,
        });
        const { context } = h.generations.at(-1);
        assert.equal(context.includes('Usar orden alfabético'), label !== 'off' && label !== 'web-off');
        assert.match(context, /Estilo de ejemplo/);
        assert.match(context, /ejemplo\.txt/);
        assert.match(context, /Hoja de ejemplo/);
        assert.doesNotMatch(context, /otro\.txt|Otra cuenta|Otro proyecto/);
      });
    }
    assert.deepEqual(changes, [['edit', 1], ['delete', 1]]);
    assert.deepEqual(h.unexpected, []);
  } finally {
    await h.close();
  }
});
