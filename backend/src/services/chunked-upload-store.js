'use strict';

/**
 * chunked-upload-store — resumable, chunked uploads for large media.
 *
 * Production sits behind a Cloudflare tunnel whose proxy rejects any single
 * request body above 100 MB, so a 300 MB lecture video could never reach the
 * backend in one multipart POST. The composer now splits big files into
 * chunks (default 16 MB) and the backend reassembles them on disk:
 *
 *   init      → creates `<userDir>/.parts/<uploadId>.part` (+ `.json` meta)
 *   chunk N   → written at offset N × chunkSize (retries / out-of-order safe)
 *   status    → which chunks already landed + when the session expires, so
 *               the client resumes after an outage, a deploy or a reload
 *               instead of sending every byte again
 *   complete  → every chunk present + size matches → renamed to the same
 *               `files-<ts>-<rand>.<ext>` layout multer produces, and handed
 *               to the regular processing pipeline as a multer-like object.
 *               Idempotent: the meta stays for an hour with the File id, so a
 *               complete whose first response was lost answers the same row.
 *
 * State lives on disk (meta JSON next to the part file) so a backend restart
 * between chunks does not lose the upload. Sessions untouched for
 * `SIRAGPT_CHUNKED_UPLOAD_STALE_MS` (48 h) are swept on init and by a global,
 * unref'd sweeper over every `<UPLOAD_DIR>/<user>/.parts`. A full disk is a
 * typed 507 (`insufficient_storage`): checked up front with statfs and mapped
 * from ENOSPC on every write.
 */

const fs = require('fs');
const fsPromises = require('fs/promises');
const path = require('path');
const { createHash, randomUUID } = require('crypto');
const { createKeyMutex } = require('../utils/key-mutex');

const MB = 1024 * 1024;
const DEFAULT_CHUNK_BYTES = 16 * MB;
const PART_BYTES = 8 * MB;
const MIN_CHUNK_BYTES = 1 * MB;
const MAX_CHUNK_BYTES = 64 * MB;
const HOUR_MS = 60 * 60 * 1000;
// A 5 h lecture over a slow uplink, a laptop that sleeps overnight or a long
// outage must still find its bytes on the server the next day.
const DEFAULT_STALE_MS = 48 * HOUR_MS;
const MIN_STALE_MS = 10 * 60 * 1000;
const MAX_STALE_MS = 30 * 24 * HOUR_MS;
// How long a finished upload keeps its meta (with the File id) so a repeated
// complete answers the same row instead of a 404.
const COMPLETED_RETENTION_MS = HOUR_MS;
// Free space required before a chunked upload starts: the file plus 10 %.
const FREE_SPACE_FACTOR = 1.1;
const DEFAULT_SWEEP_INTERVAL_MS = 30 * 60 * 1000;
const PARTS_DIR = '.parts';
const INSUFFICIENT_STORAGE_MESSAGE = 'No hay espacio suficiente en el servidor para guardar este archivo. Inténtalo más tarde o avisa al administrador.';

/** Stale window for unfinished sessions (env `SIRAGPT_CHUNKED_UPLOAD_STALE_MS`, default 48 h). */
function resolveStaleMs(env = process.env) {
  const raw = Number(env && env.SIRAGPT_CHUNKED_UPLOAD_STALE_MS);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_STALE_MS;
  return Math.min(MAX_STALE_MS, Math.max(MIN_STALE_MS, Math.floor(raw)));
}

// Every operation on one upload (chunk, complete, abort) is a read-modify-write
// of its meta JSON plus the part file. Requests for the same upload can overlap
// (a retried chunk whose first attempt is still running, a client sending chunks
// in parallel, a doubled complete), so they run one at a time per upload. The
// body is already buffered by express.raw before the handler, so this only
// serialises the short disk work. In-process: production runs one node process.
const uploadLocks = createKeyMutex();

function withUploadLock(userDir, uploadId, fn) {
  return uploadLocks.withLock(metaPathFor(userDir, uploadId), fn);
}

class ChunkedUploadError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'ChunkedUploadError';
    this.status = status;
    this.code = code;
  }
}

function notFoundError() {
  return new ChunkedUploadError(404, 'upload_not_found', 'La subida no existe o caducó. Vuelve a adjuntar el archivo.');
}

function isNoSpaceError(err) {
  const code = err && err.code;
  return code === 'ENOSPC' || code === 'EDQUOT';
}

function insufficientStorageError() {
  return new ChunkedUploadError(507, 'insufficient_storage', INSUFFICIENT_STORAGE_MESSAGE);
}

/** A full disk (or quota) becomes a typed 507; anything else is returned as is. */
function mapStorageError(err) {
  return isNoSpaceError(err) ? insufficientStorageError() : err;
}

