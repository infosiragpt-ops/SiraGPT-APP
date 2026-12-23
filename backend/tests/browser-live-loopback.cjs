'use strict';

// Optional local browser gate, run in its own test process. No remote website,
// credentials, customer profile or real Docker Engine is involved.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { desktop } = require('./helpers/local-desktop.cjs');
const live = require('../src/services/computer/live-page');
const { ensureSession } = require('../src/services/computer/persistent');
const { liveAct } = require('../src/services/computer/live-actions');

const query = 'mapa solar en Perú';
const atlas = 'https://atlas.example.org/informe';
const other = 'https://atlas.example.org/archivo';

function pages(url) {
  if (url.hostname === 'www.google.com' && url.pathname === '/search' && url.searchParams.get('q') === query) {
    return '<!doctype html><title>Resultados de prueba</title><h1>Resultados solares</h1><a href="' + atlas + '">Abrir el atlas</a>';
  }
  if (url.href === atlas) return '<!doctype html><title>Informe del atlas</title><h1>Mapa solar</h1>' +
    '<form onsubmit="event.preventDefault();document.querySelector(\'output\').textContent=\'Resultado para \'+this.city.value">' +
    '<label>Ciudad<input name="city"></label><button>Buscar ciudad</button></form><output></output>';
  if (url.href === other) return '<!doctype html><title>Archivo de prueba</title><p>Segunda pestaña</p>';
  return null;
}

test('the browser API and agent share one real local Chromium tab, history and form', { timeout: 75_000 }, async t => {
  const { context, app, env, visits, userId, conversationId } = await desktop(t, pages);
  const root = '/api/agent-computer';
  const client = (verb, path, viewer = userId) => request(app)[verb](root + path).set('fixture-viewer', viewer);
  await client('post', '/sessions', '').send({ conversationId }).expect(401);
  const opened = await client('post', '/sessions').send({ conversationId }).expect(201);
  const session = await ensureSession({ userId, conversationId, env });
  const scope = { conversationId, sessionId: opened.body.sessionId };
  assert.equal(session.sessionId, scope.sessionId);
  const observe = () => live.observePage(session, env);
  const state = async () => (await client('get', '/activity').query({ ...scope, browser: '1' }).expect(200)).body.browser;
  const action = async (type, tabId) => (await client('post', '/action')
    .send({ ...scope, action: { type, tabId } }).expect(200)).body.browser;
  const navigate = async (url, tabId) => (await client('post', '/navigate').send({ ...scope, url, tabId }).expect(200)).body;
  const userAction = async (toolName, input) => {
    const response = await liveAct({ userId, conversationId, toolName, action: input, env });
    assert.equal(response.ok, true);
  };
  const click = async label => {
    const control = (await observe()).controls.find(c => c.label === label);
    assert.ok(control, 'target visible on the live page');
    await userAction('computer_click', { type: 'click', x: control.x, y: control.y, button: 'left' });
  };

  const first = (await state()).activeTabId;
  assert.ok(first);
  const results = await navigate(query, first);
  assert.equal(results.sessionId, session.sessionId);
  assert.equal(new URL(results.url).searchParams.get('q'), query);
  assert.equal(visits.length, 1);
  assert.equal((await observe()).title, 'Resultados de prueba');
  await click('Abrir el atlas');
  const browserTab = context.pages()[0];
  await browserTab.waitForURL(atlas);
  assert.equal((await state()).activeTabId, first);
  await click('Ciudad');
  await userAction('computer_type', { type: 'type', text: 'Arequipa' });
  assert.equal(await browserTab.locator('input').inputValue(), 'Arequipa');
  const source = tabId => client('get', '/browser-source').query({ ...scope, tabId });
  const beforeSource = visits.slice();
  const confirmed = await source(first).expect(200);
  assert.deepEqual(confirmed.body, { ok: true, ...scope, userId, tabId: first, url: atlas });
  assert.match(confirmed.headers['cache-control'], /no-store/);
  assert.deepEqual(visits, beforeSource);
  assert.doesNotMatch(JSON.stringify(await observe()), /Arequipa/, 'an unsent form value must stay private');
  await userAction('computer_keypress', { type: 'keypress', keys: ['Enter'] });
  assert.match((await observe()).text, /Resultado para Arequipa/);
  assert.equal((await action('browser_back', first)).tabs[0].title, 'Resultados de prueba');
  assert.equal((await action('browser_forward', first)).tabs[0].url, atlas);
  assert.equal((await action('browser_reload', first)).tabs[0].title, 'Informe del atlas');

  const fresh = await action('browser_tab_create');
  const second = fresh.activeTabId;
  assert.notEqual(first, second);
  assert.equal(fresh.tabs.length, 2);
  await navigate(other, second);
  assert.equal((await observe()).title, 'Archivo de prueba');
  await source(first).expect(409);
  assert.equal((await source(second).expect(200)).body.url, other);
  assert.equal((await state()).activeTabId, second);
  const previous = await action('browser_tab_select', first);
  assert.equal(previous.activeTabId, first);
  assert.deepEqual(previous.tabs.map(tab => tab.id), [first, second]);
  assert.equal((await observe()).title, 'Informe del atlas');
  const closed = await action('browser_tab_close', second);
  assert.equal(closed.tabs.length, 1);
  assert.equal(closed.activeTabId, first);

  const before = visits.slice();
  await source(second).expect(404);
  const stale = await client('post', '/navigate').send({ ...scope, url: other, tabId: second }).expect(404);
  assert.equal(stale.body.error, 'browser_tab_missing');
  for (const [viewer, chat] of [['another-reader', conversationId], [userId, 'another-chat']]) {
    const denied = await client('post', '/navigate', viewer).send({ ...scope, conversationId: chat, url: other, tabId: first });
    assert.ok([403, 409].includes(denied.status));
    assert.equal(denied.body.error, 'isolation_required');
    const hidden = await client('get', '/activity', viewer).query({ ...scope, conversationId: chat, browser: '1' });
    assert.ok([403, 409].includes(hidden.status));
    assert.equal(hidden.body.browser, undefined);
    const privateSource = await client('get', '/browser-source', viewer)
      .query({ ...scope, conversationId: chat, tabId: first });
    assert.ok([403, 409].includes(privateSource.status));
    assert.doesNotMatch(JSON.stringify(privateSource.body), /example\.org|Arequipa/);
  }
  assert.deepEqual(visits, before);
  assert.equal(browserTab.url(), atlas);
  assert.equal(context.pages().length, 1);
});

