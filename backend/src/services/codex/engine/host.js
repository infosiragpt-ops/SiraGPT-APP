'use strict';

/**
 * codex/engine/host — the one process that runs the coding engine.
 *
 * It starts with the first Coding turn and ends after a while without any. It
 * holds no credential and no disk of a project: the model, the permission of
 * each action and the connection to the project are asked of this side over the
 * channel, and answered only while that chat has a turn running.
 */

const { fork } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { RpcError, createPeer } = require('./rpc');
const { openWorkspaceLink } = require('./workspace-link');

const BUNDLE = path.join(__dirname, '../../../../engines/opencode/dist/engine.mjs');
const START_MS = 45_000;
const IDLE_MS = 15 * 60_000;
const STOP_MS = 10_000;
/** After this many starts that failed in a row, the turns go without the engine for a while. */
const MAX_FAILED_STARTS = 3;
const REST_MS = 10 * 60_000;
/** The process works for every chat: past this it ends and starts again, not the backend. */
const HEAP_MB = 1536;

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); });

/**
 * @typedef {object} TurnHandlers
 * @property {{ id: string, authorize: () => Promise<void> }} project
 * @property {(params: object, call: { signal: AbortSignal, progress: Function }) => Promise<object>} model
 * @property {(params: object) => Promise<{ allow: boolean, message?: string }>} gate
 * @property {(params: object, call: { signal: AbortSignal }) => Promise<{ text: string }>} tool
 * @property {(event: { type: string, data: object, child?: boolean }) => void} onEvent
 */
