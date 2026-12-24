'use strict';

/**
 * codex/engine/workspace-link — the engine's connection to one project.
 *
 * A byte pipe over an authenticated WebSocket to the runner, where that
 * project's workspace agent answers (scripts/code-runner-workspace-agent.js).
 * The engine process speaks the protocol; this side holds the runner token,
 * which the engine never sees, and `authorize`: the chat must still own the
 * project while the engine is working in it.
 */

const WebSocket = require('ws');
const { runnerBaseUrl, runnerControlToken } = require('../runner-client');

const CONNECT_TIMEOUT_MS = 15_000;
const HEARTBEAT_MS = 25_000;
const AUTHORIZE_EVERY_MS = 5_000;
/** One 20 MB file in base64 plus its envelope. */
const MAX_MESSAGE_BYTES = 32 * 1024 * 1024;

class WorkspaceLinkError extends Error {
  constructor(code, message = code, detail) {
    super(message);
    this.name = 'WorkspaceLinkError';
    this.code = code;
    if (detail) this.detail = detail;
  }
}

function linkUrl(baseUrl, projectId) {
  const url = new URL(`${baseUrl}/workspace/engine`);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('project', projectId);
  return url.toString();
}

/** Reads the runner's JSON refusal, so an old image is told from a dead one. */
async function refusalOf(response) {
  let body = '';
  for await (const chunk of response) {
    body += chunk;
    if (body.length > 4_096) break;
  }
  let error = null;
  try { error = JSON.parse(body).error; } catch { /* not JSON */ }
  const status = response.statusCode;
  if (status === 404 && error === 'project_not_found') return new WorkspaceLinkError('project_not_found', 'the project has no workspace');
  if (status === 404) return new WorkspaceLinkError('runner_without_engine', 'this runner has no engine connection');
  if (status === 429) return new WorkspaceLinkError('runner_busy', 'the runner has no free engine connection');
  return new WorkspaceLinkError('runner_refused', `runner http ${status}${error ? `: ${error}` : ''}`);
}

/**
 * @param {object} options
 * @param {string} options.projectId
 * @param {(data: Buffer) => void} options.onData
 * @param {(error: Error|null) => void} options.onClose  once, after open() resolved
 * @param {() => Promise<void>} [options.authorize]      throws when the chat lost the project
 */
function openWorkspaceLink({
  projectId,
  onData,
  onClose,
  authorize = async () => {},
  baseUrl = runnerBaseUrl(),
  controlToken = runnerControlToken(),
  now = Date.now,
}) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(linkUrl(baseUrl, projectId), {
      headers: controlToken ? { Authorization: `Bearer ${controlToken}` } : {},
      handshakeTimeout: CONNECT_TIMEOUT_MS,
      maxPayload: MAX_MESSAGE_BYTES,
      perMessageDeflate: false,
    });
    let opened = false;
    let failure = null;
    let heartbeat = null;
    let alive = true;
    let authorizedAt = now();
    let sending = Promise.resolve();

    const fail = (error) => {
      failure ??= error;
      socket.terminate();
    };

    const link = {
      /** In order. Rights are checked again when the last check is old. */
      send(data) {
        sending = sending.then(async () => {
          if (failure || socket.readyState !== WebSocket.OPEN) return;
          if (now() - authorizedAt > AUTHORIZE_EVERY_MS) {
            await authorize();
            authorizedAt = now();
          }
          if (socket.readyState === WebSocket.OPEN) socket.send(data);
        }).catch((error) => fail(error));
      },
      close() {
        if (socket.readyState === WebSocket.OPEN) socket.close(1000);
        else socket.terminate();
      },
    };

    socket.on('open', () => {
      opened = true;
      heartbeat = setInterval(() => {
        if (!alive) return fail(new WorkspaceLinkError('runner_unreachable', 'the runner stopped answering'));
        alive = false;
        socket.ping();
        return undefined;
      }, HEARTBEAT_MS);
      heartbeat.unref?.();
      resolve(link);
    });
    socket.on('pong', () => { alive = true; });
    socket.on('message', (data) => {
      alive = true;
      onData(data);
    });
    socket.on('unexpected-response', (request, response) => {
      refusalOf(response)
        .catch((error) => new WorkspaceLinkError('runner_unreachable', error.message))
        .then((error) => {
          failure ??= error;
          request.destroy();
          reject(failure);
        });
    });
    socket.on('error', (error) => {
      failure ??= new WorkspaceLinkError('runner_unreachable', error.message);
      if (!opened) reject(failure);
    });
    socket.on('close', (code, reason) => {
      clearInterval(heartbeat);
      if (code !== 1000 && !failure) {
        failure = new WorkspaceLinkError('runner_unreachable', `the runner closed the connection (${code}${reason?.length ? ` ${reason}` : ''})`);
      }
      if (opened) onClose(failure);
      else reject(failure || new WorkspaceLinkError('runner_unreachable', 'the runner closed the connection'));
    });
  });
}

module.exports = { WorkspaceLinkError, linkUrl, openWorkspaceLink };
