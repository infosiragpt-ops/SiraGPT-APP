'use strict';

/**
 * Behavioral tests for bounded async post-upload enrichment draining on
 * `routes/files.js` (`waitForAsyncFileProcessing`) and `wordHttpApp().close()`.
 *
 * Uses purely synthetic DOCX bytes and in-memory Prisma/upload doubles via
 * `wordHttpApp()`. Covers:
 *  1. Normal drain on immediate close right after upload (no late unmocked Prisma writes).
 *  2. Failure inside post-upload enrichment still drains cleanly without hanging close().
 *  3. Timeout when post-upload enrichment exceeds `asyncFileDrainTimeoutMs`: fails loud
 *     with `ASYNC_FILE_PROCESSING_DRAIN_TIMEOUT` while still removing temp dir & restoring state.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const F = require('./helpers/synthetic-word');
const { wordHttpApp } = require('./helpers/word-http-app');
const prisma = require('../src/config/database');
const documentIntelligence = require('../src/services/document-intelligence');

test('wordHttpApp.close() drains post-upload enrichment before restoring mocks and removing temp dir', async () => {
  const h = await wordHttpApp();
  let closed = false;
  try {
    const src = F.word(F.heading('Informe Drain') + F.p(F.run('Contenido sintético.')) + F.last);
    const origAnalyze = documentIntelligence.analyzeFile;
    let analyzeStarted = false;
    let analyzeFinished = false;
    let uploadRootPresentAtFinish = false;
    let analyzeUpsertRanMocked = false;

    const origUpsert = prisma.documentAnalysis.upsert;
    prisma.documentAnalysis.upsert = async (...args) => {
      analyzeUpsertRanMocked = true;
      return origUpsert(...args);
    };
    documentIntelligence.analyzeFile = async (...args) => {
      analyzeStarted = true;
      await new Promise((r) => setTimeout(r, 80));
      const res = await origAnalyze(...args);
      uploadRootPresentAtFinish = fs.existsSync(h.root);
      analyzeFinished = true;
      return res;
    };

    try {
      const fileId = await h.upload(src, 'Informe_Drain_Normal.docx');
      assert.ok(fileId);
      // Immediately close (simulating fast D1 failure right after upload)
      await h.close();
      closed = true;
    } finally {
      documentIntelligence.analyzeFile = origAnalyze;
    }

    assert.equal(analyzeStarted, true, 'post-upload analyzeFile must start');
    assert.equal(analyzeFinished, true, 'h.close() must wait for post-upload analyzeFile to finish');
    assert.equal(uploadRootPresentAtFinish, true, 'temp root must remain intact until enrichment finishes');
    assert.equal(analyzeUpsertRanMocked, true, 'documentAnalysis.upsert must run against in-memory mock before restore');
    assert.equal(fs.existsSync(h.root), false, 'temp root must be removed after drain');
  } finally {
    if (!closed) await h.close().catch(() => {});
  }
});

test('wordHttpApp.close() drains cleanly when post-upload enrichment throws an error', async () => {
  const h = await wordHttpApp();
  let closed = false;
  const origAnalyze = documentIntelligence.analyzeFile;
  let analyzeThrew = false;
  try {
    documentIntelligence.analyzeFile = async () => {
      await new Promise((r) => setTimeout(r, 40));
      analyzeThrew = true;
      throw new Error('SIMULATED_ENRICHMENT_FAILURE');
    };
    const src = F.word(F.heading('Informe Error') + F.p(F.run('Fallo sintético en enriquecimiento.')) + F.last);
    const fileId = await h.upload(src, 'Informe_Drain_Error.docx');
    assert.ok(fileId);
    await h.close();
    closed = true;
    assert.equal(analyzeThrew, true, 'failing enrichment task must settle before close() resolves');
    assert.equal(fs.existsSync(h.root), false, 'temp root must be removed after failed enrichment drains');
  } finally {
    documentIntelligence.analyzeFile = origAnalyze;
    if (!closed) await h.close().catch(() => {});
  }
});

test('wordHttpApp.close() fails loud on async file processing drain timeout while still cleaning local temp dir', async () => {
  const h = await wordHttpApp();
  let closed = false;
  const origAnalyze = documentIntelligence.analyzeFile;
  let releaseStall;
  const stallGate = new Promise((resolve) => { releaseStall = resolve; });
  let stallSettled;
  const stallDone = new Promise((resolve) => { stallSettled = resolve; });

  try {
    documentIntelligence.analyzeFile = async () => {
      try {
        await stallGate;
      } finally {
        stallSettled();
      }
      return null;
    };

    const src = F.word(F.heading('Informe Timeout') + F.p(F.run('Stall sintético controlado.')) + F.last);
    const fileId = await h.upload(src, 'Informe_Drain_Timeout.docx');
    assert.ok(fileId);

    const rootDir = h.root;
    await assert.rejects(
      () => h.close({ asyncFileDrainTimeoutMs: 120 }),
      (err) => err && err.code === 'ASYNC_FILE_PROCESSING_DRAIN_TIMEOUT' && /Timed out after 120ms/.test(err.message),
      'stalled post-upload enrichment must reject close() loudly instead of producing a false PASS',
    );
    closed = true;
    assert.equal(fs.existsSync(rootDir), false, 'finally block in close() must still remove temp root after drain timeout');
  } finally {
    releaseStall();
    await stallDone;
    documentIntelligence.analyzeFile = origAnalyze;
    if (!closed) await h.close().catch(() => {});
  }
});
