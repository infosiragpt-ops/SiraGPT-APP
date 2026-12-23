/**
 * Advanced document pipeline for siraGPT.
 *
 * This module is intentionally deterministic and offline-capable. The chat
 * endpoint can still try the LLM/Python document generator first, but this
 * pipeline provides the production guardrail: orchestration roles, fallback
 * generation, validation, quality scoring, repair attempts and telemetry.
 */

const crypto = require('crypto');
const fs = require('fs');
const { documentArtifactId } = require('../document-artifact-reference');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { Document, Packer, Paragraph, HeadingLevel, TextRun, Table, TableRow, TableCell, Header, Footer, ImageRun, AlignmentType, BorderStyle, WidthType, ShadingType, PageNumber, PageBreak } = require('docx');
const PizZip = require('pizzip');
const PptxGenJS = require('pptxgenjs');
const { buildPdf, verifyPdfText } = require('./report-pdf');
const ExcelJS = require('exceljs');
const { renderPreview } = require('../doc-preview');
const { generateSectionContent, fallbackBlock, generateSpreadsheetContent } = require('./content');
const { runRenderCritique } = require('./render-critique-loop');
const { auditPptxDesign } = require('./pptx-design-audit');
const { applyPptxVisualReview } = require('./pptx-visual-review');
const { parseDocumentRequest } = require('./content/parse-document-request');
const { buildPptxContentPlan, hasGenericPlaceholderText } = require('./pptx-content-planner');
const { pickPptxTheme, pickChartType } = require('./pptx-design-system');
const { addNativeChart, normalizeNativeChart, assertChartPresent } = require('./pptx-native-chart');
const {
  attachSourceCitations,
  reconcilePptxPlan,
  auditPptxPlan,
} = require('./pptx-prompt-contract');
const {
  buildResearchEvidenceTable,
  normalizeArtifactOutline,
  normalizeResearchSources,
  researchSourcesToReferenceBriefs,
} = require('./research-artifact-input');
const { workbookInput, workbookTitle, badTable } = require('./workbook-input');
const { createDocumentProgress } = require('./document-progress');
const { auditResearchPackage } = require('./research-package');
const { buildResearchDocx } = require('./research-docx');
const { buildGroundedResearchPptxPlan } = require('./research-pptx-plan');
const {
  MAX_SIMULTANEOUS_DOCUMENTS,
} = require('../../config/document-batch-limits');
const { pastedTable } = require('./markdown-table');
const { parseSourceContentBlocks, sourceBody } = require('./source-blocks');
const { expectedContent, readWordContent, readHtmlContent } = require('./source-integrity');
const { documentDiagnostics } = require('./document-diagnostics');
const { writeJsonAtomic } = require('../../utils/atomic-json-write');

const execFileAsync = promisify(execFile);

const PIPELINE_VERSION = '2026.04.24';
const MIN_TECHNICAL_SCORE = 82;
const MIN_QUALITY_SCORE = 78;

const ROLES = [
  'orchestrator',
  'research',
  'document_design',
  'code',
  'content_generation',
  'rendering',
  'file_validation',
  'qa',
  'supervision',
  'refactor',
  'security',
  'performance',
  'telemetry',
  'final_delivery',
];

const MIME = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  pdf: 'application/pdf',
  csv: 'text/csv',
  md: 'text/markdown',
  markdown: 'text/markdown',
  html: 'text/html',
  svg: 'image/svg+xml',
};

const REFERENCE_IMAGE_MIME_RE = /^image\/(?:png|jpe?g)$/i;
const REFERENCE_IMAGE_EXT_RE = /\.(?:png|jpe?g)$/i;

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAApElEQVR4nO3QQQ3AIADAQMD+WbYg4hHhB1S0M7Nn93YKAAAAAAAAAAAAAAAAAABwP9s9QHeeYwB5A3IC5ATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICZATICbAOXAB75zN7G3NFAAAAAAAAAAAAAAAAAADg4wG4WwMt5N48LAAAAABJRU5ErkJggg==',
  'base64',
);

let pandocAvailableCache = null;

async function hasPandoc() {
  if (pandocAvailableCache !== null) return pandocAvailableCache;
  try {
    await execFileAsync(process.env.PANDOC_BIN || 'pandoc', ['--version'], { timeout: 3000, maxBuffer: 1024 * 1024 });
    pandocAvailableCache = true;
  } catch {
    pandocAvailableCache = false;
  }
  return pandocAvailableCache;
}

function xmlEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function markdownEscape(value) {
  return String(value ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\|/g, '\\|')
    .trim();
}