function createEngineHost({ bundle = BUNDLE, forkProcess = fork, openLink = openWorkspaceLink, idleMs = IDLE_MS, stopMs = STOP_MS, log = console } = {}) {
  /** { child, peer, ready, home, links: Map<id, { key, link }> } */
  let current = null;
  let failedStarts = 0;
  let restUntil = 0;
  let idleTimer = null;
  /** key → the handlers of the turn that is running. */
  const turns = new Map();
  /** key → the end of its last turn, until nothing of it is left. */
  const endings = new Map();

  function start() {
    if (current) return current.ready;
    if (Date.now() < restUntil) return Promise.reject(new RpcError('the coding engine failed to start several times', { code: 'engine_unavailable' }));
    if (!bundle || !fs.existsSync(bundle)) return Promise.reject(new RpcError('the coding engine is not in this build', { code: 'engine_unavailable' }));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sira-coding-engine-'));
    const directory = (name) => {
      fs.mkdirSync(path.join(home, name));
      return path.join(home, name);
    };
    const child = forkProcess(bundle, [], {
      serialization: 'advanced',
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      execArgv: [`--max-old-space-size=${HEAP_MB}`],
      env: {
        PATH: process.env.PATH, HOME: home, TMPDIR: directory('tmp'), NODE_NO_WARNINGS: '1',
        XDG_CONFIG_HOME: directory('config'), XDG_DATA_HOME: directory('data'), XDG_CACHE_HOME: directory('cache'), XDG_STATE_HOME: directory('state'),
      },
    });
    const engine = { child, home, empty: directory('empty'), links: new Map(), peer: null, ready: null };
    current = engine;
    let began;
    engine.peer = createPeer({
      send: (message) => { if (child.connected) child.send(message, () => {}); },
      methods: methodsOf(engine, () => began()),
    });
    engine.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => child.kill('SIGKILL'), START_MS);
      began = () => {
        clearTimeout(timer);
        failedStarts = 0;
        resolve(engine);
      };
      const gone = (cause) => {
        clearTimeout(timer);
        if (current === engine) current = null;
        const error = new RpcError(`the coding engine ended (${cause})`, { code: 'engine_ended' });
        engine.peer.close(error);
        for (const { link } of engine.links.values()) link.close();
        engine.links.clear();
        fs.rm(home, { recursive: true, force: true }, () => {});
        reject(new RpcError(error.message, { code: 'engine_unavailable' }));
      };
      child.once('error', (error) => gone(error.message));
      child.once('exit', (code, signal) => gone(signal || `code ${code}`));
    });
    // Only a process that never got ready counts against the next ones.
    engine.ready.catch(() => {
      failedStarts++;
      if (failedStarts >= MAX_FAILED_STARTS) {
        failedStarts = 0;
        restUntil = Date.now() + REST_MS;
      }
    });
    child.on('message', engine.peer.receive);
    let printed = 0;
    for (const stream of [child.stdout, child.stderr]) {
      stream?.on('data', (data) => {
        if (printed > 8_000) return;
        printed += data.length;
        log.warn(`[coding-engine] ${String(data).trim().slice(0, 1_000)}`);
      });
    }
    return engine.ready;
  }

  function methodsOf(engine, onReady) {
    const ofTurn = (name) => (params, call) => {
      const turn = turns.get(params.key);
      if (!turn || turn.over) throw new RpcError('this chat has no turn running', { code: 'engine_no_turn' });
      return turn.handlers[name](params, call);
    };
    return {
      ready: onReady,
      log: ({ level, message, cause }) => { log[level === 'error' ? 'error' : 'warn'](`[coding-engine] ${message}${cause ? ` · ${cause.split('\n')[0]}` : ''}`); },
      model: ofTurn('model'),
      gate: ofTurn('gate'),
      tool: ofTurn('tool'),
      async 'link.open'({ key, id }) {
        const turn = turns.get(key);
        // Also while it stops: ending a command takes the connection.
        if (!turn) throw new RpcError('this chat has no turn running', { code: 'engine_no_turn' });
        const { project } = turn.handlers;
        let link;
        try {
          await project.authorize();
          link = await openLink({
            projectId: project.id,
            authorize: project.authorize,
            onData: (data) => engine.peer.notify('link.data', { id, data }),
            onClose: (error) => {
              engine.links.delete(id);
              if (error) turn.linkError = error;
              engine.peer.notify('link.close', { id, ...(error ? { message: error.message } : {}) });
            },
          });
        } catch (error) {
          turn.linkError = error;
          throw error;
        }
        if (turns.get(key) !== turn || current !== engine) {
          link.close();
          throw new RpcError('this chat has no turn running', { code: 'engine_no_turn' });
        }
        engine.links.set(id, { key, link });
        return {};
      },
      'link.data': ({ id, data }) => { engine.links.get(id)?.link.send(data); },
      'link.close': ({ id }) => {
        engine.links.get(id)?.link.close();
        engine.links.delete(id);
      },
    };
  }

  /** Closing them ends every process the engine left in the project. */
  function closeLinks(engine, key) {
    for (const [id, entry] of engine.links) {
      if (entry.key !== key) continue;
      engine.links.delete(id);
      entry.link.close();
      engine.peer.notify('link.close', { id });
    }
  }

  async function end(engine, key, turn, { cut }) {
    turn.over = true;
    if (cut && current === engine) {
      const quiet = () => engine.peer.request('stop', { key }).then(() => true, () => true);
      let ended = await Promise.race([quiet(), wait(stopMs)]);
      if (!ended) {
        closeLinks(engine, key);
        ended = await Promise.race([quiet(), wait(stopMs)]);
      }
      if (!ended) {
        log.error('[coding-engine] a turn did not stop; the process ends');
        engine.child.kill('SIGKILL');
      }
    }
    closeLinks(engine, key);
    if (turns.get(key) === turn) turns.delete(key);
    if (turns.size) return;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(close, idleMs);
    idleTimer.unref?.();
  }

  /**
   * One message to the engine of a chat, until it has nothing else to do.
   * @param {{ key: string, options: object, turn: object, handlers: TurnHandlers, signal?: AbortSignal }} request
   */
  async function run({ key, options, turn, handlers, signal }) {
    await endings.get(key);
    clearTimeout(idleTimer);
    const engine = await start();
    if (turns.has(key)) throw new RpcError('this chat already has a turn running', { code: 'engine_busy' });
    const running = { handlers, over: false, linkError: null };
    turns.set(key, running);
    let cut = true;
    try {
      const answer = await engine.peer.request('prompt', { key, options: { ...options, emptyDirectory: engine.empty }, turn }, { signal, onProgress: handlers.onEvent });
      cut = false;
      return answer;
    } catch (error) {
      // Why the project could not be reached says more than what the engine made of it.
      if (running.linkError && error.code !== 'ABORTED' && error.code !== 'engine_ended') throw running.linkError;
      throw error;
    } finally {
      const ending = end(engine, key, running, { cut }).catch((error) => log.error(`[coding-engine] ${error.message}`));
      endings.set(key, ending);
      void ending.finally(() => { if (endings.get(key) === ending) endings.delete(key); });
    }
  }

  function close() {
    clearTimeout(idleTimer);
    // The process ends by itself when nobody is on the other side.
    if (current?.child.connected) current.child.disconnect();
  }

  return { run, close, settled: (key) => endings.get(key) ?? Promise.resolve() };
}

let shared = null;
/** The one of this backend. A test brings its own. */
const engineHost = () => (shared ??= createEngineHost(process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT ? { bundle: null } : {}));

module.exports = { createEngineHost, engineHost };
