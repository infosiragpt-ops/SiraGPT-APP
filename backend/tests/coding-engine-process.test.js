'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { WebSocketServer } = require('ws');

const { createEngineHost } = require('../src/services/codex/engine/host');
const { createPeer } = require('../src/services/codex/engine/rpc');
const { openWorkspaceLink } = require('../src/services/codex/engine/workspace-link');
const { createEngineBridge } = require('../../scripts/code-runner-utils');

const AGENT = path.resolve(__dirname, '../../scripts/code-runner-workspace-agent.js');
// The timers of the host do not keep a process alive by themselves.
const alive = setInterval(() => {}, 1_000);
test.after(() => clearInterval(alive));
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const until = async (ready) => { for (let i = 0; i < 2_000 && !ready(); i++) await pause(10); assert.ok(ready()); };

// ── The process ──

/** The other side of the channel, in this process. */
function fakeEngine(methods, { ready = true } = {}) {
  const children = [];
  const forkProcess = (_bundle, _args, { env }) => {
    const child = Object.assign(new EventEmitter(), { connected: true, env });
    const peer = createPeer({ send: (message) => setImmediate(() => child.emit('message', structuredClone(message))), methods: { stop: () => true, ...methods } });
    child.peer = peer;
    child.send = (message) => { setImmediate(() => peer.receive(structuredClone(message))); };
    child.kill = child.disconnect = () => {
      if (!child.connected) return;
      child.connected = false;
      setImmediate(() => child.emit('exit', 0, null));
    };
    children.push(child);
    if (ready) setImmediate(() => peer.notify('ready', {}));
    return child;
  };
  return { children, forkProcess };
}
const silent = { warn() {}, error() {} };
const handlers = (more) => ({ project: { id: 'p1', authorize: async () => {} }, model: async () => ({}), gate: async () => ({ allow: true }), tool: async () => ({ text: '' }), onEvent() {}, ...more });
const turnOf = (host, key, more = {}) => host.run({ key, options: {}, turn: {}, handlers: handlers(), ...more });

test('the engine gets no secret of the backend, and one process serves every chat', async (t) => {
  process.env.CLAVE_DE_PRUEBA = 'secreta';
  t.after(() => { delete process.env.CLAVE_DE_PRUEBA; });
  const { children, forkProcess } = fakeEngine({ prompt: async ({ key }) => ({ outcome: 'succeeded', key }) });
  const host = createEngineHost({ bundle: __filename, forkProcess, log: silent });
  const answers = await Promise.all([turnOf(host, 'a'), turnOf(host, 'b')]);
  assert.deepEqual(answers.map(({ key }) => key), ['a', 'b']);
  assert.equal(children.length, 1);
  assert.deepEqual(Object.keys(children[0].env).filter((name) => !/^(?:PATH|HOME|TMPDIR|NODE_NO_WARNINGS|XDG_\w+)$/.test(name)), []);
  host.close();
  await until(() => !fs.existsSync(children[0].env.HOME));
});

test('only a chat with a turn running is answered, and one turn at a time', async () => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const { children, forkProcess } = fakeEngine({ prompt: () => held });
  const host = createEngineHost({ bundle: __filename, forkProcess, log: silent });
  const asked = [];
  const running = turnOf(host, 'a', { handlers: handlers({ gate: async ({ name }) => { asked.push(name); return { allow: true }; } }) });
  await until(() => children[0]);
  await pause(20);
  await assert.rejects(turnOf(host, 'a'), { code: 'engine_busy' });
  const { peer } = children[0];
  assert.deepEqual(await peer.request('gate', { key: 'a', name: 'read' }), { allow: true });
  await assert.rejects(peer.request('gate', { key: 'otro', name: 'read' }), { code: 'engine_no_turn' });
  release({ outcome: 'succeeded' });
  await running;
  await assert.rejects(peer.request('gate', { key: 'a', name: 'shell' }), { code: 'engine_no_turn' });
  assert.deepEqual(asked, ['read']);
  host.close();
});

test('Detener waits until nothing is left; an engine that does not stop is ended', async () => {
  const stops = [];
  const { children, forkProcess } = fakeEngine({ prompt: () => new Promise(() => {}), stop: ({ key }) => { stops.push(key); return key === 'sordo' ? new Promise(() => {}) : true; } });
  const host = createEngineHost({ bundle: __filename, forkProcess, stopMs: 30, log: silent });
  for (const key of ['a', 'sordo']) {
    const stop = new AbortController();
    const turn = turnOf(host, key, { signal: stop.signal });
    await until(() => children[0]);
    await pause(10);
    stop.abort();
    await assert.rejects(turn, { code: 'ABORTED' });
    await host.settled(key);
  }
  assert.deepEqual(stops, ['a', 'sordo', 'sordo']);
  assert.equal(children[0].connected, false);
});