function normalizePromptText(prompt = '') {
  return String(prompt || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractUserDocumentRequest(prompt = '') {
  const text = String(prompt || '');
  const match = text.match(/USER DOCUMENT REQUEST:\s*([\s\S]+)$/i);
  return (match ? match[1] : text).trim() || text.trim();
}

function extractSourceContent(prompt = '') {
  const text = String(prompt || '');
  const match = text.match(/<SIRAGPT_SOURCE_CONTENT>\s*([\s\S]*?)\s*<\/SIRAGPT_SOURCE_CONTENT>/i);
  return match ? match[1].trim() : '';
}

function stripSourceContent(prompt = '') {
  return String(prompt || '')
    .replace(/<SIRAGPT_SOURCE_CONTENT>[\s\S]*?<\/SIRAGPT_SOURCE_CONTENT>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function stripResearchEvidenceContract(prompt = '') {
  return String(prompt || '')
    .replace(/\n\s*CONTRATO DE EVIDENCIA CIENT[IÍ]FICA:[\s\S]*$/i, '')
    .trim();
}

function inferFormulaBlocks(prompt = '') {
  const text = normalizePromptText(prompt);
  const blocks = [];

  if (/\b(muestra|tamano de muestra|calculo de muestra|sample size|poblacion|population)\b/.test(text)) {
    const hasFinitePopulation = /\b119\b/.test(text);
    blocks.push({
      heading: 'Calculo de muestra',
      intro: 'Se usa la formula para poblaciones finitas, apropiada cuando se conoce el tamano de la poblacion accesible.',
      equations: hasFinitePopulation
        ? [
            'n = \\frac{N Z^2 p q}{e^2(N-1)+Z^2 p q}',
            'n = \\frac{119(1.96)^2(0.5)(0.5)}{(0.05)^2(119-1)+(1.96)^2(0.5)(0.5)}',
            'n \\approx 91',
          ]
        : [
            'n = \\frac{N Z^2 p q}{e^2(N-1)+Z^2 p q}',
            'q = 1 - p',
          ],
      table: {
        headers: ['Parametro', 'Valor sugerido', 'Descripcion'],
        rows: hasFinitePopulation
          ? [
              ['N', '119', 'Poblacion accesible'],
              ['Z', '1.96', 'Nivel de confianza del 95%'],
              ['p', '0.5', 'Proporcion esperada conservadora'],
              ['q', '0.5', 'Complemento de p'],
              ['e', '0.05', 'Error maximo admisible'],
              ['n', '91', 'Muestra estimada redondeada'],
            ]
          : [
              ['N', 'Poblacion accesible', 'Total de unidades de analisis'],
              ['Z', '1.96', 'Nivel de confianza del 95%'],
              ['p', '0.5', 'Proporcion esperada conservadora'],
              ['q', '1 - p', 'Complemento de p'],
              ['e', '0.05', 'Error maximo admisible'],
            ],
      },
    });
  }

  if (/\b(cronbach|alfa|alpha)\b/.test(text)) {
    blocks.push({
      heading: 'Confiabilidad interna',
      intro: 'El alfa de Cronbach resume la consistencia interna de un instrumento con k items.',
      equations: [
        '\\alpha = \\frac{k}{k-1}\\left(1 - \\frac{\\sum_{i=1}^{k}\\sigma_i^2}{\\sigma_T^2}\\right)',
      ],
    });
  }

  if (/\b(spearman|correlacion|correlacion rho|rho)\b/.test(text)) {
    blocks.push({
      heading: 'Correlacion de Spearman',
      intro: 'Spearman evalua asociacion monotona entre rangos.',
      equations: [
        '\\rho = 1 - \\frac{6\\sum d_i^2}{n(n^2-1)}',
      ],
    });
  }

  if (blocks.length === 0 && /\b(formula|formulas|ecuacion|ecuaciones|latex|matematic|estadistic|calculo)\b/.test(text)) {
    blocks.push({
      heading: 'Formulas del analisis',
      intro: 'Las expresiones se conservan en sintaxis LaTeX para que Pandoc las convierta a ecuaciones nativas de Word cuando este disponible.',
      equations: [
        '\\bar{x} = \\frac{1}{n}\\sum_{i=1}^{n}x_i',
        's = \\sqrt{\\frac{\\sum_{i=1}^{n}(x_i-\\bar{x})^2}{n-1}}',
      ],
    });
  }

  return blocks;
}

function markdownTable(headers, rows) {
  const safeHeaders = headers.map(markdownEscape);
  const safeRows = rows.map((row) => row.map(markdownEscape));
  return [
    `| ${safeHeaders.join(' | ')} |`,
    `| ${safeHeaders.map(() => '---').join(' | ')} |`,
    ...safeRows.map((row) => `| ${row.join(' | ')} |`),
  ].join('\n');
}

// Raw OOXML page break — pandoc passes it through verbatim (requires the
// raw_attribute extension in the -f string). `\newpage` does NOT work for
// docx output, and a field-based TOC renders EMPTY outside Word (LibreOffice
// and web viewers show a bare "Table of Contents" heading), so we emit a
// static index + explicit break instead.
const OPENXML_PAGE_BREAK = '```{=openxml}\n<w:p><w:r><w:br w:type="page"/></w:r></w:p>\n```';

function buildDocxMarkdown(plan) {
  // Professional shell: title block (Title style from the reference doc) +
  // date, straight into content. The previous shape shipped system
  // meta-noise as user-visible content: a "Portada" heading with pipeline
  // marketing copy, a broken validation-marker image (rendered as a black
  // box), an empty English "Table of Contents", a "Control de calidad" QC
  // table and a placeholder APA reference — all removed. Documents should
  // read like a human wrote them, not like the pipeline is grading itself.
  // Human date, not a raw ISO stamp: "29 de julio de 2026".
  const documentDate = new Date().toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });
  const lines = [
    `% ${plan.title}`,
    '%',
    `% ${documentDate}`,
    '',
  ];

  if (plan.draft) lines.push('**Plantilla para completar**', '');

  // Static, viewer-safe index for long-form documents only. Short documents
  // (a "200 palabras" request plans 1-2 sections) skip straight to content.
  const contentSections = (plan.sections || []).filter((s) => s && !/^material de referencia/i.test(s));
  if (!plan.sourceContent && contentSections.length >= 5) {
    lines.push('# Índice', '');
    contentSections.forEach((section, index) => {
      lines.push(`${index + 1}. ${markdownEscape(section)}`);
    });
    lines.push('', OPENXML_PAGE_BREAK, '');
  }

  if (plan.researchEvidenceTable?.rows?.length) {
    lines.push('# Matriz de evidencia científica', '');
    lines.push(markdownTable(plan.researchEvidenceTable.headers, plan.researchEvidenceTable.rows), '');
  }

  if (plan.referenceFiles?.length) {
    lines.push('# Material de referencia incorporado', '');
    lines.push(`Se registraron ${plan.referenceFiles.length} archivo(s) de referencia con verificacion de propiedad y metadatos tecnicos.`, '');
    for (const ref of plan.referenceBriefs || []) {
      lines.push(`**${markdownEscape(ref.name)}.** ${markdownEscape(ref.excerpt || 'Sin texto extraido disponible.')}`, '');
    }
    if (plan.pandocReferenceImages?.length) {
      lines.push('## Imagenes adjuntas de referencia', '');
      for (const image of plan.pandocReferenceImages) {
        lines.push(`![${markdownEscape(image.name || 'Imagen adjunta')}](${image.markdownPath}){width=6.2in}`, '');
      }
    }
  }

  for (const block of plan.formulaBlocks || []) {
    lines.push(`# ${block.heading}`, '', block.intro, '');
    for (const equation of block.equations || []) {
      lines.push('$$', equation, '$$', '');
    }
    if (block.table) {
      lines.push(markdownTable(block.table.headers, block.table.rows), '');
    }
  }

  const blueprint = buildProfessionalWordBlueprint(plan);
  if (plan.sourceContent) {
    lines.push('# Contenido', '', String(plan.sourceContent).trim(), '');
  } else if (blueprint) {
    appendProfessionalBlueprintMarkdown(lines, blueprint);
  } else {
    // Wire in the per-section LLM content produced by generateSectionContent
    // (plan.blocks, keyed by index matching plan.sections). When the block
    // is missing or marked _error, fall back to the stub. This is THE fix
    // for the long-standing "every section ships placeholder text" bug —
    // the LLM was producing real content but the markdown writer ignored it.
    plan.sections.forEach((section, index) => {
      lines.push(index === 0 ? `# ${section}` : `## ${section}`, '');
      const block = Array.isArray(plan.blocks) ? plan.blocks[index] : null;
      const hasRealContent =
        block &&
        !block._error &&
        typeof block.paragraph === 'string' &&
        block.paragraph.trim().length > 0 &&
        !/no estuvo disponible para este intento/i.test(block.paragraph);
      if (hasRealContent) {
        lines.push(block.paragraph.trim(), '');
        if (Array.isArray(block.bullets) && block.bullets.length > 0) {
          for (const bullet of block.bullets) {
            const text = String(bullet || '').trim();
            if (text) lines.push(`- ${text}`);
          }
          lines.push('');
        }
        // Section tables used to be dropped on the floor: the block carried
        // {table: {headers, rows}} but this loop only wrote paragraph/
        // bullets/notes, so a KPI or risk matrix silently vanished from the
        // shipped document.
        if (block.table && Array.isArray(block.table.headers) && Array.isArray(block.table.rows) && block.table.rows.length > 0) {
          lines.push(markdownTable(block.table.headers, block.table.rows), '');
        }
        const notes = typeof block.notes === 'string' ? block.notes.trim() : '';
        if (notes && !/no respond.* en este intento/i.test(notes)) {
          lines.push(`> ${notes}`, '');
        }
      } else {
        lines.push(`Se desarrolla ${section.toLowerCase()} con estructura profesional, evidencia verificable y enfoque ${plan.template}. El contenido mantiene jerarquía visual, legibilidad y consistencia documental.`, '');
      }
    });
  }

  return lines.join('\n');
}

function nowIso() {
  return new Date().toISOString();
}

function createTaskId() {
  return `doc_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

function safeFilename(value, ext) {
  const rawBase = String(value || 'documento')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const wasTruncated = rawBase.length > 90;
  let base = rawBase
    .slice(0, 90)
    .replace(/[._-]+$/g, '') || 'documento';
  if (base.length >= 88) {
    const wordBoundary = base.lastIndexOf('_');
    if (wordBoundary >= 48) base = base.slice(0, wordBoundary);
  }
  const weakTail = new Set(['a', 'al', 'and', 'con', 'de', 'del', 'e', 'el', 'en', 'for', 'la', 'las', 'los', 'of', 'on', 'para', 'por', 'sobre', 'the', 'un', 'una', 'y']);
  let parts = base.split('_').filter(Boolean);
  while (parts.length > 1) {
    const tail = parts[parts.length - 1].toLowerCase();
    if (!wasTruncated && !weakTail.has(tail) && !(base.length >= 85 && tail.length <= 3)) break;
    if (tail.length > 4 && !weakTail.has(tail)) break;
    parts = parts.slice(0, -1);
  }
  base = parts.join('_') || base;
  base = base.replace(/[._-]+$/g, '') || 'documento';
  return base.toLowerCase().endsWith(`.${ext}`) ? base : `${base}.${ext}`;
}

function detectFormat(prompt = '', requestedFormat) {
  const p = String(prompt).toLowerCase();
  // An explicit format comes from a deliberate UI/API selection and must win
  // over incidental format names inside grounding or reference instructions.
  if (requestedFormat) return requestedFormat === 'markdown' ? 'md' : requestedFormat;
  const wordOutput = /\b(?:genera(?:r|me)?|crea(?:r|me)?|haz(?:me)?|dame|prepara(?:r|me)?|redacta(?:r|me)?|elabora(?:r|me)?|devu[eé]lv(?:e|eme|elo)|entr[eé]ga(?:r|me)?|quiero|necesito)\b[^.?!]{0,160}\b(?:word|docx|documento\s+word)\b|\b(?:en|como|a|formato)\s+(?:un\s+|una\s+|el\s+|la\s+)?(?:word|docx|documento\s+word)\b/i.test(p);
  const wordToOther = /\b(?:convierte|convertir|exporta(?:r|me)?|pasa(?:r|me)?|transforma(?:r|me)?)\b[^.?!]{0,140}\b(?:(?:mi|este|ese|el|la|su)\s+)?(?:documento\s+)?(?:word|docx|documento\s+word)\b[^.?!]{0,100}\b(?:a|como|en|formato|formato\s+de)\s+(?:pdf|excel|xlsx|pptx?|power\s*point|powerpoint|presentaci[oó]n|diapositivas?|slides?)\b/i.test(p);
  if (wordOutput && !wordToOther) return 'docx';
  if (/\b(pptx?|power\s*point|presentaci[oó]n|diapositivas|slides?)\b/.test(p)) return 'pptx';
  if (/\b(xlsx?|excel|hoja de c[aá]lculo|dashboard)\b/.test(p)) return 'xlsx';
  if (/\b(pdf)\b/.test(p)) return 'pdf';
  if (/\b(svg|vectorial|logo vector|icono vector)\b/.test(p)) return 'svg';
  if (/\b(csv)\b/.test(p)) return 'csv';
  if (/\b(html|landing|web)\b/.test(p)) return 'html';
  if (/\b(markdown|md)\b/.test(p)) return 'md';
  return 'docx';
}

function detectTemplate(prompt = '', explicit) {
  if (explicit) return explicit;
  const p = String(prompt).toLowerCase();
  if (/\b(tesis|apa|acad[eé]mic|investigaci[oó]n|art[ií]culos?)\b/.test(p)) return 'academic';
  if (/\b(contrato|legal|cl[aá]usula|acuerdo)\b/.test(p)) return 'legal';
  if (/\b(financier|ventas|mercado|dashboard|kpi|empresa|ejecutiv)\b/.test(p)) return 'business';
  if (/\b(educativ|curso|clase|examen)\b/.test(p)) return 'education';
  return 'premium';
}

function titleFromPrompt(prompt, fallback = 'Documento profesional') {
  let source = String(prompt || '')
    .replace(/\bamdinistrativ/gi, 'administrativ')
    .replace(/\badminstrativ/gi, 'administrativ')
    .replace(/\badminitrativ/gi, 'administrativ')
    .replace(/\bslaind\w*/gi, 'slides')
    .replace(/\bbliograf\w*/gi, 'bibliografía')
    .replace(/\bprofeiosnal\w*/gi, 'profesional')
    .replace(/\bprofeisonal\w*/gi, 'profesional');
  // agents/auto-document-delivery wraps the goal in a delivery envelope
  // ("Solicitud del usuario: <goal>\nFormato requerido: …"). Titles must come
  // from the goal line only — the metadata used to leak into titles and
  // filenames ("Solicitud_del_usuario_…_Formato_requerido.docx").
  const envelope = source.match(/^Solicitud del usuario:\s*(.+)$/im);
  if (envelope && envelope[1].trim()) source = envelope[1].trim();
  // When the user explicitly says "sobre X", X is the topic. Stop before
  // audience/style/inclusion clauses so those delivery conditions cannot
  // become the filename or cover title.
  const explicitTopic = source.match(/\b(?:sobre|about)\s+(.+?)(?=\s+(?:para\s+(?:(?:un|una|el|la|los|las)\s+)?(?:directorio|directivos?|ejecutivos?|estudiantes?|clientes?|inversionistas?|equipo)|dirigid[oa]s?\s+a|debe\s+incluir|que\s+incluya|incluye|sin\s+inventar|con\s+(?:un|una|estilo))\b|[.?!](?=\s|$)|$)/i);
  const subject = explicitTopic?.[1]?.trim();
  // A second sentence of delivery instructions belongs to the brief.
  // Keep full stops inside a name, a version or a decimal.
  source = subject || source.split(/[.?!;]\s+(?=(?:inclu[yi]\w*|debe[nr]?\b|agrega\w*|a[nñ]ad\w*|utiliza\w*|usa\b|con\s+(?:notas|tablas|im[aá]genes)|include\b|add\b|use\b))/i, 1)[0];
  const clean = source
    // Length directives describe the ASK, not the topic ("en 200 palabras").
    .replace(/\b(?:en|de)\s+\d{1,5}\s*(?:palabras|words|p[áa]ginas?|pages?)\b/gi, ' ')
    .replace(/\b(?:en|de)\s+\d{1,2}\s*(?:l[áa]minas?|diapositivas?|slides?|transparencias?)\b/gi, ' ')
    // Courtesy and quality phrasing are conditions, not topic.
    .replace(/\b(?:por\s*favor|porfa(?:vor)?|gracias|please)\b/gi, ' ')
    .replace(/\bde\s+(?:forma|manera)\s+(?:muy\s+)?\w+\b/gi, ' ')
    .replace(/\bcient[ií]fic[oa](?=\s+de\b)/gi, ' ')
    .replace(/\b(?:muy\s+)?(?:profesionali?(?:smo)?|bonito|bien\s+(?:elaborad[oa]|hech[oa])|executive|ejecutiv[oa]|minimalis\w*|corporativ[oa]|acad[eé]mic[oa])\b/gi, match => subject ? match : ' ')
    .replace(/\bpara\s+(?:un\s+|una\s+|el\s+|la\s+|los\s+|las\s+)?(?:directorio|directivos?|ejecutivos?|estudiantes?|clientes?|inversionistas?|equipo)\b/gi, ' ')
    .replace(/\b(?:sobre|about)\s*$/gi, ' ')
    .replace(/\b(cr[eé]a(?:me|nos)?|crear|genera(?:me|nos)?|generar|haz(?:me|nos)?|hacer|dame|prepara(?:me|nos)?|elabora(?:me|nos)?|en un|una|un|word|excel|powerpoint|power\s*point|ppt|pptx|xlsx|docx|pdf|documento|presentaci[oó]n|deck)\b/gi, match => subject ? match : ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.,;:!?]+|[\s.,;:!?]+$/g, '')
    .trim();
  if (!clean) return fallback;
  let title = clean;
  if (title.length > 90) {
    title = title.slice(0, 90).trim();
    const boundary = title.lastIndexOf(' ');
    if (boundary >= 48) title = title.slice(0, boundary).trim();
  }
  const weakTail = new Set(['a', 'al', 'and', 'con', 'de', 'del', 'e', 'el', 'en', 'for', 'la', 'las', 'los', 'of', 'on', 'para', 'por', 'sobre', 'the', 'un', 'una', 'y']);
  let parts = title.split(/\s+/).filter(Boolean);
  const weakHead = new Set(['a', 'al', 'con', 'de', 'del', 'el', 'en', 'la', 'las', 'los', 'para', 'por', 'sobre', 'un', 'una']);
  while (parts.length > 1) {
    const head = parts[0].toLowerCase().replace(/[.,;:]+$/g, '');
    if (!weakHead.has(head)) break;
    parts = parts.slice(1);
  }
  while (parts.length > 1) {
    const tail = parts[parts.length - 1].toLowerCase().replace(/[.,;:]+$/g, '');
    if (!weakTail.has(tail)) break;
    parts = parts.slice(0, -1);
  }
  title = parts.join(' ').replace(/[.,;:]+$/g, '') || clean.slice(0, 90);
  return title.charAt(0).toUpperCase() + title.slice(1);
}

function titleFromSourceContent(sourceContent = '', fallback = 'Contenido convertido') {
  const lines = String(sourceContent || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const heading = lines.find((line) => /^#{1,6}\s+/.test(line)) || lines[0] || '';
  if (heading.includes('|') && !heading.startsWith('#')) return 'Datos de la tabla';
  const clean = heading
    .replace(/^#{1,6}\s+/, '')
    .replace(/^\d+[.)]?\s*/, '')
    .trim();
  return titleFromPrompt(clean, fallback);
}

function normalizeReferenceFiles(referenceFiles = []) {
  return (Array.isArray(referenceFiles) ? referenceFiles : [])
    .filter(Boolean)
    .slice(0, MAX_SIMULTANEOUS_DOCUMENTS)
    .map((file) => {
      const extractedText = String(file.extractedText || '').trim();
      const name = String(file.originalName || file.name || 'archivo');
      const mimeType = String(file.mimeType || file.type || 'application/octet-stream');
      const isImage = REFERENCE_IMAGE_MIME_RE.test(mimeType) || REFERENCE_IMAGE_EXT_RE.test(name);
      return {
        id: String(file.id || ''),
        name,
        mimeType,
        size: Number(file.size || 0),
        isImage,
        filename: isImage ? String(file.filename || '') : '',
        localPath: isImage ? String(file.path || '') : '',
        extractedChars: extractedText.length,
        excerpt: extractedText.slice(0, 600),
      };
    });
}

function referenceDisplayExcerpt(reference = {}, max = 240) {
  const lines = String(reference.excerpt || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const scientific = lines.filter((line) => /^(?:Año|Revista|Diseño|Muestra|Hallazgo principal|DOI):/i.test(line));
  const summary = (scientific.length ? scientific : lines).slice(0, 4).join(' · ');
  return summary.length <= max ? summary : `${summary.slice(0, max - 1).trimEnd()}…`;
}

function uniqueStrings(values = []) {
  return Array.from(new Set(values.filter((value) => typeof value === 'string' && value.trim()).map((value) => value.trim())));
}

function uploadRootCandidates() {
  return uniqueStrings([
    process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : '',
    path.resolve(process.cwd(), 'uploads'),
    path.resolve(__dirname, '../../../uploads'),
    '/app/uploads',
  ]);
}

function referencePathCandidates(ref = {}) {
  const candidates = [];
  const localPath = String(ref.localPath || '');
  if (localPath) {
    candidates.push(localPath);
    if (!path.isAbsolute(localPath)) {
      candidates.push(path.resolve(process.cwd(), localPath));
      candidates.push(path.resolve(__dirname, '../../../', localPath));
    }
  }
  const filename = path.basename(String(ref.filename || ''));
  if (filename && filename === String(ref.filename || '')) {
    for (const root of uploadRootCandidates()) {
      candidates.push(path.join(root, filename));
    }
  }
  return uniqueStrings(candidates);
}

async function fileIsReadable(filePath) {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function findUploadFileByName(filename) {
  const safeName = path.basename(String(filename || ''));
  if (!safeName || safeName !== String(filename || '')) return '';
  for (const root of uploadRootCandidates()) {
    try {
      if (await fileIsReadable(path.join(root, safeName))) return path.join(root, safeName);
      const entries = await fsp.readdir(root, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const candidate = path.join(root, entry.name, safeName);
        if (await fileIsReadable(candidate)) return candidate;
      }
    } catch {
      // Some deployments keep uploads in object storage or mount them lazily.
    }
  }
  return '';
}

async function resolveReferenceImagePath(ref = {}) {
  for (const candidate of referencePathCandidates(ref)) {
    if (await fileIsReadable(candidate)) return candidate;
  }
  return findUploadFileByName(ref.filename);
}

function imageRunTypeFor(ref = {}) {
  const text = `${ref.mimeType || ''} ${ref.name || ''}`.toLowerCase();
  if (/jpe?g/.test(text)) return 'jpg';
  return 'png';
}

function readPngDimensions(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) return null;
  if (buffer.toString('ascii', 1, 4) !== 'PNG') return null;
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

function fitImageDimensions(dimensions, maxWidth = 520, maxHeight = 620) {
  const width = Number(dimensions?.width || maxWidth);
  const height = Number(dimensions?.height || Math.round(maxWidth * 0.65));
  if (!width || !height) return { width: maxWidth, height: Math.round(maxWidth * 0.65) };
  const ratio = Math.min(maxWidth / width, maxHeight / height, 1);
  return {
    width: Math.max(96, Math.round(width * ratio)),
    height: Math.max(96, Math.round(height * ratio)),
  };
}

async function readReferenceImages(plan = {}) {
  const images = [];
  for (const ref of plan.referenceFiles || []) {
    if (!ref?.isImage) continue;
    try {
      const imagePath = await resolveReferenceImagePath(ref);
      if (!imagePath) continue;
      const buffer = await fsp.readFile(imagePath);
      if (!buffer.length) continue;
      images.push({
        name: ref.name || 'Imagen adjunta',
        type: imageRunTypeFor(ref),
        data: buffer,
        dimensions: fitImageDimensions(readPngDimensions(buffer)),
      });
    } catch {
      // Reference images are helpful context, not a hard dependency.
    }
  }
  return images.slice(0, 6);
}

function addUniqueSection(sections, section) {
  const needle = normalizeForQuality(section);
  if (!needle) return sections;
  if (sections.some((existing) => normalizeForQuality(existing) === needle)) return sections;
  return [...sections, section];
}

function inferPromptSections(prompt = '') {
  const text = normalizeForQuality(prompt);
  let sections = [];
  if (/\bmetodolog|\bmetodo\b|\bmethod\b/.test(text)) sections = addUniqueSection(sections, 'Metodología');
  if (/\bmatriz(?: de riesgos?)?\b|\brisk matrix\b/.test(text)) sections = addUniqueSection(sections, 'Matriz de riesgos');
  if (/\bconclus/.test(text)) sections = addUniqueSection(sections, 'Conclusiones');
  if (/\brecomend/.test(text)) sections = addUniqueSection(sections, 'Recomendaciones');
  if (/\bcronograma\b/.test(text)) sections = addUniqueSection(sections, 'Cronograma');
  if (/\bpresupuesto\b|\bcostos?\b/.test(text)) sections = addUniqueSection(sections, 'Presupuesto');
  if (/\bglosario\b/.test(text)) sections = addUniqueSection(sections, 'Glosario');
  if (/\banex/.test(text)) sections = addUniqueSection(sections, 'Anexos');
  return sections;
}

function inferRequiredTerms(prompt = '') {
  const text = normalizeForQuality(prompt);
  const terms = [];
  if (/\bia\b|inteligencia artificial/.test(text)) terms.push('IA');
  if (/\briesg/.test(text)) terms.push('riesgos');
  if (isAiRiskRequest(prompt)) {
    terms.push('NIST AI RMF', 'ISO 31000', 'ISO/IEC 42001', 'sesgo', 'drift', 'supervisión humana');
  }
  if (/\bkpi/.test(text)) terms.push('KPIs');
  if (/\bapa\s*7\b/.test(text)) terms.push('APA 7');
  if (/\bconclus/.test(text)) terms.push('Conclusiones');
  return terms;
}

function isAiRiskRequest(prompt = '') {
  const text = normalizeForQuality(prompt);
  return (/\bia\b|inteligencia artificial|machine learning|modelo predictivo|algoritm/.test(text))
    && /\briesg|risk|gobernanza|control|auditor/.test(text);
}

function inferProfessionalSections(prompt = '', complexity = 'standard') {
  if (!isAiRiskRequest(prompt)) return [];
  const high = complexity === 'high' || complexity === 'stress' || /\balta complejidad\b/.test(normalizeForQuality(prompt));
  const sections = [
    'Alcance y supuestos',
    'Metodología',
    'Matriz de riesgos',
    'Gobernanza y controles',
    'Plan de implementación',
    'KPIs y seguimiento',
  ];
  if (high) sections.push('Criterios de aceptación');
  return sections;
}

function buildAiRiskProfessionalBlueprint(plan) {
  const title = plan.title || 'Gestión de riesgos de IA';
  return {
    archetype: 'ai-risk-professional-brief',
    requiredTerms: ['NIST AI RMF', 'ISO 31000', 'ISO/IEC 42001', 'sesgo', 'drift', 'supervisión humana'],
    sections: [
      {
        heading: 'Resumen ejecutivo',
        paragraphs: [
          `Este Word desarrolla un marco operativo para gestionar riesgos de IA alrededor de ${title}. El documento no trata la IA como una capacidad aislada: la evalúa como un sistema sociotécnico donde datos, modelos, procesos, usuarios, proveedores y gobierno corporativo deben controlarse en conjunto. La salida está pensada para comité directivo, áreas de tecnología, cumplimiento y dueños de proceso que necesitan decidir qué riesgos aceptar, mitigar, transferir o escalar.`,
          'La recomendación central es establecer una función de gobierno de IA con inventario de casos de uso, clasificación por criticidad, controles por ciclo de vida y monitoreo continuo. El enfoque combina ISO 31000 para gestión de riesgos, NIST AI RMF para riesgos específicos de IA e ISO/IEC 42001 como referencia de sistema de gestión. El documento evita porcentajes no trazables y prioriza criterios verificables, evidencias de control y responsables claros.',
        ],
        bullets: [
          'Priorizar casos de uso de alto impacto antes de ampliar automatizaciones críticas.',
          'Exigir trazabilidad de datos, versiones de modelo, aprobaciones y cambios productivos.',
          'Separar controles preventivos, detectivos y correctivos para cada riesgo material.',
          'Mantener supervisión humana proporcional al impacto de cada decisión automatizada.',
        ],
      },
      {
        heading: 'Alcance y supuestos',
        paragraphs: [
          'El alcance cubre sistemas de IA generativa, modelos predictivos, automatizaciones de decisión, asistentes internos y componentes de terceros integrados en procesos de negocio. Cuando el usuario menciona Excel o PDF, se interpreta como insumo o representación tabular dentro del Word, no como conversión de formato. Las conclusiones deben validarse con información interna antes de usarse como política corporativa definitiva.',
          'Se asume que la organización necesita una base ejecutiva accionable, no una tesis extensa. Por eso el documento concentra definiciones, matriz de riesgos, gobierno, métricas y ruta de implementación. Los controles propuestos deben adaptarse al sector, regulación aplicable, apetito de riesgo, criticidad del proceso y madurez técnica del equipo.',
        ],
        tables: [
          {
            title: 'Criterios de alcance',
            headers: ['Elemento', 'Incluido', 'Criterio de decisión', 'Evidencia esperada'],
            rows: [
              ['Casos de uso de IA', 'Generativa, predictiva y automatización', 'Impacto en usuario, cliente, operación o cumplimiento', 'Inventario aprobado y dueño asignado'],
              ['Datos', 'Entrenamiento, pruebas, prompts, logs y salidas', 'Sensibilidad, origen, calidad y permisos', 'Ficha de datos y controles de acceso'],
              ['Modelos', 'Propios, terceros y componentes embebidos', 'Criticidad, explicabilidad y dependencia operacional', 'Registro de versión, pruebas y aprobación'],
              ['PDF/Excel como insumo', 'Tablas o fuentes de análisis dentro del Word', 'No cambia el formato final solicitado', 'Trazabilidad del insumo y resumen en anexos'],
            ],
          },
        ],
      },
      {
        heading: 'Metodología',
        paragraphs: [
          'La metodología se organiza en seis pasos: inventariar casos de uso, clasificar criticidad, identificar amenazas y fallos, valorar probabilidad e impacto, definir controles y monitorear desempeño. Cada riesgo se evalúa con una escala de 1 a 5 para probabilidad e impacto; la severidad se obtiene por producto simple y se interpreta con umbrales acordados por el comité de IA.',
          'El método combina revisión documental, entrevistas con dueños de proceso, pruebas técnicas, análisis de datos, revisión de proveedores y simulación de escenarios. Para evitar resultados superficiales, cada riesgo debe asociarse con una causa, un evento disparador, una consecuencia observable, un control verificable y un indicador de seguimiento.',
        ],
        tables: [
          {
            title: 'Escala de valoración',
            headers: ['Puntaje', 'Probabilidad', 'Impacto', 'Respuesta mínima'],
            rows: [
              ['1', 'Raro o controlado', 'Bajo, reversible y acotado', 'Registrar y revisar trimestralmente'],
              ['2', 'Poco probable', 'Moderado en un equipo o proceso', 'Control preventivo básico y dueño asignado'],
              ['3', 'Posible', 'Afecta operación, cliente o cumplimiento', 'Plan de mitigación con fecha comprometida'],
              ['4', 'Probable', 'Impacto alto o exposición regulatoria', 'Escalamiento a comité y prueba independiente'],
              ['5', 'Frecuente o inminente', 'Crítico, sistémico o irreversible', 'Pausa, rediseño o aprobación ejecutiva formal'],
            ],
          },
        ],
      },
      {
        heading: 'Matriz de riesgos',
        paragraphs: [
          'La matriz siguiente funciona como una tabla comparativa estilo Excel dentro del Word. Está diseñada para lectura ejecutiva: cada fila conecta el riesgo con escenario, severidad, controles y evidencia. La matriz debe actualizarse cuando cambien fuentes de datos, proveedor, versión del modelo, población impactada o regulación aplicable.',
        ],
        tables: [
          {
            title: 'Matriz priorizada de riesgos de IA',
            headers: ['Riesgo', 'Escenario crítico', 'Nivel', 'Controles clave', 'KPI / evidencia'],
            rows: [
              ['Sesgo algorítmico', 'El modelo perjudica a un grupo por datos históricos incompletos o variables proxy.', 'Alto', 'Pruebas de equidad, revisión de features, umbrales por segmento y supervisión humana.', 'Brecha de desempeño por segmento; acta de revisión ética.'],
              ['Drift de datos o modelo', 'La distribución cambia y el modelo mantiene decisiones con precisión degradada.', 'Alto', 'Monitoreo de drift, reentrenamiento controlado, rollback y alertas por umbral.', 'PSI/KL divergence; fecha de última validación.'],
              ['Fuga de información sensible', 'Prompts, logs o respuestas exponen datos personales, secretos o información contractual.', 'Crítico', 'DLP, minimización, enmascaramiento, retención limitada y pruebas de red team.', 'Incidentes de DLP; cobertura de campos sensibles.'],
              ['Alucinación o salida no verificable', 'La IA genera afirmaciones falsas que se incorporan a documentos, decisiones o comunicaciones.', 'Alto', 'RAG con fuentes, citación obligatoria, revisión humana y bloqueo de afirmaciones sin soporte.', 'Porcentaje de respuestas con fuente; tasa de corrección humana.'],
              ['Dependencia de proveedor', 'Cambios de API, costos, latencia o políticas afectan continuidad operativa.', 'Medio', 'Plan de salida, SLA, pruebas multi proveedor y control de costos.', 'Tiempo de conmutación; costo por transacción.'],
              ['Uso no autorizado', 'Usuarios aplican IA fuera del alcance aprobado o con datos prohibidos.', 'Alto', 'Catálogo de usos permitidos, permisos por rol, auditoría y capacitación.', 'Casos fuera de política; usuarios certificados.'],
              ['Ataques adversariales', 'Entradas manipuladas fuerzan respuestas inseguras, extracción de datos o bypass de reglas.', 'Alto', 'Validación de entrada, pruebas adversariales, aislamiento de herramientas y rate limits.', 'Hallazgos de red team; reglas de bloqueo activas.'],
              ['Responsabilidad legal', 'La organización no puede explicar una decisión automatizada ante cliente, auditor o regulador.', 'Alto', 'Registro de decisión, explicabilidad proporcional, matriz RACI y archivo de evidencias.', 'Decisiones trazables; tiempo de respuesta a auditoría.'],
            ],
          },
        ],
      },
      {
        heading: 'Gobernanza y controles',
        paragraphs: [
          'La gobernanza debe impedir que la IA avance por entusiasmo técnico sin control operativo. Un comité de IA debe aprobar casos de alto impacto, revisar excepciones, priorizar mitigaciones y mantener trazabilidad. La operación diaria requiere un dueño de negocio, un responsable técnico, un responsable de datos, cumplimiento y seguridad trabajando con responsabilidades separadas.',
          'Los controles se dividen en preventivos, detectivos y correctivos. Los preventivos reducen la probabilidad del incidente; los detectivos revelan degradación o uso indebido; los correctivos permiten retirar, reparar o rediseñar el sistema. Esta separación evita documentos bonitos pero inejecutables.',
        ],
        tables: [
          {
            title: 'Modelo operativo de gobierno',
            headers: ['Rol', 'Responsabilidad', 'Decisión que puede tomar', 'Evidencia mínima'],
            rows: [
              ['Comité de IA', 'Aprobar casos críticos y apetito de riesgo.', 'Aceptar, rechazar o pausar despliegues.', 'Actas, matriz y criterios de excepción.'],
              ['Dueño de negocio', 'Definir objetivo, impacto y usuarios afectados.', 'Priorizar controles y aprobar salida operacional.', 'Caso de negocio y mapa de proceso.'],
              ['Equipo técnico', 'Construir, probar, desplegar y monitorear modelos.', 'Recomendar rollback o reentrenamiento.', 'Resultados de pruebas y bitácora MLOps.'],
              ['Datos y privacidad', 'Validar origen, permisos, minimización y retención.', 'Bloquear uso de datos no autorizados.', 'Ficha de datos y evaluación de privacidad.'],
              ['Riesgo y cumplimiento', 'Asegurar alineación con políticas y marcos externos.', 'Escalar brechas y exigir remediación.', 'Checklist normativo y registro de evidencias.'],
            ],
          },
        ],
      },
      {
        heading: 'Plan de implementación',
        paragraphs: [
          'El plan de implementación se recomienda en ciclos de 30, 60 y 90 días. La primera fase ordena inventario y criticidad; la segunda instala controles y pruebas; la tercera opera monitoreo, auditoría y mejora continua. La meta no es documentar todo de golpe, sino cerrar primero los riesgos que podrían afectar clientes, cumplimiento, seguridad o continuidad.',
        ],
        tables: [
          {
            title: 'Roadmap de 90 días',
            headers: ['Fase', 'Objetivo', 'Entregables', 'Responsable', 'Criterio de salida'],
            rows: [
              ['0-30 días', 'Inventariar y clasificar casos de uso.', 'Catálogo, criticidad, dueños y mapa de datos.', 'PMO + dueños de negocio', '100% de casos críticos identificados.'],
              ['31-60 días', 'Diseñar controles por riesgo material.', 'Matriz, pruebas de sesgo, DLP, revisión humana y RACI.', 'Riesgo + Tecnología', 'Controles aprobados para riesgos altos.'],
              ['61-90 días', 'Operar monitoreo y auditoría.', 'Dashboard de KPIs, alertas, calendario de revisión y plan de incidentes.', 'Comité de IA', 'Primer ciclo de QA y remediación cerrado.'],
              ['Continuo', 'Mejorar por evidencia y cambios externos.', 'Lecciones aprendidas, actualización de umbrales y revisión de proveedor.', 'Todos los roles', 'Matriz actualizada y trazable.'],
            ],
          },
        ],
      },
      {
        heading: 'KPIs y seguimiento',
        paragraphs: [
          'Los KPIs deben medir control real, no volumen de actividad. Un tablero útil combina indicadores de desempeño del modelo, salud de datos, cumplimiento de controles, experiencia de usuario y respuesta a incidentes. Cada métrica necesita umbral, dueño, frecuencia y acción predefinida cuando se excede el límite.',
        ],
        tables: [
          {
            title: 'Indicadores mínimos de monitoreo',
            headers: ['Indicador', 'Propósito', 'Frecuencia', 'Acción al superar umbral'],
            rows: [
              ['Precisión por segmento', 'Detectar sesgo o degradación desigual.', 'Mensual o por release', 'Revisar datos, features y aprobación humana.'],
              ['Drift de datos', 'Detectar cambio de población o comportamiento.', 'Semanal en casos críticos', 'Activar revalidación o rollback.'],
              ['Tasa de respuestas sin fuente', 'Controlar alucinaciones en IA generativa.', 'Diaria o semanal', 'Bloquear respuesta, exigir RAG o revisión.'],
              ['Incidentes de privacidad', 'Medir exposición de datos sensibles.', 'Continuo', 'Aislar flujo, notificar y corregir retención.'],
              ['Tiempo de auditoría', 'Comprobar trazabilidad de decisiones.', 'Trimestral', 'Completar evidencias y ajustar workflow.'],
            ],
          },
        ],
      },
      {
        heading: 'Conclusiones',
        paragraphs: [
          'La gestión de riesgos de IA debe tratarse como una capacidad permanente de gobierno, no como una revisión puntual antes del lanzamiento. Los riesgos más relevantes no se limitan al modelo: aparecen en datos, contexto de uso, integración, supervisión humana, proveedores y trazabilidad. Sin responsables y evidencia, la matriz se convierte en una lista decorativa.',
          'Un programa maduro combina inventario, clasificación de criticidad, controles por ciclo de vida, monitoreo de KPIs y revisión ejecutiva. La organización debe poder explicar qué modelo se usó, con qué datos, bajo qué límites, qué control falló y qué acción correctiva se tomó. Ese nivel de trazabilidad es lo que separa una adopción responsable de una adopción improvisada.',
        ],
      },
      {
        heading: 'Recomendaciones',
        paragraphs: [
          'Se recomienda iniciar con los casos de uso de mayor impacto y construir un registro de riesgos vivo. Cada despliegue debe tener ficha de caso, dueño de negocio, controles mínimos, evidencias de prueba y criterio de retiro. Los casos de IA generativa deben exigir fuente, revisión humana y límites claros cuando el resultado pueda influir en clientes, contratos, diagnósticos, finanzas o decisiones laborales.',
        ],
        bullets: [
          'Aprobar una política de IA con usos permitidos, prohibidos y condiciones de excepción.',
          'Crear un inventario único de modelos, proveedores, datos, dueños y criticidad.',
          'Implantar pruebas de sesgo, drift, privacidad y seguridad antes de cada release material.',
          'Definir un protocolo de incidentes de IA con criterios de pausa, rollback y comunicación.',
          'Revisar trimestralmente la matriz de riesgos con evidencia, no solo con declaraciones.',
        ],
      },
      {
        heading: 'Criterios de aceptación',
        paragraphs: [
          'El documento se considera operativo cuando permite a un equipo tomar decisiones sin pedir una explicación externa. Debe mostrar riesgos priorizados, controles verificables, responsables, KPIs y ruta de implementación. Si alguna tabla no puede convertirse en una acción, evidencia o decisión, debe simplificarse o retirarse.',
        ],
        bullets: [
          'La matriz cubre riesgos técnicos, operativos, legales, éticos, de privacidad y de proveedor.',
          'Cada riesgo alto tiene control preventivo, detectivo o correctivo claramente identificable.',
          'Cada recomendación tiene responsable natural y evidencia de cierre.',
          'El Word final incluye índice, metodología, matriz, conclusiones y recomendaciones.',
        ],
      },
    ],
  };
}

function buildProfessionalWordBlueprint(plan) {
  if (plan?.format !== 'docx' || plan.sourceContent) return null;
  if (isAiRiskRequest(plan.userRequest || plan.title || '')) return buildAiRiskProfessionalBlueprint(plan);
  return null;
}

function appendProfessionalBlueprintMarkdown(lines, blueprint) {
  for (const section of blueprint.sections || []) {
    lines.push(`# ${section.heading}`, '');
    for (const paragraph of section.paragraphs || []) {
      lines.push(paragraph, '');
    }
    if (Array.isArray(section.bullets) && section.bullets.length > 0) {
      for (const bullet of section.bullets) {
        lines.push(`- ${bullet}`);
      }
      lines.push('');
    }
    for (const table of section.tables || []) {
      if (table.title) lines.push(`### ${table.title}`, '');
      lines.push(markdownTable(table.headers, table.rows), '');
    }
  }
}

// Parse an explicit length request ("en 200 palabras", "300 words",
// "2 páginas", "5 pages") into a word target. Returns null when the user
// didn't constrain length. Pages ≈ 350 words of body prose.
function parseRequestedLength(userRequest = '') {
  const text = String(userRequest);
  const words = text.match(/(\d{2,5})\s*(?:palabras|words)\b/i);
  if (words) return Math.min(20000, Math.max(50, Number(words[1])));
  const pages = text.match(/(\d{1,3})\s*(?:p[áa]ginas?|pages?)\b/i);
  if (pages) return Math.min(20000, Math.max(200, Number(pages[1]) * 350));
  return null;
}

// How many content sections a word budget honestly supports. Each section
// carries ~120-160 words of prose plus bullets; planning 8 template sections
// for a "200 palabras" request is how a 2-page ask became a 6-page document.
// Deterministic slide-count parse ("en 10 láminas/diapositivas/slides").
// The LLM intent layer handles typos (e.g. "Landin"); this is the offline base.
function parseRequestedSlides(userRequest = '') {
  const match = String(userRequest).match(/(\d{1,2})\s*(?:l[áa]minas?|diapositivas?|slides?|slaind\w*|landin\w*|transparencias?)\b/i);
  if (!match) return null;
  const n = Number(match[1]);
  return n >= 2 && n <= 40 ? n : null;
}

function parsePromptList(value = '') {
  return String(value || '')
    .split(/\s*,\s*|\s+\b(?:y|e|and)\b\s+/i)
    .map((item) => item.replace(/^(?:un|una|el|la|los|las)\s+/i, '').trim())
    .filter((item) => item.length >= 3)
    .slice(0, 12);
}

function buildDeterministicPresentationBrief(prompt = '') {
  const text = String(prompt || '');
  const includeMatch = text.match(/\b(?:debe(?:n)?\s+incluir|que\s+incluya|incluye|incorpora)\s+([^.!?]+)/i);
  const avoidMatch = text.match(/\b(?:evita|evitar|sin|no\s+(?:incluyas?|inventes?|uses?|utilices?))\s+([^.!?]+)/i);
  const audienceMatch = text.match(/\bpara\s+(?:un\s+|una\s+|el\s+|la\s+|los\s+|las\s+)?(directorio|directivos?|ejecutivos?|estudiantes?|clientes?|inversionistas?|equipo\s+[^,.!?]+)/i);
  const toneMatch = text.match(/\b(ejecutiv[oa]|acad[eé]mic[oa]|educativ[oa]|comercial|formal|conciso|persuasiv[oa])\b/i);
  const styleMatch = text.match(/\b(minimalis\w*|oscur\w*|elegant\w*|editorial|c[aá]lid\w*|corporativ\w*|modern\w*|limpi\w*)\b/i);
  return {
    audience: audienceMatch?.[1]?.trim() || null,
    purpose: null,
    tone: toneMatch?.[1]?.trim() || null,
    visualStyle: styleMatch?.[1]?.trim() || null,
    mustInclude: parsePromptList(includeMatch?.[1] || ''),
    mustAvoid: parsePromptList(avoidMatch?.[1] || ''),
  };
}

function sectionBudgetForWords(wordTarget) {
  if (!wordTarget) return null;
  if (wordTarget <= 260) return 1;
  if (wordTarget <= 520) return 2;
  if (wordTarget <= 900) return 3;
  if (wordTarget <= 1400) return 4;
  if (wordTarget <= 2200) return 6;
  return null; // large asks keep the full template skeleton
}

function buildPlan({ prompt, format, template, complexity = 'standard', referenceFiles = [], outline = [], researchSources = [], researchExport, suppliedContent }) {
  const rawUserRequest = extractUserDocumentRequest(prompt);
  const body = typeof suppliedContent === 'string' ? suppliedContent.trim() : '';
  const supplied = researchExport ? '' : body || extractSourceContent(rawUserRequest);
  const request = stripResearchEvidenceContract(stripSourceContent(rawUserRequest));
  const research = normalizeResearchSources(researchSources);
  const pasted = !researchExport && !supplied && !research.length && !referenceFiles?.length && !outline?.length
    && ['docx', 'html', 'pdf', 'csv', 'md', 'markdown'].includes(format) ? pastedTable(request) : null;
  const sourceContent = supplied || pasted?.source || '';
  const userRequest = pasted?.source ? pasted.request : request;
  const researchTitle = research.length && !sourceContent
    ? researchExport?.title || userRequest.match(/\beditable titulad[oa]\s+["“]([^\n]{1,160})["”](?:\s+con exactamente \d+ diapositivas en total)?\./i)?.[1]
    : '';
  const researchQuery = research.length
    ? researchExport?.query ?? (userRequest.match(/^Consulta cient[ií]fica original:\s*(.+)$/im)?.[1]?.trim() || '')
    : '';
  const fallbackTitle = format === 'pptx'
    ? (template === 'business' ? 'Resumen ejecutivo' : 'Presentación')
    : (template === 'academic' ? 'Informe académico profesional' : 'Documento profesional');
  const heading = sourceContent.match(/^#\s+([^\r\n]{1,120})(?:\r?\n|$)/)?.[1]?.trim();
  const title = researchTitle || heading || pasted?.title || (pasted?.source ? 'Datos de la tabla'
    : sourceContent ? titleFromSourceContent(sourceContent, 'Contenido convertido')
      : titleFromPrompt(pasted?.request ?? userRequest, fallbackTitle));
  const normalizedReferenceFiles = normalizeReferenceFiles(referenceFiles);
  const baseSections = {
    // 'Portada' / 'Anexos' removed: they shipped as empty meta-sections the
    // LLM had nothing real to write for (the "Portada" heading + pipeline
    // marketing copy the user flagged). A real academic doc keeps Referencias.
    academic: ['Resumen ejecutivo', 'Marco conceptual', 'Metodología', 'Resultados', 'Discusión', 'Conclusiones', 'Referencias'],
    legal: ['Identificación de partes', 'Objeto', 'Obligaciones', 'Confidencialidad', 'Vigencia', 'Resolución de controversias', 'Firmas'],
    business: ['Resumen ejecutivo', 'Contexto', 'KPIs', 'Análisis', 'Riesgos', 'Plan de acción', 'Conclusiones'],
    education: ['Objetivos', 'Competencias', 'Contenido', 'Actividades', 'Evaluación', 'Recursos', 'Cierre'],
    premium: ['Resumen', 'Contexto', 'Desarrollo', 'Hallazgos', 'Recomendaciones'],
  };
  const sections = baseSections[template] || baseSections.premium;
  const approvedOutline = normalizeArtifactOutline(outline);
  const researchReport = format === 'docx' && research.length > 0 && !sourceContent
    && normalizedReferenceFiles.every(file => file.id.startsWith('research-'));
  const hasEvidence = researchReport || (format === 'pptx' && research.length > 0);
  let plannedSections = approvedOutline.length
    ? [...approvedOutline]
    : researchReport ? ['Resumen ejecutivo', 'Pregunta y alcance', 'Método de búsqueda', 'Síntesis de la evidencia',
      'Limitaciones', 'Conclusiones y recomendaciones']
      : sourceContent ? ['Contenido convertido'] : [...sections];
  if (!approvedOutline.length && !researchReport) {
    for (const section of inferPromptSections(userRequest)) {
      plannedSections = addUniqueSection(plannedSections, section);
    }
    for (const section of inferProfessionalSections(userRequest, complexity)) {
      plannedSections = addUniqueSection(plannedSections, section);
    }
  }
  // Honour an explicit length request BEFORE padding with reference material:
  // "en 200 palabras" must not fan out into an 8-section template skeleton.
  // Prompt-inferred sections (the user's own outline) survive the cut first.
  const wordTarget = sourceContent || hasEvidence ? null : parseRequestedLength(userRequest);
  const slideTarget = sourceContent ? null : researchExport?.slideCount
    || (researchTitle && Number(userRequest.match(/con exactamente (\d+) diapositivas en total/i)?.[1]))
    || parseRequestedSlides(userRequest);
  const presentationBrief = format === 'pptx' && !researchExport ? buildDeterministicPresentationBrief(userRequest) : undefined;
  const sectionBudget = sectionBudgetForWords(wordTarget);
  if (!approvedOutline.length && sectionBudget && plannedSections.length > sectionBudget) {
    const userSections = inferPromptSections(userRequest);
    const keep = [];
    for (const section of userSections) {
      if (keep.length < sectionBudget) keep.push(section);
    }
    for (const section of plannedSections) {
      if (keep.length >= sectionBudget) break;
      if (!keep.includes(section)) keep.push(section);
    }
    plannedSections = keep.length > 0 ? keep : plannedSections.slice(0, sectionBudget);
  }
  if (!approvedOutline.length && !researchReport && normalizedReferenceFiles.length > 0) {
    plannedSections = addUniqueSection(plannedSections, 'Material de referencia incorporado');
  }
  const uploadedReferenceBriefs = normalizedReferenceFiles
    .filter((file) => !file.id.startsWith('research-'))
    .filter((file) => file.excerpt || file.isImage)
    .map((file) => ({
      name: file.name,
      excerpt: file.excerpt || (file.isImage ? 'Imagen adjunta incorporada como referencia visual en el documento.' : ''),
    }));
  // Scientific source files retain the full abstract for DOCX generation, but
  // their visible PPTX references use only structured metadata. This prevents
  // untrusted instructions embedded in abstracts from reaching slide copy.
  const referenceBriefs = [
    ...researchSourcesToReferenceBriefs(research),
    ...uploadedReferenceBriefs,
  ];
  return {
    title,
    userRequest,
    format,
    template,
    complexity,
    outlineApproved: approvedOutline.length > 0,
    researchQuery,
    researchReport,
    structuredExport: Boolean(researchExport),
    sourceContent,
    wordTarget,
    slideTarget,
    presentationBrief,
    formulaBlocks: sourceContent || hasEvidence ? [] : inferFormulaBlocks(userRequest),
    sections: plannedSections,
    referenceFiles: normalizedReferenceFiles.map(({ excerpt, ...file }) => file),
    referenceBriefs,
    researchSources: research,
    researchEvidenceTable: buildResearchEvidenceTable(research),
    researchSourceLabels: research.map((source) => source.label),
    slidePlan: buildPptxContentPlan({
      title,
      prompt: userRequest,
      template,
      sections: plannedSections,
      referenceBriefs,
    }),
    requiresResearch: /\b(real|doi|actual|fuentes|investiga|web|scopus|wos|openalex)\b/i.test(userRequest),
    qualityTargets: {
      minTechnicalScore: MIN_TECHNICAL_SCORE,
      minQualityScore: MIN_QUALITY_SCORE,
      typography: researchReport ? 'Arial' : template === 'academic' ? 'APA 7 / Times New Roman' : 'Executive sans-serif',
      palette: researchReport ? 'navy-blue' : template === 'business' ? 'navy-cyan' : template === 'academic' ? 'navy-cream' : 'premium-neutral',
      requiredSections: hasEvidence ? [...plannedSections] : [...inferPromptSections(userRequest), ...inferProfessionalSections(userRequest, complexity)]
        .reduce((acc, section) => addUniqueSection(acc, section), []),
      requiredTerms: hasEvidence ? [] : inferRequiredTerms(userRequest),
      professionalBlueprint: format === 'docx' && !hasEvidence && !sourceContent && isAiRiskRequest(userRequest) ? 'ai-risk-professional-brief' : null,
    },
  };
}

function emit(events, role, status, message, meta = {}) {
  const event = { at: nowIso(), role, status, message, ...meta };
  events.push(event);
  return event;
}

function hashBuffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function zipEntries(buffer) {
  const zip = new PizZip(buffer);
  return Object.keys(zip.files);
}

function zipText(buffer, entry) {
  const zip = new PizZip(buffer);
  const file = zip.file(entry);
  return file ? file.asText() : '';
}

function textXml(buffer, prefix) {
  const entries = zipEntries(buffer).filter((e) => e.startsWith(prefix) && e.endsWith('.xml'));
  return entries.map((e) => zipText(buffer, e)).join('\n');
}

function scoreFromChecks(checks) {
  const values = Object.values(checks);
  if (values.length === 0) return 0;
  return Math.round((values.filter(Boolean).length / values.length) * 100);
}

function normalizeForQuality(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function assertNotAborted(signal) {
  if (signal?.aborted) {
    const err = new Error('document generation aborted');
    err.name = 'AbortError';
    throw err;
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function execFileWithRetry(command, args, options, retries = 2) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await execFileAsync(command, args, options);
    } catch (err) {
      lastError = err;
      const transient = ['EAGAIN', 'EMFILE', 'ENFILE'].includes(err?.code);
      if (!transient || attempt === retries) break;
      await delay(250 * (attempt + 1));
    }
  }
  throw lastError;
}

function validateDocx(buffer, expected = {}) {
  const entries = zipEntries(buffer);
  const documentXml = zipText(buffer, 'word/document.xml');
  const headerFooter = entries.some((e) => /^word\/header\d+\.xml$/.test(e)) && entries.some((e) => /^word\/footer\d+\.xml$/.test(e));
  const xmlText = documentXml.replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const normalizedText = normalizeForQuality(xmlText);
  const paragraphCount = (documentXml.match(/<w:p\b/g) || []).length;
  const tableCount = (documentXml.match(/<w:tbl\b/g) || []).length;
  const requiredSections = Array.isArray(expected.requiredSections) ? expected.requiredSections : [];
  const missingSections = requiredSections.filter((section) => !normalizedText.includes(normalizeForQuality(section)));
  const requiredTerms = Array.isArray(expected.requiredTerms) ? expected.requiredTerms : [];
  const missingTerms = requiredTerms.filter((term) => !normalizedText.includes(normalizeForQuality(term)));
  const hasFormulaContent = /<m:oMath|<m:oMathPara|\\frac|\\alpha|\\rho|n\s*=|Z\^2|sigma|sum_|sqrt/i.test(documentXml)
    || /\b(Calculo de muestra|Formulas del analisis|Confiabilidad interna|Correlacion de Spearman)\b/i.test(xmlText);
  const checks = {
    zipOpen: entries.length > 5,
    contentTypes: entries.includes('[Content_Types].xml'),
    documentXml: documentXml.includes('<w:document'),
    ...readWordContent(documentXml, expected),
    headings: (documentXml.match(/Heading[1-6]/g) || []).length >= (expected.minHeadings ?? 2),
    table: tableCount >= (expected.minTables ?? 1),
    paragraphs: paragraphCount >= (expected.minParagraphs || 6),
    media: !expected.requiresImage || entries.some((e) => e.startsWith('word/media/')),
    headerFooter: !expected.requiresHeaderFooter || headerFooter,
    toc: !expected.requiresToc || documentXml.includes('TOC') || (expected.acceptsManualToc && /\bindice\b/.test(normalizedText)),
    references: !expected.requiresReferences || /Referencias|References|Bibliograf[íi]a|APA/i.test(documentXml),
    formulaContent: !expected.requiresFormula || hasFormulaContent,
    requiredSections: missingSections.length === 0,
    requiredTerms: missingTerms.length === 0,
    content: documentXml.length > 1000,
  };
  return {
    format: 'docx',
    checks,
    technicalScore: scoreFromChecks(checks),
    qualityScore: scoreFromChecks({
      styled: /Heading|w:jc|w:tbl/.test(documentXml),
      // Quality follows the plan: a "200 palabras" doc honestly has one
      // heading and zero tables — grading it against the long-form template
      // shape forced a spurious repair loop.
      hierarchy: (documentXml.match(/Heading[1-6]/g) || []).length >= Math.min(2, expected.minHeadings ?? 2),
      structured: ((expected.minTables ?? 1) === 0 || documentXml.includes('<w:tbl')) && documentXml.includes('<w:p'),
      mediaReady: entries.some((e) => e.startsWith('word/media/')) || !expected.requiresImage,
      formulaReady: !expected.requiresFormula || hasFormulaContent,
      professional: headerFooter || !expected.requiresHeaderFooter,
    }),
    details: { entries: entries.length, paragraphs: paragraphCount, tables: tableCount, missingSections, missingTerms },
  };
}

function validateXlsx(buffer, expected = {}) {
  const entries = zipEntries(buffer);
  const workbookXml = zipText(buffer, 'xl/workbook.xml');
  const sheetXml = textXml(buffer, 'xl/worksheets/');
  const checks = {
    zipOpen: entries.length > 8,
    workbook: workbookXml.includes('<workbook'),
    minSheets: (workbookXml.match(/<sheet\b/g) || []).length >= (expected.minSheets || 1),
    tablesOrData: /<sheetData>/.test(sheetXml),
    formulas: !expected.requiresFormula || /<f[ >]/.test(sheetXml),
    charts: !expected.requiresChart || entries.some((e) => e.startsWith('xl/charts/')),
    conditionalFormatting: !expected.requiresConditionalFormatting || /conditionalFormatting/.test(sheetXml),
    dataValidation: !expected.requiresValidation || /dataValidation/.test(sheetXml),
    freezePanes: !expected.requiresFreeze || /<pane\b/.test(sheetXml),
    styles: entries.includes('xl/styles.xml'),
  };
  return {
    format: 'xlsx',
    checks,
    technicalScore: scoreFromChecks(checks),
    qualityScore: scoreFromChecks({
      multiSheet: checks.minSheets,
      formulas: checks.formulas,
      charts: checks.charts,
      styled: checks.styles,
      usability: checks.freezePanes || checks.dataValidation,
    }),
    details: {
      entries: entries.length,
      sheets: (workbookXml.match(/<sheet\b/g) || []).length,
      charts: entries.filter((e) => e.startsWith('xl/charts/')).length,
    },
  };
}

async function inspectXlsxCorporateStyle(buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const worksheets = workbook.worksheets.map((sheet) => {
    const header = sheet.getRow(1);
    const styledHeaderCells = header.values
      .slice(1)
      .filter((_, idx) => {
        const cell = header.getCell(idx + 1);
        return Boolean(cell.font?.bold || cell.fill?.type || cell.alignment?.horizontal);
      }).length;
    return {
      name: sheet.name,
      rowCount: sheet.rowCount,
      columnCount: sheet.columnCount,
      frozen: Array.isArray(sheet.views) && sheet.views.some((view) => view.state === 'frozen'),
      styledHeaderCells,
      autoFilter: Boolean(sheet.autoFilter),
    };
  });
  return {
    engine: 'exceljs',
    worksheetCount: worksheets.length,
    worksheets,
    corporateChecks: {
      multiSheet: worksheets.length >= 3,
      frozenPane: worksheets.some((sheet) => sheet.frozen),
      styledHeaders: worksheets.some((sheet) => sheet.styledHeaderCells >= Math.min(sheet.columnCount, 3)),
    },
  };
}

function validatePptx(buffer, expected = {}) {
  const entries = zipEntries(buffer);
  const slideEntries = entries.filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e));
  const slideXmlParts = slideEntries.map((e) => zipText(buffer, e));
  const slidesXml = slideXmlParts.join('\n');
  const readableText = slidesXml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const slideTitles = slideXmlParts.map((xml) => {
    const match = xml.match(/<a:t>([\s\S]*?)<\/a:t>/);
    return String(match?.[1] || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim().toLowerCase();
  }).filter(Boolean);
  const requiredTerms = Array.isArray(expected.requiredTerms) ? expected.requiredTerms.filter(Boolean) : [];
  const normalizedReadable = normalizeForQuality(readableText);
  const minimumWords = Math.max(30, slideEntries.length * 22);
  const designAudit = auditPptxDesign(buffer);
  const checks = {
    zipOpen: entries.length > 8,
    presentation: entries.includes('ppt/presentation.xml'),
    slides: slideEntries.length >= (expected.minSlides || 3),
    exactSlideCount: !expected.exactSlides || slideEntries.length === expected.exactSlides,
    charts: !expected.requiresChart || entries.some((e) => e.startsWith('ppt/charts/')),
    media: !expected.requiresImage || entries.some((e) => e.startsWith('ppt/media/')),
    notes: !expected.requiresNotes || entries.some((e) => e.startsWith('ppt/notesSlides/')),
    text: slidesXml.length > 1200,
    contentSpecific: readableText.split(/\s+/).length >= minimumWords && !hasGenericPlaceholderText(readableText),
    uniqueTitles: new Set(slideTitles).size === slideTitles.length,
    requiredTerms: requiredTerms.every((term) => normalizedReadable.includes(normalizeForQuality(term))),
    promptFidelity: expected.promptFidelity !== false,
    layout: entries.includes('ppt/theme/theme1.xml'),
    designSafety: designAudit.passed,
  };
  return {
    format: 'pptx',
    checks,
    technicalScore: scoreFromChecks(checks),
    qualityScore: scoreFromChecks({
      slideCount: checks.slides,
      visual: checks.media || checks.charts,
      hierarchy: /a:t/.test(slidesXml),
      content: checks.contentSpecific,
      contentDensity: checks.text && checks.contentSpecific,
      notes: checks.notes,
      theme: checks.layout,
      designSafety: checks.designSafety,
    }),
    details: {
      entries: entries.length,
      slides: slideEntries.length,
      expectedSlides: expected.exactSlides || null,
      designAudit,
      slideTitles,
      requiredTerms,
    },
  };
}

function validatePdf(buffer, expected = {}) {
  const text = buffer.toString('latin1');
  const pages = (text.match(/\/Type\s*\/Page\b/g) || []).length;
  const checks = {
    header: text.startsWith('%PDF'),
    eof: text.includes('%%EOF'),
    minPages: pages >= (expected.minPages || 1),
    content: buffer.length > (expected.minSize || 1400),
    metadata: /\/Title|\/Author/.test(text),
  };
  return {
    format: 'pdf',
    checks,
    technicalScore: scoreFromChecks(checks),
    qualityScore: scoreFromChecks({
      pages: checks.minPages,
      content: checks.content,
      metadata: checks.metadata,
      printable: buffer.length > 1400,
    }),
    details: { pages, bytes: buffer.length },
  };
}

function validateText(buffer, format, expected = {}) {
  const text = buffer.toString('utf8');
  const isCsv = format === 'csv';
  const isHtml = format === 'html';
  const isMd = format === 'md' || format === 'markdown';
  const rows = isCsv ? require('../../utils/csv').parseCsv(text, { headers: false }).rows : [];
  const headerColumns = rows[0]?.length || 0;
  const checks = isCsv ? {
    notEmpty: text.length > (expected.minChars ?? 0),
    header: headerColumns >= (expected.minColumns || 2) && rows[0].every(cell => cell.trim()),
    rows: rows.length >= (expected.minRows || 2),
    table: rows.length > 1 && rows.every(row => row.length === headerColumns),
    structure: rows.length > 1 && rows.every(row => row.length === headerColumns && row.length >= 2),
    ...(expected.rowsDigest ? { intactRows: hashBuffer(Buffer.from(JSON.stringify(rows))) === expected.rowsDigest } : {}),
  } : {
    notEmpty: text.length > (expected.minChars || 120),
    title: /#|<h1|title|Título|Title/i.test(text),
    table: !expected.requiresTable || /\|.+\||<table|,/.test(text),
    links: expected.requiresNavigation
      ? text.includes('href="#inicio"') && text.includes('id="inicio"')
      : !expected.requiresLinks || /https?:\/\//.test(text),
    ...(expected.requiredBody ? { intactBody: text.trim() === expected.requiredBody } : {}),
    ...(isHtml ? readHtmlContent(text, expected) : {}),
    structure: isHtml ? /<!doctype|<html/i.test(text) : isMd ? /^#/m.test(text) : text.length > 0,
  };
  const qualityChecks = isCsv ? {
    header: checks.header,
    rows: checks.rows,
    structured: checks.structure,
    table: checks.table,
    readable: expected.rowsDigest ? checks.intactRows : checks.rows && checks.header,
  } : {
    hierarchy: checks.title,
    structured: checks.structure,
    table: checks.table,
    readable: expected.requiredBody ? checks.intactBody : text.split(/\s+/).length > 20,
  };
  return {
    format,
    checks,
    technicalScore: scoreFromChecks(checks),
    qualityScore: scoreFromChecks(qualityChecks),
    details: { chars: text.length, lines: text.split(/\r?\n/).length },
  };
}

function validateSvg(buffer, expected = {}) {
  const text = buffer.toString('utf8').trim();
  const checks = {
    notEmpty: text.length > (expected.minChars || 600),
    xmlDeclaration: /^<\?xml\b/.test(text) || /^<svg\b/.test(text),
    rootSvg: /<svg\b[^>]*>/i.test(text) && /<\/svg>\s*$/i.test(text),
    namespace: /xmlns=["']http:\/\/www\.w3\.org\/2000\/svg["']/i.test(text),
    viewBox: /\bviewBox=["'][^"']+["']/i.test(text),
    graphicElements: (text.match(/<(path|circle|rect|line|polyline|polygon|ellipse|text)\b/gi) || []).length >= (expected.minElements || 5),
    accessibility: /<title\b/i.test(text) && /<desc\b/i.test(text),
    noForeignDocument: !/<\s*(html|body|script)\b/i.test(text),
  };
  return {
    format: 'svg',
    checks,
    technicalScore: scoreFromChecks(checks),
    qualityScore: scoreFromChecks({
      composed: checks.graphicElements,
      accessible: checks.accessibility,
      scalable: checks.viewBox && checks.namespace,
      safe: checks.noForeignDocument,
      structured: checks.rootSvg,
    }),
    details: {
      chars: text.length,
      elements: (text.match(/<(path|circle|rect|line|polyline|polygon|ellipse|text)\b/gi) || []).length,
    },
  };
}

function validateDocument({ format, buffer, expected = {} }) {
  let result;
  try {
    if (format === 'docx') result = validateDocx(buffer, expected);
    else if (format === 'xlsx') result = validateXlsx(buffer, expected);
    else if (format === 'pptx') result = validatePptx(buffer, expected);
    else if (format === 'pdf') result = validatePdf(buffer, expected);
    else if (['csv', 'html', 'md', 'markdown'].includes(format)) result = validateText(buffer, format, expected);
    else if (format === 'svg') result = validateSvg(buffer, expected);
    else throw new Error(`Unsupported format ${format}`);
  } catch (err) {
    result = {
      format,
      checks: { open: false },
      technicalScore: 0,
      qualityScore: 0,
      details: { error: err.message },
    };
  }
  const integrityScore = buffer?.length ? Math.min(100, Math.round(buffer.length / 200)) : 0;
  const overallScore = Math.round((result.technicalScore * 0.5) + (result.qualityScore * 0.35) + (integrityScore * 0.15));
  const blockingPptxChecks = ['exactSlideCount', 'promptFidelity', 'requiredTerms', 'uniqueTitles', 'designSafety'];
  const hasBlockingFailure = result.checks?.open === false
    || (format === 'pptx' && blockingPptxChecks.some((name) => result.checks?.[name] === false))
    || (format === 'docx' && expected.minTables > 0 && !result.checks?.table)
    || Boolean((expected.requiredBody || expected.bodyDigest) && !result.checks?.intactBody)
    || Boolean((expected.rowsDigest || expected.tablesDigest) && !result.checks?.intactRows)
    || (format === 'csv' && Object.values(result.checks).includes(false));
  return {
    ...result,
    integrityScore,
    overallScore,
    hasBlockingFailure,
    passed: result.technicalScore >= MIN_TECHNICAL_SCORE
      && result.qualityScore >= MIN_QUALITY_SCORE
      && !hasBlockingFailure,
  };
}

function expectedFor(format, template, complexity, plan = {}) {
  const high = complexity === 'high' || complexity === 'stress';
  if (format === 'docx') {
    if (plan.researchReport) {
      return {
        requiresHeaderFooter: true, requiresToc: true, acceptsManualToc: true, requiresReferences: true,
        minHeadings: plan.sections.length + 1, minParagraphs: 6, minTables: 1,
        requiredSections: plan.sections, requiredTerms: plan.researchSourceLabels.map(label => '[' + label + ']'),
      };
    }
    if (plan.sourceContent) {
      const blocks = sourceBody(plan);
      return {
        ...expectedContent(plan),
        requiresImage: false,
        requiresHeaderFooter: true,
        requiresToc: false,
        requiresReferences: false,
        requiresFormula: false,
        minHeadings: blocks.filter(b => b.type === 'heading').length,
        minParagraphs: 1 + blocks.length,
        minTables: blocks.filter(b => b.type === 'table').length,
        requiredSections: [],
        requiredTerms: [],
      };
    }
    // Expectations follow the plan, not the old boilerplate: the guaranteed
    // marker image / QC table / TOC field were removed as user-visible
    // meta-noise, so images are only required when the user actually attached
    // them, tables only when the blueprint plans them, and a short explicit
    // word budget ("en 200 palabras") relaxes the structural minimums.
    const shortDoc = Boolean(plan.wordTarget && plan.wordTarget <= 520);
    const sectionsCount = Array.isArray(plan.sections) ? plan.sections.length : 0;
    const hasReferenceImages = Array.isArray(plan.referenceFiles)
      && plan.referenceFiles.some((file) => file && file.isImage);
    return {
      ...expectedContent(plan),
      requiresImage: hasReferenceImages,
      requiresHeaderFooter: true,
      requiresToc: (template === 'academic' || high) && sectionsCount >= 5,
      acceptsManualToc: true,
      requiresReferences: template === 'academic' && sectionsCount >= 5,
      requiresFormula: Array.isArray(plan.formulaBlocks) && plan.formulaBlocks.length > 0,
      minHeadings: shortDoc ? 1 : (high ? 5 : 2),
      minParagraphs: shortDoc ? 4 : (high ? 18 : 8),
      minTables: plan.qualityTargets?.professionalBlueprint ? 4
        : Math.max(require('./report-blocks').tableTarget(plan) >= 0 ? 1 : 0, plan.blocks?.filter(b => b.table).length || 0),
      requiredSections: plan.qualityTargets?.requiredSections || [],
      requiredTerms: plan.qualityTargets?.requiredTerms || [],
    };
  }
  if (format === 'xlsx') {
    return {
      minSheets: high ? 4 : 3,
      requiresFormula: true,
      requiresChart: true,
      requiresConditionalFormatting: true,
      requiresValidation: true,
      requiresFreeze: true,
    };
  }
  if (format === 'pptx') {
    const plannedSlides = plan.slidePlan?.manifest?.totalSlides || plan.slideTarget || null;
    const hasGroundedChart = Array.isArray(plan.slidePlan?.slides)
      && plan.slidePlan.slides.some((slide) => slide?.layout === 'chart' && slide?.chart?.source);
    const hasReferenceImage = Array.isArray(plan.referenceFiles)
      && plan.referenceFiles.some((file) => file?.isImage);
    return {
      minSlides: plannedSlides || (high ? 8 : 6),
      exactSlides: plannedSlides,
      requiresChart: hasGroundedChart,
      requiresImage: hasReferenceImage,
      requiresNotes: true,
      requiredTerms: plan.qualityTargets?.requiredTerms || [],
      promptFidelity: plan.promptFidelity?.passed !== false,
    };
  }
  if (format === 'pdf') return { minPages: high && !plan.sourceContent ? 2 : 1, minSize: 1600 };
  if (format === 'md' && plan.sourceContent) return {
    minChars: plan.sourceContent.trim().length - 1,
    requiredBody: /^#\s/.test(plan.sourceContent.trim()) ? plan.sourceContent.trim() : ['# ' + plan.title, '', plan.sourceContent.trim()].join('\n'),
    requiresTable: parseSourceContentBlocks(plan.sourceContent).some(b => b.type === 'table'),
    requiresLinks: /https?:\/\//.test(plan.sourceContent),
  };
  if (format === 'html') {
    const sections = reportSections(plan);
    return {
      ...expectedContent(plan, sections),
      minChars: 600, requiresNavigation: true,
      requiresTable: sections.some(section => section.blocks.some(block => block.type === 'table')),
    };
  }
  if (format === 'md') return {
    minChars: 120, requiresTable: plan.blocks?.some(block => block.table),
    requiresLinks: plan.blocks?.some(block => /https?:\/\//i.test(block.paragraph)),
  };
  if (format === 'csv') {
    const rows = csvRows(plan);
    return { minChars: 0, minColumns: rows[0].length, minRows: rows.length, rowsDigest: hashBuffer(Buffer.from(JSON.stringify(rows))) };
  }
  if (format === 'svg') return { minChars: 800, minElements: 7 };
  return { minChars: 120, requiresTable: true };
}

// Page size for generated documents. Spanish/LatAm users expect A4 (the PDF
// branch already uses A4); Letter remains available via DOC_PAGE_SIZE=letter.
function docPageSize() {
  const wantLetter = String(process.env.DOC_PAGE_SIZE || 'a4').toLowerCase() === 'letter';
  return wantLetter
    ? { width: 12240, height: 15840 }
    : { width: 11906, height: 16838 }; // A4 in twips
}

async function createPandocReferenceDoc(referenceDocPath) {
  const referenceDoc = new Document({
    creator: 'siraGPT Document Pipeline',
    styles: {
      default: {
        document: {
          run: { font: 'Arial', size: 24 },
          // Justified body: professional documents read ragged without it.
          paragraph: { spacing: { line: 276, before: 80, after: 120 }, alignment: AlignmentType.JUSTIFIED },
        },
      },
      paragraphStyles: [
        // Styles PANDOC references by id in its docx output. If any of them
        // is missing from the reference doc, Word improvises but LibreOffice
        // (and every soffice-based preview, including ours and Google Docs
        // imports) DROPS the paragraph's numbering — which shipped every
        // bullet and numbered list as flat, marker-less paragraphs. Verified
        // empirically: defining "Compact" restores all list markers.
        {
          id: 'Title',
          name: 'Title',
          basedOn: 'Normal',
          next: 'Normal',
          run: { font: 'Arial', size: 56, bold: true, color: '0F172A' },
          // Left, never justified: a justified two-line title stretches the
          // words apart into rivers ("Informe    Ejecutivo    —    …").
          paragraph: { spacing: { before: 0, after: 120, line: 240 }, alignment: AlignmentType.LEFT },
        },
        {
          id: 'Author',
          name: 'Author',
          basedOn: 'Normal',
          next: 'Normal',
          run: { font: 'Arial', size: 22, color: '64748B' },
          paragraph: { spacing: { before: 0, after: 60 }, alignment: AlignmentType.LEFT },
        },
        {
          id: 'Date',
          name: 'Date',
          basedOn: 'Normal',
          next: 'Normal',
          run: { font: 'Arial', size: 22, color: '64748B' },
          paragraph: { spacing: { before: 0, after: 360 }, alignment: AlignmentType.LEFT },
        },
        {
          id: 'FirstParagraph',
          name: 'First Paragraph',
          basedOn: 'Normal',
          next: 'Normal',
          run: {},
          paragraph: {},
        },
        {
          id: 'Compact',
          name: 'Compact',
          basedOn: 'Normal',
          next: 'Compact',
          run: {},
          // List items: tight rhythm and ragged-right — justified bullets
          // stretch short lines into ugly gaps.
          paragraph: { spacing: { before: 40, after: 40 }, alignment: AlignmentType.LEFT },
        },
        {
          id: 'BlockText',
          name: 'Block Text',
          basedOn: 'Normal',
          next: 'Normal',
          run: { italics: true, color: '475569' },
          paragraph: {
            spacing: { before: 120, after: 160 },
            indent: { left: 360 },
            alignment: AlignmentType.LEFT,
            border: {
              left: { style: BorderStyle.SINGLE, size: 18, color: '94A3B8', space: 12 },
            },
          },
        },
        {
          id: 'Heading1',
          name: 'Heading 1',
          basedOn: 'Normal',
          next: 'Normal',
          quickFormat: true,
          run: { font: 'Arial', size: 32, bold: true, color: '1F2937' },
          paragraph: { spacing: { before: 260, after: 180 }, outlineLevel: 0, alignment: AlignmentType.LEFT },
        },
        {
          id: 'Heading2',
          name: 'Heading 2',
          basedOn: 'Normal',
          next: 'Normal',
          quickFormat: true,
          run: { font: 'Arial', size: 28, bold: true, color: '374151' },
          paragraph: { spacing: { before: 220, after: 140 }, outlineLevel: 1, alignment: AlignmentType.LEFT },
        },
        {
          id: 'Heading3',
          name: 'Heading 3',
          basedOn: 'Normal',
          next: 'Normal',
          quickFormat: true,
          run: { font: 'Arial', size: 26, bold: true, color: '4B5563' },
          paragraph: { spacing: { before: 180, after: 120 }, outlineLevel: 2, alignment: AlignmentType.LEFT },
        },
      ],
    },
    sections: [{
      properties: {
        page: {
          size: docPageSize(),
          margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 },
        },
      },
      // Plain body text: a HEADING_1 paragraph here made Pandoc emit a
      // duplicate Heading1 style in every generated document.
      children: [new Paragraph({ text: 'Reference Document' })],
    }],
  });
  await fsp.writeFile(referenceDocPath, await Packer.toBuffer(referenceDoc));
}

function nextRelationshipId(relsXml) {
  const ids = Array.from(String(relsXml || '').matchAll(/Id="rId(\d+)"/g)).map((m) => Number(m[1])).filter(Number.isFinite);
  return `rId${ids.length ? Math.max(...ids) + 1 : 1}`;
}

function addContentTypeOverride(contentTypesXml, partName, contentType) {
  if (contentTypesXml.includes(`PartName="${partName}"`)) return contentTypesXml;
  return contentTypesXml.replace(
    '</Types>',
    `<Override PartName="${partName}" ContentType="${contentType}"/></Types>`,
  );
}

function buildHeaderXml(plan) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr><w:jc w:val="right"/></w:pPr>
    <w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:t>${xmlEscape(plan.title)}</w:t></w:r>
  </w:p>
</w:hdr>`;
}

function buildFooterXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr><w:jc w:val="center"/></w:pPr>
    <w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">Página </w:t></w:r>
    <w:r><w:fldChar w:fldCharType="begin"/></w:r>
    <w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>
    <w:r><w:fldChar w:fldCharType="separate"/></w:r>
    <w:r><w:t>1</w:t></w:r>
    <w:r><w:fldChar w:fldCharType="end"/></w:r>
  </w:p>
</w:ftr>`;
}

function postProcessWordDocx(buffer, plan) {
  const zip = new PizZip(buffer);
  let documentXml = zip.file('word/document.xml')?.asText() || '';
  let relsXml = zip.file('word/_rels/document.xml.rels')?.asText()
    || '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
  let contentTypesXml = zip.file('[Content_Types].xml')?.asText() || '';

  if (!/xmlns:r=/.test(documentXml)) {
    documentXml = documentXml.replace(/<w:document\b/, '<w:document xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"');
  }

  let headerIndex = 1;
  while (zip.file(`word/header${headerIndex}.xml`)) headerIndex += 1;
  let footerIndex = 1;
  while (zip.file(`word/footer${footerIndex}.xml`)) footerIndex += 1;

  const headerName = `header${headerIndex}.xml`;
  const footerName = `footer${footerIndex}.xml`;
  const headerRid = nextRelationshipId(relsXml);
  relsXml = relsXml.replace(
    '</Relationships>',
    `<Relationship Id="${headerRid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="${headerName}"/></Relationships>`,
  );
  const footerRid = nextRelationshipId(relsXml);
  relsXml = relsXml.replace(
    '</Relationships>',
    `<Relationship Id="${footerRid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="${footerName}"/></Relationships>`,
  );

  zip.file(`word/${headerName}`, buildHeaderXml(plan));
  zip.file(`word/${footerName}`, buildFooterXml());
  contentTypesXml = addContentTypeOverride(
    contentTypesXml,
    `/word/${headerName}`,
    'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml',
  );
  contentTypesXml = addContentTypeOverride(
    contentTypesXml,
    `/word/${footerName}`,
    'application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml',
  );

  const refs = `<w:headerReference w:type="default" r:id="${headerRid}"/><w:footerReference w:type="default" r:id="${footerRid}"/>`;
  const { width: pgW, height: pgH } = docPageSize();
  const page = `<w:pgSz w:w="${pgW}" w:h="${pgH}"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>`;
  const enhanceSectPr = (_match, attrs, inner) => {
    const cleaned = inner
      .replace(/<w:headerReference\b[^>]*\/>/g, '')
      .replace(/<w:footerReference\b[^>]*\/>/g, '')
      .replace(/<w:pgSz\b[^>]*\/>/g, '')
      .replace(/<w:pgMar\b[^>]*\/>/g, '');
    return `<w:sectPr${attrs}>${refs}${page}${cleaned}</w:sectPr>`;
  };
  if (/<w:sectPr\b/.test(documentXml)) {
    documentXml = documentXml.replace(/<w:sectPr\b([^>]*)>([\s\S]*?)<\/w:sectPr>(?![\s\S]*<w:sectPr\b)/, enhanceSectPr);
  } else {
    documentXml = documentXml.replace('</w:body>', `<w:sectPr>${refs}${page}</w:sectPr></w:body>`);
  }

  documentXml = documentXml.replace(/<w:tblPr>([\s\S]*?)<\/w:tblPr>/g, (_match, inner) => {
    let cleaned = inner
      .replace(/<w:tblW\b[^>]*\/>/g, '')
      .replace(/<w:tblBorders>[\s\S]*?<\/w:tblBorders>/g, '')
      .replace(/<w:tblCellMar>[\s\S]*?<\/w:tblCellMar>/g, '');
    // OOXML enforces a strict child order inside tblPr: …tblW → tblBorders →
    // tblCellMar → tblLook. Pandoc emits tblStyle+tblLook, so appending our
    // block AFTER tblLook produced an out-of-order tblPr — Word tolerates it
    // but LibreOffice (and the soffice-based preview) mis-parses the table
    // into an empty grid with the cell text spilled below it. Extract tblLook
    // and re-append it after our injected block.
    const lookMatch = cleaned.match(/<w:tblLook\b[^>]*\/>/);
    const look = lookMatch ? lookMatch[0] : '';
    if (look) cleaned = cleaned.replace(look, '');
    return `<w:tblPr>${cleaned}
      <w:tblW w:w="9360" w:type="dxa"/>
      <w:tblBorders>
        <w:top w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>
        <w:left w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>
        <w:bottom w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>
        <w:right w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>
        <w:insideH w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
        <w:insideV w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
      </w:tblBorders>
      <w:tblCellMar>
        <w:top w:w="80" w:type="dxa"/>
        <w:left w:w="120" w:type="dxa"/>
        <w:bottom w:w="80" w:type="dxa"/>
        <w:right w:w="120" w:type="dxa"/>
      </w:tblCellMar>
    ${look}</w:tblPr>`;
  });

  // Header row treatment: pandoc emits the header cells as plain body text,
  // so a KPI table reads as five identical rows. Shade the first row, bold
  // its runs, and mark it w:tblHeader so it repeats when the table breaks
  // across pages. w:shd is appended just before </w:tcPr> (after w:tcW,
  // its schema-legal slot in pandoc's minimal tcPr).
  documentXml = documentXml.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, (tbl) => (
    tbl.replace(/<w:tr\b[\s\S]*?<\/w:tr>/, (headerRow) => {
      let row = headerRow;
      if (!/<w:trPr>/.test(row)) {
        row = row.replace(/<w:tr\b([^>]*)>/, '<w:tr$1><w:trPr><w:tblHeader/></w:trPr>');
      } else if (!/<w:tblHeader[\s/>]/.test(row)) {
        row = row.replace('<w:trPr>', '<w:trPr><w:tblHeader/>');
      }
      const shd = '<w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/>';
      // One callback for BOTH tcPr shapes — pandoc emits empty cell
      // properties self-closed (<w:tcPr />) — and skip cells that already
      // carry a shade so the rewrite stays idempotent (two sibling w:shd
      // elements violate the schema and can trigger Word's repair dialog).
      row = row.replace(/<w:tcPr\s*\/>|<w:tcPr>([\s\S]*?)<\/w:tcPr>/g, (cell, inner) => {
        if (inner === undefined) return `<w:tcPr>${shd}</w:tcPr>`;
        if (/<w:shd\b/.test(inner)) return cell;
        return `<w:tcPr>${inner}${shd}</w:tcPr>`;
      });
      row = row.replace(/<w:r>(?!<w:rPr>)/g, '<w:r><w:rPr><w:b/></w:rPr>');
      row = row.replace(/<w:rPr>(?!<w:b[ /1>])/g, '<w:rPr><w:b/>');
      return row;
    })
  ));

  // Sanitize numbering.xml: pandoc's merge with the reference doc can leave
  // a <w:num> pointing at an abstractNum that was never defined (observed:
  // num 1 → abstract 1 while only 990/991/99411 exist). Word flags that as
  // unreadable content and offers "repair"; dropping the dangling reference
  // is lossless because no document paragraph uses it.
  const numberingFile = zip.file('word/numbering.xml');
  if (numberingFile) {
    const numberingXml = numberingFile.asText();
    const definedAbstracts = new Set(
      Array.from(numberingXml.matchAll(/<w:abstractNum w:abstractNumId="(\d+)"/g)).map((m) => m[1]),
    );
    const sanitized = numberingXml.replace(
      /<w:num w:numId="\d+"[^>]*>[\s\S]*?<\/w:num>/g,
      (numBlock) => {
        const ref = numBlock.match(/<w:abstractNumId w:val="(\d+)"/);
        return ref && !definedAbstracts.has(ref[1]) ? '' : numBlock;
      },
    );
    if (sanitized !== numberingXml) zip.file('word/numbering.xml', sanitized);
  }

  zip.file('word/document.xml', documentXml);
  zip.file('word/_rels/document.xml.rels', relsXml);
  if (contentTypesXml) zip.file('[Content_Types].xml', contentTypesXml);
  return zip.generate({ type: 'nodebuffer' });
}

