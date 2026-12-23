'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');
const { generateHttpApp, turn, fixtureAnswer } = require('./helpers/generate-http-app');
const { createFakePrisma } = require('./helpers/fake-memory-prisma');
const {
  automaticMemoryAllowed, readAutomaticMemory, runnerMemoryOptions, withoutMemoryTools,
  memoryWriteCheck, guardMemoryTools,
} = require('../src/services/memory/automatic');

const tick = () => new Promise(resolve => setImmediate(resolve));

test('automatic memory needs a profile, accepts old accounts and cannot be granted by the request', async () => {
  assert.equal(automaticMemoryAllowed(null), false);
  assert.equal(automaticMemoryAllowed({ settings: null }), true);
  assert.equal(automaticMemoryAllowed({}), true);
  const user = { settings: { capabilities: { memories: false } } };
  assert.equal(automaticMemoryAllowed(user, { disableMemory: false }), false);
  assert.equal(automaticMemoryAllowed({ settings: { capabilities: { memories: 'false' } } }), false);
  assert.equal(automaticMemoryAllowed({}, { disableMemory: true }), false);
  const calls = [];
  const db = { user: { findUnique: async query => { calls.push(query); return user; } } };
  assert.equal(await readAutomaticMemory(db, 'one'), false);
  user.settings.capabilities.memories = true;
  assert.equal(await readAutomaticMemory(db, 'one'), true);
  assert.equal(await readAutomaticMemory(db, 'one', { disableMemory: true }), false);
  assert.equal(await readAutomaticMemory(db, null), false);
  assert.deepEqual(calls, Array(2).fill({ where: { id: 'one' }, select: { settings: true } }));
  db.user.findUnique = async () => { throw new Error('offline'); };
  assert.equal(await readAutomaticMemory(db, 'one'), false);
});

test('disabled memory removes personal tools and runner recall without hiding project or connector tools', async () => {
  const other = ['web_search', 'connector_search', 'workspace_memory'];
  const names = [...other, 'memory_search', 'memory_recall', 'memory_read_topic', 'memory_write', 'memory_forget', 'chat_history_search'];
  assert.deepEqual(withoutMemoryTools(names.map(name => ({ name }))).map(t => t.name), other);
  const off = runnerMemoryOptions(false);
  assert.equal(off.persistMemory, false);
  assert.deepEqual(await off.memoryStore.recall({ userId: 'one' }), []);
  assert.deepEqual(await off.memoryStore.persist({ userId: 'one' }), { stored: 0 });
  assert.deepEqual(runnerMemoryOptions(true), {});
});