test('a change of tab, page, focused node or click target after observation must cancel the original input', { timeout: 75_000 }, async t => {
  const { context, env, userId, conversationId } = await desktop(t, pages);
  const first = context.pages()[0];
  await first.goto(atlas);
  const second = await context.newPage();
  await second.goto(atlas); // Deliberately indistinguishable URL, title and field labels.
  const original = live.actPage;
  t.after(() => { live.actPage = original; });
  const owner = { userId, conversationId, env };
  const firstInput = first.locator('input');
  const secondInput = second.locator('input');
  for (const scenario of ['switch', 'reload', 'focus', 'node', 'attributes', 'click']) {
    await t.test(scenario, async () => {
      await second.bringToFront();
      await secondInput.fill('');
      await secondInput.focus();
      await first.bringToFront();
      await first.goto(atlas);
      await firstInput.fill('');
      await firstInput.focus();
      await first.evaluate(() => {
        window.clicks = 0;
        document.querySelector('form').onsubmit = event => { event.preventDefault(); window.clicks++; };
      });
      const button = await first.locator('button').boundingBox();
      let calls = 0;
      live.actPage = async (...args) => {
        calls++;
        if (scenario === 'switch') await second.bringToFront();
        else if (scenario === 'reload') { await first.reload(); await firstInput.focus(); }
        else if (scenario === 'focus') await first.locator('button').focus();
        else if (scenario === 'attributes') await firstInput.evaluate(input => { input.name = 'changed'; });
        else await first.evaluate(selector => {
          const el = document.querySelector(selector);
          const replacement = el.cloneNode(true);
          el.replaceWith(replacement);
          if (selector === 'input') replacement.focus();
        }, scenario === 'click' ? 'button' : 'input');
        return original(...args);
      };
      const action = scenario === 'click' ? { type: 'click', x: Math.round(button.x + 5), y: Math.round(button.y + 5) }
        : { type: 'type', text: 'Texto de prueba' };
      const outcome = await liveAct({ ...owner, toolName: scenario === 'click' ? 'computer_click' : 'computer_type', action })
        .catch(error => ({ ok: false, code: error.code }));
      assert.equal(calls, 1);
      assert.equal(await firstInput.inputValue(), '');
      assert.equal(await secondInput.inputValue(), '');
      assert.equal(await first.evaluate(() => window.clicks || 0), 0);
      assert.equal(outcome.ok, false);
      assert.equal(outcome.code, 'browser_context_changed');
      assert.doesNotMatch(JSON.stringify(outcome), /Texto de prueba|example\.org/);
    });
  }
});