async function withStorageErrors(fn) {
  try {
    return await fn();
  } catch (err) {
    throw mapStorageError(err);
  }
}

/**
 * Free bytes on the filesystem that holds `dir`, or null when statfs is not
 * available (old runtime, exotic filesystem): the preflight is then skipped
 * and ENOSPC on write stays the safety net.
 */
async function freeBytesAt(dir, statfs = fsPromises.statfs) {
  if (typeof statfs !== 'function') return null;
  try {
    const st = await statfs(dir);
    const free = Number(st && st.bavail) * Number(st && st.bsize);
    return Number.isFinite(free) && free >= 0 ? free : null;
  } catch (_) {
    return null;
  }
}

/**
 * Preflight: refuse up front (507) when the disk cannot hold `size × 1.1`,
 * instead of failing at chunk N of a multi-gigabyte upload.
 */
async function assertFreeSpace({ dir, size, statfs } = {}) {
  const needed = Math.ceil(Number(size) * FREE_SPACE_FACTOR);
  if (!Number.isFinite(needed) || needed <= 0) return { checked: false, free: null, needed: 0 };
  const free = await freeBytesAt(dir, statfs);
  if (free === null) return { checked: false, free: null, needed };
  if (free < needed) {
    console.warn(`[chunked-upload] insufficient storage: need ${needed} bytes, ${free} free`);
    throw insufficientStorageError();
  }
  return { checked: true, free, needed };
}

function safeExt(name) {
  const ext = path.extname(String(name || '')).toLowerCase();
  return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '';
}

function isValidUploadId(id) {
  return /^[a-f0-9]{32}$/.test(String(id || ''));
}

function partsDirFor(userDir) {
  return path.join(userDir, PARTS_DIR);
}

function metaPathFor(userDir, uploadId) {
  return path.join(partsDirFor(userDir), `${uploadId}.json`);
}

function partPathFor(userDir, uploadId) {
  return path.join(partsDirFor(userDir), `${uploadId}.part`);
}

async function pathExists(p) {
  try {
    await fsPromises.access(p);
    return true;
  } catch (_) {
    return false;
  }
}

function invalidState() {
  return new ChunkedUploadError(500, 'upload_meta_corrupt', 'No se pudo confirmar el estado de la subida.');
}

function partLength(expected, part) {
  return Math.min(PART_BYTES, expected - part * PART_BYTES);
}

// Old metadata contains only complete indexes. Never infer progress from the
// length of a sparse file, or turn a malformed part map into missing pieces.
function validateLayout(meta, uploadId) {
  if (meta?.uploadId !== uploadId || !Number.isSafeInteger(meta.size) || meta.size <= 0 ||
      !Number.isSafeInteger(meta.chunkSize) || meta.chunkSize !== normalizeChunkSize(meta.chunkSize) ||
      meta.totalChunks !== Math.ceil(meta.size / meta.chunkSize) || !Array.isArray(meta.received) ||
      receivedIndexes(meta).length !== meta.received.length) throw invalidState();
  if (meta.partSize === undefined && meta.receivedParts === undefined) return;
  const parts = meta.receivedParts;
  if (meta.partSize !== PART_BYTES || !parts || typeof parts !== 'object' || Array.isArray(parts)) throw invalidState();
  const complete = new Set(meta.received);
  for (const [key, numbers] of Object.entries(parts)) {
    const idx = Number(key);
    if (String(idx) !== key || !Number.isInteger(idx) || idx < 0 || idx >= meta.totalChunks || complete.has(idx)) throw invalidState();
    const count = Math.ceil(chunkBytesFor(meta, idx) / PART_BYTES);
    if (!Array.isArray(numbers) || !numbers.length || numbers.length >= count ||
        numbers.some((n, i) => !Number.isInteger(n) || n < 0 || n >= count || (i > 0 && numbers[i - 1] >= n))) {
      throw invalidState();
    }
  }
}

async function checkStagedBytes(userDir, meta) {
  if (meta.finalizing || meta.completedAt) return;
  let min = 0;
  for (const idx of meta.received) min = Math.max(min, idx * meta.chunkSize + chunkBytesFor(meta, idx));
  for (const [key, numbers] of Object.entries(meta.receivedParts || {})) {
    const idx = Number(key);
    const last = numbers[numbers.length - 1];
    min = Math.max(min, idx * meta.chunkSize + last * PART_BYTES + partLength(chunkBytesFor(meta, idx), last));
  }
  const stat = await fsPromises.stat(partPathFor(userDir, meta.uploadId)).catch((err) => {
    if (err.code === 'ENOENT') throw invalidState();
    throw err;
  });
  if (!stat.isFile() || stat.size < min || stat.size > meta.size) throw invalidState();
}