test('an engine that ends in a turn says so, and one that never starts is left alone for a while', async () => {
  const cut = fakeEngine({ prompt: () => new Promise(() => {}) });
  const host = createEngineHost({ bundle: __filename, forkProcess: cut.forkProcess, log: silent });
  const turn = turnOf(host, 'a');
  await until(() => cut.children[0]);
  await pause(10);
  cut.children[0].kill();
  await assert.rejects(turn, { code: 'engine_ended' });

  const broken = fakeEngine({}, { ready: false });
  const other = createEngineHost({ bundle: __filename, forkProcess: (...args) => { const child = broken.forkProcess(...args); child.kill(); return child; }, log: silent });
  for (let i = 0; i < 5; i++) await assert.rejects(turnOf(other, 'a'), { code: 'engine_unavailable' });
  assert.equal(broken.children.length, 3);
  await assert.rejects(turnOf(createEngineHost({ bundle: null }), 'a'), { code: 'engine_unavailable' });
});

test('the connection to a project needs that the chat still owns it, and its failure is the one that is told', async () => {
  const opened = [];
  const prompt = async ({ key }) => { await children[0].peer.request('link.open', { key, id: 1 }); return { outcome: 'succeeded' }; };
  const { children, forkProcess } = fakeEngine({ prompt });
  const host = createEngineHost({ bundle: __filename, forkProcess, log: silent, openLink: async ({ projectId }) => { opened.push(projectId); return { send() {}, close: () => opened.push('closed') }; } });
  await turnOf(host, 'a');
  assert.deepEqual(opened, ['p1', 'closed']);
  const changed = Object.assign(new Error('otro dueño'), { code: 'project_changed' });
  await assert.rejects(turnOf(host, 'a', { handlers: handlers({ project: { id: 'p1', authorize: async () => { throw changed; } } }) }), changed);
  assert.equal(opened.length, 2, 'nothing was opened');
  host.close();
});

// ── The runner ──