test('a browser input is single-use, abortable and gives way to manual takeover', { timeout: 60_000 }, async t => {
  const { context, env, userId, conversationId } = await desktop(t, pages);
  const handoff = require('../src/services/computer/login-handoff');
  handoff.resetTakeoverForTests();
  const original = live.actPage;
  t.after(() => { handoff.resetTakeoverForTests(); live.actPage = original; });
  const page = context.pages()[0];
  await page.goto(atlas);
  const input = page.locator('input');
  await input.focus();
  const owner = { userId, conversationId, env, toolName: 'computer_type' };
  const call = (text, signal) => liveAct({ ...owner, signal, action: { type: 'type', text } });
  let replay, retries = 0;
  live.actPage = async (...args) => {
    retries++;
    const first = original(...args);
    replay = await original(...args).catch(error => error.code);
    return first;
  };
  assert.equal((await call('una vez')).ok, true);
  assert.equal(retries, 1);
  assert.equal(replay, 'browser_context_changed');
  assert.equal(await input.inputValue(), 'una vez');
  const abort = new AbortController();
  live.actPage = async (...args) => { abort.abort(); return original(...args); };
  await assert.rejects(call('omitido', abort.signal), error => error.name === 'AbortError');
  assert.equal(await input.inputValue(), 'una vez');
  live.actPage = async (...args) => {
    handoff.beginTakeover({ conversationId, user: { id: userId }, kind: 'password' });
    return original(...args);
  };
  await assert.rejects(call('omitido'), error => error.code === 'browser_context_changed');
  assert.equal(await input.inputValue(), 'una vez');
  assert.equal((await call('omitido')).refused, true);
  assert.equal(await input.inputValue(), 'una vez');
});

test('the chat observation excludes unsent edits and exposes useful public text and labels', { timeout: 60_000 }, async t => {
  const { context, env, userId, conversationId } = await desktop(t, pages);
  const owner = { userId, conversationId, env };
  const tab = context.pages()[0];
  await tab.goto(atlas);
  await tab.setContent('<!doctype html><title>Formulario de prueba</title><p>Informe <b>público</b></p>' +
    '<p hidden>privado-1</p><script>/* privado-2 */</script><p style="visibility:hidden">privado-3</p>' +
    '<label>Texto breve<input value="privado-4"></label>' +
    '<label>Nota larga<textarea>privado-5</textarea></label>' +
    '<div aria-label="Redacción" role="textbox" contenteditable="true"><b>privado-6</b></div>' +
    '<div contenteditable>privado-7<button>privado-8</button></div>' +
    '<div role="textbox">privado-9</div><div aria-hidden="true"><button>privado-10</button></div>' +
    '<select aria-label="Elegir"><option selected>privado-11</option></select>' +
    '<button>Continuar</button>');
  await tab.locator('textarea').focus();
  const session = await ensureSession(owner);
  const peek = await live.observePage(session, env);
  assert.match(peek.text, /Informe público/);
  assert.doesNotMatch(JSON.stringify(peek), /privado-/);
  assert.equal(peek.focused.label, 'Nota larga');
  for (const name of ['Texto breve', 'Nota larga', 'Redacción', 'Elegir', 'Continuar']) {
    assert.ok(peek.controls.some(c => c.label === name), name);
  }
  const tools = require('../src/services/computer/chat-computer-tools').buildChatComputerTools(owner);
  const shot = await tools.find(tool => tool.name === 'computer_screenshot').execute();
  assert.equal(shot.ok, true);
  assert.match(shot.text, /Informe público/);
  assert.doesNotMatch(JSON.stringify(shot), /privado-/);
});

