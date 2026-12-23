'use strict';

const { createHash, randomUUID } = require('node:crypto');

const digest = value => createHash('sha256').update(value).digest('hex');

// Both keys use the same Redis Cluster slot. A short lease arbitrates the
// first history read. A separate, longer receipt is installed before action
// dispatch so a crashed producer cannot be silently replaced at lease expiry.
const CLAIM = `
local live = redis.call('get', KEYS[1])
if live then
  if string.sub(live, 1, 64) ~= ARGV[1] then return 'conflict' end
  if string.sub(live, 66, 129) == ARGV[2] then return 'stream_in_progress' end
  return 'turn_in_progress'
end
local sent = redis.call('get', KEYS[2])
if sent then
  if sent ~= ARGV[1] then return 'conflict' end
  return 'verify'
end
redis.call('set', KEYS[1], ARGV[3], 'PX', ARGV[4])
return 'acquired'`;

const SEAL = `
if redis.call('get', KEYS[1]) ~= ARGV[1] then return 0 end
if redis.call('exists', KEYS[2]) ~= 0 then return 0 end
redis.call('set', KEYS[2], ARGV[2], 'PX', ARGV[3])
return 1`;

const RENEW = `
if redis.call('get', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('pexpire', KEYS[1], ARGV[2])
if redis.call('get', KEYS[2]) == ARGV[3] then redis.call('pexpire', KEYS[2], ARGV[4]) end
return 1`;

const CLOSE = `
if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end
return 0`;

// Only hashes and random ownership tokens are stored. The answer and tool
// outputs are read from the authenticated chat, never from this ledger.
function createTurnCoordinator({ connect, leaseMs = 45_000, retentionMs = 86_400_000 } = {}) {
  const unavailable = { outcome: 'unavailable' };

  async function claim(key, requestFingerprint, streamId) {
    if (!key || !requestFingerprint) return unavailable;
    const scope = 'sira:turn:v1:{' + digest(key) + '}';
    const live = scope + ':live', sent = scope + ':sent';
    const fingerprint = digest(requestFingerprint);
    const stream = digest(String(streamId || ''));
    const nonce = fingerprint + ':' + stream + ':' + randomUUID();
    let redis;
    try {
      redis = await connect();
      if (!redis) return { outcome: 'local' };
      const result = await redis.eval(CLAIM, 2, live, sent, fingerprint, stream, nonce, leaseMs);
      if (result !== 'acquired') {
        return ['conflict', 'turn_in_progress', 'stream_in_progress', 'verify'].includes(result)
          ? { outcome: result } : unavailable;
      }
    } catch { return unavailable; }

    let timer, closing, sealed = false;
    function schedule() {
      if (closing) return;
      timer = setTimeout(refresh, Math.floor(leaseMs / 3));
      timer.unref?.();
    }
    async function refresh() {
      try {
        if (!await redis.eval(RENEW, 2, live, sent, nonce, leaseMs, fingerprint, retentionMs)) return;
      } catch { /* A lost lease cannot pass SEAL. An existing receipt remains. */ }
      schedule();
    }
    schedule();
    return {
      outcome: 'acquired',
      async seal() {
        if (closing || sealed) return false;
        sealed = true;
        try {
          const accepted = await redis.eval(SEAL, 2, live, sent, nonce, fingerprint, retentionMs);
          return accepted === 1 && !closing;
        } catch { return false; }
      },
      close() {
        if (!closing) {
          clearTimeout(timer);
          closing = Promise.resolve().then(() => redis.eval(CLOSE, 1, live, nonce)).catch(() => {});
        }
        return closing;
      },
    };
  }
  return { claim };
}

module.exports = { createTurnCoordinator };
