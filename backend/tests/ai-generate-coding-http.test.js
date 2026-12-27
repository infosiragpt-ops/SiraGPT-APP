'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { codingHttpApp, codingBody, projectId, projectName, steps, answer, initial, update } = require('./helpers/coding-http-app');

let h;
before(async () => { h = await codingHttpApp(); });
after(async () => {
  if (!h) return;
  await h.close();
  assert.deepEqual(h.unexpected, []);
  assert.deepEqual(h.failures, []);
});

function parse(text) {
  const lines = text.trim().split('\n');
  const frames = lines.filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
  return { lines, frames, cursor: lines.find(line => line.startsWith('id: '))?.slice(4),
    text: frames.reduce((all, frame) => frame.replace ? frame.content : all + (frame.content || ''), '') };
}

test('Coding intent cannot replace the account gate', async () => {
  const allowed = process.env.CODEX_AGENT_ALLOWED_USER_IDS;
  process.env.CODEX_AGENT_ALLOWED_USER_IDS = 'someone-else';
  try {
    const response = await h.generate(codingBody('forbidden', { codingWorkspace: true }));
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error, 'coding_forbidden');
    assert.deepEqual(h.calls, []);
    assert.deepEqual(h.effects, []);
    assert.equal(h.counts.quota, 0);
  } finally { process.env.CODEX_AGENT_ALLOWED_USER_IDS = allowed; }
});

test('A disabled control plane blocks a new Coding run before queue and quota', async () => {
  const prior = process.env.SIRAGPT_AGENT_HARNESS;
  process.env.SIRAGPT_AGENT_HARNESS = '0';
  try {
    const response = await h.generate(codingBody('harness-disabled', { permission: 'protected' }));
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, 'coding_harness_unavailable');
    assert.deepEqual(h.calls, []);
    assert.deepEqual(h.effects, []);
    assert.equal(h.counts.quota, 0);
    // The two refused messages stay in their chat, each with its reason.
    assert.deepEqual(h.db.rows.map(({ role, metadata }) => [role, metadata.turnFailure.code]),
      [['USER', 'coding_forbidden'], ['USER', 'coding_harness_unavailable']]);
    h.db.rows.length = 0;
  } finally {
    if (prior == null) delete process.env.SIRAGPT_AGENT_HARNESS;
    else process.env.SIRAGPT_AGENT_HARNESS = prior;
  }
});