test('typing requires editable focus, rejects opaque frames and respects a handoff', { timeout: 60_000 }, async t => {
  const { context, env, userId, conversationId } = await desktop(t, pages);
  const handoff = require('../src/services/computer/login-handoff');
  handoff.resetTakeoverForTests();
  t.after(() => handoff.resetTakeoverForTests());
  const owner = { userId, conversationId, env };
  const page = context.pages()[0];
  await page.goto(atlas);
  await page.setContent('<!doctype html><title>Prueba</title>' +
    '<button>Continuar</button><input readonly><input type="checkbox"><input style="opacity:0">' +
    '<select><option>Ciudad</option></select><textarea></textarea><div contenteditable="plaintext-only"></div>' +
    '<iframe srcdoc="<input>"></iframe><input type="password">');
  const type = () => liveAct({ ...owner, toolName: 'computer_type', action: { type: 'type', text: 'Quito' } });
  for (const selector of ['body', 'button', '[readonly]', '[type="checkbox"]', '[style]', 'select']) {
    await t.test(selector, async () => {
      await page.locator(selector).focus();
      await assert.rejects(type(), { code: 'browser_input_unavailable' });
    });
  }
  for (const selector of ['textarea', '[contenteditable]']) {
    await page.locator(selector).focus();
    assert.equal((await type()).ok, true);
  }
  assert.equal(await page.locator('textarea').inputValue(), 'Quito');
  assert.equal(await page.locator('[contenteditable]').textContent(), 'Quito');
  const area = page.locator('textarea');
  await area.fill('');
  await area.evaluate(el => { el.maxLength = 2; });
  await assert.rejects(type(), { code: 'browser_input_unconfirmed' });
  assert.equal(await area.inputValue(), 'Qu');
  await area.fill('');
  await area.evaluate(el => {
    el.maxLength = 100;
    el.addEventListener('beforeinput', event => event.preventDefault());
  });
  await assert.rejects(type(), { code: 'browser_input_unconfirmed' });
  assert.equal(await area.inputValue(), '');
  const nested = page.frameLocator('iframe').locator('input');
  await nested.focus();
  await assert.rejects(type(), { code: 'browser_input_unavailable' });
  await assert.rejects(liveAct({ ...owner, toolName: 'computer_keypress', action: { type: 'keypress', keys: ['X'] } }),
    { code: 'browser_input_unavailable' });
  assert.equal(await nested.inputValue(), '');
  await page.locator('[type="password"]').focus();
  assert.equal((await type()).refused, true);
  assert.equal(await page.locator('[type="password"]').inputValue(), '');
});

test('panel presentation, real viewport resize and restoration with a simulated X11 clip', { timeout: 50_000 }, async t => {
  const { context, env, userId, conversationId, clips } = await desktop(t, pages);
  const session = await ensureSession({ userId, conversationId, env });
  const tab = context.pages()[0];
  await tab.goto(atlas);
  const size = () => tab.evaluate(() => [innerWidth, innerHeight]);
  const start = await size();
  const act = (type, extra) => live.browserAction(session, { type, ...extra }, env);
  const open = await act('browser_present');
  try {
    for (const [width, height] of [[613, 721], [361, 598]]) {
      const state = await act('browser_resize', { tabId: open.activeTabId, width, height });
      assert.equal(state.activeTabId, open.activeTabId);
      assert.deepEqual(state.viewport, { width, height });
      assert.deepEqual(await size(), [width, height]);
      assert.deepEqual(clips.at(-1), [width, height]);
      assert.equal(await live.activePageAddress(session, open.activeTabId, env), atlas);
    }
  } finally { await act('browser_restore'); }
  assert.deepEqual(clips.at(-1), null);
  assert.deepEqual(await size(), start);
});

