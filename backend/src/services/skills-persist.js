'use strict';

/**
 * 3H-BE-013 -- Hermes idea rewritten: skills that persist (user SKILL.md store).
 * 3H2-BE-019 leftover: delete + path-escape + user-scoped load.
 * No Hermes source copied. Names strictly validated; never host-shell.
 */

const fs = require('fs');
const path = require('path');

const SKILL_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MAX_BODY = 16_000;
const ROOT_BEFORE = '/app/data/user-skills';
const BROUGHT = '.brought';
const looked = new Set();

/** The skills of everyone, on the disk of the uploads: it outlives the server that each publication replaces. */
function skillsRoot(env = process.env) {
  if (env.SIRAGPT_USER_SKILLS_DIR) return env.SIRAGPT_USER_SKILLS_DIR;
  const root = path.join(env.UPLOAD_DIR || path.join(process.cwd(), 'uploads'), '.user-skills');
  if (!looked.has(root)) { looked.add(root); bringFrom(ROOT_BEFORE, root); }
  return root;
}

/** What people had in the folder of before, once: what they erase afterwards does not come back. */
function bringFrom(before, root) {
  try {
    if (!fs.existsSync(before) || fs.existsSync(path.join(root, BROUGHT))) return;
    fs.cpSync(before, root, { recursive: true, force: false, errorOnExist: false });
    fs.writeFileSync(path.join(root, BROUGHT), new Date().toISOString());
  } catch (error) {
    console.warn('[skills] could not bring the ones of the folder before:', error?.code || error?.message);
  }
}

function assertSkillName(name) {
  const clean = String(name || '').trim().toLowerCase();
  if (!SKILL_NAME_RE.test(clean)) {
    const err = new Error('invalid_skill_name');
    err.code = 'invalid_skill_name';
    throw err;
  }
  return clean;
}

function userRoot(userId, root = skillsRoot()) {
  const uid = String(userId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
  if (!uid) {
    const err = new Error('userId required');
    err.code = 'bad_request';
    throw err;
  }
  return path.join(root, uid);
}

function assertInsideRoot(file, root) {
  const resolved = path.resolve(file);
  const base = path.resolve(root);
  if (resolved !== base && !resolved.startsWith(base + path.sep)) {
    const err = new Error('skill_path_escape');
    err.code = 'skill_path_escape';
    throw err;
  }
  return resolved;
}

function persistUserSkill({ userId, name, title = '', description = '', body = '', root = skillsRoot() } = {}) {
  if (!String(userId || '').trim()) throw Object.assign(new Error('userId es obligatorio'), { code: 'user_required' });
  const clean = assertSkillName(name);
  const dir = path.join(userRoot(userId, root), clean);
  assertInsideRoot(dir, userRoot(userId, root));
  fs.mkdirSync(dir, { recursive: true });
  const descRaw = String(description || '');
  const textRaw = String(body || '');
  // 3H15 leftover: oversized skill body/description fail-closed (never silent slice).
  if (descRaw.length > 160) throw Object.assign(new Error('payload_too_long'), { code: 'payload_too_long' });
  if (textRaw.length > MAX_BODY) throw Object.assign(new Error('payload_too_long'), { code: 'payload_too_long' });
  const desc = descRaw;
  const text = textRaw;
  const md = `---\nname: ${clean}\n${title ? `title: ${title}\n` : ''}description: ${desc}\n---\n${text}\n`;
  const file = path.join(dir, 'SKILL.md');
  assertInsideRoot(file, userRoot(userId, root));
  fs.writeFileSync(file, md, { encoding: 'utf8', mode: 0o600 });
  return { ok: true, name: clean, persisted: true, userId: String(userId) };
}

function listPersistedSkills({ userId, root = skillsRoot() } = {}) {
  if (!String(userId || '').trim()) return [];
  const dir = userRoot(userId, root);
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory() || !SKILL_NAME_RE.test(e.name)) continue;
    let updatedAt = null;
    try { updatedAt = fs.statSync(path.join(dir, e.name, 'SKILL.md')).mtime.toISOString(); } catch { /* no SKILL.md yet */ }
    out.push({ name: e.name, userId: String(userId), persisted: true, updatedAt });
  }
  return out;
}

function loadPersistedSkill({ userId, name, root = skillsRoot() } = {}) {
  if (!String(userId || '').trim()) return null;
  const clean = assertSkillName(name);
  const file = path.join(userRoot(userId, root), clean, 'SKILL.md');
  assertInsideRoot(file, userRoot(userId, root));
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return { ok: true, name: clean, body: raw.slice(0, MAX_BODY), persisted: true, userId: String(userId) };
  } catch {
    return { ok: false, error: 'skill_not_found', name: clean };
  }
}

/** What is erased goes from the folder of before too. */
function deletePersistedSkill({ userId, name, root = skillsRoot(), before = ROOT_BEFORE } = {}) {
  if (!String(userId || '').trim()) return { deleted: false, error: 'user_required' };
  const clean = assertSkillName(name);
  const dir = path.join(userRoot(userId, root), clean);
  assertInsideRoot(dir, userRoot(userId, root));
  try {
    for (const folder of [dir, path.join(userRoot(userId, before), clean)]) fs.rmSync(folder, { recursive: true, force: true });
    return { ok: true, name: clean, deleted: true, userId: String(userId) };
  } catch {
    return { ok: false, error: 'skill_delete_failed', name: clean };
  }
}

/** Everything that an account kept here, when it is erased. */
function eraseUserSkills({ userId, root = skillsRoot(), before = ROOT_BEFORE } = {}) {
  for (const folder of [root, before]) fs.rmSync(userRoot(userId, folder), { recursive: true, force: true });
}

