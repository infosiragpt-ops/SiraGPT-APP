'use strict';

/**
 * Simulated HTTP + CI contract regression suite for Word editing, recovery,
 * concurrency, style preservation, authenticated download, and no-hidden-skips CI.
 *
 * NOTE: Uses synthetic fictitious `.docx` packages (`helpers/synthetic-word.js`)
 * and in-process Express + in-memory Prisma (`helpers/word-http-app.js`).
 * This is a deterministic simulation, NOT a live Postgres/LibreOffice/browser E2E.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const PizZip = require('pizzip');
const F = require('./helpers/synthetic-word');
const { wordHttpApp, frames } = require('./helpers/word-http-app');

const REPO_ROOT = path.resolve(__dirname, '../..');

test('CI contract: shard 1 executes sira_preserve.py, rendered preservation and office engine with SIRAGPT_REQUIRE_OFFICE_RENDER=1', () => {
  const ci = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');
  assert.match(ci, /tests\/python\/test_sira_preserve\.py/, 'test_sira_preserve.py must run in CI');
  assert.match(ci, /SIRAGPT_REQUIRE_OFFICE_RENDER:\s*['"]?1['"]?/, 'CI shard 1 must fail instead of skipping missing LibreOffice/Pillow');
  assert.match(ci, /tests\/docx-rendered-preservation\.test\.js/);
  assert.match(ci, /tests\/document-editor-office-engine\.test\.js/);
  assert.match(ci, /scripts\/docx-offline-battery\.js/);
});

test('HTTP simulation: styled fictitious DOCX edit preserves styles/original, streams real stages, enforces 409 concurrency, supports scope=document Stop & authenticated download', { timeout: 120_000 }, async (t) => {
  const h = await wordHttpApp();
  t.after(() => h.close());

  // Fictitious styled document: bold+color run, italic suffix, repeated value, table, footer.
  const styledBody = [
    F.heading('Informe Ficticio Boreal'),
    F.p(F.run('Presupuesto Boreal: ') + F.run('1.250', '<w:b/><w:color w:val="127862"/>') + F.run(' unidades.', '<w:i/>')),
    F.p(F.run('Referencia: 1.250', '<w:i/>')),
    F.table([['Región', 'Estado', 'Clave'], ['Norte', 'Pendiente', 'B-01'], ['Sur', 'Pendiente', 'B-02']]),
    F.last,
  ].join('');
  const originalBytes = F.word(styledBody);
  const originalHash = F.digest(originalBytes);

  const fileId = await h.upload(originalBytes, 'Informe_Ficticio_Boreal.docx');

  // 1) Scoped edit preserving bold + color on target run and leaving duplicate reference + table untouched.
  const prompt = 'Cambia «1.250» por «1.950» en el párrafo que contiene «Presupuesto Boreal». Conserva la negrita, el texto repetido y el formato.';
  const res = await h.edit(prompt, [fileId], 'turn-styled-1', { attachmentIds: [fileId] });
  assert.equal(res.status, 200);
  const evs = await frames(res);

  const startFrame = evs.find((e) => e.type === 'start');
  assert.ok(startFrame?.streamId && startFrame?.userMessageId && Number.isFinite(startFrame?.startedAt) && Number.isFinite(startFrame?.budgetMs));

  const stageFrames = evs.filter((e) => e.type === 'stage');
  assert.ok(stageFrames.length >= 2, 'must emit real backend stages');
  assert.doesNotMatch(JSON.stringify(stageFrames), /deepseek|openrouter|sk-|Bearer/i, 'stages must never leak vendor or secrets');

  const doneFrame = evs.at(-1);
  assert.equal(doneFrame.type, 'done');
  assert.equal(doneFrame.ok, true, doneFrame.content);
  assert.equal(doneFrame.files.length, 1);

  // Authenticated download of the edited copy: styles preserved, unrelated duplicate preserved, original untouched.
  const downloadRes = await h.api(doneFrame.files[0].downloadUrl);
  assert.equal(downloadRes.status, 200);
  const editedBytes = Buffer.from(await downloadRes.arrayBuffer());
  assert.notEqual(F.digest(editedBytes), originalHash, 'edited copy must contain the requested change');
  assert.equal(F.digest(fs.readFileSync(h.filesDb.files.get(fileId).path)), originalHash, 'original upload bytes must remain untouched');

  const editedXml = new PizZip(editedBytes).file('word/document.xml').asText();
  assert.match(editedXml, /<w:b\/><w:color w:val="127862"\/><\/w:rPr><w:t[^>]*>1\.950<\/w:t>/, 'target bold+color run properties must survive');
  assert.match(editedXml, /Referencia: 1\.250/, 'duplicate unrelated mention must stay untouched');
  assert.match(editedXml, /Norte[\s\S]*Pendiente[\s\S]*B-01/, 'table content must survive');

  // Unauthenticated download is rejected.
  const anonDownload = await h.api(doneFrame.files[0].downloadUrl, { headers: { authorization: '' } });
  assert.ok([401, 403].includes(anonDownload.status));

  // 2) Concurrency + pending-stream recovery + Stop with scope='document'
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  h.control.beforeEdit = async () => gate;
  const inflight = await h.edit('Cambia solo la celda Estado de Norte de Pendiente a Revisado', [fileId], 'turn-conc-1', {
    followLatest: true,
    attachmentIds: [],
  });
  try {
    const busyRes = await h.edit('Cambia solo la celda Estado de Sur de Pendiente a Revisado', [fileId], 'turn-conc-2');
    assert.equal(busyRes.status, 409);
    assert.equal((await busyRes.json()).error, 'DOCUMENT_EDIT_BUSY');

    const pendingRes = await h.api('/api/chats/chat-1/pending-stream');
    assert.equal(pendingRes.status, 200);
    const pendingJson = await pendingRes.json();
    assert.equal(pendingJson.documentEdit.streamId, 'stream-turn-conc-1');
    assert.ok(Number.isFinite(pendingJson.documentEdit.startedAt));
    assert.equal(pendingJson.documentEdit.stopping, false);

    const stopRes = await h.post('/api/ai/stop-stream', {
      chatId: 'chat-1',
      streamId: pendingJson.documentEdit.streamId,
      scope: 'document',
    });
    assert.equal(stopRes.status, 200);
    assert.equal((await stopRes.json()).stopped, true);
  } finally {
    release();
    h.control.beforeEdit = null;
  }
  const stoppedDone = (await frames(inflight)).at(-1);
  assert.equal(stoppedDone.code, 'CANCELLED');
  assert.deepEqual(stoppedDone.files, []);

  // 3) Negative control: impossible/absent target fails closed, delivers no copy, preserves original.
  const badRes = await h.edit('Cambia «TEXTO_INEXISTENTE_XYZ» por «OTRO» en el párrafo que contiene «Inexistente».', [fileId], 'turn-neg-1');
  const badEvs = await frames(badRes);
  const badDone = badEvs.at(-1);
  assert.equal(badDone.ok, false);
  assert.deepEqual(badDone.files, []);
  assert.equal(F.digest(fs.readFileSync(h.filesDb.files.get(fileId).path)), originalHash);

  // 4) Replay with same idempotencyKey returns persisted result without re-executing engine or duplicating turns.
  const rowsBeforeReplay = h.db.rows.length;
  const replayRes = await h.edit(prompt, [fileId], 'turn-styled-1', { attachmentIds: [fileId] });
  const replayEvs = await frames(replayRes);
  assert.equal(replayEvs.at(-1).assistantMessageId, doneFrame.assistantMessageId);
  assert.equal(h.db.rows.length, rowsBeforeReplay, 'replay must not duplicate persisted messages');
});

test('HTTP regression (QA Finding #1): two «alta» occurrences in the same paragraph edit only the requested occurrence, preserve run styles & original, and fail closed on ambiguity', { timeout: 120_000 }, async (t) => {
  // Verify each uploaded source without spawning five optional preview
  // conversions. The edit, download and DOCX render checks remain real.
  const previewInputs = [];
  const h = await wordHttpApp({ renderUploadPreview: async file => {
    previewInputs.push(F.digest(fs.readFileSync(file.path)));
    return { engine: 'fixture' };
  } });
  t.after(() => h.close());

  const body = [
    F.heading('Acta de Turno Ficticia'),
    F.p(F.run('Prioridad ') + F.run('alta', '<w:b/>') + F.run(' con alerta ') + F.run('alta', '<w:i/>') + F.run(' en el turno.')),
    F.p(F.run('Referencia externa: alta.')),
    F.last,
  ].join('');
  const originalBytes = F.word(body);
  const originalHash = F.digest(originalBytes);

  const positiveCases = [
    {
      key: 'alta-first-1',
      prompt: 'Cambia solo la primera aparición de «alta» por «media».',
      expectedParagraph: 'Prioridad media con alerta alta en el turno.',
      expectedRunRegex: /<w:b\/><\/w:rPr><w:t[^>]*>media<\/w:t>[\s\S]*<w:i\/><\/w:rPr><w:t[^>]*>alta<\/w:t>/,
    },
    {
      key: 'alta-first-2',
      prompt: 'Cambia la primera aparición de «alta» por «media».',
      expectedParagraph: 'Prioridad media con alerta alta en el turno.',
      expectedRunRegex: /<w:b\/><\/w:rPr><w:t[^>]*>media<\/w:t>[\s\S]*<w:i\/><\/w:rPr><w:t[^>]*>alta<\/w:t>/,
    },
    {
      key: 'alta-first-3',
      prompt: 'Cambia «alta» por «media» solo en la primera aparición.',
      expectedParagraph: 'Prioridad media con alerta alta en el turno.',
      expectedRunRegex: /<w:b\/><\/w:rPr><w:t[^>]*>media<\/w:t>[\s\S]*<w:i\/><\/w:rPr><w:t[^>]*>alta<\/w:t>/,
    },
    {
      key: 'alta-second-1',
      prompt: 'Cambia la segunda aparición de «alta» por «media».',
      expectedParagraph: 'Prioridad alta con alerta media en el turno.',
      expectedRunRegex: /<w:b\/><\/w:rPr><w:t[^>]*>alta<\/w:t>[\s\S]*<w:i\/><\/w:rPr><w:t[^>]*>media<\/w:t>/,
    },
    {
      key: 'alta-first-scoped',
      prompt: 'Cambia la primera aparición de «alta» por «media» en el párrafo que contiene «Prioridad».',
      expectedParagraph: 'Prioridad media con alerta alta en el turno.',
      expectedRunRegex: /<w:b\/><\/w:rPr><w:t[^>]*>media<\/w:t>[\s\S]*<w:i\/><\/w:rPr><w:t[^>]*>alta<\/w:t>/,
    },
  ];

  for (const tc of positiveCases) {
    const tcFileId = await h.upload(originalBytes, `Dos_Alta_${tc.key}.docx`);
    const res = await h.edit(tc.prompt, [tcFileId], tc.key, { followLatest: false, attachmentIds: [tcFileId] });
    assert.equal(res.status, 200, `${tc.key} HTTP status`);
    const evs = await frames(res);
    const done = evs.at(-1);
    assert.equal(done.type, 'done', tc.key);
    assert.equal(done.ok, true, `${tc.key} failed: ${done.code} ${done.content}`);
    assert.equal(done.files.length, 1, tc.key);

    const dl = await h.api(done.files[0].downloadUrl);
    assert.equal(dl.status, 200, tc.key);
    const editedBytes = Buffer.from(await dl.arrayBuffer());
    const xml = new PizZip(editedBytes).file('word/document.xml').asText();
    const paragraphs = (xml.match(/<w:p\b[\s\S]*?<\/w:p>/g) || []).map((p) =>
      (p.match(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g) || []).map((t) => t.replace(/<[^>]+>/g, '')).join(''),
    );
    assert.ok(paragraphs.includes(tc.expectedParagraph), `${tc.key}: got ${JSON.stringify(paragraphs)}`);
    assert.ok(paragraphs.includes('Referencia externa: alta.'), `${tc.key}: unrelated paragraph must remain unchanged`);
    assert.match(xml, tc.expectedRunRegex, `${tc.key}: run formatting must survive on edited and sibling occurrences`);
    assert.equal(F.digest(fs.readFileSync(h.filesDb.files.get(tcFileId).path)), originalHash, `${tc.key}: original file must remain untouched`);
  }

  // Negative controls on a fresh unedited upload:
  const negFileId = await h.upload(originalBytes, 'Dos_Alta_Negativos.docx');

  // Negative control 1: ambiguous prompt without occurrence selector must still ask for clarification, never guess.
  const ambRes = await h.edit('Cambia «alta» por «media».', [negFileId], 'alta-ambiguous', { followLatest: false, attachmentIds: [negFileId] });
  assert.equal(ambRes.status, 200);
  const ambDone = (await frames(ambRes)).at(-1);
  assert.equal(ambDone.ok, false);
  assert.equal(ambDone.code, 'DOCX_EDIT_AMBIGUOUS');
  assert.deepEqual(ambDone.files, []);
  assert.equal(F.digest(fs.readFileSync(h.filesDb.files.get(negFileId).path)), originalHash);

  // Negative control 2: unsupported ordinal (`última aparición`) must NOT be guessed locally as first occurrence.
  const lastRes = await h.edit('Cambia la última aparición de «alta» por «media».', [negFileId], 'alta-last-unsupported', {
    followLatest: false,
    attachmentIds: [negFileId],
  });
  assert.equal(lastRes.status, 503);
  assert.equal((await lastRes.json()).error, 'provider_unavailable');
  assert.equal(F.digest(fs.readFileSync(h.filesDb.files.get(negFileId).path)), originalHash);
  assert.deepEqual(previewInputs, Array(positiveCases.length + 1).fill(originalHash));
});