async function readMeta(userDir, uploadId) {
  if (!isValidUploadId(uploadId)) throw new ChunkedUploadError(400, 'bad_upload_id', 'Identificador de subida inválido.');
  let raw;
  try {
    raw = await fsPromises.readFile(metaPathFor(userDir, uploadId), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') throw notFoundError();
    throw err;
  }
  let meta;
  try {
    meta = JSON.parse(raw);
  } catch (_) {
    throw invalidState();
  }
  validateLayout(meta, uploadId);
  return meta;
}

async function writeMeta(userDir, meta) {
  const target = metaPathFor(userDir, meta.uploadId);
  const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fsPromises.writeFile(tmp, JSON.stringify(meta), 'utf8');
    await fsPromises.rename(tmp, target);
  } catch (err) {
    await fsPromises.unlink(tmp).catch(() => {});
    throw mapStorageError(err);
  }
}

function normalizeChunkSize(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_CHUNK_BYTES;
  return Math.min(MAX_CHUNK_BYTES, Math.max(MIN_CHUNK_BYTES, Math.floor(n)));
}

function chunkBytesFor(meta, idx) {
  return idx === meta.totalChunks - 1 ? meta.size - idx * meta.chunkSize : meta.chunkSize;
}

function receivedIndexes(meta) {
  const list = Array.isArray(meta.received) ? meta.received : [];
  return [...new Set(list.filter((i) => Number.isInteger(i) && i >= 0 && i < meta.totalChunks))].sort((a, b) => a - b);
}

function lastTouchedMs(meta) {
  const touched = Date.parse(meta.updatedAt || meta.createdAt || '');
  return Number.isFinite(touched) ? touched : 0;
}

function expiresAtMs(meta, staleMs) {
  if (meta.completedAt) {
    const done = Date.parse(meta.completedAt);
    return (Number.isFinite(done) ? done : lastTouchedMs(meta)) + COMPLETED_RETENTION_MS;
  }
  return lastTouchedMs(meta) + staleMs;
}

function multerFileFor(userDir, meta, filename) {
  return {
    fieldname: 'files',
    originalname: meta.name,
    encoding: '7bit',
    mimetype: meta.mimeType,
    size: meta.size,
    destination: userDir,
    filename,
    path: path.join(userDir, filename),
    chunked: true,
    // The browser extracted this audio from a larger source (validated at init).
    clientExtracted: meta.clientExtracted || null,
  };
}

/**
 * @param {object} opts
 * @param {string} opts.userDir  the user's upload directory (already resolved/validated)
 * @param {string} opts.name     original file name
 * @param {number} opts.size     total bytes
 * @param {string} opts.mimeType declared mime
 * @param {number} [opts.chunkSize]
 * @param {number} opts.maxBytes hard cap for this file family
 * @param {boolean} [opts.checkFreeSpace] refuse with 507 when the disk cannot hold size × 1.1
 * @param {Function} [opts.statfs] injectable `fs.promises.statfs` (tests)
 */
async function initChunkedUpload({ userDir, name, size, mimeType, chunkSize, maxBytes, checkFreeSpace = false, statfs, clientExtracted = null } = {}) {
  const total = Number(size);
  if (!userDir) throw new ChunkedUploadError(400, 'bad_owner', 'Propietario de la subida inválido.');
  if (!Number.isSafeInteger(total) || total <= 0) throw new ChunkedUploadError(400, 'bad_size', 'Tamaño de archivo inválido.');
  if (Number.isFinite(maxBytes) && total > maxBytes) {
    throw new ChunkedUploadError(413, 'file_too_large', `El archivo supera el máximo de ${Math.round(maxBytes / MB)} MB.`);
  }
  const chunk = normalizeChunkSize(chunkSize);
  const totalChunks = Math.ceil(total / chunk);
  const uploadId = randomUUID().replace(/-/g, '');
  const nowIso = new Date().toISOString();
  const meta = {
    uploadId,
    name: String(name || 'archivo'),
    mimeType: String(mimeType || 'application/octet-stream'),
    size: total,
    chunkSize: chunk,
    totalChunks,
    received: [],
    createdAt: nowIso,
    updatedAt: nowIso,
    // Already validated by the route (client-extracted-metadata); kept with the
    // session so the assembled file carries it into the processing pipeline.
    ...(clientExtracted && typeof clientExtracted === 'object' ? { clientExtracted } : {}),
  };
  await withStorageErrors(() => fsPromises.mkdir(partsDirFor(userDir), { recursive: true }));
  if (checkFreeSpace) await assertFreeSpace({ dir: userDir, size: total, statfs });
  // Create (or truncate) the part file up front so chunk writes can open r+.
  try {
    const fh = await fsPromises.open(partPathFor(userDir, uploadId), 'w');
    await fh.close();
    await writeMeta(userDir, meta);
  } catch (err) {
    await fsPromises.unlink(partPathFor(userDir, uploadId)).catch(() => {});
    throw mapStorageError(err);
  }
  return {
    uploadId,
    chunkSize: chunk,
    totalChunks,
    size: total,
    expiresAt: new Date(expiresAtMs(meta, resolveStaleMs())).toISOString(),
  };
}