// Per-user skills state (claude.ai «Ajustes → Skills»): which catalog skills
// are installed, which skills are switched off, and which default-installed
// skills the user removed. Lives next to the user's SKILL.md folders as a
// dotfile, so listPersistedSkills (directories only) never sees it.
const STATE_FILE = '.skills-state.json';
const MAX_STATE_ENTRIES = 200;

function cleanNameList(value) {
  const out = [];
  for (const item of Array.isArray(value) ? value : []) {
    const clean = String(item || '').trim().toLowerCase();
    if (SKILL_NAME_RE.test(clean) && !out.includes(clean)) out.push(clean);
    if (out.length >= MAX_STATE_ENTRIES) break;
  }
  return out;
}

function normalizeSkillState(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const installed = {};
  const rawInstalled = src.installed && typeof src.installed === 'object' ? src.installed : {};
  for (const [name, at] of Object.entries(rawInstalled).slice(0, MAX_STATE_ENTRIES)) {
    const clean = String(name || '').trim().toLowerCase();
    if (!SKILL_NAME_RE.test(clean)) continue;
    const iso = typeof at === 'string' && !Number.isNaN(Date.parse(at)) ? new Date(at).toISOString() : null;
    installed[clean] = iso;
  }
  const imports = cleanImports(src.imports);
  return {
    installed,
    disabled: cleanNameList(src.disabled),
    removed: cleanNameList(src.removed),
    // Only present when something was imported (keeps the legacy file shape).
    ...(Object.keys(imports).length ? { imports } : {}),
  };
}

const IMPORT_FIELDS = ['source', 'ref', 'url', 'version', 'sha256', 'importedAt', 'displayName'];
const MAX_IMPORT_FIELD_CHARS = 400;

/**
 * Provenance of skills imported from a marketplace / repo / URL
 * (services/skills-import): { [name]: { source, ref, url, version, sha256,
 * importedAt, displayName } }. Strings only, bounded, names validated.
 */
function cleanImports(value) {
  const out = {};
  const src = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  for (const [name, meta] of Object.entries(src).slice(0, MAX_STATE_ENTRIES)) {
    const clean = String(name || '').trim().toLowerCase();
    if (!SKILL_NAME_RE.test(clean) || !meta || typeof meta !== 'object') continue;
    const entry = {};
    for (const field of IMPORT_FIELDS) {
      if (typeof meta[field] === 'string' && meta[field].trim()) entry[field] = meta[field].trim().slice(0, MAX_IMPORT_FIELD_CHARS);
    }
    if (entry.importedAt && Number.isNaN(Date.parse(entry.importedAt))) delete entry.importedAt;
    if (Object.keys(entry).length) out[clean] = entry;
  }
  return out;
}

/** What the app keeps of a person beside their skills: null when there is none. */
function readUserJson({ userId, file, root = skillsRoot() }) {
  if (!String(userId || '').trim()) return null;
  const from = path.join(userRoot(userId, root), file);
  assertInsideRoot(from, userRoot(userId, root));
  try {
    return JSON.parse(fs.readFileSync(from, 'utf8'));
  } catch {
    return null;
  }
}

function writeUserJson({ userId, file, value, root = skillsRoot() }) {
  if (!String(userId || '').trim()) throw Object.assign(new Error('userId es obligatorio'), { code: 'user_required' });
  const dir = userRoot(userId, root);
  const to = path.join(dir, file);
  assertInsideRoot(to, dir);
  fs.mkdirSync(dir, { recursive: true });
  // Atomic replace: a crash mid-write never leaves a truncated file.
  const tmp = `${to}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, to);
}

const readSkillState = ({ userId, root } = {}) => normalizeSkillState(readUserJson({ userId, file: STATE_FILE, root }));

function writeSkillState({ userId, state, root } = {}) {
  const clean = normalizeSkillState(state);
  writeUserJson({ userId, file: STATE_FILE, value: clean, root });
  return clean;
}

function searchPersistedSkills({ userId, query, limit = 8, root = skillsRoot() } = {}) {
  const uid = String(userId || '').trim();
  if (!uid) return [];
  const q = String(query || '').trim().toLowerCase().slice(0, 200);
  if (!q) return [];
  const terms = q.split(/\s+/).filter((t) => t.length >= 2).slice(0, 8);
  const listed = listPersistedSkills({ userId: uid, root });
  const scored = [];
  for (const item of listed) {
    const loaded = loadPersistedSkill({ userId: uid, name: item.name, root });
    if (!loaded || !loaded.ok) continue;
    const hay = (item.name + ' ' + (loaded.body || '')).toLowerCase().slice(0, 8000);
    let score = 0;
    for (const t of terms) {
      let idx = 0;
      while ((idx = hay.indexOf(t, idx)) !== -1) { score += 1; idx += t.length; }
    }
    if (score > 0) scored.push({ name: item.name, userId: uid, score, persisted: true });
  }
  scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return scored.slice(0, Math.max(1, Math.min(40, Number(limit) || 8)));
}

module.exports = {
  searchPersistedSkills,
  readUserJson,
  writeUserJson,
  readSkillState,
  writeSkillState,
  normalizeSkillState,
  SKILL_NAME_RE,
  persistUserSkill,
  listPersistedSkills,
  loadPersistedSkill,
  deletePersistedSkill,
  eraseUserSkills,
  skillsRoot,
  bringFrom,
  assertSkillName,
  assertInsideRoot,
};
