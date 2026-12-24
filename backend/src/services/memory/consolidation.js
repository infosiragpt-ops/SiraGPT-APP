'use strict';

/**
 * memory/consolidation — the between-sessions "dreaming" pass.
 *
 * For a user whose memory changed since the last pass, an LLM (on the memory
 * failover ladder) reorganises the vault: merges duplicates, resolves
 * contradictions (newest wins), re-files entries under the right topic and
 * drops noise. The proposal is validated FAIL-CLOSED (every input id must be
 * accounted for exactly once, no oversized entries, no mass deletion) and
 * applied atomically. Every pass leaves a REVIEWABLE report — what was merged,
 * dropped or re-filed, plus a snapshot to revert to — persisted in
 * `system_settings` (key `memory.consolidation.<userId>`, last 5 reports).
 *
 * Runs nightly from system-cron (jobs/memory-consolidation.js) and on demand
 * from POST /api/memory/consolidation/run.
 */

const history = require('./history-store');
const revisions = require('./revisions');
const vault = require('./vault');
const { readAutomaticMemory } = require('./automatic');

const MAX_DROP_RATIO = 0.4;
const LLM_TIMEOUT_MS = 90000;
// The reply rewrites every entry it receives, so it grows with the input. The
// whole vault (up to 400 entries) in one call does not fit a reply: the JSON
// was cut at max_tokens and every large vault failed nightly with
// llm_not_json. Each call gets a batch whose reply fits with room to spare.
const BATCH_MAX_ENTRIES = 60;
const BATCH_MAX_CHARS = 9000;
const LLM_MAX_TOKENS = 8000;

const deps = { prisma: null, llm: null, log: console, now: () => Date.now() };
function setDeps(next = {}) { Object.assign(deps, next); }
function resetForTests() { deps.prisma = null; deps.llm = null; }

function prisma() {
  if (deps.prisma) return deps.prisma;
  try {
    // eslint-disable-next-line global-require
    deps.prisma = require('../../config/database');
  } catch { deps.prisma = null; }
  return deps.prisma;
}

function isEnabled(env = process.env) {
  const v = String(env.SIRAGPT_MEMORY_CONSOLIDATION || '').toLowerCase();
  return !(v === '0' || v === 'off' || v === 'false');
}

async function loadReports(userId, { strict = false } = {}) {
  try { return await history.read(prisma(), userId); }
  catch {
    if (strict) throw new Error('memory_unavailable');
    deps.log.warn?.('[memory-consolidation] load reports failed');
    return [];
  }
}

function summaryReport(r, index = 0) {
  if (!r) return null;
  const { snapshot, revision, ...rest } = r;
  return { ...rest, snapshotSize: Array.isArray(snapshot) ? snapshot.length : 0,
    canRevert: index === 0 && !r.reverted && revision?.version === 1 && !revision.superseded };
}

async function lastReport(userId) {
  const reports = await loadReports(userId);
  return reports[0] || null;
}

// ── proposal ────────────────────────────────────────────────────────────────

function buildPrompt(entries) {
  const topics = Object.keys(vault.TOPICS).join(', ');
  const listing = entries.map((e) => JSON.stringify({ id: e.id, topic: e.topic, text: e.text, updatedAt: e.updatedAt ? new Date(e.updatedAt).toISOString().slice(0, 10) : null })).join('\n');
  return [
    {
      role: 'system',
      content: [
        'Eres el proceso de consolidación nocturna de la memoria de un asistente. Recibes TODAS las entradas de memoria de un usuario y devuelves una versión reorganizada.',
        'Reglas:',
        '1. Fusiona duplicados y entradas que dicen lo mismo en una sola entrada clara (≤ 300 caracteres, en español, sin opiniones tuyas).',
        '2. Si dos entradas se contradicen, gana la más reciente (updatedAt); descarta la antigua.',
        `3. Clasifica cada entrada en uno de estos temas: ${topics}.`,
        '4. Descarta solo ruido evidente (saludos, frases sin información sobre el usuario). Nunca inventes hechos.',
        '5. CADA id de entrada debe aparecer exactamente una vez: en el array "from" de una entrada resultante o en "drop".',
        'Responde SOLO con JSON: {"entries":[{"text":"...","topic":"...","importance":0.0-1.0,"from":["id",...]}],"drop":["id",...],"notes":"resumen de 1-2 frases de lo que cambió"}',
      ].join('\n'),
    },
    { role: 'user', content: `Entradas (${entries.length}):\n${listing}` },
  ];
}

