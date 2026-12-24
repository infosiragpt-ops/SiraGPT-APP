 'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { createOrchestrator } = require('../../services/computer-orchestrator/server');
const livePage = require('../src/services/computer/live-page');
const handoff = require('../src/services/computer/login-handoff');
const live = require('../src/services/computer/live-actions');
const chat = require('../src/services/computer/chat-computer-tools');
const { resolveSessionIdentity } = require('../src/services/computer/member-key');
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
let orch, env, commands = [], pageActions = [], page, fail = false, shot = PNG;
const originalObserve = livePage.observePage;
const originalAct = livePage.actPage;
const originalInput = livePage.withBrowserInput;
before(async () => {
  env = { NODE_ENV: 'test', SIRAGPT_AGENT_COMPUTER: '1', AGENT_COMPUTER_API_KEY: require('node:crypto').randomUUID(), AGENT_COMPUTER_MAX_DESKTOPS: '50' };
  orch = createOrchestrator({ driver: 'fake', env, execImpl: async (container, command) => {
    commands.push({ container, command });
    if (fail) throw new Error('execution failed');
    return { stdout: command.includes('import -window') ? shot : '', stderr: '' };
  }});
  await new Promise(r => orch.server.listen(0, '127.0.0.1', r));
  env.AGENT_COMPUTER_ORCHESTRATOR_URL = `http://127.0.0.1:${orch.server.address().port}`;
  // Require the same private handle for observation and dispatch, just as
  // the browser-backed tests do. Standalone screenshot reads have no handle.
  let current;
  livePage.observePage = async (session, env, signal, token) => {
    if (current) {
      assert.equal(token, current);
      assert.equal(token.session, session);
      token.observed = true;
    }
    return page;
  };
  livePage.withBrowserInput = async (session, action, env, signal, run) => {
    signal?.throwIfAborted();
    const token = { session, type: action.type };
    current = token;
    try { return await run(token); } finally { current = null; }
  };
  livePage.actPage = async (session, action, env, signal, token, allowed) => {
    assert.ok(current);
    assert.equal(current, token);
    assert.equal(token.observed, true);
    assert.equal(token.session, session);
    assert.equal(token.type, action.type);
    assert.equal(allowed(), true);
    if (fail) throw new Error("execution failed");
    pageActions.push({ session, action });
    return { ok: true };
  };
});
after(async () => {
  livePage.observePage = originalObserve;
  livePage.actPage = originalAct;
  livePage.withBrowserInput = originalInput;
  orch.server.closeAllConnections();
  await new Promise(r => orch.server.close(r));
});
beforeEach(() => {
  commands = []; pageActions = []; fail = false; shot = PNG;
  page = { url: 'https://example.com/form', title: 'Formulario', text: 'Nombre', focused: { type: 'text', name: 'city' }, center: { x: 800, y: 500 }, controls: [{ label: 'Ciudad', type: 'text', x: 50, y: 150 }] };
  handoff.resetTakeoverForTests();
});
const owner = (userId = 'u1', conversationId = 'chat1') => ({ userId, conversationId, env });
const tool = (name, who = owner()) => chat.buildChatComputerTools(who).find(t => t.name === name);

