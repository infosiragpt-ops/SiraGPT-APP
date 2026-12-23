'use strict';

/**
 * memory/consolidation — the nightly "dreaming" pass: LLM proposal validated
 * fail-closed, applied atomically, reviewable report, reversible.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakePrisma } = require('./helpers/fake-memory-prisma');
const vault = require('../src/services/memory/vault');
const consolidation = require('../src/services/memory/consolidation');

const U = 'user-1';
let db;
const quiet = { warn() {}, info() {} };

function llmReturning(fn) {
  const calls = [];
  return {
    calls,
    chat: { completions: { create: async (body) => { calls.push(body); const proposal = typeof fn === 'function' ? fn(body) : fn; return { choices: [{ message: { content: typeof proposal === 'string' ? proposal : JSON.stringify(proposal) } }] }; } } },
  };
}

async function seed() {
  const ids = {};
  ids.a = (await vault.write(U, { text: 'Vive en Madrid', topic: 'personal' })).entry.id;
  ids.b = (await vault.write(U, { text: 'Vive en Barcelona desde 2026', topic: 'knowledge' })).entry.id;
  ids.c = (await vault.write(U, { text: 'Prefiere respuestas breves', topic: 'preference' })).entry.id;
  ids.d = (await vault.write(U, { text: 'Prefiere respuestas cortas y directas', topic: 'knowledge' })).entry.id;
  ids.e = (await vault.write(U, { text: 'hola', topic: 'knowledge' })).entry.id;
  return ids;
}

test.beforeEach(() => {
  vault.resetForTests(); consolidation.resetForTests();
  db = createFakePrisma();
  vault.setDeps({ prisma: db, log: quiet });
  // Relative clock: the "unchanged since last pass" skip compares entry
  // timestamps against the report instant. A frozen absolute `now` turns
  // into a time bomb once wall-clock passes it (entries written "now" look
  // newer than the frozen report). Date.now() keeps the skip deterministic.
  consolidation.setDeps({ prisma: db, log: quiet, now: () => Date.now() });
});

test('consolidateUser: merges duplicates, resolves the contradiction (newest wins), re-files, drops noise, leaves a reviewable report', async () => {
  const ids = await seed();
  const llm = llmReturning((body) => {
    assert.equal(body.response_format.type, 'json_object');
    assert.match(body.messages[0].content, /CADA id de entrada debe aparecer exactamente una vez/);
    return {
      entries: [
        { text: 'Vive en Barcelona desde 2026', topic: 'personal', importance: 0.9, from: [ids.b] },
        { text: 'Prefiere respuestas breves, cortas y directas', topic: 'preference', importance: 0.8, from: [ids.c, ids.d] },
      ],
      drop: [ids.a, ids.e],
      notes: 'Fusionadas dos preferencias; Madrid sustituido por Barcelona; saludo descartado.',
    };
  });
  const r = await consolidation.consolidateUser(U, { llm, env: {} });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.report.before, 5); assert.equal(r.report.after, 2);
  assert.equal(r.report.merged.length, 1); assert.equal(r.report.merged[0].from.length, 2);
  assert.equal(r.report.refiled.length, 1); assert.equal(r.report.refiled[0].to, 'personal');
  assert.equal(r.report.dropped.length, 2);
  assert.equal(r.report.snapshotSize, 5); assert.equal(r.report.snapshot, undefined, 'summary hides the snapshot');
  const after = await vault.list(U);
  assert.deepEqual(after.map((e) => e.text).sort(), ['Prefiere respuestas breves, cortas y directas', 'Vive en Barcelona desde 2026']);
  assert.equal(after.find((e) => /Barcelona/.test(e.text)).topic, 'personal');
  assert.equal(after.find((e) => /breves/.test(e.text)).source, 'consolidation');
  const reports = await consolidation.listReports(U);
  assert.equal(reports.length, 1); assert.equal(reports[0].id, r.report.id);
  assert.match(db._state.settings.get(`memory.consolidation.${U}`), /"snapshot":\[/, 'snapshot persisted for revert');
  // unchanged since → skipped without an LLM call
  const r2 = await consolidation.consolidateUser(U, { llm, env: {} });
  assert.equal(r2.skipped, 'unchanged_since_last'); assert.equal(llm.calls.length, 1);
});

test('validateProposal is fail-closed: unknown ids, ids used twice, unaccounted ids, oversized text, mass deletion, growth', () => {
  const entries = [{ id: '1', text: 'a a a' }, { id: '2', text: 'b b b' }, { id: '3', text: 'c c c' }, { id: '4', text: 'd d d' }, { id: '5', text: 'e e e' }];
  const ok = consolidation.validateProposal({ entries: [{ text: 'abc merged', topic: 'knowledge', from: ['1', '2'] }, { text: 'c c c', from: ['3'] }, { text: 'd d d', from: ['4'] }], drop: ['5'] }, entries);
  assert.equal(ok.ok, true);
  assert.equal(consolidation.validateProposal({ entries: [{ text: 'x y z', from: ['9'] }], drop: [] }, entries).error, 'unknown_id:9');
  assert.equal(consolidation.validateProposal({ entries: [{ text: 'x y z', from: ['1'] }, { text: 'q q q', from: ['1'] }], drop: [] }, entries).error, 'id_used_twice:1');
  assert.equal(consolidation.validateProposal({ entries: [{ text: 'x y z', from: ['1'] }], drop: [] }, entries).error, 'ids_unaccounted:4');
  assert.equal(consolidation.validateProposal({ entries: [{ text: 'x'.repeat(500), from: ['1'] }], drop: ['2', '3', '4', '5'] }, entries).error, 'entry_text_out_of_bounds');
  assert.equal(consolidation.validateProposal({ entries: [{ text: 'a a a', from: ['1'] }, { text: 'b b b', from: ['2'] }], drop: ['3', '4', '5'] }, entries).error, 'drops_too_many');
  assert.equal(consolidation.validateProposal({ entries: [{ text: 'n n n', from: ['1'] }], drop: [] }, entries.slice(0, 1)).ok, true);
  assert.equal(consolidation.validateProposal({ entries: new Array(6).fill({ text: 'x x x', from: ['1'] }) }, entries).error, 'proposal_grows_memory');
  assert.equal(consolidation.validateProposal(null, entries).error, 'proposal_not_object');
  assert.equal(consolidation.validateProposal({ entries: [{ text: 'sin origen' }] }, entries.slice(0, 1)).error, 'entry_without_provenance');
});

test('a rejected or malformed proposal changes NOTHING', async () => {
  const ids = await seed();
  const before = (await vault.list(U)).map((e) => e.text).sort();
  const bad = llmReturning({ entries: [{ text: 'invento', topic: 'knowledge', from: ['nope'] }], drop: Object.values(ids) });
  const r = await consolidation.consolidateUser(U, { llm: bad, env: {} });
  assert.equal(r.ok, false); assert.match(r.error, /^rejected:/);
  assert.deepEqual((await vault.list(U)).map((e) => e.text).sort(), before);
  const garbage = llmReturning('no soy json');
  assert.equal((await consolidation.consolidateUser(U, { llm: garbage, env: {} })).error, 'llm_not_json');
  const throwing = { chat: { completions: { create: async () => { throw new Error('provider down'); } } } };
  assert.match((await consolidation.consolidateUser(U, { llm: throwing, env: {} })).error, /^llm_failed:provider down/);
  assert.equal((await consolidation.listReports(U)).length, 0, 'no report for a failed pass');
});

test('extractJson tolerates fences and prose around the object', () => {
  assert.deepEqual(consolidation.extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(consolidation.extractJson('Aquí va: {"entries":[],"drop":[]} fin'), { entries: [], drop: [] });
  assert.equal(consolidation.extractJson('nada'), null);
});

test('revert restores the pre-consolidation snapshot and marks the report; a second revert is refused', async () => {
  const ids = await seed();
  const llm = llmReturning({ entries: [{ text: 'Prefiere respuestas breves y directas', topic: 'preference', from: [ids.c, ids.d] }, { text: 'Vive en Barcelona desde 2026', topic: 'personal', from: [ids.b] }], drop: [ids.a, ids.e], notes: '' });
  const r = await consolidation.consolidateUser(U, { llm, env: {} });
  assert.equal((await vault.list(U)).length, 2);
  const rv = await consolidation.revert(U, r.report.id);
  assert.equal(rv.ok, true); assert.equal(rv.restored, 5);
  const restored = await vault.list(U);
  assert.deepEqual(restored.map((e) => e.text).sort(), ['Prefiere respuestas breves', 'Prefiere respuestas cortas y directas', 'Vive en Barcelona desde 2026', 'Vive en Madrid', 'hola']);
  assert.ok(restored.every((e) => Object.values(ids).includes(e.id)), 'original ids preserved');
  assert.equal((await consolidation.listReports(U))[0].reverted, true);
  assert.equal((await consolidation.revert(U, r.report.id)).error, 'already_reverted');
  assert.equal((await consolidation.revert(U, 'missing')).error, 'not_found');
  assert.equal((await consolidation.revert('other', r.report.id)).error, 'not_found', 'reports are per user');
});

test('runPass: only users whose memory changed since their last pass; disabled via env; reports capped at 5', async () => {
  consolidation.setDeps({ now: () => Date.now() });
  const tick = () => new Promise((r) => setTimeout(r, 5)); // a later millisecond than the report stamp
  await seed();
  await vault.write('u2', { text: 'Único hecho' });
  await vault.write('u3', { text: 'Hecho uno de u3' }); await vault.write('u3', { text: 'Hecho dos de u3' });
  const llm = llmReturning((body) => {
    const ids = body.messages[1].content.split('\n').slice(1).map((l) => JSON.parse(l).id);
    // IDs belong to provenance only. A numeric UUID suffix in the text can
    // legitimately trip the guard against storing long personal numbers.
    return { entries: ids.map((id, i) => ({ text: `kept item ${i}`, topic: 'knowledge', from: [id] })), drop: [], notes: 'ok' };
  });
  assert.deepEqual(await consolidation.runPass({ env: { SIRAGPT_MEMORY_CONSOLIDATION: '0' }, llm, log: quiet }), { ok: true, skipped: 'disabled', users: 0 });
  const p = await consolidation.runPass({ env: {}, llm, log: quiet });
  assert.equal(p.users, 2, 'u2 has a single entry → not due'); assert.equal(p.consolidated, 2); assert.equal(p.failed, 0);
  const p2 = await consolidation.runPass({ env: {}, llm, log: quiet });
  assert.equal(p2.users, 0, 'nothing changed → nobody due');
  await tick();
  await vault.write('u3', { text: 'Hecho tres de u3 (nuevo)' });
  assert.deepEqual(await consolidation.usersDue(), ['u3']);
  for (let i = 0; i < 6; i += 1) {
    await tick();
    await vault.write('u3', { text: `cambio ${i}` });
    await consolidation.consolidateUser('u3', { llm, env: {} });
  }
  assert.equal((await consolidation.listReports('u3')).length, 5);
});

test('job wrapper delegates to runPass with the configured batch size', async () => {
  const job = require('../src/jobs/memory-consolidation');
  const res = await job.run({ logger: quiet, env: { SIRAGPT_MEMORY_CONSOLIDATION: '0', SIRAGPT_MEMORY_CONSOLIDATION_BATCH: '7' } });
  assert.equal(res.skipped, 'disabled');
});

async function setupMerge() {
  const a = await vault.write(U, { text: 'Presenta el resumen en tablas' });
  const b = await vault.write(U, { text: 'Prefiero cuadros comparativos' });
  const ids = [a.entry.id, b.entry.id];
  const proposal = { entries: [{ text: 'Usa tablas comparativas', topic: 'preference', from: ids }], drop: [] };
  return { ids, proposal, run: () => consolidation.consolidateUser(U, { llm: llmReturning(proposal), env: {}, force: true }) };
}

test('undo restores only the accepted batch, preserving new facts, raw chat rows, vector records and other accounts', async () => {
  const merge = await setupMerge();
  const other = await vault.write('other', { text: 'Dato para otra persona' });
  const raw = await db.userMemory.create({ data: { userId: U, content: 'Mensaje original', source: 'chat:detached' } });
  const vector = await db.userMemory.create({ data: { userId: U, content: 'Dato semántico', contentHash: 'a'.repeat(64), source: 'mem:0.8' } });
  const { report } = await merge.run();
  assert.equal(report.canRevert, true);
  assert.equal(report.revision, undefined);
  assert.equal(report.snapshotSize, 2);
  const later = await vault.write(U, { text: 'Nuevo dato del martes' });
  assert.equal((await consolidation.revert(U, report.id)).restored, 2);
  for (const id of [raw.id, vector.id, later.entry.id, other.entry.id, ...merge.ids]) {
    assert.ok(await db.userMemory.findFirst({ where: { id } }), id);
  }
  assert.equal((await consolidation.listReports(U))[0].canRevert, false);
});

test('a failed history write rolls back both apply and undo, and a retry works', async () => {
  const merge = await setupMerge();
  const save = db.systemSettings.upsert;
  const fail = async () => { throw new Error('private data'); };
  const before = await vault.list(U);
  db.systemSettings.upsert = fail;
  assert.deepEqual(await merge.run(), { ok: false, error: 'apply_failed' });
  assert.deepEqual(await vault.list(U), before);
  db.systemSettings.upsert = save;
  const { report } = await merge.run();
  const current = await vault.list(U);
  db.systemSettings.upsert = fail;
  assert.deepEqual(await consolidation.revert(U, report.id), { ok: false, error: 'revert_failed' });
  assert.deepEqual(await vault.list(U), current);
  assert.equal((await consolidation.listReports(U))[0].reverted, false);
  db.systemSettings.upsert = save;
  assert.equal((await consolidation.revert(U, report.id)).restored, 2);
});

test('a proposal made before a manual edit cannot replace the edited source', async () => {
  const merge = await setupMerge();
  const llm = { chat: { completions: { create: async () => {
    await vault.update(U, merge.ids[1], { text: 'Ahora prefiero listas breves' });
    return { choices: [{ message: { content: JSON.stringify(merge.proposal) } }] };
  } } } };
  const result = await consolidation.consolidateUser(U, { llm, env: {} });
  assert.deepEqual(result, { ok: false, error: 'memory_changed' });
  assert.ok((await vault.list(U)).some(e => e.text === 'Ahora prefiero listas breves'));
  assert.deepEqual(await consolidation.listReports(U), []);
});

test('a stale undo cannot overwrite an intervening edit or recreate a subsequently deleted fact', async () => {
  const merge = await setupMerge();
  const { report } = await merge.run();
  const id = (await vault.list(U))[0].id;
  await vault.update(U, id, { text: 'Edición manual posterior' });
  assert.equal((await consolidation.listReports(U))[0].canRevert, false);
  assert.equal((await consolidation.revert(U, report.id)).error, 'memory_changed');
  assert.equal((await vault.list(U))[0].text, 'Edición manual posterior');
  await vault.forget(U, id);
  assert.equal((await consolidation.revert(U, report.id)).error, 'not_found');
  assert.deepEqual(await consolidation.listReports(U), []);
  assert.equal((await vault.list(U)).length, 0);
});

test('an unrelated later row with conflicting text aborts undo without deleting either record', async () => {
  const { run } = await setupMerge();
  const { report } = await run();
  await vault.write(U, { text: 'Presenta el resumen en tablas' });
  const rows = await vault.list(U);
  assert.equal((await consolidation.revert(U, report.id)).error, 'memory_changed');
  assert.deepEqual(await vault.list(U), rows);
  assert.equal((await consolidation.listReports(U))[0].reverted, false);
});

test('concurrent consolidation and undo commit each operation once', async () => {
  const { run } = await setupMerge();
  const pair = await Promise.all([run(), run()]);
  assert.equal(pair.filter(r => r.ok).length, 1);
  assert.equal((await consolidation.listReports(U)).length, 1);
  const report = pair.find(r => r.ok).report;
  const results = await Promise.all([consolidation.revert(U, report.id), consolidation.revert(U, report.id)]);
  assert.equal(results.filter(r => r.ok).length, 1);
  assert.equal(results.find(r => !r.ok).error, 'already_reverted');
  assert.equal((await vault.list(U)).length, 2);
});

test('legacy reports remain readable but cannot trigger a whole-vault restore', async () => {
  await setupMerge();
  const before = await vault.list(U);
  db._state.settings.set('memory.consolidation.' + U, JSON.stringify({ reports: [{ id: 'legacy', snapshot: [] }] }));
  const [report] = await consolidation.listReports(U);
  assert.equal(report.canRevert, false);
  assert.equal((await consolidation.revert(U, report.id)).error, 'unsafe_snapshot');
  assert.deepEqual(await vault.list(U), before);
});

test('clear-all also removes recovery text for that owner, and storage failure leaves facts and reports together', async () => {
  const { run } = await setupMerge();
  const { report } = await run();
  db._state.settings.set('memory.consolidation.other', 'fixture');
  const remove = db.systemSettings.deleteMany;
  db.systemSettings.deleteMany = async () => { throw new Error('fixture'); };
  assert.equal((await vault.clear(U)).ok, false);
  assert.equal((await vault.list(U)).length, 1);
  assert.equal((await consolidation.listReports(U)).length, 1);
  db.systemSettings.deleteMany = remove;
  assert.equal((await vault.clear(U)).ok, true);
  assert.equal((await consolidation.listReports(U)).length, 0);
  assert.equal((await consolidation.revert(U, report.id)).error, 'not_found');
  assert.equal(db._state.settings.get('memory.consolidation.other'), 'fixture');
});

test('a proposal returned after cancelling never commits', async () => {
  const merge = await setupMerge();
  const ctrl = new AbortController();
  const llm = llmReturning(() => { ctrl.abort(); return merge.proposal; });
  assert.deepEqual(await consolidation.consolidateUser(U, { llm, env: {}, signal: ctrl.signal }), { ok: false, error: 'cancelled' });
  assert.deepEqual(await consolidation.listReports(U), []);
  assert.equal((await vault.list(U)).length, 2);
});

test('nightly work skips disabled or unreadable profiles even with force and never consumes their batch slots', async () => {
  const merge = await setupMerge();
  await vault.write('peer', { text: 'Trabajo con mapas' });
  await vault.write('peer', { text: 'Prefiero mapas vectoriales' });
  const llm = llmReturning(merge.proposal);
  db.user.findUnique = async ({ where }) => ({ settings: { capabilities: { memories: where.id === 'peer' } } });
  assert.deepEqual(await consolidation.usersDue({ batch: 1 }), ['peer']);
  for (const profile of [db.user.findUnique, async () => null, async () => { throw Error('unavailable'); }]) {
    db.user.findUnique = profile;
    assert.deepEqual(await consolidation.consolidateUser(U, { llm, force: true, manual: true }),
      { ok: true, skipped: 'memory_disabled' });
  }
  assert.equal(llm.calls.length, 0);
  assert.deepEqual(await consolidation.listReports(U), []);
  assert.equal((await vault.list(U)).length, 2);
});

test('a valid proposal cannot confer permission after opt-out while the model was generating', async () => {
  const merge = await setupMerge();
  let enabled = true;
  db.user.findUnique = async () => ({ settings: { capabilities: { memories: enabled } } });
  const llm = llmReturning(() => {
    enabled = false;
    return { ...merge.proposal, force: true, manual: true };
  });
  assert.deepEqual(await consolidation.consolidateUser(U, { llm, force: true, manual: true }),
    { ok: true, skipped: 'memory_disabled' });
  assert.equal(llm.calls.length, 1);
  assert.deepEqual(await consolidation.listReports(U), []);
  assert.equal((await vault.list(U)).length, 2);
  enabled = true;
  assert.equal((await merge.run()).report.after, 1);
});

test('revoking memory stops a second response format, a fallback provider and later batches', async () => {
  await setupMerge();
  let enabled = true;
  db.user.findUnique = async () => ({ settings: { capabilities: { memories: enabled } } });
  const first = llmReturning(() => { enabled = false; return ''; });
  const denied = { ok: true, skipped: 'memory_disabled' };
  assert.deepEqual(await consolidation.consolidateUser(U, { llm: first }), denied);
  assert.equal(first.calls.length, 1);

  enabled = true;
  const { createFailoverClient } = require('../src/services/doc-agent/llm-runtime');
  const sent = [];
  const failover = createFailoverClient([{ provider: 'first' }, { provider: 'second' }], {
    createClient: candidate => llmReturning(() => { sent.push(candidate.provider); enabled = false; return ''; }),
  });
  assert.deepEqual(await consolidation.consolidateUser(U, { llm: failover }), denied);
  assert.deepEqual(sent, ['first']);

  enabled = true;
  // Exercise the character limit without tripping the manual write quota.
  for (let i = 0; i < 36; i++) {
    assert.ok((await vault.write(U, { text: 'Dato ' + i + ' ' + 'de ejemplo '.repeat(25) })).created);
  }
  const initial = await vault.list(U);
  assert.ok(consolidation.batchEntries(initial).filter(batch => batch.length >= 2).length >= 2);
  const multiple = llmReturning(body => {
    enabled = false;
    const rows = body.messages[1].content.split('\n').slice(1).map(line => JSON.parse(line));
    return { entries: rows.map(({ id, text, topic }) => ({ text, topic, from: [id] })), drop: [] };
  });
  assert.deepEqual(await consolidation.consolidateUser(U, { llm: multiple }), denied);
  assert.equal(multiple.calls.length, 1);
  assert.deepEqual(await consolidation.listReports(U), []);
  assert.deepEqual(await vault.list(U), initial);
});

test('a proposal containing a deleted fact cannot merge or reinsert it', async () => {
  const merge = await setupMerge();
  const llm = { chat: { completions: { create: async () => {
    assert.equal((await vault.forget(U, merge.ids[0])).ok, true);
    return { choices: [{ message: { content: JSON.stringify(merge.proposal) } }] };
  } } } };
  assert.deepEqual(await consolidation.consolidateUser(U, { llm }), { ok: false, error: 'memory_changed' });
  assert.deepEqual((await vault.list(U)).map(row => row.id), [merge.ids[1]]);
  assert.deepEqual(await consolidation.listReports(U), []);
});
