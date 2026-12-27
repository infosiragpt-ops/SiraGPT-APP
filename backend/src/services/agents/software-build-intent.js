'use strict';

/**
 * Software vs document routing on the server. What a message asks is read by
 * coding-request.js, the same file as the page's; here are the parts that only
 * the server has: the project's name without secrets and the documents that a
 * request for software must not become.
 */

const {
  normalize, isCopyOrDataAsk, isExplicitDocumentRequest, isSoftwareBuildRequest, ordersSoftware, isAnswer, chatGithubRepository,
  readCodingRequest, projectLabel, NO_NAME,
} = require('./coding-request');

function shouldBlockOfficeCreateDocument(filename, requestText) {
  const ext = String(filename || '').toLowerCase().replace(/^.*\./, '');
  if (!/^(docx|xlsx|pptx|pdf)$/.test(ext)) return false;
  return isSoftwareBuildRequest(requestText) && !isExplicitDocumentRequest(requestText);
}

const E_SOFTWARE_CODE = 'E_SOFTWARE_CODE';

function softwareCodeBlockMessage() {
  return `${E_SOFTWARE_CODE}: esta solicitud pide software con codigo real (HTML/CSS/JS o una app), no un Word/PDF. Usa create_artifact tipo html o archivos .html/.css/.js.`;
}

function codingProjectName(text, repositoryUrl = null) {
  const raw = String(text || '');
  if (require('../../utils/secret-redactor').redactString(raw) !== raw) return NO_NAME;
  return projectLabel(raw, repositoryUrl);
}

/** @returns {{ active: boolean, kind: string|null, projectName: string|null, repositoryUrl: string|null }} */
function detectCodingIntent(text, options = {}) {
  const { active, kind, repositoryUrl } = readCodingRequest(text, options);
  return { active, kind, projectName: active ? codingProjectName(text, repositoryUrl) : null, repositoryUrl };
}

module.exports = {
  normalize,
  isCopyOrDataAsk,
  isExplicitDocumentRequest,
  isSoftwareBuildRequest,
  ordersSoftware,
  shouldBlockOfficeCreateDocument,
  E_SOFTWARE_CODE,
  softwareCodeBlockMessage,
  detectCodingIntent,
  isAnswer,
  codingProjectName,
  chatGithubRepository,
};
