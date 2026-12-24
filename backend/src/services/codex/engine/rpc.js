'use strict';

/**
 * codex/engine/rpc — requests over a message channel, the same on both sides.
 *
 * The backend and the engine process talk only through this. A request can
 * stream progress to its caller and be aborted by it; an error keeps its
 * `code`, so nobody has to read a sentence to decide what happened.
 */

class RpcError extends Error {
  constructor(message, { code = 'E_ENGINE_RPC', detail } = {}) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}

function packError(error) {
  return {
    message: String((error && error.message) || error || 'unknown error').slice(0, 2_000),
    code: (error && typeof error.code === 'string' && error.code) || 'E_ENGINE_RPC',
    ...(error && error.detail !== undefined ? { detail: error.detail } : {}),
  };
}

/**
 * @param {(message: object) => void} send
 * @param {Record<string, (params: any, call: { signal: AbortSignal, progress: (value: any) => void }) => any>} methods
 */
function createPeer({ send, methods }) {
  const waiting = new Map();
  const running = new Map();
  let nextId = 1;
  let closed = null;

  function request(method, params, { signal, onProgress } = {}) {
    if (closed) return Promise.reject(closed);
    if (signal?.aborted) return Promise.reject(new RpcError('aborted', { code: 'ABORTED' }));
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const settle = (finish) => (value) => {
        if (!waiting.delete(id)) return;
        signal?.removeEventListener('abort', onAbort);
        finish(value);
      };
      const entry = { resolve: settle(resolve), reject: settle(reject), onProgress };
      // The other side is told, and nobody waits for it to agree.
      const onAbort = () => {
        if (!waiting.has(id)) return;
        send({ kind: 'abort', id });
        entry.reject(new RpcError('aborted', { code: 'ABORTED' }));
      };
      waiting.set(id, entry);
      signal?.addEventListener('abort', onAbort, { once: true });
      send({ kind: 'request', id, method, params });
    });
  }

  function notify(method, params) {
    if (!closed) send({ kind: 'notify', method, params });
  }

  async function run({ id, method, params }) {
    const controller = new AbortController();
    running.set(id, controller);
    const progress = (value) => { if (running.has(id)) send({ kind: 'progress', id, value }); };
    try {
      const handler = Object.hasOwn(methods, method) ? methods[method] : null;
      if (!handler) throw new RpcError(`unknown method: ${method}`, { code: 'E_ENGINE_METHOD' });
      const result = await handler(params, { signal: controller.signal, progress });
      if (running.has(id)) send({ kind: 'result', id, result });
    } catch (error) {
      if (running.has(id)) send({ kind: 'error', id, error: packError(error) });
    } finally {
      running.delete(id);
    }
  }

  function receive(message) {
    if (closed || !message || typeof message !== 'object') return;
    const { kind, id } = message;
    if (kind === 'request') void run(message);
    else if (kind === 'abort') {
      const controller = running.get(id);
      // Deleted first: an aborted request answers nothing.
      running.delete(id);
      controller?.abort();
    } else if (kind === 'result') waiting.get(id)?.resolve(message.result);
    else if (kind === 'error') waiting.get(id)?.reject(new RpcError(message.error?.message, message.error));
    else if (kind === 'progress') waiting.get(id)?.onProgress?.(message.value);
    else if (kind === 'notify' && Object.hasOwn(methods, message.method)) {
      Promise.resolve().then(() => methods[message.method](message.params, {})).catch(() => {});
    }
  }

  /** The channel is gone: whoever waits hears it, whatever runs stops. */
  function close(error = new RpcError('the engine connection closed', { code: 'E_ENGINE_CLOSED' })) {
    if (closed) return;
    closed = error;
    for (const entry of [...waiting.values()]) entry.reject(error);
    for (const controller of running.values()) controller.abort();
    running.clear();
  }

  return { request, notify, receive, close };
}

module.exports = { RpcError, createPeer };