test('HTTP generator opens the bound Coding workspace and proves its changes on disk', async () => {
  const body = codingBody('edit-on-disk');
  const response = await h.generate(body);
  const raw = await response.text();
  assert.equal(response.status, 200, raw.slice(-480));
  const result = parse(raw);
  const diagnostic = JSON.stringify({ tail: raw.slice(-640), calls: h.calls.map(c => c.name),
    effects: h.effects, unexpected: h.unexpected, failures: h.failures, plainCalls: h.generations.length });
  assert.deepEqual(result.frames.filter(f => f.type === 'coding_workspace'),
    [{ type: 'coding_workspace', chatId: 'chat-1', projectId, projectName }], diagnostic);
  assert.equal(fs.readFileSync(h.file, 'utf8'), update, diagnostic);
  assert.deepEqual(h.calls.map(c => c.name), steps.map(([name]) => name), diagnostic);
  assert.equal(result.lines.filter(line => line === 'data: [DONE]').length, 1);
  const saved = /^```agent-task-state\n([^\n]+)\n```\n\n([\s\S]*)$/u.exec(result.text);
  assert.ok(saved, 'one agent state followed by user-visible text');
  const state = JSON.parse(saved[1]);
  assert.equal(saved[2], answer);
  assert.equal(state.finalText, answer);
  assert.equal(state.done, true);
  assert.deepEqual(state.steps.flatMap(step => step.toolCalls.map(call => call.tool)), steps.map(([name]) => name));
  assert.ok(state.steps.every(step => step.status === 'done'), JSON.stringify(state.steps.map(step => [step.status, step.label])));
  assert.deepEqual(h.effects.map(e => e.action), ['list', 'inspect', 'save', 'test', 'inspect']);
  assert.ok(h.effects.every(e => e.id === projectId));
  assert.ok(h.calls.every(({ offered }) => offered.every(name =>
    /^(project_|web_search$|read_url$|update_plan$|finalize$)/.test(name))), h.calls[0].offered.join(', '));
  assert.match(h.calls[1].observation, /app\.test\.js/);
  assert.match(h.calls[2].observation, /exports = 1/);
  assert.match(h.calls[4].observation, /exports two/);
  assert.match(h.calls[5].observation, /exports = 2/);
  assert.deepEqual(h.db.rows.map(row => row.role), ['USER', 'ASSISTANT']);
  assert.equal(h.db.rows[1].content, answer);
  const metadata = h.db.rows[1].agentMetadata;
  assert.ok(metadata?.traceId);
  assert.ok(h.trace.length > 0);
  assert.equal(metadata.steps.length, h.trace.length);
  assert.ok(h.trace.every(row => row.messageId === h.db.rows[1].id && row.traceId === metadata.traceId));
  assert.deepEqual(h.trace.filter(row => row.toolName).map(row => row.toolName), steps.slice(0, -1).map(([name]) => name));
  assert.equal(metadata.toolCalls, 5);
  assert.equal(h.counts.quota, 1);
  assert.equal(h.counts.usage, 1);
  assert.ok(result.cursor);
  const snapshot = () => [h.calls.length, h.effects.length, h.counts.quota, h.counts.usage, h.db.rows.length, h.trace.length];
  const beforeReplay = snapshot();
  const response2 = await h.generate(body, result.cursor);
  assert.equal(response2.status, 200);
  const replay = parse(await response2.text());
  assert.equal(replay.text, result.text);
  assert.equal(replay.frames.filter(f => f.type === 'coding_workspace').length, 1);
  assert.deepEqual(snapshot(), beforeReplay);
  assert.equal(h.generations.length, 0);
});

for (const change of ['file', 'binding', 'access']) {
  test('Coding stops before another model request on a concurrent ' + change + ' change', async () => {
    const concurrent = 'module.exports = 77;\n';
    const start = { calls: h.calls.length, effects: h.effects.length, trace: h.trace.length };
    const chatId = 'chat-1';
    fs.writeFileSync(h.file, 'module.exports = 1;\n');
    h.script.index = 0;
    h.script.beforeCall = name => {
      if (name !== 'project_write') return;
      if (change === 'binding') h.binding.current = { ...h.project, id: 'other-project' };
      else if (change === 'access') process.env.CODEX_AGENT_ALLOWED_USER_IDS = 'someone-else';
      else fs.writeFileSync(h.file, concurrent);
    };
    try {
      const body = codingBody('race-' + change, { chatId });
      const response = await h.generate(body);
      assert.equal(response.status, 200);
      const result = parse(await response.text());
      const visible = result.text.split('\n').at(-1);
      assert.equal(fs.readFileSync(h.file, 'utf8'), change === 'file' ? concurrent : 'module.exports = 1;\n');
      assert.match(visible, { file: /archivo (?:ya )?cambió/i, binding: /proyecto.*cambió/i, access: /ya no tiene permiso para programar/ }[change]);
      assert.doesNotMatch(visible, /pasó la prueba|actualicé/i);
      assert.deepEqual(h.calls.slice(start.calls).map(c => c.name), ['project_list', 'project_read', 'project_write']);
      const effects = h.effects.slice(start.effects);
      assert.ok(effects.every(e => e.id === projectId));
      assert.ok(!effects.some(e => e.action === 'test' || e.action === 'write'));
      assert.equal(h.generations.length, 0);
      assert.equal(h.db.rows.at(-1).agentMetadata?.status, 'failed');
      assert.equal(h.db.rows.at(-1).content, visible);
      assert.ok(h.trace.slice(start.trace).some(step => step.toolName === 'project_write' && step.isError));
    } finally {
      h.script.beforeCall = null;
      h.binding.current = h.project;
      process.env.CODEX_AGENT_ALLOWED_USER_IDS = 'owner';
    }
  });
}