// Real Express settings, memory and generation handlers over loopback.
// Only the session, database, provider and optional extractors are synthetic.
test('account opt-out stops ongoing extraction, new turns and indexing but keeps manual memory intact', { timeout: 30000 }, async t => {
  const h = await generateHttpApp();
  const answer = Promise.withResolvers();
  const started = Promise.withResolvers();
  const extraction = Promise.withResolvers();
  t.after(async () => {
    answer.resolve();
    extraction.resolve([]);
    await h.close();
    assert.deepEqual(h.unexpected, []);
  });
  h.app.use('/api/users', require('../src/routes/users'));
  h.app.use('/api/memory', require('../src/routes/memory'));
  h.vault.setDeps({ prisma: createFakePrisma() });
  const find = h.prisma.user.findUnique;
  let settings = {};
  let fail = false;
  let pauseRead;
  h.prisma.user.findUnique = async query => {
    const user = await find(query);
    if (fail && query.select?.settings && query.select?.preferredTone) throw new Error('test_profile_unavailable');
    const snapshot = structuredClone(settings);
    if (pauseRead && query.select?.settings) {
      const wait = pauseRead;
      pauseRead = null;
      wait.started.resolve();
      await wait.release.promise;
    }
    return user && { ...user, settings: snapshot };
  };
  h.prisma.user.update = async ({ where, data }) => {
    assert.equal(where.id, 'owner');
    if (where.settings && !isDeepStrictEqual(settings, where.settings.equals)) {
      throw Object.assign(new Error('stale'), { code: 'P2025' });
    }
    settings = data.settings;
    return { settings };
  };
  const save = (memories, account = 'owner') => h.api('/api/users/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-Memory-Account': account },
    body: JSON.stringify({ capabilities: { memories } }),
  });
  const effects = [];
  let pendingFacts = extraction.promise;
  const cross = require('../src/services/cross-chat-retrieval');
  const llm = require('../src/services/memory-llm-extract');
  const active = require('../src/services/active-memory');
  t.mock.method(require('../src/services/long-term-memory'), 'extractFactsAsync', () => effects.push('facts'));
  t.mock.method(require('../src/services/personal-lexicon'), 'extractTermsAsync', () => effects.push('lexicon'));
  t.mock.method(cross, 'isEnabled', () => true);
  t.mock.method(cross, 'recallSimilarTurns', async () => []);
  t.mock.method(cross, 'indexTurn', async () => effects.push('index'));
  t.mock.method(llm, 'available', () => true);
  t.mock.method(llm, 'extractFacts', async () => {
    effects.push('llm');
    return pendingFacts;
  });
  t.mock.method(active, 'createMemoryEntry', () => { effects.push('active'); return { id: 'learned' }; });
  assert.ok((await h.vault.write('owner', { text: 'Prefiero incluir Nimbo.' })).ok);
  assert.ok((await h.vault.write('other', { text: 'Prefiero incluir Brisa.' })).ok);
  h.control.reply = async ({ send }) => {
    started.resolve();
    await answer.promise;
    send(fixtureAnswer);
    return fixtureAnswer;
  };
  const old = h.generate(turn('legacy'));
  await started.promise;
  await tick();
  assert.ok(h.generations[0].context.includes('Nimbo'));
  assert.deepEqual(effects.splice(0), ['llm']);
  const off = await save(false);
  assert.equal(off.status, 200);
  assert.equal((await off.json()).settings.capabilities.memories, false);
  assert.match(off.headers.get('cache-control'), /no-store/);
  extraction.resolve([{ fact: 'Prueba demorada', confidence: 0.93 }]);
  answer.resolve();
  assert.match(await (await old).text(), /\[DONE\]/);
  await tick();
  await tick();
  assert.deepEqual(effects, []);

  assert.equal((await save(true, 'other')).status, 409);
  assert.equal((await h.api('/api/users/settings', { headers: { 'X-Memory-Account': 'other' } })).status, 409);
  assert.equal((await save('false')).status, 400);
  const manual = await (await h.api('/api/memory')).json();
  assert.deepEqual(manual.entries.map(x => x.text), ['Prefiero incluir Nimbo.']);
  const complete = async (key, fields = {}) => {
    h.db.chats.add('chat-' + key);
    const response = await h.generate(turn(key, { chatId: 'chat-' + key, ...fields }));
    const stream = await response.text();
    assert.match(stream, /\[DONE\]/);
    await tick();
    await tick();
    return { stream, context: h.generations.at(-1).context };
  };
  const disabled = await complete('disabled', { disableMemory: false, capabilities: { memories: true } });
  assert.doesNotMatch(disabled.context, /Nimbo|Brisa/);
  assert.doesNotMatch(disabled.stream, /Nimbo|Brisa|Consultando tu memoria/);
  assert.deepEqual(effects, []);
  assert.equal((await save(true)).status, 200);
  const pending = await complete('local-opt-out', { disableMemory: true });
  assert.doesNotMatch(pending.context, /Nimbo|Brisa/);
  assert.deepEqual(effects, []);
  fail = true;
  h.db.chats.add('chat-failed');
  const failure = await h.generate(turn('failed', { chatId: 'chat-failed' }));
  assert.doesNotMatch(await failure.text(), /Nimbo|Brisa|test_profile_unavailable/);
  assert.equal(h.generations.length, 3);
  assert.deepEqual(effects, []);
  fail = false;
  const enabled = await complete('enabled');
  assert.match(enabled.context, /Nimbo/);
  assert.doesNotMatch(enabled.context, /Brisa/);
  assert.equal(h.generations.length, 4);
  assert.deepEqual(effects.sort(), ['active', 'facts', 'index', 'lexicon', 'llm']);
  effects.length = 0;
  const delayed = Promise.withResolvers();
  pendingFacts = delayed.promise;
  await complete('caller-on-first-node');
  // Simulate another replica by changing only the settings row, without
  // touching this process's erasure leases.
  settings = { capabilities: { memories: false } };
  delayed.resolve([{ fact: 'No archivar la respuesta tardía', confidence: 0.93 }]);
  await tick();
  assert.deepEqual(effects.sort(), ['facts', 'index', 'lexicon', 'llm']);

  for (const [method, endpoint, patch, expected] of [
    ['PUT', '/api/users/settings', { capabilities: { webSearch: false } }, 200],
    ['PATCH', '/api/users/me/settings', { notifications: { invitations: false } }, 200],
    ['PUT', '/api/users/settings', { capabilities: { memories: true } }, 409],
  ]) {
    assert.equal((await save(true)).status, 200);
    const pending = { started: Promise.withResolvers(), release: Promise.withResolvers() };
    pauseRead = pending;
    const stale = h.api(endpoint, {
      method, headers: { 'Content-Type': 'application/json', 'X-Memory-Account': 'owner' },
      body: JSON.stringify(patch),
    });
    await pending.started.promise;
    const disabled = await save(false);
    pending.release.resolve();
    assert.equal(disabled.status, 200);
    const result = await stale;
    assert.equal(result.status, expected);
    if (expected === 409) assert.deepEqual(await result.json(), { error: 'settings_changed' });
    assert.equal(settings.capabilities.memories, false);
  }
  assert.equal(settings.capabilities.webSearch, false);
  assert.equal(settings.notifications.invitations, false);

  settings = { capabilities: { memories: true }, inferred: { domain: 'NimboPerfil', confidence: 0.93 } };
  t.mock.method(require('../src/services/personal-lexicon'), 'lookupTerms',
    async () => [{ term: 'NimboLex', definition: 'Valor de prueba' }]);
  t.mock.method(require('../src/services/learned-preferences'), 'buildLearnedPreferencesBlock', () => 'NimboAprendido');
  assert.ok((await h.vault.write('owner', { text: 'NimboIndice' })).ok);
  let revokeDuringRead = false;
  let skipReceipt = false;
  let receipt;
  const buildIndex = h.vault.buildIndexBlock;
  t.mock.method(h.vault, 'buildIndexBlock', async (userId, options) => {
    // The normal path must populate the real revision receipt. Removing
    // only that callback exercises the fail-closed path after web I/O.
    const block = await buildIndex(userId, skipReceipt ? {} : options);
    if (revokeDuringRead) receipt = (await save(false)).status;
    return block;
  });
  const original = await complete('context-active');
  for (const marker of ['NimboLex', 'NimboAprendido', 'nimboperfil', 'NimboIndice']) {
    assert.ok(original.context.includes(marker), marker);
  }
  skipReceipt = true;
  const unverifiable = await complete('context-no-receipt');
  assert.doesNotMatch(unverifiable.context, /nimbo|brisa/i);
  skipReceipt = false;
  revokeDuringRead = true;
  const withdrawn = await complete('context-disabled-during-read');
  assert.equal(receipt, 200);
  assert.doesNotMatch(withdrawn.context, /nimbo/i);
});

