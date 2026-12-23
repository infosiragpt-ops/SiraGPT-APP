'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { generateHttpApp, turn } = require('./helpers/generate-http-app');
const { createFakePrisma } = require('./helpers/fake-memory-prisma');

// Express, turn assembly, token preflight, memory vault and SSE are real.
// The repository, account preference, web page and provider are fixtures.
test('honour memory changes made while a normal chat or web turn prepares its answer', { timeout: 60_000 }, async t => {
  const h = await generateHttpApp();
  t.after(async () => {
    await h.close();
    assert.deepEqual(h.unexpected, []);
  });
  const memory = createFakePrisma();
  h.vault.setDeps({ prisma: memory });
  const user = h.prisma.user.findUnique;
  let enabled = true;
  let available = true;
  h.prisma.user.findUnique = async query => {
    const account = await user(query);
    if (!available && query.select?.settings) throw Error('settings temporarily unavailable');
    return account && { ...account, settings: { capabilities: { memories: enabled } } };
  };
  const budget = require('../src/services/ai/token-budget');
  const preflight = budget.preflight;
  const erasure = require('../src/services/memory/erasure');
  let beforeDispatch;
  let marker;
  let markerInPrompt;
  let checks;
  t.mock.method(budget, 'preflight', async function (input) {
    const result = await preflight.call(this, input);
    markerInPrompt = JSON.stringify(input.contextMessages).includes(marker);
    checks++;
    await beforeDispatch();
    return result;
  });
  assert.ok((await h.vault.write('other', { text: 'FicticioAltura' })).ok);

  const cases = {
    current: () => {},
    disabledAtStart: () => {},
    remoteOptOut: () => { enabled = false; },
    remoteDelete: async () => { await memory.userMemory.deleteMany({ where: { userId: 'owner' } }); },
    localClear: () => erasure.erase('owner', async () => {}),
    peerUpdate: () => erasure.erase('other', async () => {}),
    unavailable: () => { available = false; },
  };
  let number = 0;
  for (const web of [false, true]) for (const [name, action] of Object.entries(cases)) {
    await t.test((web ? 'web' : 'chat') + ' ' + name, async () => {
      enabled = name !== 'disabledAtStart';
      available = true;
      checks = 0;
      marker = 'FicticioNube' + (++number) + 'Final';
      beforeDispatch = action;
      await memory.userMemory.deleteMany({ where: { userId: 'owner' } });
      assert.ok((await h.vault.write('owner', { text: 'Incluir el término ' + marker + '.' })).ok);
      const count = h.generations.length;
      const reads = h.reads.length;
      const chatId = 'chat-permission-' + number;
      h.db.chats.add(chatId);
      const response = await h.generate(turn('permission-' + number, {
        chatId, ...(web ? {} : { prompt: 'Explica cómo se origina la lluvia en la montaña.', webSearchMode: 'off' }),
      }));
      const stream = await response.text();
      assert.equal(response.status, 200);
      assert.equal(checks, 1);
      assert.equal(markerInPrompt, name !== 'disabledAtStart', 'fixture must reach preflight with the original preference');
      assert.equal(h.reads.length - reads, Number(web));
      const calls = h.generations.slice(count);
      assert.ok(calls.length <= 1);
      assert.equal(calls.some(call => call.context.includes('FicticioAltura')), false);
      const unchanged = ['current', 'peerUpdate'].includes(name);
      assert.equal(calls.some(call => call.context.includes(marker)), unchanged, 'provider must only see current memory');
      if (unchanged || name === 'disabledAtStart') assert.equal(calls.length, 1);
      if (!calls.length) assert.match(stream, /memory_context_changed/);
      assert.match(stream, /\[DONE\]/);
    });
  }

  // Exercise the routing branch as well. The model/agent runner and Coding
  // project lookup are test doubles. The HTTP middleware and prompt are not.
  const runner = require('../src/services/agentic-chat-stream');
  const workspace = require('../src/services/codex/chat-coding-workspace');
  const runs = [];
  let failRouting;
  let provisioned = 0;
  t.mock.method(runner, 'isEnabled', () => true);
  t.mock.method(runner, 'shouldUseAgenticChat', () => true);
  t.mock.method(runner, 'resolveToolCallMode', () => 'native');
  t.mock.method(runner, 'runAgenticChat', async args => {
    runs.push({ chat: args.toolContext.chatId, project: args.toolContext.codingWorkspace?.projectId });
    if (failRouting) {
      failRouting();
      throw Error('simulated route failure');
    }
    const finalAnswer = 'Respuesta ficticia de las herramientas.';
    args.res.write('data: ' + JSON.stringify({ content: finalAnswer }) + '\n\n');
    return { finalAnswer, stoppedReason: 'finalized' };
  });
  t.mock.method(require('../src/services/agent-harness/run-agent-turn'), 'harnessEnabled', () => true);
  t.mock.method(workspace, 'prepareChatCodingWorkspace', async args => {
    if (args.provision !== false) provisioned++;
    return { ok: true, active: true, projectId: 'library' };
  });
  for (const coding of [false, true]) for (const revoked of [false, true]) {
    await t.test((coding ? 'coding' : 'tools') + (revoked ? ' withdrawn before dispatch' : ' unchanged'), async () => {
      enabled = true;
      available = true;
      checks = 0;
      const chatId = 'chat-tools-' + ++number;
      marker = 'FicticioTrafico' + number + 'Final';
      assert.ok((await h.vault.write('owner', { text: 'Preferencia de prueba ' + marker })).ok);
      h.db.chats.add(chatId);
      beforeDispatch = async () => { enabled = !revoked; };
      const ran = runs.length;
      const plain = h.generations.length;
      const provisions = provisioned;
      const response = await h.generate(turn('tools-' + number, {
        chatId, workspaceMode: coding ? 'coding' : 'chat', webSearchMode: 'off',
        prompt: 'Explica por qué las actividades de la biblioteca requieren una planificación trimestral.',
      }));
      const body = await response.text();
      assert.equal(response.status, 200);
      assert.equal(checks, 1);
      assert.equal(markerInPrompt, true, 'the test must exercise recall');
      assert.equal(h.generations.length - plain, 0, 'never switch to another provider on revocation');
      assert.equal(runs.length - ran, revoked ? 0 : 1);
      assert.equal(provisioned - provisions, coding && !revoked ? 1 : 0);
      if (revoked) assert.match(body, /memory_context_changed/);
      else assert.equal(runs.at(-1).project, coding ? 'library' : undefined);
      assert.match(body, /\[DONE\]/);
    });
  }

  for (const revoke of [false, true]) {
    await t.test('failed tool routing rechecks memory ' + (revoke ? 'after revocation' : 'when unchanged'), async () => {
      enabled = available = true;
      checks = 0;
      const chatId = 'chat-fallback-' + ++number;
      marker = 'FicticioSalto' + number + 'Final';
      await memory.userMemory.deleteMany({ where: { userId: 'owner' } });
      assert.ok((await h.vault.write('owner', { text: 'Preferencia de prueba ' + marker })).ok);
      h.db.chats.add(chatId);
      beforeDispatch = () => {};
      const before = h.generations.length;
      const attempts = runs.length;
      failRouting = () => { if (revoke) enabled = false; };
      const response = await h.generate(turn('routing-' + number, {
        chatId, workspaceMode: 'chat', webSearchMode: 'off',
        prompt: 'Explica por qué las actividades de la biblioteca requieren una planificación trimestral.',
      }));
      const output = await response.text();
      failRouting = null;
      assert.equal(response.status, 200);
      assert.equal(markerInPrompt, true);
      assert.equal(checks, 1);
      assert.equal(runs.length - attempts, 1, 'actually try the agent route first');
      assert.equal(h.generations.length - before, Number(!revoke), 'no stale plain fallback');
      if (revoke) assert.match(output, /memory_context_changed/);
      else assert.ok(h.generations.at(-1).context.includes(marker), 'positive control still uses the fallback');
      assert.equal(output.match(/\[DONE\]/g)?.length, 1);
    });
  }
});