// A recovery can share its name/size/date with a different document. The
// opt-in GET proves only immutable, already acknowledged ranges, split on
// each legacy index boundary. On verified completion the client's hashes
// always run from byte zero, independently of the original upload layout.
const MAX_CONTENT_BLOCKS = 1280; // 10 GiB at 8 MiB. No large request headers.
function unavailableProof() {
  return new ChunkedUploadError(503, 'upload_content_unavailable', 'No se pudo verificar el contenido de la subida.');
}

function checkVerification(verification) {
  if (verification.closed?.()) throw unavailableProof();
}

function* verificationRanges(meta, full) {
  if (full) {
    for (let offset = 0; offset < meta.size; offset += PART_BYTES) {
      yield { offset, length: Math.min(PART_BYTES, meta.size - offset) };
    }
    return;
  }
  const received = new Set(meta.received);
  for (let idx = 0; idx < meta.totalChunks; idx++) {
    const bytes = chunkBytesFor(meta, idx);
    for (let n = 0; n * PART_BYTES < bytes; n++) {
      if (received.has(idx) || meta.receivedParts?.[idx]?.includes(n)) {
        yield { offset: idx * meta.chunkSize + n * PART_BYTES, length: partLength(bytes, n) };
      }
    }
  }
}

async function verifiedMeta(userDir, uploadId, verification) {
  checkVerification(verification);
  try {
    const meta = await readMeta(userDir, uploadId);
    if (Date.now() > expiresAtMs(meta, resolveStaleMs())) throw notFoundError();
    if (meta.finalizing || meta.size > MAX_CONTENT_BLOCKS * PART_BYTES ||
        (meta.completedAt && meta.received.length !== meta.totalChunks)) throw unavailableProof();
    return meta;
  } catch (err) {
    if (err instanceof ChunkedUploadError && err.status === 404) throw err;
    throw unavailableProof();
  }
}

