'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { taskMemoryPolicy } = require('../src/services/agents/task-memory');

function seed() {
  const states = new Map([['one', true], ['two', false], ['legacy', undefined]]);
  let available = true;
  const reads = [];
  const uses = [];
  const memory = {
    name: 'memory_recall',
    async execute({ query }, { userId }) { uses.push([query, userId]); return { ok: true }; },
  };
  const facts = { name: 'memory_write', execute: memory.execute };
  const history = { name: 'chat_history_search', execute: memory.execute };
  const search = { name: 'web_search' };
  const connector = { name: 'connector_search' };
  const tools = [memory, search, history, facts, connector];
  const db = { user: { async findUnique({ where, select }) {
    assert.deepEqual(select, { settings: true });
    reads.push(where.id);
    if (!available) throw Error('private storage error');
    if (!states.has(where.id)) return null;
    return { settings: { capabilities: { memories: states.get(where.id) } } };
  } } };
  return { states, uses, reads, tools, db, memory, permitted: [search, connector], offline() { available = false; } };
}

async function checkDisabled(policy, names) {
  assert.deepEqual(policy.tools, names);
  const { memoryStore, persistMemory } = await policy.runnerOptions();
  assert.equal(persistMemory, false);
  assert.deepEqual(await memoryStore.recall('example'), []);
  assert.deepEqual(await memoryStore.persist({}), { stored: 0 });
}

test('queued task policy reads the live account and never grants a disabled or missing profile', async () => {
  const f = seed();
  for (const userId of ['two', 'missing']) {
    const policy = await taskMemoryPolicy(f.db, { userId, disableMemory: false }, f.tools);
    await checkDisabled(policy, f.permitted);
  }
  await checkDisabled(await taskMemoryPolicy(f.db, { userId: 'one', disableMemory: true }, f.tools), f.permitted);
  assert.deepEqual(f.reads, ['two', 'missing']);
  f.offline();
  await checkDisabled(await taskMemoryPolicy(f.db, { userId: 'one' }, f.tools), f.permitted);
  assert.deepEqual(f.uses, []);
});

test('a pending recall cannot cross accounts or use a permission revoked during the turn', async () => {
  const f = seed();
  const allowed = await taskMemoryPolicy(f.db, { userId: 'one' }, f.tools);
  const runner = await allowed.runnerOptions();
  assert.equal(typeof runner.memoryStore.recall, 'function');
  assert.notEqual(runner.persistMemory, false);
  const recall = allowed.tools.find(tool => tool.name === 'memory_recall');
  assert.deepEqual(await recall.execute({ query: 'azul' }, { userId: 'one' }), { ok: true });
  assert.deepEqual(await recall.execute({ query: 'otro' }, { userId: 'two' }), { ok: false, error: 'memory_disabled' });
  f.states.set('one', false);
  assert.deepEqual(await runner.memoryStore.recall({ userId: 'one', query: 'azul' }), []);
  assert.deepEqual(await runner.memoryStore.persist({ userId: 'one' }), { stored: 0 });
  for (const tool of allowed.tools.filter(tool => !f.permitted.includes(tool))) {
    assert.deepEqual(await tool.execute({ query: 'no utilizar' }, { userId: 'one' }), { ok: false, error: 'memory_disabled' });
  }
  assert.equal((await allowed.runnerOptions()).persistMemory, false);
  const disabled = await taskMemoryPolicy(f.db, { userId: 'one' }, f.tools);
  f.states.set('one', true);
  await checkDisabled(disabled, f.permitted);
  const fresh = await taskMemoryPolicy(f.db, { userId: 'one' }, f.tools);
  assert.equal(typeof (await fresh.runnerOptions()).memoryStore.recall, 'function');
  assert.equal(fresh.tools.length, f.tools.length);
  f.offline();
  assert.deepEqual(await recall.execute({ query: 'fallo' }, { userId: 'one' }), { ok: false, error: 'memory_disabled' });
  assert.deepEqual(f.uses, [['azul', 'one']]);
});

test('independent toolsets keep the original account binding during concurrent tasks', async () => {
  const f = seed();
  const [legacy, enabled, disabled] = await Promise.all(['legacy', 'one', 'two'].map(userId =>
    taskMemoryPolicy(f.db, { userId }, f.tools)));
  await checkDisabled(disabled, f.permitted);
  assert.equal(typeof (await legacy.runnerOptions()).memoryStore.persist, 'function');
  const lookup = (policy, userId) => policy.tools[0].execute({ query: userId }, { userId });
  await Promise.all([lookup(legacy, 'legacy'), lookup(enabled, 'one')]);
  assert.deepEqual(f.uses.sort(), [['legacy', 'legacy'], ['one', 'one']]);
});