/** The reply text; a reasoning model may leave the JSON in its reasoning field. */
function replyText(response) {
  const message = response && response.choices && response.choices[0] && response.choices[0].message;
  if (!message) return '';
  for (const field of ['content', 'reasoning_content', 'reasoning']) {
    if (typeof message[field] === 'string' && message[field].trim()) return message[field];
  }
  return '';
}

/**
 * Batches for the LLM: entries of the same topic together (duplicates and
 * contradictions live in one topic), a topic bigger than a batch split, and
 * each batch small enough that its reply fits (BATCH_MAX_ENTRIES /
 * BATCH_MAX_CHARS of entry text).
 */
function batchEntries(entries, { maxEntries = BATCH_MAX_ENTRIES, maxChars = BATCH_MAX_CHARS } = {}) {
  const byTopic = new Map();
  for (const e of entries) {
    const topic = String((e && e.topic) || 'general');
    if (!byTopic.has(topic)) byTopic.set(topic, []);
    byTopic.get(topic).push(e);
  }
  const batches = [];
  let current = [];
  let chars = 0;
  for (const group of byTopic.values()) {
    for (const e of group) {
      const size = String((e && e.text) || '').length + 80;
      if (current.length && (current.length >= maxEntries || chars + size > maxChars)) {
        batches.push(current);
        current = [];
        chars = 0;
      }
      current.push(e);
      chars += size;
    }
  }
  if (current.length) batches.push(current);
  return batches;
}

function extractJson(text) {
  const raw = String(text || '').trim();
  try { return JSON.parse(raw); } catch { /* fall through */ }
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) { try { return JSON.parse(fence[1]); } catch { /* fall through */ } }
  const start = raw.indexOf('{'); const end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) { try { return JSON.parse(raw.slice(start, end + 1)); } catch { /* fall through */ } }
  return null;
}

/** Fail-closed validation of the model's proposal against the input set. */
function validateProposal(proposal, entries) {
  if (!proposal || typeof proposal !== 'object') return { ok: false, error: 'proposal_not_object' };
  const ids = new Set(entries.map((e) => e.id));
  const seen = new Set();
  const out = [];
  const drop = Array.isArray(proposal.drop) ? proposal.drop.map(String) : [];
  const list = Array.isArray(proposal.entries) ? proposal.entries : [];
  if (list.length > entries.length) return { ok: false, error: 'proposal_grows_memory' };
  for (const e of list) {
    if (!e || typeof e !== 'object') return { ok: false, error: 'entry_not_object' };
    const rawText = String(e.text || e.content || '').replace(/\s+/g, ' ').trim();
    if (rawText.length < 3 || rawText.length > vault.MAX_ENTRY_CHARS) return { ok: false, error: 'entry_text_out_of_bounds' };
    const text = vault.cleanText(rawText);
    if (!vault.validateText(text).ok) return { ok: false, error: 'entry_not_allowed' };
    const from = Array.isArray(e.from) ? e.from.map(String) : [];
    if (!from.length) return { ok: false, error: 'entry_without_provenance' };
    for (const id of from) {
      if (!ids.has(id)) return { ok: false, error: `unknown_id:${id}` };
      if (seen.has(id)) return { ok: false, error: `id_used_twice:${id}` };
      seen.add(id);
    }
    out.push({ text, topic: vault.normalizeTopic(e.topic), importance: Math.max(0, Math.min(1, Number(e.importance) || 0.5)), from });
  }
  for (const id of drop) {
    if (!ids.has(id)) return { ok: false, error: `unknown_drop_id:${id}` };
    if (seen.has(id)) return { ok: false, error: `id_used_twice:${id}` };
    seen.add(id);
  }
  if (seen.size !== ids.size) return { ok: false, error: `ids_unaccounted:${ids.size - seen.size}` };
  if (!out.length || (entries.length >= 5 && drop.length / entries.length > MAX_DROP_RATIO)) return { ok: false, error: 'drops_too_many' };
  return { ok: true, entries: out, drop, notes: String(proposal.notes || '').slice(0, 400) };
}