/** The runner's own bridge over a plain Node server. */
async function runnerWith(t, { refuse, maxPerProject } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coding-engine-process-'));
  const agents = [];
  const bridge = createEngineBridge({ maxPerProject, closeGraceMs: 2_000, startAgent() {
    const child = spawn(process.execPath, [AGENT], { cwd: root, stdio: ['pipe', 'pipe', 'inherit'], env: { PATH: process.env.PATH, CODE_RUNNER_ENGINE_HOME: path.join(root, '.engine') } });
    const agent = { child, stdout: child.stdout, exited: new Promise((resolve) => { child.once('exit', resolve); }), write: (data) => child.stdin.write(data), end: () => child.stdin.end(), kill: (signal) => child.kill(signal) };
    agents.push(agent);
    return agent;
  } });
  const sockets = new WebSocketServer({ noServer: true });
  const server = http.createServer((_request, response) => response.end());
  const seen = [];
  server.on('upgrade', (request, socket, head) => {
    const project = new URL(request.url, 'http://x').searchParams.get('project');
    seen.push([project, request.headers.authorization]);
    const refusal = refuse ?? (bridge.refusal(project) && [429, bridge.refusal(project)]);
    if (refusal) return void socket.end(`HTTP/1.1 ${refusal[0]} No\r\nContent-Length: ${JSON.stringify({ error: refusal[1] }).length}\r\n\r\n${JSON.stringify({ error: refusal[1] })}`);
    return sockets.handleUpgrade(request, socket, head, (ws) => {
      const peer = { data: { project }, send: (data) => { ws.send(data); return 1; }, close: (code, reason) => ws.close(code, reason) };
      bridge.websocket.open(peer);
      ws.on('message', (data) => bridge.websocket.message(peer, data));
      ws.on('close', () => bridge.websocket.close(peer));
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  t.after(async () => {
    for (const client of sockets.clients) client.terminate();
    server.close();
    await Promise.all(agents.map(({ exited }) => exited));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const connect = (more = {}) => openWorkspaceLink({ projectId: 'p1', baseUrl, controlToken: 'clave', onData() {}, onClose() {}, ...more });
  return { root, agents, seen, connect };
}

function conversation() {
  const waiting = new Map();
  let pending = '';
  let id = 0;
  return {
    onData(data) {
      const lines = (pending + data).split('\n');
      pending = lines.pop();
      for (const line of lines) { const frame = JSON.parse(line); waiting.get(frame.id)?.(frame); }
    },
    ask: (link, frame) => new Promise((resolve) => { waiting.set(++id, resolve); link.send(`${JSON.stringify({ id, ...frame })}\n`); }),
    run: (link, command) => new Promise((resolve) => {
      let output = '';
      waiting.set(++id, (frame) => {
        if (frame.event === 'stdout') output += Buffer.from(frame.data, 'base64');
        else if (frame.event === 'exit') resolve({ code: frame.code, output });
      });
      link.send(`${JSON.stringify({ id, op: 'exec', command: '/bin/sh', args: ['-c', command] })}\n`);
    }),
  };
}

test('the engine reads, writes and runs in the project, and what it left running ends with the connection', async (t) => {
  const runner = await runnerWith(t);
  const { onData, ask, run } = conversation();
  const link = await runner.connect({ onData });
  assert.deepEqual(runner.seen, [['p1', 'Bearer clave']]);
  const { result } = await ask(link, { op: 'hello' });
  assert.equal(result.root, fs.realpathSync(runner.root));
  const file = `${result.root}/src/a.txt`;
  await ask(link, { op: 'write', path: file, data: Buffer.from('ñandú').toString('base64') });
  assert.equal(fs.readFileSync(path.join(runner.root, 'src/a.txt'), 'utf8'), 'ñandú');
  assert.equal(Buffer.from((await ask(link, { op: 'read', path: file })).result.data, 'base64').toString(), 'ñandú');
  assert.equal((await ask(link, { op: 'read', path: '/etc/hostname' })).error.code, 'not_found');
  assert.equal((await ask(link, { op: 'write', path: `${result.root}/../fuera.txt`, data: '' })).error.code, 'outside_workspace');
  const { code, output } = await run(link, 'sleep 60 & echo $!; exit 3');
  assert.equal(code, 3);
  assert.doesNotThrow(() => process.kill(Number(output), 0));
  link.close();
  await until(() => { try { process.kill(Number(output), 0); return false; } catch { return true; } });
});

test('many large files at once do not fill the memory of the runner', async (t) => {
  const runner = await runnerWith(t);
  fs.writeFileSync(path.join(runner.root, 'grande.bin'), Buffer.alloc(8 * 1024 * 1024, 65));
  let answers = 0;
  const link = await runner.connect({ onData: (data) => { for (const byte of data) if (byte === 10) answers++; } });
  for (let id = 1; id <= 24; id++) link.send(`${JSON.stringify({ id, op: 'read', path: `${fs.realpathSync(runner.root)}/grande.bin` })}\n`);
  let peak = 0;
  const { pid } = runner.agents[0].child;
  await until(() => {
    if (process.platform === 'linux') peak = Math.max(peak, Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 0) / 1024);
    return answers === 24;
  });
  assert.ok(peak < 400, `${Math.round(peak)} MB`);
  link.close();
});

test('why the runner refuses is told apart', async (t) => {
  for (const [refuse, code] of [[[404, 'engine_unavailable'], 'runner_without_engine'], [[404, 'project_not_found'], 'project_not_found'], [[429, 'full'], 'runner_busy'], [[500, 'x'], 'runner_refused']]) {
    const runner = await runnerWith(t, { refuse });
    await assert.rejects(runner.connect(), { code });
  }
  await assert.rejects(openWorkspaceLink({ projectId: 'p1', baseUrl: 'http://127.0.0.1:1', onData() {}, onClose() {} }), { code: 'runner_unreachable' });
  const full = await runnerWith(t, { maxPerProject: 1 });
  const first = await full.connect();
  await assert.rejects(full.connect(), { code: 'runner_busy' });
  first.close();
});

test('a chat that loses the project loses the connection', async (t) => {
  const runner = await runnerWith(t);
  let clock = 0;
  let mine = true;
  const closed = [];
  const { onData, ask } = conversation();
  const link = await runner.connect({ onData, now: () => clock, onClose: (error) => closed.push(error?.code), authorize: async () => { if (!mine) throw Object.assign(new Error('no'), { code: 'project_changed' }); } });
  await ask(link, { op: 'hello' });
  mine = false;
  clock = 60_000;
  link.send(`${JSON.stringify({ id: 99, op: 'write', path: `${runner.root}/robado.txt`, data: '' })}\n`);
  await until(() => closed.length);
  assert.deepEqual(closed, ['project_changed']);
  assert.equal(fs.existsSync(path.join(runner.root, 'robado.txt')), false);
});