test('the agentic loop with a scripted provider offers memory only when allowed', async () => {
  const { PassThrough } = require('node:stream');
  const { runAgenticChat } = require('../src/services/agentic-chat-stream');
  for (const disableMemory of [true, false]) {
    const res = new PassThrough();
    res.resume();
    res.flushHeaders = () => {};
    res.setHeader = () => {};
    const calls = [];
    const tools = [];
    const openai = { chat: { completions: { create: async args => {
      calls.push(args);
      const name = !disableMemory && calls.length === 1 ? 'memory_recall' : 'finalize';
      const input = name === 'finalize' ? { answer: 'Listo, respuesta ficticia.' } : { query: 'simulada' };
      return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{
        id: 'call-' + calls.length, type: 'function', function: { name, arguments: JSON.stringify(input) },
      }] } }] };
    } } } };
    const names = ['memory_search', 'memory_write', 'memory_recall', 'chat_history_search', 'connector_search'];
    const toolsOverride = names.map(name => ({
      name, description: name, parameters: { type: 'object', properties: {} },
      execute: async (_, context) => { tools.push([name, context.userId]); return { ok: true }; },
    }));
    const result = await runAgenticChat({
      openai, model: 'gpt-4o-mini', userQuery: 'Dame un saludo corto', history: [], res, maxSteps: 3, toolsOverride,
      toolContext: { userId: 'owner', chatId: 'chat-1', disableMemory, mayUseMemory: async () => !disableMemory },
    });
    assert.equal(result.stoppedReason, 'finalized');
    const advertised = calls[0].tools.map(t => t.function.name);
    assert.deepEqual(names.filter(name => advertised.includes(name)), disableMemory ? ['connector_search'] : names);
    assert.equal(calls[0].messages.some(m => String(m.content).includes('memory_recall')), !disableMemory);
    assert.deepEqual(tools, disableMemory ? [] : [['memory_recall', 'owner']]);
  }
});