async function proposeWithLlm(entries, { llm, env = process.env, signal, allowed } = {}) {
  const client = llm || deps.llm || (() => {
    // eslint-disable-next-line global-require
    return require('../memory-llm-client').createMemoryLlmClient({ env });
  })();
  if (!client || !client.chat || !client.chat.completions) return { ok: false, error: 'no_llm' };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), LLM_TIMEOUT_MS);
  const cancel = () => ac.abort();
  if (signal) signal.addEventListener('abort', cancel, { once: true });
  try {
    const messages = buildPrompt(entries);
    // An empty or cut-off reply is not a proposal: the failover client tries
    // the next provider for this call instead of handing it back.
    const accept = (response) => Boolean(extractJson(replyText(response)));
    const options = { signal: ac.signal, accept, ...(allowed && { beforeFailover: allowed }) };
    let res = await client.chat.completions.create({
      model: env.SIRAGPT_MEMORY_LLM_MODEL || undefined,
      temperature: 0,
      max_tokens: LLM_MAX_TOKENS,
      response_format: { type: 'json_object' },
      messages,
    }, options);
    let parsed = extractJson(replyText(res));
    if (!parsed && !ac.signal.aborted) {
      // Some providers answer json_object mode with an empty body: one more
      // pass without response_format (same per-provider acceptance).
      if (allowed && !await allowed()) return { ok: false, error: 'memory_disabled' };
      if (ac.signal.aborted) return { ok: false, error: 'cancelled' };
      res = await client.chat.completions.create({
        model: env.SIRAGPT_MEMORY_LLM_MODEL || undefined,
        temperature: 0,
        max_tokens: LLM_MAX_TOKENS,
        messages,
      }, options);
      parsed = extractJson(replyText(res));
    }
    if (ac.signal.aborted) return { ok: false, error: 'cancelled' };
    if (!parsed) {
      // Content-free diagnosis (never the reply text): which provider, why it
      // stopped and how much came back.
      const choice = res && res.choices && res.choices[0];
      const who = typeof client.describe === 'function' ? (client.describe() || {}).provider : null;
      deps.log.warn?.(`[memory-consolidation] unusable reply${who ? ` from ${who}` : ''} (finish=${(choice && choice.finish_reason) || 'unknown'}, chars=${replyText(res).length}, entries=${entries.length})`);
      return { ok: false, error: 'llm_not_json' };
    }
    return { ok: true, proposal: parsed };
  } catch (err) {
    if (ac.signal.aborted) return { ok: false, error: 'cancelled' };
    if (err?.code === 'LLM_FAILOVER_DENIED') return { ok: false, error: 'memory_disabled' };
    return { ok: false, error: `llm_failed:${String((err && err.message) || err).slice(0, 120)}` };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

// ── apply ───────────────────────────────────────────────────────────────────

/**
 * Consolidate one user. `{ ok, skipped?, report? }`. Never throws.
 */
function consolidateUser(userId, options) {
  // The scheduler may force a fresh pass. Its options, including any model
  // output, can never confer the explicit authority of a user action.
  return consolidate(userId, options, false);
}

function consolidateManually(userId, { signal } = {}) {
  return consolidate(userId, { force: true, signal }, true);
}

async function consolidate(userId, { llm = null, env = process.env, force = false, signal } = {}, manual) {
  if (!userId) return { ok: false, error: 'no_user' };
  if (!isEnabled(env) && !force) return { ok: false, skipped: 'disabled' };
  const db = prisma();
  const allowed = manual ? null : () => readAutomaticMemory(db, userId);
  if (allowed && !await allowed()) return { ok: true, skipped: 'memory_disabled' };
  let entries, reports;
  try {
    entries = await revisions.inputs(db, userId);
    reports = await history.read(db, userId);
  } catch { return { ok: false, error: 'memory_unavailable' }; }
  if (entries.length < 2) return { ok: true, skipped: 'too_few_entries', count: entries.length };
  const last = reports[0];
  const newest = Math.max(...entries.map((e) => e.updatedAt || 0), 0);
  // A partial pass (some batch failed) is retried the next night even if
  // nothing changed since.
  if (!force && last && last.at && !last.partial && newest <= new Date(last.at).getTime()) return { ok: true, skipped: 'unchanged_since_last' };

  // One LLM call per batch, each proposal validated fail-closed against its
  // own batch. Batches that fail keep their entries untouched; the valid ones
  // are applied together, atomically.
  const accepted = [];
  const plan = { entries: [], drop: [], notes: [] };
  const failures = [];
  for (const batch of batchEntries(entries)) {
    if (signal && signal.aborted) return { ok: false, error: 'cancelled' };
    if (batch.length < 2) continue; // nothing to merge in a batch of one
    if (allowed && !await allowed()) return { ok: true, skipped: 'memory_disabled' };
    if (signal?.aborted) return { ok: false, error: 'cancelled' };
    const proposed = await proposeWithLlm(batch, { llm, env, signal, allowed });
    if (proposed.error === 'memory_disabled') return { ok: true, skipped: 'memory_disabled' };
    if (!proposed.ok) {
      failures.push(proposed.error);
      continue;
    }
    const checked = validateProposal(proposed.proposal, batch);
    if (!checked.ok) {
      deps.log.warn?.('[memory-consolidation] proposal rejected', { code: checked.error.split(':')[0] });
      failures.push(`rejected:${checked.error}`);
      continue;
    }
    accepted.push(...batch);
    plan.entries.push(...checked.entries);
    plan.drop.push(...checked.drop);
    if (checked.notes) plan.notes.push(checked.notes);
  }
  if (!accepted.length) return { ok: false, error: failures[0] || 'nothing_to_consolidate' };
  if (signal?.aborted) return { ok: false, error: 'cancelled' };
  const applied = await revisions.commit(db, userId, accepted, plan, {
    notes: plan.notes.join(' ').slice(0, 400),
    ...(failures.length ? { partial: true, failedBatches: failures.length, errors: failures.slice(0, 5).map(e => e.split(':')[0]) } : {}),
  }, deps.now, signal, manual);
  if (!applied.ok || !applied.report) return applied;
  const { report } = applied;
  deps.log.info?.('[memory-consolidation] applied', { before: report.before, after: report.after, failedBatches: failures.length });
  return { ok: true, report: summaryReport(report) };
}

/** Restore affected facts only, never replace a user's entire table. */
async function revert(userId, reportId) {
  const db = prisma();
  if (!db || !userId || !reportId) return { ok: false, error: 'bad_request' };
  const result = await revisions.revert(db, userId, reportId, deps.now);
  return result.ok ? { ...result, report: summaryReport(result.report) } : result;
}

async function listReports(userId, options) {
  return (await loadReports(userId, options)).map(summaryReport);
}

/** Users whose memory changed since their last pass (for the nightly job). */
async function usersDue({ batch = 50 } = {}) {
  const db = prisma();
  if (!db) return [];
  let groups = [];
  try {
    groups = await db.userMemory.groupBy({ by: ['userId'], _count: { _all: true }, _max: { updatedAt: true } });
  } catch (err) {
    deps.log.warn?.('[memory-consolidation] groupBy failed');
    return [];
  }
  const due = [];
  for (const g of groups) {
    if ((g._count && g._count._all) < 2) continue;
    if (!await readAutomaticMemory(db, g.userId)) continue;
    const last = await lastReport(g.userId);
    const newest = g._max && g._max.updatedAt ? new Date(g._max.updatedAt).getTime() : 0;
    if (last && last.at && !last.partial && newest <= new Date(last.at).getTime()) continue;
    due.push(g.userId);
    if (due.length >= batch) break;
  }
  return due;
}

async function runPass({ batch = 50, env = process.env, llm = null, log = deps.log } = {}) {
  if (!isEnabled(env)) return { ok: true, skipped: 'disabled', users: 0 };
  const users = await usersDue({ batch });
  const out = { ok: true, users: users.length, consolidated: 0, failed: 0, skipped: 0, errors: [] };
  for (const userId of users) {
    const r = await consolidateUser(userId, { llm, env });
    if (r.ok && r.report) out.consolidated += 1;
    else if (r.ok) out.skipped += 1;
    else { out.failed += 1; out.errors.push(`${userId}:${r.error}`); }
  }
  log.info?.(`[memory-consolidation] pass: users=${out.users} consolidated=${out.consolidated} skipped=${out.skipped} failed=${out.failed}`);
  return out;
}

module.exports = {
  isEnabled,
  consolidateUser,
  consolidateManually,
  revert,
  listReports,
  lastReport,
  usersDue,
  runPass,
  validateProposal,
  buildPrompt,
  extractJson,
  batchEntries,
  BATCH_MAX_ENTRIES,
  BATCH_MAX_CHARS,
  setDeps,
  resetForTests,
};
