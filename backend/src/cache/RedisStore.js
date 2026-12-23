'use strict';

/**
 * RedisStore — L2 cache backed by Redis (ioredis-compatible).
 *
 * The constructor accepts an injected client so tests can pass a fake; in
 * production, callers either pass an existing ioredis instance or call the
 * `createRedisStore(env)` factory which lazily requires ioredis.
 *
 * Failure policy: every Redis call is best-effort. Errors are swallowed and
 * surfaced as `null` from get / no-op from set. The cache must never bring
 * down the request path — a Redis blip becomes a cache miss, nothing more.
 */

const DEFAULT_PREFIX = 'sira:cache:';
const DEFAULT_TTL_SECONDS = 5 * 60;

// For callers which opt into ordered publication. Use the server clock plus
// a per-key tie breaker so independent application clocks cannot reorder
// starts. Each script accesses one Redis key, including on clustered Redis.
const RESERVE = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000000 + tonumber(t[2])
local last = tonumber(redis.call('GET', KEYS[1])) or 0
local ticket = string.format('%.0f', math.max(now, last + 1))
redis.call('SET', KEYS[1], ticket, 'PX', ARGV[1])
return ticket`;

// Compare against successful publications only. A reservation followed by
// an error or Stop must not invalidate an earlier successful answer.
const PUBLISH = `
local raw = redis.call('GET', KEYS[1])
if raw then
  local ok, old = pcall(cjson.decode, raw)
  if ok and type(old) == 'table' then
    local prev = tonumber(old._cacheOrder)
    if prev and prev >= tonumber(ARGV[1]) then return 0 end
  end
end
redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[3])
return 1`;

class RedisStore {
  constructor({
    redis,
    prefix = DEFAULT_PREFIX,
    ttlSeconds = DEFAULT_TTL_SECONDS,
    onError = null,
  } = {}) {
    if (!redis || typeof redis.get !== 'function' || typeof redis.set !== 'function') {
      throw new TypeError('RedisStore: redis client with get/set is required');
    }
    this._redis = redis;
    this._prefix = String(prefix);
    this._ttl = ttlSeconds;
    this._onError = typeof onError === 'function' ? onError : null;
  }

  _k(key) {
    return `${this._prefix}${key}`;
  }

  _emitErr(op, err) {
    if (this._onError) {
      try { this._onError(op, err); } catch (_e) { /* swallow */ }
    }
  }

  async get(key) {
    try {
      const raw = await this._redis.get(this._k(key));
      if (raw == null) return undefined;
      return JSON.parse(raw);
    } catch (err) {
      this._emitErr('get', err);
      return undefined;
    }
  }

  async set(key, value, ttlMs) {
    let ttl = this._ttl;
    if (Number.isFinite(ttlMs) && ttlMs > 0) {
      ttl = Math.max(1, Math.round(ttlMs / 1000));
    }
    const payload = JSON.stringify(value);
    try {
      await this._redis.set(this._k(key), payload, 'EX', ttl);
      return true;
    } catch (err) {
      this._emitErr('set', err);
      return false;
    }
  }

  async delete(key) {
    try {
      const n = await this._redis.del(this._k(key));
      return Number(n) > 0;
    } catch (err) {
      this._emitErr('del', err);
      return false;
    }
  }

  async reserveOrder(key, ttlMs) {
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) return null;
    try {
      const ticket = await this._redis.eval(RESERVE, 1, this._k(key) + ':order', ttlMs);
      return typeof ticket === 'string' && /^\d{1,16}$/.test(ticket) ? ticket : null;
    } catch (err) {
      this._emitErr('reserveOrder', err);
      return null;
    }
  }

  // true = published, false = superseded, null = unavailable. Legacy JSON
  // records are readable. A null value leaves only an expiring order marker.
  async setIfNewer(key, value, ttlMs, ticket) {
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || typeof ticket !== 'string' || !/^\d{1,16}$/.test(ticket)) return null;
    try {
      const encoded = JSON.stringify({ ...value, _cacheOrder: ticket });
      const result = await this._redis.eval(PUBLISH, 1, this._k(key), ticket, encoded, ttlMs);
      return result === 1 ? true : result === 0 ? false : null;
    } catch (err) {
      this._emitErr('setIfNewer', err);
      return null;
    }
  }
}

/**
 * Lazily build a RedisStore from env. Returns null when REDIS_URL is unset
 * or ioredis can't be loaded — callers fall back to L1-only.
 */
function createRedisStore(env = process.env, options = {}) {
  if (options.redis) {
    return new RedisStore({
      redis: options.redis,
      prefix: options.prefix,
      ttlSeconds: options.ttlSeconds,
      onError: options.onError,
    });
  }
  if (!env.REDIS_URL) return null;
  let IORedis;
  try {
    IORedis = require('ioredis');
  } catch (_err) {
    return null;
  }
  const client = new IORedis(env.REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableReadyCheck: false,
    connectTimeout: 2000,
  });
  client.on('error', () => { /* surfaced via onError on calls */ });
  return new RedisStore({
    redis: client,
    prefix: options.prefix,
    ttlSeconds: options.ttlSeconds,
    onError: options.onError,
  });
}

module.exports = { RedisStore, createRedisStore, DEFAULT_PREFIX, DEFAULT_TTL_SECONDS };