test('HTTP harness validates a long file after the command without returning the entire source to the model', async () => {
  const { longUpdate, initial } = require('./helpers/coding-http-app');
  fs.writeFileSync(h.file, initial);
  h.script.index = 0;
  h.script.steps = steps.map(([name, args]) => [name, name === 'project_write' ? { ...args, content: longUpdate } : args]);
  try {
    const result = parse(await (await h.generate(codingBody('long-readback'))).text());
    assert.equal(fs.readFileSync(h.file, 'utf8'), longUpdate);
    assert.equal(result.text.split('\n').at(-1), answer);
    assert.equal(h.script.index, 6);
    const page = JSON.parse(h.calls.at(-1).observation);
    assert.ok(page.content.length < longUpdate.length);
    assert.ok(page.complete && page.truncated && page.next);
    assert.equal(h.db.rows.at(-1).content, answer);
  } finally { h.script.steps = steps; }
});

for (const mode of ['allow', 'deny', 'conflict', 'deny-command', 'allow-edit']) {
  test('Code reviews stay live and private with the real permission route on ' + mode, { timeout: 20000 }, async () => {
    const { initial, editSteps } = require('./helpers/coding-http-app');
    const approved = mode.startsWith('allow');
    h.script.steps = mode === 'allow-edit' ? editSteps : steps;
    const { createHash } = require('node:crypto');
    const sha = value => createHash('sha256').update(value).digest('hex');
    const start = { calls: h.calls.length, effects: h.effects.length, trace: h.trace.length };
    fs.writeFileSync(h.file, initial);
    h.script.index = 0;
    const body = codingBody('protected-' + mode, { permission: 'protected' });
    const response = await h.generate(body);
    assert.equal(response.status, 200);
    const decoder = new TextDecoder();
    let raw = '', action;
    const reader = response.body.getReader();
    try {
      while (!action) {
        const part = await reader.read();
        if (part.done) break;
        raw += decoder.decode(part.value, { stream: true });
        const line = raw.split('\n').slice(0, -1).find(line => line.startsWith('data: {') && line.includes('"permission_request"'));
        if (line) action = JSON.parse(line.slice(6));
      }
      assert.ok(action, JSON.stringify({ steps: h.calls.slice(start.calls).map(c => c.name),
        actions: h.effects.slice(start.effects).map(e => e.action), answer: parse(raw).text.split('\n').at(-1) }));
      const { permissionId } = action;
      const url = '/api/agent/permission/' + permissionId + '/project-review?chatId=';
      const decide = decision => h.post('/api/agent/permission', { permissionId, decision });
      try {
        assert.equal(action.name, mode === 'allow-edit' ? 'project_edit' : 'project_write');
        assert.equal(action.allowChatScope, false);
        assert.deepEqual(JSON.parse(action.args), { chatId: 'chat-1', projectId, path: 'app.js',
          revision: sha(initial), output: sha(update), bytes: Buffer.byteLength(update) });
        assert.equal((await decide('allow')).status, 409);
        assert.equal((await h.api(url + 'other-chat')).status, 404);
        const read = await h.api(url + 'chat-1');
        assert.equal(read.status, 200);
        assert.match(read.headers.get('cache-control'), /no-store/);
        assert.deepEqual(await read.json(), { ...JSON.parse(action.args), permissionId, before: initial, after: update });
        assert.equal(fs.readFileSync(h.file, 'utf8'), initial);
        if (mode === 'conflict') fs.writeFileSync(h.file, 'module.exports = 88;\n');
        const permission = await decide(mode === 'deny' ? 'deny' : 'allow');
        assert.equal(permission.status, 200);
        assert.equal((await decide('allow')).status, 404);
        assert.equal((await h.api(url + 'chat-1')).status, 404);
      } finally { await decide('deny'); }
      const commandExpected = approved || mode === 'deny-command';
      let command;
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        raw += decoder.decode(part.value, { stream: true });
        if (command) continue;
        const line = raw.split('\n').slice(0, -1).filter(line =>
          line.startsWith('data: {') && line.includes('"permission_request"'))[1];
        if (!line) continue;
        command = JSON.parse(line.slice(6));
        const id = command.permissionId;
        const reviewUrl = '/api/agent/permission/' + id + '/project-review?chatId=chat-1';
        const resolve = decision => h.post('/api/agent/permission', { permissionId: id, decision });
        try {
          assert.equal(commandExpected, true);
          assert.notEqual(id, permissionId);
          assert.equal(command.name, 'project_exec');
          assert.equal(command.allowChatScope, false);
          assert.equal((await resolve('allow')).status, 409);
          const details = JSON.stringify(steps[3][1]);
          const meta = { chatId: 'chat-1', projectId, action: 'project_exec', output: sha(details), bytes: Buffer.byteLength(details) };
          assert.deepEqual(JSON.parse(command.args), meta);
          const review = await h.api(reviewUrl);
          assert.equal(review.status, 200);
          assert.deepEqual(await review.json(), { ...meta, permissionId: id, details });
          assert.equal(h.effects.slice(start.effects).some(e => e.action === 'test'), false);
          assert.equal((await resolve(approved ? 'allow' : 'deny')).status, 200);
          assert.equal((await resolve('allow')).status, 404);
        } finally { await resolve('deny'); }
      }
      const result = parse(raw);
      assert.equal(result.frames.filter(f => f.type === 'permission_request').length, commandExpected ? 2 : 1);
      assert.equal(h.effects.slice(start.effects).filter(e => e.action === 'test').length, approved ? 1 : 0);
      const expected = commandExpected ? update : mode === 'deny' ? initial : 'module.exports = 88;\n';
      assert.equal(fs.readFileSync(h.file, 'utf8'), expected);
      const writes = h.effects.slice(start.effects).filter(e => e.action === 'save');
      assert.equal(writes.length, mode === 'deny' ? 0 : 1);
      assert.equal(h.calls.length - start.calls, approved ? 6 : mode === 'deny-command' ? 4 : 3);
      assert.match(h.db.rows.at(-1).content, approved ? /Pasó la prueba/ : mode.startsWith('deny') ? /no se autorizó/ : /archivo cambió/);
      assert.doesNotMatch(raw, /module\.exports|Ejecutando project_|--test|exports two/);
      assert.doesNotMatch(JSON.stringify([h.db.rows.at(-1), h.trace.slice(start.trace)]), /module\.exports|exports two/);
      assert.equal(h.generations.length, 0);
    } finally { await reader.cancel().catch(() => {}); }
  });
}

