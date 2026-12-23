'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');

// Local transports only. The service's preparation, stream and retry logic,
// the ReAct loop and the policy around the memory tool run normally.
const stream = () => (async function* () {
  yield { choices: [{ delta: { content: 'Respuesta final de la prueba local.' } }] };
})();
const marker = 'NimboDorado';

test('permission denial stays distinct from Stop, adapter timeout and an equivalent remote error code', async () => {
  const { guardedRetryOptions, confirmRetry, isPermissionDenial } = require('../src/services/ai/request-retry-check');
  assert.equal(isPermissionDenial(Object.assign(Error('downstream'), { code: 'LLM_FAILOVER_DENIED' })), false);
  const ctrl = new AbortController();
  let seen = 0;
  const check = async (fn, denied) => {
    const options = guardedRetryOptions({ signal: ctrl.signal }, async () => { seen++; return fn(); });
    await assert.rejects(confirmRetry(options), error => error.code === 'LLM_FAILOVER_DENIED' && isPermissionDenial(error) === denied);
  };
  await check(() => false, true);
  await check(() => { throw Error('unavailable'); }, true);
  await check(() => { ctrl.abort(); return true; }, false);
  await check(() => true, false);
  assert.equal(seen, 3);
});

for (const scenario of ['plain', 'retry', 'vision', 'sampling']) {
  for (const valid of [true, false]) {
    if (scenario === 'plain' && !valid) continue;
    test('stream ' + scenario + (valid ? ' permits current memory' : ' stops on revocation'), async () => {
      const service = require('../src/services/ai-service');
      const sampling = scenario === 'sampling';
      const requests = [];
      let reviews = 0;
      let announcements = 0;
      const result = await service.generateStream({
        provider: sampling ? 'OpenAI' : 'DeepSeek',
        model: sampling ? ('gpt-4o-fixture-' + valid) : 'deepseek-v4-flash',
        messages: [{ role: 'system', content: marker }, { role: 'user', content: 'Explica la formación de las nubes.' }],
        files: scenario === 'vision' ? [{ path: '/nonexistent/sira-fixture.png', mimeType: 'image/png', name: 'foto.png' }] : [],
        res: { write: () => true, locals: {} },
        skipDoneSentinel: true, qualityGuard: false,
        mayReusePrompt: async () => { reviews++; return valid; },
        onProviderFailure: () => { announcements++; },
        client: { chat: { completions: { create: async args => {
          requests.push(structuredClone(args));
          if (requests.length === 1 && scenario === 'retry') {
            throw Object.assign(Error('ficción'), { status: 503 });
          }
          if (requests.length === 1 && sampling) {
            throw Object.assign(Error("Unsupported value: 'temperature' does not support 0.55 with this model"), { status: 400 });
          }
          return stream();
        } } } },
      });
      const repeats = scenario === 'retry' || sampling;
      assert.equal(requests.length, Number(repeats) + Number(valid), 'actual transport calls');
      for (const request of requests) assert.ok(JSON.stringify(request.messages).includes(marker));
      assert.equal(reviews, Number(scenario !== 'plain'), 'no extra read on the first plain request');
      assert.equal(announcements, 0);
      if (valid) assert.match(result, /Respuesta final de la prueba/);
      else assert.equal(result, '');
      if (sampling) {
        assert.ok(Object.hasOwn(requests[0], 'temperature'));
        if (valid) assert.equal(Object.hasOwn(requests[1], 'temperature'), false);
      }
    });
  }
}

for (const valid of [true, false]) {
  test('adapter confirms each provider switch in either direction ' + (valid ? 'granted' : 'withdrawn'), async t => {
    const { wrapDeepSeekClient, resetForTests } = require('../src/services/ai/deepseek-billing-failover');
    const { guardedRetryOptions } = require('../src/services/ai/request-retry-check');
    resetForTests();
    t.after(resetForTests);
    const client = create => ({ chat: { completions: { create } } });
    const logs = [];
    let from = 'direct';
    const transport = label => client(async (body, options) => {
      logs.push(label);
      assert.deepEqual(Object.keys(options), ['maxRetries']);
      assert.equal(options.maxRetries, 0);
      if (from !== label) return 'delivered';
      throw Object.assign(Error('synthetic failure'), { status: label === 'direct' ? 402 : 503 });
    });
    const wrapped = wrapDeepSeekClient(transport('direct'), {
      fallbackClientFactory: () => transport('secondary'), env: {}, log: { warn() {} },
    });
    for (from of ['direct', 'secondary']) {
      let checks = 0;
      logs.length = 0;
      const request = wrapped.chat.completions.create({ model: 'deepseek-v4-flash' },
        guardedRetryOptions({}, () => { checks++; return valid; }));
      if (valid) assert.equal(await request, 'delivered');
      else await assert.rejects(request, { code: 'LLM_FAILOVER_DENIED' });
      assert.equal(checks, 1);
      assert.deepEqual(logs, valid ? [from, from === 'direct' ? 'secondary' : 'direct'] : [from]);
    }
  });
}

for (const source of ['prompt', 'tool']) for (const valid of [true, false]) {
  test('agent reviews ' + source + ' memory after observation ' + (valid ? 'current' : 'revoked'), async () => {
    const { runAgenticChat } = require('../src/services/agentic-chat-stream');
    const res = new PassThrough();
    let text = '';
    res.on('data', frame => { text += frame; });
    res.flushHeaders = () => {};
    res.setHeader = () => {};
    const requests = [];
    let reads = 0;
    let checks = 0;
    const name = source === 'prompt' ? 'read_url' : 'memory_recall';
    const client = { chat: { completions: { create: async args => {
      requests.push(structuredClone(args.messages));
      const first = requests.length === 1;
      const input = first ? { query: 'informe ficticio' } : { answer: 'La respuesta debe verse solo con autorización.' };
      return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{
        id: 'ref-' + requests.length, type: 'function',
        function: { name: first ? name : 'finalize', arguments: JSON.stringify(input) },
      }] } }] };
    } } } };
    const result = await runAgenticChat({
      openai: client, model: 'gpt-4o-mini', userQuery: 'Prepara una frase corta.', history: [],
      res, maxSteps: 3, skipDoneSentinel: true,
      ...(source === 'prompt' ? { preferenceBlock: marker } : {}),
      toolsOverride: [{ name, description: name, parameters: { type: 'object', properties: {} },
        execute: async () => { reads++; return { ok: true, text: source === 'tool' ? marker : 'test' }; } }],
      toolContext: {
        userId: 'owner', chatId: 'chat-2', mayUseMemory: async () => true,
        mayReusePrompt: async () => { checks++; return !reads || valid; },
        hasPreparedMemory: source === 'prompt',
      },
    });
    assert.equal(reads, 1);
    assert.equal(requests.length, 1 + Number(valid));
    assert.equal(checks, source === 'prompt' ? 2 : 1);
    assert.equal(result.stoppedReason, valid ? 'finalized' : 'memory_context_changed');
    if (valid) {
      assert.ok(JSON.stringify(requests[1]).includes(marker));
      assert.match(text, /autorizaci/);
    } else {
      assert.doesNotMatch(text, /NimboDorado|La respuesta debe|intentarlo|vuelve a/i);
      assert.doesNotMatch(text, /\[DONE\]/);
    }
    res.destroy();
  });
}