async function proveContent(userDir, meta, verification, full) {
  const expected = verification.expectedSha256;
  if (full) {
    if (!Array.isArray(expected) || expected.length !== Math.ceil(meta.size / PART_BYTES) ||
        expected.some(hash => typeof hash !== 'string' || hash.length !== 64 || !/^[a-f0-9]+$/.test(hash))) {
      throw new ChunkedUploadError(400, 'bad_content_proof', 'La lista de huellas de la subida no es válida.');
    }
    if (meta.received.length !== meta.totalChunks) {
      throw new ChunkedUploadError(409, 'chunks_missing', 'Faltan trozos por subir.');
    }
  }
  let location = partPathFor(userDir, meta.uploadId);
  if (meta.completedAt) {
    const name = meta.completedFilename;
    if (!meta.completedFileId || typeof name !== 'string' || !name.startsWith('files-') ||
        path.basename(name) !== name || !verification.checkCompleted) throw unavailableProof();
    location = path.join(userDir, name);
  }
  const checkOwner = async () => {
    checkVerification(verification);
    if (meta.completedAt && !(await verification.checkCompleted({
      id: meta.completedFileId, filename: meta.completedFilename, path: location, size: meta.size,
    }))) throw unavailableProof();
  };
  try {
    await checkOwner();
    const fh = await fsPromises.open(location, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      const stat = await fh.stat();
      if (!stat.isFile() || stat.size > meta.size || ((full || meta.completedAt) && stat.size !== meta.size)) throw unavailableProof();
      const ranges = [];
      // Yield to the event loop on each read. Never buffer an entire file,
      // never assume a single read fills the requested span.
      const block = Buffer.allocUnsafe(256 * 1024);
      for (const { offset, length } of verificationRanges(meta, full)) {
        const hash = createHash('sha256');
        for (let done = 0; done < length;) {
          checkVerification(verification);
          const wanted = Math.min(length - done, block.length);
          const { bytesRead } = await fh.read(block, 0, wanted, offset + done);
          if (!Number.isInteger(bytesRead) || bytesRead < 1 || bytesRead > wanted) throw unavailableProof();
          hash.update(block.subarray(0, bytesRead));
          done += bytesRead;
        }
        const sha256 = hash.digest('hex');
        if (full && expected[ranges.length] !== sha256) {
          throw new ChunkedUploadError(409, 'upload_content_conflict', 'El contenido guardado no coincide con el archivo seleccionado.');
        }
        ranges.push({ offset, length, sha256 });
      }
      const after = await fsPromises.lstat(location);
      if (!after.isFile() || ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'].some(k => after[k] !== stat[k])) throw unavailableProof();
      await checkOwner();
      if (Date.now() > expiresAtMs(meta, resolveStaleMs())) throw notFoundError();
      return { version: 1, ranges };
    } finally {
      await fh.close();
    }
  } catch (err) {
    if (err instanceof ChunkedUploadError) throw err;
    throw unavailableProof();
  }
}

/**
 * Owner-scoped status of one session: the caller resolves `userDir` from the
 * authenticated user, so another user's id simply is not found (404).
 */
async function getChunkedUploadStatus(options = {}) {
  if (!options.verification) return uploadStatus(options);
  const { userDir, uploadId } = options;
  if (!isValidUploadId(uploadId)) throw new ChunkedUploadError(400, 'bad_upload_id', 'Identificador de subida inválido.');
  return withUploadLock(userDir, uploadId, () => uploadStatus(options));
}

async function uploadStatus({ userDir, uploadId, verification, now = Date.now(), staleMs = resolveStaleMs() }) {
  const meta = verification ? await verifiedMeta(userDir, uploadId, verification) : await readMeta(userDir, uploadId);
  const expiresAt = expiresAtMs(meta, staleMs);
  // An unfinished session past its window is gone for the client even when
  // the sweeper has not reached it yet: resuming into it could race the sweep.
  if (!meta.completedAt && now > expiresAt) throw notFoundError();
  let contentProof;
  if (verification) {
    contentProof = await proveContent(userDir, meta, verification, false);
    checkVerification(verification);
  } else {
    await checkStagedBytes(userDir, meta);
  }
  const received = receivedIndexes(meta);
  const receivedBytes = received.reduce((sum, idx) => sum + chunkBytesFor(meta, idx), 0);
  return {
    uploadId: meta.uploadId,
    name: meta.name,
    mimeType: meta.mimeType,
    size: meta.size,
    chunkSize: meta.chunkSize,
    totalChunks: meta.totalChunks,
    received,
    receivedBytes,
    partSize: PART_BYTES,
    receivedParts: meta.receivedParts || {},
    ...(contentProof && { contentProof }),
    state: meta.completedAt ? 'completed' : (meta.finalizing ? 'finalizing' : 'uploading'),
    completed: Boolean(meta.completedAt),
    fileId: meta.completedFileId || null,
    createdAt: meta.createdAt || null,
    updatedAt: meta.updatedAt || null,
    expiresAt: new Date(expiresAt).toISOString(),
  };
}

// GET advertises the transport size, not a new layout. A PUT with ?part=N
// names a zero-based, exact range within the existing index. As for ordinary
// PUTs and complete, concurrent writers for an uploadId must use the same
// process and volume: the per-upload mutex is local, not a distributed lock.
async function writeChunk({ userDir, uploadId, index, part, buffer } = {}) {
  if (!isValidUploadId(uploadId)) throw new ChunkedUploadError(400, 'bad_upload_id', 'Identificador de subida inválido.');
  return withUploadLock(userDir, uploadId, () => writeChunkLocked({ userDir, uploadId, index, part, buffer }));
}

async function verifyRange(fh, expected, position) {
  const block = Buffer.allocUnsafe(Math.min(64 * 1024, expected.length));
  for (let offset = 0; offset < expected.length;) {
    const length = Math.min(block.length, expected.length - offset);
    const { bytesRead } = await fh.read(block, 0, length, position + offset);
    if (!Number.isInteger(bytesRead) || bytesRead <= 0 || bytesRead > length) throw invalidState();
    if (!block.subarray(0, bytesRead).equals(expected.subarray(offset, offset + bytesRead))) {
      throw new ChunkedUploadError(409, 'chunk_part_conflict', 'Los bytes no coinciden con la parte ya recibida.');
    }
    offset += bytesRead;
  }
}

async function writeRange(fh, buffer, position) {
  for (let offset = 0; offset < buffer.length;) {
    const { bytesWritten } = await fh.write(buffer, offset, buffer.length - offset, position + offset);
    if (!Number.isInteger(bytesWritten) || bytesWritten <= 0 || bytesWritten > buffer.length - offset) {
      throw new ChunkedUploadError(500, 'chunk_write_failed', 'No se pudo guardar el trozo completo.');
    }
    offset += bytesWritten;
  }
}

async function writeChunkLocked({ userDir, uploadId, index, part, buffer }) {
  const meta = await readMeta(userDir, uploadId);
  if (meta.completedAt || meta.finalizing) {
    throw new ChunkedUploadError(409, 'upload_completed', 'Esta subida ya se completó; no admite más trozos.');
  }
  if (Date.now() > expiresAtMs(meta, resolveStaleMs())) throw notFoundError();
  const whole = part === undefined;
  const idx = Number(index);
  if (!Number.isInteger(idx) || idx < 0 || idx >= meta.totalChunks || (!whole && String(idx) !== String(index))) {
    throw new ChunkedUploadError(400, 'bad_chunk_index', `Índice de trozo inválido (0–${meta.totalChunks - 1}).`);
  }
  const size = chunkBytesFor(meta, idx);
  const count = Math.ceil(size / PART_BYTES);
  if (!whole && (!['number', 'string'].includes(typeof part) || !/^(0|[1-9]\d*)$/.test(String(part)) || Number(part) >= count)) {
    throw new ChunkedUploadError(400, 'bad_chunk_part', 'Número de parte inválido.');
  }
  const number = whole ? null : Number(part);
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new ChunkedUploadError(400, 'empty_chunk', 'Trozo vacío.');
  }
  const expected = whole ? size : partLength(size, number);
  if (buffer.length !== expected) {
    throw new ChunkedUploadError(400, 'bad_chunk_size', `El trozo ${idx} debía medir ${expected} bytes y mide ${buffer.length}.`);
  }
  await checkStagedBytes(userDir, meta);
  const complete = meta.received.includes(idx);
  const prior = meta.receivedParts?.[idx] || [];
  const ack = (chunkComplete) => ({
    uploadId, index: idx, received: meta.received.length, totalChunks: meta.totalChunks,
    ...(!whole && { part: number, chunkComplete }),
  });
  // Whole-only clients historically get their existing receipt on retry.
  // Preserve that response without ever writing a completed index twice.
  if (whole && complete && !meta.partSize) return ack(true);
  const offset = idx * meta.chunkSize;
  const ranges = whole ? Array.from({ length: count }, (_, i) => i) : [number];
  const bytes = (n) => whole ? buffer.subarray(n * PART_BYTES, (n + 1) * PART_BYTES) : buffer;
  try {
    const fh = await fsPromises.open(partPathFor(userDir, uploadId), 'r+');
    try {
      // Check every overlap before filling any gap, including a transition
      // from small parts back to a legacy whole-index PUT.
      for (const n of ranges) {
        if (complete || prior.includes(n)) await verifyRange(fh, bytes(n), offset + n * PART_BYTES);
      }
      if (complete || prior.includes(number)) return ack(complete);
      if (!prior.length) {
        await writeRange(fh, buffer, offset + (number ?? 0) * PART_BYTES);
      } else {
        for (const n of ranges) {
          if (!prior.includes(n)) await writeRange(fh, bytes(n), offset + n * PART_BYTES);
        }
      }
    } finally {
      await fh.close();
    }
  } catch (err) {
    throw mapStorageError(err);
  }
  if (!whole) {
    meta.partSize = PART_BYTES;
    meta.receivedParts ??= {};
  }
  const chunkComplete = whole || prior.length + 1 === count;
  if (chunkComplete) {
    if (meta.receivedParts) delete meta.receivedParts[idx];
    meta.received.push(idx);
    meta.received.sort((a, b) => a - b);
  } else {
    meta.receivedParts[idx] = [...prior, number].sort((a, b) => a - b);
  }
  meta.updatedAt = new Date().toISOString();
  await writeMeta(userDir, meta);
  return ack(chunkComplete);
}