test('live tool loop uses one tab, asks before writes and does not retain the form value in its receipt', { timeout: 75_000 }, async t => {
  const { context, userId, conversationId: chatId, visits } = await desktop(t, pages);
  const { PassThrough } = require('node:stream');
  const { runAgenticChat } = require('../src/services/agentic-chat-stream');
  const { resolvePermission } = require('../src/services/agent-harness/permission-manager');
  const { LIVE_BROWSER_TOOLS } = require('../src/services/computer/browser-policy');
  const tab = context.pages()[0];
  const text = 'Ciudad Ficticia 71';
  const res = new PassThrough();
  const events = [], grants = [], requests = [];
  const errors = [];
  res.on('data', chunk => {
    for (const line of chunk.toString().split('\n')) {
      if (!line.startsWith('data: {')) continue;
      const event = JSON.parse(line.slice(6));
      events.push(event);
      if (event.type !== 'permission_request') continue;
      grants.push(event.name);
      setImmediate(async () => {
        try {
          assert.equal(event.allowChatScope, false);
          assert.equal((await resolvePermission({ permissionId: event.permissionId, userId: 'other', decision: 'allow' })).ok, false);
          assert.equal((await resolvePermission({ permissionId: event.permissionId, userId, decision: 'allow' })).ok, true);
        } catch (err) {
          errors.push(err.message);
          resolvePermission({ permissionId: event.permissionId, userId, decision: 'deny' });
        }
      });
    }
  });
  // Synthetic OpenAI replies, real tool execution. Coordinates are taken from
  // the model's actual preceding observation, not from the page test handle.
  const order = ['computer_navigate', 'computer_screenshot', 'computer_click',
    'computer_type', 'computer_keypress', 'computer_screenshot', 'finalize'];
  const openai = { chat: { completions: { create: async body => {
    const name = order[requests.length];
    const offered = (body.tools || []).map(tool => tool.function.name);
    const previous = body.messages.filter(m => m.role === 'tool').at(-1)?.content || '';
    const choice = body.tool_choice?.function?.name;
    requests.push(name);
    if (!name || !offered.includes(name) || offered.some(n => n.startsWith('browser_')) ||
        !LIVE_BROWSER_TOOLS.every(n => offered.includes(n)) || (choice && choice !== name)) {
      errors.push({ name, choice, missing: LIVE_BROWSER_TOOLS.filter(n => !offered.includes(n)) });
      throw new Error('unexpected browser selection');
    }
    let args = {};
    if (name === 'computer_navigate') args = { url: atlas };
    if (name === 'computer_click') {
      const point = previous.match(/input .{0,2}Ciudad.{0,2} @ (\d+),(\d+)/);
      if (!point) {
        errors.push('no city control in model context');
        throw new Error('missing coordinates');
      }
      args = { x: Number(point[1]), y: Number(point[2]) };
    }
    if (name === 'computer_type') args = { text };
    if (name === 'computer_keypress') args = { key: 'Enter' };
    if (name === 'finalize') {
      if (!previous.includes('Resultado para ' + text)) errors.push('missing verified result');
      args = { answer: 'Verifiqué que el formulario devolvió un resultado en la página de prueba.' };
    }
    return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{
      id: 'browser_' + requests.length, type: 'function', function: { name, arguments: JSON.stringify(args) },
    }] } }] };
  } } } };
  const result = await runAgenticChat({
    openai, model: 'gpt-4o-mini', provider: 'openai', signal: AbortSignal.timeout(42_000), res,
    userQuery: 'Usa el navegador integrado para abrir ' + atlas + ', escribe una ciudad ficticia en Ciudad y pulsa Enter.',
    selection: { intent: 'web_search' }, webSearchIntent: { tool: 'web_search', force: true },
    toolContext: { userId, chatId, permission: 'protected' }, maxSteps: 9, maxRuntimeMs: 42_000,
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(requests, order);
  assert.deepEqual(grants, ['computer_click', 'computer_type', 'computer_keypress']);
  assert.deepEqual(visits, [atlas]);
  assert.equal(context.pages().length, 1);
  assert.equal(await tab.locator('output').textContent(), 'Resultado para ' + text);
  const steps = result.agentRun.steps.filter(s => s.type === 'tool_call');
  assert.deepEqual(steps.map(s => s.toolName), order.slice(0, -1));
  assert.ok(steps.every(s => s.status === 'completed'));
  assert.ok(events.some(e => e.type === 'permission_request' && e.name === 'computer_type' && e.args.includes(text)));
  assert.deepEqual([...new Set(events.filter(e => e.type !== 'permission_request' && JSON.stringify(e).includes(text))
    .map(e => e.type || 'text'))], []);
  assert.equal(JSON.stringify(result.agentRun).includes(text), false);
});