test('click and typed text select the same authenticated per-chat desktop', async () => {
  assert.equal((await tool('computer_click').execute({ x: 50, y: 150 })).ok, true);
  assert.equal((await tool('computer_type').execute({ text: 'Lima' })).ok, true);
  assert.equal(pageActions.length, 2);
  assert.equal(pageActions[0].session.sessionId, pageActions[1].session.sessionId);
  assert.equal(pageActions[0].action.x, 50);
  assert.equal(pageActions[1].action.text, 'Lima');
});
test('oversized input does not claim the full count or write a partial draft', async () => {
  const out = await tool('computer_type').execute({ text: 'A'.repeat(live.MAX_TYPE_CHARS + 1) });
  assert.equal(out.ok, false);
  assert.equal(out.error, 'E_PARAMS');
  assert.equal(pageActions.length, 0);
});
test('real screenshot envelope pngBase64 is retained; chat consumes text coordinates, never raw PNG', async () => {
  const image = await live.liveScreenshot(owner());
  assert.equal(image.__f7Image.base64, PNG);
  const result = await tool('computer_screenshot').execute();
  assert.match(result.text, /Ciudad.*50,150/);
  assert.equal(result.__f7Image, undefined);
  assert.ok(!JSON.stringify(result).includes(PNG));
});
test('empty screenshots still fail for callers that consume vision pixels', async () => {
  shot = '';
  await assert.rejects(live.liveScreenshot(owner()), { code: 'browser_screenshot_missing' });
});
test('scroll targets observed page center, supports horizontal and vertical wheel', async () => {
  await tool('computer_scroll').execute({ direction: 'right', amount: 640 });
  assert.equal(pageActions[0].action.x, 800);
  assert.equal(pageActions[0].action.scrollX, 640);
  await tool('computer_scroll').execute({ direction: 'up', amount: 640 });
  assert.equal(pageActions[1].action.scrollY, -640);
});
test('keyboard modifiers are a chord, not sequential key presses', async () => {
  await tool('computer_keypress').execute({ key: 'Tab', modifiers: ['Shift'] });
  assert.deepEqual(pageActions[0].action.keys, ['Shift', 'Tab']);
});
test('live DOM login gate blocks typing even if model supplies benign fake page context', async () => {
  page = { ...page, text: 'Inicia sesión. Contraseña', focused: { type: 'password', name: 'password' } };
  const result = await tool('computer_type').execute({ text: 'private', focused: { type: 'text' }, dom: 'safe' });
  assert.match(JSON.stringify(result), /loginHandoff/);
  assert.equal(commands.length + pageActions.length, 0);
  assert.ok(!JSON.stringify(result).includes('private'));
});
test('password screenshot activates handoff without capturing pixels', async () => {
  page = { ...page, focused: { type: 'password' }, text: 'Inicia sesión. Contraseña' };
  const result = await live.liveScreenshot(owner());
  assert.equal(result.refused, true);
  assert.equal(commands.length + pageActions.length, 0);
  assert.equal(result.__f7Image, undefined);
});
test('active human takeover prevents reads and writes until explicit release', async () => {
  handoff.beginTakeover({ user: { id: 'u1' }, conversationId: 'chat1', kind: 'password' });
  const observation = livePage.observePage;
  livePage.observePage = async () => { throw new Error('must not observe during takeover'); };
  try {
    assert.equal((await live.liveScreenshot(owner())).refused, true);
    assert.match(JSON.stringify(await tool('computer_screenshot').execute()), /loginHandoff/);
    assert.equal((await live.liveAct({ ...owner(), toolName: 'computer_click', action: { type: 'click', x: 1, y: 2 } })).refused, true);
    assert.equal(commands.length + pageActions.length, 0);
  } finally { livePage.observePage = observation; }
});
test('failed observation prevents action rather than guessing where to type', async () => {
  page = null;
  assert.equal((await tool('computer_type').execute({ text: 'Lima' })).ok, false);
  assert.equal(commands.length + pageActions.length, 0);
});
test('upstream execution failure is not reported as completed activity', async () => {
  fail = true;
  const r = await tool('computer_click').execute({ x: 1, y: 2 });
  assert.equal(r.ok, false);
});
test('aborted actions do not execute', async () => {
  const c = new AbortController(); c.abort();
  assert.equal((await tool('computer_click').execute({ x: 1, y: 2 }, { signal: c.signal })).ok, false);
  assert.equal(commands.length + pageActions.length, 0);
});
test('model arguments cannot select another user or conversation', async () => {
  await tool('computer_click').execute({ x: 1, y: 2, userId: 'victim', conversationId: 'victim-chat' });
  assert.match(pageActions[0].session.sessionKey, /u1_c_chat1/);
});
test('activity and desktop are isolated by BOTH member and chat', async () => {
  await tool('computer_click', owner('a', 'shared')).execute({ x: 1, y: 2 });
  await tool('computer_type', owner('b', 'shared')).execute({ text: 'Lima' });
  const a = resolveSessionIdentity({ id: 'a' }, 'shared', env);
  const b = resolveSessionIdentity({ id: 'b' }, 'shared', env);
  assert.notEqual(pageActions[0].session.sessionId, pageActions[1].session.sessionId);
  assert.equal(live.getActivity(a.sessionKey).lastAction, 'computer_click');
  assert.equal(live.getActivity(b.sessionKey).lastAction, 'computer_type');
  assert.equal(live.getActivity('shared'), null);
});
test('tools are flag gated and include scroll plus keyboard', () => {
  assert.deepEqual(chat.buildChatComputerTools({ env: { NODE_ENV: 'test' } }), []);
  for (const n of ['computer_scroll', 'computer_keypress', 'computer_navigate']) assert.ok(tool(n));
});
test('malformed input is refused before mutation', async () => {
  assert.equal((await tool('computer_click').execute({ button: 'side' })).ok, false);
  assert.equal((await tool('computer_type').execute({ text: '' })).ok, false);
  assert.throws(() => live.scrollAction({ direction: 'diagonal' }));
  assert.throws(() => live.keypressAction({}));
  assert.equal(commands.length + pageActions.length, 0);
});


