'use strict';

const { createHash } = require('node:crypto');
const { attemptId, attemptExpired, ATTEMPT_TTL_SECONDS: TTL_SECONDS } = require('./agent-task-retry');

// BullMQ and Temporal deduplicate a job id. Neither can tell whether a
// different attempt superseded it on a different replica. One short Redis
// record per task fences both adapters. Store digests, never the transcript.
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const prefix = queueName => '{' + queueName + '}:attempt:';
const stoppedKey = (queueName, jobId) => prefix(queueName) + 'stop:' + hash(String(jobId));

const RESERVE = `
  if redis.call('EXISTS', KEYS[2], KEYS[3]) > 0 then return 0 end
  local current = redis.call('HMGET', KEYS[1], 'id', 'receipt', 'next', 'started')
  if current[1] == ARGV[1] then
    if current[2] ~= ARGV[2] or current[4] == '1' then return 0 end
    return 1
  end
  if current[1] and current[3] ~= ARGV[1] then return 0 end
  redis.call('HSET', KEYS[1], 'id', ARGV[1], 'receipt', ARGV[2], 'next', ARGV[3], 'started', '0')
  redis.call('EXPIRE', KEYS[1], ARGV[4])
  return 1
`;

const CLAIM = `
  if redis.call('EXISTS', KEYS[2], KEYS[3]) > 0 then return 0 end
  local current = redis.call('HMGET', KEYS[1], 'id', 'receipt', 'started')
  if not current[1] then return -1 end
  if current[1] ~= ARGV[1] or current[2] ~= ARGV[2] or current[3] ~= '0' then return 0 end
  redis.call('HSET', KEYS[1], 'started', '1')
  redis.call('EXPIRE', KEYS[1], ARGV[3])
  return 1
`;

// The original delivery predates any retry record. On a redelivery the
// local worker may still have its old disk image even after a newer retry.
const CURRENT = `
  if redis.call('EXISTS', KEYS[2]) > 0 then return 0 end
  local current = redis.call('HGET', KEYS[1], 'id')
  if current and current ~= ARGV[1] then return 0 end
  return 1
`;

// Read-only confirmation after asynchronous worker preparation. Unlike a
// fresh delivery, a retry always needs its exact, already consumed receipt.
const VERIFY = `
  local current = redis.call('HMGET', KEYS[1], 'id', 'receipt', 'started')
  if current[1] and current[1] ~= ARGV[1] then return 0 end
  if ARGV[2] ~= '' then
    if not current[1] then return -1 end
    if current[2] ~= ARGV[2] or current[3] ~= '1' then return 0 end
  end
  if redis.call('EXISTS', KEYS[2], KEYS[3]) > 0 then return -2 end
  return 1
`;

// Both adapters pass the claimed payload object unchanged to the runner.
// Bind the adapter to that one dispatch without serializing authority into
// the job or retaining a user payload after the adapter releases it.
const dispatches = new WeakMap();

function receipt(queueName, adapter, payload, jobId) {
  const { taskId, user, chatId, retryOf, manualRetry, bootResume } = payload;
  if (!taskId || !user?.id || !chatId || !jobId || retryOf !== taskId
      || (manualRetry === true) === (bootResume === true)) {
    return null;
  }
  if (bootResume && (!payload.previousJobId || jobId !== 'retry-' + attemptId({
    taskId, userId: user.id, jobId: payload.previousJobId,
  }))) return null;
  // Independent producers can generate different trace ids and timestamps
  // for the same request. Bind all execution data, including the model,
  // permissions, memory preference, message pair and checkpoint.
  const { traceId, createdAt, taskType = 'agent_task', ...execution } = payload;
  return [prefix(queueName) + hash(taskId), stoppedKey(queueName, jobId),
    stoppedKey(queueName, bootResume ? payload.previousJobId : jobId), jobId, hash([adapter, taskType, execution])];
}

async function reserveAttempt(redis, queueName, adapter, payload, jobId) {
  const args = receipt(queueName, adapter, payload, jobId);
  if (!args || attemptExpired(payload)) throw new Error('retry_attempt_changed');
  const next = 'retry-' + attemptId({ taskId: payload.taskId, userId: payload.user.id, jobId });
  if (await redis.eval(RESERVE, 3, ...args, next, TTL_SECONDS) !== 1) {
    throw new Error('retry_attempt_changed');
  }
}

async function claimDelivery(redis, queueName, adapter, payload, jobId) {
  const args = receipt(queueName, adapter, payload, jobId);
  if (!args) return false;
  const result = await redis.eval(CLAIM, 3, ...args, TTL_SECONDS);
  if (result === -1) throw new Error('retry_outcome_unknown');
  if (result === 1) dispatches.set(payload, { queueName, adapter, jobId });
  return result === 1;
}

function deliveryCheck(queueName, payload, jobId) {
  const issued = dispatches.get(payload);
  dispatches.delete(payload);
  const retry = payload.manualRetry || payload.bootResume || issued;
  if (retry && (!issued || issued.jobId !== jobId || issued.queueName !== queueName)) return null;
  const verify = async (redis, distinguishStop) => {
    const key = stoppedKey(queueName, jobId);
    const args = retry ? receipt(queueName, issued.adapter, payload, jobId)
      : [prefix(queueName) + hash(payload.taskId), key, key, jobId, ''];
    if (!args) return false;
    const result = await redis.eval(VERIFY, 3, ...args);
    if (result === -1) throw new Error('retry_outcome_unknown');
    if (result === -2 && distinguishStop) return 'cancelled';
    return result === 1;
  };
  return async (connect, { distinguishStop = false } = {}) => {
    // Bound readiness and the command together. A late connection must not
    // issue another read or acquire any right to run the task.
    let timer, expired = false;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        expired = true;
        reject(new Error('queue_outcome_unknown'));
      }, 3000);
    });
    try {
      const read = Promise.resolve(connect()).then(redis => !expired && verify(redis, distinguishStop));
      return await Promise.race([read, deadline]);
    } finally { clearTimeout(timer); }
  };
}

async function recordStop(redis, queueName, jobId) {
  await redis.set(stoppedKey(queueName, jobId), '1', 'EX', TTL_SECONDS);
}

async function currentDelivery(redis, queueName, taskId, jobId) {
  return await redis.eval(CURRENT, 2, prefix(queueName) + hash(taskId), stoppedKey(queueName, jobId), jobId) === 1;
}

module.exports = { reserveAttempt, claimDelivery, recordStop, currentDelivery, deliveryCheck };
