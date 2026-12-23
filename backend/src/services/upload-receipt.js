'use strict';

// A multipart request and its files live on the same private, shared volume.
// Atomic directory rename, not a process-local lock, elects the only producer.
// A lost final write never turns a pending receipt into permission to rerun.
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { computeBodyHash } = require('../middleware/idempotency');
const storage = require('./object-storage');
const { MAX_SAFE_SIMULTANEOUS_DOCUMENTS } = require('../config/document-batch-limits');

const DIR = '.upload-receipts';
const TTL = 24 * 60 * 60_000;
const ACTIVE = 15 * 60_000;
const HASH = /^[a-f0-9]{64}$/;
const GENERATION = /^(\d{13})-[a-f0-9-]{36}$/;
const ERRORS = new Set(['db_create_failed', 'invalid_filename', 'office_temp_lock_file',
  'file_too_large', 'extension_mime_mismatch', 'processing_failed']);

function digest(value) {
  const hash = computeBodyHash(value);
  if (!hash) throw new Error('Upload receipt cannot be identified');
  return hash;
}

function scope(req, userDir) {
  const key = req.get('Idempotency-Key');
  const userId = req.user?.id;
  const apiKey = req.authMethod === 'api_key';
  const actorId = apiKey ? req.apiKey?.id : req.userSession?.id;
  if (!userDir || !userId || typeof actorId !== 'string' || !actorId
      || (!apiKey && req.userSession.userId != null && req.userSession.userId !== userId)) {
    return { status: 'unavailable', code: 403 };
  }
  const read = req.method === 'GET';
  const input = read ? req.query : req.body;
  const { chatId, sourceChannel } = input;
  if (typeof key !== 'string' || !/^[a-zA-Z0-9._~:/+=@-]{1,200}$/.test(key)
      || (chatId !== undefined && (typeof chatId !== 'string' || !chatId || chatId.trim() !== chatId || chatId.length > 200))
      || (read && Object.keys(input).some(field => field !== 'chatId'))
      || (!read && (input.uploadReceipt !== '1' || input.asyncProcessing !== '1'
        || (sourceChannel !== undefined && (typeof sourceChannel !== 'string' || sourceChannel.length > 100))))) {
    return { status: 'conflict', code: 400 };
  }
  const root = path.join(userDir, DIR);
  return {
    userId, chatId, root,
    slot: path.join(root, digest(['upload-v1', userId, key])),
    binding: digest([apiKey ? 'api' : 'session', userId, actorId, chatId || null]),
  };
}

async function hasChat(db, target) {
  const { chatId, userId } = target;
  if (!chatId) return true;
  const chat = await db.chat.findFirst({ where: { id: chatId, userId, deletedAt: null }, select: { id: true } });
  return chat?.id === chatId;
}

// Only stable request inputs: ignore multipart boundaries and temporary names.
// Stream one file at a time. A partial read is never a usable fingerprint.
async function fingerprint(files, sourceChannel) {
  const parts = [];
  for (const file of files) {
    const hash = createHash('sha256');
    let bytes = 0;
    for await (const chunk of createReadStream(file.path)) {
      bytes += chunk.length;
      hash.update(chunk);
    }
    if (bytes !== file.size) throw new Error('Incomplete upload');
    parts.push([file.originalname, file.mimetype, bytes, hash.digest('hex'), file.clientExtracted || null]);
  }
  return digest([sourceChannel || null, parts]);
}

// Keep CUID-shaped ids. The opaque prefix takes 22 base-36 digits of the
// owner + key digest. Two digits cover 1,296 slots (the upload cap is 1,000).
// This makes a single indexed lookup possible even if only slot 999 survived.
function prefix(target) {
  return 'c' + BigInt('0x' + path.basename(target.slot)).toString(36).slice(-22).padStart(22, '0');
}

function fileId(target, index, version = 2) {
  if (!Number.isInteger(index) || index < 0 || index >= Math.min(36 ** 2, MAX_SAFE_SIMULTANEOUS_DOCUMENTS)) {
    throw new Error('Invalid upload index');
  }
  if (version === 1) return 'c' + digest(['multipart-file-v1', path.basename(target.slot), index]).slice(0, 24);
  return prefix(target) + index.toString(36).padStart(2, '0');
}