test('protected review is bound to its tab, exact DOM target and form intent before approval', { timeout: 70_000 }, async t => {
  const { context, userId, conversationId: chatId, env, visits } = await desktop(t, pages);
  const { createAgentEventStream } = require('../src/services/agent-harness/event-stream');
  const { createToolRegistry } = require('../src/services/agent-harness/tool-registry');
  const permissions = require('../src/services/agent-harness/permission-manager');
  const { buildChatComputerTools } = require('../src/services/computer/chat-computer-tools');
  const session = await ensureSession({ userId, conversationId: chatId, env });
  const tab = context.pages()[0];
  const alternate = await context.newPage();
  await alternate.goto(atlas);
  const ctx = { userId, chatId };
  const run = async (name, args, change, decision = 'allow') => {
    const controller = new AbortController();
    const { promise, resolve } = Promise.withResolvers();
    const frames = [];
    const events = createAgentEventStream({
      registry: createToolRegistry(), permission: permissions,
      ctxInfo: { userId, chatId, composerPermission: 'protected' },
      write(frame) {
        frames.push(frame);
        if (frame.type === 'permission_request') resolve(frame);
      },
    });
    const tool = events.wrapTools(buildChatComputerTools({ userId, conversationId: chatId, env }))
      .find(item => item.name === name);
    const command = tool.execute(args, { ...ctx, signal: controller.signal })
      .catch(err => ({ ok: false, error: err.code || err.message }));
    try {
      const permit = await Promise.race([promise, command.then(() => null)]);
      assert.ok(permit, 'the browser action has a live review');
      // The pending review must never hold the browser operation queue.
      await live.browserState(session, env, AbortSignal.timeout(3500));
      await change();
      const approve = () => permissions.resolvePermission({ permissionId: permit.permissionId, userId, decision: 'allow' });
      if (decision === 'abort') {
        controller.abort();
        assert.equal((await approve()).ok, false);
      } else {
        assert.equal((await permissions.resolvePermission({ permissionId: permit.permissionId, userId, decision })).ok, true);
        assert.equal((await approve()).ok, false, 'each decision is single-use');
      }
      const result = await command;
      return { result, permit, frames, trace: events.finish() };
    } finally {
      controller.abort();
      permissions.resetForTests();
    }
  };
  await t.test('observation text is limited to the model context', async () => {
    await tab.bringToFront();
    await tab.goto(atlas);
    const notifications = [];
    const tool = buildChatComputerTools({ userId, conversationId: chatId, env }).find(t => t.name === 'computer_screenshot');
    const response = await tool.execute({}, { ...ctx, onEvent: e => notifications.push(e) });
    assert.match(response.text, /Mapa solar/);
    assert.equal(notifications.length, 1);
    assert.doesNotMatch(JSON.stringify(notifications), /Mapa solar|Ciudad|atlas/);
  });
  const text = 'DatoFicticio63';
  for (const kind of ['switch', 'reload', 'replace', 'purpose', 'manual', 'refocus', 'submit', 'relabel', 'override', 'default', 'label', 'abort', 'deny', 'allow']) {
    await t.test(kind, async () => {
      await alternate.bringToFront();
      await alternate.goto(atlas);
      await tab.bringToFront();
      await tab.goto(atlas);
      await tab.locator('input').focus();
      await tab.waitForFunction(() => document.hasFocus() && document.activeElement?.localName === 'input');
      assert.equal(await alternate.evaluate(() => document.hasFocus()), false);
      const pt = await tab.locator('button').boundingBox();
      const click = { x: Math.round(pt.x + pt.width / 2), y: Math.round(pt.y + pt.height / 2) };
      const [name, args] = ['submit', 'default'].includes(kind) ? ['computer_keypress', { key: 'Enter' }]
        : ['relabel', 'override'].includes(kind) ? ['computer_click', click] : ['computer_type', { text }];
      const before = visits.length;
      const { result, permit, frames, trace } = await run(name, args, async () => {
        if (kind === 'switch') {
          await alternate.bringToFront();
          await alternate.locator('input').focus();
        }
        if (kind === 'reload') {
          await tab.reload();
          await tab.locator('input').focus();
        }
        if (kind === 'replace') {
          await tab.locator('input').evaluate(el => el.replaceWith(el.cloneNode(true)));
          await tab.locator('input').focus();
        }
        if (kind === 'purpose') await tab.locator('input').evaluate(el => el.name = 'destinatario');
        if (kind === 'manual') await tab.locator('input').fill('Escrito por mí');
        if (kind === 'refocus') {
          await tab.locator('button').focus();
          await tab.locator('input').focus();
        }
        if (kind === 'submit') await tab.locator('form').evaluate(el => el.action = '/reservar');
        if (kind === 'relabel') await tab.locator('button').evaluate(el => el.textContent = 'Enviar pago');
        if (kind === 'override') await tab.locator('button').evaluate(el => el.formAction = '/otra-consulta');
        if (kind === 'default') await tab.locator('button').evaluate(el => el.textContent = 'Confirmar otro paso');
        if (kind === 'label') await tab.locator('label').evaluate(el => el.firstChild.textContent = 'Nombre del destinatario');
        if (kind === 'allow') args.text = 'PropuestaCambiada';
      }, ['deny', 'abort'].includes(kind) ? kind : 'allow');
      const accepted = kind === 'allow';
      assert.equal(await tab.locator('input').inputValue(), accepted ? text : kind === 'manual' ? 'Escrito por mí' : '');
      assert.equal(await alternate.locator('input').inputValue(), '');
      assert.equal(await tab.locator('output').textContent(), '');
      assert.equal(result.ok, accepted);
      assert.equal(visits.length, before + (kind === 'reload' ? 1 : 0));
      if (kind === 'abort') assert.equal(trace.steps.at(-1).status, 'interrupted');
      else if (kind !== 'deny' && !accepted) assert.equal(result.error, 'browser_context_changed');
      assert.equal(permit.allowChatScope, false);
      assert.doesNotMatch(JSON.stringify([trace, frames.filter(e => e.type !== 'permission_request')]), /DatoFicticio63|Escrito por mí/);
      if (kind === 'allow') assert.deepEqual(JSON.parse(permit.args), { site: 'https://atlas.example.org', text });
    });
  }
});

