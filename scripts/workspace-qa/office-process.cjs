'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { fork } = require('node:child_process');
const { once } = require('node:events');

async function isolatedWorker(mode, connection, action, { pgSocket, hold = false, offline = false } = {}) {
  const socket = connection.options.path;
  const dir = path.dirname(socket);
  const artifacts = path.join(dir, mode === 'http' ? 'officehttp' : mode, 'artifacts');
  const child = fork(path.join(__dirname, mode === 'http' ? 'office-http.cjs' : 'office-worker.cjs'), [mode, socket], {
    cwd: dir, execArgv: ['--require', path.join(__dirname, 'loopback.cjs')],
    env: { PATH: process.env.PATH, HOME: dir, NODE_ENV: 'test', LANG: 'C.UTF-8', REDIS_URL: socket,
      PYTHONDONTWRITEBYTECODE: '1', AGENT_ARTIFACT_DIR: artifacts,
      ...(offline ? { SIRA_QA_DROP_PUBSUB: '1' } : {}),
      ...(hold ? { SIRA_QA_HOLD: '1' } : {}),
      SIRA_QA_PORT: process.env.SIRA_QA_PORT,
      ...(pgSocket ? { SIRA_QA_PG_SOCKET: pgSocket } : {}),
      ...(pgSocket && process.env.SIRA_QA_PRISMA_DIR ? { SIRA_QA_PRISMA_DIR: process.env.SIRA_QA_PRISMA_DIR } : {}),
    },
  });
  const exit = once(child, 'exit');
  try {
    const [status] = await Promise.race([once(child, 'message', { signal: AbortSignal.timeout(10_000) }), exit]);
    if (mode === 'http') assert.ok(Number.isInteger(status?.port));
    else assert.equal(status, 'ready');
    return await action({ exit, artifacts, child, port: status.port });
  } finally {
    if (child.connected) child.disconnect();
    const force = setTimeout(() => child.kill('SIGKILL'), 3_000);
    try {
      const [code, signal] = await exit;
      assert.equal(signal, null);
      assert.equal(code, mode === 'stall' ? 72 : 0);
    } finally { clearTimeout(force); }
  }
}

function officeApi(port) {
  const chatId = 'alpha', idempotencyKey = 'office-http-qa-001';
  const prompt = 'Genera un documento Word llamado vivero.docx. Usa el título Registro del vivero y Total de plantas 418.';
  const base = 'http://127.0.0.1:' + port + '/api/doc';
  const post = async (changes = {}) => {
    const response = await fetch(base + '/generate', {
      method: 'POST', headers: { 'x-sira-fixture': 'loopback', 'content-type': 'application/json' },
      body: JSON.stringify({ chatId, idempotencyKey, prompt, format: 'docx', inputScope: 'standalone', ...changes }),
      signal: AbortSignal.timeout(100_000),
    });
    const text = await response.text();
    const last = text.split('\n').filter(line => line.startsWith('data: ')).at(-1);
    return { status: response.status, frame: last ? JSON.parse(last.slice(6)) : text.slice(0, 200) };
  };
  const receipt = (room = chatId, key = idempotencyKey) => fetch(base + '/receipt?chatId=' + encodeURIComponent(room), {
    headers: { 'x-sira-fixture': 'loopback', 'idempotency-key': key }, signal: AbortSignal.timeout(4_000),
  });
  const download = path => {
    assert.match(path, /^\/api\/agent\/artifact\/[a-f0-9]+(?:\?|$)/);
    return fetch('http://127.0.0.1:' + port + path, { headers: { 'x-sira-fixture': 'loopback' }, redirect: 'error', signal: AbortSignal.timeout(5_000) });
  };
  return { post, receipt, download, chatId, idempotencyKey, prompt };
}

module.exports = { isolatedWorker, officeApi };
