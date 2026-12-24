'use strict';

const crypto = require('node:crypto');
const vault = require('./vault');
const history = require('./history-store');
const { lockAutomaticMemory } = require('./commit');

const MAX_ENTRIES = 400;
const selection = { ...vault.BASE_SELECT, accessCount: true, lastAccessedAt: true, _count: { select: { embeddings: true } } };

// Vector mirrors may now share the editable hash. Keep any embedded
// row out of a destructive merge because undo only snapshots plain facts.
async function embeddedIds(db, userId, ids) {
  if (!ids.length) return new Set();
  const rows = await db.$queryRawUnsafe(
    'SELECT id::text AS id FROM user_memories WHERE user_id = $1 AND id::text = ANY($2::text[]) AND embedding IS NOT NULL',
    userId, ids,
  );
  return new Set(rows.map(row => row.id));
}
function eligible(row) {
  return row && !String(row.source || '').startsWith('chat:') &&
    !row._count?.embeddings && row.contentHash === vault.contentHash(row.content);
}

async function inputs(db, userId) {
  const rows = await db.userMemory.findMany({
    where: { userId, ...vault.VAULT_ROW_WHERE },
    select: selection,
    orderBy: [{ importanceScore: 'desc' }, { updatedAt: 'desc' }],
    take: MAX_ENTRIES,
  });
  // Standalone URLs are exact addresses. Never merge or paraphrase them.
  const candidates = rows.filter(row => eligible(row) && !vault.linkText(row.content));
  const embedded = await embeddedIds(db, userId, candidates.map(row => row.id));
  return candidates.filter(row => !embedded.has(row.id)).map(vault.toEntry);
}

class Conflict extends Error {}
function requireCurrent(valid) {
  if (!valid) throw new Conflict('memory_changed');
}

function fingerprint(userId, entries) {
  const data = entries.map(e => [e.id, e.text, e.topic, e.source, e.importance, e.confidence, e.updatedAt])
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return crypto.createHash('sha256').update(JSON.stringify([userId, data])).digest('hex');
}

async function current(tx, userId, ids, expected) {
  requireCurrent(Array.isArray(ids) && ids.length > 0 && ids.length <= MAX_ENTRIES &&
    ids.every(id => typeof id === 'string' && id) && new Set(ids).size === ids.length);
  const rows = await tx.userMemory.findMany({
    where: { userId, ...vault.VAULT_ROW_WHERE, id: { in: ids } }, select: selection,
  });
  requireCurrent((await embeddedIds(tx, userId, ids)).size === 0);
  requireCurrent(rows.length === ids.length && rows.every(eligible) &&
    fingerprint(userId, rows.map(vault.toEntry)) === expected);
  return rows;
}

function failure(err, code) {
  if (err instanceof Conflict || ['P2002', 'P2025', 'P2034'].includes(err?.code)) {
    return { ok: false, error: 'memory_changed' };
  }
  return { ok: false, error: code };
}

async function remove(tx, userId, ids) {
  if (!ids.length) return;
  const removed = await tx.userMemory.deleteMany({ where: { userId, ...vault.VAULT_ROW_WHERE, id: { in: ids } } });
  requireCurrent(removed.count === ids.length);
}

function snapshot(row) {
  return {
    ...vault.toEntry(row),
    category: row.category,
    accessCount: row.accessCount,
    lastAccessedAt: row.lastAccessedAt?.getTime(),
    createdAt: row.createdAt?.getTime(),
  };
}