test('settings writes do not retry ambiguous errors, or more than once after a proven stale snapshot', async () => {
  const { updateSettings } = require('../src/services/memory/settings-write');
  for (const [code, expected, writes] of [['lost_receipt', 'lost_receipt', 1], ['P2025', 'settings_changed', 2]]) {
    let attempts = 0;
    const user = {
      findUnique: async () => ({ settings: { capabilities: { memories: false }, locale: attempts ? 'fr' : 'es' } }),
      update: async () => { attempts++; throw Object.assign(new Error(code), { code }); },
    };
    await assert.rejects(updateSettings({ user }, 'owner', {
      patch: { display: 'compact' }, merge: (before, patch) => ({ ...before, ...patch }),
    }), { code: expected });
    assert.equal(attempts, writes);
  }
});

test('pending personal reads, document recall and storage recheck the account without caching grants', async t => {
  const agent = require('../src/services/agent-runner/memory');
  const owner = { userId: 'owner' };
  const denied = { ok: false, error: 'memory_disabled' };
  let enabled = true;
  const reads = [];
  const allowed = memoryWriteCheck({ user: { findUnique: async ({ where }) => {
    reads.push(where.id);
    return { settings: { capabilities: { memories: enabled } } };
  } } }, owner.userId);
  await Promise.all([allowed(), allowed()]);
  assert.deepEqual(reads, ['owner']);
  const calls = [];
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  t.mock.method(agent, 'createDefaultMemoryStore', () => ({
    recall: async () => { calls.push('recall'); started.resolve(); await finish.promise; return [{ text: 'Privado' }]; },
    persist: async () => { calls.push('persist'); return { stored: 1 }; },
  }));
  const { memoryStore } = runnerMemoryOptions(true, allowed);
  assert.deepEqual(await memoryStore.recall({ userId: 'other' }), []);
  assert.deepEqual(await memoryStore.persist({ userId: 'other' }), { stored: 0 });
  assert.deepEqual(await memoryStore.persist({}), { stored: 0 });
  assert.deepEqual(calls, []);
  const [search, write] = guardMemoryTools([
    { name: 'memory_search', execute: async () => { calls.push('search'); await finish.promise; return { ok: true }; } },
    { name: 'memory_write', execute: async () => { calls.push('write'); enabled = false; return { ok: true }; } },
  ], owner.userId, allowed);
  assert.deepEqual(await search.execute({}, { userId: 'other' }), denied);
  assert.deepEqual(await write.execute({}), denied);
  const lookup = search.execute({}, owner);
  const recall = memoryStore.recall(owner);
  await started.promise;
  enabled = false;
  finish.resolve();
  assert.deepEqual(await lookup, denied);
  assert.deepEqual(await recall, []);
  assert.deepEqual(await memoryStore.recall(owner), []);
  assert.deepEqual(await memoryStore.persist(owner), { stored: 0 });
  assert.deepEqual(await write.execute({}, owner), denied);
  assert.deepEqual(calls, ['search', 'recall']);
  enabled = true;
  assert.deepEqual(await memoryStore.persist(owner), { stored: 1 });
  assert.deepEqual(await write.execute({}, owner), { ok: true });
  assert.deepEqual(calls, ['search', 'recall', 'persist', 'write']);
});

