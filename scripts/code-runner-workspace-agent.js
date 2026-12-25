'use strict';

/**
 * Workspace agent of the code runner.
 *
 * The coding engine lives in the backend and never sees a project disk. This
 * process is its hands: the control API starts one per open engine connection,
 * through setsid + prlimit + setpriv, as the PROJECT uid. That uid is the
 * security boundary, exactly as for code-runner-fs-helper.js: whatever the
 * model asks for, the kernel only lets it touch this project. It holds no
 * credential and opens no port.
 *
 * Protocol: one JSON object per line, requests on stdin, answers on stdout.
 * Bytes travel as base64.
 *
 *   → { id, op: 'hello' }
 *   → { id, op: 'read', path, offset?, length? }
 *   → { id, op: 'write' | 'append', path, data }
 *   → { id, op: 'stat' | 'list' | 'remove' | 'mkdir', path }
 *   → { id, op: 'move', path, to }
 *   ← { id, ok: true, result } | { id, ok: false, error: { code, message, path?, actual? } }
 *
 *   → { id, op: 'exec', command, args, cwd?, env?, stdin?: boolean }
 *   ← { id, event: 'start', pid }, { id, event: 'stdout' | 'stderr', data },
 *     { id, event: 'exit', code, signal }
 *   → { id, op: 'ack', bytes }          credit for output already consumed
 *   → { id, op: 'stdin', data } · { id, op: 'stdin-end' } · { id, op: 'kill', signal }
 *
 * When stdin closes, the engine is gone: every process this agent started ends
 * with it.
 */

const { spawn } = require('node:child_process');
const { constants } = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const PROTOCOL_VERSION = 1;
/** One file read or write. The engine pages anything larger. */
const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** A request line: MAX_FILE_BYTES in base64 plus its envelope. */
const MAX_FRAME_BYTES = Math.ceil(MAX_FILE_BYTES / 3) * 4 + 64 * 1024;
/** Output a process may have in flight before it is paused. */
const OUTPUT_WINDOW_BYTES = 1024 * 1024;
const MAX_PROCESSES = 64;
/** File requests served at once: each may hold MAX_FILE_BYTES in memory. */
const MAX_REQUESTS = 2;
const MAX_LIST_ENTRIES = 20_000;
/** A finished process whose pipes are still held by something it left behind. */
const DRAIN_QUIET_MS = 400;
const KILL_GRACE_MS = 1_500;
const LEFTOVER_CHECK_MS = 5_000;
const SIGNALS = new Set(['SIGTERM', 'SIGKILL', 'SIGINT', 'SIGHUP']);
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

class AgentError extends Error {
  constructor(code, message = code, detail = {}) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

function entryType(info) {
  if (info.isFile()) return 'file';
  if (info.isDirectory()) return 'directory';
  if (info.isSymbolicLink()) return 'symlink';
  return 'other';
}

function describe(info) {
  return { type: entryType(info), size: info.size, mtimeMs: info.mtimeMs };
}

function isInside(root, target) {
  return target === root || target.startsWith(`${root}/`);
}

/** The errno names the engine distinguishes; anything else keeps its message. */
function toAgentError(error, target) {
  if (error instanceof AgentError) return error;
  if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
    return new AgentError('not_found', 'not found', { path: target });
  }
  return new AgentError(String((error && error.code) || 'failed').toLowerCase(), String((error && error.message) || error), { path: target });
}

/** Finds an executable the way a shell would, without running one. */
async function which(name, searchPath = process.env.PATH || '') {
  for (const directory of searchPath.split(':')) {
    if (!directory.startsWith('/')) continue;
    const candidate = path.join(directory, name);
    try {
      await fsp.access(candidate, constants.X_OK);
      return candidate;
    } catch { /* next directory */ }
  }
  return null;
}

/**
 * @param {object} options
 * @param {string} options.root       project directory
 * @param {string} options.home       private directory of the engine for this project
 * @param {(frame: object) => (void|Promise<void>)} options.send  a promise while its reader is slow
 */
