'use strict';

// Real HTTP handlers and Prisma settings updates against a throwaway
// PostgreSQL cluster. Keep identity, messages, vault and inference local
// and synthetic. A different connection observes every committed change.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createRequire } = require('node:module');
const path = require('node:path');
const { postgres, load } = require('./private-store.cjs');
const { seedConversation } = require('./agent-trace-tables.cjs');

test('the stored personal memory setting survives interleaved settings requests', { timeout: 90_000 }, async t => {
  const pg = await postgres(t);
  const { sql, db } = await pg(t, 'preference_cases');
  await seedConversation(sql);
  await sql.query(`ALTER TABLE users ADD COLUMN settings jsonb,
    ADD COLUMN locale text, ADD COLUMN "preferredTone" text, ADD COLUMN "customInstructions" text,
    ADD COLUMN name text NOT NULL DEFAULT 'Ensayo', ADD COLUMN avatar text,
    ADD COLUMN plan text NOT NULL DEFAULT 'ENTERPRISE', ADD COLUMN "updatedAt" timestamp DEFAULT now();
    UPDATE users SET settings = '{"capabilities":{"memories":true}}' WHERE id = 'other';`);

  // Both the Prisma null sentinels and the client must come from the same
  // generated runtime, including for the optional local JS compiler.
  if (process.env.SIRA_QA_PRISMA_DIR) {
    const compiler = createRequire(path.join(process.env.SIRA_QA_PRISMA_DIR, 'package.json'));
    const file = load.resolve('@prisma/client');
    const original = require.cache[file];
    require.cache[file] = { id: file, filename: file, loaded: true, exports: compiler('@prisma/client') };
    t.after(() => {
      if (original) require.cache[file] = original;
      else delete require.cache[file];
    });
  }
  const { generateHttpApp, turn } = load('./tests/helpers/generate-http-app');
  const h = await generateHttpApp(() => {}, { traceDatabase: db });
  t.after(async () => { await h.close(); assert.deepEqual(h.unexpected, []); });
  h.app.use('/api/users', load('./src/routes/users'));
  h.vault.setDeps({ prisma: load('./tests/helpers/fake-memory-prisma').createFakePrisma() });
  assert.ok((await h.vault.write('owner', { text: 'Prefiero incluir Nimbo.' })).ok);
  assert.ok((await h.vault.write('other', { text: 'Prefiero incluir Brisa.' })).ok);
  const find = h.prisma.user.findUnique;
  const fields = new Set(['id', 'settings', 'locale', 'preferredTone', 'customInstructions', 'name', 'avatar', 'plan']);
  let hold = null;
  h.prisma.user.findUnique = async query => {
    const selected = Object.keys(query.select || {});
    if (selected.length && selected.every(key => fields.has(key))) return db.user.findUnique(query);
    const user = await find(query);
    if (!user) return null;
    const current = await db.user.findUnique({ where: query.where, select: { settings: true } });
    return { ...user, settings: current.settings };
  };
  const writes = [];
  h.prisma.user.update = async query => {
    if (hold) {
      const blocked = hold;
      hold = null;
      blocked.started.resolve();
      await blocked.finish.promise;
    }
    try {
      const updated = await db.user.update(query);
      writes.push('ok');
      return updated;
    } catch (error) { writes.push(error.code); throw error; }
  };
  const inspect = async id => (await sql.query(
    'SELECT id, settings, locale, xmin::text AS revision FROM users WHERE id = $1', [id || 'owner'])).rows[0];
  const peer = await inspect('other');
  const get = async () => {
    const response = await h.api('/api/users/settings', { headers: { 'X-Memory-Account': 'owner' } });
    assert.equal(response.status, 200);
    return (await response.json()).settings;
  };
  const save = (patch, method = 'PUT', account = 'owner') => h.api('/api/users/' + (method === 'PUT' ? 'settings' : 'me/settings'), {
    method, headers: { 'Content-Type': 'application/json', 'X-Memory-Account': account },
    body: JSON.stringify(patch),
  });
  const toggle = memories => ({ capabilities: { memories } });
  const generate = async (key, expected) => {
    const chatId = 'chat-' + key;
    h.db.chats.add(chatId);
    const response = await h.generate(turn(key, { chatId }));
    assert.equal(response.status, 200);
    assert.match(await response.text(), /\[DONE\]/);
    const generation = h.generations.find(record => record.chatId === chatId);
    assert.ok(generation);
    assert.equal(generation.context.includes('Nimbo'), expected);
    assert.ok(!generation.context.includes('Brisa'));
  };

  await t.test('SQL NULL, JSON null and a legacy profile can all opt out and back in', async () => {
    for (const literal of ['NULL', "'null'::jsonb", "'{}'::jsonb"]) {
      await sql.query('UPDATE users SET settings = ' + literal + " WHERE id = 'owner'");
      assert.equal((await save(toggle(false))).status, 200);
      assert.equal((await get()).capabilities.memories, false);
      assert.equal((await inspect()).settings.capabilities.memories, false);
      assert.equal((await save(toggle(true))).status, 200);
      assert.equal((await get()).capabilities.memories, true);
    }
    await generate('enabled', true);
    assert.equal((await save(toggle(false))).status, 200);
    await generate('disabled', false);
    await generate('disabled-2', false);
    assert.equal((await save(toggle(true))).status, 200);
    await generate('enabled-again', true);
  });

  for (const [method, patch, conflict] of [
    ['PUT', { locale: 'es' }, false],
    ['PATCH', { notifications: { invitations: false } }, false],
    ['PUT', toggle(true), true],
  ]) {
    await t.test('a delayed ' + method + ' ' + Object.keys(patch)[0] + ' cannot turn memory back on', async () => {
      await sql.query('UPDATE users SET settings = $1, locale = NULL WHERE id = $2', [toggle(true), 'owner']);
      writes.length = 0;
      const gate = { started: Promise.withResolvers(), finish: Promise.withResolvers() };
      hold = gate;
      const slow = save(patch, method);
      let afterOptOut;
      try {
        await Promise.race([gate.started.promise, slow.then(res => assert.fail('write was not exercised: ' + res.status))]);
        const faster = await save(toggle(false));
        assert.equal(faster.status, 200);
        afterOptOut = await inspect();
        assert.equal(afterOptOut.settings.capabilities.memories, false);
      } finally { gate.finish.resolve(); }
      const delayed = await slow;
      const result = await inspect();
      assert.equal(result.settings.capabilities.memories, false);
      assert.equal((await get()).capabilities.memories, false);
      if (conflict) {
        assert.equal(delayed.status, 409);
        assert.deepEqual(await delayed.json(), { error: 'settings_changed' });
        assert.deepEqual(result, afterOptOut);
        assert.deepEqual(writes, ['ok', 'P2025']);
      } else {
        assert.equal(delayed.status, 200);
        assert.deepEqual(writes, ['ok', 'P2025', 'ok']);
        if (method === 'PATCH') assert.equal(result.settings.notifications.invitations, false);
        else assert.equal(result.locale, 'es');
      }
      await generate('delayed-' + Object.keys(patch)[0], false);
    });
  }

  await t.test('a stale account hint and invalid values never write', async () => {
    const before = await inspect();
    writes.length = 0;
    assert.equal((await save(toggle(true), 'PUT', 'other')).status, 409);
    assert.equal((await save(toggle('false'))).status, 400);
    assert.deepEqual(writes, []);
    assert.deepEqual(await inspect(), before);
    assert.deepEqual(await inspect('other'), peer);
  });
});
