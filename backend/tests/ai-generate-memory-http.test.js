'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateHttpApp, turn, fixtureAnswer } = require('./helpers/generate-http-app');
const tick = () => new Promise(resolve => setImmediate(resolve));

// Real loopback HTTP, SSE and DELETE handlers. Provider, auth session,
// Prisma and optional extractors are controlled by this test.
test('erasing during generation cancels old extraction and indexing, a new turn learns once', { timeout: 20000 }, async t => {
  const h = await generateHttpApp();
  const answer = Promise.withResolvers();
  const extraction = Promise.withResolvers();
  const started = Promise.withResolvers();
  t.after(async () => {
    answer.resolve();
    extraction.resolve([]);
    await h.close();
    assert.deepEqual(h.unexpected, []);
  });
  // The document fixture's transaction double models messages only.
  // Give the vault a dedicated transaction double with userMemory + settings.
  h.vault.setDeps({ prisma: require('./helpers/fake-memory-prisma').createFakePrisma() });
  h.app.use('/api/memory', require('../src/routes/memory'));
  const llm = require('../src/services/memory-llm-extract');
  const cross = require('../src/services/cross-chat-retrieval');
  const active = require('../src/services/active-memory');
  const schedules = [];
  const indexed = [];
  const facts = [];
  t.mock.method(llm, 'available', () => true);
  let extracts = 0;
  t.mock.method(llm, 'extractFacts', () => ++extracts === 1 ? extraction.promise :
    Promise.resolve([{ fact: 'Preferencia nueva', confidence: 0.93 }]));
  t.mock.method(active, 'createMemoryEntry', (uid, content) => { facts.push({ uid, content }); });
  t.mock.method(require('../src/services/long-term-memory'), 'extractFactsAsync', x => schedules.push(['facts', x.userId]));
  t.mock.method(require('../src/services/personal-lexicon'), 'extractTermsAsync', x => schedules.push(['lexicon', x.userId]));
  t.mock.method(cross, 'isEnabled', () => true);
  t.mock.method(cross, 'recallSimilarTurns', async () => []);
  t.mock.method(cross, 'indexTurn', async ({ userId, replyId, role }) => {
    indexed.push({ userId, role, replyId, alreadySaved: h.db.rows.some(row => row.id === replyId) });
  });
  assert.ok((await h.vault.write('owner', { text: 'Prefiero incluir Nimbo.' })).ok);
  assert.ok((await h.vault.write('other', { text: 'Prefiero incluir Brisa.' })).ok);
  h.control.reply = async ({ send }) => {
    started.resolve();
    await answer.promise;
    send(fixtureAnswer);
    return fixtureAnswer;
  };
  const oldResponse = h.generate(turn('before-erase'));
  await started.promise;
  assert.ok(h.generations[0].context.includes('Nimbo'));
  const cleared = await h.api('/api/memory?userId=other', { method: 'DELETE', signal: AbortSignal.timeout(3000) });
  const body = await cleared.json();
  assert.equal(cleared.status, 200, JSON.stringify(body));
  assert.equal((await h.vault.list('owner')).length, 0);
  assert.equal((await h.vault.list('other')).length, 1);
  extraction.resolve([{ fact: 'Preferencia de prueba demorada', confidence: 0.93 }]);
  answer.resolve();
  assert.match(await (await oldResponse).text(), /\[DONE\]/);
  await tick();
  assert.equal(h.db.rows.length, 2);
  assert.deepEqual({ facts, schedules, indexed }, { facts: [], schedules: [], indexed: [] });
  h.db.chats.add('chat-2');
  const fresh = turn('after-erase', { chatId: 'chat-2' });
  const output = await h.generate(fresh);
  assert.match(await output.text(), /\[DONE\]/);
  await tick();
  await tick();
  assert.equal(h.generations.length, 2);
  assert.ok(!h.generations[1].context.includes('Nimbo'));
  assert.ok(!h.generations[1].context.includes('Brisa'));
  assert.deepEqual(schedules, [['facts', 'owner'], ['lexicon', 'owner']]);
  assert.deepEqual(indexed, [{ userId: 'owner', role: 'user', replyId: h.db.rows.at(-1).id, alreadySaved: true }]);
  assert.deepEqual(facts, [{ uid: 'owner', content: 'Preferencia nueva' }]);
  const replay = await h.generate(fresh);
  await replay.text();
  await tick();
  assert.equal(h.generations.length, 2);
  assert.equal(indexed.length, 1);
  assert.equal(facts.length, 1);
  assert.equal(extracts, 2);
});
