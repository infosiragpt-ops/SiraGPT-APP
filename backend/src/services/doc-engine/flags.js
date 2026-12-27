'use strict';

/**
 * FEATURE_DOC_ENGINE — default false.
 * Solo 1/true/yes/on activan BullMQ / sandbox / /api/documents.
 * El transplant in-process de /chat (tryDocEngineAfterSelection) corre
 * siempre, salvo SIRAGPT_CHAT_TEMPLATE_TRANSFORM=0.
 */

function isTruthyEnv(value) {
  return /^(1|true|yes|on)$/i.test(String(value == null ? '' : value).trim());
}

function isDocEngineEnabled(env = process.env) {
  return isTruthyEnv(env.FEATURE_DOC_ENGINE);
}

/**
 * In-process /chat UPN-style transplant. Default ON so "pasa este word
 * al formato UPN" never returns the empty plantilla when FEATURE_DOC_ENGINE
 * (BullMQ/sandbox) is still off. Kill-switch: SIRAGPT_CHAT_TEMPLATE_TRANSFORM=0.
 */
function isChatTemplateTransformEnabled(env = process.env) {
  return !/^(0|false|off|no)$/i.test(String(env.SIRAGPT_CHAT_TEMPLATE_TRANSFORM ?? '1').trim());
}

function getDocEngineConfig(env = process.env) {
  const n = (raw, fallback, min, max) => {
    const v = Number(raw);
    if (!Number.isFinite(v)) return fallback;
    return Math.min(max, Math.max(min, Math.trunc(v)));
  };
  return {
    enabled: isDocEngineEnabled(env),
    image: String(env.DOC_ENGINE_IMAGE || 'siragpt-doc-sandbox:latest').trim(),
    concurrency: n(env.DOC_ENGINE_CONCURRENCY, 2, 1, 8),
    timeoutMs: n(env.DOC_ENGINE_TIMEOUT_MS, 180_000, 5_000, 600_000),
    workspaceSize: String(env.DOC_ENGINE_WORKSPACE_SIZE || '512m').trim(),
    queueName: String(env.DOC_ENGINE_QUEUE_NAME || 'doc-jobs').trim(),
    artifactTtlSec: n(env.DOC_ENGINE_ARTIFACT_TTL_SEC, 15 * 60, 60, 3600),
    maxVerifyIterations: n(env.DOC_ENGINE_VERIFY_MAX_ITERATIONS, 3, 1, 3),
    verifyMaxTokens: n(env.DOC_ENGINE_VERIFY_MAX_TOKENS, 400, 64, 2000),
    deepseekFlashModel: String(env.DOC_ENGINE_DEEPSEEK_FLASH_MODEL || 'deepseek-v4-flash').trim(),
    deepseekProModel: String(env.DOC_ENGINE_DEEPSEEK_PRO_MODEL || 'deepseek-v4-pro').trim(),
    signingSecret: String(env.DOC_ENGINE_SIGNING_SECRET || env.JWT_SECRET || '').trim(),
  };
}

function isTemplateTransformRequest(prompt = '', files = []) {
  const text = String(prompt || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (!text) return false;
  const list = Array.isArray(files) ? files : [];
  const docs = list.filter((f) => {
    if (typeof f === 'string') return /\.docx$/i.test(f);
    const name = String(f?.originalName || f?.filename || f?.name || f?.fieldname || '');
    const mime = String(f?.mimeType || f?.mimetype || f?.type || '');
    return mime.includes('wordprocessingml') || /\.docx$/i.test(name);
  });
  // Chat preloop pasa fileIds (strings). Cuenta esos ids cuando no hay MIME.
  const count = docs.length > 0 ? docs.length : list.length;
  // Cualquier 2+ docx + formato|format|plantilla|UPN|pasalo. "pasalo" no
  // matchea \bpasa\b. "format" (sin o) es el typo de "pasalo a mi format".
  const templateCue = /\b(formato|format|plantilla|template|upn|apa|ieee|pasalo|pasala)\b/.test(text);
  // Do NOT treat bare "usando todos los documentos" as a template transform
  // (usa\w* used to fire). "usa esta plantilla" still matches via templateCue.
  const passCue = /\b(pasa\w*|aplica\w*|convierte\w*|traslad\w*|transplant\w*)\b/.test(text);
  const useTemplate = /\b(usa\w*|usar)\b/.test(text) && /\b(plantilla|template|formato|format|upn)\b/.test(text);
  const hashNames = (String(prompt || '').match(/##\s*\S{1,200}\.docx/gi) || []).length >= 2;
  if (count >= 2 && (templateCue || passCue || useTemplate || hashNames)) return true;
  if (count >= 1 && templateCue && passCue) return true;
  // Recent-attachment turn: fileIds empty, prompt still names the transform.
  if (count === 0 && templateCue && passCue) return true;
  return false;
}

module.exports = {
  isTruthyEnv,
  isDocEngineEnabled,
  isChatTemplateTransformEnabled,
  getDocEngineConfig,
  isTemplateTransformRequest,
};