// A successful commit includes its recovery data. There is no transaction
// around the model call: re-read precisely the accepted batches under the
// transaction and reject edits made while the model was working.
async function commit(db, userId, accepted, plan, meta, now, signal, manual = false) {
  const expected = fingerprint(userId, accepted);
  try {
    return await history.atomic(db, async tx => {
      if (manual !== true && !await lockAutomaticMemory(tx, userId)) {
        return { ok: true, skipped: 'memory_disabled' };
      }
      const reports = await history.read(tx, userId);
      const rows = await current(tx, userId, accepted.map(e => e.id), expected);
      const byId = new Map(accepted.map(e => [e.id, e]));
      const merged = [], refiled = [], rewritten = [], output = [];
      let kept = 0;
      const dropped = plan.drop.map(id => byId.get(id)).map(e => ({ id: e.id, text: e.text, topic: e.topic }));
      const deleteIds = [...plan.drop];
      const additions = [];
      const updates = [];
      const hashes = new Set();
      for (const e of plan.entries) {
        const sources = e.from.map(id => byId.get(id));
        const single = sources.length === 1 ? sources[0] : null;
        const hash = vault.contentHash(e.text);
        requireCurrent(!hashes.has(hash));
        hashes.add(hash);
        if (single && vault.contentHash(single.text) === hash) {
          if (single.topic !== e.topic) refiled.push({ id: single.id, text: single.text, from: single.topic, to: e.topic });
          else kept++;
          updates.push({ id: single.id, category: e.topic, importanceScore: e.importance });
        } else {
          deleteIds.push(...e.from);
          additions.push({ userId, content: e.text, category: e.topic, importanceScore: e.importance,
            confidence: Math.max(...sources.map(s => s.confidence), 0.8), contentHash: hash, source: 'consolidation' });
          if (single) rewritten.push({ id: single.id, from: single.text, to: e.text, topic: e.topic });
          else merged.push({ from: sources.map(s => ({ id: s.id, text: s.text })), to: { text: e.text, topic: e.topic } });
        }
      }
      requireCurrent(!signal?.aborted);
      await remove(tx, userId, deleteIds);
      for (const { id, ...data } of updates) {
        const row = await tx.userMemory.update({ where: { id, userId, ...vault.VAULT_ROW_WHERE }, data, select: vault.BASE_SELECT });
        output.push(vault.toEntry(row));
      }
      // Never upsert over a row belonging to an unrelated or failed batch.
      for (const data of additions) {
        const row = await tx.userMemory.create({ data: { ...data, id: crypto.randomUUID() }, select: vault.BASE_SELECT });
        output.push(vault.toEntry(row));
      }
      requireCurrent(output.length && !signal?.aborted);
      const after = await tx.userMemory.count({ where: { userId, ...vault.VAULT_ROW_WHERE } });
      const report = {
        ...meta, id: crypto.randomUUID(), at: new Date(now()).toISOString(),
        before: after - output.length + rows.length, after,
        merged, refiled, rewritten, dropped, kept, reverted: false,
        snapshot: rows.map(snapshot),
        revision: { version: 1, ids: output.map(e => e.id), signature: fingerprint(userId, output) },
      };
      await history.save(tx, userId, [report, ...reports]);
      return { ok: true, report };
    });
  } catch (error) { return failure(error, 'apply_failed'); }
}

async function revert(db, userId, reportId, now) {
  try {
    return await history.atomic(db, async tx => {
      const reports = await history.read(tx, userId);
      const index = reports.findIndex(r => r.id === reportId);
      if (index < 0) return { ok: false, error: 'not_found' };
      const report = reports[index];
      if (report.reverted) return { ok: false, error: 'already_reverted' };
      const { snapshot: original, revision } = report;
      if (index !== 0 || revision?.version !== 1) return { ok: false, error: 'unsafe_snapshot' };
      requireCurrent(!revision.superseded);
      requireCurrent(Array.isArray(original) && original.length && original.length <= MAX_ENTRIES);
      const originals = new Set(original.map(e => e.id));
      requireCurrent(originals.size === original.length);
      const post = await current(tx, userId, revision.ids, revision.signature);
      const remaining = new Set(post.map(r => r.id));
      await remove(tx, userId, revision.ids.filter(id => !originals.has(id)));
      for (const e of original) {
        requireCurrent(typeof e.id === 'string' && e.id && typeof e.text === 'string' &&
          !String(e.source || '').startsWith('chat:') && Number.isFinite(e.importance) && Number.isFinite(e.confidence));
        if (remaining.has(e.id)) {
          // A retained row only changed category or importance. Leave all
          // unrelated columns (including access metadata) alone.
          await tx.userMemory.update({ where: { id: e.id, userId, ...vault.VAULT_ROW_WHERE },
            data: { category: e.category, importanceScore: e.importance } });
        } else {
          // Id or content conflicts cause rollback. Never replace later rows.
          await tx.userMemory.create({ data: { id: e.id, userId, content: e.text,
            category: e.category, importanceScore: e.importance, confidence: e.confidence,
            contentHash: vault.contentHash(e.text), source: e.source, accessCount: e.accessCount,
            createdAt: new Date(e.createdAt), lastAccessedAt: new Date(e.lastAccessedAt) } });
        }
      }
      reports[index] = { ...report, reverted: true, revertedAt: new Date(now()).toISOString() };
      await history.save(tx, userId, reports);
      return { ok: true, restored: original.length, report: reports[index] };
    });
  } catch (error) { return failure(error, 'revert_failed'); }
}

module.exports = { inputs, commit, revert };