// An approval says yes to one change; it is not the permission to program.
for (const [when, { shown, opened }] of Object.entries({
  'before it is asked for': { shown: false }, 'before the change is opened': { shown: true, opened: 404 }, 'after it is read': { shown: true, opened: 200 },
})) {
  test('a permission taken away ' + when + ' leaves the file as it was', { timeout: 20000 }, async () => {
    const revoke = () => { process.env.CODEX_AGENT_ALLOWED_USER_IDS = 'someone-else'; };
    const start = { effects: h.effects.length };
    fs.writeFileSync(h.file, initial);
    Object.assign(h.script, { steps, index: 0, beforeCall: (name) => { if (!shown && name === 'project_write') revoke(); } });
    const reader = (await h.generate(codingBody('revoked-' + when.replaceAll(' ', '-'), { permission: 'protected' }))).body.getReader();
    const decoder = new TextDecoder();
    let raw = '', request = null;
    try {
      for (let part = await reader.read(); !part.done; part = await reader.read()) {
        raw += decoder.decode(part.value, { stream: true });
        const line = request ? null : raw.split('\n').slice(0, -1).find((row) => row.startsWith('data: {') && row.includes('"permission_request"'));
        if (!line) continue;
        request = JSON.parse(line.slice(6));
        const { permissionId } = request;
        const open = () => h.api('/api/agent/permission/' + permissionId + '/project-review?chatId=chat-1');
        const decide = (decision) => h.post('/api/agent/permission', { permissionId, decision });
        if (opened === 404) revoke();
        assert.equal((await open()).status, opened);
        revoke();
        assert.equal((await decide('allow')).status, opened === 200 ? 200 : 409, 'nobody approves what was not seen');
        await decide('deny');
      }
      const visible = parse(raw).text.split('\n').at(-1);
      assert.equal(Boolean(request), shown, visible);
      assert.equal(fs.readFileSync(h.file, 'utf8'), initial);
      assert.deepEqual(h.effects.slice(start.effects).filter(({ action }) => !['list', 'inspect'].includes(action)), []);
      if (opened === 404) assert.match(visible, /no se autorizó/);
      else assert.match(visible, /ya no tiene permiso para programar/);
      assert.equal(h.db.rows.at(-1).content, visible);
    } finally {
      await reader.cancel().catch(() => {});
      h.script.beforeCall = null;
      process.env.CODEX_AGENT_ALLOWED_USER_IDS = 'owner';
    }
  });
}