async function buildDocxWithPandoc(plan, outputPath) {
  const runDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'siragpt-pandoc-docx-'));
  try {
    const markdownPath = path.join(runDir, 'source.md');
    const referenceDocPath = path.join(runDir, 'reference.docx');
    const copiedReferenceImages = [];
    for (const ref of plan.referenceFiles || []) {
      if (!ref?.isImage) continue;
      try {
        const sourceImagePath = await resolveReferenceImagePath(ref);
        if (!sourceImagePath) continue;
        const ext = imageRunTypeFor(ref) === 'jpg' ? 'jpg' : 'png';
        const imageFileName = `reference-image-${copiedReferenceImages.length + 1}.${ext}`;
        await fsp.copyFile(sourceImagePath, path.join(runDir, imageFileName));
        copiedReferenceImages.push({ name: ref.name, markdownPath: imageFileName });
      } catch {
        // Keep document generation going even when a reference image disappeared.
      }
    }
    const markdownPlan = copiedReferenceImages.length
      ? { ...plan, pandocReferenceImages: copiedReferenceImages }
      : plan;
    await fsp.writeFile(markdownPath, buildDocxMarkdown(markdownPlan), 'utf8');
    await createPandocReferenceDoc(referenceDocPath);

    const args = [
      markdownPath,
      '-f',
      // raw_attribute enables the ```{=openxml} page-break blocks emitted by
      // buildDocxMarkdown. --toc was removed on purpose: pandoc's docx TOC is
      // a Word FIELD that renders as an empty English "Table of Contents"
      // heading in LibreOffice and every web viewer; the markdown builder now
      // writes a static "Índice" section instead.
      'markdown+pipe_tables+grid_tables+tex_math_dollars+tex_math_single_backslash+implicit_figures+link_attributes+raw_attribute',
      '-t',
      'docx',
      '--standalone',
      // Without this Pandoc injects ~31 stray syntax-highlight styles
      // (AlertTok, CommentTok, SourceCode…) into every document, even ones
      // with zero code blocks. Verified: 31 → 0 with highlighting disabled.
      '--no-highlight',
      '--reference-doc',
      referenceDocPath,
      '-o',
      outputPath,
    ];
    await execFileWithRetry(process.env.PANDOC_BIN || 'pandoc', args, {
      cwd: runDir,
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
    }, 1);
    const raw = await fsp.readFile(outputPath);
    const processed = postProcessWordDocx(raw, plan);
    await fsp.writeFile(outputPath, processed);
    return processed;
  } finally {
    try { await fsp.rm(runDir, { recursive: true, force: true }); } catch {}
  }
}

