const express = require('express');
const fsSync = require('fs');
const { authenticateToken } = require('../middleware/auth');
const { parsePositiveInt } = require('../services/chat-scope');
const { softDeleteWhere } = require('../utils/prisma-soft-delete');
const { requireScope } = require('../middleware/require-scope');
const upload = require('../middleware/upload');
const receipt = require('../services/upload-receipt');
const fileProcessingStatus = require('../services/file-processing-status');
const mediaTranscription = require('../services/media-transcription-queue');
const mediaTranscriptStore = require('../services/media-transcript-store');
const archiveMediaExpander = require('../services/archive-media-expander');
const clientExtractedMetadata = require('../services/client-extracted-metadata');
const fileProcessor = require('../services/fileProcessor');
const extractionSingleflight = require('../services/file-extraction-singleflight');
const documentRenderer = require('../services/documentRenderer');
const extractFastpath = require('../services/document-extract-fastpath');
const officeImages = require('../services/office-image-extractor');
const { isPersistedPreviewSource } = require('../services/document-pipeline/preview-object-ready');
const documentIntelligence = require('../services/document-intelligence');
const documentContext = require('../services/agents/document-context');
const documentSummarizer = require('../services/document-summarizer');
const anthropicCitations = require('../services/providers/anthropic-citations');
const queryDecomposer = require('../services/rag/query-decomposer');
const deepAsk = require('../services/rag/deep-ask');
const {
  validateUploadPolicy,
  isMediaMime,
  isMediaExtension,
  resolveUploadLimits,
  isDeclaredUploadAllowed,
  detectTransportStream,
} = require('../services/upload-security-policy');
const prisma = require('../config/database');
const rag = require('../services/rag-service');
const ragStore = require('../services/rag-store');
const operationalRag = require('../services/rag/operational-runtime');
const fs = require('fs').promises;
const path = require('path');
const OpenAI = require('openai');
const { keyedClient } = require('../utils/env-keyed-client');
const providerKeyHealth = require('../utils/provider-key-health');
const documentIntentAnalyzer = require('../services/document-intent-analyzer');
const fileIntegrityValidator = require('../services/file-integrity-validator');
const objectStorage = require('../services/object-storage');
const { pipeStreamToResponse } = require('../utils/pipe-stream-to-response');
const { progressStream } = require('../services/upload-progress-sse');
const {
  DOCUMENT_FAMILY_LIMITS,
  MAX_SIMULTANEOUS_DOCUMENTS,
  validateDocumentBatch,
} = require('../config/document-batch-limits');
// Never advertise a batch maxCount larger than multer actually accepts, else
// over-limit uploads fail with LIMIT_FILE_COUNT instead of the route's contract.
const UPLOAD_BATCH_MAX = Math.min(MAX_SIMULTANEOUS_DOCUMENTS, upload.filesLimit || MAX_SIMULTANEOUS_DOCUMENTS);
// GET /processing-status: ids per poll (a batch of 100 recordings + their documents).
const PROCESSING_STATUS_MAX_IDS = 200;
const {
  contentDispositionHeader,
  safeDownloadFilename,
} = require('../middleware/file-response-safety');
const {
  createUploadMediaTokenHandler,
} = require('../middleware/upload-static-access');

const router = express.Router();
const uploadMediaTokenHandler = createUploadMediaTokenHandler();

function renderPdfFilename(originalName) {
  const stem = path.basename(String(originalName || 'document'), path.extname(String(originalName || '')));
  return safeDownloadFilename(`${stem}.pdf`, { fallback: 'document.pdf', extension: '.pdf' });
}

// Lazy/safe enforce-org-rate-limit middleware for file uploads. Mirrors
// the wrapper in routes/ai.js: any failure to load or run the underlying
// middleware degrades to a pass-through so a misconfigured Redis store
// or missing prisma model can never block legitimate uploads. The
// middleware itself is also fail-open; this is defence in depth.
let _enforceOrgRateLimitMw = null;
function enforceOrgRateLimitSafe(req, res, next) {
  try {
    if (!_enforceOrgRateLimitMw) {
      // eslint-disable-next-line global-require
      const { enforceOrgRateLimit } = require('../middleware/enforce-org-rate-limit');
      _enforceOrgRateLimitMw = enforceOrgRateLimit();
    }
    return _enforceOrgRateLimitMw(req, res, next);
  } catch (err) {
    try { console.warn('[files/upload] enforce-org-rate-limit load/run failed:', err && err.message); } catch (_) {}
    return next();
  }
}

// OpenAI client for the CURRENT key. The admin-connections bridge swaps
// OPENAI_API_KEY at runtime; a client built at module load froze the stale
// .env key and every upload logged «OpenAI file upload error: 401» while the
// rest of the app used the valid panel key (2026-09-27). Returns null when no
// key is configured.
const getFilesOpenAI = keyedClient(() => process.env.OPENAI_API_KEY, (apiKey) => new OpenAI({
  apiKey,
  // Bound time-to-first-headers so a hung OpenAI upstream can't stall a
  // summary/cite/decompose/deep-ask handler for the SDK's 10-minute default
  // (×2 retries). 120s is far above any healthy latency for these calls, so it
  // never fires on the happy path; per-call overrides (e.g. the Files-upload
  // create) still win. Mirrors rag-service.js's _embedClientOptions pattern.
  timeout: Number.parseInt(process.env.SIRAGPT_FILES_OPENAI_TIMEOUT_MS || '120000', 10),
  maxRetries: Number.parseInt(process.env.SIRAGPT_FILES_OPENAI_MAX_RETRIES || '2', 10),
}));

// `file-type` v22 is ESM-only; we use a dynamic import wrapped in a
// memoised promise so it loads once per process and works under CJS.
let _fileTypePromise = null;
function loadFileType() {
  if (!_fileTypePromise) _fileTypePromise = import('file-type');
  return _fileTypePromise;
}

function scheduleDefaultRagIndex(userId, fileRecord) {
  const docs = operationalRag.normaliseDocs([fileRecord]);
  if (docs.length === 0) {
    // No document to index; treat the upload as terminal-ready so
    // the file row converges to a non-pending state for the UI to
    // poll. (Images / pure thumbnails land here.)
    trackBackgroundPromise(fileProcessingStatus.setStage(prisma, fileRecord.id, 'ready', { userId }));
    return false;
  }

  // Preview + chat use extractedText immediately. Embeddings wait for
  // the first send (operational-rag.ensureIndexed). The composer chip
  // can leave "Extrayendo texto" without waiting on Voyage/OpenAI.
  if (extractFastpath.shouldSkipRagUntilSend()) {
    console.log('[files] RAG skip-until-send', JSON.stringify({
      event: 'file_rag_skip_until_send',
      file_id: fileRecord.id,
      user_id: userId,
      chars: fileRecord.extractedText ? fileRecord.extractedText.length : 0,
    }));
    trackBackgroundPromise(fileProcessingStatus.setStage(prisma, fileRecord.id, 'ready', { userId }));
    return false;
  }

  scheduleTrackedImmediate(async () => {
    // Mark the entry into the async pipeline so the frontend can
    // distinguish "extraction done, still indexing" from "ready".
    // Guarded: this is the one await outside the try blocks below, so a
    // rejection here would escape the background callback as an
    // unhandledRejection ([FATAL] in the global handler) — log and continue.
    try {
      await fileProcessingStatus.setStage(prisma, fileRecord.id, 'chunking', { userId });
    } catch (stageErr) {
      console.warn('[files] chunking-stage marker failed (non-fatal):', stageErr?.message || stageErr);
    }

    // Retry helper: retries RAG indexing up to RAG_INDEX_MAX_RETRIES (default 3)
    // with exponential backoff. Recoverable failures (network, rate-limit,
    // embedding timeouts) are retried; permanent ones skip to failed stage.
    const maxRetries = Number.parseInt(process.env.RAG_INDEX_MAX_RETRIES || '3', 10);
    const baseDelay = Number.parseInt(process.env.RAG_INDEX_RETRY_BASE_MS || '2000', 10);
    let lastError = null;
    let indexed = false;
    let result = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (attempt > 0) {
        const delay = Math.min(60000, baseDelay * Math.pow(2, attempt - 1)) * (0.5 + Math.random() * 0.5);
        console.warn(`[files] RAG indexing retry ${attempt}/${maxRetries} for file ${fileRecord.id} in ${Math.round(delay)}ms`);
        await new Promise(r => setTimeout(r, delay));
      }
      try {
        await fileProcessingStatus.setStage(prisma, fileRecord.id, 'embedding', { userId });
        result = await operationalRag.ensureIndexed({
          rag,
          userId,
          collection: operationalRag.DEFAULT_COLLECTION,
          docs,
        });
        indexed = true;
        break;
      } catch (err) {
        lastError = err;
        const isRecoverable =
          /rate.?limit|timeout|network|econnrefused|etimedout|5\d\d|429|too many requests/i.test(err?.message || String(err));
        if (!isRecoverable || attempt >= maxRetries) break;
      }
    }

    try {
      if (indexed && result) {
        await fileProcessingStatus.setStage(prisma, fileRecord.id, 'indexing', { userId });
        if (result.indexed && operationalRag.shouldUseGraphBackfill(docs)) {
          const graphSources = (result.ingestedSources && result.ingestedSources.length > 0)
            ? result.ingestedSources
            : docs.map(doc => doc.source);
          operationalRag.scheduleGraphBackfill({
            rag,
            userId,
            collection: operationalRag.DEFAULT_COLLECTION,
            sources: graphSources,
            openai: rag.getOpenAI(),
          });
        }
        await fileProcessingStatus.setStage(prisma, fileRecord.id, 'ready', { userId });

        // Trigger TTL eviction for expired chunks to keep the index clean
        try {
          ragStore.evictExpired(userId, operationalRag.DEFAULT_COLLECTION)
            .then(r => { if (r.removed > 0) console.log(`[files] RAG TTL eviction: removed ${r.removed} expired chunks for user ${userId}`); })
            .catch(() => {});
        } catch (_) { /* best-effort */ }
      } else {
        console.warn('[files] default RAG indexing failed:', lastError?.message || lastError);
        await fileProcessingStatus.setStage(prisma, fileRecord.id, 'failed', {
          userId,
          error: `rag_indexing: ${lastError && lastError.message ? lastError.message : String(lastError)}`,
        });
      }
    } catch (finalErr) {
      console.warn('[files] RAG post-processing failed:', finalErr.message || finalErr);
      await fileProcessingStatus.setStage(prisma, fileRecord.id, 'failed', {
        userId,
        error: `rag_post: ${finalErr && finalErr.message ? finalErr.message : String(finalErr)}`,
      });
    }
  });

  return true;
}

function serializeOcrMeta(result = {}) {
  const ocr = result.ocr || {};
  return {
    ocrStatus: ocr.status || 'skipped',
    ocrConfidence: typeof ocr.confidence === 'number' ? ocr.confidence : null,
    ocrProvider: ocr.provider || null,
  };
}

function serializeAnalysisMeta(analysis = null) {
  if (!analysis) {
    return {
      analysisStatus: 'skipped',
      analysisId: null,
      textCoverage: null,
      pageCount: null,
      sheetCount: null,
      slideCount: null,
      tablesDetected: 0,
    };
  }
  return {
    analysisStatus: analysis.status || 'unknown',
    analysisId: analysis.id || null,
    textCoverage: analysis.textCoverage || null,
    pageCount: analysis.pageCount || null,
    sheetCount: analysis.sheetCount || null,
    slideCount: analysis.slideCount || null,
    tablesDetected: analysis.tableCount || 0,
    analysisSummary: analysis.summary || null,
  };
}

/**
 * Detect a file's true MIME by reading its leading bytes (magic bytes).
 *
 * Why we don't trust `file.mimetype` from multer:
 *   - Browsers often report `application/octet-stream` for clipboard
 *     pastes, drag-from-other-apps, HEIC on Linux, and some ZIP-based
 *     office formats.
 *   - Adversarial uploads can spoof the MIME header (a `.png` rename
 *     of an executable still presents as `image/png` to multer).
 *   - Magic-byte detection is the only reliable source of truth.
 *
 * Returns `{ mime, ext, source }`:
 *   - `source: 'magic-bytes'` — file-type identified the format from
 *     content. Caller MUST hand this to validateUploadPolicy: every
 *     format is accepted, but a KNOWN extension whose bytes say
 *     otherwise (`invoice.pdf` that is really a Windows binary) is
 *     rejected there, and executables / active content are classified so
 *     the static layer serves them as downloads.
 *   - `source: 'fallback'` — file-type returned null. This is normal
 *     for plain-text formats (md / csv / json / xml / txt / html) which
 *     have no magic bytes; trust the multer-reported mime.
 *
 * Never throws — detection failure falls back gracefully.
 */
async function detectMime(filePath, fallbackMime) {
  try {
    const { fileTypeFromFile } = await loadFileType();
    const detected = await fileTypeFromFile(filePath);
    if (detected && detected.mime) {
      return { mime: detected.mime, ext: detected.ext || null, source: 'magic-bytes' };
    }
    // Plain 188-byte MPEG-TS has no file-type signature; without this a real
    // `.ts` recording would be taken for TypeScript source by the policy.
    if (await detectTransportStream(filePath)) {
      return { mime: 'video/mp2t', ext: 'ts', source: 'magic-bytes' };
    }
  } catch (e) {
    console.warn('[files] magic-byte detection failed:', e.message);
  }
  return { mime: fallbackMime, ext: null, source: 'fallback' };
}

