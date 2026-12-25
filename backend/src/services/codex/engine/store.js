'use strict';

/**
 * codex/engine/store — what the coding engine remembers of each project.
 *
 * One directory per project under the uploads volume (a dot directory: it is
 * never served): the engine's own database, and `state.json`, which says which
 * session goes on and which messages of the chat it has already heard.
 */

const fs = require('node:fs/promises');
const path = require('node:path');

const DIRECTORY = '.coding-engine';
/** Enough to know that a message was edited or asked again. */
const REMEMBERED = 3;
const TEXT_CHARS = 300;
const UNUSED_MS = 30 * 24 * 60 * 60_000;
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;

const rootOf = (env = process.env) => path.join(path.resolve(env.UPLOAD_DIR || 'uploads'), DIRECTORY);

const mark = (text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, TEXT_CHARS);
/** What the user has asked, and where. */
const askedIn = (history) => history.flatMap((message, index) => (message.role === 'user' ? [{ index, text: mark(textOf(message)) }] : []));

/**
 * Where the engine's session stopped listening. `null`: these are not the
 * messages it heard (one was edited or asked again), so another session starts.
 * @param {{ heard?: string[] }|null} state
 * @param {{ role: string, content: any }[]} history  the chat before this message
 * @returns {{ role: string, content: any }[]|null} what was said since then
 */
function saidSince(state, history) {
  const asked = askedIn(history);
  // A long chat arrives without its first messages.
  const heard = (Array.isArray(state?.heard) ? state.heard : []).slice(-asked.length || undefined);
  if (!heard.length || !asked.length) return null;
  for (let last = asked.length - 1; last >= heard.length - 1; last--) {
    if (!heard.every((text, i) => asked[last - heard.length + 1 + i].text === text)) continue;
    const next = asked[last + 1];
    // The answer to the last one is the engine's own.
    return next ? history.slice(next.index) : [];
  }
  return null;
}

function textOf({ content }) {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.map((part) => part?.text || '').join('\n') : '';
}

function projectStore(projectId, { env = process.env } = {}) {
  if (!SAFE_ID.test(String(projectId))) throw Object.assign(new Error('invalid project id'), { code: 'invalid_project' });
  const directory = path.join(rootOf(env), String(projectId));
  const file = path.join(directory, 'state.json');
  return {
    database: path.join(directory, 'chat.sqlite'),
    async read() {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return null; }
    },
    /** The session has heard the whole chat up to `text`, one way or another. */
    async write({ sessionID, history, text }) {
      const heard = [...askedIn(history).map((asked) => asked.text), mark(text)].slice(-REMEMBERED);
      const draft = `${file}.${process.pid}.tmp`;
      await fs.writeFile(draft, JSON.stringify({ sessionID, heard, usedAt: Date.now() }), { mode: 0o600 });
      await fs.rename(draft, file);
    },
    remove: () => fs.rm(directory, { recursive: true, force: true }),
  };
}

/** Forgets the projects that were deleted, and the ones nobody has used for a month. */
async function forgetUnused(db, { env = process.env, now = Date.now() } = {}) {
  const root = rootOf(env);
  const ids = (await fs.readdir(root).catch(() => [])).filter((name) => SAFE_ID.test(name));
  if (!ids.length) return 0;
  const alive = new Set((await db.codexProject.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true } })).map(({ id }) => id));
  let removed = 0;
  for (const id of ids) {
    const store = projectStore(id, { env });
    const state = await store.read();
    const used = state?.usedAt ?? (await fs.stat(path.join(root, id))).mtimeMs;
    if (alive.has(id) && now - used < UNUSED_MS) continue;
    await store.remove();
    removed++;
  }
  return removed;
}

module.exports = { forgetUnused, projectStore, rootOf, saidSince, textOf };