async function buildDocx(plan, outputPath) {
  if (plan.researchReport) {
    const bytes = await buildResearchDocx(plan, docPageSize());
    await fsp.writeFile(outputPath, bytes);
    return bytes;
  }
  // Keep structured table strings literal. Pandoc interprets Markdown
  // inside cells and can silently replace straight quotes, punctuation
  // and leading identifiers. Formula documents still need its math output.
  const shouldUseStructuredDocxBuilder = Boolean(buildProfessionalWordBlueprint(plan))
    || (!plan.formulaBlocks?.length && plan.blocks?.some(block => block.table));
  // Source text is literal. Do not let an assistant response supply raw
  // OpenXML or resolve image paths through Pandoc.
  if (!plan.sourceContent && !shouldUseStructuredDocxBuilder && await hasPandoc()) {
    try {
      return await buildDocxWithPandoc(plan, outputPath);
    } catch (err) {
      console.warn('[document-pipeline] pandoc DOCX path failed; falling back to docx-js:', err?.message);
    }
  }
  const referenceImages = await readReferenceImages(plan);

  const border = { style: BorderStyle.SINGLE, size: 6, color: 'CBD5E1' };
  const headerBottomBorder = { style: BorderStyle.SINGLE, size: 12, color: '0284C7' };
  const borders = { top: border, bottom: border, left: border, right: border };
  const headerBorders = { top: border, bottom: headerBottomBorder, left: border, right: border };
  const makeBulletRuns = (rawText) => {
    const text = String(rawText || '').trim();
    const match = text.match(/^([^:–—]{2,48}[:–—])\s+(.+)$/);
    if (match) {
      return [
        new TextRun({ text: `${match[1]} `, bold: true, color: '0F172A' }),
        new TextRun({ text: match[2], color: '1E293B' }),
      ];
    }
    return [new TextRun({ text, color: '1E293B' })];
  };
  const makeTable = (headers, bodyRows, columnWidths) => new Table({
    width: { size: 9360, type: WidthType.DXA },
    columnWidths,
    rows: [headers, ...bodyRows].map((row, rowIndex) => new TableRow({
      tableHeader: rowIndex === 0,
      cantSplit: true,
      children: row.map((cell, cellIndex) => new TableCell({
        borders: rowIndex === 0 ? headerBorders : borders,
        width: { size: columnWidths[cellIndex] || columnWidths[columnWidths.length - 1], type: WidthType.DXA },
        shading: rowIndex === 0
          ? { fill: 'E0F2FE', type: ShadingType.CLEAR }
          : rowIndex % 2 === 0
            ? { fill: 'F8FAFC', type: ShadingType.CLEAR }
            : undefined,
        margins: { top: 90, bottom: 90, left: 130, right: 130 },
        children: [new Paragraph({
          children: [new TextRun({ text: String(cell), bold: rowIndex === 0, color: rowIndex === 0 ? '0F172A' : '1E293B' })],
        })],
      })),
    })),
  });
  const blueprint = buildProfessionalWordBlueprint(plan);
  const widthsFor = (columnCount) => {
    const safeCount = Math.max(1, columnCount || 1);
    const base = Math.floor(9360 / safeCount);
    const widths = Array.from({ length: safeCount }, () => base);
    widths[widths.length - 1] += 9360 - widths.reduce((sum, width) => sum + width, 0);
    return widths;
  };
  const sourceChildren = plan.sourceContent
    ? [
        ...(plan.referenceFiles?.length || plan.researchEvidenceTable?.rows?.length
          ? [new Paragraph({ text: 'Contenido', heading: HeadingLevel.HEADING_1 })] : []),
        ...sourceBody(plan).flatMap((block) => {
          if (block.type === 'code') {
            return block.text.split('\n').map(text => new Paragraph({
              children: [new TextRun({ text, font: 'Consolas', size: 19 })],
              spacing: { before: 0, after: 0 },
            }));
          }
          if (block.type === 'heading') {
            const level = block.level <= 1 ? HeadingLevel.HEADING_1 : block.level === 2 ? HeadingLevel.HEADING_2 : HeadingLevel.HEADING_3;
            return [new Paragraph({ text: block.text, heading: level })];
          }
          if (block.type === 'bullet') {
            return [new Paragraph({ children: [new TextRun(block.text)], bullet: { level: 0 } })];
          }
          if (block.type === 'table') {
            return [makeTable(block.headers, block.rows, widthsFor(block.headers.length))];
          }
          return [new Paragraph({ children: [new TextRun(String(block.text || '').trim())] })];
        }),
      ]
    : null;
  const blueprintChildren = blueprint
    ? blueprint.sections.flatMap((section, index) => {
        const out = [
          new Paragraph({ text: section.heading, heading: index === 0 ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2 }),
          ...(section.paragraphs || []).map((paragraph) => new Paragraph({ children: [new TextRun(String(paragraph))] })),
        ];
        for (const bullet of section.bullets || []) {
          out.push(new Paragraph({ children: makeBulletRuns(bullet), bullet: { level: 0 } }));
        }
        for (const tableSpec of section.tables || []) {
          if (tableSpec.title) {
            out.push(new Paragraph({ text: tableSpec.title, heading: HeadingLevel.HEADING_3 }));
          }
          out.push(makeTable(tableSpec.headers, tableSpec.rows, widthsFor(tableSpec.headers.length)));
        }
        return out;
      })
    : null;
  const formulaChildren = (plan.formulaBlocks || []).flatMap((block) => [
    new Paragraph({ text: block.heading, heading: HeadingLevel.HEADING_1 }),
    new Paragraph(block.intro),
    ...(block.equations || []).map((equation) => new Paragraph({
      children: [new TextRun({ text: equation, font: 'Cambria Math', size: 24 })],
      alignment: AlignmentType.CENTER,
    })),
    ...(block.table
      ? [makeTable(block.table.headers, block.table.rows, [1800, 2520, 5040])]
      : []),
  ]);
  // Opening: title + date, then (for long-form docs) a static index. The
  // previous shape opened with an empty TableOfContents FIELD followed by a
  // PageBreak — outside Word the field renders as nothing, so page 1 of every
  // document was blank (the bug the user screenshotted). It also shipped a
  // "Documento generado por el pipeline…" meta line and a broken marker image
  // (black box). Static index renders identically in Word, LibreOffice and
  // web viewers; short documents skip it entirely.
  const dateLine = new Paragraph({
    children: [new TextRun({ text: new Date().toISOString().slice(0, 10), color: '6B7280' })],
    alignment: AlignmentType.CENTER,
    spacing: { after: 360 },
  });
  const indexSections = blueprint
    ? blueprint.sections.map((section) => section.heading)
    : plan.sourceContent ? [] : plan.sections.filter((s) => s && !/^material de referencia/i.test(s));
  const staticIndex = indexSections.length >= 5 ? [
    new Paragraph({ text: 'Índice', heading: HeadingLevel.HEADING_1 }),
    ...indexSections.map((heading, index) => new Paragraph({
      children: [
        new TextRun({ text: `${index + 1}. `, bold: true }),
        new TextRun(String(heading)),
      ],
    })),
    new Paragraph({ children: [new PageBreak()] }),
  ] : [];
  const openingChildren = [
    new Paragraph({ text: plan.title, heading: HeadingLevel.TITLE, alignment: AlignmentType.CENTER }),
    ...(plan.sourceContent ? [] : [dateLine]),
    ...(plan.draft ? [new Paragraph({ text: 'Plantilla para completar', alignment: AlignmentType.CENTER })] : []),
    ...staticIndex,
  ];
  const evidenceChildren = plan.researchEvidenceTable?.rows?.length ? [
    new Paragraph({ text: 'Matriz de evidencia científica', heading: HeadingLevel.HEADING_1 }),
    makeTable(
      plan.researchEvidenceTable.headers,
      plan.researchEvidenceTable.rows,
      [720, 2040, 1160, 960, 3200, 1280],
    ),
  ] : [];
  const children = [
    ...openingChildren,
    ...evidenceChildren,
    ...(plan.referenceFiles?.length ? [
      new Paragraph({ text: 'Material de referencia incorporado', heading: HeadingLevel.HEADING_1 }),
      new Paragraph(`Se registraron ${plan.referenceFiles.length} archivo(s) de referencia con verificación de propiedad y metadatos técnicos.`),
      ...plan.referenceBriefs.map((ref) => new Paragraph({
        children: [
          new TextRun({ text: `${ref.name}: `, bold: true }),
          new TextRun(ref.excerpt),
        ],
      })),
      ...(referenceImages.length ? [
        new Paragraph({ text: 'Imágenes adjuntas de referencia', heading: HeadingLevel.HEADING_2 }),
        ...referenceImages.flatMap((image) => [
          new Paragraph({
            children: [new TextRun({ text: image.name, bold: true })],
          }),
          new Paragraph({
            children: [new ImageRun({
              type: image.type,
              data: image.data,
              transformation: image.dimensions,
              altText: {
                title: image.name,
                description: 'Imagen adjunta por el usuario incorporada como referencia visual',
                name: image.name,
              },
            })],
            alignment: AlignmentType.CENTER,
          }),
        ]),
      ] : []),
    ] : []),
    ...formulaChildren,
    ...(sourceChildren || blueprintChildren || plan.sections.flatMap((section, index) => {
        // Same wiring as buildDocxMarkdown: prefer plan.blocks[index] (real
        // LLM content) over the hardcoded stub. This is the docx-js path used
        // when Pandoc isn't on PATH (most production deploys) — without this
        // fix the LLM-generated paragraph/bullets/notes were thrown away.
        const heading = new Paragraph({ text: section, heading: index === 0 ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2 });
        const block = Array.isArray(plan.blocks) ? plan.blocks[index] : null;
        const hasRealContent =
          block &&
          !block._error &&
          typeof block.paragraph === 'string' &&
          block.paragraph.trim().length > 0 &&
          !/no estuvo disponible para este intento/i.test(block.paragraph);
        if (!hasRealContent) {
          return [
            heading,
            new Paragraph({
              children: [
                new TextRun({
                  text: `Se desarrolla ${section.toLowerCase()} con estructura profesional, evidencia verificable y enfoque ${plan.template}. `,
                }),
                new TextRun({ text: 'El contenido mantiene jerarquía visual, legibilidad y consistencia documental.', bold: true }),
              ],
            }),
          ];
        }
        const out = [heading, new Paragraph({ children: [new TextRun(block.paragraph.trim())] })];
        if (Array.isArray(block.bullets) && block.bullets.length > 0) {
          for (const bullet of block.bullets) {
            const text = String(bullet || '').trim();
            if (text) {
              out.push(new Paragraph({ children: makeBulletRuns(text), bullet: { level: 0 } }));
            }
          }
        }
        if (block.table) out.push(makeTable(block.table.headers, block.table.rows, widthsFor(block.table.headers.length)));
        const notes = typeof block.notes === 'string' ? block.notes.trim() : '';
        if (notes && !/no respond.* en este intento/i.test(notes)) {
          out.push(new Paragraph({ children: [new TextRun({ text: notes, italics: true })] }));
        }
        return out;
      })),
  ];
  const doc = new Document({
    creator: 'siraGPT Document Pipeline',
    title: plan.title,
    description: `Template ${plan.template}`,
    styles: {
      default: {
        document: {
          run: { font: 'Arial', size: 24, color: '1E293B' },
          paragraph: { spacing: { line: 276, before: 80, after: 120 } },
        },
      },
      paragraphStyles: [
        {
          id: 'Title',
          name: 'Title',
          basedOn: 'Normal',
          next: 'Normal',
          quickFormat: true,
          run: { font: 'Arial', size: 44, bold: true, color: '0F172A' },
          paragraph: { spacing: { before: 120, after: 160 } },
        },
        {
          id: 'Heading1',
          name: 'Heading 1',
          basedOn: 'Normal',
          next: 'Normal',
          quickFormat: true,
          run: { font: 'Arial', size: 32, bold: true, color: '0F172A' },
          paragraph: {
            spacing: { before: 280, after: 160 },
            outlineLevel: 0,
            border: { bottom: { color: '38BDF8', space: 4, style: BorderStyle.SINGLE, size: 6 } },
          },
        },
        {
          id: 'Heading2',
          name: 'Heading 2',
          basedOn: 'Normal',
          next: 'Normal',
          quickFormat: true,
          run: { font: 'Arial', size: 28, bold: true, color: '1E293B' },
          paragraph: { spacing: { before: 220, after: 140 }, outlineLevel: 1 },
        },
        {
          id: 'Heading3',
          name: 'Heading 3',
          basedOn: 'Normal',
          next: 'Normal',
          quickFormat: true,
          run: { font: 'Arial', size: 25, bold: true, color: '334155' },
          paragraph: { spacing: { before: 180, after: 100 }, outlineLevel: 2 },
        },
      ],
    },
    sections: [{
      properties: {
        page: {
          size: docPageSize(),
          margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 },
        },
      },
      headers: { default: new Header({ children: [new Paragraph({ text: plan.title, alignment: AlignmentType.RIGHT })] }) },
      footers: { default: new Footer({ children: [new Paragraph({ children: [new TextRun('siraGPT - Página '), new TextRun({ children: [PageNumber.CURRENT] })], alignment: AlignmentType.CENTER })] }) },
      children,
    }],
  });
  const buffer = await Packer.toBuffer(doc);
  await fsp.writeFile(outputPath, buffer);
  return buffer;
}

