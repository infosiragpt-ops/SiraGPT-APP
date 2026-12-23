'use strict';

// Only scalar technical measurements may leave the renderer. Treat every
// title, label, pathname, URL, report, draft, retry and event payload as
// private, even for an ordinary document with no uploaded files.
const CHECKS = new Set([
  'open', 'zipOpen', 'contentTypes', 'documentXml', 'headings', 'table', 'paragraphs', 'media',
  'headerFooter', 'toc', 'references', 'formulaContent', 'requiredSections', 'requiredTerms',
  'content', 'workbook', 'minSheets', 'tablesOrData', 'formulas', 'charts', 'conditionalFormatting',
  'dataValidation', 'freezePanes', 'styles', 'presentation', 'slides', 'exactSlideCount', 'notes',
  'text', 'contentSpecific', 'uniqueTitles', 'promptFidelity', 'layout', 'designSafety', 'header',
  'eof', 'minPages', 'metadata', 'notEmpty', 'rows', 'structure', 'title', 'links', 'intactRows',
  'intactBody', 'xmlDeclaration', 'rootSvg', 'namespace', 'viewBox', 'graphicElements', 'accessibility',
  'noForeignDocument', 'mime_type', 'pdf_render', 'pptx_package', 'xlsx_workbook', 'visualReview',
  'approvedTitle', 'approvedOutline', 'evidenceMatrix', 'visibleCitations', 'sourceLinks',
]);
const STATUSES = ['complete', 'running', 'warning', 'skipped', 'blocked', 'failed'];
const TEMPLATES = ['academic', 'legal', 'business', 'education', 'premium'];
const COMPLEXITIES = ['simple', 'standard', 'high', 'stress'];
const list = value => Array.isArray(value) ? value : [];
const number = value => Number.isFinite(value) && value >= 0 ? value : undefined;
const choice = (values, value) => values.includes(value) ? value : undefined;
const serial = (text, type) => typeof text === 'string' && type.test(text) ? text : undefined;

function documentDiagnostics(record, mimeTypes, roles) {
  const { taskId, plan = {}, validation = {}, artifact = {} } = record;
  const checks = Object.fromEntries(Object.entries(validation.checks || {})
    .filter(([name, value]) => CHECKS.has(name) && typeof value === 'boolean'));
  const format = choice(Object.keys(mimeTypes), plan.format);
  return {
    taskId,
    version: serial(record.version, /^\d{4}\.\d{2}\.\d{2}$/),
    durationMs: number(record.durationMs),
    promptLength: typeof record.prompt === 'string' ? record.prompt.length : 0,
    plan: {
      format,
      template: choice(TEMPLATES, plan.template),
      complexity: choice(COMPLEXITIES, plan.complexity),
      sectionCount: list(plan.sections).length,
      researchSourceLabels: list(plan.researchSourceLabels).filter(label => serial(label, /^S[0-9]{1,5}$/)),
      referenceFiles: list(plan.referenceFiles).map(ref => ({
        isImage: ref?.isImage === true,
        extractedChars: number(ref?.extractedChars),
      })),
    },
    artifact: { size: number(artifact.size), mime: format && mimeTypes[format] },
    validation: {
      checks, passed: validation.passed === true,
      technicalScore: number(validation.technicalScore),
      qualityScore: number(validation.qualityScore),
      overallScore: number(validation.overallScore),
    },
    attempts: list(record.attempts).length,
    events: list(record.events).map(event => ({
      role: choice(roles, event?.role),
      status: choice(STATUSES, event?.status),
      at: serial(event?.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
    })).filter(event => event.role && event.status),
  };
}

module.exports = { documentDiagnostics };