test('slow facts, lexicon, inference and embeddings recheck persisted settings before writing', async t => {
  const ltm = require('../src/services/long-term-memory');
  const lexicon = require('../src/services/personal-lexicon');
  const cross = require('../src/services/cross-chat-retrieval');
  const profile = require('../src/services/user-profile-inference');
  const writes = [];
  t.mock.method(require('../src/services/memory/vault'), 'recordFacts', async () => {
    writes.push('facts');
    return { accepted: [] };
  });
  t.mock.method(require('../src/services/rag-service'), 'ingest', async () => { writes.push('lexicon'); });
  for (const outcome of [false, 'offline', true]) {
    const userId = 'owner-' + outcome;
    let enabled = true;
    const prismaClient = {
      user: {
        findUnique: async () => {
          if (enabled === 'offline') throw new Error('offline');
          return { settings: { capabilities: { memories: enabled } } };
        },
        update: async ({ where }) => {
          assert.deepEqual(where, { id: userId, settings: { equals: { capabilities: { memories: true } } } });
          writes.push('profile');
        },
      },
      $executeRawUnsafe: async () => { writes.push('index'); },
      $transaction: async operation => operation(prismaClient),
      $queryRawUnsafe: async (sql, owner) => {
        assert.match(sql, /FROM users WHERE id = \$1 FOR SHARE/);
        return [{ id: owner, settings: { capabilities: { memories: enabled } } }];
      },
    };
    const mayPersistMemory = memoryWriteCheck(prismaClient, userId);
    const release = Promise.withResolvers();
    let started = 0;
    const openai = { chat: { completions: { create: async () => {
      started++;
      await release.promise;
      return { choices: [{ message: { content: JSON.stringify({
        facts: [{ fact: 'Preferencia de prueba', confidence: 0.99 }],
        terms: [{ term: 'Luz', definition: 'Nombre sintético' }],
      }) } }] };
    } } } };
    const userMessage = 'Guarda una preferencia ficticia para el ejercicio.';
    const options = { openai, userId, userMessage, assistantMessage: 'Listo', mayPersistMemory };
    ltm.extractFactsAsync(options);
    lexicon.extractTermsAsync(options);
    const index = cross.indexTurn({ userId, chatId: 'one', role: 'user', content: userMessage,
      embedder: async () => { started++; await release.promise; return [[0.2, 0.7]]; },
      prismaClient, mayPersistMemory,
    });
    const inferred = profile.inferAndPersistProfile({
      userId, prismaClient, timeoutMs: 500,
      messages: [userMessage, 'Evalúa el mismo ejemplo'].map(content => ({ role: 'user', content })),
      anthropicClient: { messages: { create: async () => {
        started++;
        await release.promise;
        return { content: [{ type: 'text', text: '{"skill_level":"expert","confidence":0.9}' }] };
      } } },
    });
    await tick();
    assert.equal(started, 4);
    enabled = outcome;
    release.resolve();
    assert.equal((await index).ok, outcome === true);
    assert.equal((await inferred).persisted, outcome === true);
    await tick();
    assert.deepEqual(writes.splice(0).sort(), outcome === true ? ['facts', 'index', 'lexicon', 'profile'] : []);
  }
});