async function unlinkQuiet(p) {
  try { await fs.unlink(p); } catch (_) { /* already gone */ }
}

// Bound a slow/best-effort step so a hung upstream (OpenAI Files API, a
// parser stuck on a pathological document, etc.) can never consume the
// whole HTTP response budget. The reverse proxy / GCLB cuts a request at
// ~30s regardless of heartbeats, so an un-bounded external call here would
// surface to the user as a *failed upload* even though the binary is
// already safely on disk. We reject fast and let the caller's existing
// try/catch degrade gracefully (text/thumbnail/OpenAI are all optional).
// The underlying promise may keep running in the background; that's fine —
// we only care that the response path is bounded.
function withTimeout(promise, ms, label) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label || 'operation'} timed out after ${ms}ms`);
      err.code = 'step_timeout';
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

// Per-step timeout budgets. Kept well under the ~30s proxy cut so the
// synchronous upload path always returns a JSON result, even when an
// upstream is degraded. Overridable via env for ops tuning.
const EXTRACT_TIMEOUT_MS = Number.parseInt(process.env.SIRAGPT_EXTRACT_TIMEOUT_MS || '20000', 10);
const ASYNC_EXTRACT_TIMEOUT_MS = Number.parseInt(process.env.SIRAGPT_ASYNC_EXTRACT_TIMEOUT_MS || '900000', 10);
// Audio/video transcription of long recordings (local whisper on CPU) needs
// far more than the 15-minute document budget.
const ASYNC_EXTRACT_MEDIA_TIMEOUT_MS = Number.parseInt(process.env.SIRAGPT_ASYNC_EXTRACT_MEDIA_TIMEOUT_MS || String(12 * 60 * 60 * 1000), 10);
// files.size is a Postgres INTEGER (max 2 147 483 647 bytes). Media may now be
// up to 10 GB; the real byte count lives on disk/R2 and in the upload
// response, the row keeps the largest value the column can hold.
const DB_FILE_SIZE_MAX = 2147483647;
function dbFileSize(size) {
  const n = Math.max(0, Math.floor(Number(size) || 0));
  return Math.min(n, DB_FILE_SIZE_MAX);
}
const THUMBNAIL_TIMEOUT_MS = Number.parseInt(process.env.SIRAGPT_THUMBNAIL_TIMEOUT_MS || '12000', 10);
const OPENAI_FILE_TIMEOUT_MS = Number.parseInt(process.env.SIRAGPT_OPENAI_FILE_TIMEOUT_MS || '15000', 10);
const ANALYZE_TIMEOUT_MS = Number.parseInt(process.env.SIRAGPT_ANALYZE_TIMEOUT_MS || '8000', 10);
const ASYNC_ANALYZE_TIMEOUT_MS = Number.parseInt(process.env.SIRAGPT_ASYNC_ANALYZE_TIMEOUT_MS || '120000', 10);

const OPENAI_FILE_MIMES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

// Upload a document to the OpenAI Files API, bounded by a timeout and with
// SDK retries disabled (retries would multiply the wall-clock cost and risk
// the proxy cut). Returns the OpenAI file id, or null on any failure —
// OpenAI Files is an optional enhancement, never a hard upload dependency.
let openAiFilesRejectWarnedFp = null;
async function uploadToOpenAiFiles(file) {
  if (String(process.env.SIRAGPT_OPENAI_FILES_UPLOAD || '').trim() === '0') return null;
  if (!OPENAI_FILE_MIMES.has(file.mimetype) && !file.mimetype.startsWith('text/')) {
    return null;
  }
  const apiKey = String(process.env.OPENAI_API_KEY || '').trim();
  const client = getFilesOpenAI();
  // No key, or OpenAI already rejected this exact key: skip without a network
  // round-trip. The memo re-arms when an admin saves a new key.
  if (!client || providerKeyHealth.isRejected('openai', apiKey)) return null;
  try {
    const buf = await fs.readFile(file.path);
    const oaFile = await withTimeout(
      client.files.create(
        { file: new File([buf], file.originalname, { type: file.mimetype }), purpose: 'assistants' },
        { timeout: OPENAI_FILE_TIMEOUT_MS, maxRetries: 0 },
      ),
      OPENAI_FILE_TIMEOUT_MS + 2000,
      'OpenAI Files upload',
    );
    return oaFile.id;
  } catch (openaiError) {
    if (providerKeyHealth.isInvalidKeyError(openaiError)) {
      providerKeyHealth.markRejected('openai', apiKey, openaiError);
      const fp = providerKeyHealth.fingerprint(apiKey);
      if (openAiFilesRejectWarnedFp !== fp) {
        openAiFilesRejectWarnedFp = fp;
        console.warn('[files] OpenAI Files deshabilitado: OpenAI rechazó la clave actual (401). Las subidas siguen sin esta mejora opcional; se reintenta al guardar otra clave en Admin → Conexiones.');
      }
      return null;
    }
    console.warn('[files] OpenAI Files upload skipped:', openaiError?.message || openaiError);
    return null;
  }
}

// OpenAI Files is an optional enhancement (only OpenAI models read the file
// id). Never make the user wait for it: run it after the upload settles and
// patch the row when it lands.
function scheduleOpenAiFilesUpload(prismaClient, fileRecordId, file) {
  const work = Promise.resolve()
    .then(() => uploadToOpenAiFiles(file))
    .then(async (openaiFileId) => {
      if (!openaiFileId) return;
      // A concurrent deletion is an ordinary zero-row update. update() would
      // emit Prisma P2025 before catch runs, even though nothing is left to
      // patch. Never recreate a file the user has deleted.
      await prismaClient.file.updateMany({ where: { id: fileRecordId }, data: { openaiFileId } });
    })
    .catch((err) => {
      console.warn('[files] OpenAI Files background upload failed:', err?.message || err);
    });
  // Register synchronously in module scope so every caller (sync and async)
  // is tracked before idle is declared, while keeping this function snippet
  // self-contained for VM-isolated unit tests (files-background-upload.test.js).
  if (typeof trackBackgroundPromise === 'function') {
    trackBackgroundPromise(work);
  }
  return work;
}


// ─── Parallel batch processor ──────────────────────────────────────────────
// Processes files in chunks of MAX_CONCURRENT to avoid overwhelming the
// event loop, DB connection pool, and upstream API rate limits.
const MAX_CONCURRENT = extractFastpath.uploadConcurrency();
const ASYNC_FILE_PROCESSING_CONCURRENCY = extractFastpath.asyncFileProcessingConcurrency();
const asyncFileProcessingQueue = [];
let activeAsyncFileProcessors = 0;
let activeUploadHandlers = 0;
let activeBackgroundTasks = 0;
let asyncWorkEpoch = 0;
let asyncFileProcessingSealed = false;
let asyncTasksSettled = 0;
let asyncTasksFailed = 0;
let asyncEnrichmentWarnings = 0;
let lateEnqueuesBlocked = 0;
const asyncFileProcessingIdleWaiters = new Set();

function isAsyncFileProcessingIdle() {
  return activeUploadHandlers === 0
    && activeAsyncFileProcessors === 0
    && asyncFileProcessingQueue.length === 0
    && activeBackgroundTasks === 0;
}

function getAsyncFileProcessingState() {
  return {
    active: activeAsyncFileProcessors,
    queued: asyncFileProcessingQueue.length,
    activeUploadHandlers,
    backgroundPending: activeBackgroundTasks,
    sealed: asyncFileProcessingSealed,
    settledTasks: asyncTasksSettled,
    failedTasks: asyncTasksFailed,
    enrichmentWarnings: asyncEnrichmentWarnings,
    allSettledWithoutError: isAsyncFileProcessingIdle() && asyncTasksFailed === 0 && asyncEnrichmentWarnings === 0,
    lateEnqueuesBlocked,
  };
}

function notifyAsyncFileProcessingIdle() {
  if (!isAsyncFileProcessingIdle()) return;
  for (const onIdle of Array.from(asyncFileProcessingIdleWaiters)) {
    asyncFileProcessingIdleWaiters.delete(onIdle);
    onIdle();
  }
}

function trackBackgroundPromise(promise) {
  activeBackgroundTasks += 1;
  asyncWorkEpoch += 1;
  Promise.resolve(promise)
    .catch((err) => {
      asyncTasksFailed += 1;
      console.warn('[files] tracked background promise failed:', err?.message || err);
    })
    .finally(() => {
      asyncTasksSettled += 1;
      activeBackgroundTasks = Math.max(0, activeBackgroundTasks - 1);
      notifyAsyncFileProcessingIdle();
    });
  return promise;
}

function scheduleTrackedImmediate(fn) {
  if (asyncFileProcessingSealed) {
    lateEnqueuesBlocked += 1;
    console.warn('[files] blocked late background task after drain seal');
    return false;
  }
  activeBackgroundTasks += 1;
  asyncWorkEpoch += 1;
  setImmediate(async () => {
    try {
      await fn();
    } catch (err) {
      asyncTasksFailed += 1;
      console.warn('[files] tracked background task failed:', err?.message || err);
    } finally {
      asyncTasksSettled += 1;
      activeBackgroundTasks = Math.max(0, activeBackgroundTasks - 1);
      notifyAsyncFileProcessingIdle();
    }
  });
  return true;
}

function drainAsyncFileProcessingQueue() {
  while (activeAsyncFileProcessors < ASYNC_FILE_PROCESSING_CONCURRENCY && asyncFileProcessingQueue.length > 0) {
    const task = asyncFileProcessingQueue.shift();
    activeAsyncFileProcessors += 1;
    Promise.resolve()
      .then(task)
      .catch(err => {
        asyncTasksFailed += 1;
        console.warn('[files] async post-upload processing failed:', err?.message || err);
      })
      .finally(() => {
        asyncTasksSettled += 1;
        activeAsyncFileProcessors = Math.max(0, activeAsyncFileProcessors - 1);
        drainAsyncFileProcessingQueue();
        notifyAsyncFileProcessingIdle();
      });
  }
  notifyAsyncFileProcessingIdle();
}

function enqueueAsyncFileProcessing(task) {
  if (asyncFileProcessingSealed) {
    lateEnqueuesBlocked += 1;
    console.warn('[files] blocked late async file processing task after drain seal');
    return false;
  }
  asyncWorkEpoch += 1;
  asyncFileProcessingQueue.push(task);
  setImmediate(drainAsyncFileProcessingQueue);
  return true;
}

/**
 * Resolve once all in-flight upload handlers, queued/active async file
 * processors, and tracked post-response background tasks have settled and
 * remained quiescent across a `setImmediate` turn, bounded by `timeoutMs`.
 *
 * Important semantics:
 * - The deadline timer is intentionally referenced (NOT `.unref()`ed) while
 *   waiting so a subprocess with no other referenced handles cannot exit
 *   silently before the timeout rejects. It is always cleared on idle.
 * - "Settled" (`drained: true`) means tasks finished without hanging, NOT
 *   necessarily that every task succeeded without errors (`failedTasks`,
 *   `enrichmentWarnings`, `allSettledWithoutError`).
 * - On timeout, rejects with `ASYNC_FILE_PROCESSING_DRAIN_TIMEOUT` and
 *   `drainIncomplete: true`; pending tasks may still be running.
 */
function waitForAsyncFileProcessing(timeoutOrOptions = 5_000) {
  const opts = (timeoutOrOptions && typeof timeoutOrOptions === 'object')
    ? timeoutOrOptions
    : { timeoutMs: timeoutOrOptions };
  const limitMs = Math.max(1, Number(opts.timeoutMs) || 5_000);
  const sealOnIdle = opts.sealOnIdle === true;

  return new Promise((resolve, reject) => {
    let done = false;
    let timer = null;
    let quiesceHandle = null;

    const cleanup = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (quiesceHandle) { clearImmediate(quiesceHandle); quiesceHandle = null; }
      asyncFileProcessingIdleWaiters.delete(scheduleQuiesceCheck);
    };

    const scheduleQuiesceCheck = () => {
      if (done || quiesceHandle || !isAsyncFileProcessingIdle()) return;
      const epochAtZero = asyncWorkEpoch;
      quiesceHandle = setImmediate(() => {
        quiesceHandle = null;
        if (done) return;
        if (isAsyncFileProcessingIdle() && asyncWorkEpoch === epochAtZero) {
          done = true;
          cleanup();
          if (sealOnIdle) asyncFileProcessingSealed = true;
          resolve({ drained: true, ...getAsyncFileProcessingState() });
          return;
        }
        // New work arrived during the quiescence tick: keep waiting within the same deadline.
        if (isAsyncFileProcessingIdle()) {
          scheduleQuiesceCheck();
        } else {
          asyncFileProcessingIdleWaiters.add(scheduleQuiesceCheck);
        }
      });
    };

    timer = setTimeout(() => {
      if (done) return;
      done = true;
      cleanup();
      const state = getAsyncFileProcessingState();
      const err = new Error(
        `Timed out after ${limitMs}ms waiting for async file processing to drain `
        + `(active=${state.active}, queued=${state.queued}, uploadHandlers=${state.activeUploadHandlers}, background=${state.backgroundPending})`,
      );
      err.code = 'ASYNC_FILE_PROCESSING_DRAIN_TIMEOUT';
      err.drainIncomplete = true;
      Object.assign(err, state);
      reject(err);
    }, limitMs);

    if (isAsyncFileProcessingIdle()) {
      scheduleQuiesceCheck();
    } else {
      asyncFileProcessingIdleWaiters.add(scheduleQuiesceCheck);
    }
  });
}

function extractProcessOptions() {
  return {
    deferOfficeImageOcr: extractFastpath.shouldDeferOfficeImageOcr(),
  };
}

function ragIndexLabel(queued) {
  if (queued) return 'queued';
  if (extractFastpath.shouldSkipRagUntilSend()) return 'deferred';
  return 'skipped';
}

async function warmLibreOfficePreview(file, fileRecord) {
  const sourcePath = file?.path;
  if (!sourcePath || !fileRecord?.id) return;
  if (!documentRenderer.isConvertible(file.mimetype || fileRecord.mimeType, file.originalname || fileRecord.originalName)) {
    return;
  }
  try {
    const out = await documentRenderer.renderToPdf({
      id: fileRecord.id,
      path: sourcePath,
      mimeType: file.mimetype || fileRecord.mimeType,
      originalName: file.originalname || fileRecord.originalName,
    });
    console.log('[files] preview cache warm', JSON.stringify({
      event: 'file_preview_cache_warm',
      file_id: fileRecord.id,
      fromCache: Boolean(out?.fromCache),
      engine: out?.engine || null,
    }));
  } catch (err) {
    console.warn('[files] preview cache warm failed:', err?.message || err);
  }
}

function schedulePostExtractEnrichment({
  file,
  userId,
  prismaClient,
  fileRecord,
  result,
  thumbnailPath,
  analyzeTimeoutMs,
}) {
  // Start PDF preview warm-up immediately in parallel instead of waiting
  // behind slow embedded-image OCR so clicking the document chip is instant.
  const warmPreviewPromise = warmLibreOfficePreview(file, fileRecord);
  enqueueAsyncFileProcessing(async () => {
    try {
      fileRecord = await appendDeferredOfficeImageOcr(file.path, fileRecord, prismaClient);
      await warmPreviewPromise;
      try {
        await withTimeout(
          documentIntelligence.analyzeFile(prismaClient, { userId, fileRecord, extractionResult: result, force: true }),
          analyzeTimeoutMs,
          `document analysis (${file.originalname})`,
        );
      } catch (analysisError) {
        asyncEnrichmentWarnings += 1;
        console.warn('[files] document analysis failed:', analysisError.message || analysisError);
      }
      if (file.archiveParent) {
        // The analysis above rewrites DocumentAnalysis.metadata: keep the
        // link of a photo extracted from a ZIP to its archive.
        await archiveMediaExpander.stampArchiveParent(prismaClient, {
          fileId: fileRecord.id, userId, archiveParent: file.archiveParent, mimeType: file.mimetype,
        });
      }
      // Before the archive leaves the local disk for R2.
      await expandArchiveMembers({ file, userId, prismaClient, fileRecord });
      try {
        const { ref: storedRef } = await persistUploadBinary({ file, userId, thumbnailPath });
        if (storedRef && storedRef !== file.path) {
          await prismaClient.file.update({ where: { id: fileRecord.id }, data: { path: storedRef } });
        }
      } catch (offloadErr) {
        asyncEnrichmentWarnings += 1;
        console.warn('[files] R2 offload step failed:', offloadErr?.message || offloadErr);
      }
    } catch (err) {
      asyncEnrichmentWarnings += 1;
      console.warn('[files] post-extract enrichment failed:', err?.message || err);
    }
  });
}

// ZIP uploads (WhatsApp «Exportar chat», a folder of class recordings): their
// audio, video and photos become child files of the same user, queued like
// any upload (media → durable transcription queue, images → this async
// pipeline with OCR) and linked through DocumentAnalysis.metadata.archiveParent.
// Bounded and best-effort: a failure never touches the archive itself.
async function expandArchiveMembers({ file, userId, prismaClient, fileRecord }) {
  if (!archiveMediaExpander.isArchiveCandidate({ originalName: file.originalname, mimeType: file.mimetype })) return null;
  try {
    return await archiveMediaExpander.expandArchiveMedia({
      prisma: prismaClient,
      userId,
      parent: { id: fileRecord.id, originalName: file.originalname, mimeType: file.mimetype, path: file.path },
      userDir: upload.resolveUserUploadDir(userId),
      detectMime: (childPath, fallbackMime) => detectMime(childPath, fallbackMime),
      schedule: (child, row) => scheduleFileAfterFastUpload(child, userId, prismaClient, row),
    });
  } catch (err) {
    console.warn('[files] archive media expansion failed:', err?.code || err?.message || 'error');
    return null;
  }
}

async function appendDeferredOfficeImageOcr(filePath, fileRecord, prismaClient) {
  if (!extractFastpath.shouldDeferOfficeImageOcr()) return fileRecord;
  if (!filePath) return fileRecord;
  try {
    const allowVision = extractFastpath.shouldAllowOfficeImageVision(fileRecord.extractedText);
    if (!allowVision) {
      console.log('[files] office vision skipped', JSON.stringify({
        event: 'file_office_vision_skipped',
        file_id: fileRecord.id,
        chars: fileRecord.extractedText ? fileRecord.extractedText.length : 0,
        minText: extractFastpath.officeVisionMinText(),
      }));
    }
    const appendix = await officeImages.extractImageAppendix(filePath, { allowVision });
    if (!appendix) return fileRecord;
    const next = `${fileRecord.extractedText || ''}\n\n${appendix}`;
    return prismaClient.file.update({
      where: { id: fileRecord.id },
      data: { extractedText: next },
    });
  } catch (err) {
    console.warn('[files] deferred office image OCR failed:', err?.message || err);
    return fileRecord;
  }
}

/**
 * Process files in parallel batches. Each batch goes through:
 * DB record → validate → extract → thumbnail → OpenAI Files → RAG schedule.
 * Returns results in the same order as the input files array.
 * Controlled concurrency prevents overloading event loop and API rate limits.
 */
async function processFilesInParallel(files, userId, prismaClient) {
  activeUploadHandlers += 1;
  asyncWorkEpoch += 1;
  try {
    const results = new Array(files.length).fill(null);

  for (let i = 0; i < files.length; i += MAX_CONCURRENT) {
    const batch = files.slice(i, i + MAX_CONCURRENT);
    const batchPromises = batch.map(async (file) => {
      let fileRecord = null;
      try {
        fileRecord = await prismaClient.file.create({
          data: {
            userId,
            filename: file.filename,
            originalName: file.originalname,
            mimeType: file.mimetype,
            size: dbFileSize(file.size),
            path: file.path,
            extractedText: null,
            openaiFileId: null,
            processingStage: 'uploaded',
            processingStageAt: new Date(),
          },
        });
      } catch (createError) {
        console.error('[files] could not create File row:', createError.message || createError);
        await unlinkQuiet(file.path);
        return {
          name: file.originalname, size: file.size, type: file.mimetype,
          success: false, error: 'No se pudo registrar el archivo en la base de datos.',
          code: 'db_create_failed',
        };
      }

      try {
        // ── Validate (magic bytes) ──
        await fileProcessingStatus.setStage(prismaClient, fileRecord.id, 'validating', { userId });
        const detection = await detectMime(file.path, file.mimetype);
        const policy = validateUploadPolicy({
          originalName: file.originalname,
          declaredMime: file.mimetype,
          detectedMime: detection.mime,
          detectionSource: detection.source,
          size: file.size,
        });
        if (!policy.ok) {
          console.warn(`[files] rejected ${file.originalname}: declared=${file.mimetype} real=${detection.mime || 'unknown'} reason=${policy.code}`);
          await fileProcessingStatus.setStage(prismaClient, fileRecord.id, 'failed', { userId, error: `${policy.code}: ${policy.message}` });
          await unlinkQuiet(file.path);
          return { id: fileRecord.id, name: file.originalname, size: file.size, type: file.mimetype, success: false, error: policy.message, code: policy.code, detectedMime: detection.mime || null, detectedExtension: detection.ext || null };
        }
        if (policy.mimeType && policy.mimeType !== file.mimetype) {
          file.mimetype = policy.mimeType;
        }

        // ── File integrity validation ──
        // Quick structural checks to catch corrupted/truncated files
        // before we invest time in expensive extraction.
        let integrity = { valid: true, warnings: [], issues: [] };
        try {
          integrity = await fileIntegrityValidator.validateFile(file.path, file.mimetype, file.size);
          if (!integrity.valid && integrity.issues.some(iss => iss.code === 'empty_file')) {
            await fileProcessingStatus.setStage(prismaClient, fileRecord.id, 'failed', { userId, error: 'empty_file: El archivo esta vacio (0 bytes).' });
            await unlinkQuiet(file.path);
            return { id: fileRecord.id, name: file.originalname, size: file.size, type: file.mimetype, success: false, error: 'El archivo esta vacio.', code: 'empty_file' };
          }
          if (integrity.issues.length > 0) {
            console.warn(`[files] integrity warnings for ${file.originalname}:`, integrity.issues.map(i => i.message).join('; '));
          }
        } catch (integrityErr) {
          // Best-effort: still continue to extraction, but surface that the
          // integrity step (empty-file rejection + warnings) was skipped.
          console.warn(`[files] integrity validation step failed (best-effort), continuing for ${file.originalname}:`, integrityErr && integrityErr.message || integrityErr);
        }

        // ── Extract text (BEST-EFFORT) ──
        // A parser failure must NEVER fail the upload. The binary is already
        // stored and usable (preview/download + OpenAI Files API), so a docx/
        // pdf/etc. that trips the extractor still uploads successfully — it
        // just lands with no locally-extracted text. This is the core of the
        // "any document uploads without failure" guarantee.
        await fileProcessingStatus.setStage(prismaClient, fileRecord.id, 'extracting', { userId });

        // Run extraction, thumbnail, and the OpenAI Files upload CONCURRENTLY.
        // They're independent (all read only the on-disk binary), so racing
        // them keeps the worst-case wall-clock at max(step), not the sum —
        // critical because the reverse proxy cuts the response at ~30s. Each
        // is individually bounded and degrades to a safe default on failure,
        // so a slow/down upstream never fails the upload.
        const extractStarted = Date.now();
        const [result, thumbnailPath] = await Promise.all([
          withTimeout(extractionSingleflight.runExtractionOnce(fileRecord.id, () => fileProcessor.processFile(file, extractProcessOptions())), EXTRACT_TIMEOUT_MS, `text extraction (${file.originalname})`)
            .catch((extractErr) => {
              console.warn(`[files] text extraction failed for ${file.originalname} — upload still succeeds:`, extractErr?.message || extractErr);
              return { success: false, extractedText: '', error: `extraction_degraded: ${extractErr?.message || extractErr}` };
            }),
          withTimeout(fileProcessor.generateThumbnail(file.path, file.mimetype), THUMBNAIL_TIMEOUT_MS, `thumbnail (${file.originalname})`)
            .catch((thumbErr) => {
              console.warn(`[files] thumbnail generation failed for ${file.originalname}:`, thumbErr?.message || thumbErr);
              return null;
            }),
        ]);
        // Filled in the background (scheduleOpenAiFilesUpload) — never awaited.
        const openaiFileId = null;

        // Persist text immediately so chat/preview can use it. RAG embeddings
        // are skip-until-send by default — they no longer block the chip.
        fileRecord = await prismaClient.file.update({
          where: { id: fileRecord.id },
          data: { mimeType: file.mimetype, extractedText: result.extractedText },
        });
        scheduleOpenAiFilesUpload(prismaClient, fileRecord.id, file);
        await fileProcessingStatus.setStage(prismaClient, fileRecord.id, 'extracting', {
          userId,
          durationMs: result?.timings?.totalMs || (Date.now() - extractStarted),
        });

        const ragQueued = scheduleDefaultRagIndex(userId, fileRecord);
        const ocrMeta = serializeOcrMeta(result);
        schedulePostExtractEnrichment({
          file,
          userId,
          prismaClient,
          fileRecord,
          result,
          thumbnailPath,
          analyzeTimeoutMs: ANALYZE_TIMEOUT_MS,
        });
        const analysis = null;

        // The upload itself succeeded (binary stored + record updated), so we
        // always report success. A degraded extraction is surfaced as a soft
        // `extractionWarning`, not a hard `error`, so the attachment stays
        // usable instead of being shown as a failed upload.
        const extractionDegraded = result.success === false;
        return { id: fileRecord.id, name: file.originalname, size: file.size, type: file.mimetype, url: `/uploads/${userId}/${file.filename}`, thumbnailUrl: thumbnailPath ? `/uploads/${userId}/${path.basename(thumbnailPath)}` : null, extractedText: fileRecord.extractedText || result.extractedText, ...ocrMeta, ...serializeAnalysisMeta(analysis), openaiFileId, ragIndexed: ragIndexLabel(ragQueued), extractMs: result?.timings?.totalMs || null, success: true, error: null, extractionWarning: extractionDegraded ? (result.error || 'extraction_degraded') : null };
      } catch (error) {
        console.error('File processing error:', error);
        if (fileRecord?.id) { await fileProcessingStatus.setStage(prismaClient, fileRecord.id, 'failed', { userId, error: `processing: ${error?.message || error}` }); }
        return { id: fileRecord?.id, name: file.originalname, size: file.size, type: file.mimetype, success: false, ocrStatus: 'failed', ocrConfidence: 0, ocrProvider: null, error: error.message };
      }
    });
    const batchResults = await Promise.all(batchPromises);
    for (let j = 0; j < batchResults.length; j++) results[i + j] = batchResults[j];
  }
  return results;
  } finally {
    activeUploadHandlers = Math.max(0, activeUploadHandlers - 1);
    notifyAsyncFileProcessingIdle();
  }
}

// Move an uploaded binary (and optional thumbnail) off the VM into R2 so
// nothing durable lives on local disk. The R2 key MIRRORS the public
// "/uploads/<userId>/<filename>" path, so the response URL stays the same and
// is served by the R2 fallback middleware. Returns the storage ref to persist
// in File.path. When R2 is disabled (dev) this is a no-op and returns the local
// path, preserving legacy local-disk behaviour. Best-effort: on any R2 error we
// fall back to the local path so an upload never fails because of offload.
async function persistUploadBinary({ file, userId, thumbnailPath }) {
  if (!objectStorage.enabled()) return { ref: file.path, thumbRef: thumbnailPath || null };
  let ref = file.path;
  let thumbRef = thumbnailPath || null;
  try {
    const up = await objectStorage.persistLocalFile({
      localPath: file.path,
      key: objectStorage.uploadKey(userId, file.filename),
      contentType: file.mimetype,
    });
    ref = up.ref;
  } catch (err) {
    console.warn(`[files] R2 offload failed for ${file.originalname}, keeping local: ${err?.message || err}`);
    return { ref: file.path, thumbRef };
  }
  if (thumbnailPath) {
    try {
      const th = await objectStorage.persistLocalFile({
        localPath: thumbnailPath,
        key: objectStorage.uploadKey(userId, path.basename(thumbnailPath)),
        contentType: 'image/jpeg',
      });
      thumbRef = th.ref;
    } catch (err) {
      console.warn(`[files] R2 thumbnail offload failed: ${err?.message || err}`);
    }
  }
  return { ref, thumbRef };
}

function isAsyncUploadRequest(req) {
  const value = req.body && req.body.asyncProcessing;
  return value === true || /^(1|true|yes)$/i.test(String(value || ''));
}

function uploadResponseForFile(file, fileRecord, extra = {}) {
  return {
    id: fileRecord.id,
    name: file.originalname,
    originalName: file.originalname,
    filename: file.filename,
    size: file.size,
    type: file.mimetype,
    mimeType: file.mimetype,
    url: `/uploads/${fileRecord.userId}/${file.filename}`,
    thumbnailUrl: null,
    extractedText: null,
    processingStage: extra.processingStage || 'extracting',
    status: extra.status || 'uploaded',
    ragIndexed: extra.ragIndexed || 'pending',
    success: true,
    error: null,
  };
}

async function processFileAfterFastUpload(file, userId, prismaClient, fileRecord) {
  try {
    let integrity = { valid: true, warnings: [], issues: [] };
    try {
      integrity = await fileIntegrityValidator.validateFile(file.path, file.mimetype, file.size);
      if (!integrity.valid && integrity.issues.some(iss => iss.code === 'empty_file')) {
        await fileProcessingStatus.setStage(prismaClient, fileRecord.id, 'failed', { userId, error: 'empty_file: El archivo esta vacio (0 bytes).' });
        await unlinkQuiet(file.path);
        return;
      }
      if (integrity.issues.length > 0) {
        console.warn(`[files] integrity warnings for ${file.originalname}:`, integrity.issues.map(i => i.message).join('; '));
      }
    } catch (integrityErr) {
      // Best-effort (async/fast-upload path): continue to extraction, but
      // surface that the integrity step was skipped.
      console.warn(`[files] async integrity validation step failed (best-effort), continuing for ${file.originalname}:`, integrityErr && integrityErr.message || integrityErr);
    }

    await fileProcessingStatus.setStage(prismaClient, fileRecord.id, 'extracting', { userId });
    // Best-effort extraction: a parser failure must not flip the file to
    // "failed" — it stays uploaded and usable (preview + OpenAI Files API),
    // just without locally-extracted text.
    let result;
    const extractStarted = Date.now();
    try {
      const extractBudgetMs = /^(audio|video)\//i.test(String(file.mimetype || '')) ? ASYNC_EXTRACT_MEDIA_TIMEOUT_MS : ASYNC_EXTRACT_TIMEOUT_MS;
      // Shared with any chat turn that needs this file's text meanwhile, so
      // the same bytes are never extracted twice in parallel.
      result = await withTimeout(extractionSingleflight.runExtractionOnce(fileRecord.id, () => fileProcessor.processFile(file, extractProcessOptions())), extractBudgetMs, `async text extraction (${file.originalname})`);
    } catch (extractErr) {
      console.warn(`[files] async text extraction failed for ${file.originalname} — file stays usable:`, extractErr?.message || extractErr);
      result = { success: false, extractedText: '', error: `extraction_degraded: ${extractErr?.message || extractErr}` };
    }
    let thumbnailPath = null;
    try {
      thumbnailPath = await withTimeout(fileProcessor.generateThumbnail(file.path, file.mimetype), THUMBNAIL_TIMEOUT_MS, `thumbnail (${file.originalname})`);
    } catch (thumbErr) {
      console.warn(`[files] async thumbnail generation failed for ${file.originalname}:`, thumbErr?.message || thumbErr);
    }

    fileRecord = await prismaClient.file.update({
      where: { id: fileRecord.id },
      data: { mimeType: file.mimetype, extractedText: result.extractedText },
    });
    // Optional OpenAI Files id: patched in the background, never delays «ready».
    scheduleOpenAiFilesUpload(prismaClient, fileRecord.id, file);
    await fileProcessingStatus.setStage(prismaClient, fileRecord.id, 'extracting', {
      userId,
      durationMs: result?.timings?.totalMs || (Date.now() - extractStarted),
    });

    scheduleDefaultRagIndex(userId, fileRecord);
    schedulePostExtractEnrichment({
      file,
      userId,
      prismaClient,
      fileRecord,
      result,
      thumbnailPath,
      analyzeTimeoutMs: ASYNC_ANALYZE_TIMEOUT_MS,
    });

    if (thumbnailPath) {
      // Thumbnail is stored on disk for later consumers; no extra DB field exists
      // on File, so the immediate upload response remains the source of truth.
    }
  } catch (error) {
    console.error('File processing error:', error);
    if (fileRecord?.id) {
      await fileProcessingStatus.setStage(prismaClient, fileRecord.id, 'failed', { userId, error: `processing: ${error?.message || error}` });
    }
  }
}

function scheduleFileAfterFastUpload(file, userId, prismaClient, fileRecord) {
  if (mediaTranscription.isMediaFile(fileRecord)) {
    // The File row is already durable. Never delete its binary if Redis is
    // temporarily unavailable: the media worker reconciles pending rows.
    trackBackgroundPromise(
      mediaTranscription.enqueueMediaTranscription({ fileId: fileRecord.id, userId })
        .catch(() => console.warn('[files] media queued for reconciliation', fileRecord.id)),
    );
    return;
  }
  // Start LibreOffice PDF preview warm-up immediately upon fast-upload
  // completion (in parallel with text extraction); in-flight dedup inside
  // documentRenderer guarantees a click on /:id/render joins this exact job.
  if (documentRenderer.isConvertible(file?.mimetype || fileRecord?.mimeType, file?.originalname || fileRecord?.originalName)) {
    trackBackgroundPromise(warmLibreOfficePreview(file, fileRecord));
  }
  enqueueAsyncFileProcessing(() => processFileAfterFastUpload(file, userId, prismaClient, fileRecord));
}

async function checkUploadFile(file) {
  const detection = await detectMime(file.path, file.mimetype);
  const policy = validateUploadPolicy({
    originalName: file.originalname,
    declaredMime: file.mimetype,
    detectedMime: detection.mime,
    detectionSource: detection.source,
    size: file.size,
  });
  return { detection, policy };
}

async function processFilesForAsyncPreview(files, userId, prismaClient, preflight = null) {
  activeUploadHandlers += 1;
  asyncWorkEpoch += 1;
  try {
    const results = new Array(files.length).fill(null);

  for (let i = 0; i < files.length; i += MAX_CONCURRENT) {
    const batch = files.slice(i, i + MAX_CONCURRENT);
    const batchPromises = batch.map(async (file, offset) => {
      const checked = preflight?.[i + offset];
      if (checked && !checked.policy.ok) {
        await unlinkQuiet(file.path);
        return { success: false, code: checked.policy.code };
      }
      const data = {
        ...(checked && { id: checked.id }),
        userId,
        filename: file.filename,
        originalName: file.originalname,
        mimeType: file.mimetype,
        size: dbFileSize(file.size),
        path: file.path,
        extractedText: null,
        openaiFileId: null,
        processingStage: 'uploaded',
        processingStageAt: new Date(),
      };
      let fileRecord;
      try {
        fileRecord = await prismaClient.file.create({ data });
      } catch (createError) {
        if (checked) {
          const result = await receipt.confirmInsert(prismaClient, data);
          if (result.uncertain) {
            if (result.discard) await unlinkQuiet(file.path);
            return { uncertain: result.uncertain };
          }
          fileRecord = result.row;
        } else {
          console.error('[files] could not create File row:', createError.message || createError);
        }
        if (!fileRecord) {
          await unlinkQuiet(file.path);
          return {
            name: file.originalname, size: file.size, type: file.mimetype,
            success: false, error: 'No se pudo registrar el archivo en la base de datos.',
            code: 'db_create_failed',
          };
        }
      }

      try {
        await fileProcessingStatus.setStage(prismaClient, fileRecord.id, 'validating', { userId });
        const { detection, policy } = checked || await checkUploadFile(file);
        if (!policy.ok) {
          console.warn(`[files] rejected ${file.originalname}: declared=${file.mimetype} real=${detection.mime || 'unknown'} reason=${policy.code}`);
          await fileProcessingStatus.setStage(prismaClient, fileRecord.id, 'failed', { userId, error: `${policy.code}: ${policy.message}` });
          await unlinkQuiet(file.path);
          return { id: fileRecord.id, name: file.originalname, size: file.size, type: file.mimetype, mimeType: file.mimetype, success: false, error: policy.message, code: policy.code, detectedMime: detection.mime || null, detectedExtension: detection.ext || null };
        }
        if (policy.mimeType && policy.mimeType !== file.mimetype) {
          file.mimetype = policy.mimeType;
          fileRecord = await prismaClient.file.update({
            where: { id: fileRecord.id },
            data: { mimeType: file.mimetype },
          });
        }

        if (file.clientExtracted && typeof file.clientExtracted === 'object') {
          // Best-effort: the transcript deliverables name the source video,
          // and the admin can tell an extracted audio from an original upload.
          await archiveMediaExpander.mergeAnalysisMetadata(prismaClient, {
            fileId: fileRecord.id, userId, patch: { clientExtracted: file.clientExtracted }, mimeType: file.mimetype,
          });
        }
        await fileProcessingStatus.setStage(prismaClient, fileRecord.id, mediaTranscription.isMediaFile(fileRecord) ? 'uploaded' : 'extracting', { userId });
        scheduleFileAfterFastUpload(file, userId, prismaClient, fileRecord);
        return uploadResponseForFile(file, fileRecord, {
          processingStage: mediaTranscription.isMediaFile(fileRecord) ? 'uploaded' : 'extracting',
        });
      } catch (error) {
        if (!preflight) console.error('Fast upload validation error:', error);
        if (fileRecord?.id) {
          await fileProcessingStatus.setStage(prismaClient, fileRecord.id, 'failed', { userId, error: `processing: ${error?.message || error}` });
        }
        await unlinkQuiet(file.path);
        return { id: fileRecord?.id, name: file.originalname, size: file.size, type: file.mimetype, mimeType: file.mimetype, success: false, error: error.message };
      }
    });
    const batchResults = await Promise.all(batchPromises);
    for (let j = 0; j < batchResults.length; j++) results[i + j] = batchResults[j];
  }

  return results;
  } finally {
    activeUploadHandlers = Math.max(0, activeUploadHandlers - 1);
    notifyAsyncFileProcessingIdle();
  }
}

function scheduleCrossDocumentAnalysisWhenReady(fileIds, userId) {
  const ids = Array.from(new Set((fileIds || []).map(String).filter(Boolean))).slice(0, MAX_SIMULTANEOUS_DOCUMENTS);
  if (ids.length < 2) return;

  scheduleTrackedImmediate(async () => {
    const deadline = Date.now() + Number.parseInt(process.env.SIRAGPT_BATCH_CONTEXT_WAIT_MS || '60000', 10);
    let records = [];
    while (Date.now() < deadline) {
      records = await prisma.file.findMany({
        where: { id: { in: ids }, userId },
        select: { id: true, originalName: true, extractedText: true, mimeType: true, size: true },
      }).catch(() => []);
      if (records.filter(r => r.extractedText && r.extractedText.length > 200).length >= 2) break;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    const readyFiles = records
      .filter(r => r.extractedText && r.extractedText.length > 200)
      .map(r => ({
        id: r.id,
        name: r.originalName,
        extractedText: r.extractedText,
        type: r.mimeType,
        mimeType: r.mimeType,
        size: r.size,
        success: true,
      }));
    if (readyFiles.length >= 2) {
      await scheduleCrossDocumentAnalysis(readyFiles, userId).catch(err =>
        console.warn('[files] async cross-document analysis error:', err.message || err)
      );
    }
  });
}

// Upload files — parallel batch processing
router.post('/media-token', authenticateToken, uploadMediaTokenHandler);

// ─── Chunked uploads (large audio/video) ──────────────────────────────
// The production edge (Cloudflare proxy) rejects single request bodies over
// 100 MB. Big media is split by the composer into ≤64 MB chunks that the
// backend reassembles on disk (services/chunked-upload-store), then the file
// enters the SAME async pipeline as a multipart upload (validation → text
// extraction / transcription → RAG), returning the same response shape.
// Resumable: GET /upload/chunked/:id says which chunks already landed, and a
// repeated complete returns the same File row (the meta keeps its id).
const { withUploadVerificationPulse } = require('../middleware/upload-verification-pulse');
const chunkedUploads = require('../services/chunked-upload-store');
const CHUNK_BODY_LIMIT = chunkedUploads.MAX_CHUNK_BYTES + 64 * 1024;

// One process-wide sweeper over every <UPLOAD_DIR>/<user>/.parts: closed tabs
// and abandoned uploads must not keep gigabytes on disk until that same user
// happens to start another chunked upload. Unref'd; off under tests.
if (process.env.NODE_ENV !== 'test') {
  chunkedUploads.startChunkedUploadSweeper({ rootDir: upload.uploadDir });
}

// ZIP expansions a restart interrupted (archiveExpansion.state 'running'):
// a pass a little after boot (and one more once the run this restart cut is
// past the module's default minAgeMs, which leaves a live run of another
// process alone), with the same detector and scheduler as an upload.
// Unref'd, fire-and-forget, one summary line per pass; each parent is
// claimed atomically, so several processes never expand it twice.
// SIRAGPT_ARCHIVE_MEDIA_RESUME=0 turns it off; off under NODE_ENV=test.
archiveMediaExpander.startArchiveExpansionResume({
  prisma,
  resolveUserDir: (userId) => upload.resolveUserUploadDir(userId),
  detectMime: (childPath, fallbackMime) => detectMime(childPath, fallbackMime),
  schedule: (child, row) => scheduleResumedArchiveChild(child, row),
});

// A repaired media child (its row existed, its file did not) may still have
// the failed job the media reconciler made while the file was missing: only
// a retry queues that row again. Everything else is scheduled like an upload.
function scheduleResumedArchiveChild(child, row) {
  if (child && child.repaired && mediaTranscription.isMediaFile(row)) {
    trackBackgroundPromise(
      mediaTranscription.enqueueMediaTranscription({ fileId: row.id, userId: row.userId, retry: true })
        .catch(() => console.warn('[files] media queued for reconciliation', row.id)),
    );
    return;
  }
  scheduleFileAfterFastUpload(child, row.userId, prisma, row);
}

function chunkedUploadCap(mimeType, originalName) {
  const limits = resolveUploadLimits();
  const ext = String(originalName || '').split('.').pop();
  const media = isMediaMime(mimeType) || isMediaExtension(ext);
  return media ? limits.mediaFileSize : limits.fileSize;
}

function sendChunkedError(res, err) {
  if (err && err.name === 'ChunkedUploadError') {
    return res.status(err.status || 400).json({ error: err.message, code: err.code });
  }
  const mapped = chunkedUploads.mapStorageError(err);
  if (mapped && mapped.name === 'ChunkedUploadError') {
    console.warn('[files] chunked upload: disk full —', err && err.code);
    return res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
  }
  console.error('[files] chunked upload failed:', err && err.message ? err.message : err);
  return res.status(500).json({ error: 'No se pudo completar la subida por trozos.', code: 'chunked_upload_failed' });
}

router.post('/upload/chunked/init', authenticateToken, requireScope('files:write'), enforceOrgRateLimitSafe, async (req, res) => {
  try {
    const { name, size, mimeType, chunkSize } = req.body || {};
    // The browser may have extracted this audio from a larger video
    // (lib/media/client-audio-extract): the validated source metadata travels
    // with the session and lands in DocumentAnalysis.metadata.clientExtracted.
    const clientExtracted = clientExtractedMetadata.parseClientExtracted(req.body?.clientExtracted);
    const originalName = upload.fixLatin1Filename(String(name || '').trim());
    if (!originalName) return res.status(400).json({ error: 'Falta el nombre del archivo.', code: 'bad_name' });
    const declared = { originalname: originalName, mimetype: String(mimeType || '').toLowerCase() || 'application/octet-stream' };
    if (!isDeclaredUploadAllowed(declared)) {
      return res.status(415).json({ error: `Tipo no permitido: ${declared.mimetype}`, code: 'unsupported_type' });
    }
    const userDir = upload.resolveUserUploadDir(req.user.id);
    if (!userDir) return res.status(400).json({ error: 'Propietario de la subida inválido.', code: 'bad_owner' });
    await fs.mkdir(userDir, { recursive: true });
    chunkedUploads.sweepStaleChunkedUploads(userDir).catch(() => {});
    const session = await chunkedUploads.initChunkedUpload({
      userDir,
      name: originalName,
      size: Number(size),
      mimeType: declared.mimetype,
      chunkSize,
      maxBytes: chunkedUploadCap(declared.mimetype, originalName),
      // 507 up front when the disk cannot hold size × 1.1, instead of an
      // ENOSPC at chunk N of a multi-gigabyte lecture.
      checkFreeSpace: true,
      clientExtracted,
    });
    return res.status(201).json({ ...session, maxChunkBytes: chunkedUploads.MAX_CHUNK_BYTES });
  } catch (err) {
    return sendChunkedError(res, err);
  }
});

// Verified recovery never contacts object storage. A stale local copy cannot
// establish the contents of a row that has moved, been removed or changed.
function recoveryVerification(req, res) {
  let completedRow;
  return {
    get completedRow() { return completedRow; },
    closed: () => req.aborted || res.destroyed,
    checkCompleted: async file => {
      const row = await prisma.file.findFirst({
        where: softDeleteWhere({ id: file.id, userId: req.user.id }),
        select: { id: true, userId: true, path: true, filename: true, size: true, mimeType: true, processingStage: true },
      });
      if (!row || row.id !== file.id || row.userId !== req.user.id) {
        throw new chunkedUploads.ChunkedUploadError(404, 'upload_not_found', 'El archivo de esta subida ya no está disponible.');
      }
      if (row.path !== file.path || row.filename !== file.filename || row.size !== dbFileSize(file.size)) return false;
      completedRow = row;
      return true;
    },
  };
}

// Resume support: which chunks the server already has. Owner-scoped by
// construction — the session is looked up in the caller's own upload dir, so
// another user's id is a plain 404.
router.get('/upload/chunked/:uploadId', authenticateToken, requireScope('files:write'), async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const userDir = upload.resolveUserUploadDir(req.user.id);
    if (!userDir) return res.status(400).json({ error: 'Propietario de la subida inválido.', code: 'bad_owner' });
    if (req.query.verifyContent !== undefined && req.query.verifyContent !== '1') {
      return res.status(400).json({ code: 'bad_content_proof', error: 'Solicitud de verificación inválida.' });
    }
    const session = { userDir, uploadId: req.params.uploadId };
    const status = req.query.verifyContent === '1'
      ? await withUploadVerificationPulse(res, () => chunkedUploads.getChunkedUploadStatus({
        ...session, verification: recoveryVerification(req, res),
      }))
      : await chunkedUploads.getChunkedUploadStatus(session);
    return res.json({ ...status, maxChunkBytes: chunkedUploads.MAX_CHUNK_BYTES });
  } catch (err) {
    return sendChunkedError(res, err);
  }
});

router.put('/upload/chunked/:uploadId/:index', authenticateToken, requireScope('files:write'), express.raw({ type: () => true, limit: CHUNK_BODY_LIMIT }), async (req, res) => {
  try {
    const userDir = upload.resolveUserUploadDir(req.user.id);
    if (!userDir) return res.status(400).json({ error: 'Propietario de la subida inválido.', code: 'bad_owner' });
    const result = await chunkedUploads.writeChunk({
      userDir,
      uploadId: req.params.uploadId,
      index: req.params.index,
      part: req.query.part,
      buffer: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
    });
    return res.json(result);
  } catch (err) {
    return sendChunkedError(res, err);
  }
});

router.delete('/upload/chunked/:uploadId', authenticateToken, requireScope('files:write'), async (req, res) => {
  try {
    const userDir = upload.resolveUserUploadDir(req.user.id);
    if (!userDir) return res.status(400).json({ error: 'Propietario de la subida inválido.', code: 'bad_owner' });
    await chunkedUploads.abortChunkedUpload({ userDir, uploadId: req.params.uploadId });
    return res.json({ ok: true });
  } catch (err) {
    return sendChunkedError(res, err);
  }
});

router.post('/upload/chunked/:uploadId/complete', authenticateToken, requireScope('files:write'), enforceOrgRateLimitSafe, async (req, res) => {
  return completeUpload(req, res, false);
});

// A distinct path is intentional: a server predating this protocol must
// never mistake a verification request for a normal completion.
router.post('/upload/chunked/:uploadId/complete-verified', authenticateToken, requireScope('files:write'), enforceOrgRateLimitSafe, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  return withUploadVerificationPulse(res, () => completeUpload(req, res, true));
});

async function completeUpload(req, res, verified) {
  try {
    const userDir = upload.resolveUserUploadDir(req.user.id);
    if (!userDir) return res.status(400).json({ error: 'Propietario de la subida inválido.', code: 'bad_owner' });
    const verification = verified ? recoveryVerification(req, res) : null;
    if (verification) verification.expectedSha256 = req.body?.expectedSha256;
    let rejectedBatch = null;
    let processedFiles = null;
    // The File row is created INSIDE the upload's lock (finalize), and its id
    // is kept with the session: a doubled or retried complete — the first
    // response lost to the network — answers the same row instead of a 404
    // that made the client upload gigabytes again.
    const file = await chunkedUploads.completeChunkedUpload({
      userDir,
      uploadId: req.params.uploadId,
      finalize: async (assembled) => {
        const batchPolicy = validateDocumentBatch([assembled]);
        if (!batchPolicy.ok) {
          await unlinkQuiet(assembled.path);
          rejectedBatch = batchPolicy;
          return { fileId: null };
        }
        // Same async pipeline as POST /upload with asyncProcessing=1: the row is
        // created now, extraction/transcription runs after this response and the
        // composer polls /processing-status until `ready`.
        processedFiles = await processFilesForAsyncPreview([assembled], req.user.id, prisma);
        const first = processedFiles && processedFiles[0];
        return { fileId: first && first.success !== false && typeof first.id === 'string' ? first.id : null };
      },
      verification,
    });

    if (rejectedBatch) return res.status(413).json({ error: rejectedBatch.message, code: rejectedBatch.code });
    if (file.replayed) {
      const row = verification ? verification.completedRow : file.completedFileId
        ? await prisma.file.findFirst({
          where: softDeleteWhere({ id: file.completedFileId, userId: req.user.id }),
          select: { id: true, userId: true, mimeType: true, processingStage: true },
        })
        : null;
      if (!row) {
        return res.status(404).json({ error: 'El archivo de esta subida ya no está disponible. Vuelve a adjuntarlo.', code: 'upload_not_found' });
      }
      const replayFile = { ...file, mimetype: row.mimeType || file.mimetype };
      return res.json({
        files: [uploadResponseForFile(replayFile, row, { processingStage: row.processingStage || 'uploaded' })],
        chunked: true,
        replayed: true,
        ...(file.contentVerified && { contentVerified: true }),
      });
    }
    if (file.contentVerified && file.completedFileId) {
      return res.json({ files: processedFiles, chunked: true, contentVerified: true });
    }
    return res.json({ files: processedFiles, chunked: true });
  } catch (err) {
    return sendChunkedError(res, err);
  }
}

function discardUpload(req) {
  return Promise.all((req.files || []).map(file => unlinkQuiet(file.path)));
}

// Multer already wrote these temporary files before the organization check.
// Keep that check on every POST, including repeats, and clean refused uploads.
async function checkUploadRate(req, res, next) {
  let admitted = false;
  try {
    await enforceOrgRateLimitSafe(req, res, () => { admitted = true; next(); });
  } catch (err) { next(err); } finally {
    if (!admitted) await discardUpload(req);
  }
}

async function sendReceipt(res, target, state) {
  const result = state.status === 'ready'
    ? await receipt.recover(prisma, target, state, uploadResponseForFile, dbFileSize)
    : state;
  const receiptStatus = result.status;
  if (receiptStatus !== 'ready') {
    if (receiptStatus === 'pending') res.set('Retry-After', '1');
    const status = result.code || ({ pending: 202, missing: 404, conflict: 409, unavailable: 503 })[receiptStatus];
    return res.status(status).json({ receiptStatus });
  }
  const { files } = result;
  const ok = files.filter(file => file.success).length;
  return res.json({
    receiptStatus, files,
    message: ok === files.length ? 'Files processed successfully' : ok + ' of ' + files.length + ' files processed',
    batch: { asyncProcessing: true, total: files.length, maxDocuments: MAX_SIMULTANEOUS_DOCUMENTS, familyLimits: DOCUMENT_FAMILY_LIMITS },
  });
}

function privateReceipt(_req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
}

router.get('/upload/receipt', privateReceipt, authenticateToken, requireScope('files:write'), async (req, res) => {
  if (req.method !== 'GET') return res.sendStatus(405);
  try {
    const target = receipt.scope(req, upload.resolveUserUploadDir(req.user.id));
    if (target.status) return await sendReceipt(res, target, target);
    if (!await receipt.hasChat(prisma, target)) return await sendReceipt(res, target, { status: 'missing' });
    return await sendReceipt(res, target, await receipt.inspect(target));
  } catch {
    return res.status(503).json({ receiptStatus: 'unavailable' });
  }
});

router.post('/upload', authenticateToken, requireScope('files:write'), upload.array('files', UPLOAD_BATCH_MAX), checkUploadRate, async (req, res) => {
  const optedIn = req.body?.uploadReceipt !== undefined;
  if (optedIn) res.set('Cache-Control', 'no-store');
  let processing = false;
  try {
    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ error: 'No files uploaded' });
    }

    const batchPolicy = validateDocumentBatch(req.files);
    if (!batchPolicy.ok) {
      await Promise.all((req.files || []).map(file => unlinkQuiet(file.path)));
      return res.status(413).json({
        error: batchPolicy.message,
        code: batchPolicy.code,
        total: batchPolicy.total,
        maxDocuments: batchPolicy.maxDocuments,
        counts: batchPolicy.counts,
        familyLimits: batchPolicy.familyLimits,
      });
    }

    // Audio extracted in the browser from a larger source: the composer sends
    // one entry per file, aligned with the `files` parts (an older tab sends
    // a map by file name).
    const extracted = clientExtractedMetadata.parseClientExtractedField(req.body?.clientExtracted);
    if (extracted.byIndex) {
      req.files.forEach((file, index) => {
        const meta = extracted.byIndex[index];
        if (meta) file.clientExtracted = meta;
      });
    } else if (extracted.byName.size > 0) {
      for (const file of req.files) {
        const meta = extracted.byName.get(file.originalname) || extracted.byName.get(upload.fixLatin1Filename(String(file.originalname || '')));
        if (meta) file.clientExtracted = meta;
      }
    }

    const asyncProcessing = isAsyncUploadRequest(req) || req.files.some(file => mediaTranscription.isMediaFile({
      mimeType: file.mimetype, originalName: file.originalname,
    }));
    let target;
    let reservation;
    let preflight;
    if (optedIn) {
      target = receipt.scope(req, upload.resolveUserUploadDir(req.user.id));
      const reject = async state => {
        await discardUpload(req);
        return sendReceipt(res, target, state);
      };
      if (target.status) return await reject(target);
      if (!await receipt.hasChat(prisma, target)) return await reject({ status: 'missing' });
      const hash = await receipt.fingerprint(req.files, req.body.sourceChannel);
      // Check all positions before publishing the claim or scheduling any work.
      preflight = [];
      for (const [index, file] of req.files.entries()) {
        preflight.push({ id: receipt.fileId(target, index), ...await checkUploadFile(file) });
      }
      if (!await receipt.hasChat(prisma, target)) return await reject({ status: 'missing' });
      reservation = await receipt.admit(prisma, target, hash, req.files.length);
      if (reservation.status !== 'claimed') return await reject(reservation);
    }

    processing = true;
    const processedFiles = asyncProcessing
      ? await processFilesForAsyncPreview(req.files, req.user.id, prisma, preflight)
      : await processFilesInParallel(req.files, req.user.id, prisma);

    // ── Cross-document context for batch uploads ──
    // When multiple files are uploaded together, build a cross-document
    // context that correlates content. This helps the chat infer intent.
    if (asyncProcessing) {
      scheduleCrossDocumentAnalysisWhenReady(
        // Audio analysis belongs to the requested chat task and its selected
        // model, not the opportunistic first-two-documents upload summary.
        processedFiles.filter(f => f.success && f.id && !mediaTranscription.isMediaFile({
          ...f, mimeType: f.mimeType || f.type, originalName: f.originalName || f.name,
        })).map(f => f.id),
        req.user.id,
      );
    } else {
      const successFiles = processedFiles.filter(f => f.success && f.id && f.extractedText && f.extractedText.length > 200);
      if (successFiles.length >= 2) {
        scheduleCrossDocumentAnalysis(processedFiles, req.user.id).catch(err =>
          console.warn('[files] cross-document analysis error:', err.message || err)
        );
      }
    }

    if (reservation) return await sendReceipt(res, target, await receipt.finish(reservation, processedFiles));
    const ok = processedFiles.filter(f => f.success).length;
    res.json({
      message: ok === req.files.length
        ? 'Files processed successfully'
        : `${ok} of ${req.files.length} files processed`,
      files: processedFiles,
      batch: {
        asyncProcessing,
        total: req.files.length,
        maxDocuments: MAX_SIMULTANEOUS_DOCUMENTS,
        counts: batchPolicy.counts,
        familyLimits: DOCUMENT_FAMILY_LIMITS,
      },
    });
  } catch (error) {
    if (optedIn) {
      if (!processing) await discardUpload(req);
      return res.status(503).json({ receiptStatus: 'unavailable' });
    }
    console.error('Upload error:', error);
    res.status(500).json({ error: 'File upload failed' });
  }
});

/**
 * Schedule async cross-document analysis using the document-intent-analyzer.
 * Correlates content across uploaded files, infers user intent, and stores
 * structured analysis for the chat to reference later.
 */
function scheduleCrossDocumentAnalysis(processedFiles, userId) {
  if (asyncFileProcessingSealed) {
    lateEnqueuesBlocked += 1;
    console.warn('[files] blocked late cross-document analysis after drain seal');
    return Promise.resolve();
  }
  activeBackgroundTasks += 1;
  asyncWorkEpoch += 1;
  return new Promise(resolve => {
    setImmediate(async () => {
      try {
        const fileIds = processedFiles.filter(f => f.success && f.id && f.extractedText?.length > 200).map(f => f.id);
        if (fileIds.length < 2) { return; }

        const records = await prisma.file.findMany({
          where: { id: { in: fileIds }, userId },
          select: { id: true, originalName: true, extractedText: true, mimeType: true, size: true },
        });

        if (records.length < 2) { return; }

        // Convert to the format document-intent-analyzer expects
        const docs = records.map(r => ({
          id: r.id,
          name: r.originalName,
          text: r.extractedText || '',
          mimeType: r.mimeType,
          size: r.size,
        }));

        // Run intent analysis on the batch (heuristic-only, no LLM)
        const intentResult = await documentIntentAnalyzer.analyzeBatch(docs);

        // Also store a lightweight preview map for quick chat reference
        // (keyed by userId + latest)
        if (!global.__siraBatchContext) global.__siraBatchContext = new Map();
        const batchKey = 'batch:' + userId + ':' + Date.now();
        global.__siraBatchContext.set(batchKey, {
          userId,
          createdAt: new Date().toISOString(),
          fileCount: records.length,
          primaryIntent: intentResult.primaryIntent,
          crossDocSummary: intentResult.crossDocSummary,
          totalChars: docs.reduce((s, d) => s + d.text.length, 0),
          files: records.map(r => ({
            id: r.id, name: r.originalName, type: r.mimeType,
            size: r.size,
            chars: (r.extractedText || '').length,
            preview: (r.extractedText || '').slice(0, 2000),
          })),
        });

        // Cap store at 20 entries
        if (global.__siraBatchContext.size > 20) {
          const keys = [...global.__siraBatchContext.keys()];
          keys.slice(0, keys.length - 20).forEach(k => global.__siraBatchContext.delete(k));
        }

        console.log('[files] intent analysis for ' + records.length + ' files: ' +
          intentResult.primaryIntent + ' (batchId=' + intentResult.batchId + ')');
      } catch (err) {
        asyncEnrichmentWarnings += 1;
        console.warn('[files] cross-document analysis failed:', err.message || err);
      } finally {
        asyncTasksSettled += 1;
        activeBackgroundTasks = Math.max(0, activeBackgroundTasks - 1);
        notifyAsyncFileProcessingIdle();
        resolve();
      }
    });
  });
}

/**
 * GET /api/files/:id/processing-status
 *
 * Lightweight polling endpoint the chat UI hits while an attachment
 * is in flight. Returns the current stage of the file's processing
 * state machine, plus the timestamp of the last transition and the
 * failure reason when stage='failed'. The frontend uses this to:
 *   - swap the chip badge from "Procesando" → "Listo"
 *   - show "Error: <reason>" inline instead of a silent spinner
 *   - stop polling once isTerminal=true
 *
 * Authorisation: a user can only read status for their own files.
 */
router.get('/processing-status', authenticateToken, async (req, res) => {
  const ids = [...new Set(String(req.query.ids || '').split(',').filter(Boolean))];
  // 200: a batch of 100 recordings plus its images and documents in one poll.
  if (!ids.length || ids.length > PROCESSING_STATUS_MAX_IDS || ids.some(id => id.length > 160)) {
    return res.status(400).json({ error: `Consulta entre 1 y ${PROCESSING_STATUS_MAX_IDS} archivos.` });
  }
  try {
    const files = await prisma.file.findMany({
      where: softDeleteWhere({ userId: req.user.id, id: { in: ids } }),
      select: { id: true, originalName: true, mimeType: true, processingStage: true,
        processingError: true, processingStageAt: true },
    });
    // Long recordings report live progress (segments done, %, ETA) from the
    // durable media job so the chip never sits on a bare "Transcribiendo…".
    const pendingMedia = files.filter(file => ['uploaded', 'validating', 'extracting'].includes(file.processingStage)
      && mediaTranscription.isMediaFile(file)).map(file => file.id);
    const progress = pendingMedia.length && typeof mediaTranscription.readMediaProgress === 'function'
      ? await Promise.resolve(mediaTranscription.readMediaProgress({ fileIds: pendingMedia, userId: req.user.id })).catch(() => ({})) || {}
      : {};
    return res.json({ files: files.map(file => (progress[file.id] ? { ...file, processingProgress: progress[file.id] } : file)) });
  } catch {
    return res.status(503).json({ error: 'No se pudo consultar el progreso. Reintenta en unos segundos.' });
  }
});

router.post('/:id/retry-processing', authenticateToken, requireScope('files:write'), async (req, res) => {
  try {
    const file = await prisma.file.findFirst({ where: softDeleteWhere({ id: req.params.id, userId: req.user.id }) });
    if (!file) return res.status(404).json({ error: 'Archivo no disponible.' });
    if (!mediaTranscription.isMediaFile(file)) return res.status(400).json({ error: 'Este reintento es para audio o vídeo.' });
    const result = await mediaTranscription.enqueueMediaTranscription({ fileId: file.id, userId: req.user.id, retry: true });
    return res.status(202).json({ file: { id: file.id, processingStage: result.stage, processingError: null } });
  } catch {
    return res.status(503).json({ error: 'No se pudo programar el reintento. Tus archivos siguen guardados.' });
  }
});

router.get('/:id/processing-status', authenticateToken, async (req, res) => {
  try {
    const status = await fileProcessingStatus.getStatus(prisma, req.params.id);
    if (!status) return res.status(404).json({ error: 'File not found' });
    if (status.userId !== req.user.id) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    return res.json({
      fileId: status.fileId,
      name: status.name,
      mimeType: status.mimeType,
      size: status.size,
      stage: status.stage,
      error: status.error,
      stageAt: status.stageAt,
      isTerminal: status.isTerminal,
      createdAt: status.createdAt,
    });
  } catch (err) {
    console.error('[files] processing-status read failed:', err.message || err);
    return res.status(500).json({ error: 'Failed to read processing status' });
  }
});

/**
 * GET /api/files/progress-stream?fileIds=id1,id2,id3
 *
 * Real-time SSE stream for file processing progress.
 * Clients connect once and receive events as each file moves
 * through the processing pipeline (uploaded → validating →
 * extracting → chunking → embedding → indexing → ready).
 *
 * Events: stage, complete, error, heartbeat, done, timeout
 *
 * Authorization: user can only stream progress for their own files.
 */
router.get('/progress-stream', authenticateToken, async (req, res) => {
  progressStream(req, res);
});

// Get user files
router.get('/', authenticateToken, async (req, res) => {
  try {
    // Clamp pagination: bare parseInt(NaN)/negatives would crash Prisma's
    // take/skip (500 on 400-class input) and an unbounded limit could pull the
    // whole table.
    const page = parsePositiveInt(req.query.page, 1, { min: 1, max: 100000 });
    const limit = parsePositiveInt(req.query.limit, 20, { min: 1, max: 100 });
    const { type } = req.query;
    const skip = (page - 1) * limit;

    const where = softDeleteWhere({
      userId: req.user.id,
      ...(type && { mimeType: { startsWith: type } })
    });

    const [files, total] = await Promise.all([
      prisma.file.findMany({
        where,
        select: {
          id: true,
          filename: true,
          originalName: true,
          mimeType: true,
          size: true,
          createdAt: true
        },
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' }
      }),
      prisma.file.count({ where })
    ]);

    const filesWithUrls = files.map(file => ({
      ...file,
      url: `/uploads/${req.user.id}/${file.filename}`
    }));

    res.json({
      files: filesWithUrls,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Get files error:', error);
    res.status(500).json({ error: 'Failed to fetch files' });
  }
});

// Get structured document analysis
// Edit-history for an uploaded file: every surgical edit records an immutable
// version pointing at the artifact holding the edited bytes. The original
// upload is never mutated, so this is a pure read of the version list.
// A read failure is not an empty history. No artifact is opened here.
router.get('/:id/versions', authenticateToken, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const { history } = require('../services/document-editing/binary-restore');
    const result = await history(prisma, { fileId: req.params.id, userId: req.user.id,
      restoreRequestId: req.query.restoreRequestId });
    if (!result) return res.status(404).json({ error: 'File not found' });
    return res.status(result.status).json(result.body);
  } catch {
    return res.status(500).json({ error: 'No se pudo listar el historial de versiones' });
  }
});

// Restore an immutable prior artifact as a new version. This never overwrites
// the uploaded original and keeps a complete audit trail for undo/redo.
router.post('/:id/versions/:versionId/restore', authenticateToken, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const { restoreFileVersion } = require('../services/document-editing/versioning');
    const result = await restoreFileVersion(prisma, {
      fileId: req.params.id,
      versionId: req.params.versionId,
      userId: req.user.id,
      createdByChatId: req.body?.chatId ?? null,
      requestId: req.body?.requestId,
      expectedVersion: req.body?.expectedVersion,
    });
    if (!result) return res.status(404).json({ error: 'Versión restaurable no encontrada' });
    if (result.status) return res.status(result.status).json(result.body);
    const version = result.restored;
    return res.status(result.reused ? 200 : 201).json({
      ...(result.reused ? { reused: true } : {}),
      sourceVersion: result.source.version,
      version: {
        id: version.id,
        version: version.version,
        filename: version.filename,
        summary: version.summary,
        validationPassed: version.validationPassed,
        createdAt: version.createdAt,
        downloadUrl: `/api/agent/artifact/${version.artifactId}`,
      },
    });
  } catch (error) {
    return res.status(500).json({ error: 'No se pudo restaurar la versión' });
  }
});

// Manual text history stays separate from binary artifact restore. The
// service locks current ownership, inserts the text once and can confirm a
// lost acknowledgement by requestId with a read-only lookup.
const textVersions = require('../services/document-editing/text-versions');
function textVersionHandler(operation, failure) {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const { status, body } = await operation(prisma, {
        userId: req.user.id, fileId: req.params.id, versionId: req.params.versionId,
        body: req.body, requestId: req.query.requestId,
      });
      return res.status(status).json(body);
    } catch {
      // Do not log database errors that may include document text.
      return res.status(500).json({ error: failure });
    }
  };
}

router.post('/:id/edit', authenticateToken,
  textVersionHandler(textVersions.save, 'No se pudo guardar la edición del documento'));
router.get('/:id/text-versions', authenticateToken,
  textVersionHandler(textVersions.list, 'No se pudo listar el historial de texto'));
router.get('/:id/versions/:versionId/content', authenticateToken,
  textVersionHandler(textVersions.read, 'No se pudo leer el contenido de la versión'));

router.get('/:id/analysis', authenticateToken, async (req, res) => {
  try {
    const file = await prisma.file.findFirst({
      where: { id: req.params.id, userId: req.user.id },
      select: { id: true },
    });
    if (!file) return res.status(404).json({ error: 'File not found' });

    let analysis = await documentIntelligence.getAnalysisForFile(prisma, {
      userId: req.user.id,
      fileId: file.id,
    });
    // A `pending` row (a media transcript's pointer) has no chunks yet.
    if (!analysis || analysis.status === 'pending') {
      analysis = await documentIntelligence.analyzeFile(prisma, {
        userId: req.user.id,
        fileId: file.id,
      });
    }
    res.json({ analysis });
  } catch (error) {
    console.error('Get analysis error:', error);
    res.status(500).json({ error: 'Failed to fetch file analysis', detail: error.message });
  }
});

// Force structured document analysis refresh
router.post('/:id/analyze', authenticateToken, async (req, res) => {
  try {
    const analysis = await documentIntelligence.analyzeFile(prisma, {
      userId: req.user.id,
      fileId: req.params.id,
      force: true,
    });
    res.json({ analysis });
  } catch (error) {
    const status = /not found/i.test(error.message) ? 404 : 500;
    console.error('Analyze file error:', error);
    res.status(status).json({ error: 'Failed to analyze file', detail: error.message });
  }
});

// Retrieve grounded evidence chunks for a document
router.get('/:id/evidence', authenticateToken, async (req, res) => {
  try {
    const file = await prisma.file.findFirst({
      where: { id: req.params.id, userId: req.user.id },
      select: { id: true },
    });
    if (!file) return res.status(404).json({ error: 'File not found' });

    let analysis = await documentIntelligence.getAnalysisForFile(prisma, {
      userId: req.user.id,
      fileId: file.id,
    });
    if (!analysis) {
      analysis = await documentIntelligence.analyzeFile(prisma, {
        userId: req.user.id,
        fileId: file.id,
      });
    }

    const result = await documentIntelligence.retrieveEvidence(prisma, {
      userId: req.user.id,
      fileId: file.id,
      query: req.query.query || '',
      // Validate + clamp the untrusted query param (same as the /files list
      // endpoint). A raw string like ?limit=abc → NaN and ?limit=999999999 →
      // an unbounded evidence scan.
      limit: parsePositiveInt(req.query.limit, 8, { min: 1, max: 100 }),
    });
    res.json({
      analysis: result.analysis || analysis,
      evidence: result.evidence,
    });
  } catch (error) {
    console.error('Get evidence error:', error);
    res.status(500).json({ error: 'Failed to fetch document evidence', detail: error.message });
  }
});

// Get normalized tables for a document
router.get('/:id/tables', authenticateToken, async (req, res) => {
  try {
    const file = await prisma.file.findFirst({
      where: { id: req.params.id, userId: req.user.id },
      select: { id: true },
    });
    if (!file) return res.status(404).json({ error: 'File not found' });

    let tables = await documentIntelligence.getTablesForFile(prisma, {
      userId: req.user.id,
      fileId: file.id,
    });
    if (!tables.length) {
      await documentIntelligence.analyzeFile(prisma, {
        userId: req.user.id,
        fileId: file.id,
      });
      tables = await documentIntelligence.getTablesForFile(prisma, {
        userId: req.user.id,
        fileId: file.id,
      });
    }
    res.json({ tables });
  } catch (error) {
    console.error('Get tables error:', error);
    res.status(500).json({ error: 'Failed to fetch document tables', detail: error.message });
  }
});

// Get file details
router.get('/:id', authenticateToken, async (req, res) => {
  try {
    const file = await prisma.file.findFirst({
      where: {
        id: req.params.id,
        userId: req.user.id
      }
    });

    if (!file) {
      return res.status(404).json({ error: 'File not found' });
    }

    res.json({
      ...file,
      url: `/uploads/${req.user.id}/${file.filename}`
    });
  } catch (error) {
    console.error('Get file error:', error);
    res.status(500).json({ error: 'Failed to fetch file' });
  }
});

// Read the exact persisted upload for a local editable copy.
router.get('/:id/original', authenticateToken, requireScope('files:read'),
  require('../services/document-pipeline/original-file').originalFileHandler({ prisma, upload, objectStorage }));

// Convert only a persisted, caller-owned legacy attachment. No user paths,
// raw upload bodies or persistent agent workspaces are accepted here.
router.post('/:id/editable-copy', authenticateToken, requireScope('files:read'), enforceOrgRateLimitSafe,
  require('../services/document-pipeline/original-file').originalFileHandler({ prisma, upload, objectStorage, editableCopy: true }));

// Get file content
router.get('/:id/content', authenticateToken, async (req, res) => {
  try {
    const file = await prisma.file.findFirst({
      where: {
        id: req.params.id,
        userId: req.user.id
      }
    });

    if (!file) {
      return res.status(404).json({ error: 'File not found' });
    }

    // For now, we'll just send back the extracted text.
    // In the future, you might want to read the file from file.path
    // if the content is not stored in the database.
    res.send(file.extractedText || 'No content available.');

  } catch (error) {
    console.error('Get file content error:', error);
    res.status(500).json({ error: 'Failed to fetch file content' });
  }
});

// Render a non-web-native document (PPTX, DOC, RTF, ODP, …) to PDF for
// high-fidelity preview in the unified viewer. Conversion runs through
// the documentRenderer service (LibreOffice or Gotenberg) and the
// resulting PDF is cached on disk by file id, so a second request is a
// pure file read. Auth-protected; returns the PDF inline.
router.get('/:id/preview.data', authenticateToken,
  require('../services/document-pipeline/preview-data-handlers').createFileDataPreviewHandler({ prisma, objectStorage }));

router.get('/:id/render', authenticateToken, async (req, res) => {
  try {
    const target = (req.query.target || 'pdf').toString().toLowerCase();
    if (target !== 'pdf') {
      return res.status(400).json({ error: `Unsupported render target: ${target}` });
    }

    const file = await prisma.file.findFirst({
      where: { id: req.params.id, userId: req.user.id },
    });
    if (!file) return res.status(404).json({ error: 'File not found' });

    const objectExists = await objectStorage.exists(file.path);
    if (!isPersistedPreviewSource({
      id: file.id,
      path: file.path,
      sizeBytes: file.size,
      objectExists,
    })) {
      res.setHeader('Retry-After', '1');
      return res.status(409).json({
        error: 'File object not ready for preview',
        code: 'PREVIEW_OBJECT_NOT_READY',
      });
    }

    const isPdf = file.mimeType === 'application/pdf' || /\.pdf$/i.test(file.originalName || '');
    if (isPdf) {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', contentDispositionHeader('inline', renderPdfFilename(file.originalName)));
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.setHeader('X-Render-Engine', 'native-pdf');
      res.setHeader('X-Render-From-Cache', 'true');
      const { stream } = await objectStorage.readStream(file.path);
      // Release the underlying fd/socket if the client aborts mid-download:
      // stream.pipe does not destroy the source on destination close. On a
      // normal finish, 'close' fires after writableEnded → destroy is skipped.
      res.on('close', () => { if (!res.writableEnded) stream.destroy(); });
      return pipeStreamToResponse(stream, res, 'native-pdf');
    }

    if (!documentRenderer.isConvertible(file.mimeType, file.originalName)) {
      return res.status(415).json({
        error: 'Format not convertible',
        mimeType: file.mimeType,
      });
    }

    let pdfPath;
    // The renderer (LibreOffice/Gotenberg) needs a real filesystem path. When
    // the source binary lives in R2, materialize it to a temp file first and
    // clean it up once conversion is done.
    let materialized = null;
    try {
      materialized = await objectStorage.toLocalTemp(file.path);
      const out = await documentRenderer.renderToPdf({
        id: file.id,
        path: materialized.path,
        mimeType: file.mimeType,
        originalName: file.originalName,
      });
      pdfPath = out.pdfPath;
      res.setHeader('X-Render-Engine', out.engine);
      res.setHeader('X-Render-From-Cache', String(out.fromCache));
    } catch (err) {
      if (err instanceof documentRenderer.RendererUnavailableError) {
        return res.status(503).json({ error: err.message, code: err.code });
      }
      if (err instanceof documentRenderer.RendererUnsupportedError) {
        return res.status(415).json({ error: err.message, code: err.code });
      }
      console.error('[files] render failed:', err);
      return res.status(500).json({ error: 'Render failed', detail: err.message });
    } finally {
      if (materialized) { try { await materialized.cleanup(); } catch { /* best-effort */ } }
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', contentDispositionHeader('inline', renderPdfFilename(file.originalName)));
    res.setHeader('Cache-Control', 'private, max-age=86400');
    const renderedStream = fsSync.createReadStream(pdfPath);
    // Release the fd if the client aborts mid-download (pipe leaves the source
    // open on destination close). No-op on a normal finish (writableEnded).
    res.on('close', () => { if (!res.writableEnded) renderedStream.destroy(); });
    pipeStreamToResponse(renderedStream, res, 'rendered-pdf');
  } catch (error) {
    console.error('Render route error:', error);
    res.status(500).json({ error: 'Failed to render document' });
  }
});

// Delete file
router.delete('/:id', authenticateToken, async (req, res) => {
  try {
    const file = await prisma.file.findFirst({
      where: {
        id: req.params.id,
        userId: req.user.id
      }
    });

    if (!file) {
      return res.status(404).json({ error: 'File not found' });
    }

    // Delete the binary from durable storage (R2 ref or local path).
    try {
      await objectStorage.remove(file.path);
      // Also try to delete thumbnail if it exists
      const thumbnailPath = file.path + '_thumb.jpg';
      try {
        await fs.unlink(thumbnailPath);
      } catch (e) {
        // Ignore thumbnail deletion errors
      }
      // Clear cached PDF render (if any). Best-effort; never blocks.
      const renderedPdf = path.join(process.env.UPLOAD_DIR || 'uploads', '_rendered', `${file.id}.pdf`);
      try { await fs.unlink(renderedPdf); } catch (e) { /* not present */ }
    } catch (error) {
      console.error('File deletion error:', error);
    }

    // Delete from database
    await prisma.file.delete({
      where: { id: req.params.id }
    });
    // The timed transcript of a recording lives beside the uploads, not in
    // the row: it goes with the file. Best-effort; never fails the delete.
    const purged = await mediaTranscriptStore.purgeMediaTranscript(file.id).catch(() => null);
    if (purged?.error) console.warn(`[files] file=${file.id} transcript purge failed code=${purged.error}`);

    res.json({ message: 'File deleted successfully' });
  } catch (error) {
    console.error('Delete file error:', error);
    res.status(500).json({ error: 'Failed to delete file' });
  }
});

// ── Document diagnostics and repair endpoints ────────────────────
// Built on the robust document-context service, these routes let the
// frontend check document health, retry failed analyses, and repair
// stuck pipeline states without a full re-upload.

/**
 * GET /api/files/:id/diagnose
 *
 * Full diagnostic of a file's document analysis pipeline: processing
 * stage, extracted text quality, analysis DB records, chunk/table
 * counts, and a recommended action when something is wrong.
 *
 * Response includes `canRepair` (boolean) and `recommendedAction`
 * (human-readable string) when the file needs attention.
 */
router.get('/:id/diagnose', authenticateToken, async (req, res) => {
  try {
    const result = await documentContext.diagnoseFile(prisma, {
      userId: req.user.id,
      fileId: req.params.id,
    });
    if (!result.ok) {
      const status = result.code === 'file_not_found' ? 404 : 422;
      return res.status(status).json({ error: result.error, code: result.code });
    }
    return res.json({
      file: result.result.diagnostics,
      canRepair: result.result.canRepair,
      recommendedAction: result.result.recommendedAction,
    });
  } catch (err) {
    console.error('[files] diagnose error:', err.message || err);
    return res.status(500).json({ error: 'Failed to diagnose document', detail: err.message });
  }
});

/**
 * POST /api/files/:id/repair
 *
 * Full repair pipeline for a document: re-extracts text (if empty),
 * re-runs document intelligence analysis with retry, and re-indexes
 * in the RAG vector store. Logs every step and returns the new
 * analysis result.
 *
 * Safe to call on healthy documents (no-op on the analysis side;
 * just returns current state).
 */
router.post('/:id/repair', authenticateToken, async (req, res) => {
  try {
    const result = await documentContext.repairDocument(prisma, rag, {
      userId: req.user.id,
      fileId: req.params.id,
    });
    if (!result.ok) {
      const status = result.code === 'file_not_found' ? 404 : 500;
      return res.status(status).json({
        error: result.error,
        code: result.code,
        diagnostics: result.diagnostics || null,
      });
    }
    return res.json({
      message: 'Documento reparado correctamente',
      fileName: result.result.fileName,
      analysis: result.result.analysis,
      previousDiagnostics: result.result.diagnostics,
    });
  } catch (err) {
    console.error('[files] repair error:', err.message || err);
    return res.status(500).json({ error: 'Failed to repair document', detail: err.message });
  }
});

/**
 * GET /api/files/diagnostics/batch
 *
 * Batch diagnostic scan of all the user's files. Returns aggregate
 * summary (healthy / stuck / failed / processing counts) plus a
 * per-file breakdown with stage, error, age, and disk presence.
 *
 * The frontend can use this to show a document health dashboard
 * or automatically prompt the user to repair stale files.
 */
router.get('/diagnostics/batch', authenticateToken, async (req, res) => {
  try {
    const result = await documentContext.batchDiagnose(prisma, req.user.id);
    if (!result.ok) {
      return res.status(500).json({ error: result.error, code: result.code });
    }
    return res.json({
      summary: result.result.summary,
      files: result.result.files,
    });
  } catch (err) {
    console.error('[files] batch diagnostics error:', err.message || err);
    return res.status(500).json({ error: 'Failed to scan documents', detail: err.message });
  }
});

/**
 * GET /api/files/:id/summary — on-demand structured LLM analysis of a
 * single file the caller owns.
 *
 * Pipeline:
 *   1. Verify ownership via the userId from the JWT.
 *   2. Hit the cache in DocumentAnalysis.metadata.llmSummary unless
 *      ?refresh=true.
 *   3. On miss, call summarizeDocumentStructured and persist the
 *      result back into metadata for the next reader.
 *
 * Why on-demand instead of post-upload: most uploaded files are never
 * opened in the analysis view. Running the LLM pass on every upload
 * burns tokens for documents the user never reads. Computing on first
 * request keeps token spend proportional to actual interest.
 *
 * Errors:
 *   404  doc_summarizer_file_not_found     wrong fileId / wrong owner
 *   422  doc_summarizer_empty_text         extraction yielded no text
 *   502  doc_summarizer_llm_failed         upstream OpenAI failure
 *   502  doc_summarizer_invalid_json       model returned non-JSON
 */
router.get('/:id/summary', authenticateToken, async (req, res) => {
  try {
    const refresh = String(req.query?.refresh || '').toLowerCase() === 'true';
    const result = await documentSummarizer.getOrComputeFileSummary({
      prisma,
      openai: getFilesOpenAI(),
      userId: req.user.id,
      fileId: req.params.id,
      refresh,
    });
    return res.json({
      fileId: req.params.id,
      fromCache: result.fromCache,
      summary: result.summary,
    });
  } catch (err) {
    const code = err && err.code ? err.code : 'doc_summarizer_unknown';
    const status = ({
      doc_summarizer_no_prisma: 500,
      doc_summarizer_bad_args: 400,
      doc_summarizer_file_not_found: 404,
      doc_summarizer_empty_text: 422,
      doc_summarizer_no_client: 500,
      doc_summarizer_llm_failed: 502,
      doc_summarizer_invalid_json: 502,
    })[code] || 500;
    if (status >= 500) console.warn('[files] /:id/summary failed:', code, err && err.message);
    return res.status(status).json({ error: err && err.message, code });
  }
});

/**
 * POST /api/files/:id/cite — answer a question against a single file
 * the caller owns, returning the answer with NATIVE Anthropic citations
 * (char_location offsets back into the file's extracted text).
 *
 * Body: { question: string, options?: { model?, maxTokens?, temperature? } }
 *
 * Why a dedicated endpoint vs. the chat path:
 *   The native Citations API gives us verified character offsets that
 *   the existing post-hoc citation-engine.js cannot guarantee. Surfacing
 *   it on its own endpoint lets the frontend render a "doc Q&A" view
 *   with click-to-jump-to-source without changing the broader chat
 *   pipeline. A future commit can wire this into the chat path behind
 *   a feature flag once the UX for inline citation pointers is stable.
 *
 * Errors:
 *   400  anthropic_citations_bad_args / anthropic_citations_empty_question
 *   404  anthropic_citations_file_not_found
 *   422  anthropic_citations_empty_text
 *   500  anthropic_citations_no_prisma
 *   502  anthropic_citations_llm_failed
 *   503  anthropic_citations_disabled (no ANTHROPIC_API_KEY)
 */
router.post('/:id/cite', authenticateToken, async (req, res) => {
  try {
    const { question, options, verify } = req.body || {};
    const opts = options && typeof options === 'object' ? { ...options } : {};
    if (verify) {
      // Opt-in NLI faithfulness verification. The NLI module picks the
      // HuggingFace backend automatically when HUGGINGFACE_API_TOKEN is
      // set in env; otherwise it falls back to LLM-as-judge with our
      // existing OpenAI client. Either way the caller gets
      // citation.verification = { label, score, reason, backend }.
      opts.verify = true;
      opts.nli = { openai: getFilesOpenAI() };
    }
    const out = await anthropicCitations.answerFileQuestionWithCitations({
      prisma,
      userId: req.user.id,
      fileId: req.params.id,
      question,
      options: opts,
    });
    return res.json({
      fileId: out.fileId,
      fileTitle: out.fileTitle,
      answer: out.text,
      citations: out.citations,
      blocks: out.blocks,
      usage: out.usage,
    });
  } catch (err) {
    const code = err && err.code ? err.code : 'anthropic_citations_unknown';
    const status = ({
      anthropic_citations_no_prisma: 500,
      anthropic_citations_bad_args: 400,
      anthropic_citations_empty_question: 400,
      anthropic_citations_no_documents: 400,
      anthropic_citations_file_not_found: 404,
      anthropic_citations_empty_text: 422,
      anthropic_citations_disabled: 503,
      anthropic_citations_llm_failed: 502,
    })[code] || 500;
    if (status >= 500 && status !== 503) console.warn('[files] /:id/cite failed:', code, err && err.message);
    return res.status(status).json({ error: err && err.message, code });
  }
});

/**
 * POST /api/files/:id/decompose-query — split a multi-hop question
 * about THIS file into atomic sub-queries via the query-decomposer.
 *
 * Body: { question: string, options?: { languageHint? } }
 *
 * Why per-file: the frontend's "ask the document" flow already has a
 * fileId in scope, so this stays consistent with the sibling
 * /:id/summary and /:id/cite endpoints. The fileId is also used to
 * verify ownership AND to pass the file's MIME type as a language /
 * domain hint that biases the decomposer toward the right vocabulary
 * (e.g. legal vs financial vs research). The decomposer does NOT
 * read the file body — that's the retrieval step's job, run
 * separately by the frontend per sub-query.
 *
 * Errors:
 *   400  query_decomposer_empty            blank question
 *   404  anthropic_citations_file_not_found wrong fileId / owner
 *                                            (reused for symmetry with /:id/cite)
 *   500  query_decomposer_no_client        server misconfig
 *   502  query_decomposer_llm_failed       OpenAI error
 *   502  query_decomposer_invalid_json     model returned non-JSON
 */
router.post('/:id/decompose-query', authenticateToken, async (req, res) => {
  try {
    const file = await prisma.file.findFirst({
      where: { id: req.params.id, userId: req.user.id },
      select: { id: true, originalName: true, mimeType: true },
    });
    if (!file) {
      return res.status(404).json({
        error: 'file not found or not owned by user',
        code: 'anthropic_citations_file_not_found',
      });
    }

    const { question, options } = req.body || {};
    const out = await queryDecomposer.decomposeQuery({
      openai: getFilesOpenAI(),
      question,
      options: {
        ...(options && typeof options === 'object' ? options : {}),
        languageHint: options?.languageHint || (file.mimeType ? `mime=${file.mimeType}` : ''),
      },
    });
    return res.json({
      fileId: file.id,
      fileTitle: file.originalName || `file-${file.id.slice(0, 8)}`,
      ...out,
    });
  } catch (err) {
    const code = err && err.code ? err.code : 'query_decomposer_unknown';
    const status = ({
      query_decomposer_empty: 400,
      query_decomposer_no_client: 500,
      query_decomposer_llm_failed: 502,
      query_decomposer_invalid_json: 502,
    })[code] || 500;
    if (status >= 500) console.warn('[files] /:id/decompose-query failed:', code, err && err.message);
    return res.status(status).json({ error: err && err.message, code });
  }
});

/**
 * POST /api/files/:id/deep-ask — multi-hop Q&A in one call.
 *
 * Composes:
 *   1. Query decomposer (OpenAI Structured Outputs strict)
 *   2. Anthropic Citations API (verified char_location offsets)
 *   3. (optional) NLI faithfulness verification on every citation
 *
 * Body: { question: string, verify?: boolean, options? }
 *
 * Why a separate endpoint: /:id/cite handles single-shot Q&A; this
 * endpoint handles questions the model should DECOMPOSE first
 * ("compare X and Y", "what does the report say about A and B"). The
 * frontend can route to either based on the question shape or expose
 * both as user-facing modes ("simple ask" vs "deep ask").
 *
 * Errors map to the same codes as /:id/cite plus:
 *   400  deep_ask_bad_args            missing prisma / userId / fileId / question
 *   500  deep_ask_no_openai           server openai client missing
 *   500  deep_ask_no_anthropic_module wiring bug (should be caught in CI)
 */
router.post('/:id/deep-ask', authenticateToken, async (req, res) => {
  try {
    const { question, verify, options } = req.body || {};
    const opts = options && typeof options === 'object' ? { ...options } : {};
    if (verify) opts.verify = true;

    const out = await deepAsk.deepAskFile({
      prisma,
      openai: getFilesOpenAI(),
      anthropicCitations,
      userId: req.user.id,
      fileId: req.params.id,
      question,
      options: opts,
    });

    return res.json({
      fileId: out.fileId,
      fileTitle: out.fileTitle,
      decomposition: out.decomposition,
      answer: out.answer,
      blocks: out.blocks,
      citations: out.citations,
      usage: out.usage,
      ...(out.verification ? { verification: out.verification } : {}),
    });
  } catch (err) {
    const code = err && err.code ? err.code : 'deep_ask_unknown';
    const status = ({
      // deep-ask own codes
      deep_ask_bad_args: 400,
      deep_ask_no_openai: 500,
      deep_ask_no_anthropic_module: 500,
      // bubbled from decomposer
      query_decomposer_empty: 400,
      query_decomposer_no_client: 500,
      query_decomposer_llm_failed: 502,
      query_decomposer_invalid_json: 502,
      // bubbled from citations / file ownership
      anthropic_citations_no_prisma: 500,
      anthropic_citations_bad_args: 400,
      anthropic_citations_empty_question: 400,
      anthropic_citations_no_documents: 400,
      anthropic_citations_file_not_found: 404,
      anthropic_citations_empty_text: 422,
      anthropic_citations_disabled: 503,
      anthropic_citations_llm_failed: 502,
    })[code] || 500;
    if (status >= 500 && status !== 503) console.warn('[files] /:id/deep-ask failed:', code, err && err.message);
    return res.status(status).json({ error: err && err.message, code });
  }
});

router.waitForAsyncFileProcessing = waitForAsyncFileProcessing;
router.getAsyncFileProcessingState = getAsyncFileProcessingState;
module.exports = router;