async function rollbackFinalize(userDir, meta, finalPath, partPath) {
  try {
    await fsPromises.rename(finalPath, partPath);
    delete meta.finalizing;
    await writeMeta(userDir, meta);
  } catch (_) {
    // The pipeline already removed the final file (or it cannot move back):
    // nothing left to resume, so the session ends here.
    if (!(await pathExists(finalPath))) {
      await fsPromises.unlink(metaPathFor(userDir, meta.uploadId)).catch(() => {});
    }
  }
}

/**
 * Finalise: every chunk present and the part file has the announced size.
 * Returns a multer-shaped file object the regular pipeline understands, plus
 * `replayed` / `completedFileId` / `finalizeResult`.
 *
 * `finalize(file)` (optional) runs INSIDE the upload's lock right after the
 * rename — the route creates the File row there — and returns `{ fileId }`.
 * The id is kept in the meta for an hour so a repeated complete returns the
 * same file (`replayed: true`) instead of a 404. A finalize without a file id
 * (policy rejection, DB failure) ends the session; one that throws rolls the
 * rename back so the client can retry the complete.
 */
async function completeChunkedUpload({ userDir, uploadId, finalize, verification } = {}) {
  if (!isValidUploadId(uploadId)) throw new ChunkedUploadError(400, 'bad_upload_id', 'Identificador de subida inválido.');
  return withUploadLock(userDir, uploadId, async () => {
    const meta = verification ? await verifiedMeta(userDir, uploadId, verification) : await readMeta(userDir, uploadId);
    // Other callers may have supplied missing indexes after a recovery GET.
    // Compare under the same lock as the rename, finalizer and replay.
    if (verification) {
      await proveContent(userDir, meta, verification, true);
      checkVerification(verification);
    }
    const file = await completeChunkedUploadLocked({ userDir, uploadId, finalize, meta });
    return verification ? { ...file, contentVerified: true } : file;
  });
}