// If a volume was lost after an INSERT, a shorter (or longer) retry must
// not fill a gap before learning that the key is already present. The range
// also covers failed/deleted rows. This is a backstop, not distributed
// admission: simultaneous new writers still need the same uploads volume.
async function admit(db, target, hash, count) {
  const reservation = await claim(target, hash, count);
  if (reservation.status !== 'claimed') return reservation;
  const start = prefix(target);
  let prior;
  try {
    prior = await db.file.findFirst({
      where: { userId: target.userId, id: { gte: start + '00', lte: start + 'zz', startsWith: start } },
      select: { id: true },
    });
  } catch {
    return publish(reservation, 'unavailable');
  }
  if (prior) return publish(reservation, 'conflict');
  return reservation;
}

// No second insert on a lost database acknowledgement. A matching id alone
// is not enough: only this exact Multer write may continue to processing.
async function confirmInsert(db, data) {
  const { id, userId } = data;
  let row;
  try {
    row = await db.file.findFirst({
      where: { id, userId, deletedAt: null },
      select: { id: true, userId: true, filename: true, path: true, originalName: true, size: true, mimeType: true },
    });
  } catch {
    return { uncertain: 'unavailable' };
  }
  if (!row) return {};
  if (!['id', 'userId', 'filename', 'path', 'originalName', 'size', 'mimeType'].every(k => row[k] === data[k])) {
    return { uncertain: 'conflict', discard: row.path !== data.path };
  }
  return { row };
}

async function write(file, data) {
  await fs.writeFile(file, JSON.stringify(data), { flag: 'wx', mode: 0o600, flush: true });
}

// The unique generation directory prevents an old writer or maintenance pass
// from changing the next reservation even if it is paused past expiry.
async function claim(target, hash, count) {
  const { root, slot, binding } = target;
  const createdAt = Date.now();
  const generation = createdAt + '-' + randomUUID();
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const stage = await fs.mkdtemp(path.join(root, '.pending-'));
  let published = false;
  try {
    const sub = path.join(stage, generation);
    await fs.mkdir(sub, { mode: 0o700 });
    await write(path.join(sub, 'claim'), { binding, hash, count, version: 2 });
    try {
      // A populated slot cannot be replaced by a competing rename.
      await fs.rename(stage, slot);
      published = true;
    } catch (err) {
      if (err.code !== 'ENOTEMPTY' && err.code !== 'EEXIST') throw err;
      return await inspect(target, hash);
    }
    return { status: 'claimed', dir: path.join(slot, generation), count, createdAt };
  } finally {
    if (!published) await fs.rm(stage, { force: true, recursive: true });
  }
}

async function inspect(target, hash) {
  let entries;
  try { entries = await fs.readdir(target.slot); } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return { status: hash ? 'conflict' : 'missing' };
  }
  const stamp = entries.length === 1 && GENERATION.exec(entries[0]);
  if (!stamp) throw new Error('Invalid upload reservation');
  const age = Date.now() - Number(stamp[1]);
  if (age >= TTL) return { status: hash ? 'conflict' : 'missing' };
  const dir = path.join(target.slot, entries[0]);
  const record = JSON.parse(await fs.readFile(path.join(dir, 'claim'), 'utf8'));
  if ((record.version !== undefined && record.version !== 2)
      || age < 0 || typeof record.hash !== 'string' || !HASH.test(record.hash)
      || typeof record.binding !== 'string' || !HASH.test(record.binding)
      || !Number.isInteger(record.count) || record.count < 1 || record.count > MAX_SAFE_SIMULTANEOUS_DOCUMENTS) {
    throw new Error('Invalid upload claim');
  }
  if (record.binding !== target.binding) return { status: hash ? 'conflict' : 'missing' };
  if (hash && hash !== record.hash) return { status: 'conflict' };
  let items;
  try { items = JSON.parse(await fs.readFile(path.join(dir, 'ready'), 'utf8')); } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return { status: age < ACTIVE ? 'pending' : 'conflict' };
  }
  if (items === 'conflict' || items === 'unavailable') return { status: items };
  if (!Array.isArray(items) || items.length !== record.count) throw new Error('Invalid upload result');
  return { status: 'ready', items, version: record.version || 1 };
}

function compact(results) {
  return results.map((item, index) => item.success
    ? { index, id: item.id, size: item.size }
    : { index, code: ERRORS.has(item.code) ? item.code : 'processing_failed' });
}