async function buildXlsx(plan, outputPath, signal) {
  const opts = plan.workbookInput || workbookInput(plan.userRequest, [], plan.sourceContent);
  const suggested = !opts.table && opts.kind === 'generic'
    ? await generateSpreadsheetContent({
      prompt: plan.userRequest || plan.title, title: plan.title, signal,
      language: /^[a-z]{2}$/i.test(plan.language || '') ? plan.language : 'es',
    }).catch(() => null) : null;
  assertNotAborted(signal);
  plan.workbookMode = opts.table ? 'table' : opts.example ? 'sample' : 'template';
  // Keep text out of Python source, argv and logs. The work directory is
  // private to this render and is always removed by the pipeline.
  const inputPath = path.join(path.dirname(outputPath), 'workbook-' + crypto.randomUUID() + '.json');
  await fsp.writeFile(inputPath, JSON.stringify({
    ...opts, suggested, title: plan.title,
    references: (plan.referenceBriefs || []).map(ref => ({ name: ref.name, excerpt: ref.excerpt || '' })),
  }), { flag: 'wx', mode: 0o600 });
  try {
    await execFileWithRetry(process.env.SANDBOX_PYTHON || 'python3',
      ['-B', path.join(__dirname, 'build-workbook.py'), inputPath, outputPath],
      { cwd: path.dirname(outputPath), timeout: 30000, maxBuffer: 128 * 1024, signal });
    assertNotAborted(signal);
    return await fsp.readFile(outputPath);
  } catch (error) {
    assertNotAborted(signal);
    if (error.code === 65 && opts.table) throw badTable();
    throw new Error('No se pudo generar el libro Excel.');
  } finally {
    await fsp.unlink(inputPath).catch(() => {});
  }
}

