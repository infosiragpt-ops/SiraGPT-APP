'use strict';

/**
 * The whole chat in Coding: the bundle through the backend's own host, the
 * runner's workspace agent over a temporary project, and a scripted model.
 * No provider, no runner, no database.
 */

const assert = require('node:assert/strict');
const { fork, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');

const ROOT = path.resolve(__dirname, '../../../..');
const BACKEND = path.join(ROOT, 'backend/src/services');
const AGENT = path.join(ROOT, 'scripts/code-runner-workspace-agent.js');
const { safeReadEditorFile } = require(path.join(ROOT, 'scripts/code-runner-fs-helper'));
const { createEngineHost } = require(path.join(BACKEND, 'codex/engine/host'));
const { projectStore } = require(path.join(BACKEND, 'codex/engine/store'));
const codingTurn = require(path.join(BACKEND, 'codex/engine/turn'));
const { runAgenticChat } = require(path.join(BACKEND, 'agentic-chat-stream'));
const { PROGRAMMER } = require(path.join(ROOT, 'backend/tests/helpers/programming-account'));

const PROJECT = { id: 'p1', userId: 'u1', chatId: 'chat1' };
const { runCodingTurn } = codingTurn;
const BUNDLE = path.join(ROOT, 'backend/engines/opencode/dist/engine.mjs');

/** What the model was told each tool returned, oldest first. */
const toolResults = (request) => request.messages.filter(({ role }) => role === 'tool')
  .map(({ content }) => (typeof content === 'string' ? content : content.map((part) => part.text ?? '').join('')));

async function openChat({ files = {}, workMs } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sira-coding-chat-'));
  const directory = (...names) => {
    const target = path.join(root, ...names);
    fs.mkdirSync(target, { recursive: true });
    return target;
  };
  const project = directory('projects', PROJECT.id);
  const home = directory('home');
  for (const [name, content] of Object.entries(files)) {
    directory('projects', PROJECT.id, path.dirname(name));
    fs.writeFileSync(path.join(project, name), content);
  }

  const agents = new Set();
  async function openLink({ onData, onClose }) {
    const agent = spawn(process.execPath, [AGENT], { cwd: project, stdio: ['pipe', 'pipe', 'inherit'], env: { PATH: process.env.PATH, HOME: home, CODE_RUNNER_ENGINE_HOME: home } });
    let closed = false;
    agents.add(agent);
    agent.stdin.on('error', () => {});
    agent.stdout.on('data', onData);
    agent.once('exit', () => {
      agents.delete(agent);
      if (!closed) onClose(new Error('the agent ended'));
    });
    return { send: (data) => agent.stdin.write(data), close() { closed = true; agent.stdin.end(); } };
  }
  let engine = null;
  const forbidden = [];
  const host = createEngineHost({
    bundle: BUNDLE, openLink,
    forkProcess: (bundle, args, options) => (engine = fork(bundle, args, { ...options, execArgv: [...options.execArgv, '--require', path.join(__dirname, 'sealed.cjs')] })),
    log: { warn(line) { if (line.includes('FORBIDDEN')) forbidden.push(line); }, error: console.error },
  });
  const deps = { host, projects: directory('projects'), memoryOf: (id) => projectStore(id, { env: { UPLOAD_DIR: directory('uploads') } }), ...(workMs ? { workMs } : {}) };

  const runner = {
    async readEditorFile(_id, name) {
      try {
        return { ok: true, ...safeReadEditorFile(project, name) };
      } catch (error) {
        throw Object.assign(new Error(error.message), { body: { error: error.code || error.message } });
      }
    },
    exec: async () => ({ ok: true, stdout: '', exitCode: 0 }),
  };
  const binding = { findProjectForChat: async () => ({ ...PROJECT, status: 'ready' }) };

  /**
   * One message of the chat. `script(request, n)` is what the model answers to
   * its n-th call: `{ text }`, `{ calls: [[name, args], …] }` or `{ error }`.
   */
  async function say(userQuery, script, { history = [], permission = 'workspace', model = 'grok-4.7', provider = 'xAI', tools = {}, onFrame = () => {}, ...more } = {}) {
    const requests = [];
    const create = async (request) => {
      requests.push(structuredClone(request));
      const said = await script(request, requests.length - 1);
      if (said.error) throw said.error;
      const calls = (said.calls ?? []).map(([name, args], i) => ({ id: `c${requests.length}_${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }));
      return {
        choices: [{ message: { role: 'assistant', content: said.text ?? null, ...(calls.length ? { tool_calls: calls } : {}) }, finish_reason: calls.length ? 'tool_calls' : 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
      };
    };
    const res = Object.assign(new PassThrough(), { setHeader() {} });
    const frames = [];
    let pending = '';
    res.on('data', (chunk) => {
      const events = (pending + chunk).split('\n\n');
      pending = events.pop();
      for (const event of events) {
        if (!event.startsWith('data: {')) continue;
        frames.push(JSON.parse(event.slice(6)));
        onFrame(frames.at(-1));
      }
    });
    codingTurn.runCodingTurn = (client, loop, context) => runCodingTurn(client, loop, context, deps);
    const result = await runAgenticChat({
      openai: { chat: { completions: { create } } }, model, provider, userQuery, res, history, toolsOverride: [], toolCallMode: 'native', ...more,
      toolContext: { userId: PROJECT.userId, chatId: PROJECT.chatId, prisma: PROGRAMMER, permission, codingWorkspace: { projectId: PROJECT.id }, projectTools: { runner, binding, ...tools } },
    });
    return { ...result, requests, frames };
  }

  return {
    say, agents, project,
    settled: () => host.settled(PROJECT.id),
    killEngine: () => engine.kill('SIGKILL'),
    read: (name) => fs.readFileSync(path.join(project, name), 'utf8'),
    async close() {
      const gone = engine?.connected && new Promise((resolve) => { engine.once('exit', resolve); });
      host.close();
      await gone;
      for (const agent of agents) agent.kill('SIGKILL');
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
      assert.deepEqual(forbidden, []);
    },
  };
}

module.exports = { BACKEND, PROJECT, openChat, toolResults };
