'use strict';

/**
 * sandbox/session-manager — scoped temp workspaces for document editing.
 *
 * Each session gets an isolated directory under OS tmpdir:
 *   /tmp/sira-sandbox-{sessionId}/
 *
 * Lifecycle:
 *   createSession()          → allocates dir, optionally pulls file from R2
 *   getSession(id)           → returns { workdir, files, createdAt } or null
 *   touchSession(id)         → resets the TTL (called after each tool use)
 *   destroySession(id)       → rm -rf the workdir immediately
 *   listFiles(id)            → shallow listing of files in workdir
 *
 * Cleanup:
 *   Sessions are destroyed automatically after SESSION_TTL_MS (default 30min)
 *   of inactivity. A GC sweep runs every GC_INTERVAL_MS (default 5min).
 *
 * Security:
 *   All path operations are confined to the session workdir via
 *   assertInsideWorkdir(). No symlink escapes are followed.
 */

const fs   = require('fs');
const path = require('path');
const os   = require('os');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const { readText, commitText } = require('./text-file');
const { literalEdit } = require('../literal-edit');

// Local-workspace TTL. Prefer SANDBOX_LOCAL_SESSION_TTL_MS: the bare
// SANDBOX_SESSION_TTL_MS name is ALSO read by the remote sandbox
// microservice (services/sandbox/server.js, container TTL, default 10min) —
// in a single shared env (Replit) tuning one would silently retune the other.
const SESSION_TTL_MS   = parseInt(process.env.SANDBOX_LOCAL_SESSION_TTL_MS || process.env.SANDBOX_SESSION_TTL_MS  || String(30 * 60_000), 10);
const GC_INTERVAL_MS   = parseInt(process.env.SANDBOX_GC_INTERVAL_MS  || String(5  * 60_000), 10);
const MAX_FILE_BYTES   = parseInt(process.env.SANDBOX_MAX_FILE_BYTES   || String(50 * 1024 * 1024), 10); // 50 MB
const MAX_SESSIONS     = parseInt(process.env.SANDBOX_MAX_SESSIONS     || '200', 10);

const SANDBOX_ROOT = process.env.SANDBOX_ROOT || path.join(os.tmpdir(), 'sira-sandbox');

const sessions = new Map(); // sessionId → { workdir, lastTouched, userId, meta }

// ── helpers ────────────────────────────────────────────────────────────────

function mkdirSafe(p) {
  try { fs.mkdirSync(p, { recursive: true, mode: 0o700 }); } catch (_) { /* exists */ }
}

function rmSafe(p) {
  try { fs.rmSync(p, { recursive: true, force: true }); } catch (_) { /* already gone */ }
}

function apply3h66SandboxPathJail(filePath, { kind, content, root } = {}) {
  try {
    const w66 = require('../agent-runner/engine-3h66');
    const ad = require('../agent-runner/engine-adapter');
    if (w66 && typeof w66.applyPathJailClosed === 'function') {
      const jail = w66.applyPathJailClosed({
        path: filePath,
        content,
        kind: kind || 'read',
        root: root || null,
        nfcPath: ad.nfcPath,
        rejectNulInPath: ad.rejectNulInPath,
        rejectControlCharsInPaths: ad.rejectControlCharsInPaths,
        rejectUncAndWindowsPaths: ad.rejectUncAndWindowsPaths,
        rejectSymlinkEscape: ad.rejectSymlinkEscape,
        refuseWriteThroughSymlink: ad.refuseWriteThroughSymlink,
        refuseReadThroughSymlink: ad.refuseReadThroughSymlink,
        refuseWriteOver2MiB: ad.refuseWriteOver2MiB,
        maxBytes: MAX_FILE_BYTES,
      });
      if (jail && jail.ok === false) {
        throw Object.assign(new Error(jail.code || 'bad_path'), { code: jail.code || 'PATH_ESCAPE' });
      }
      return (jail && jail.path) || filePath;
    }
  } catch (err) {
    if (err && (err.code === 'PATH_ESCAPE' || err.code === 'bad_path' || err.code === 'nul_path' || err.code === 'symlink_rejected' || err.code === 'symlink_write' || err.code === 'symlink_read' || err.code === 'write_too_large')) {
      throw err;
    }
  }
  return filePath;
}