function createWorkspaceAgent({ root, home, send, env = process.env }) {
  const processes = new Map();
  /** Process groups that outlived their leader (`server &`). */
  const leftovers = new Set();
  const waiting = [];
  let serving = 0;
  let closing = null;

  /** One file request, from its first byte until its answer has left. */
  async function serve(id, request) {
    if (serving >= MAX_REQUESTS) await new Promise((turn) => waiting.push(turn));
    else serving += 1;
    try {
      const result = await request();
      await send({ id, ok: true, result });
    } finally {
      if (waiting.length) waiting.shift()();
      else serving -= 1;
    }
  }

  function resolvePath(value, { write = false } = {}) {
    if (typeof value !== 'string' || !value.startsWith('/') || value.includes('\0')) {
      throw new AgentError('invalid_path', 'an absolute path is required');
    }
    const target = path.posix.normalize(value).replace(/(.)\/+$/, '$1');
    if (isInside(root, target) || isInside(home, target)) return target;
    // The engine looks for instruction files in the parents of the project.
    // Outside the project there is nothing for it to see.
    if (write) throw new AgentError('outside_workspace', 'the path is outside the project', { path: target });
    throw new AgentError('not_found', 'not found', { path: target });
  }

  function bytesOf(frame) {
    if (typeof frame.data !== 'string') throw new AgentError('invalid_request', 'data is required');
    const bytes = Buffer.from(frame.data, 'base64');
    if (bytes.length > MAX_FILE_BYTES) throw new AgentError('too_large', `one write is limited to ${MAX_FILE_BYTES} bytes`);
    return bytes;
  }

  async function read(frame) {
    const target = resolvePath(frame.path);
    // stat() before open(): opening a FIFO would wait for a writer forever.
    const before = await fsp.stat(target);
    if (!before.isFile()) throw new AgentError('wrong_kind', 'not a regular file', { path: target, actual: entryType(before) });
    const ranged = frame.offset !== undefined || frame.length !== undefined;
    const offset = ranged ? Number(frame.offset ?? 0) : 0;
    const length = ranged ? Number(frame.length) : before.size;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 0) {
      throw new AgentError('invalid_request', 'invalid range');
    }
    // A short answer means "end of file" to the engine, so a range is either
    // served whole or refused, never trimmed.
    if (length > MAX_FILE_BYTES) {
      throw new AgentError('too_large', `the file has ${before.size} bytes; one read is limited to ${MAX_FILE_BYTES}`, { path: target });
    }
    const handle = await fsp.open(target, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new AgentError('wrong_kind', 'not a regular file', { path: target, actual: entryType(info) });
      const wanted = Math.max(0, Math.min(length, info.size - offset));
      const buffer = Buffer.allocUnsafe(wanted);
      let filled = 0;
      while (filled < wanted) {
        const { bytesRead } = await handle.read(buffer, filled, wanted - filled, offset + filled);
        if (!bytesRead) break;
        filled += bytesRead;
      }
      return { info: describe(info), data: buffer.subarray(0, filled).toString('base64') };
    } finally {
      await handle.close();
    }
  }

  async function write(frame, append) {
    const target = resolvePath(frame.path, { write: true });
    const bytes = bytesOf(frame);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    if (append) await fsp.appendFile(target, bytes);
    else await fsp.writeFile(target, bytes);
    return null;
  }

  async function list(frame) {
    const target = resolvePath(frame.path);
    const info = await fsp.stat(target);
    if (!info.isDirectory()) throw new AgentError('wrong_kind', 'not a directory', { path: target, actual: entryType(info) });
    const entries = await fsp.readdir(target, { withFileTypes: true });
    if (entries.length > MAX_LIST_ENTRIES) {
      throw new AgentError('too_large', `the directory has ${entries.length} entries; the limit is ${MAX_LIST_ENTRIES}`, { path: target });
    }
    return entries.map((entry) => ({ name: entry.name, type: entryType(entry) }));
  }

  async function remove(frame) {
    const target = resolvePath(frame.path, { write: true });
    if (target === root || target === home) throw new AgentError('invalid_path', 'the project directory cannot be removed');
    await fsp.rm(target, { recursive: true, force: true });
    return null;
  }

  async function move(frame) {
    const from = resolvePath(frame.path, { write: true });
    const to = resolvePath(frame.to, { write: true });
    if (from === root || from === home) throw new AgentError('invalid_path', 'the project directory cannot be moved');
    try {
      await fsp.rename(from, to);
    } catch (error) {
      if (!error || error.code !== 'EXDEV') throw error;
      await fsp.cp(from, to, { recursive: true, preserveTimestamps: true });
      await fsp.rm(from, { recursive: true, force: true });
    }
    return null;
  }

  const requests = {
    hello: async () => ({
      protocol: PROTOCOL_VERSION,
      root,
      home,
      shell: (await which('bash', env.PATH)) || '/bin/sh',
      rg: await which('rg', env.PATH),
      maxFileBytes: MAX_FILE_BYTES,
    }),
    read,
    write: (frame) => write(frame, false),
    append: (frame) => write(frame, true),
    stat: async (frame) => describe(await fsp.lstat(resolvePath(frame.path))),
    list,
    remove,
    move,
    mkdir: async (frame) => {
      await fsp.mkdir(resolvePath(frame.path, { write: true }), { recursive: true });
      return null;
    },
  };

  function signalGroup(pid, signal) {
    try {
      process.kill(-pid, signal);
      return true;
    } catch {
      return false;
    }
  }

  function commandEnv(overrides) {
    const result = { ...env };
    for (const [key, value] of Object.entries(overrides || {})) {
      if (!ENV_KEY_RE.test(key)) throw new AgentError('invalid_request', 'invalid environment name');
      if (value === null || value === undefined) delete result[key];
      else if (String(value).includes('\0')) throw new AgentError('invalid_request', 'invalid environment value');
      else result[key] = String(value);
    }
    return result;
  }

  function startProcess(frame) {
    const { id, command, args = [], cwd = root } = frame;
    if (processes.has(id)) throw new AgentError('invalid_request', 'the id is already in use');
    if (processes.size >= MAX_PROCESSES) throw new AgentError('too_many_processes', `at most ${MAX_PROCESSES} commands run at once`);
    if (typeof command !== 'string' || !command || command.includes('\0')
      || !Array.isArray(args) || args.some((arg) => typeof arg !== 'string' || arg.includes('\0'))) {
      throw new AgentError('invalid_request', 'invalid command');
    }
    if (typeof cwd !== 'string' || !cwd.startsWith('/')) throw new AgentError('invalid_path', 'an absolute working directory is required');

    // Its own session: a signal reaches the whole tree and never this agent.
    const child = spawn(command, args, {
      cwd,
      env: commandEnv(frame.env),
      stdio: [frame.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      detached: true,
    });
    const entry = { child, unacked: 0, paused: false, exit: null, timer: null, lastData: Date.now() };
    processes.set(id, entry);

    const finish = () => {
      if (!processes.delete(id)) return;
      clearTimeout(entry.timer);
      child.stdout.destroy();
      child.stderr.destroy();
      if (child.pid && signalGroup(child.pid, 0)) leftovers.add(child.pid);
      send({ id, event: 'exit', code: entry.exit.code, signal: entry.exit.signal });
    };
    const setPaused = (paused) => {
      if (entry.paused === paused) return;
      entry.paused = paused;
      for (const stream of [child.stdout, child.stderr]) paused ? stream.pause() : stream.resume();
    };
    entry.ack = (bytes) => {
      entry.unacked = Math.max(0, entry.unacked - bytes);
      if (entry.unacked < OUTPUT_WINDOW_BYTES / 2) setPaused(false);
    };
    for (const name of ['stdout', 'stderr']) {
      child[name].on('data', (chunk) => {
        entry.lastData = Date.now();
        entry.unacked += chunk.length;
        send({ id, event: name, data: chunk.toString('base64') });
        if (entry.unacked > OUTPUT_WINDOW_BYTES) setPaused(true);
      });
      child[name].on('error', () => {});
    }
    child.stdin?.on('error', () => {});
    child.once('spawn', () => send({ id, event: 'start', pid: child.pid }));
    child.once('error', (error) => {
      if (entry.exit || !processes.delete(id)) return;
      send({ id, ok: false, error: { code: 'spawn_failed', message: error.message } });
    });
    child.once('exit', (code, signal) => {
      entry.exit = { code, signal };
      // `sleep 60 &` keeps the pipes open after its parent is gone. Everything
      // already written is delivered; then the command counts as finished.
      const settle = () => {
        const quietFor = Date.now() - entry.lastData;
        if (!entry.paused && quietFor >= DRAIN_QUIET_MS) return finish();
        entry.timer = setTimeout(settle, Math.max(50, DRAIN_QUIET_MS - quietFor));
      };
      entry.lastData = Date.now();
      entry.timer = setTimeout(settle, DRAIN_QUIET_MS);
    });
    child.once('close', () => { if (entry.exit) finish(); });
  }

  const processControls = {
    ack: (entry, frame) => entry.ack(Math.max(0, Number(frame.bytes) || 0)),
    stdin: (entry, frame) => entry.child.stdin?.write(Buffer.from(String(frame.data || ''), 'base64')),
    'stdin-end': (entry) => entry.child.stdin?.end(),
    kill: (entry, frame) => {
      const signal = SIGNALS.has(frame.signal) ? frame.signal : 'SIGTERM';
      // Until the leader has its own session there is no group to signal.
      if (entry.child.pid && !signalGroup(entry.child.pid, signal)) entry.child.kill(signal);
    },
  };

  const leftoverTimer = setInterval(() => {
    for (const pid of leftovers) if (!signalGroup(pid, 0)) leftovers.delete(pid);
  }, LEFTOVER_CHECK_MS);
  leftoverTimer.unref();

  async function handle(frame) {
    if (!frame || typeof frame !== 'object' || !Number.isSafeInteger(frame.id)) {
      send({ id: null, ok: false, error: { code: 'invalid_request', message: 'invalid frame' } });
      return;
    }
    const { id, op } = frame;
    try {
      if (closing) throw new AgentError('closing', 'the workspace connection is closing');
      if (op === 'exec') return startProcess(frame);
      if (Object.hasOwn(processControls, op)) {
        // The command may have finished while this was on its way.
        const entry = processes.get(id);
        if (entry) processControls[op](entry, frame);
        return undefined;
      }
      if (!Object.hasOwn(requests, op)) throw new AgentError('unknown_operation', `unknown operation: ${String(op).slice(0, 40)}`);
      await serve(id, () => requests[op](frame));
    } catch (error) {
      const { code, message, detail } = toAgentError(error, frame.path);
      send({ id, ok: false, error: { code, message, ...detail } });
    }
    return undefined;
  }

  /** Ends every process this agent started. Resolves when they are gone. */
  function close() {
    closing ??= (async () => {
      clearInterval(leftoverTimer);
      const groups = () => [
        ...[...processes.values()].map((entry) => entry.child.pid).filter(Boolean),
        ...leftovers,
      ].filter((pid) => signalGroup(pid, 0));
      for (const pid of groups()) signalGroup(pid, 'SIGTERM');
      const deadline = Date.now() + KILL_GRACE_MS;
      while (groups().length && Date.now() < deadline) await new Promise((done) => setTimeout(done, 50));
      for (const pid of groups()) signalGroup(pid, 'SIGKILL');
    })();
    return closing;
  }

  return { handle, close };
}

