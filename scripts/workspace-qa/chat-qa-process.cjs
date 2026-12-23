'use strict';

const { fork } = require('node:child_process');
const path = require('node:path');
const { once } = require('node:events');
async function start(socket, pgSocket, { editor = false } = {}) {
  const dir = editor ? socket : path.dirname(socket);
  const script = editor ? 'editor-turn-server.cjs' : pgSocket ? 'agent-turn-server.cjs' : 'chat-stop-server.cjs';
  const children = pgSocket ? [socket, pgSocket] : [socket];
  const compiler = pgSocket && process.env.SIRA_QA_PRISMA_DIR;
  const child = fork(path.join(__dirname, script), children, {
    cwd: dir, execArgv: ['--require', path.join(__dirname, 'loopback.cjs')],
    env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, NODE_ENV: 'test', LANG: 'C.UTF-8',
      ...(compiler ? { SIRA_QA_PRISMA_DIR: compiler } : {}) },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  let sequence = 0;
  const pending = new Map();
  const ready = Promise.withResolvers();
  const exited = once(child, 'exit');
  child.on('message', event => {
    const entry = event.id ? pending.get(event.id) : ready;
    if (!entry) return;
    pending.delete(event.id);
    if (event.failure) entry.reject(Error(event.failure));
    else entry.resolve(event.result);
  });
  child.once('exit', code => {
    const error = Error('Local server exited ' + code);
    ready.reject(error);
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  });

  function ask(op, target, foreign) {
    const id = ++sequence;
    const reply = Promise.withResolvers();
    pending.set(id, reply);
    const timer = setTimeout(() => reply.reject(Error('Timed out: ' + op)), 10_000);
    child.send({ id, op, target, foreign });
    return reply.promise.finally(() => { pending.delete(id); clearTimeout(timer); });
  }

  await ready.promise;
  return {
    ask, pid: child.pid,
    async crash() {
      child.kill('SIGKILL');
      await exited;
    },
    async close() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      try { await ask('end'); }
      catch { child.kill(); }
      await exited;
    },
  };
}

module.exports = { start };