test('another page follows a Coding answer with its own request: its steps once, its work done once', { timeout: 30000 }, async () => {
  const gate = Promise.withResolvers();
  const working = Promise.withResolvers();
  const start = h.calls.length;
  Object.assign(h.script, { index: 0, steps, beforeCall: async (name) => {
    if (name !== 'project_exec') return;
    working.resolve();
    await gate.promise;
  } });
  fs.writeFileSync(h.file, initial);
  try {
    const body = codingBody('late-coding');
    const own = await h.generate(body);
    await working.promise;
    const { live } = await (await h.api('/api/chats/chat-1')).json();
    assert.equal(live.replay, 'post');
    assert.deepEqual(live.request, body);
    const late = await h.api('/api/ai/generate', {
      method: 'POST', body: JSON.stringify(live.request), signal: AbortSignal.timeout(20_000),
      headers: { 'content-type': 'application/json', 'last-event-id': live.cursor, 'x-stream-view': 'arrive' },
    });
    assert.equal(late.status, 200);
    gate.resolve();
    const [first, second] = (await Promise.all([own.text(), late.text()])).map(parse);
    assert.equal(second.text, first.text);
    assert.ok(second.text.endsWith(answer));
    const begun = output => output.frames.filter(frame => frame.type === 'tool_call_start').map(frame => frame.tool || frame.name);
    assert.deepEqual(begun(second), begun(first));
    assert.ok(begun(second).length >= 4, begun(second).join());
    assert.equal(second.frames.filter(frame => frame.type === 'coding_workspace').length, 1);
    assert.deepEqual(h.calls.slice(start).map(call => call.name), steps.map(([name]) => name));
  } finally {
    gate.resolve();
    h.script.beforeCall = null;
  }
});