/** Splits a byte stream into lines without decoding a partial character. */
function createLineReader(onLine, { maxBytes = MAX_FRAME_BYTES, onOverflow } = {}) {
  let chunks = [];
  let size = 0;
  return (chunk) => {
    let start = 0;
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
      const line = chunks.length
        ? Buffer.concat([...chunks, chunk.subarray(start, end)]).toString('utf8')
        : chunk.subarray(start, end).toString('utf8');
      chunks = [];
      size = 0;
      start = end + 1;
      if (line) onLine(line);
    }
    if (start < chunk.length) {
      chunks.push(chunk.subarray(start));
      size += chunk.length - start;
      if (size > maxBytes) onOverflow?.();
    }
  };
}

async function main() {
  // `pkill node` in a project must not end the agent that runs it.
  process.title = 'sira-workspace';
  const root = process.cwd();
  const home = path.resolve(process.env.CODE_RUNNER_ENGINE_HOME || path.join(root, '.sira-engine'));
  await fsp.mkdir(home, { recursive: true, mode: 0o700 });
  const env = { ...process.env };
  delete env.CODE_RUNNER_ENGINE_HOME;

  const agent = createWorkspaceAgent({
    root,
    home,
    env,
    send: (frame) => (process.stdout.write(`${JSON.stringify(frame)}\n`)
      ? undefined
      : new Promise((drained) => process.stdout.once('drain', drained))),
  });
  const shutdown = async () => {
    await agent.close();
    process.exit(0);
  };
  const read = createLineReader((line) => {
    let frame;
    try { frame = JSON.parse(line); } catch { frame = null; }
    void agent.handle(frame);
  }, { onOverflow: shutdown });
  process.stdin.on('data', read);
  process.stdin.once('end', shutdown);
  process.stdin.once('error', shutdown);
  process.stdout.once('error', shutdown);
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(signal, shutdown);
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`workspace agent failed: ${error && error.message}\n`);
    process.exit(1);
  });
}

module.exports = {
  MAX_FILE_BYTES,
  MAX_FRAME_BYTES,
  OUTPUT_WINDOW_BYTES,
  PROTOCOL_VERSION,
  createLineReader,
  createWorkspaceAgent,
};
