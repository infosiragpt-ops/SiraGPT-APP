'use strict';

const {
  DEFAULT_MAX_DOCUMENTS_PER_FAMILY,
  DEFAULT_MAX_SIMULTANEOUS_DOCUMENTS,
  MAX_SAFE_SIMULTANEOUS_DOCUMENTS,
  classifyDocumentFamily,
  validateDocumentBatch: validatePolicy,
} = require('./document-batch-policy');

function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function clampPositiveInt(value, fallback, max) {
  return Math.min(parsePositiveInt(value, fallback), max);
}

// Product contract: SiraGPT can upload/read up to 1000 documents in one turn
// (250 per family: PDF, Word, PowerPoint, Excel). Analyze one-by-one; the
// safety cap prevents unbounded fan-out.
const MAX_SIMULTANEOUS_DOCUMENTS = Math.min(
  MAX_SAFE_SIMULTANEOUS_DOCUMENTS,
  parsePositiveInt(process.env.SIRAGPT_MAX_SIMULTANEOUS_DOCUMENTS, DEFAULT_MAX_SIMULTANEOUS_DOCUMENTS),
);

const DOCUMENT_FAMILY_LIMITS = Object.freeze({
  pdf: clampPositiveInt(process.env.SIRAGPT_MAX_PDF_DOCUMENTS, DEFAULT_MAX_DOCUMENTS_PER_FAMILY, MAX_SIMULTANEOUS_DOCUMENTS),
  word: clampPositiveInt(process.env.SIRAGPT_MAX_WORD_DOCUMENTS, DEFAULT_MAX_DOCUMENTS_PER_FAMILY, MAX_SIMULTANEOUS_DOCUMENTS),
  presentation: clampPositiveInt(process.env.SIRAGPT_MAX_PRESENTATION_DOCUMENTS, DEFAULT_MAX_DOCUMENTS_PER_FAMILY, MAX_SIMULTANEOUS_DOCUMENTS),
  spreadsheet: clampPositiveInt(process.env.SIRAGPT_MAX_SPREADSHEET_DOCUMENTS, DEFAULT_MAX_DOCUMENTS_PER_FAMILY, MAX_SIMULTANEOUS_DOCUMENTS),
});

function validateDocumentBatch(files = [], opts = {}) {
  return validatePolicy(files, {
    maxDocuments: opts.maxDocuments || MAX_SIMULTANEOUS_DOCUMENTS,
    familyLimits: opts.familyLimits || DOCUMENT_FAMILY_LIMITS,
  });
}

module.exports = {
  DEFAULT_MAX_DOCUMENTS_PER_FAMILY,
  DEFAULT_MAX_SIMULTANEOUS_DOCUMENTS,
  DOCUMENT_FAMILY_LIMITS,
  MAX_SAFE_SIMULTANEOUS_DOCUMENTS,
  MAX_SIMULTANEOUS_DOCUMENTS,
  classifyDocumentFamily,
  validateDocumentBatch,
};