function finish(claimed, results) {
  if (results.length !== claimed.count) throw new Error('Incomplete upload result');
  return publish(claimed, results.find(item => item.uncertain)?.uncertain || compact(results));
}

async function publish(claimed, items) {
  if (Date.now() - claimed.createdAt >= TTL) return { status: 'conflict' };
  const file = path.join(claimed.dir, 'partial');
  await write(file, items);
  await fs.rename(file, path.join(claimed.dir, 'ready'));
  return Array.isArray(items) ? { status: 'ready', items, version: 2 } : { status: items };
}

// A matching remote reference records a successful handoff to object storage.
// The receipt must not contact the provider, nor require the old local file.
async function available(target, row, size) {
  if (!row.filename || path.basename(row.filename) !== row.filename) return false;
  if (storage.isRemote(row.path)) {
    return storage.keyFromRef(row.path) === storage.uploadKey(target.userId, row.filename);
  }
  const expected = path.join(path.dirname(target.root), row.filename);
  if (row.path !== expected) return false;
  const stat = await fs.stat(expected);
  return stat.isFile() && stat.size === size;
}

// Never replay stale names, URLs or extracted data. Validate the entire batch
// against the current owner before projecting even the first item.
async function recover(db, target, { items, version }, uploadResponseForFile, dbFileSize) {
  const ids = new Set();
  for (const [index, item] of items.entries()) {
    if (item.index !== index || (item.id !== undefined
      ? item.id !== fileId(target, index, version) || ids.has(item.id) || !Number.isSafeInteger(item.size)
        || item.size < 0 || item.code !== undefined
      : !ERRORS.has(item.code))) throw new Error('Invalid upload item');
    if (item.id) ids.add(item.id);
  }
  const { userId } = target;
  const rows = ids.size ? await db.file.findMany({
    where: { userId, deletedAt: null, id: { in: [...ids] } },
    select: { id: true, filename: true, userId: true, originalName: true, mimeType: true, processingStage: true, path: true, size: true },
  }) : [];
  const byId = new Map(rows.map(row => [row.id, row]));
  if (byId.size !== ids.size || [...ids].some(id => byId.get(id)?.userId !== userId)
      || !await hasChat(db, target)) return { status: 'conflict' };
  // Avoid unbounded parallel filesystem reads on a large batch.
  for (let i = 0; i < items.length; i += 8) {
    const present = await Promise.all(items.slice(i, i + 8).map(({ id, size }) => {
      if (!id) return true;
      const row = byId.get(id);
      return row.size === dbFileSize(size) && available(target, row, size);
    }));
    if (!present.every(Boolean)) return { status: 'unavailable' };
  }
  const files = items.map(({ index, id, size, code }) => {
    if (!id) return {
      index, success: false, status: 'failed', processingStage: 'failed', code,
      error: 'No se pudo procesar este archivo de la subida.',
    };
    const row = byId.get(id);
    return { index, ...uploadResponseForFile({
      originalname: row.originalName, filename: row.filename, size, mimetype: row.mimeType,
    }, row, { processingStage: row.processingStage }) };
  });
  return { status: 'ready', files };
}

// Reuse the periodic pass over user directories. A claim is never reclaimed
// merely because the client stopped waiting or a worker did not acknowledge it.
async function sweep(userDir, now = Date.now()) {
  const root = path.join(userDir, DIR);
  const entries = await fs.opendir(root).catch(() => null);
  if (!entries) return;
  for await (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const slot = path.join(root, entry.name);
    if (/^\.pending-[a-zA-Z0-9]{6}$/.test(entry.name)) {
      const stat = await fs.stat(slot).catch(() => null);
      if (stat && now - stat.mtimeMs >= TTL) await fs.rm(slot, { force: true, recursive: true });
    } else if (HASH.test(entry.name)) {
      const names = await fs.readdir(slot).catch(() => []);
      for (const name of names) {
        const generation = GENERATION.exec(name);
        if (!generation || now - Number(generation[1]) < TTL) continue;
        await fs.rm(path.join(slot, name), { force: true, recursive: true });
        await fs.rmdir(slot).catch(() => {});
      }
    }
  }
}

module.exports = { scope, hasChat, fingerprint, fileId, confirmInsert, claim, admit, inspect, finish, recover, sweep, TTL, ACTIVE };