test('the Coding reply retains safe activity if trace storage fails and replay has no new effects', { timeout: 30000 }, async () => {
  const { initial } = require('./helpers/coding-http-app');
  fs.writeFileSync(h.file, initial);
  h.script.index = 0;
  h.script.steps = steps;
  const current = () => [h.calls.length, h.effects.length, h.counts.quota, h.counts.usage, h.db.rows.length, h.trace.length];
  const before = current();
  const create = h.db.agentStep.createMany;
  let failures = 0;
  h.db.agentStep.createMany = async () => {
    failures++;
    throw Error('synthetic trace unavailable');
  };
  try {
    const body = codingBody('trace-unavailable');
    const response = await h.generate(body);
    const result = parse(await response.text());
    assert.equal(response.status, 200);
    assert.equal(failures, 1);
    const after = current();
    assert.deepEqual(after.map((n, i) => n - before[i]), [steps.length, 5, 1, 1, 2, 0]);
    assert.equal(fs.readFileSync(h.file, 'utf8'), update);
    const saved = h.db.rows.at(-1);
    assert.equal(saved.role, 'ASSISTANT');
    assert.equal(saved.content, answer);
    assert.ok(saved.agentMetadata?.steps?.length);
    const { publicAgentMetadata } = require('../src/services/agent-harness/trace-values');
    const safe = publicAgentMetadata(saved.agentMetadata);
    assert.equal(safe.traceId, undefined);
    assert.equal(safe.status, 'completed');
    assert.deepEqual(safe.steps.filter(s => s.type === 'tool_call').map(s => s.toolName), steps.slice(0, -1).map(([name]) => name));
    assert.doesNotMatch(JSON.stringify(safe), /pendingTrace|app\.js|argsPreview|resultPreview|module.exports|synthetic trace|model/i);
    assert.ok(result.cursor);
    const replay = await h.generate(body, result.cursor);
    assert.equal(replay.status, 200);
    assert.equal(parse(await replay.text()).text, result.text);
    assert.deepEqual(current(), after);
    assert.equal(failures, 1);
  } finally {
    h.db.agentStep.createMany = create;
  }
});

test('a Coding lookup after inspecting app.js keeps the requested site and restores only the public citation', async () => {
  const search = require('../src/services/agents/web-search');
  const prompt = 'En este proyecto revisa app.js y busca en la web Panel solar site:docs.example.org -site:old.docs.example.org';
  const queries = [];
  const url = 'https://docs.example.org/ficha';
  search.setProviders([{ id: 'fixture', async search(query) {
    queries.push(query);
    return ['old.docs.example.org', 'other.example.org', 'docs.example.org'].map(host => ({
      url: 'https://' + host + '/ficha', title: 'Panel solar ' + host, snippet: 'Panel solar de prueba.',
    }));
  } }]);
  const start = h.calls.length;
  const effects = h.effects.length;
  const before = fs.readFileSync(h.file, 'utf8');
  try {
    h.script.index = 0;
    h.script.steps = [['project_list', {}], ['project_read', { path: 'app.js' }],
      ['web_search', { query: 'Panel solar referencia' }], ['finalize', {
        answer: 'La ficha [1] menciona un panel solar. Esta observación está basada en la documentación ficticia del ejemplo y no altera el código del proyecto.',
      }]];
    const response = await h.generate(codingBody('coding-scope', { prompt, permission: 'default' }));
    assert.equal(response.status, 200);
    const { frames } = parse(await response.text());
    assert.deepEqual(h.calls.slice(start).map(c => c.name), ['project_list', 'project_read', 'web_search', 'finalize']);
    assert.deepEqual(h.effects.slice(effects).map(e => e.action), ['list', 'inspect']);
    assert.equal(fs.readFileSync(h.file, 'utf8'), before);
    assert.deepEqual(queries, ['Panel solar referencia']);
    const refs = frames.filter(event => event.type === 'web_sources');
    assert.equal(refs.length, 1);
    assert.deepEqual(refs[0].sources.map(row => [row.url, row.contextIncluded]), [[url, true]]);
    assert.equal(JSON.parse(h.calls.at(-1).observation).results[0].citationIndex, 1);
    const reopened = await h.api('/api/chats/chat-1');
    assert.equal(reopened.status, 200);
    const { metadata } = (await reopened.json()).chat.messages.at(-1);
    const saved = typeof metadata === 'string' ? JSON.parse(metadata) : metadata;
    assert.deepEqual(saved.webSources, refs[0].sources);
    assert.equal(saved.webSearchMeta.query, refs[0].query);
    assert.doesNotMatch(JSON.stringify(refs), /module\.exports|old\.docs\.example\.org\/ficha/);
  } finally {
    search.resetProviders();
    search.clearCache();
  }
});