function assertInsideWorkdir(workdir, filePath) {
  const real = path.resolve(workdir, filePath);
  if (!real.startsWith(path.resolve(workdir) + path.sep) && real !== path.resolve(workdir)) {
    throw Object.assign(new Error(`path_escape: "${filePath}" is outside the sandbox workdir`), { code: 'PATH_ESCAPE' });
  }
  return real;
}

function newId() {
  return crypto.randomBytes(12).toString('hex');
}

// ── GC ─────────────────────────────────────────────────────────────────────

let gcTimer = null;

function destroyExpired(now = Date.now()) {
  let removed = 0;
  for (const [id, sess] of sessions) {
    if (now - sess.lastTouched >= SESSION_TTL_MS && destroySession(id)) removed++;
  }
  return removed;
}

function snapshot() {
  return { sessions: sessions.size, ttlMs: SESSION_TTL_MS, maxSessions: MAX_SESSIONS };
}

function startGc() {
  if (gcTimer) return;
  gcTimer = setInterval(destroyExpired, GC_INTERVAL_MS);
  if (typeof gcTimer.unref === 'function') gcTimer.unref();
}

startGc();

// ── R2 download helper ──────────────────────────────────────────────────────

async function downloadFromR2(r2Key, destPath) {
  let storage;
  try {
    const { createR2ArtifactStorage } = require('../orchestration/r2-storage');
    storage = createR2ArtifactStorage();
  } catch (_) {
    throw new Error('R2 storage not configured');
  }

  const realKey = String(r2Key).replace(/^r2:/, '');
  const resp = await storage.getObject(realKey);
  const writeStream = fs.createWriteStream(destPath);

  if (resp.Body && typeof resp.Body.pipe === 'function') {
    await pipeline(resp.Body, writeStream);
  } else if (resp.Body && typeof resp.Body[Symbol.asyncIterator] === 'function') {
    for await (const chunk of resp.Body) {
      writeStream.write(chunk);
    }
    writeStream.end();
    await new Promise((res, rej) => { writeStream.on('finish', res); writeStream.on('error', rej); });
  } else {
    throw new Error('R2 getObject returned unexpected Body type');
  }
}

// ── upload helper ───────────────────────────────────────────────────────────

async function uploadToR2(localPath, r2Key, contentType = 'application/octet-stream') {
  let storage;
  try {
    const { createR2ArtifactStorage } = require('../orchestration/r2-storage');
    storage = createR2ArtifactStorage();
  } catch (_) {
    throw new Error('R2 storage not configured');
  }
  const buf = fs.readFileSync(localPath);
  await storage.upload({ key: r2Key, body: buf, contentType });
  return r2Key;
}

// ── public API ──────────────────────────────────────────────────────────────

/**
 * Create a new sandbox session.
 *
 * @param {object} opts
 * @param {string}        [opts.userId]    — owner (for audit / quota)
 * @param {string}        [opts.r2Key]     — optional R2 object to mount at workdir
 * @param {string}        [opts.filename]  — name to save the mounted file as
 * @param {object}        [opts.meta]      — arbitrary caller metadata
 * @returns {{ sessionId, workdir, filename|null }}
 */
async function createSession({ userId = null, r2Key = null, filename = null, meta = {} } = {}) {
  if (sessions.size >= MAX_SESSIONS) destroyExpired();
  if (sessions.size >= MAX_SESSIONS) {
    throw Object.assign(new Error('sandbox_session_limit: too many active sessions'), { code: 'SESSION_LIMIT' });
  }

  const sessionId = newId();
  const workdir   = path.join(SANDBOX_ROOT, sessionId);
  mkdirSafe(workdir);

  let mountedFilename = null;

  if (r2Key) {
    const base = filename || path.basename(String(r2Key).replace(/^r2:/, ''));
    const dest = path.join(workdir, base);
    await downloadFromR2(r2Key, dest);
    mountedFilename = base;
  }

  sessions.set(sessionId, {
    workdir,
    lastTouched: Date.now(),
    userId,
    meta: { ...meta, mountedFile: mountedFilename },
  });

  return { sessionId, workdir, filename: mountedFilename };
}

/**
 * Returns the session record or null.
 */
function getSession(sessionId) {
  const s = sessions.get(String(sessionId || ''));
  if (s && Date.now() - s.lastTouched >= SESSION_TTL_MS) {
    destroySession(sessionId);
    return null;
  }
  return s || null;
}