test('interactive find scrolls only the requested foreground tab and returns geometry without page text', { timeout: 60_000 }, async t => {
  const html = '<!doctype html><title>Texto local</title><h1>En<span>ergía</span>  solar</h1>' +
    '<p style="display:none">energía solar</p><div hidden>energía solar</div>' +
    '<form><label>Ciudad<input value="energía solar"></label><textarea>energía solar</textarea></form>' +
    '<div contenteditable="true">energía solar</div><p>energía</p><p>solar</p>' +
    '<p style="opacity:0">energía solar</p><iframe srcdoc="energía solar"></iframe>' +
    '<p style="margin-top:1800px"><b>ENERGÍA</b>&nbsp;SOLAR</p><p>caña y casa [A].*</p>' +
    '<script>window.secret="energía solar";window.find=()=>{throw Error("untrusted")};' +
    'document.createTreeWalker=()=>{throw Error("untrusted")};' +
    'window.keyCount=0;window.onkeydown=()=>{window.keyCount++}</script>';
  const { context, app, visits, userId, conversationId } = await desktop(t, () => html);
  const client = (verb, path, viewer = userId) => request(app)[verb]('/api/agent-computer' + path).set('fixture-viewer', viewer);
  const opened = await client('post', '/sessions').send({ conversationId }).expect(201);
  const scope = { conversationId, sessionId: opened.body.sessionId };
  const page = context.pages()[0];
  await page.goto(atlas);
  await page.locator('input').focus();
  const state = (await client('get', '/activity').query({ ...scope, browser: '1' }).expect(200)).body.browser;
  const tabId = state.activeTabId;
  const visitsBefore = visits.slice();
  const digest = value => require('node:crypto').createHash('sha256').update(value).digest('hex');
  const body = { ...scope, tabId, query: 'energia solar', index: 0, addressHash: digest(atlas) };
  const find = (extra, viewer) => client('post', '/browser-find', viewer).send({ ...body, ...extra });
  const response = await find().expect(200);
  assert.match(response.headers['cache-control'], /no-store/);
  const { result, ...header } = response.body;
  assert.deepEqual(header, { ok: true, userId, ...scope, tabId });
  assert.doesNotMatch(JSON.stringify(result), /solar|energ|Ciudad|secret|https|atlas/i);
  assert.equal(result.count, 2);
  assert.equal(result.index, 0);
  assert.equal(result.truncated, false);
  assert.ok(result.boxes.length >= 2);
  assert.ok(result.boxes.every(rect => rect.x >= 0 && rect.y >= 0 && rect.width > 0 && rect.height > 0));
  const next = (await find({ index: -1 }).expect(200)).body.result;
  assert.equal(next.index, 1);
  assert.ok(next.boxes.length);
  assert.ok(await page.evaluate(() => scrollY > 0));
  assert.equal((await find({ index: 2 }).expect(200)).body.result.index, 0);
  assert.equal((await find({ query: 'cana' }).expect(200)).body.result.count, 0);
  assert.equal((await find({ query: '[A].*' }).expect(200)).body.result.count, 1);
  assert.equal(await page.locator('input').inputValue(), 'energía solar');
  assert.deepEqual(await page.evaluate(() => [document.activeElement.tagName, getSelection().toString(), window.keyCount]), ['INPUT', '', 0]);
  assert.deepEqual(visits, visitsBefore);
  const position = await page.evaluate(() => scrollY);
  for (const invalid of [{ query: '' }, { query: 'x'.repeat(161) }, { query: {} }, { index: 1.5 }, { index: -2 }, { addressHash: 'x' }, { tabId: '' }]) {
    await find(invalid).expect(400);
  }
  await find({}, '').expect(401);
  for (const blocked of [find({ conversationId: 'other' }), find({}, 'stranger'), find({ addressHash: digest(other) })]) {
    const denied = await blocked;
    assert.ok([403, 409].includes(denied.status));
    assert.equal(denied.body.result, undefined);
  }
  const handoff = require('../src/services/computer/login-handoff');
  try {
    handoff.beginTakeover({ user: { id: userId }, conversationId, kind: 'password' });
    await find().expect(409);
  } finally { handoff.resetTakeoverForTests(); }
  await page.evaluate(() => history.pushState({}, '', '/otra'));
  await find().expect(409);
  await page.evaluate(() => history.replaceState({}, '', '/informe'));
  const second = await context.newPage();
  await second.goto(atlas);
  await second.bringToFront();
  await find().expect(409);
  assert.equal(await page.evaluate(() => scrollY), position);
  assert.equal(await second.evaluate(() => scrollY), 0);
  await page.bringToFront();
  await page.setContent('<p>' + 'sol '.repeat(800) + '</p>');
  const many = (await find({ query: 'sol' }).expect(200)).body.result;
  assert.equal(many.count, 500);
  assert.equal(many.truncated, true);
});