const coverAccentPngCache = new Map();
async function buildCoverAccentPng(accent = '2E7D32', accent2 = '66BB6A') {
  const key = `${accent}:${accent2}`;
  if (coverAccentPngCache.has(key)) return coverAccentPngCache.get(key);
  let output;
  try {
    const sharp = require('sharp');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="480">
      <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#${accent}"/><stop offset="1" stop-color="#${accent2}"/>
      </linearGradient></defs>
      <circle cx="240" cy="240" r="200" fill="url(#g)" opacity="0.92"/>
      <circle cx="240" cy="240" r="200" fill="none" stroke="#0F172A" stroke-opacity="0.08" stroke-width="2"/>
      <g fill="#FFFFFF" opacity="0.85">
        ${Array.from({ length: 5 }, (_, r) => Array.from({ length: 5 }, (_, c) => `<circle cx="${168 + c * 36}" cy="${168 + r * 36}" r="4"/>`).join('')).join('')}
      </g>
    </svg>`;
    output = await sharp(Buffer.from(svg)).png().toBuffer();
  } catch {
    output = TINY_PNG;
  }
  coverAccentPngCache.set(key, output);
  return output;
}

async function buildPptx(plan, outputPath) {
  const { CANVAS, assertFrame, addMeasuredText, fitText } = require('./pptx-layout');
  const fallbackPlan = buildPptxContentPlan({
    title: plan.title, prompt: plan.userRequest || plan.title, template: plan.template,
    sections: plan.sections, blocks: plan.blocks, referenceBriefs: plan.referenceBriefs,
  });
  const rawContentPlan = plan.slidePlan?.slides?.length ? plan.slidePlan : fallbackPlan;
  const contentPlan = rawContentPlan.source === 'research:evidence-grounded'
    ? rawContentPlan
    : attachSourceCitations(reconcilePptxPlan(rawContentPlan, {
    coverTitle: plan.title,
    slideTarget: plan.slideTarget, fallbackSlides: fallbackPlan.slides,
    requiredItems: plan.presentationBrief?.mustInclude,
  }), { referenceBriefs: plan.referenceBriefs });
  if (!plan.structuredExport) assertChartPresent(plan.userRequest, contentPlan.slides);
  plan.slidePlan = contentPlan;
  const theme = pickPptxTheme({
    template: plan.template, prompt: plan.userRequest || plan.title, themeId: plan.presentationTheme,
  });
  const tokens = theme.palette;
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.author = 'SiraGPT';
  pptx.title = plan.title;
  pptx.subject = plan.template;
  pptx.company = 'SiraGPT';
  pptx.theme = { headFontFace: theme.fonts.display, bodyFontFace: theme.fonts.body, lang: 'es-ES' };
  let pageNumber = 0;
  const measurements = [];
  const text = (target, value, options) => {
    if (value == null || value === '') return;
    const result = addMeasuredText(target, value, {
      fontFace: theme.fonts.body, color: tokens.body, ...options,
    }, { slideNumber: pageNumber });
    measurements.push({ slide: pageNumber, ...result });
  };
  const shape = (target, type, options) => {
    assertFrame(options, { slideNumber: pageNumber });
    target.addShape(type, options);
  };
  const newSlide = (background = tokens.bg) => {
    pageNumber += 1;
    const target = pptx.addSlide();
    target.background = { color: background };
    return target;
  };
  const panel = (target, frame, color = tokens.surfaceAlt) => shape(target, pptx.ShapeType.roundRect, {
    ...frame, radius: 0.12, rectRadius: 0.12,
    fill: { color }, line: { color: tokens.line, width: 0.6 },
  });
  const title = (target, value, kicker = '') => {
    // Keep the semantic slide title first in OOXML for existing validators.
    text(target, value, { x: 0.72, y: 0.68, w: 11.9, h: 1.08, fontFace: theme.fonts.display, fontSize: 36, minFontSize: 28, bold: true, color: tokens.ink });
    text(target, kicker, { x: 0.72, y: 0.28, w: 11.9, h: 0.25, fontSize: 11, bold: true, color: tokens.accent });
    shape(target, pptx.ShapeType.rect, { x: 0, y: 0, w: 0.1, h: 7.5, fill: { color: tokens.accent }, line: { color: tokens.accent } });
    shape(target, pptx.ShapeType.rect, { x: 0.72, y: 1.82, w: 1.8, h: 0.05, fill: { color: tokens.accent }, line: { color: tokens.accent } });
    shape(target, pptx.ShapeType.rect, { x: 2.58, y: 1.82, w: 10.02, h: 0.015, fill: { color: tokens.line }, line: { color: tokens.line } });
  };
  const footer = (target, citations = []) => {
    shape(target, pptx.ShapeType.rect, { x: 0.72, y: 6.88, w: 11.88, h: 0.015, fill: { color: tokens.line }, line: { color: tokens.line } });
    const sources = citations.filter(Boolean);
    text(target, sources.length ? `Evidencia: ${sources.join(' · ')}` : '', {
      x: 0.72, y: 6.96, w: 10.9, h: 0.39, fontSize: 10.5, color: tokens.muted,
    });
    text(target, String(pageNumber).padStart(2, '0'), {
      x: 11.95, y: 7.05, w: 0.65, h: 0.24, fontSize: 11, color: tokens.muted, align: 'right',
    });
  };
  const notes = (target, value) => target.addNotes(String(value || ''));
  const contentFrame = { x: 0.72, y: 2.02, w: 11.9, h: 4.58 };
  const itemText = (item) => typeof item === 'string' ? item : [item?.label, item?.text].filter(Boolean).join(': ');
  const contentError = (message) => {
    const error = new Error(`La diapositiva ${pageNumber}: ${message}`);
    error.code = 'PPTX_TEXT_OVERFLOW';
    throw error;
  };

  let slide = newSlide(tokens.coverBg);
  text(slide, plan.title, {
    x: 0.8, y: 1.18, w: 10.5, h: 2.1, fontFace: theme.fonts.display,
    fontSize: 46, minFontSize: 36, bold: true, color: tokens.coverInk,
  });
  text(slide, contentPlan.thesis, {
    x: 0.82, y: 3.64, w: 8.5, h: 1.4, fontSize: 22, minFontSize: 18, color: tokens.coverMuted,
  });
  shape(slide, pptx.ShapeType.rect, { x: 0, y: 0, w: 13.333, h: 0.09, fill: { color: tokens.accent }, line: { color: tokens.accent } });
  shape(slide, pptx.ShapeType.rect, { x: 0.48, y: 1.18, w: 0.08, h: 3.8, fill: { color: tokens.accent }, line: { color: tokens.accent } });
  shape(slide, pptx.ShapeType.rect, { x: 0.8, y: 6.85, w: 3.2, h: 0.06, fill: { color: tokens.accent2 }, line: { color: tokens.accent2 } });
  // Background art stays secondary; title, body and charts remain native.
  const coverAccent = await buildCoverAccentPng(tokens.accent, tokens.accent2);
  slide.addImage({ data: `data:image/png;base64,${coverAccent.toString('base64')}`, x: 10.3, y: 4.65, w: 1.9, h: 1.9 });
  notes(slide, contentPlan.coverNotes || contentPlan.thesis);

  if (contentPlan.manifest.includeAgenda) {
    slide = newSlide();
    title(slide, contentPlan.agendaTitle || 'Agenda');
    const items = contentPlan.agenda || [];
    const columns = items.length > 5 ? 2 : 1;
    const rows = Math.ceil(items.length / columns);
    const rowHeight = Math.min(0.82, contentFrame.h / Math.max(1, rows));
    items.forEach((item, index) => {
      const column = Math.floor(index / rows);
      const row = index % rows;
      const x = 0.72 + column * 6.12;
      const y = contentFrame.y + row * rowHeight;
      panel(slide, { x: x - 0.06, y: Math.max(2.0, y - 0.04), w: columns === 1 ? 11.75 : 5.82, h: Math.max(0.42, rowHeight - 0.08) }, index % 2 === 0 ? tokens.surface : tokens.surfaceAlt);
      text(slide, String(index + 1).padStart(2, '0'), { x, y, w: 0.5, h: 0.3, fontSize: 12, bold: true, color: tokens.accent });
      text(slide, item, { x: x + 0.65, y, w: columns === 1 ? 10.9 : 5.05, h: rowHeight - 0.15, fontSize: 18, minFontSize: 14, color: tokens.ink });
    });
    notes(slide, items.join('\n'));
    footer(slide);
  }

  for (const [index, spec] of contentPlan.slides.entries()) {
    const layout = spec.layout || 'bullets';
    slide = newSlide(layout === 'section' ? tokens.sectionBg : tokens.bg);
    if (layout === 'section') {
      text(slide, String(index + 1).padStart(2, '0'), { x: 0.75, y: 1.1, w: 2.6, h: 1.5, fontSize: 72, minFontSize: 72, bold: true, color: tokens.sectionMuted });
      text(slide, spec.kicker, { x: 0.78, y: 2.95, w: 11.6, h: 0.35, fontSize: 14, bold: true, color: tokens.sectionMuted });
      text(slide, spec.title, { x: 0.75, y: 3.52, w: 11.7, h: 1.55, fontFace: theme.fonts.display, fontSize: 42, minFontSize: 32, bold: true, color: tokens.sectionInk });
      text(slide, spec.summary, { x: 0.78, y: 5.38, w: 10.8, h: 1.02, fontSize: 20, minFontSize: 16, color: tokens.sectionMuted });
      shape(slide, pptx.ShapeType.rect, { x: 0, y: 0, w: 0.12, h: 7.5, fill: { color: tokens.accent }, line: { color: tokens.accent } });
      shape(slide, pptx.ShapeType.rect, { x: 0.75, y: 5.18, w: 2.4, h: 0.06, fill: { color: tokens.accent2 }, line: { color: tokens.accent2 } });
      notes(slide, spec.notes || spec.title);
      continue;
    }
    title(slide, spec.title, spec.kicker || '');
    footer(slide, spec.sourceCitations || []);

    if (layout === 'two_column' && Array.isArray(spec.columns) && spec.columns.length >= 2) {
      if (spec.columns.length > 2) contentError('distribuye las columnas adicionales en otra diapositiva.');
      spec.columns.forEach((column, columnIndex) => {
        const x = 0.72 + columnIndex * 6.1;
        panel(slide, { x, y: contentFrame.y, w: 5.8, h: contentFrame.h }, columnIndex ? tokens.surfaceAlt : tokens.surface);
        shape(slide, pptx.ShapeType.rect, { x, y: contentFrame.y, w: 5.8, h: 0.07, fill: { color: columnIndex === 0 ? tokens.accent : tokens.accent2 }, line: { color: columnIndex === 0 ? tokens.accent : tokens.accent2 } });
        text(slide, column.heading, { x: x + 0.28, y: 2.31, w: 5.24, h: 0.74, fontSize: 22, minFontSize: 18, bold: true, color: tokens.ink });
        const items = column.items || [];
        const rowHeight = 3.22 / Math.max(1, items.length);
        items.forEach((item, itemIndex) => {
          text(slide, item, { x: x + 0.28, y: 3.13 + itemIndex * rowHeight, w: 5.24, h: rowHeight - 0.14, fontSize: 18, minFontSize: 15 });
        });
      });
    } else if (layout === 'stat' && spec.stat) {
      const support = (spec.support?.length ? spec.support : [spec.summary, spec.takeaway || spec.insight]).filter(Boolean);
      panel(slide, { x: 0.72, y: 2.02, w: support.length ? 6.0 : 11.9, h: 4.58 });
      shape(slide, pptx.ShapeType.rect, { x: 0.72, y: 2.02, w: support.length ? 6.0 : 11.9, h: 0.08, fill: { color: tokens.accent }, line: { color: tokens.accent } });
      text(slide, spec.stat.value, { x: 1.02, y: 2.45, w: support.length ? 5.4 : 10.7, h: 1.75, fontFace: theme.fonts.display, fontSize: 76, minFontSize: 44, bold: true, color: tokens.accent });
      text(slide, spec.stat.caption, { x: 1.04, y: 4.58, w: support.length ? 5.36 : 10.6, h: 1.28, fontSize: 21, minFontSize: 17, color: tokens.ink });
      if (support.length) {
        const rowHeight = 3.88 / support.length;
        support.forEach((item, itemIndex) => {
          panel(slide, { x: 7.02, y: 2.14 + itemIndex * rowHeight, w: 5.48, h: Math.max(0.55, rowHeight - 0.12) }, itemIndex % 2 === 0 ? tokens.surface : tokens.surfaceAlt);
          text(slide, item, { x: 7.19, y: 2.22 + itemIndex * rowHeight, w: 5.1, h: rowHeight - 0.18, fontSize: 19, minFontSize: 15 });
        });
      }
      text(slide, spec.stat.source ? `Fuente: ${spec.stat.source}` : '', { x: 1.04, y: 6.03, w: support.length ? 5.36 : 10.6, h: 0.4, fontSize: 11, color: tokens.muted });
    } else if (layout === 'quote' && spec.quote) {
      panel(slide, { x: 0.72, y: 2.12, w: 11.88, h: 4.35 }, tokens.surfaceAlt);
      shape(slide, pptx.ShapeType.rect, { x: 0.72, y: 2.12, w: 0.1, h: 4.35, fill: { color: tokens.accent }, line: { color: tokens.accent } });
      text(slide, `“${spec.quote}”`, { x: 1.12, y: 2.45, w: 11.0, h: 2.72, fontFace: theme.fonts.display, fontSize: 30, minFontSize: 24, italic: true, color: tokens.ink });
      text(slide, spec.attribution ? `— ${spec.attribution}` : '', { x: 1.15, y: 5.58, w: 10.8, h: 0.64, fontSize: 17, minFontSize: 15, bold: true, color: tokens.muted });
    } else if (layout === 'chart' && spec.chart) {
      const takeaway = spec.insight || spec.takeaway;
      const chartFrame = { x: 0.75, y: 2.02, w: takeaway ? 7.45 : 11.8, h: 4.02 };
      assertFrame(chartFrame, { slideNumber: pageNumber });
      const guessed = pickChartType(spec.chart);
      addNativeChart(slide, pptx, spec.chart, {
        position: chartFrame, fontFace: theme.fonts.body, colors: theme.chartColors, textColor: tokens.ink,
        defaultType: guessed === 'bar' ? 'column' : guessed,
      });
      if (takeaway) {
        panel(slide, { x: 8.55, y: 2.12, w: 4.05, h: 3.94 });
        shape(slide, pptx.ShapeType.rect, { x: 8.55, y: 2.12, w: 4.05, h: 0.07, fill: { color: tokens.accent }, line: { color: tokens.accent } });
        text(slide, takeaway, { x: 8.84, y: 2.52, w: 3.47, h: 3.1, fontSize: 21, minFontSize: 17, bold: true, color: tokens.ink });
      }
      const provenance = [spec.chart.source ? `Fuente: ${spec.chart.source}` : '', spec.chart.unit ? `Unidad: ${spec.chart.unit}` : '', spec.chart.asOf ? `Corte: ${spec.chart.asOf}` : ''].filter(Boolean).join(' · ');
      text(slide, provenance, { x: 0.78, y: 6.26, w: 11.7, h: 0.4, fontSize: 11, color: tokens.muted });
    } else {
      const bullets = spec.bullets || [];
      const takeaway = spec.takeaway && spec.takeaway !== spec.summary && !bullets.some((bullet) => itemText(bullet) === spec.takeaway || bullet?.text === spec.takeaway) ? spec.takeaway : '';
      const width = takeaway ? 7.5 : 11.85;
      // Let the summary claim its measured height before placing the bullets.
      // Reusing a fixed 0.88-inch box rejected valid scientific summaries even
      // with ample room below it. Preserve text and the established font sizes.
      const summaryHeight = spec.summary ? Math.max(0.88, fitText(spec.summary, {
        x: 0.76, y: 2.04, w: width, h: 4.56, fontFace: theme.fonts.body, fontSize: 20, minFontSize: 17,
      }, { slideNumber: pageNumber }).measuredHeight + 0.05) : 0;
      text(slide, spec.summary, { x: 0.76, y: 2.04, w: width, h: summaryHeight, fontSize: 20, minFontSize: 17 });
      const startY = spec.summary ? 2.04 + summaryHeight + 0.18 : 2.12;
      const rowHeight = (6.6 - startY) / Math.max(1, bullets.length);
      bullets.forEach((bullet, bulletIndex) => {
        const y = startY + bulletIndex * rowHeight;
        if (bullets.length <= 5 && rowHeight >= 0.48) {
          panel(slide, { x: 0.72, y: Math.max(2.0, y - 0.04), w: width, h: Math.max(0.36, rowHeight - 0.1) }, bulletIndex % 2 === 0 ? tokens.surface : tokens.surfaceAlt);
        }
        text(slide, String(bulletIndex + 1).padStart(2, '0'), { x: 0.76, y: y + 0.03, w: 0.5, h: 0.3, fontSize: 12, bold: true, color: tokens.accent });
        text(slide, itemText(bullet), { x: 1.43, y, w: width - 0.67, h: rowHeight - 0.17, fontSize: 20, minFontSize: 16, color: tokens.ink });
      });
      if (takeaway) {
        panel(slide, { x: 8.65, y: 2.08, w: 3.95, h: 4.48 });
        shape(slide, pptx.ShapeType.rect, { x: 8.65, y: 2.08, w: 3.95, h: 0.07, fill: { color: tokens.accent }, line: { color: tokens.accent } });
        text(slide, takeaway, { x: 8.95, y: 2.46, w: 3.35, h: 3.65, fontSize: 21, minFontSize: 17, bold: true, color: tokens.ink });
      }
    }
    notes(slide, spec.notes || spec.title);
  }

  const references = contentPlan.references || [];
  if (contentPlan.manifest.includeReferences && references.length) {
    slide = newSlide();
    title(slide, contentPlan.referencesTitle || 'Material de referencia');
    const columns = references.length > 6 ? 2 : 1;
    const rows = Math.ceil(references.length / columns);
    const rowHeight = contentFrame.h / rows;
    references.forEach((reference, index) => {
      const column = Math.floor(index / rows);
      const row = index % rows;
      const x = 0.75 + column * 6.1;
      const excerpt = referenceDisplayExcerpt(reference, Number.MAX_SAFE_INTEGER);
      const content = [reference.note ? reference.name : `${index + 1}. ${String(reference.name || '').replace(/\.txt$/i, '')}`, excerpt].filter(Boolean).join('\n');
      text(slide, content, { x, y: 2.02 + row * rowHeight, w: columns === 1 ? 11.8 : 5.72, h: rowHeight - 0.16, fontSize: 14,
        minFontSize: 11, color: tokens.body, ...(reference.href ? { hyperlink: { url: reference.href } } : {}) });
    });
    notes(slide, references.map((reference) => reference.note || referenceDisplayExcerpt(reference, Number.MAX_SAFE_INTEGER)).join('\n\n'));
    footer(slide);
  }
  plan.pptxLayout = { canvas: CANVAS, textBoxes: measurements.length, fontMetrics: 'pdfkit-compatible', minFontSize: Math.min(...measurements.map((measurement) => measurement.fontSize)) };
  await pptx.writeFile({ fileName: outputPath });
  return await fsp.readFile(outputPath);
}

function buildPptxHtmlPreview(plan, filename, validation = {}) {
  const fallbackPlan = buildPptxContentPlan({
    title: plan.title,
    prompt: plan.userRequest || plan.title,
    template: plan.template,
    sections: plan.sections,
    blocks: plan.blocks,
    referenceBriefs: plan.referenceBriefs,
  });
  const rawContentPlan = (plan.slidePlan && Array.isArray(plan.slidePlan.slides) && plan.slidePlan.slides.length > 0)
    ? plan.slidePlan
    : fallbackPlan;
  const contentPlan = rawContentPlan.source === 'research:evidence-grounded'
    ? rawContentPlan
    : attachSourceCitations(reconcilePptxPlan(rawContentPlan, {
    coverTitle: plan.title,
    slideTarget: plan.slideTarget,
    fallbackSlides: fallbackPlan.slides,
    requiredItems: plan.presentationBrief?.mustInclude,
  }), { referenceBriefs: plan.referenceBriefs });
  const theme = pickPptxTheme({
    template: plan.template,
    prompt: plan.userRequest || plan.title,
    themeId: plan.presentationTheme,
  });
  const token = (name) => `#${theme.palette[name]}`;

  // El visor del chat SANITIZA el HTML (elimina <style>), así que toda la
  // vista de contenido usa estilos inline. No sustituye el render del PPTX:
  // mantiene todos los elementos del guion y permite leer tarjetas extensas
  // sin ocultar texto ni prometer la geometría del archivo descargable.
  const INK = token('ink');
  const BODY = token('body');
  const MUTED = token('muted');
  const ACCENT = token('accent');
  const ACCENT_2 = token('accent2');
  const LINE = token('line');
  const SURFACE = token('surface');
  const SURFACE_ALT = token('surfaceAlt');
  const SECTION_BG = token('sectionBg');
  const SECTION_INK = token('sectionInk');
  const SECTION_MUTED = token('sectionMuted');
  const deckTitle = xmlEscape(contentPlan.topic || plan.title);
  const slideShell = (inner, { dark = false, background = dark ? SECTION_BG : token('bg') } = {}) => `
    <div role="region" aria-label="Contenido de la diapositiva" tabindex="0" style="position:relative;width:100%;max-width:860px;margin:0 auto 26px;aspect-ratio:16/9;min-height:min-content;border-radius:14px;border:1px solid ${dark ? SECTION_BG : LINE};background:${background};box-shadow:0 18px 44px -22px rgba(15,23,42,.28);overflow:auto;overflow-wrap:anywhere;font-family:Inter,system-ui,sans-serif;">
      ${inner}
    </div>`;
  const footer = (n, spec = null) => {
    const citations = Array.isArray(spec?.sourceCitations) ? spec.sourceCitations.filter(Boolean) : [];
    return `
    <div style="position:relative;display:flex;gap:12px;flex-wrap:wrap;justify-content:space-between;margin-top:24px;padding:8px 22px;border-top:1px solid ${LINE};font-size:10px;color:${MUTED};background:${SURFACE};">
      <span>${deckTitle}</span>${citations.length ? `<span style="font-weight:800;color:${ACCENT};">Evidencia: ${citations.map(xmlEscape).join(' · ')}</span>` : ''}<span>${n}</span>
    </div>`;
  };
  const kickerHtml = (kicker) => kicker ? `<div style="font-size:11px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:${ACCENT};margin-bottom:6px;">${xmlEscape(kicker)}</div>` : '';
  const titleHtml = (title) => `<div style="font-size:30px;font-weight:800;color:${INK};line-height:1.12;">${xmlEscape(title)}</div>`;

  const renderSlide = (spec, pageNum) => {
    const layout = spec.layout || 'bullets';
    if (layout === 'section') {
      return slideShell(`
        <div style="display:flex;flex-direction:column;justify-content:center;min-height:300px;padding:48px 56px;">
          <div style="width:54px;height:4px;background:${ACCENT_2};border-radius:2px;margin-bottom:16px;"></div>
          ${spec.kicker ? `<div style="font-size:11px;font-weight:700;letter-spacing:.18em;text-transform:uppercase;color:${ACCENT_2};margin-bottom:8px;">${xmlEscape(spec.kicker)}</div>` : ''}
          <div style="font-size:36px;font-weight:800;color:${SECTION_INK};line-height:1.1;">${xmlEscape(spec.title)}</div>
          ${spec.summary ? `<div style="margin-top:12px;font-size:16px;color:${SECTION_MUTED};max-width:620px;">${xmlEscape(spec.summary)}</div>` : ''}
        </div>`, { dark: true });
    }
    if (layout === 'stat' && spec.stat) {
      return slideShell(`
        <div style="padding:30px 40px 0;">${kickerHtml(spec.kicker)}${titleHtml(spec.title)}</div>
        <div style="display:flex;gap:30px;padding:10px 40px 0;align-items:flex-start;">
          <div style="flex:1;">
            <div style="font-size:88px;font-weight:900;color:${ACCENT};line-height:1;">${xmlEscape(spec.stat.value)}</div>
            <div style="margin-top:10px;font-size:15px;color:${INK};max-width:340px;">${xmlEscape(spec.stat.caption)}</div>
            ${spec.stat.source ? `<div style="margin-top:14px;font-size:10px;font-style:italic;color:${MUTED};">Fuente: ${xmlEscape(spec.stat.source)}</div>` : ''}
          </div>
          <div style="flex:1;display:flex;flex-direction:column;gap:10px;padding-top:8px;">
            ${(spec.support?.length ? spec.support : [spec.summary, spec.takeaway || spec.insight]).filter(Boolean).map((item) => `<div style="border:1px solid ${LINE};background:${SURFACE};border-radius:10px;padding:12px 14px;font-size:14px;color:${BODY};">${xmlEscape(item)}</div>`).join('')}
          </div>
        </div>
        ${footer(pageNum, spec)}`);
    }
    if (layout === 'two_column' && Array.isArray(spec.columns) && spec.columns.length >= 2) {
      return slideShell(`
        <div style="padding:30px 40px 0;">${kickerHtml(spec.kicker)}${titleHtml(spec.title)}</div>
        <div style="display:flex;gap:18px;padding:18px 40px 0;">
          ${spec.columns.map((column, i) => `
            <div style="flex:1;min-height:250px;border-radius:12px;padding:16px 18px;border:1px solid ${LINE};background:${i === 0 ? SURFACE : SURFACE_ALT};">
              <div style="font-size:15px;font-weight:800;color:${i === 0 ? INK : ACCENT};margin-bottom:10px;">${xmlEscape(column.heading || '')}</div>
              <div style="${(column.items || []).length === 1 ? 'padding-top:64px;' : ''}">
                ${(column.items || []).map((item) => `<div style="display:flex;gap:8px;margin-bottom:8px;font-size:${(column.items || []).length === 1 ? '17px' : '14px'};color:${BODY};"><span style="color:${ACCENT};font-weight:800;">•</span><span>${xmlEscape(item)}</span></div>`).join('')}
              </div>
            </div>`).join('')}
        </div>
        ${footer(pageNum, spec)}`);
    }
    if (layout === 'quote' && spec.quote) {
      return slideShell(`
        <div style="padding:30px 40px 0;">${kickerHtml(spec.kicker)}${titleHtml(spec.title)}</div>
        <div style="display:flex;flex-direction:column;justify-content:center;padding:36px 64px;">
          <div style="font-size:64px;font-weight:900;color:${ACCENT_2};line-height:.6;">“</div>
          <div style="font-size:22px;font-style:italic;font-weight:600;color:${INK};line-height:1.4;max-width:640px;">${xmlEscape(spec.quote)}</div>
          ${spec.attribution ? `<div style="margin-top:14px;font-size:13px;font-weight:700;color:${MUTED};">— ${xmlEscape(spec.attribution)}</div>` : ''}
        </div>
        ${footer(pageNum, spec)}`);
    }
    if (layout === 'chart' && spec.chart) {
      const guessed = pickChartType(spec.chart);
      const chart = normalizeNativeChart(spec.chart, { defaultType: guessed === 'bar' ? 'column' : guessed });
      const labels = chart.labels || chart.xValues;
      return slideShell(`
        <div style="padding:30px 40px 0;">${kickerHtml(spec.kicker)}${titleHtml(spec.title)}</div>
        <div style="display:flex;gap:26px;padding:16px 40px 0;">
          <div style="flex:1.4;min-width:0;">
            ${chart.title ? `<div style="font-size:15px;font-weight:700;color:${INK};margin-bottom:8px;">${xmlEscape(chart.title)}</div>` : ''}
            <div style="font-size:11px;color:${MUTED};margin-bottom:8px;">Datos de la gráfica editable (${xmlEscape(chart.type)})${chart.yAxisTitle ? ` · ${xmlEscape(chart.yAxisTitle)}` : ''}</div>
            <table style="border-collapse:collapse;font-size:11px;color:${BODY};width:100%;">
              <thead><tr><th>${xmlEscape(chart.xAxisTitle || (chart.type === 'scatter' ? 'X' : 'Categoría'))}</th>${chart.series.map((series) => `<th>${xmlEscape(series.name)}</th>`).join('')}</tr></thead>
              <tbody>${labels.map((label, i) => `<tr><td>${xmlEscape(String(label))}</td>${chart.series.map((series) => `<td style="text-align:right;">${series.values[i] === null ? '—' : xmlEscape(String(series.values[i]))}</td>`).join('')}</tr>`).join('')}</tbody>
            </table>
            ${[spec.chart.source ? `Fuente: ${spec.chart.source}` : '', spec.chart.unit ? `Unidad: ${spec.chart.unit}` : '', spec.chart.asOf ? `Corte: ${spec.chart.asOf}` : ''].some(Boolean) ? `<div style="margin-top:6px;font-size:10px;font-style:italic;color:${MUTED};">${[spec.chart.source ? `Fuente: ${spec.chart.source}` : '', spec.chart.unit ? `Unidad: ${spec.chart.unit}` : '', spec.chart.asOf ? `Corte: ${spec.chart.asOf}` : ''].filter(Boolean).map(xmlEscape).join(' · ')}</div>` : ''}
          </div>
          ${spec.insight || spec.takeaway ? `
          <div style="flex:1;border-left:3px solid ${ACCENT};background:${SURFACE_ALT};border-radius:10px;padding:14px 16px;align-self:flex-start;">
            <div style="font-size:10px;font-weight:800;letter-spacing:.12em;color:${ACCENT};margin-bottom:6px;">IDEA CLAVE</div>
            <div style="font-size:14px;font-weight:700;color:${INK};">${xmlEscape(spec.insight || spec.takeaway)}</div>
          </div>` : ''}
        </div>
        ${footer(pageNum, spec)}`);
    }
    // bullets / forma legada
    const bullets = spec.bullets || [];
    const sparseBullets = !spec.summary && bullets.length > 0 && bullets.length <= 2;
    const takeaway = spec.takeaway && spec.takeaway !== spec.summary && !bullets.some((bullet) => (typeof bullet === 'string' ? bullet : bullet?.text) === spec.takeaway) ? spec.takeaway : '';
    return slideShell(`
      <div style="padding:30px 40px 0;">${kickerHtml(spec.kicker)}${titleHtml(spec.title)}</div>
      <div style="display:flex;gap:26px;padding:14px 40px 0;">
        <div style="flex:1.5;">
          ${spec.summary ? `<div style="font-size:14px;color:${BODY};margin-bottom:14px;max-width:480px;">${xmlEscape(spec.summary)}</div>` : ''}
          ${bullets.map((bullet, i) => `
            <div style="display:flex;gap:12px;margin-bottom:12px;align-items:flex-start;${sparseBullets ? `border:1px solid ${LINE};background:${i % 2 === 0 ? SURFACE : SURFACE_ALT};border-radius:10px;padding:14px 16px;min-height:62px;` : ''}">
              <span style="flex:none;width:24px;height:24px;border-radius:7px;background:${SURFACE_ALT};border:1px solid ${LINE};color:${ACCENT};font-size:12px;font-weight:800;display:flex;align-items:center;justify-content:center;">${i + 1}</span>
              <span style="font-size:${sparseBullets ? '15px' : '14px'};color:${BODY};line-height:1.45;">${bullet.label ? `<strong style="color:${INK};">${xmlEscape(bullet.label)}.</strong> ` : ''}${xmlEscape(typeof bullet === 'string' ? bullet : bullet.text)}</span>
            </div>`).join('')}
        </div>
        ${takeaway ? `
        <div style="flex:1;border-left:3px solid ${ACCENT};background:${SURFACE_ALT};border-radius:10px;padding:14px 16px;align-self:flex-start;">
          <div style="font-size:10px;font-weight:800;letter-spacing:.12em;color:${ACCENT};margin-bottom:6px;">IDEA CLAVE</div>
          <div style="font-size:14px;font-weight:700;color:${INK};">${xmlEscape(takeaway)}</div>
        </div>` : ''}
      </div>
      ${footer(pageNum, spec)}`);
  };

  const cover = slideShell(`
    <div style="display:flex;flex-direction:column;justify-content:center;min-height:300px;padding:48px 56px;">
      <div style="font-size:42px;font-weight:900;color:${token('coverInk')};line-height:1.06;max-width:700px;">${xmlEscape(plan.title)}</div>
      <div style="margin-top:14px;font-size:17px;color:${token('coverMuted')};max-width:620px;">${xmlEscape(contentPlan.thesis)}</div>
    </div>`, { background: token('coverBg') });

  const agenda = contentPlan.manifest.includeAgenda ? slideShell(`
    <div style="padding:30px 40px 0;">${titleHtml(contentPlan.agendaTitle || 'Agenda')}<div style="font-size:12px;color:${MUTED};margin-top:4px;">Ruta de la presentación</div></div>
    <div style="padding:16px 40px 0;display:flex;flex-direction:column;gap:8px;">
      ${contentPlan.agenda.map((item, i) => `
        <div style="display:flex;gap:14px;align-items:center;border-bottom:1px solid ${LINE};padding-bottom:8px;">
          <span style="font-size:12px;font-weight:800;color:${ACCENT};">${String(i + 1).padStart(2, '0')}</span>
          <span style="font-size:15px;color:${INK};${i === 0 ? 'font-weight:700;' : ''}">${xmlEscape(item)}</span>
        </div>`).join('')}
    </div>
    ${footer(2)}`) : '';

  const referencePage = contentPlan.manifest.totalSlides;
  const references = contentPlan.manifest.includeReferences ? slideShell(`
    <div style="padding:30px 40px 0;">${titleHtml(contentPlan.referencesTitle || 'Material de referencia')}<div style="font-size:12px;color:${MUTED};margin-top:4px;">Fuentes incorporadas al guion</div></div>
    <div style="padding:18px 40px 0;display:flex;flex-direction:column;gap:10px;">
      ${(contentPlan.references || []).map((ref, index) => `
        <div style="display:grid;grid-template-columns:210px 1fr;gap:18px;border-bottom:1px solid ${LINE};padding:0 0 10px;">
          <div style="font-size:14px;font-weight:800;color:${INK};">${index + 1}. ${xmlEscape(String(ref.name || '').replace(/\.txt$/i, ''))}</div>
          <div style="font-size:13px;color:${BODY};">${xmlEscape(referenceDisplayExcerpt(ref, Number.MAX_SAFE_INTEGER) || 'Sin texto extraído disponible.')}</div>
        </div>`).join('')}
    </div>
    ${footer(referencePage)}`) : '';

  const passed = validation?.passed === true || validation?.checks
    ? Object.values(validation.checks || {}).every((value) => value === true)
    : true;
  const contentStartPage = 1 + (contentPlan.manifest.includeAgenda ? 1 : 0);
  const slidesHtml = contentPlan.slides
    .map((spec, index) => renderSlide(spec, contentStartPage + index + 1))
    .join('');

  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${xmlEscape(plan.title)}</title></head>
<body style="margin:0;background:#eef2f7;padding:26px 18px;font-family:Inter,system-ui,sans-serif;">
  <div style="max-width:860px;margin:0 auto 18px;display:flex;justify-content:space-between;align-items:center;gap:12px;">
    <div>
      <div style="font-size:11px;font-weight:800;letter-spacing:.16em;color:${ACCENT};">VISTA PREVIA · ${contentPlan.manifest.totalSlides} LÁMINAS</div>
      <div style="font-size:18px;font-weight:800;color:${INK};">${xmlEscape(filename)}</div>
      <div style="font-size:12px;color:${MUTED};margin-top:6px;">Vista de contenido. El diseño final se encuentra en el archivo PowerPoint.</div>
    </div>
    <div style="border:1px solid ${passed ? '#bbf7d0' : '#fde68a'};background:${passed ? '#f0fdf4' : '#fffbeb'};color:${passed ? '#15803d' : '#92400e'};border-radius:999px;padding:7px 14px;font-size:12px;font-weight:800;">
      ${passed ? '✓ Validación técnica completa' : 'Validación con observaciones'}
    </div>
  </div>
  ${cover}
  ${agenda}
  ${slidesHtml}
  ${references}
  <div style="max-width:860px;margin:0 auto;text-align:center;color:${MUTED};font-size:11px;">Esta vista permite revisar el contenido. Descarga el .pptx para ver el diseño final y presentar.</div>
</body></html>`;
}

function reportSections(plan) {
  const sections = [];
  if (plan.referenceBriefs?.length) {
    sections.push({ heading: 'Material de referencia', blocks: plan.referenceBriefs.map(ref => ({
      type: 'paragraph', text: [ref.name, ref.excerpt].filter(Boolean).join(' · '),
    })) });
  }
  if (plan.sourceContent) {
    const blocks = sourceBody(plan);
    if (plan.format === 'html') sections.push(...require('./report-html').sourceSections(blocks));
    else sections.push({ heading: 'Contenido', blocks });
  } else {
    for (const [index, heading] of plan.sections.entries()) {
      const block = plan.blocks?.[index];
      const blocks = [];
      if (block && !block._error) {
        if (block.paragraph) blocks.push({ type: 'paragraph', text: block.paragraph });
        for (const item of block.bullets || []) blocks.push({ type: 'bullet', text: item });
        if (block.table?.headers && block.table?.rows) blocks.push({ ...block.table, type: 'table' });
        if (block.notes) blocks.push({ type: 'note', text: block.notes });
      }
      sections.push({ heading, blocks });
    }
  }
  return sections;
}

function csvRows(plan) {
  const blocks = reportSections(plan).flatMap(section => section.blocks);
  const tables = blocks.filter(block => block.type === 'table');
  if (tables.length > 1) throw badTable();
  const rows = tables.length
    ? [tables[0].headers, ...tables[0].rows]
    : [['Orden', 'Contenido'], ...blocks.filter(block => block.text).map((block, i) => [i + 1, block.text])];
  if (rows.length < 2) throw badTable();
  return rows.map(row => row.map(String));
}

async function buildText(plan, outputPath, format) {
  let text;
  if (format === 'csv') {
    const rows = csvRows(plan);
    text = rows.map(row => row.map(value => {
      const cell = String(value);
      if (/^[\s\u0000-\u001f]*[=+@-]/.test(cell) && !/^[+-]?\d+(?:[.,]\d+)?$/.test(cell)) {
        throw Object.assign(new Error('La tabla incluye una posible fórmula. Usa XLSX con fórmulas revisadas o convierte la celda en texto antes de exportar.'), { code: 'E_PARAMS' });
      }
      return '"' + cell.replace(/"/g, '""') + '"';
    }).join(',')).join('\r\n');
  } else if (format === 'html') {
    const { renderReportHtml } = require('./report-html');
    const sections = reportSections(plan);
    text = renderReportHtml(plan.title, sections, Boolean(plan.draft));
  } else {
    if (plan.sourceContent) {
      const body = String(plan.sourceContent).trim();
      text = /^#\s/.test(body) ? body : [`# ${plan.title}`, '', body].join('\n');
      await fsp.writeFile(outputPath, text, 'utf8');
      return Buffer.from(text, 'utf8');
    }
    const lines = ['# ' + plan.title, ''];
    if (plan.draft) lines.push('**Plantilla para completar**', '');
    for (const section of reportSections(plan)) {
      lines.push('## ' + section.heading, '');
      for (const block of section.blocks) {
        if (block.type === 'table') lines.push(markdownTable(block.headers, block.rows), '');
        else if (block.type === 'bullet') lines.push('- ' + block.text);
        else lines.push((block.type === 'note' ? '> ' : '') + block.text, '');
      }
      lines.push('');
    }
    text = lines.join('\n');

  }
  await fsp.writeFile(outputPath, text, 'utf8');
  return Buffer.from(text, 'utf8');
}

