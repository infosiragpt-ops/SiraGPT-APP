'use strict';

/**
 * Local SiraCode snapshots keyed by owner + chat. The old flat directory
 * is revision zero. A publish only renames a complete staged directory,
 * and never modifies files in the previous revision.
 */
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { SKIP_DIRS, mutationBytes, withMutationLock } = require('./workspace');

const MAX_FILES = 80;
const MAX_ENTRIES = 2048;
const revisions = new WeakMap();

function projectKey(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  if (typeof value !== 'string' || !value.trim() || !value.isWellFormed()) return '';
  return value;
}

function safeId(value) {
  const raw = projectKey(value);
  if (!raw || /^[a-zA-Z0-9_-]{1,64}$/.test(raw)) return raw;
  // Reserve a namespace outside the legacy alphabet. Never fall back to
  // an ambiguous, truncated directory, even if it already exists.
  return '~' + crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

function persistRoot(env = process.env) {
  const override = String(env.SIRAGPT_SIRACODE_PROJECTS_DIR || '').trim();
  return override || path.join(os.tmpdir(), 'sira-code-projects');
}

function projectDir(userId, chatId, env = process.env) {
  const user = safeId(userId);
  const chat = safeId(chatId);
  return user && chat ? path.join(persistRoot(env), user, chat) : null;
}

function failure(code) {
  return Object.assign(new Error(code), { code });
}

async function checkDir(dir) {
  const stat = await fs.lstat(dir);
  if (!stat.isDirectory()) throw failure('unsafe_project_path');
}

async function activeRevision(dir) {
  try {
    await checkDir(path.dirname(dir));
    await checkDir(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return 0;
    throw err;
  }
  let current = 0;
  for (const name of await fs.readdir(dir)) {
    const match = /^\.sira-r([1-9]\d{0,12})$/.exec(name);
    if (match) current = Math.max(current, Number(match[1]));
  }
  if (current) {
    const active = revisionPath(dir, current);
    await checkDir(active);
    const marker = await mutationBytes(path.join(active, '.complete'));
    if (marker.toString() !== 'sira-code-v1:' + current) throw failure('invalid_revision');
  }
  return current;
}

function revisionPath(dir, revision) {
  return revision ? path.join(dir, '.sira-r' + revision) : dir;
}

async function copyTree(src, dst) {
  const manifest = [];
  let entries = 0;
  async function visit(from, to, depth) {
    if (depth > 32) throw failure('project_limit');
    await checkDir(from);
    const listing = await fs.opendir(from);
    for await (const entry of listing) {
      if (entry.name.startsWith('.') || (entry.isDirectory() && SKIP_DIRS.has(entry.name))) continue;
      if (++entries > MAX_ENTRIES) throw failure('project_limit');
      const input = path.join(from, entry.name);
      const output = path.join(to, entry.name);
      if (entry.isDirectory()) {
        await fs.mkdir(output, { mode: 0o700 });
        await visit(input, output, depth + 1);
      } else if (entry.isFile()) {
        if (manifest.length >= MAX_FILES) throw failure('project_limit');
        // Bounded read with O_NOFOLLOW, no output links or partial overwrites.
        const bytes = await mutationBytes(input);
        manifest.push([path.relative(src, input), crypto.createHash('sha256').update(bytes).digest('hex')]);
        await fs.writeFile(output, bytes, { mode: 0o600, flag: 'wx' });
      }
    }
  }
  await visit(src, dst, 0);
  manifest.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return { files: manifest.length, fingerprint: JSON.stringify(manifest) };
}

async function snapshot(workspace, userId, chatId, env = process.env) {
  const dir = projectDir(userId, chatId, env);
  if (!dir || !workspace?.root) return { ok: false, reason: 'missing_key' };
  return withMutationLock(dir, async () => {
    const base = revisions.get(workspace);
    const current = await activeRevision(dir);
    if ((base && base.dir !== dir) || (base?.revision || 0) !== current) {
      return { ok: false, reason: 'project_conflict' };
    }
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const stage = await fs.mkdtemp(path.join(dir, '.stage-'));
    const revision = current + 1;
    try {
      const { files, fingerprint } = await copyTree(workspace.root, stage);
      if (fingerprint === base?.fingerprint) return { ok: true, files, revision: current };
      // Keep even empty revisions nonempty so a competing rename cannot
      // replace an already published revision with the same number.
      await fs.writeFile(path.join(stage, '.complete'), 'sira-code-v1:' + revision, { flag: 'wx', mode: 0o600 });
      if ((await activeRevision(dir)) !== current) return { ok: false, reason: 'project_conflict' };
      await fs.rename(stage, revisionPath(dir, revision));
      revisions.set(workspace, { dir, revision, fingerprint });
      if (current) await fs.rm(revisionPath(dir, current), { recursive: true, force: true }).catch(() => {});
      return { ok: true, files, revision };
    } catch (err) {
      if (['EEXIST', 'ENOTEMPTY'].includes(err.code)) return { ok: false, reason: 'project_conflict' };
      if (['file_too_large', 'project_limit'].includes(err.code)) return { ok: false, reason: 'project_limit' };
      throw err;
    } finally {
      await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
    }
  });
}

async function restore(workspace, userId, chatId, env = process.env) {
  const dir = projectDir(userId, chatId, env);
  if (!dir || !workspace?.root) return { ok: false, reason: 'missing_key' };
  return withMutationLock(dir, async () => {
    const revision = await activeRevision(dir);
    try {
      await checkDir(dir);
    } catch (err) {
      if (revision || err.code !== 'ENOENT') throw err;
      revisions.set(workspace, { dir, revision, fingerprint: '[]' });
      return { ok: true, files: 0, revision };
    }
    const { files, fingerprint } = await copyTree(revisionPath(dir, revision), workspace.root);
    revisions.set(workspace, { dir, revision, fingerprint });
    return { ok: true, files, revision };
  });
}

async function saveToolResult(session, result) {
  if (!session.chatId || !session.userId) return;
  const saved = await snapshot(session.workspace, session.userId, session.chatId, session.persistEnv)
    .catch(() => ({ ok: false, reason: 'project_save_failed' }));
  result.persistence = saved;
  if (!saved.ok) {
    result.ok = false;
    result.localOnly = true;
    result.code = saved.reason;
    result.error = saved.reason === 'project_conflict'
      ? 'Otra sesión actualizó el proyecto. Los cambios de esta sesión solo están en la copia local.'
      : 'El proyecto no se pudo guardar. Los cambios solo están en la copia de la sesión.';
    result.content = 'ERROR: ' + result.error;
  }
}

module.exports = {
  projectKey,
  safeId,
  persistRoot,
  projectDir,
  snapshot,
  restore,
  saveToolResult,
};
