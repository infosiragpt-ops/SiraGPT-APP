'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { createTurnCoordinator } = require('./turn-coordination');

// A lease names one process-local AbortController. The request and ack
// expire independently. Never put a user id, prompt, URL or client key
// in a Redis command. One hash slot per exact (owner, stream, chat, scope).
const digest = value => createHash('sha256').update(value).digest('hex');
const base = key => 'sira:stop:v1:{' + digest(key) + '}';
const identity = id => digest(id || '') + '.';

// Only refresh the lease periodically. Most polls are reads. A single
// timer per active request avoids a dedicated blocking Redis connection.
const POLL = [
  "if redis.call('get', KEYS[1]) ~= ARGV[1] then return -1 end",
  "if redis.call('get', KEYS[2]) == ARGV[1] then return 1 end",
  "if redis.call('pttl', KEYS[1]) < tonumber(ARGV[2]) / 2 then",
  "  redis.call('pexpire', KEYS[1], ARGV[2])",
  'end',
  'return 0',
].join('\n');

const ASK = [
  "if redis.call('get', KEYS[1]) ~= ARGV[1] then return 0 end",
  "redis.call('set', KEYS[2], ARGV[1], 'px', ARGV[2])",
  'return 1',
].join('\n');

const RELEASE = [
  "if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('del', KEYS[1]) end",
  "if redis.call('get', KEYS[2]) == ARGV[1] then redis.call('del', KEYS[2]) end",
  // A concurrent waiter can only see the ack for its own nonce.
  "if ARGV[2] == '1' then redis.call('set', KEYS[3], '1', 'px', ARGV[3]) end",
  'return 1',
].join('\n');

function createStopRelay({ client, pollMs = 400, leaseMs = 15_000, waitMs = 1600 } = {}) {
  let redis = client;
  let connecting;
  async function ready() {
    if (!redis) {
      if (!process.env.REDIS_URL) return null;
      const Redis = require('ioredis');
      redis = new Redis(process.env.REDIS_URL, {
        lazyConnect: true, connectTimeout: 500, commandTimeout: 500,
        enableOfflineQueue: false, maxRetriesPerRequest: 0, autoResendUnfulfilledCommands: false,
      });
      redis.on('error', () => { /* A local Stop never depends on Redis. */ });
      connecting = redis.connect().catch(() => {}).finally(() => { connecting = null; });
    }
    if (connecting) await connecting;
    if (redis.status !== 'ready') throw Error('relay_unavailable');
    return redis;
  }

  async function register(key, requestId, stop) {
    if (!key || typeof stop !== 'function') return null;
    const owner = base(key);
    const request = owner + ':request';
    const nonce = randomUUID();
    const token = identity(requestId) + nonce;
    let connection;
    try {
      connection = await ready();
      if (!connection) return null;
      const acquired = await connection.set(owner, token, 'PX', leaseMs, 'NX');
      if (!acquired) return { conflict: true };
    } catch { return null; }

    let timer;
    let closing;
    function close(confirmed = false) {
      if (!closing) {
        clearTimeout(timer);
        closing = connection.eval(RELEASE, 3, owner, request, owner + ':ack:' + nonce,
          token, confirmed ? 1 : 0, waitMs * 2).catch(() => {});
      }
      return closing;
    }

    async function poll() {
      if (closing) return;
      try {
        const result = await connection.eval(POLL, 2, owner, request, token, leaseMs);
        if (closing) return;
        if (result === -1) return close();
        if (result === 1) return close(stop() === true);
      } catch { /* Retry on the next tick. A lost lease cannot be renewed. */ }
      if (!closing) schedule();
    }
    function schedule() {
      timer = setTimeout(poll, pollMs);
      timer.unref();
    }
    schedule();
    return { close: () => close() };
  }

  async function requestStop(key, requestId) {
    if (!key) return 'missing';
    const owner = base(key);
    try {
      const connection = await ready();
      if (!connection) return 'disabled';
      const token = await connection.get(owner);
      const prefix = identity(requestId);
      if (!token?.startsWith(prefix)) return 'missing';
      const nonce = token.slice(prefix.length);
      if (!/^[0-9a-f-]{36}$/.test(nonce)) return 'missing';
      const command = await connection.eval(ASK, 2, owner, owner + ':request', token, waitMs);
      if (!command) return 'missing';
      const end = Date.now() + waitMs;
      do {
        await delay(Math.min(60, pollMs));
        if (await connection.get(owner + ':ack:' + nonce)) return 'confirmed';
      } while (Date.now() < end);
      return 'unconfirmed';
    } catch { return 'unavailable'; }
  }

  const coordinator = createTurnCoordinator({ connect: ready });
  return { register, requestStop, claimTurn: coordinator.claim };
}

module.exports = { createStopRelay, turnStopRelay: createStopRelay() };