async function completeChunkedUploadLocked({ userDir, uploadId, finalize, meta }) {
  if (meta.completedAt) {
    return {
      ...multerFileFor(userDir, meta, meta.completedFilename),
      replayed: true,
      completedFileId: meta.completedFileId || null,
      finalizeResult: null,
    };
  }
  const partPath = partPathFor(userDir, uploadId);
  let filename = null;
  const interrupted = meta.finalizing && typeof meta.finalizing.filename === 'string' ? meta.finalizing.filename : null;
  if (interrupted && !(await pathExists(partPath)) && (await pathExists(path.join(userDir, interrupted)))) {
    // A previous complete renamed the file and the process died before it
    // recorded the outcome: finish that attempt instead of reporting 409.
    filename = interrupted;
  } else {
    const received = receivedIndexes(meta);
    if (received.length !== meta.totalChunks) {
      const missing = [];
      for (let i = 0; i < meta.totalChunks && missing.length < 5; i += 1) if (!received.includes(i)) missing.push(i);
      throw new ChunkedUploadError(409, 'chunks_missing', `Faltan trozos por subir (${meta.totalChunks - received.length}); ejemplo: ${missing.join(', ')}.`);
    }
    const stat = await fsPromises.stat(partPath).catch(() => null);
    if (!stat || stat.size !== meta.size) {
      throw new ChunkedUploadError(409, 'size_mismatch', `El archivo ensamblado mide ${stat ? stat.size : 0} bytes y se anunciaron ${meta.size}.`);
    }
    filename = `files-${Date.now()}-${randomUUID().replace(/-/g, '').slice(0, 12)}${safeExt(meta.name)}`;
    meta.finalizing = { filename, startedAt: new Date().toISOString() };
    await writeMeta(userDir, meta);
    await withStorageErrors(() => fsPromises.rename(partPath, path.join(userDir, filename)));
  }
  const file = multerFileFor(userDir, meta, filename);

  let finalizeResult = null;
  if (typeof finalize === 'function') {
    try {
      finalizeResult = await finalize({ ...file });
    } catch (err) {
      await rollbackFinalize(userDir, meta, file.path, partPath);
      throw err;
    }
    const fileId = finalizeResult && typeof finalizeResult.fileId === 'string' && finalizeResult.fileId
      ? finalizeResult.fileId
      : null;
    if (!fileId) {
      // The pipeline refused or lost the file: nothing to replay, session over.
      await fsPromises.unlink(metaPathFor(userDir, uploadId)).catch(() => {});
      return { ...file, replayed: false, completedFileId: null, finalizeResult };
    }
    meta.completedFileId = fileId;
  }

  delete meta.finalizing;
  meta.completedAt = new Date().toISOString();
  meta.updatedAt = meta.completedAt;
  meta.completedFilename = filename;
  meta.completedFileId = meta.completedFileId || null;
  try {
    await writeMeta(userDir, meta);
  } catch (err) {
    // The upload itself succeeded; only its replay record could not be kept.
    console.warn(`[chunked-upload] could not record completion of ${uploadId}: ${err && err.message ? err.message : err}`);
    await fsPromises.unlink(metaPathFor(userDir, uploadId)).catch(() => {});
  }
  return { ...file, replayed: false, completedFileId: meta.completedFileId, finalizeResult };
}

async function abortChunkedUpload({ userDir, uploadId } = {}) {
  if (!isValidUploadId(uploadId)) return false;
  return withUploadLock(userDir, uploadId, async () => {
    // A completed session has no part file any more: only its replay record
    // goes, never the final file (it belongs to the File row now).
    await fsPromises.unlink(partPathFor(userDir, uploadId)).catch(() => {});
    await fsPromises.unlink(metaPathFor(userDir, uploadId)).catch(() => {});
    return true;
  });
}