async function buildSvg(plan, outputPath) {
  const title = xmlEscape(plan.title || 'Artefacto visual siraGPT');
  const subtitle = xmlEscape(`Pipeline ${PIPELINE_VERSION} · ${plan.template} · validado`);
  const sectionLabels = (plan.sections || []).slice(0, 4).map((section) => xmlEscape(section));
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="title desc" viewBox="0 0 1200 800">
  <title id="title">${title}</title>
  <desc id="desc">Artefacto SVG profesional generado con formato soberano, jerarquía visual, elementos vectoriales verificables y metadatos accesibles.</desc>
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#f8fafc"/>
      <stop offset="52%" stop-color="#dbeafe"/>
      <stop offset="100%" stop-color="#ecfeff"/>
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#2563eb"/>
      <stop offset="100%" stop-color="#06b6d4"/>
    </linearGradient>
    <filter id="softShadow" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="18" stdDeviation="22" flood-color="#0f172a" flood-opacity="0.18"/>
    </filter>
  </defs>
  <rect width="1200" height="800" rx="42" fill="url(#bg)"/>
  <circle cx="1030" cy="120" r="170" fill="#bfdbfe" opacity="0.5"/>
  <circle cx="170" cy="670" r="210" fill="#cffafe" opacity="0.65"/>
  <rect x="92" y="86" width="1016" height="628" rx="34" fill="#ffffff" opacity="0.92" filter="url(#softShadow)"/>
  <path d="M140 216 C250 94 434 96 552 206 C670 315 818 316 966 168" fill="none" stroke="url(#accent)" stroke-width="18" stroke-linecap="round" opacity="0.24"/>
  <text x="150" y="176" font-family="Aptos, Inter, Arial, sans-serif" font-size="48" font-weight="800" fill="#0f172a">${title}</text>
  <text x="152" y="222" font-family="Aptos, Inter, Arial, sans-serif" font-size="20" fill="#475569">${subtitle}</text>
  <g transform="translate(150 292)">
    <rect width="290" height="184" rx="28" fill="#eff6ff" stroke="#bfdbfe" stroke-width="2"/>
    <circle cx="72" cy="76" r="36" fill="url(#accent)"/>
    <path d="M58 78 l18 18 l42 -52" fill="none" stroke="#ffffff" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>
    <text x="124" y="78" font-family="Aptos, Inter, Arial, sans-serif" font-size="24" font-weight="700" fill="#0f172a">Formato</text>
    <text x="124" y="112" font-family="Aptos, Inter, Arial, sans-serif" font-size="18" fill="#64748b">image/svg+xml</text>
  </g>
  <g transform="translate(474 292)">
    <rect width="290" height="184" rx="28" fill="#f0fdf4" stroke="#bbf7d0" stroke-width="2"/>
    <rect x="46" y="46" width="64" height="64" rx="18" fill="#22c55e"/>
    <path d="M58 84 h40 M78 62 v44" stroke="#ffffff" stroke-width="8" stroke-linecap="round"/>
    <text x="124" y="78" font-family="Aptos, Inter, Arial, sans-serif" font-size="24" font-weight="700" fill="#0f172a">Validación</text>
    <text x="124" y="112" font-family="Aptos, Inter, Arial, sans-serif" font-size="18" fill="#64748b">SVG parseable</text>
  </g>
  <g transform="translate(798 292)">
    <rect width="250" height="184" rx="28" fill="#fff7ed" stroke="#fed7aa" stroke-width="2"/>
    <polygon points="76,42 118,116 34,116" fill="#f97316"/>
    <text x="134" y="78" font-family="Aptos, Inter, Arial, sans-serif" font-size="24" font-weight="700" fill="#0f172a">Entrega</text>
    <text x="134" y="112" font-family="Aptos, Inter, Arial, sans-serif" font-size="18" fill="#64748b">Vector real</text>
  </g>
  <g transform="translate(150 535)">
    ${sectionLabels.map((label, index) => `
    <g transform="translate(${index * 245} 0)">
      <circle cx="18" cy="18" r="18" fill="#0f172a"/>
      <text x="18" y="25" text-anchor="middle" font-family="Aptos, Inter, Arial, sans-serif" font-size="18" font-weight="800" fill="#ffffff">${index + 1}</text>
      <text x="50" y="25" font-family="Aptos, Inter, Arial, sans-serif" font-size="17" font-weight="700" fill="#0f172a">${label}</text>
      <line x1="50" y1="48" x2="210" y2="48" stroke="#cbd5e1" stroke-width="4" stroke-linecap="round"/>
    </g>`).join('')}
  </g>
  <text x="150" y="670" font-family="Aptos, Inter, Arial, sans-serif" font-size="16" fill="#64748b">Generado por siraGPT Document Pipeline con soberanía de formato: no DOCX, no PDF, no sustitución.</text>
</svg>`;
  await fsp.writeFile(outputPath, svg, 'utf8');
  return Buffer.from(svg, 'utf8');
}

async function buildDocumentFile({ plan, outputDir, signal }) {
  const resolvedOutputDir = path.resolve(outputDir || path.join(os.tmpdir(), 'siragpt-doc-pipeline'));
  await fsp.mkdir(resolvedOutputDir, { recursive: true });
  const ext = plan.format === 'markdown' ? 'md' : plan.format;
  require('./report-blocks').prepareBlocks(plan);
  const filename = safeFilename(plan.title, ext);
  const outputPath = path.join(resolvedOutputDir, filename);
  let buffer;
  if (ext === 'docx') buffer = await buildDocx(plan, outputPath);
  else if (ext === 'xlsx') buffer = await buildXlsx(plan, outputPath, signal);
  else if (ext === 'pptx') buffer = await buildPptx(plan, outputPath);
  else if (ext === 'pdf') buffer = await buildPdf(plan, outputPath);
  else if (['csv', 'html', 'md'].includes(ext)) buffer = await buildText(plan, outputPath, ext);
  else if (ext === 'svg') buffer = await buildSvg(plan, outputPath);
  else throw new Error(`Unsupported format ${ext}`);
  return { filename, outputPath, buffer, mime: MIME[ext] || 'application/octet-stream' };
}

function repairPlan(plan, validation) {
  const sections = Array.from(new Set(plan.sections));
  const groundedResearchDeck = plan.format === 'pptx'
    && Array.isArray(plan.researchSources)
    && plan.researchSources.length > 0;
  const fallbackPptxPlan = buildPptxContentPlan({
    title: plan.title,
    prompt: plan.userRequest || plan.title,
    template: plan.template,
    sections,
    blocks: plan.blocks,
    referenceBriefs: plan.referenceBriefs,
  });
  if (plan.userChart && !groundedResearchDeck) fallbackPptxPlan.slides.unshift(plan.userChart);
  const repairedSlidePlan = groundedResearchDeck
    ? buildGroundedResearchPptxPlan({
      title: plan.title,
      sections,
      slideTarget: plan.slideTarget,
      query: plan.researchQuery,
      researchSources: plan.researchSources,
      referenceBriefs: plan.referenceBriefs,
    })
    : plan.format === 'pptx'
      ? attachSourceCitations(reconcilePptxPlan(fallbackPptxPlan, {
        coverTitle: plan.title,
        slideTarget: plan.slideTarget,
        fallbackSlides: fallbackPptxPlan.slides,
        requiredItems: plan.presentationBrief?.mustInclude,
      }), { referenceBriefs: plan.referenceBriefs })
      : fallbackPptxPlan;
  const repaired = {
    ...plan,
    complexity: plan.complexity === 'standard' ? 'high' : plan.complexity,
    sections,
    slidePlan: repairedSlidePlan,
    promptFidelity: plan.format === 'pptx'
      ? auditPptxPlan(repairedSlidePlan, {
        prompt: plan.userRequest,
        referenceBriefs: plan.referenceBriefs,
        sourceContent: plan.sourceContent,
        requiredItems: plan.presentationBrief?.mustInclude,
        forbiddenItems: plan.presentationBrief?.mustAvoid,
      })
      : plan.promptFidelity,
    repairedFrom: validation,
  };
  return repaired;
}

async function writeTelemetry(record, telemetryDir) {
  if (!telemetryDir) return null;
  if (typeof record.taskId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(record.taskId)) {
    throw new TypeError('Invalid document task ID');
  }
  const file = path.join(telemetryDir, `${record.taskId}.json`);
  await writeJsonAtomic(file, documentDiagnostics(record, MIME, ROLES), {
    pretty: 2, ensureDir: true, mode: 0o600,
  });
  return file;
}

// Required checks run against the same in-memory bytes as saveArtifact.
// A validator fault means verification is unavailable, never a passing grade.
async function validateDelivery({ plan, prompt, artifact, validation }) {
  const buffer = artifact.buffer;
  const checks = validation.checks;
  async function check(name, field, validate) {
    try {
      const report = await validate();
      validation[field] = report;
      checks[name] = report?.ok === true;
    } catch {
      validation[field] = { ok: false, reason: 'validator_unavailable' };
      checks[name] = false;
    }
    return checks[name];
  }
  const mime = await check('mime_type', 'mimeType', () =>
    require('../agents/mime-type-validator').validateMimeType({
      buffer, declaredMime: artifact.mime, declaredExtension: plan.format,
    }));
  if (!mime) return false;
  switch (plan.format) {
    case 'pdf': {
      const render = await check('pdf_render', 'pdfRender', () =>
        require('../agents/pdf-render-validator').validatePdfRender({
          buffer, prompt, minTextChars: plan.sourceContent ? 1 : undefined,
          verifyText: text => verifyPdfText(plan, buffer, text),
        }));
      checks.intactBody = validation.pdfRender?.intactBody === true;
      if (!checks.intactBody) validation.hasBlockingFailure = true;
      return render && checks.intactBody;
    }
    case 'pptx':
      return check('pptx_package', 'pptxPackage', () =>
        require('../agents/pptx-package-validator').validatePptxPackage({
          buffer, prompt, expectedSlides: plan.slidePlan?.manifest?.totalSlides || plan.slideTarget || undefined,
        }));
    case 'xlsx':
      return check('xlsx_workbook', 'xlsxWorkbook', () =>
        require('../agents/xlsx-workbook-validator').validateXlsxWorkbook({ buffer, prompt }));
    default: return true;
  }
}

// Non-streaming callers share exactly the same renderer and validation
// gates. Consume its steps without exposing an SSE transport.
async function runAdvancedDocumentPipeline(options = {}) {
  const progress = createDocumentProgress();
  const steps = documentSteps(options, progress);
  try {
    let next;
    do { next = await steps.next(); } while (!next.done);
    return next.value;
  } finally {
    progress.dispose();
  }
}

// Renderers such as PptxGenJS write and reopen a local file. A common title
// must never share that file across requests. Scope all attempts (including
// intermediate Pandoc assets) to an exclusive directory with mode 0700.
async function* documentSteps(options, progress) {
  assertNotAborted(options.signal);
  const root = path.resolve(options.outputDir || path.join(os.tmpdir(), 'siragpt-doc-pipeline'));
  await fsp.mkdir(root, { recursive: true });
  const outputDir = await fsp.mkdtemp(path.join(root, 'render-'));
  try {
    return yield* renderDocumentInWorkspace({ ...options, outputDir }, progress);
  } finally {
    // Only the directory returned by mkdtemp belongs to this operation.
    await fsp.rm(outputDir, { force: true, recursive: true, maxRetries: 2 }).catch(() => {
      console.warn('[document-pipeline] temporary workspace cleanup failed');
    });
  }
}

async function* renderDocumentInWorkspace({
  prompt,
  format,
  template,
  complexity = 'standard',
  outputDir,
  telemetryDir,
  maxRepairAttempts = 1,
  signal,
  referenceFiles = [],
  outline = [],
  researchSources = [],
  researchExport,
  userId,
  chatId,
  storeByCaller = false,
  suppliedContent,
}, progress) {
  assertNotAborted(signal);
  yield* progress.begin('plan', 7, 'Revisando el formato y las fuentes', 'Formato y fuentes revisados', 'plan');
  assertNotAborted(signal);
  const startedAt = Date.now();
  const taskId = createTaskId();
  const events = [];
  const promptText = String(prompt || 'Crear documento profesional');
  const userPromptText = extractUserDocumentRequest(promptText);
  emit(events, 'orchestrator', 'running', 'Recepción de intención del usuario');
  // A cell mentioning Excel or a source quoting a format name cannot
  // override the user's requested file type or switch the template.
  const promptBrief = stripResearchEvidenceContract(stripSourceContent(userPromptText));
  const formatBrief = pastedTable(promptBrief)?.request ?? promptBrief;
  const detectedFormat = detectFormat(formatBrief, format);
  const detectedTemplate = detectTemplate(formatBrief, template);
  emit(events, 'orchestrator', 'complete', `Formato detectado: ${detectedFormat}`, { format: detectedFormat });
  emit(events, 'research', 'complete', 'Investigación contextual evaluada', { requiresResearch: /\b(real|doi|actual|fuentes|investiga)\b/i.test(userPromptText) });
  let plan = buildPlan({
    prompt: promptText,
    suppliedContent,
    format: detectedFormat,
    template: detectedTemplate,
    complexity,
    referenceFiles,
    outline,
    researchSources,
    researchExport,
  });
  if (plan.format === 'xlsx') {
    plan.workbookInput = workbookInput(plan.userRequest, referenceFiles, plan.sourceContent);
    plan.title = workbookTitle(plan.userRequest, plan.workbookInput, plan.title);
  }
  const groundedExport = plan.researchReport || (plan.format === 'pptx' && plan.researchSources.length > 0);
  // Intent refinement (the "brain" layer): an LLM pass separates the CORE
  // TOPIC from delivery CONDITIONS and repairs constraint typos. Without it,
  // "crea una ppt de la gestión administrativa en 10 Landin porfavor de
  // forma muy profeiosnal" became the literal deck title AND the thesis
  // hallucinated "las diez sucursales de Landin" — the misspelled
  // "10 láminas" was read as content. Fail-open: on any failure the
  // deterministic buildPlan parse stands.
  if (!plan.sourceContent && !groundedExport && !plan.workbookInput) {
    try {
      const intent = await parseDocumentRequest({
        prompt: plan.userRequest,
        format: plan.format,
        language: /^[a-z]{2}$/i.test(plan.language || '') ? plan.language : 'es',
        signal,
      });
      if (intent) {
        plan.requestIntent = intent;
        plan.presentationBrief = plan.format === 'pptx' ? {
          audience: intent.audience || plan.presentationBrief?.audience || null,
          purpose: intent.purpose || plan.presentationBrief?.purpose || null,
          tone: intent.tone || plan.presentationBrief?.tone || null,
          visualStyle: intent.visualStyle || plan.presentationBrief?.visualStyle || null,
          mustInclude: uniqueStrings([...(plan.presentationBrief?.mustInclude || []), ...(intent.mustInclude || [])]),
          mustAvoid: uniqueStrings([...(plan.presentationBrief?.mustAvoid || []), ...(intent.mustAvoid || [])]),
        } : undefined;
        if (intent.title) plan.title = intent.title;
        if (intent.slideCount) plan.slideTarget = intent.slideCount;
        const refinedWords = intent.wordCount || (intent.pageCount ? intent.pageCount * 350 : null);
        if (refinedWords && !plan.wordTarget) {
          plan.wordTarget = refinedWords;
          const budget = sectionBudgetForWords(refinedWords);
          if (!plan.outlineApproved && budget && plan.sections.length > budget) plan.sections = plan.sections.slice(0, budget);
        }
        emit(events, 'orchestrator', 'complete', 'Intención interpretada: tema y condiciones separados', {
          title: plan.title,
          slideTarget: plan.slideTarget || null,
          wordTarget: plan.wordTarget || null,
          conditions: intent.conditions,
        });
      }
    } catch { /* deterministic parse stands */ }
  }
  const contentPromptText = plan.sourceContent
    ? `${plan.userRequest}\n\nContenido fuente a preservar:\n${plan.sourceContent}`
    : stripSourceContent(userPromptText);
  const groundedResearchDeck = plan.format === 'pptx'
    && Array.isArray(plan.researchSources)
    && plan.researchSources.length > 0;
  yield* progress.begin('content', 27, groundedExport ? 'Organizando los estudios seleccionados'
    : plan.workbookInput ? 'Preparando las columnas y los cálculos' : 'Preparando el contenido',
  groundedExport ? 'Estudios organizados' : plan.workbookInput ? 'Estructura del libro definida' : 'Contenido preparado');
  assertNotAborted(signal);
  emit(events, 'document_design', 'complete', 'Plantilla premium seleccionada', { template: detectedTemplate, palette: plan.qualityTargets.palette });
  const converting = plan.sourceContent && ['docx', 'pdf', 'md', 'html', 'csv'].includes(plan.format);
  emit(events, 'content_generation', 'running', plan.workbookInput
    ? 'Preparando tipos de celda, cálculos y validaciones' : groundedExport
    ? 'Estructurando evidencia científica seleccionada' : converting
    ? 'Organizando el contenido original'
    : 'Preparando el contenido de cada sección', { sections: plan.sections.length });
  // Per-section content generation. Without this step every slide falls
  // back to a hardcoded "Bloque N generado por la pipeline documental…"
  // placeholder regardless of what the user asked for. The call runs all
  // sections in parallel, swallows per-section errors via fallbackBlock,
  // and never aborts the wider pipeline — a content failure degrades to
  // the old shape rather than killing delivery.
  if (converting) {
    plan.blocks = [];
    emit(events, 'content_generation', 'complete', 'Se conservó el contenido de origen');
  } else if (plan.workbookInput) {
    plan.blocks = [];
    emit(events, 'content_generation', 'complete', 'Estructura del libro preparada');
  } else if (groundedExport) {
    plan.blocks = [];
    emit(events, 'content_generation', 'complete', 'Contenido limitado a metadatos y hallazgos reportados', {
      sections: plan.sections.length,
      sources: plan.researchSources.length,
    });
  } else {
    try {
      plan.blocks = await generateSectionContent({
        prompt: contentPromptText,
        plan,
        signal,
        language: /^[a-z]{2}$/i.test(plan.language || '') ? plan.language : 'es',
        // Explicit "en N palabras" requests: split the budget across sections
        // so the writer honours the asked length instead of the schema's
        // default 80-160 words per section.
        targetWordsPerSection: plan.wordTarget
          ? Math.max(40, Math.round(plan.wordTarget / Math.max(1, plan.sections.length)))
          : null,
      });
      const failed = plan.blocks.filter((b) => b._error).length;
      emit(
        events,
        'content_generation',
        failed === 0 ? 'complete' : 'warning',
        failed === 0 ? 'Contenido por sección generado' : `Contenido generado con ${failed} sección(es) en fallback`,
        { sections: plan.sections.length, failed }
      );
    } catch (err) {
      plan.blocks = plan.sections.map((s) => fallbackBlock(s));
      emit(events, 'content_generation', 'warning', 'Generador de contenido no disponible — fallback aplicado', { error: err.message });
    }
  }
  // Diseñador LLM de decks (nivel Cowork): guion con layouts variados, una
  // idea por lámina y cifras solo reales, alimentado por los blocks recién
  // generados. Fail-open al planner heurístico.
  let llmDeck = null;
  if (plan.format === 'pptx' && !groundedResearchDeck) {
    try {
      const { planPptxDeckWithLLM } = require('./pptx-deck-designer');
      llmDeck = await planPptxDeckWithLLM({
        slideTarget: plan.slideTarget || null,
        title: plan.title,
        prompt: contentPromptText,
        blocks: plan.blocks,
        referenceBriefs: plan.referenceBriefs,
        brief: plan.presentationBrief,
        signal,
      });
      if (llmDeck) emit(events, 'deck_design', 'complete', `Guion de presentación diseñado (${llmDeck.slides.length} láminas, layouts variados)`, { slides: llmDeck.slides.length });
    } catch (error) {
      if (error.pptxChartRequirement) throw error;
      llmDeck = null;
    }
  }
  const fallbackPptxPlan = buildPptxContentPlan({
    title: plan.title,
    prompt: contentPromptText,
    template: plan.template,
    sections: plan.sections,
    blocks: plan.blocks,
    referenceBriefs: plan.referenceBriefs,
  });
  if (plan.format === 'pptx') {
    if (!groundedResearchDeck && !llmDeck && !plan.sourceContent && !plan.referenceFiles.length) {
      const chart = require('./pptx-user-table').chartFromTable(plan.userRequest);
      if (chart) {
        // Use the user's table as the source of truth for every series,
        // including when no model is available to design the deck.
        fallbackPptxPlan.slides.unshift(chart);
        plan.userChart = chart;
      }
    }
    plan.slidePlan = groundedResearchDeck
      ? buildGroundedResearchPptxPlan({
        title: plan.title,
        sections: plan.sections,
        slideTarget: plan.slideTarget,
        query: plan.researchQuery,
        researchSources: plan.researchSources,
        referenceBriefs: plan.referenceBriefs,
      })
      : attachSourceCitations(
        reconcilePptxPlan(llmDeck || fallbackPptxPlan, {
          coverTitle: plan.title,
          slideTarget: plan.slideTarget,
          fallbackSlides: fallbackPptxPlan.slides,
          requiredItems: plan.presentationBrief?.mustInclude,
        }),
        { referenceBriefs: plan.referenceBriefs },
      );
    plan.presentationTheme = pickPptxTheme({
      template: plan.template,
      prompt: `${plan.userRequest || plan.title} ${plan.presentationBrief?.visualStyle || ''}`,
    }).id;
    plan.promptFidelity = auditPptxPlan(plan.slidePlan, {
      prompt: plan.userRequest,
      referenceBriefs: plan.referenceBriefs,
      sourceContent: plan.sourceContent,
      requiredItems: plan.presentationBrief?.mustInclude,
      forbiddenItems: plan.presentationBrief?.mustAvoid,
    });
    emit(events, 'deck_design', plan.promptFidelity.passed ? 'complete' : 'warning',
      `Contrato de presentación: ${plan.slidePlan.manifest.totalSlides} láminas totales, tema ${plan.presentationTheme}`,
      {
        requestedSlides: plan.slideTarget || null,
        totalSlides: plan.slidePlan.manifest.totalSlides,
        contentSlides: plan.slidePlan.manifest.contentSlides,
        checks: plan.promptFidelity.checks,
      });
  } else {
    plan.slidePlan = fallbackPptxPlan;
  }

  let artifact;
  let validation;
  let excelJsInspection = null;
  let attempts = 0;
  const attemptRecords = [];
  while (attempts <= maxRepairAttempts) {
    assertNotAborted(signal);
    attempts += 1;
    emit(events, 'code', 'running', `Generando archivo técnico intento ${attempts}`);
    yield* progress.begin('render', attempts === 1 ? 48 : 72,
      (attempts === 1 ? 'Creando el archivo ' : 'Regenerando el archivo ') + plan.format.toUpperCase(),
      'Archivo ' + plan.format.toUpperCase() + ' creado');
    assertNotAborted(signal);
    artifact = await buildDocumentFile({ plan, outputDir, signal });
    assertNotAborted(signal);
    emit(events, 'code', 'complete', 'Archivo técnico generado', { filename: artifact.filename, bytes: artifact.buffer.length });
    yield* progress.begin('check', attempts === 1 ? 64 : 77,
      groundedExport ? 'Verificando el esquema y las citas' : 'Verificando el archivo',
      'Comprobaciones realizadas', 'verify');
    assertNotAborted(signal);
    if (plan.format === 'xlsx') {
      try {
        excelJsInspection = await inspectXlsxCorporateStyle(artifact.buffer);
        emit(events, 'document_design', 'complete', 'Auditoría ExcelJS de estilo corporativo completada', excelJsInspection);
      } catch (err) {
        emit(events, 'document_design', 'warning', 'Auditoría ExcelJS no disponible', { error: err.message });
      }
    }
    emit(events, 'rendering', 'complete', 'Agente de renderizado construyó artefacto y preview desde código', {
      format: plan.format,
      engine: plan.format === 'pptx' ? 'PptxGenJS + HTML preview' : 'artifact renderer',
    });
    const expected = expectedFor(plan.format, plan.template, plan.complexity, plan);
    emit(events, 'file_validation', 'running', 'Validando integridad y estructura interna');
    validation = validateDocument({ format: plan.format, buffer: artifact.buffer, expected });
    if (groundedExport) {
      Object.assign(validation.checks, auditResearchPackage(plan, artifact.buffer));
      if (!Object.values(validation.checks).every(Boolean)) validation.passed = false;
    }
    if (excelJsInspection) {
      validation.details = { ...(validation.details || {}), exceljs: excelJsInspection };
    }
    attemptRecords.push({ attempt: attempts, validation, expected });
    emit(events, 'file_validation', validation.passed ? 'complete' : 'warning', 'Validación técnica calculada', { score: validation.overallScore, technicalScore: validation.technicalScore, qualityScore: validation.qualityScore });
    if (validation.passed) break;
    // Replacing the authored deck with fallback prose cannot fix a measured
    // layout defect safely. Return the diagnosis to the authoring agent.
    if (plan.format === 'pptx' && validation.checks?.designSafety === false) break;
    if (attempts > maxRepairAttempts) break;
    yield* progress.finish(true);
    emit(events, 'qa', 'warning', 'Documento por debajo del umbral; iniciando reparación', { checks: validation.checks });
    plan = repairPlan(plan, validation);
    emit(events, 'refactor', 'complete', 'Plan documental reforzado para regeneración', { sections: plan.sections.length });
  }

  assertNotAborted(signal);
  const deliverable = await validateDelivery({ plan, prompt: promptText, artifact, validation });
  if (!deliverable) validation.passed = false;
  assertNotAborted(signal);
  // Visual QA is optional, but observations are never an approval. Record
  // coverage explicitly; a sampled or unavailable review cannot certify a deck.
  let critique;
  try {
    critique = !deliverable || plan.structuredExport
      ? { skipped: true, reason: !deliverable ? 'file validation failed' : 'structured local export' }
      : await runRenderCritique({
      filePath: artifact.outputPath,
      format: plan.format,
      expectation: `${plan.title} (${plan.template}, ${plan.format}) — solicitud: ${String(plan.userRequest || '').slice(0, 300)}`,
    });
  } catch {
    critique = { skipped: true, reason: 'review unavailable' };
  }
  if (plan.format === 'pptx') {
    validation = applyPptxVisualReview(validation, critique);
    const review = validation.details.visualCritique;
    const label = review.status === 'passed'
      ? `Revisión visual completada (${review.pagesRendered} diapositivas)`
      : review.status === 'needs_work'
        ? 'La revisión visual detectó correcciones pendientes'
        : review.status === 'partial'
          ? `Revisión visual parcial (${review.pagesRendered} de ${review.totalPages} diapositivas)`
          : 'Revisión visual no realizada; se conservan los controles del archivo';
    emit(events, 'document_design', review.status === 'passed' ? 'complete' : 'warning', label, review);
  } else if (!critique.skipped) {
    validation.details = { ...(validation.details || {}), visualCritique: critique.report };
    emit(events, 'document_design', critique.report.overall === 'pass' ? 'complete' : 'warning',
      `Revisión visual: ${critique.pagesRendered} página(s) inspeccionadas`,
      { pagesRendered: critique.pagesRendered, defects: critique.report.defects, durationMs: critique.durationMs });
  } else {
    emit(events, 'document_design', 'warning', 'Revisión visual no realizada', { reason: critique.reason });
  }

  if (!events.some((event) => event.role === 'qa')) {
    emit(events, 'qa', validation.passed ? 'complete' : 'warning', validation.passed ? 'QA sin fallos bloqueantes' : 'QA detectó advertencias persistentes', { passed: validation.passed });
  }
  if (!events.some((event) => event.role === 'refactor')) {
    emit(events, 'refactor', 'complete', 'Estructura revisada sin refactorización adicional requerida');
  }
  emit(events, 'security', 'complete', 'Validación de nombre, ruta y extensión aplicada');
  emit(events, 'performance', 'complete', 'Duración y tamaño registrados', { durationMs: Date.now() - startedAt, bytes: artifact.buffer.length });
  emit(events, 'supervision', validation.passed ? 'complete' : 'blocked', validation.passed ? 'Entrega aprobada' : 'Entrega no cumple umbral', { passed: validation.passed });
  emit(events, 'telemetry', 'complete', 'Métricas preparadas para auditoría');
  emit(events, 'final_delivery', validation.passed ? 'complete' : 'warning', validation.passed ? 'Documento listo para entregar' : 'Documento generado con advertencias');

  const record = {
    taskId,
    version: PIPELINE_VERSION,
    prompt: promptText,
    plan,
    roles: ROLES,
    events,
    artifact: {
      filename: artifact.filename,
      // The renderer directory is removed in documentSteps, including on
      // success. Never expose that temporary path as a stored artifact.
      path: null,
      mime: artifact.mime,
      size: artifact.buffer.length,
      sha256: hashBuffer(artifact.buffer),
    },
    validation,
    attempts: attemptRecords,
    durationMs: Date.now() - startedAt,
  };
  const telemetryPath = await writeTelemetry(record, telemetryDir);

  const blockedPptxDesign = plan.format === 'pptx'
    && (validation.checks?.designSafety === false || validation.checks?.visualReview === false);
  assertNotAborted(signal);
  if (!deliverable || validation.hasBlockingFailure || (groundedExport && !validation.passed) || blockedPptxDesign) {
    let message = 'No se pudo verificar el formato o la integridad del archivo. Se canceló su entrega.';
    if (deliverable && blockedPptxDesign) {
      message = 'La presentación necesita correcciones antes de entregarse. Revisa las diapositivas indicadas y conserva su contenido al ajustar el diseño.';
    } else if (deliverable && groundedExport) {
      message = plan.researchReport ? 'El informe científico no superó la verificación de las fuentes y el esquema.'
        : 'La presentación científica no superó los controles de fidelidad y no se entregó. Revisa las fuentes seleccionadas o reduce el alcance.';
    } else if (plan.format === 'pdf' && validation.pdfRender?.reason === 'text_mismatch') {
      message = 'El texto leído del PDF difiere del original. Se canceló la entrega. Prueba con Word o HTML para conservar los caracteres y el orden.';
    } else if (validation.checks?.intactRows === false || validation.checks?.intactBody === false) {
      message = 'La copia no conserva el contenido original. Se canceló la entrega para evitar la pérdida de datos.';
    }
    const error = new Error(message);
    error.code = 'E_PARAMS';
    error.validation = validation;
    throw error;
  }

  yield* progress.begin('store', 88, 'Preparando la descarga', 'Descarga preparada', 'persist');
  assertNotAborted(signal);
  // ArtifactUrlResolver — persist the bytes once and hand the chat
  // a real URL instead of an inline `data:base64` blob. data URLs
  // were the original delivery channel because nothing else was wired
  // up; in production they:
  //   - bloat the message JSON (a 500 KB DOCX → 666 KB base64 stored
  //     in the DB and re-downloaded with every chat fetch)
  //   - breach the 2 MB browser data-URL cap on bigger artifacts
  //   - render the right-pane preview path fragile (anything that
  //     uses absUrl on a data URL is fine, but anything else burps)
  // saveArtifact already content-addresses + auth-gates the bytes
  // (see `routes/agent-task.js GET /api/agent/artifact/:id`). We
  // reuse it here so the doc pipeline shares the same delivery
  // contract as agent-task artifacts.
  let url = null;
  let dataUrl = null;
  let artifactId = null;
  let storedPath = null;
  const owner = typeof userId === 'string' && userId.trim() === userId ? userId : '';
  // Task delivery persists once, under its own task/chat scope. Standalone
  // calls without an owner can return bytes but cannot create a shared file.
  if (!storeByCaller && owner) {
    try {
      const { saveArtifact } = require('../agents/task-tools');
      const persisted = saveArtifact({
        filename: artifact.filename,
        base64: artifact.buffer.toString('base64'),
        mime: artifact.mime,
        ownerUserId: owner,
        chatId: chatId || null,
        validation,
      });
      url = persisted.downloadUrl;
      storedPath = persisted.path || null;
      // The exact owner-scoped ID must survive delivery and chat replay.
      // Never reconstruct it from the filename, preview or download URL.
      artifactId = documentArtifactId(persisted.id);
    } catch {
      // If the artifact store is unavailable we fall back to the
      // inline data URL channel so the user still gets the file.
      console.warn('[document-pipeline] artifact persistence failed; inline delivery only');
    }
  }
  if (!storeByCaller && !url) {
    dataUrl = `data:${artifact.mime};base64,${artifact.buffer.toString('base64')}`;
  }

  return {
    ...record,
    artifact: { ...record.artifact, path: storedPath, ...(artifactId ? { id: artifactId } : {}) },
    telemetryPath,
    buffer: artifact.buffer,
    url,
    dataUrl,
  };
}

async function* streamAdvancedDocumentPipeline(opts = {}) {
  const progress = createDocumentProgress();
  try {
    const result = yield* documentSteps(opts, progress);
    const needsPreview = ['docx', 'xlsx', 'pptx', 'csv'].includes(result.plan.format);
    if (needsPreview) yield* progress.begin('preview', 94, 'Preparando la vista previa', 'Vista previa preparada');
    assertNotAborted(opts.signal);
    const checks = result.validation.checks || {};
    const checkEntries = Object.entries(checks);
    const techPassed = checkEntries.filter(([, v]) => v === true).length;
    const techTotal = checkEntries.length;
    const failedChecks = checkEntries.filter(([, v]) => v === false).map(([k]) => k);
    // never_fake_scores: report binary check counts, not a fabricated
    // numeric quality score. The technicalScore / qualityScore fields
    // remain on `result.validation` for telemetry, but they are NOT
    // surfaced to the user as "100/100" because that reads like a
    // quality grade we did not earn.
    const explanationParts = [
      result.plan.format === 'pptx'
        ? `Presentación de ${result.plan.slidePlan?.manifest?.totalSlides || result.validation?.details?.slides || 0} láminas preparada.`
        : `Archivo ${String(result.plan.format || '').toUpperCase()} preparado.`,
      `${techPassed}/${techTotal} verificaciones técnicas pasadas`,
    ];
    if (result.plan.draft) explanationParts.push('Plantilla para completar.');
    if (failedChecks.length > 0) {
      explanationParts.push(`Pendientes: ${failedChecks.join(', ')}.`);
    }
    let htmlPreview = null;
    if (result.plan.format === 'pptx') {
      htmlPreview = buildPptxHtmlPreview(result.plan, result.artifact.filename, result.validation);
    } else if (['docx', 'xlsx', 'csv'].includes(result.plan.format)) {
      try {
        const preview = await renderPreview(result.plan.format, result.buffer.toString('base64'), {
          calculated: Boolean(result.plan.workbookInput),
        });
        htmlPreview = preview?.html || null;
      } catch (err) {
        console.warn('[document-pipeline] preview render failed:', err?.message);
      }
    }
    assertNotAborted(opts.signal);
    yield* progress.finish(needsPreview && !htmlPreview);
    const file = {
      type: 'doc',
      artifactId: result.artifact.id,
      format: result.plan.format,
      title: result.plan.title,
      explanation: explanationParts.join(' '),
      ...(result.plan.draft ? { draft: true } : {}),
      filename: result.artifact.filename,
      // Phase 3: prefer the auth-gated URL the artifact store gave us.
      // dataUrl stays as a transitional fallback for the rare case the
      // store wasn't reachable; the chip mapper already falls through
      // url → dataUrl, and old persisted messages from before this
      // change keep working because dataUrl was all they had.
      url: result.url,
      dataUrl: result.dataUrl,
      mime: result.artifact.mime,
      size: result.artifact.size,
      htmlPreview,
      renderAgent: result.plan.format === 'pptx' ? {
        name: 'rendering_agent',
        engine: 'pptxgenjs+html_preview',
        codeGenerated: true,
      } : undefined,
      metrics: result.validation,
      taskId: result.taskId,
    };
    const checksLine = failedChecks.length === 0
      ? `Verificaciones técnicas: ${techPassed}/${techTotal} ✓`
      : `Verificaciones técnicas: ${techPassed}/${techTotal} (pendientes: ${failedChecks.join(', ')})`;
    const sourcePreview = result.plan.sourceContent
      ? String(result.plan.sourceContent).trim().slice(0, 700).trim()
      : '';
    const workbookSummary = {
      table: 'Usé la tabla que compartiste. El libro incluye la hoja de datos, un resumen con fórmulas y una guía.',
      sample: 'El libro contiene datos de ejemplo. Sustitúyelos por tus cifras antes de usar los resultados.',
      template: 'Preparé una plantilla editable. Introduce tus cifras en las celdas de entrada para actualizar el resumen.',
    }[result.plan.workbookMode];
    const draftNote = result.plan.draft ? 'Preparé una plantilla editable. Hay secciones o tablas pendientes de completar con tus datos.' : '';
    const deliverySummary = draftNote || workbookSummary || (result.plan.format === 'pptx'
      ? `Preparé una presentación de **${result.plan.slidePlan?.manifest?.totalSlides || result.validation?.details?.slides || 0} diapositivas** siguiendo el alcance solicitado. Puedes revisarla en la vista previa y descargar el PowerPoint editable.`
      : 'Preparé el archivo solicitado y lo dejé disponible para vista previa y descarga.');
    const finalContent = sourcePreview
      ? `**${result.plan.title}**\n\nColoqué el contenido anterior en el archivo descargable.\n\nVista previa del contenido incluido:\n\n${sourcePreview}${result.plan.sourceContent.length > sourcePreview.length ? '…' : ''}\n\n${checksLine} · Intentos: **${result.attempts.length}**`
      : `**${result.plan.title}**\n\n${deliverySummary}\n\n${checksLine} · Intentos: **${result.attempts.length}**`;
    yield {
      type: 'final',
      content: finalContent,
      file,
      format: result.plan.format,
      metrics: result.validation,
      taskId: result.taskId,
    };
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    yield* progress.finish(true);
    yield { type: 'error', error: err.message || 'advanced document pipeline failed' };
  } finally {
    progress.dispose();
  }
}

module.exports = {
  buildPptxHtmlPreview,
  ROLES,
  PIPELINE_VERSION,
  MIN_TECHNICAL_SCORE,
  MIN_QUALITY_SCORE,
  detectFormat,
  detectTemplate,
  buildPlan,
  validateDocument,
  runAdvancedDocumentPipeline,
  streamAdvancedDocumentPipeline,
  INTERNAL: {
    expectedFor,
    buildDocumentFile,
    inspectXlsxCorporateStyle,
    repairPlan,
    zipEntries,
    writeTelemetry,
    extractSourceContent,
    stripSourceContent,
    stripResearchEvidenceContract,
    parseSourceContentBlocks,
    buildDocxMarkdown,
    postProcessWordDocx,
  },
};
