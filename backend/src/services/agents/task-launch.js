'use strict';

// Launch receipts live next to the durable task store. Cooperating
// processes must share that volume. Never store a prompt, file name, raw
// key or account identifier in the receipt.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { computeBodyHash } = require('../../middleware/idempotency');

const DIGEST = /^[0-9a-f]{64}$/;
const RECEIPT = /^([0-9a-f-]{36})\.receipt$/;
const MIN_RETENTION_MS = 24 * 60 * 60 * 1000;
const KINDS = new Set(['task', 'document-cycle', 'image', 'speech', 'music', 'webdev', 'viz', 'math', 'plan', 'artifact', 'model3d', 'research']);

function identity({ userId, chatId, kind, keyHash, requestHash }) {
  if (!userId || !KINDS.has(kind) ||
      typeof keyHash !== 'string' || !DIGEST.test(keyHash) ||
      typeof requestHash !== 'string' || !DIGEST.test(requestHash)) return null;
  const scope = computeBodyHash(['agent-launch-v1', String(userId), chatId || null, kind, keyHash]);
  return { scope, requestHash };
}

function requestIdentity({ body, header, userId, kind }) {
  const supplied = Object.hasOwn(body, 'idempotencyKey');
  if (!supplied && header === undefined) return { disabled: true };
  const key = supplied ? body.idempotencyKey : header;
  if (typeof key !== 'string' || !/^[a-zA-Z0-9._~:/+=@-]{1,200}$/.test(key) ||
      (header !== undefined && header !== key)) return null;
  const payload = { ...body };
  delete payload.idempotencyKey;
  return identity({
    userId, chatId: body.chatId, kind, keyHash: computeBodyHash(key),
    requestHash: computeBodyHash(payload),
  });
}

function slot(dir, id) {
  if (!id || !DIGEST.test(id.scope) || !DIGEST.test(id.requestHash)) throw new Error('invalid_launch');
  return path.join(dir, '.launches', id.scope);
}

function lookup(dir, id) {
  const base = slot(dir, id);
  let entries;
  try { entries = fs.readdirSync(base); } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  const match = entries.length === 1 && RECEIPT.exec(entries[0]);
  if (!match) throw new Error('invalid_receipt');
  const saved = JSON.parse(fs.readFileSync(path.join(base, entries[0]), 'utf8'));
  if (!DIGEST.test(saved.requestHash) || !Number.isSafeInteger(saved.createdAt)) throw new Error('invalid_receipt');
  if (saved.requestHash !== id.requestHash) return { outcome: 'conflict' };
  return { outcome: 'replay', taskId: match[1], createdAt: saved.createdAt };
}

function claim(dir, id, taskId = crypto.randomUUID()) {
  if (typeof taskId !== 'string' || !RECEIPT.test(taskId + '.receipt')) throw new Error('invalid_task_id');
  const base = slot(dir, id);
  const parent = path.dirname(base);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const stage = fs.mkdtempSync(path.join(parent, '.pending-'));
  const createdAt = Date.now();
  try {
    fs.writeFileSync(path.join(stage, taskId + '.receipt'),
      JSON.stringify({ createdAt, requestHash: id.requestHash }), { flag: 'wx', mode: 0o600, flush: true });
    try {
      // A nonempty directory cannot replace another nonempty directory.
      // Competing processes see one complete receipt, never a partial write.
      fs.renameSync(stage, base);
    } catch (err) {
      if (!['EEXIST', 'ENOTEMPTY'].includes(err.code)) throw err;
      const existing = lookup(dir, id);
      if (!existing) throw err;
      return existing;
    }
    return { outcome: 'claimed', taskId, createdAt };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

// Retain while the snapshot exists, even for a very long running task.
// If pruned early for capacity, the receipt still suppresses relaunches
// for at least 24 hours. GC only removes the exact UUID it inspected.
function prune(dir, now = Date.now()) {
  const parent = path.join(dir, '.launches');
  if (!fs.existsSync(parent)) return;
  for (const name of fs.readdirSync(parent)) {
    if (!DIGEST.test(name)) continue;
    try {
      const base = path.join(parent, name);
      const entries = fs.readdirSync(base);
      const match = entries.length === 1 && RECEIPT.exec(entries[0]);
      if (!match) continue;
      const file = path.join(base, entries[0]);
      if (fs.statSync(file).mtimeMs > now - MIN_RETENTION_MS) continue;
      if (fs.existsSync(path.join(dir, match[1] + '.json'))) continue;
      fs.unlinkSync(file);
      fs.rmdirSync(base);
    } catch { /* another sweeper may already have processed the receipt */ }
  }
}

module.exports = { requestIdentity, identity, lookup, claim, prune, MIN_RETENTION_MS };
