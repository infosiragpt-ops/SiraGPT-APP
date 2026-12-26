'use strict';

const crypto = require('crypto');
const prisma = require('../config/database');
const fileProcessingStatus = require('./file-processing-status');
const { calmText } = require('../utils/calm-text');
const documentIntelligence = require('./document-intelligence');
const documentIntentAnalyzer = require('./document-intent-analyzer');
const operationalRag = require('./rag/operational-runtime');
const rag = require('./rag-service');

const MAX_PASTE_LENGTH = Number.parseInt(process.env.SIRAGPT_AUTO_FILE_MAX_PASTE || '2000000', 10);
const MIN_PASTE_LENGTH = Number.parseInt(process.env.SIRAGPT_AUTO_FILE_MIN_PASTE || '200', 10);
const AUTO_FILE_TTL_MS = Number.parseInt(process.env.SIRAGPT_AUTO_FILE_TTL_MS || `${7 * 24 * 60 * 60 * 1000}`, 10);

const CONTENT_TYPE_MAP = {
  json: 'application/json',
  csv:  'text/csv',
  xml:  'application/xml',
  html: 'text/html',
  yaml: 'application/x-yaml',
  md:   'text/markdown',
  txt:  'text/plain',
  sql:  'application/sql',
  log:  'text/plain',
  ts:   'text/typescript',
  js:   'text/javascript',
  py:   'text/x-python',
  r:    'text/x-r',
  sh:   'text/x-shellscript',
};