test('a revoked profile stops automatic extraction before text reaches a provider', async () => {
  const ltm = require('../src/services/long-term-memory');
  const lexicon = require('../src/services/personal-lexicon');
  const cross = require('../src/services/cross-chat-retrieval');
  const userId = 'fixture-disabled';
  const prismaClient = { user: { findUnique: async () => ({ settings: { capabilities: { memories: false } } }) } };
  const mayPersistMemory = memoryWriteCheck(prismaClient, userId);
  const userMessage = 'Guarda una preferencia ficticia para el ejercicio.';
  let deliveries = 0;
  const provider = async () => { deliveries++; throw new Error('unexpected model call'); };
  const options = { userId, userMessage, assistantMessage: 'Listo', mayPersistMemory,
    openai: { chat: { completions: { create: provider } } } };
  ltm.extractFactsAsync(options);
  lexicon.extractTermsAsync(options);
  const result = await cross.indexTurn({
    userId, chatId: 'one', role: 'user', content: userMessage, embedder: provider, prismaClient, mayPersistMemory,
  });
  await tick();
  assert.deepEqual(result, { ok: false, reason: 'memory_disabled' });
  assert.equal(deliveries, 0);
});

test('compaction preserves the chat summary but cannot bypass local, preflight or final consent', async t => {
  const { compactChat } = require('../src/services/conversation-compactor');
  const vault = require('../src/services/memory/vault');
  const prisma = createFakePrisma();
  vault.setDeps({ prisma });
  t.after(() => vault.resetForTests());
  const owner = 'folded';
  const fact = 'Prefiero paneles solares ilustrados.';
  let enabled = false;
  let revoke = false;
  let calls = 0;
  let summaries = 0;
  let finalChecks = 0;
  const profile = () => ({ id: owner, settings: { capabilities: { memories: enabled } } });
  prisma.user = { findUnique: async () => profile() };
  prisma.chat = { update: async () => { summaries++; } };
  t.mock.method(prisma, '$queryRawUnsafe', async (query, id) => {
    assert.match(query, /FROM users WHERE id = \$1 FOR SHARE/);
    assert.equal(id, owner);
    finalChecks++;
    return [profile()];
  });
  t.mock.method(require('../src/services/memory-llm-client'), 'createMemoryLlmClient', () => ({}));
  t.mock.method(require('../src/services/long-term-memory'), 'extractFacts', async (_client, input, _reply, beforeFailover) => {
    assert.match(input, /solares/);
    calls++;
    if (revoke) enabled = false;
    assert.equal(await beforeFailover(), !revoke);
    return [{ fact, category: 'preference', confidence: 0.97 }];
  });
  const fold = async disableMemory => {
    const result = await compactChat({
      prisma, userId: owner, disableMemory, chatId: 'fixture-chat',
      rows: [{ role: 'USER', content: fact, timestamp: new Date() }], env: {},
    });
    assert.equal(result.ok, true);
    assert.match(result.summary, /solares/);
    await tick();
  };
  await fold(false);
  enabled = true;
  await fold(true);
  assert.deepEqual([summaries, calls, finalChecks], [2, 0, 0]);
  revoke = true;
  await fold(false);
  assert.deepEqual([summaries, calls, finalChecks], [3, 1, 1]);
  assert.equal(await prisma.userMemory.count({ where: { userId: owner } }), 0);
  enabled = true;
  revoke = false;
  await fold(false);
  assert.deepEqual([summaries, calls, finalChecks], [4, 2, 2]);
  assert.equal(await prisma.userMemory.count({ where: { userId: owner } }), 1);
});

test('fact and lexicon extraction stop a provider failover after a fresh opt-out', async () => {
  const { createFailoverClient } = require('../src/services/doc-agent/llm-runtime');
  const calls = [];
  const extractors = [
    require('../src/services/long-term-memory').extractFactsAsync,
    require('../src/services/personal-lexicon').extractTermsAsync,
  ];
  for (const extract of extractors) {
    let enabled = true;
    const openai = createFailoverClient([{ provider: 'first' }, { provider: 'second' }], {
      createClient: candidate => ({ chat: { completions: { create: async () => {
        calls.push(candidate.provider);
        enabled = false;
        throw Object.assign(new Error('fixture'), { status: 503 });
      } } } }),
    });
    extract({ openai, userId: 'fixture-dispatch', mayPersistMemory: async () => enabled,
      userMessage: 'Quiero comparaciones de datos sintéticos.', assistantMessage: 'De acuerdo.' });
    await tick();
  }
  assert.deepEqual(calls, ['first', 'first']);
});