test('in Coding a message without programming words is for the project, and a question of the engine becomes buttons that stay', async () => {
  const engine = require('../src/services/codex/engine/turn');
  const { runCodingTurn } = engine;
  const asked = [];
  const host = { async run({ turn }) {
    asked.push(turn.text);
    return { outcome: 'question', sessionID: 's1', question: { fields: [{ title: 'Color', description: '¿Qué color prefieres?', options: [{ label: 'Azul' }, { label: 'Rojo' }] }] } };
  } };
  const memoryOf = () => ({ database: '/unused', read: async () => null, write: async () => {}, remove: async () => {} });
  engine.runCodingTurn = (client, loop, context) => runCodingTurn(client, loop, context, { host, memoryOf });
  const start = { calls: h.calls.length, effects: h.effects.length };
  const expected = { question: '¿Qué color prefieres?', options: [{ label: 'Azul' }, { label: 'Rojo' }] };
  try {
    const response = await h.generate(codingBody('engine-question', { prompt: 'hazlo más alegre' }));
    assert.equal(response.status, 200);
    const { frames } = parse(await response.text());
    assert.equal(asked.length, 1);
    assert.match(asked[0], /hazlo más alegre$/);
    const { type, source, ...shown } = frames.find(frame => frame.type === 'intent.clarify_options');
    assert.deepEqual([shown, source], [expected, 'coding']);
    const reopened = await h.api('/api/chats/chat-1');
    const { content, metadata } = (await reopened.json()).chat.messages.at(-1);
    const { kind, question, options } = typeof metadata === 'string' ? JSON.parse(metadata) : metadata;
    assert.deepEqual([kind, { question, options }], ['clarification', expected]);
    assert.match(content, /¿Qué color prefieres\?/);
    assert.deepEqual([h.calls.length, h.effects.length], [start.calls, start.effects]);
  } finally { engine.runCodingTurn = runCodingTurn; }
});

test('in Coding «sí» answers the engine, and courtesy or «Solo lectura» is answered without tools', async () => {
  const engine = require('../src/services/codex/engine/turn');
  const { runCodingTurn } = engine;
  const asked = [];
  const host = { async run({ turn }) {
    asked.push(turn.text);
    return { outcome: 'question', sessionID: 's1', question: { fields: [{ title: 'Color', description: '¿Qué color prefieres?', options: [{ label: 'Azul' }] }] } };
  } };
  const memoryOf = () => ({ database: '/unused', read: async () => null, write: async () => {}, remove: async () => {} });
  engine.runCodingTurn = (client, loop, context) => runCodingTurn(client, loop, context, { host, memoryOf });
  const effects = h.effects.length;
  const generations = h.generations.length;
  const { reply } = h.control;
  h.control.reply = async ({ send }) => { send('Aquí estoy.'); return 'Aquí estoy.'; };
  try {
    for (const [index, prompt] of ['sí', '¡Dale!'].entries()) {
      const response = await h.generate(codingBody('engine-answer-' + index, { prompt }));
      assert.equal(response.status, 200, prompt);
      await response.text();
      assert.ok(asked.at(-1)?.endsWith(prompt), prompt);
    }
    assert.equal(asked.length, 2);
    const direct = [['¿Cómo estás?'], ['ok, gracias'], ['explícame qué es un módulo', { permission: 'read' }], ['sí', { permission: 'read' }]];
    for (const [index, [prompt, fields]] of direct.entries()) {
      const response = await h.generate(codingBody('engine-direct-' + index, { prompt, ...fields }));
      assert.equal(response.status, 200, prompt);
      assert.equal(parse(await response.text()).text, 'Aquí estoy.', prompt);
    }
    assert.equal(asked.length, 2);
    assert.equal(h.generations.length, generations + direct.length);
    const order = await h.generate(codingBody('engine-read-only-order', { prompt: 'cambia app.js para que exporte 3', permission: 'read' }));
    assert.deepEqual([order.status, (await order.json()).error], [409, 'coding_tools_disabled']);
    assert.equal(h.effects.length, effects);
  } finally { engine.runCodingTurn = runCodingTurn; h.control.reply = reply; }
});