test('text-only chat observation does not request or depend on unused desktop pixels', async () => {
  shot = '';
  const result = await tool('computer_screenshot').execute();
  assert.equal(result.ok, true);
  assert.match(result.text, /Ciudad.*50,150/);
  assert.equal(result.__f7Image, undefined);
  assert.equal(commands.length, 0, 'text-only observation must not execute a screenshot command');
});

test('text-only chat observation detects a new password handoff before returning page content', async () => {
  page = { ...page, focused: { type: 'password' }, text: 'Inicia sesión. Contraseña. Private fixture value' };
  const result = await tool('computer_screenshot').execute();
  assert.match(JSON.stringify(result), /loginHandoff/);
  assert.ok(!JSON.stringify(result).includes('Private fixture value'));
  assert.equal(commands.length + pageActions.length, 0);
});

test('agent navigation only uses public links and safe queries and never exports transport details', async t => {
  const original = livePage.navigatePage;
  t.after(() => { livePage.navigatePage = original; });
  const seen = [];
  livePage.navigatePage = async (_session, url) => {
    seen.push(url);
    if (url.includes('/failure')) throw new Error('driver: https://private.example/?sig=FICTICIO');
    return { ok: true, url: 'https://destino.example.org/doc?token=FICTICIO#privado' };
  };
  const navigate = url => tool('computer_navigate').execute({ url });
  for (const url of ['http://127.0.0.1/', 'http://intranet/', 'https://example.org/?code=FICTICIO',
    'https://example.org:7777', 'correo demo@example.org', 'https://example.org/?q=token%3DFICTICIO']) {
    const result = await navigate(url);
    assert.equal(result.ok, false, url);
    assert.doesNotMatch(JSON.stringify(result), /FICTICIO/);
  }
  assert.equal(seen.length, 0);
  const result = await navigate('Perú');
  assert.equal(result.ok, true);
  assert.deepEqual(seen, ['https://www.google.com/search?q=Per%C3%BA']);
  assert.doesNotMatch(JSON.stringify(result), /FICTICIO|privado/);
  assert.equal(result.result.url, 'https://destino.example.org/');
  const failure = await navigate('https://atlas.example.org/failure');
  assert.equal(failure.ok, false);
  assert.doesNotMatch(JSON.stringify(failure), /FICTICIO|driver/);
});

test('page context, recent activity, tool events and cached handoffs omit private URL components', async () => {
  const url = 'https://atlas.example.org/plan?access_token=FICTICIO#privado';
  page = { ...page, url, title: 'Atlas ' + url, text: 'Origen ' + url,
    controls: [{ label: 'Fuente ' + url, type: 'button', x: 10, y: 10 }] };
  const events = [];
  const result = await tool('computer_screenshot').execute({}, { onEvent: e => events.push(e) });
  assert.equal(result.ok, true);
  assert.equal(result.url, 'https://atlas.example.org/');
  assert.match(result.text, /Fuente/);
  const identity = resolveSessionIdentity({ id: 'u1' }, 'chat1', env);
  const activity = live.getActivity(identity.sessionKey);
  const last = handoff.getLastObserve(identity);
  assert.ok(activity && last && events.length);
  assert.doesNotMatch(JSON.stringify({ result, events, last, activity }), /FICTICIO|privado/);
});