const STRUCTURED_PATTERNS = [
  { pattern: /^\s*[\[{]/m, format: 'json', mime: 'application/json' },
  { pattern: /^[\w\s]{1,500},[\w\s]{1,500},/m, format: 'csv', mime: 'text/csv' },
  { pattern: /^<\?xml|^<\w+/m, format: 'xml', mime: 'application/xml' },
  { pattern: /^<!DOCTYPE|^<html/mi, format: 'html', mime: 'text/html' },
  { pattern: /^---\s*$/m, format: 'yaml', mime: 'application/x-yaml' },
  { pattern: /^#{1,6}\s+/m, format: 'md', mime: 'text/markdown' },
  { pattern: /^(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\s/im, format: 'sql', mime: 'application/sql' },
  { pattern: /^(import |from |def |class |if __name__)/m, format: 'py', mime: 'text/x-python' },
  { pattern: /^(const |let |var |function |export |import )/m, format: 'js', mime: 'text/javascript' },
  { pattern: /^(interface |type |enum |namespace |export )/m, format: 'ts', mime: 'text/typescript' },
  { pattern: /^#!/m, format: 'sh', mime: 'text/x-shellscript' },
  { pattern: /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/m, format: 'log', mime: 'text/plain' },
];

function detectContentType(content) {
  if (!content || typeof content !== 'string') return { format: 'txt', mime: 'text/plain' };
  const text = calmText(content);
  for (const { pattern, format, mime } of STRUCTURED_PATTERNS) {
    if (pattern.test(text)) return { format, mime };
  }
  return { format: 'txt', mime: 'text/plain' };
}

function generateAutoFileName(content, detected) {
  const hash = crypto.createHash('sha256').update(content).digest('hex').slice(0, 8);
  const ts = Date.now().toString(36);
  return `pasted-${ts}-${hash}.${detected.format}`;
}

function shouldAutoFile(content) {
  if (!content || typeof content !== 'string') return false;
  const trimmed = content.trim();
  if (trimmed.length < MIN_PASTE_LENGTH) return false;
  if (trimmed.length > MAX_PASTE_LENGTH) return false;
  return true;
}

function isStructuredContent(content) {
  if (!content || typeof content !== 'string') return false;
  const trimmed = content.trim();
  const text = calmText(trimmed);
  for (const { pattern } of STRUCTURED_PATTERNS) {
    if (pattern.test(text)) return true;
  }
  const lineCount = trimmed.split('\n').length;
  return lineCount >= 10;
}

async function ingestPastedContent(userId, content, opts = {}) {
  if (!shouldAutoFile(content)) {
    return { autoFiled: false, reason: 'content_too_short_or_invalid' };
  }

  const detected = detectContentType(content);
  const fileName = opts.fileName || generateAutoFileName(content, detected);
  const sizeBytes = Buffer.byteLength(content, 'utf8');
  // Compute once: `content` is never reassigned, so the split() result is
  // identical at both use sites (DB metadata + response). Avoids a second
  // full-string split + array allocation on the auto-file hot path (content
  // can be up to MAX_PASTE_LENGTH = 2 MB).
  const lineCount = content.split('\n').length;

  let fileRecord = null;
  try {
    fileRecord = await prisma.file.create({
      data: {
        userId,
        originalName: fileName,
        filename: fileName,
        // Virtual (pasted) document — no file on disk. The File model requires
        // a non-null `path`; use a synthetic, namespaced one.
        path: `auto/${fileName}`,
        mimeType: detected.mime,
        size: sizeBytes,
        extractedText: content,
        processingStage: 'uploaded',
      },
    });

    await fileProcessingStatus.setStage(prisma, fileRecord.id, 'extracting', { userId });

    const analysis = await documentIntelligence.analyzeFile(prisma, {
      userId,
      fileId: fileRecord.id,
      fileRecord,
    });

    // File has no source/metadata columns. Keep the virtual document in the
    // existing auto/ namespace and store its provenance with the analysis.
    await prisma.documentAnalysis.update({
      where: { fileId: fileRecord.id },
      data: {
        metadata: {
          ...analysis.metadata,
          source: 'paste',
          autoFiled: true,
          detectedFormat: detected.format,
          charCount: content.length,
          lineCount,
          createdAt: fileRecord.createdAt.toISOString(),
          analysis: {
            language: analysis.language,
            chunkCount: analysis.chunkCount,
            tableCount: analysis.tableCount,
            hasUsefulText: analysis.status === 'ready',
          },
        },
      },
    });

    // The background indexer (when scheduled) owns the terminal 'ready'
    // transition, advancing chunking→embedding→indexing→ready. Setting 'ready'
    // here in the foreground would race that setImmediate callback and make the
    // stage regress terminal→non-terminal (a poller watching isTerminal would
    // stop early). Mirror scheduleDefaultRagIndex: only finalize here when no
    // background work was scheduled (empty docs — unreachable for pasted text).
    const indexScheduled = scheduleAutoFileRagIndex(userId, fileRecord, content);

    let intentAnalysis = null;
    try {
      intentAnalysis = await documentIntentAnalyzer.analyzeSingleDocument({
        id: fileRecord.id,
        name: fileName,
        text: content,
        mimeType: detected.mime,
        size: sizeBytes,
      });
    } catch (_e) {
      console.warn('[auto-file-bridge] intent analysis failed (continuing without): E_FILE_INTENT');
      intentAnalysis = null;
    }

    if (!indexScheduled) {
      await fileProcessingStatus.setStage(prisma, fileRecord.id, 'ready', { userId });
    }

    return {
      autoFiled: true,
      fileId: fileRecord.id,
      fileName,
      format: detected.format,
      mime: detected.mime,
      sizeBytes,
      charCount: content.length,
      lineCount,
      analysis: {
        language: analysis.language,
        chunkCount: analysis.chunkCount,
        tableCount: analysis.tableCount,
      },
      intent: intentAnalysis,
    };
  } catch (_err) {
    // Prisma validation messages can contain the entire pasted document.
    // Keep both the observable failure and the client response content-free.
    console.warn('[auto-file-bridge] ingestPastedContent failed: E_FILE_INGESTION');
    if (fileRecord) {
      await fileProcessingStatus.setStage(prisma, fileRecord.id, 'failed', {
        userId, error: 'E_FILE_INGESTION',
      });
    }
    return {
      autoFiled: false,
      reason: 'ingestion_failed',
      code: 'E_FILE_INGESTION',
      error: 'No se pudo guardar el contenido pegado. Vuelve a intentarlo.',
    };
  }
}

// Returns true when a background indexer was scheduled (it then owns the
// terminal 'ready' stage transition); false when there were no indexable docs,
// in which case the caller is responsible for finalizing the stage.
function scheduleAutoFileRagIndex(userId, fileRecord, text) {
  const docs = operationalRag.normaliseDocs([{
    ...fileRecord,
    extractedText: text,
  }]);
  if (docs.length === 0) return false;

  setImmediate(async () => {
    try {
      await fileProcessingStatus.setStage(prisma, fileRecord.id, 'chunking', { userId });
      await fileProcessingStatus.setStage(prisma, fileRecord.id, 'embedding', { userId });
      const indexed = await operationalRag.ensureIndexed({
        rag,
        userId,
        collection: operationalRag.DEFAULT_COLLECTION,
        docs,
      });
      if (indexed?.indexed !== true) throw new Error('E_FILE_INDEXING');
      await fileProcessingStatus.setStage(prisma, fileRecord.id, 'indexing', { userId });
      await fileProcessingStatus.setStage(prisma, fileRecord.id, 'ready', { userId });
    } catch (_err) {
      console.warn('[auto-file-bridge] RAG indexing failed: E_FILE_INDEXING');
      await fileProcessingStatus.setStage(prisma, fileRecord.id, 'failed', {
        userId, error: 'E_FILE_INDEXING',
      });
    }
  });
  return true;
}

async function ingestDroppedFiles(userId, files, opts = {}) {
  const results = [];
  for (const file of files) {
    try {
      const content = file.content || file.text || file.extractedText;
      if (content && shouldAutoFile(content)) {
        const result = await ingestPastedContent(userId, content, {
          fileName: file.name || file.originalName,
        });
        results.push(result);
      } else {
        results.push({ autoFiled: false, reason: 'content_too_short', fileName: file.name });
      }
    } catch (err) {
      results.push({ autoFiled: false, reason: 'error', code: 'E_FILE_INGESTION', error: 'No se pudo guardar el contenido pegado. Vuelve a intentarlo.', fileName: file.name });
    }
  }
  return results;
}

async function getAutoFilesForChat(userId, chatId, opts = {}) {
  const limit = Math.min(opts.limit || 20, 50);
  const files = await prisma.file.findMany({
    where: {
      userId,
      path: { startsWith: 'auto/' },
      deletedAt: null,
      createdAt: { gte: new Date(Date.now() - AUTO_FILE_TTL_MS) },
    },
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: {
      id: true,
      originalName: true,
      mimeType: true,
      size: true,
      processingStage: true,
      createdAt: true,
      documentAnalysis: { select: { metadata: true } },
    },
  });
  return files.map(({ documentAnalysis: analysis, ...file }) => ({
    ...file,
    metadata: analysis?.metadata || null,
  }));
}

module.exports = {
  ingestPastedContent,
  ingestDroppedFiles,
  getAutoFilesForChat,
  shouldAutoFile,
  isStructuredContent,
  detectContentType,
  MIN_PASTE_LENGTH,
  MAX_PASTE_LENGTH,
};