/**
 * Reset TTL for an active session. Call this after each tool execution.
 */
function touchSession(sessionId) {
  const s = getSession(sessionId);
  if (s) s.lastTouched = Date.now();
  return Boolean(s);
}

/**
 * Immediately destroy a session and its workdir.
 */
function destroySession(sessionId) {
  const s = sessions.get(String(sessionId || ''));
  if (!s) return false;
  rmSafe(s.workdir);
  sessions.delete(String(sessionId));
  return true;
}

/**
 * List files in the session workdir (shallow, relative paths).
 */
function listFiles(sessionId) {
  const s = getSession(sessionId);
  if (!s) return [];
  try {
    return fs.readdirSync(s.workdir).filter((f) => {
      try { return fs.statSync(path.join(s.workdir, f)).isFile(); } catch (_) { return false; }
    });
  } catch (_) { return []; }
}

/**
 * Read a file from the session workdir. Returns { ok, content, truncated }.
 */
function readFile(sessionId, filePath, { maxBytes = 512 * 1024 } = {}) {
  const s = getSession(sessionId);
  if (!s) return { ok: false, error: 'session_not_found' };
  try {
    const jailed = apply3h66SandboxPathJail(filePath, { kind: 'read', root: s.workdir });
    const abs = assertInsideWorkdir(s.workdir, jailed);
    const { bytes: buf, sha256 } = readText(s.workdir, abs, MAX_FILE_BYTES);
    const truncated = buf.length > maxBytes;
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    let content = decoder.decode(buf.subarray(0, maxBytes), { stream: truncated });
    try {
      const w66 = require('../agent-runner/engine-3h66');
      const ad = require('../agent-runner/engine-adapter');
      if (w66 && typeof w66.applyReadHygieneClosed === 'function') {
        const hy = w66.applyReadHygieneClosed({
          text: content,
          stripUtf8BomOnRead: ad.stripUtf8BomOnRead,
          sliceReadWindow: ad.sliceReadWindow,
          formatReadWithLineNumbers: ad.formatReadWithLineNumbers,
          startBackgroundBash: ad.startBackgroundBash,
          resetBackgroundBash: ad.resetBackgroundBash,
        });
        if (hy && hy.text != null) content = hy.text;
      }
    } catch (_) { /* 3H66 read hygiene fail-open */ }
    touchSession(sessionId);
    return { ok: true, content, truncated, bytes: buf.length, sha256 };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Write a file in the session workdir.
 */
function writeFile(sessionId, filePath, content, { expectedSha256, createOnly = false } = {}) {
  const s = getSession(sessionId);
  if (!s) return { ok: false, error: 'session_not_found' };
  try {
    const jailed = apply3h66SandboxPathJail(filePath, { kind: 'write', content, root: s.workdir });
    try {
      const w67w = require('../agent-runner/engine-3h67');
      const adW = require('../agent-runner/engine-adapter');
      if (typeof w67w.applyWriteRefuseClosed === 'function') {
        const refused = w67w.applyWriteRefuseClosed({
          path: jailed,
          content,
          refuseWriteIfDestDirMissing: adW.refuseWriteIfDestDirMissing,
          refuseWriteToEtcProcSys: adW.refuseWriteToEtcProcSys,
          refuseWriteToDevBoot: adW.refuseWriteToDevBoot,
          refuseWriteToRootMnt: adW.refuseWriteToRootMnt,
          refuseCheckpointOver1MiBUncompressed: adW.refuseCheckpointOver1MiBUncompressed,
        });
        if (refused && refused.ok === false && !refused.uniqueness) {
          throw Object.assign(new Error(refused.code || 'path_system'), { code: refused.code || 'PATH_ESCAPE' });
        }
      }
    } catch (refuseErr) {
      if (refuseErr && (refuseErr.code === 'path_system' || refuseErr.code === 'path_dev_boot' || refuseErr.code === 'path_root_mnt' || refuseErr.code === 'dest_dir_missing' || refuseErr.code === 'ckpt_too_large' || refuseErr.code === 'PATH_ESCAPE')) {
        throw refuseErr;
      }
    }
    const abs = assertInsideWorkdir(s.workdir, jailed);
    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > MAX_FILE_BYTES) return { ok: false, error: `file_too_large: ${bytes} bytes` };
    let previous;
    if (!createOnly && (expectedSha256 !== undefined || fs.existsSync(abs))) {
      const actual = readText(s.workdir, abs, MAX_FILE_BYTES);
      if (expectedSha256 !== undefined && expectedSha256 !== actual.sha256) return { ok: false, error: 'changed_since_read' };
      previous = actual.state;
    }
    const stored = commitText(s.workdir, abs, content, MAX_FILE_BYTES, previous);
    touchSession(sessionId);
    return stored;
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Surgical text replacement in a file.
 */
function patchFile(sessionId, filePath, oldText, newText, { occurrence, replaceAll, expectedSha256 } = {}) {
  const s = getSession(sessionId);
  if (!s) return { ok: false, error: 'session_not_found' };
  try {
    const jailed = apply3h66SandboxPathJail(filePath, { kind: 'write', content: newText, root: s.workdir });
    try {
      const w67p = require('../agent-runner/engine-3h67');
      const adP = require('../agent-runner/engine-adapter');
      if (typeof w67p.applyWriteRefuseClosed === 'function') {
        const refused = w67p.applyWriteRefuseClosed({
          path: jailed,
          content: newText,
          result: null,
          refuseWriteIfDestDirMissing: adP.refuseWriteIfDestDirMissing,
          refuseWriteToEtcProcSys: adP.refuseWriteToEtcProcSys,
          refuseWriteToDevBoot: adP.refuseWriteToDevBoot,
          refuseWriteToRootMnt: adP.refuseWriteToRootMnt,
          refuseCheckpointOver1MiBUncompressed: adP.refuseCheckpointOver1MiBUncompressed,
        });
        if (refused && refused.ok === false && !refused.uniqueness) {
          throw Object.assign(new Error(refused.code || 'path_system'), { code: refused.code || 'PATH_ESCAPE' });
        }
      }
    } catch (refuseErr) {
      if (refuseErr && (refuseErr.code === 'path_system' || refuseErr.code === 'path_dev_boot' || refuseErr.code === 'path_root_mnt' || refuseErr.code === 'dest_dir_missing' || refuseErr.code === 'ckpt_too_large' || refuseErr.code === 'PATH_ESCAPE')) {
        throw refuseErr;
      }
    }
    const abs = assertInsideWorkdir(s.workdir, jailed);
    const { bytes, state, sha256 } = readText(s.workdir, abs, MAX_FILE_BYTES);
    if (expectedSha256 !== undefined && expectedSha256 !== sha256) return { ok: false, error: 'changed_since_read' };
    const result = literalEdit(bytes.toString('utf8'), oldText, newText, { occurrence, replaceAll, maxBytes: MAX_FILE_BYTES });
    if (!result.ok) {
      const error = result.reason === 'ambiguous' ? 'old_text_not_unique'
        : result.reason === 'not_found' ? 'old_text_not_found' : result.reason;
      return { ok: false, error, occurrences: result.occurrences };
    }
    const stored = commitText(s.workdir, abs, result.next, MAX_FILE_BYTES, state);
    touchSession(sessionId);
    return { ...stored, replacements: result.occurrences };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Finalize a session: upload a named file back to R2 and return the key.
 */
async function finalizeFile(sessionId, filename, { r2Prefix = 'sandbox-output' } = {}) {
  const s = getSession(sessionId);
  if (!s) return { ok: false, error: 'session_not_found' };
  try {
    const abs = assertInsideWorkdir(s.workdir, filename);
    if (!fs.existsSync(abs)) return { ok: false, error: 'file_not_found' };
    const ext = path.extname(filename).toLowerCase();
    const mimeMap = {
      '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      '.pdf':  'application/pdf',
      '.csv':  'text/csv',
      '.txt':  'text/plain',
      '.md':   'text/markdown',
    };
    const contentType = mimeMap[ext] || 'application/octet-stream';
    const r2Key = `${r2Prefix}/${sessionId}/${filename}`;
    await uploadToR2(abs, r2Key, contentType);
    return { ok: true, r2Key, filename };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

module.exports = {
  createSession,
  getSession,
  touchSession,
  destroySession,
  destroyExpired,
  snapshot,
  listFiles,
  readFile,
  writeFile,
  patchFile,
  finalizeFile,
  SANDBOX_ROOT,
};
