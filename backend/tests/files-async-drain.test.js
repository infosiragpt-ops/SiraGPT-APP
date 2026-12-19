'use strict';

/**
 * Behavioral tests for bounded async post-upload enrichment draining on
 * `routes/files.js` (`waitForAsyncFileProcessing`) and `wordHttpApp().close()`.
 *
 * Uses purely synthetic DOCX bytes and in-memory Prisma/upload doubles via
 * `wordHttpApp()`. Covers:
 *  1. Normal drain on immediate close right after upload (settled without errors,
 *     quiescent seal on idle, no late unmocked Prisma writes).
 *  2. Failure inside post-upload enrichment settles without hanging close(),
 *     explicitly distinguishing settled tasks (`drained: true`) from error-free
 *     success (`enrichmentWarnings >= 1`, `allSettledWithoutError === false`).
 *  3. Timeout while work is still active fails loud (`ASYNC_FILE_PROCESSING_DRAIN_TIMEOUT`),
 *     defers stub restoration and temp-dir deletion so active work never touches
 *     restored real Prisma or deleted paths, and exposes explicit post-idle finalization.
 *  4. Races and post-response producers: in-flight upload severed by `close()` and
 *     2-file batch `scheduleCrossDocumentAnalysis` must settle before idle is declared.
 *
 * Teardown invariant across all tests: module hooks are restored ONLY after
 * `wordHttpApp` confirms idle (server closed + async file work drained), and
 * teardown failures never silently mask primary test errors.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const F = require('./helpers/synthetic-word');
const { wordHttpApp } = require('./helpers/word-http-app');
const prisma = require('../src/config/database');
const documentIntelligence = require('../src/services/document-intelligence');
const documentIntentAnalyzer = require('../src/services/document-intent-analyzer');
const fileProcessor = require('../src/services/fileProcessor');

async function runWithSafeTeardown(bodyFn, teardownFn) {
  let primaryErr = null;
  try {
    return await bodyFn();
  } catch (err) {
    primaryErr = err;
    throw err;
  } finally {
    try {
      await teardownFn();
    } catch (teardownErr) {
      if (primaryErr) {
        throw new AggregateError(
          [primaryErr, teardownErr],
          `${primaryErr.message}; teardown failed while work remained active: ${teardownErr.message}`,
        );
      }
      throw teardownErr;
    }
  }
}

test('wordHttpApp.close() drains post-upload enrichment before restoring mocks and removing temp dir', async () => {
  const h = await wordHttpApp();
  let closed = false;
  const origAnalyze = documentIntelligence.analyzeFile;

  await runWithSafeTeardown(
    async () => {
      const src = F.word(F.heading('Informe Drain') + F.p(F.run('Contenido sintético.')) + F.last);
      let analyzeStarted = false;
      let analyzeFinished = false;
      let uploadRootPresentAtFinish = false;
      let analyzeUpsertRanMocked = false;

      const origUpsert = prisma.documentAnalysis.upsert;
      prisma.documentAnalysis.upsert = async (...args) => {
        analyzeUpsertRanMocked = true;
        return origUpsert.apply(prisma.documentAnalysis, args);
      };
      documentIntelligence.analyzeFile = async (...args) => {
        analyzeStarted = true;
        await new Promise((r) => setTimeout(r, 80));
        const res = await origAnalyze.apply(documentIntelligence, args);
        uploadRootPresentAtFinish = fs.existsSync(h.root);
        analyzeFinished = true;
        return res;
      };

      const fileId = await h.upload(src, 'Informe_Drain_Normal.docx');
      assert.ok(fileId);
      const closeResult = await h.close();
      closed = true;

      assert.equal(analyzeStarted, true, 'post-upload analyzeFile must start');
      assert.equal(analyzeFinished, true, 'h.close() must wait for post-upload analyzeFile to finish');
      assert.equal(uploadRootPresentAtFinish, true, 'temp root must remain intact until enrichment finishes');
      assert.equal(analyzeUpsertRanMocked, true, 'documentAnalysis.upsert must run against in-memory mock before restore');
      assert.equal(closeResult.drain.drained, true);
      assert.equal(closeResult.drain.sealed, true);
      assert.ok(closeResult.drain.settledTasks >= 1);
      assert.equal(closeResult.drain.failedTasks, 0);
      assert.equal(closeResult.drain.enrichmentWarnings, 0);
      assert.equal(closeResult.drain.allSettledWithoutError, true);
      assert.equal(closeResult.cleanupState.stubsRestored, true);
      assert.equal(closeResult.cleanupState.rootRemoved, true);
      assert.equal(closeResult.cleanupState.workerTainted, false);
      assert.equal(fs.existsSync(h.root), false, 'temp root must be removed after clean drain');
    },
    async () => {
      if (!closed) {
        await h.finalizeDeferredCleanup({ timeoutMs: 5_000, removeRoot: true });
        closed = true;
      }
      // Only restore module hook after idle is confirmed (above did not throw).
      documentIntelligence.analyzeFile = origAnalyze;
    },
  );
});

test('wordHttpApp.close() distinguishes settled vs error-free when post-upload enrichment throws', async () => {
  const h = await wordHttpApp();
  let closed = false;
  const origAnalyze = documentIntelligence.analyzeFile;

  await runWithSafeTeardown(
    async () => {
      let analyzeThrew = false;
      documentIntelligence.analyzeFile = async () => {
        await new Promise((r) => setTimeout(r, 40));
        analyzeThrew = true;
        throw new Error('SIMULATED_ENRICHMENT_FAILURE');
      };
      const src = F.word(F.heading('Informe Error') + F.p(F.run('Fallo sintético en enriquecimiento.')) + F.last);
      const fileId = await h.upload(src, 'Informe_Drain_Error.docx');
      assert.ok(fileId);
      const closeResult = await h.close();
      closed = true;
      assert.equal(analyzeThrew, true, 'failing enrichment task must settle before close() resolves');
      assert.equal(closeResult.drain.drained, true, 'drained means settled, not succeeded');
      assert.ok(closeResult.drain.settledTasks >= 1);
      assert.ok(closeResult.drain.enrichmentWarnings >= 1, 'caught enrichment error must be surfaced in warnings count');
      assert.equal(closeResult.drain.allSettledWithoutError, false, 'settled task with error must NOT report error-free');
      assert.equal(fs.existsSync(h.root), false, 'temp root must be removed once failing task has settled');
    },
    async () => {
      if (!closed) {
        await h.finalizeDeferredCleanup({ timeoutMs: 5_000, removeRoot: true });
        closed = true;
      }
      documentIntelligence.analyzeFile = origAnalyze;
    },
  );
});

test('wordHttpApp.close() on drain timeout preserves stubs and root while active, then allows explicit post-idle finalization', async () => {
  const h = await wordHttpApp();
  let finalized = false;
  const origAnalyze = documentIntelligence.analyzeFile;
  const mockedUpsertRef = prisma.documentAnalysis.upsert;
  let releaseStall;
  const stallGate = new Promise((resolve) => { releaseStall = resolve; });
  let stallEntered;
  const enteredPromise = new Promise((resolve) => { stallEntered = resolve; });
  let stallSettled;
  const stallDone = new Promise((resolve) => { stallSettled = resolve; });

  await runWithSafeTeardown(
    async () => {
      let sawRootAfterTimeout = false;
      let sawMockedPrismaAfterTimeout = false;
      let readAfterTimeoutOk = false;
      let timeoutErr = null;

      documentIntelligence.analyzeFile = async (prismaClient, opts) => {
        stallEntered();
        try {
          await stallGate;
          sawRootAfterTimeout = fs.existsSync(h.root);
          sawMockedPrismaAfterTimeout = prismaClient.documentAnalysis.upsert === mockedUpsertRef;
          fs.readFileSync(opts.fileRecord.path);
          readAfterTimeoutOk = true;
          return await origAnalyze.apply(documentIntelligence, [prismaClient, opts]);
        } finally {
          stallSettled();
        }
      };

      const src = F.word(F.heading('Informe Timeout') + F.p(F.run('Stall sintético controlado.')) + F.last);
      const fileId = await h.upload(src, 'Informe_Drain_Timeout.docx');
      assert.ok(fileId);
      await enteredPromise;

      const rootDir = h.root;
      await assert.rejects(
        () => h.close({ asyncFileDrainTimeoutMs: 120 }),
        (err) => {
          timeoutErr = err;
          return Boolean(
            err
            && err.code === 'ASYNC_FILE_PROCESSING_DRAIN_TIMEOUT'
            && err.drainIncomplete === true
            && err.cleanupDeferred === true
            && err.retainedRoot === rootDir
            && err.cleanupState?.stubsRestored === false
            && err.cleanupState?.rootRemoved === false
            && err.cleanupState?.workerTainted === true
            && typeof err.finalizeAfterDrain === 'function'
            && /Timed out after 120ms/.test(err.message),
          );
        },
        'stalled post-upload enrichment must reject close() loudly without misreporting cleanup',
      );

      // While active, neither temp root nor mocked Prisma may be torn down underneath the task.
      assert.equal(fs.existsSync(rootDir), true, 'temp root evidence must remain intact while task is still active');
      assert.equal(prisma.documentAnalysis.upsert, mockedUpsertRef, 'in-memory Prisma stub must remain active while task runs');

      // Release stalled work: it must still read the file and hit mocked Prisma (zero ENOENT / real Prisma errors).
      releaseStall();
      await stallDone;
      assert.equal(sawRootAfterTimeout, true, 'resumed task must still find temp root intact');
      assert.equal(sawMockedPrismaAfterTimeout, true, 'resumed task must still see mocked Prisma');
      assert.equal(readAfterTimeoutOk, true, 'resumed task must read uploaded file without ENOENT');

      // Explicit post-idle finalization restores stubs and removes temp dir only after drain settles.
      const postClean = await timeoutErr.finalizeAfterDrain({ timeoutMs: 5_000, removeRoot: true });
      finalized = true;
      assert.equal(postClean.cleaned, true);
      assert.equal(postClean.stubsRestored, true);
      assert.equal(postClean.rootRemoved, true);
      assert.equal(fs.existsSync(rootDir), false, 'temp root must be removed after explicit post-idle finalization');
      assert.notEqual(prisma.documentAnalysis.upsert, mockedUpsertRef, 'Prisma stub must be restored after finalization');
    },
    async () => {
      // Never await `stallDone` unconditionally here: if the test failed before
      // `analyzeFile` was entered, `stallDone` would hang forever. Releasing
      // `stallGate` and awaiting bounded `finalizeDeferredCleanup` closes the
      // server and waits for any active task to settle (or fails loud while
      // keeping hooks, stubs, and `root` intact).
      releaseStall();
      if (!finalized) {
        await h.finalizeDeferredCleanup({ timeoutMs: 5_000, removeRoot: true });
        finalized = true;
      }
      documentIntelligence.analyzeFile = origAnalyze;
    },
  );
});

test('wordHttpApp.close() waits for in-flight upload handler and post-response cross-document analysis before declaring idle', async () => {
  // Part A: in-flight upload severed by close() cannot slip a late enrichment past close().
  {
    const h = await wordHttpApp();
    let closed = false;
    const origProcessFile = fileProcessor.processFile;
    const origAnalyze = documentIntelligence.analyzeFile;
    let releaseExtract;
    const extractGate = new Promise((resolve) => { releaseExtract = resolve; });
    let extractEntered;
    const enteredPromise = new Promise((resolve) => { extractEntered = resolve; });
    let uploadPromise = null;
    let closePromise = null;

    await runWithSafeTeardown(
      async () => {
        let closeCompleted = false;
        let enrichmentRanWhileOpen = false;
        let rootExistedDuringEnrichment = false;
        let processFileCalls = 0;
        let lastExtractResult = null;

        fileProcessor.processFile = async (...args) => {
          processFileCalls += 1;
          extractEntered();
          await extractGate;
          const result = await origProcessFile.apply(fileProcessor, args);
          lastExtractResult = result;
          return result;
        };
        documentIntelligence.analyzeFile = async (...args) => {
          enrichmentRanWhileOpen = !closeCompleted;
          rootExistedDuringEnrichment = fs.existsSync(h.root);
          return origAnalyze.apply(documentIntelligence, args);
        };

        const src = F.word(F.heading('Inflight Race') + F.p(F.run('Carrera de subida en curso.')) + F.last);
        uploadPromise = h.upload(src, 'Race_Inflight.docx').catch(() => null);
        await enteredPromise;

        // Start close() while upload handler is still mid-extract, then release extract 40ms later.
        closePromise = h.close({ asyncFileDrainTimeoutMs: 2_000 }).then((res) => {
          closeCompleted = true;
          return res;
        });
        await new Promise((r) => setTimeout(r, 40));
        assert.equal(closeCompleted, false, 'close() must NOT declare idle while upload handler is still mid-extract');
        releaseExtract();

        const closeRes = await closePromise;
        closed = true;
        await uploadPromise;
        assert.equal(closeRes.drain.drained, true);
        assert.equal(processFileCalls, 1, 'bound fileProcessor.processFile must extract cleanly once without triggering reprocessIfNeeded');
        assert.equal(lastExtractResult?.success, true, 'bound extraction must succeed (no EXTRACTION_FAILED)');
        assert.match(String(lastExtractResult?.extractedText || ''), /Carrera de subida en curso/);
        assert.equal(enrichmentRanWhileOpen, true, 'post-extract enrichment enqueued by in-flight upload must finish before close() resolves');
        assert.equal(rootExistedDuringEnrichment, true, 'temp root must stay alive until late-enqueued enrichment finishes');
        assert.equal(fs.existsSync(h.root), false);
      },
      async () => {
        // Release the extract gate, but keep processFile/analyzeFile hooks intact
        // until close/drain confirms idle so the resumed handler never runs against
        // prematurely restored hooks or deleted resources.
        releaseExtract();
        if (!closed) {
          if (closePromise) {
            await closePromise;
          } else {
            await h.finalizeDeferredCleanup({ timeoutMs: 5_000, removeRoot: true });
          }
          closed = true;
        }
        if (uploadPromise) await uploadPromise;
        fileProcessor.processFile = origProcessFile;
        documentIntelligence.analyzeFile = origAnalyze;
      },
    );
  }

  // Part B: 2-file batch upload triggers post-response scheduleCrossDocumentAnalysis (setImmediate);
  // close() must wait for it before restoring mocks and removing temp dir.
  {
    const h = await wordHttpApp();
    let closed = false;
    const origAnalyzeBatch = documentIntentAnalyzer.analyzeBatch;

    await runWithSafeTeardown(
      async () => {
        let batchStarted = false;
        let batchFinishedBeforeClose = false;
        let rootPresentAtBatchEnd = false;
        let closeDone = false;

        documentIntentAnalyzer.analyzeBatch = async (docs) => {
          batchStarted = true;
          await new Promise((r) => setTimeout(r, 90));
          const res = await origAnalyzeBatch.call(documentIntentAnalyzer, docs);
          batchFinishedBeforeClose = !closeDone;
          rootPresentAtBatchEnd = fs.existsSync(h.root);
          return res;
        };

        const longText = 'Contenido sintético suficientemente largo para disparar análisis cruzado en lote. '.repeat(5);
        const b1 = F.word(F.heading('Lote 1') + F.p(F.run(longText)) + F.last);
        const b2 = F.word(F.heading('Lote 2') + F.p(F.run(longText)) + F.last);
        const form = new FormData();
        form.append('files', new Blob([b1], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), 'Lote1.docx');
        form.append('files', new Blob([b2], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), 'Lote2.docx');
        const res = await h.api('/api/files/upload', { method: 'POST', body: form });
        assert.equal(res.status, 200);
        await res.json();

        await h.close({ asyncFileDrainTimeoutMs: 2_000 });
        closeDone = true;
        closed = true;

        assert.equal(batchStarted, true, '2-file batch upload must schedule cross-document analysis');
        assert.equal(batchFinishedBeforeClose, true, 'close() must wait for post-response cross-document analysis');
        assert.equal(rootPresentAtBatchEnd, true, 'temp root must remain intact until cross-document analysis ends');
        assert.equal(fs.existsSync(h.root), false);
      },
      async () => {
        if (!closed) {
          await h.finalizeDeferredCleanup({ timeoutMs: 5_000, removeRoot: true });
          closed = true;
        }
        documentIntentAnalyzer.analyzeBatch = origAnalyzeBatch;
      },
    );
  }
});