async function sweepPartsDir(userDir, { maxAgeMs = resolveStaleMs(), now = Date.now(), completedRetentionMs = COMPLETED_RETENTION_MS } = {}) {
  const dir = partsDirFor(userDir);
  let entries = [];
  try {
    entries = await fsPromises.readdir(dir);
  } catch (_) {
    return { removed: 0, bytes: 0 };
  }
  let removed = 0;
  let bytes = 0;
  for (const entry of entries) {
    // `.tmp` is a meta write a crash interrupted between writeFile and rename.
    if (!/\.(json|part|tmp)$/.test(entry)) continue;
    const full = path.join(dir, entry);
    const stat = await fsPromises.stat(full).catch(() => null);
    if (!stat) continue;
    const age = now - stat.mtimeMs;
    let stale = age > maxAgeMs;
    if (!stale && entry.endsWith('.json') && age > completedRetentionMs) {
      // A finished session only keeps its replay record for an hour.
      try {
        stale = Boolean(JSON.parse(await fsPromises.readFile(full, 'utf8')).completedAt);
      } catch (_) {
        stale = false;
      }
    }
    if (stale) {
      try {
        await fsPromises.unlink(full);
        removed += 1;
        bytes += stat.size;
      } catch (_) { /* raced with another cleanup */ }
    }
  }
  return { removed, bytes };
}

/** Remove sessions untouched for longer than `maxAgeMs`. Best-effort. */
async function sweepStaleChunkedUploads(userDir, opts = {}) {
  return (await sweepPartsDir(userDir, opts)).removed;
}

/** Sweep every `<rootDir>/<user>/.parts`. Best-effort; never throws. */
async function sweepAllChunkedUploads(rootDir, opts = {}) {
  let entries = [];
  try {
    entries = await fsPromises.readdir(rootDir, { withFileTypes: true });
  } catch (_) {
    return { dirs: 0, removed: 0, bytes: 0 };
  }
  let dirs = 0;
  let removed = 0;
  let bytes = 0;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const userDir = path.join(rootDir, entry.name);
    // Same volume and lifecycle, independent retention and ownership.
    await require('./upload-receipt').sweep(userDir, opts.now).catch(() => {});
    if (!(await pathExists(partsDirFor(userDir)))) continue;
    dirs += 1;
    const result = await sweepPartsDir(userDir, opts);
    removed += result.removed;
    bytes += result.bytes;
  }
  return { dirs, removed, bytes };
}

let globalSweeper = null;

/**
 * One process-wide sweeper (idempotent): aborted uploads, closed tabs and
 * users who never come back must not keep gigabytes of parts forever. The
 * timers are unref'd so they never hold the process open.
 */
function startChunkedUploadSweeper({ rootDir, intervalMs = DEFAULT_SWEEP_INTERVAL_MS, firstRunMs = 60_000, env = process.env, logger = console } = {}) {
  if (globalSweeper) return globalSweeper;
  if (!rootDir) return null;
  let running = false;
  const runNow = async () => {
    if (running) return { dirs: 0, removed: 0, bytes: 0, skipped: true };
    running = true;
    try {
      const result = await sweepAllChunkedUploads(rootDir, { maxAgeMs: resolveStaleMs(env) });
      if (result.removed > 0 && logger && typeof logger.log === 'function') {
        logger.log(`[chunked-upload] sweep removed ${result.removed} stale file(s), ${result.bytes} bytes reclaimed`);
      }
      return result;
    } catch (err) {
      if (logger && typeof logger.warn === 'function') logger.warn(`[chunked-upload] sweep failed: ${err && err.message ? err.message : err}`);
      return { dirs: 0, removed: 0, bytes: 0, error: true };
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => { void runNow(); }, Math.max(1, intervalMs));
  if (typeof timer.unref === 'function') timer.unref();
  const first = setTimeout(() => { void runNow(); }, Math.max(0, Math.min(firstRunMs, intervalMs)));
  if (typeof first.unref === 'function') first.unref();
  const handle = {
    timer,
    runNow,
    stop() {
      clearInterval(timer);
      clearTimeout(first);
      if (globalSweeper === handle) globalSweeper = null;
    },
  };
  globalSweeper = handle;
  return handle;
}

function partsDirExists(userDir) {
  return fs.existsSync(partsDirFor(userDir));
}

module.exports = {
  ChunkedUploadError,
  DEFAULT_CHUNK_BYTES,
  MIN_CHUNK_BYTES,
  MAX_CHUNK_BYTES,
  DEFAULT_STALE_MS,
  COMPLETED_RETENTION_MS,
  FREE_SPACE_FACTOR,
  PARTS_DIR,
  INSUFFICIENT_STORAGE_MESSAGE,
  resolveStaleMs,
  assertFreeSpace,
  mapStorageError,
  initChunkedUpload,
  getChunkedUploadStatus,
  writeChunk,
  completeChunkedUpload,
  abortChunkedUpload,
  sweepStaleChunkedUploads,
  sweepAllChunkedUploads,
  startChunkedUploadSweeper,
  normalizeChunkSize,
  isValidUploadId,
  partsDirExists,
};
