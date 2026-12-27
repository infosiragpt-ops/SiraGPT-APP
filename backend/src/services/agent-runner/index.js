'use strict';

/**
 * AgentRunner — generic Claude-style orchestrator for chat.
 *
 * Triggers on:
 *   - attached files
 *   - prior conversation artifacts (follow-ups)
 *   - create-a-document requests ("crea una ppt … de color rosado")
 *
 * Cycle: LLM → tool_call → tool_result → LLM (max 25), native OpenRouter
 * function calling with ReAct fallback. Model-agnostic via `model` / env.
 */

const fs = require('fs');
const { documentArtifactId } = require('../document-artifact-reference');
const path = require('path');
const { createSandbox } = require('../doc-agent/sandbox');
const { verifySandboxRuntime } = require('./runtime-verification');
const { createDocumentTurnQueue } = require('./document-turn-queue');
const { isValidOoxml, DEFAULT_MODEL, resolveMaxRuntimeMs } = require('../doc-agent');
const { parseModelSpec, keyFor, resolveDocAgentCandidates, createFailoverClient, defaultCreateClient } = require('../doc-agent/llm-runtime');
const { composeAbortSignals, throwIfAborted } = require('../../utils/abort-signals');
const { isReadOnlyDocumentReview } = require('../document-editing/review-intent');
const { fileConversionTarget } = require('./conversion-intent');
const { isNaturalCreateRequest, asksForDocumentPart, requestedCreateFormat } = require('./create-intent');
const { WORK_RE, onlyTells, asksForWords, worksOnFile } = require('./file-work');
const { meantWords } = require('../meant-words');
const { buildAgentRunnerPrompt } = require('./prompt');
const { conversationContextMessage } = require('./conversation-context');
const { readDocumentRequest, convertedFormat } = require('../document-request');
const { prepareTurnSources, readTurnContext, inputFailure } = require('./turn-sources');
const { TOOL_DEFINITIONS, WEB_TOOL_DEFINITIONS, VETTED_INSTALL_TOOL_DEFINITION, makeToolExecutors, officeEngineEnabled } = require('./tools');
const { declinesWebSearch } = require('../computer/web-search-directive');
const { installOfficeEngine, ENGINE_REL: OFFICE_ENGINE_REL } = require('./tools.office');
const { createOfficeFailureReporter, verificationFailureFromSteps } = require('./turn-failure-hook');
const sandboxPackages = require('./sandbox-packages/policy');
const capabilityLedger = require('../capability-ledger');
const { agentThumbsEnabled } = require('./trace');
const { recordVerify, recordOfficeTurn } = require('./office-metrics');
const { validateSavOutput } = require('./sav-validation');
const { validateMediaOutput, MEDIA_PATH_RE } = require('./media-validation');
const { applySavXlsxDeliveryGate, createSavXlsxFinalEventGate } = require('./sav-xlsx-delivery');
const { selectOfficeDelivery } = require('./office-delivery');
const { requestedOfficeFormat } = require('./format-intent');
const DOCUMENT_EDITING_POLICY = require('../document-editing/client-policy.json').join('\n');
const { needsVerification, outputVersions, isUnchangedCopy } = require('./verify');
const { auditPptxDesign } = require('../document-pipeline/pptx-design-audit');
const { preserveUnchangedPptxSourceIssues } = require('../document-pipeline/pptx-design-preservation');

function assessDelivery(run = {}) {
  const surgicalProof = run.stoppedReason === 'surgical_edit'
    && Array.isArray(run.outputs) && run.outputs.length > 0
    && run.outputs.every((output) => output.valid !== false && output.validation?.passed === true);
  const complete = run.stoppedReason === 'final' || run.stoppedReason === 'fast_path' || surgicalProof;
  const verificationNeeded = needsVerification(run.steps || []).needed;
  return { complete, verificationNeeded, blocked: !complete || verificationNeeded };
}

// The vision ladder (multimodal/vision-ladder.js): the loop model is usually
// text-only, so every look at pixels — verify_visual's before/after review
// AND the describe_image tool — goes to a separate vision-capable model with
// failover. Null under NODE_ENV=test (no network) and when no provider with a
// key can see images. Production 2026-10-08: describe_image rode the loop's
// text model (DeepSeek V4 Flash) and failed on every call.
function buildVisionLadderClient({ pickedModel, env = process.env, onFailover } = {}) {
  if (env.NODE_ENV === 'test') return null;
  try {
    const { resolveVisionCandidates, createVisionClient } = require('./multimodal/vision-ladder');
    return createVisionClient(resolveVisionCandidates({ pickedModel, env }), { onFailover }) || null;
  } catch (_) {
    return null;
  }
}

// Edición milimétrica (Fase C): the before/after image is reviewed by the
// vision ladder. Off under NODE_ENV=test and with SIRAGPT_VISUAL_VERIFY_VISION=0.
// `client` reuses the ladder client the turn already built.
function buildVisionVerifier({ pickedModel, env = process.env, onFailover, client = null } = {}) {
  if (String(env.SIRAGPT_VISUAL_VERIFY_VISION || '').trim() === '0' || env.NODE_ENV === 'test') return null;
  try {
    const { makeVisionVerifier } = require('./multimodal/visual-verifier');
    const ladder = client || buildVisionLadderClient({ pickedModel, env, onFailover });
    return ladder ? makeVisionVerifier({ client: ladder }) : null;
  } catch (_) {
    return null;
  }
}

// Images go INTO the loop only when explicitly enabled AND the loop model sees
// images (an image_url to a text model is a 400 with no failover).
function loopSeesImages(env = process.env) {
  if (String(env.SIRAGPT_AGENT_VISION_IN_LOOP || '').trim() !== '1') return false;
  try {
    const { resolveModelCapabilities } = require('../agent-harness/model-capabilities');
    const pinned = explicitRunnerModel(env);
    return Boolean(pinned && resolveModelCapabilities(pinned).supportsImages);
  } catch (_) {
    return false;
  }
}

// AgentRunner turns do document work (sandbox, render, changed zones, vision
// review, a correction round): the loop wall is longer than the 3H64 chat
// default of 120 s, and stays under the runner's own max runtime (10 min).
// Creating a NEW document (research, outline, create, inspect, render, vision
// review, one correction round) costs more than an edit: on 2026-10-07 four
// creation turns were cut at the 6-min wall with the deck built and nothing
// delivered (395–408 s). An explicit SIRAGPT_AGENT_RUNNER_TURN_WALL_MS wins for
// both kinds; SIRAGPT_AGENT_RUNNER_CREATE_TURN_WALL_MS sizes creation alone.
const EDIT_TURN_WALL_MS = 6 * 60_000;
const CREATE_TURN_WALL_MS = 8 * 60_000;
function documentTurnWallMs(env = process.env, { creatingNewFile = false } = {}) {
  const clamp = (raw) => (Number.isFinite(raw) && raw >= 30_000 ? Math.min(Math.floor(raw), 20 * 60_000) : null);
  const explicit = clamp(Number(env.SIRAGPT_AGENT_RUNNER_TURN_WALL_MS));
  if (explicit) return explicit;
  if (creatingNewFile) return clamp(Number(env.SIRAGPT_AGENT_RUNNER_CREATE_TURN_WALL_MS)) || CREATE_TURN_WALL_MS;
  return EDIT_TURN_WALL_MS;
}

const OFFICE_FILE_RE = /\.(docx|docm|dotx|xlsx|xlsm|xltx|pptx|pptm|potx)$/i;
// Existing Office files need room for batched edits. Creating a new document
// also needs more than the short chat budget to finish a code-bearing tool
// call, even when the user did not upload a source file. Keep the creation
// budget below the 8192 reservation that can be rejected on low balances.
// An explicit SIRAGPT_AGENT_RUNNER_MAX_TOKENS always wins.
function documentTurnMaxTokens(names = [], env = process.env, { creatingNewFile = false } = {}) {
  if (String(env.SIRAGPT_AGENT_RUNNER_MAX_TOKENS || '').trim()) return null;
  if (names.some((n) => OFFICE_FILE_RE.test(String(n)))) return 8192;
  return creatingNewFile ? 4096 : null;
}

const VISION_NOTE_RE = /\b(?:sin|no hubo|no se (?:hizo|realiz[oó]|ejecut[oó]))\s+(?:(?:una|la)\s+)?(?:revisi[oó]n (?:visual|con (?:un )?modelo de visi[oó]n)|(?:modelo de )?visi[oó]n)\b/i;
/**
 * The reply must say when no vision model looked at the result (SPEC §6.1.5):
 * the automatic checks ran, a model did not see the image.
 */
function withVisionHonesty(finalText, lastVerify) {
  const text = String(finalText || '');
  if (!lastVerify || !lastVerify.passed || lastVerify.visionOk !== null) return text;
  if (VISION_NOTE_RE.test(text)) return text;
  // A creation may have no previous version or explicit text checks.
  const note = 'El archivo pasó los controles automáticos. En este paso no hubo revisión con modelo de visión.';
  return text ? `${text}\n\n${note}` : note;
}
const { createTurnMeter } = require('./engine-control');
const { createTurnCancellation } = require('./turn-cancellation');
const { progressObserver } = require('./progress-observer');
const { createExecutionLimits, ExecutionLimit, stopAtLimit, serializableOptions } = require('./execution-limits');
const { runAgentLoop, MAX_ITERATIONS_DEFAULT, isLlmCreditError } = require('./loop');
const { logProviderFailure } = require('./provider-failure-diagnostics');
const {
  deliverAgain,
  persistOutputs,
  hasConversationArtifacts,
  getConversationArtifactFormat,
  sanitizeUploadName,
  sanitizeUploadRelativePath,
} = require('./artifacts');
const {
  isAsyncEnabled,
  runQueuedDocument,
} = require('./queue');

const MAX_OUTPUT_RETRIES = 3;
const { TERMINAL_TOOL_FAILURES, terminalOutcome } = require('./terminal-outcome');
const { trySurgicalPresentationFollowup } = require('./surgical-followup');
const { isScopedSlideMutation, parsePresentationTitleEdit } = require('../document-editing/presentation-title-intent');
// «Crea una ppt con este formato» + Plantilla.pptx: the attachment is the FORMAT
// of the deliverable (built ON it, lineage verified), never a from-scratch deck.
const { detectTemplateIntent, hasTemplateCue } = require('../document-template-intent');
const { summarizeTemplate, describeTemplateForPrompt, verifyTemplateLineage } = require('../document-template-lineage');
const { verifyContentChanged, verifySlideTitleEdit, assertBoundedOfficePackage } = require('../document-editing/edit-output-proof');
const { validateEditedPdf } = require('../doc-agent/pdf-output-validation');

/* ── F8 — memoria híbrida + skills + cliente MCP (hooks) ────────────────────
 * Los módulos viven en ./memory, ./skills y ./mcp; este helper solo ORQUESTA:
 * recall de memoria para el system prompt (como DATA, nunca instrucciones) y
 * merge de tool defs + executors extra (load_skill / mcp_list_tools /
 * mcp_call). Kill switches por módulo: SIRAGPT_AGENT_MEMORY /
 * SIRAGPT_AGENT_SKILLS / SIRAGPT_AGENT_MCP (default ON en producción, OFF
 * bajo NODE_ENV=test). Best-effort: cualquier fallo aquí degrada al runner
 * base, jamás rompe el turno.
 */
async function prepareF8Extras({
  userId = null,
  chatId = null,
  instruction = '',
  prisma = null,
  memoryStore = null,
  mcpToolLoader = null,
  signal,
} = {}) {
  const out = { memoryBlock: '', toolDefinitions: [], executors: {} };
  try {
    const memory = require('./memory');
    if (userId && memory.memoryEnabled()) {
      const memories = await memory.recallForTurn({
        userId, chatId, query: instruction, store: memoryStore, signal,
      });
      out.memoryBlock = memory.buildAgentMemoryBlock(memories);
    }
  } catch (_) { /* memory is best-effort */ }
  try {
    const skills = require('./skills');
    if (skills.skillsEnabled()) {
      out.toolDefinitions.push(...skills.extraToolDefinitions());
      Object.assign(out.executors, skills.extraExecutors());
    }
  } catch (_) { /* skills are best-effort */ }
  try {
    const mcp = require('./mcp');
    if (mcp.mcpEnabled()) {
      const toolset = await mcp.loadMcpToolset({ userId, prisma, loader: mcpToolLoader });
      out.toolDefinitions.push(...mcp.extraToolDefinitions(toolset));
      Object.assign(out.executors, mcp.extraExecutors(toolset));
    }
  } catch (_) { /* mcp is best-effort */ }
  return out;
}


// office_helpers.py is loaded LAZY and FAIL-OPEN. An eager readFileSync at
// module top used to throw ENOENT in production builds that did not copy the
// .py file — requiring agent-runner crashed, and /doc/generate silently fell
// back to the dark document pipeline. Without helpers the agent still works
// (it writes its own zipfile code); with them it is just faster.
let officeHelpersPyCache;
function loadOfficeHelpersPy({ dir } = {}) {
  const fromDefaultDir = !dir;
  if (fromDefaultDir && officeHelpersPyCache !== undefined) return officeHelpersPyCache;
  let text = null;
  try {
    text = fs.readFileSync(path.join(dir || __dirname, 'office_helpers.py'), 'utf8');
  } catch (_) {
    text = null;
  }
  if (fromDefaultDir) officeHelpersPyCache = text;
  return text;
}

// sira_design.py — deterministic professional restyle (DESIGN WORKFLOW):
// same lazy / fail-open contract. Without it the model restyles with its own
// python-pptx / python-docx / openpyxl code.
let siraDesignPyCache;
function loadSiraDesignPy({ dir } = {}) {
  const fromDefaultDir = !dir;
  if (fromDefaultDir && siraDesignPyCache !== undefined) return siraDesignPyCache;
  let text = null;
  try {
    text = fs.readFileSync(path.join(dir || __dirname, 'sira_design.py'), 'utf8');
  } catch (_) {
    text = null;
  }
  if (fromDefaultDir) siraDesignPyCache = text;
  return text;
}

let siraChartsPyCache;
function loadSiraChartsPy({ dir } = {}) {
  if (!dir && siraChartsPyCache !== undefined) return siraChartsPyCache;
  let text = null;
  try { text = fs.readFileSync(path.join(dir || __dirname, 'sira_charts.py'), 'utf8'); } catch (_) { /* optional helper */ }
  if (!dir) siraChartsPyCache = text;
  return text;
}

let siraConvertPyCache;
function loadSiraConvertPy() {
  if (siraConvertPyCache !== undefined) return siraConvertPyCache;
  try { siraConvertPyCache = fs.readFileSync(path.join(__dirname, 'sira_convert.py'), 'utf8'); }
  catch (_) { siraConvertPyCache = null; }
  return siraConvertPyCache;
}

/**
 * Tokens of the redesign: a color the user named wins (any runner color
 * name or #hex), else the style keywords pick a professional theme.
 */
function designThemeForTask(task) {
  try {
    const { resolveDesignTheme } = require('./design-theme');
    const theme = resolveDesignTheme({ prompt: task, colorHex: inferColorFromText(task) });
    if (!theme) return null;
    // A theme the user's words chose («elegante», «minimalista») is pinned:
    // sira_design only rotates away from the DEFAULT theme on a repeat.
    const fallback = resolveDesignTheme({ prompt: '' });
    return { ...theme, pinned: Boolean(theme.colorLocked) || theme.id !== (fallback && fallback.id) };
  } catch (_) {
    return null;
  }
}

// sira_office.py — office engine for millimetric edits with visual
// verification (docs/specs/edicion-milimetrica/SPEC.md). Installed by
// tools.office.js with the same lazy/fail-open contract as office_helpers.py:
// a missing file never breaks the runner, the agent keeps execute_python.
// installOfficeEngine also stages tmp/sira_preserve.py; explicit preservation
// requests fail closed if that guard cannot be loaded.
const SIRA_OFFICE_ENGINE_REL = OFFICE_ENGINE_REL;
const installSiraOfficeEngine = installOfficeEngine;

const CREATE_DOC_RE = /\b(crea|creame|créame|genera|hazme|arma|diseña|designa|make|create)\b/i;
const DOC_NOUN_RE = /\b(ppt|pptx|ppts|powerpoint|presentaci[oó]n(?:es)?|diapositivas?|l[aá]minas?|deck|slides?|word|docx|documento|excel|xlsx|pdf)\b/i;
// PRESENTATIONS only: the verbs users type for a new deck beyond «crea /
// hazme» («haz una presentación», «genérame una ppt», «elabora / prepara una
// presentación», «quiero / necesito una ppt sobre…», «hazme 10
// diapositivas»). Those requests used to miss the claim and land on the
// generic pipeline (a flatter deck), so one request gave two designs. Deck
// nouns only: «prepara el informe en Word y PDF» or «prepara un SPSS y un
// Excel» are multi-artifact turns the agentic loop owns (their tests pin it).
const DECK_NOUN_RE = /\b(ppt|pptx|ppts|powerpoint|presentaci[oó]n(?:es)?|diapositivas?|l[aá]minas?|slides?|deck)\b/i;
const CREATE_DECK_VERB_RE = /\b(haz|hazlo|generame|genérame|elabora|elaborame|elabórame|prepara|preparame|prepárame|armame|ármame|diseñame|diséñame|construye|desarrolla|prepare|draft|build)\b/i;
// A wish with an INDEFINITE article (or a count) is a creation request;
// «quiero la presentación en azul» (definite article) is an edit of the
// existing deck and keeps the follow-up paths.
const CREATE_DECK_PHRASE_RE = /\b(?:quiero|necesito|requiero|quisiera|me\s+gustar[ií]a|podr[ií]as\s+(?:hacerme|crearme|armarme|prepararme))\s+(?:que\s+(?:me\s+)?(?:hagas|crees|generes|armes|prepares|elabores|dise[nñ]es)\s+)?(?:una?|otr[oa]|\d{1,2})\s+(?:nuev[oa]s?\s+)?(?:ppt|pptx|powerpoint|presentaci[oó]n(?:es)?|diapositivas?|l[aá]minas?|slides?|deck)\b/i;

// Files only the sandbox image can produce (sandbox-capabilities.json): a
// plan in DXF, a 3D model, an e-book, a map, MIDI, an OpenDocument or RTF, a
// QR/barcode, an .ics, a Parquet or SQLite file. No other path builds them —
// the chat loop used to describe the file instead of delivering it.
const SANDBOX_FILE_NOUN_RE = /(?<![\p{L}\d])(?:\.?(?:dxf|stl|obj|glb|epub|kmz|kml|gpx|gpkg|geojson|shapefile|shp|geotiff|midi|musicxml|odt|ods|odp|rtf|ics|parquet|feather|avro|hdf5|h5|netcdf|sqlite|ipynb|latex|tex|bibtex|7z)|\.mid|autocad|plano(?:s)?\s+(?:en\s+)?(?:cad|dxf)|modelos?\s+3d|impresi[oó]n\s+3d|libros?\s+electr[oó]nicos?|e-?books?|c[oó]digos?\s+qr|qr\s+codes?|c[oó]digos?\s+de\s+barras|barcodes?|notebooks?\s+(?:de\s+)?jupyter|jupyter\s+notebooks?|cuadernos?\s+(?:de\s+)?jupyter|gifs?\s+animad[oa]s?|animated\s+gifs?|partituras?|sheet\s+music|pdfs?\s+firmad[oa]s?|firm\w*\s+digital\w*\s+(?:\w+\s+){0,2}pdf|signed\s+pdfs?)(?![\p{L}\d])/iu;
const SANDBOX_FILE_VERB_RE = /\b(?:dame|exporta|exportalo|expórtalo|genera|generalo|genéralo|convierte|conviertelo|conviértelo|compila|compilalo|compílalo|firma|firmalo|fírmalo|dibuja|dibujame|dibújame|modela|modelame|modélame|give\s+me|export|generate|compile|sign|draw)\b/i;

/** Office formats the chat already has a file of: «hacer la ppt con fondo azul» changes that deck, and without one asks for a new deck. */
function officeFormatsOf(files, priorFormat = null) {
  return [...(Array.isArray(files) ? files : []).map((file) => officeFamily(file?.name || file?.originalName || file?.filename)), officeFamily(priorFormat)].filter(Boolean);
}

/** A new document asked for with the imperative list or in everyday words. */
function asksForNewDocument(text, existing = []) {
  const t = String(text || '');
  return CREATE_DOC_RE.test(t) || isNaturalCreateRequest(t, existing);
}

/**
 * Create-a-document request: verb + document noun, a presentation asked for
 * in any of its usual phrasings, an everyday wording («crear una ppt de…»,
 * «me haces un word con…», «ppt de la célula»), or a creation verb + a file
 * format only the sandbox produces («hazme un plano en DXF»).
 */
function isCreateDocumentRequest(text, existing = []) {
  const t = String(text || '');
  if (isNaturalCreateRequest(t, existing)) return true;
  if (CREATE_DOC_RE.test(t) && DOC_NOUN_RE.test(t) && !asksForWords(t)) return true;
  if (CREATE_DECK_VERB_RE.test(t) && DECK_NOUN_RE.test(t)) return true;
  if (isSandboxFileRequest(t)) return true;
  return CREATE_DECK_PHRASE_RE.test(t);
}

/** A creation verb + a file format only the sandbox image produces. */
function isSandboxFileRequest(text) {
  const t = String(text || '');
  if (!SANDBOX_FILE_NOUN_RE.test(t)) return false;
  return CREATE_DOC_RE.test(t) || CREATE_DECK_VERB_RE.test(t) || SANDBOX_FILE_VERB_RE.test(t);
}
const DIRECT_SAV_FILE_REQUEST_RE = /\bdame\s+(?:un|una|el|la)\s+(?:documentos?|archivos?|ficheros?|bases?(?:\s+de\s+datos)?)\s+(?:de\s+)?(?:spss|sav)\b/i;
const SOURCE_COPY_RE = /\b(?:copia|versi[oó]n)(?:\s+(?:nueva|corregida|editada|actualizada|modificada)){0,2}\s+(?:de\s+)?(?:este|esta|mi|del|de\s+la|de\s+los|de\s+las)\b/i;


const { NAMED_COLORS } = require('./tools');

/** «fondo blanco y letras rosadas», «rosado con dorado»: how each one is used is for the model to read. */
function asksSeveralColours(text) {
  const { coloursAsked } = require('../document-pipeline/background-color-request');
  return new Set(coloursAsked(text).map((name) => NAMED_COLORS[name] || name.replace('#', '').toUpperCase())).size > 1;
}

function inferColorFromText(text) {
  const t = require('../document-pipeline/background-color-request').backgroundColorRequest(text);
  const hex = t.match(/#([0-9a-fA-F]{6})/);
  if (hex) return hex[1].toUpperCase();
  const keys = Object.keys(NAMED_COLORS).sort((a, b) => b.length - a.length);
  for (const name of keys) {
    if (new RegExp('\\b' + name + '\\b', 'i').test(t)) return NAMED_COLORS[name];
  }
  return null;
}

function previewRendered(preview) {
  const body = typeof preview === 'string' ? preview : preview?.text;
  if (typeof body !== 'string' || !body.trim() || body.startsWith('ERROR:')) return false;
  try {
    const result = JSON.parse(body);
    return result?.ok === true && result.skipped !== true
      && Array.isArray(result.frames) && result.frames.length > 0;
  } catch (_) {
    return false;
  }
}

const STYLE_EDIT_RE = /\b(ponlas?|p[ií]ntalas?|colorea|uniformisa|uniformiza|c[aá]mbialas|cambia(?:rles)?|fondo|hex)\b/i;
const COLOR_ORDER_RE = /\b(?:ponlas?|pintalas?|colorea|uniformi[sz]a|cambialas|cambia(?:r|rle|rles|le|s|r?la)?)\b/;
// Any named color from the shared palette (naranja, turquesa, dorado, …),
// the word "color", or a #hex — kept in sync with tools.NAMED_COLORS so a
// style follow-up in ANY color routes into the runner.
const COLOR_WORD_RE = new RegExp(
  `\\b(color|${Object.keys(NAMED_COLORS).join('|')})\\b|#[0-9a-fA-F]{6}`,
  'i',
);
// The deterministic paint fast path recolors EVERY slide background. It only
// fits «ponlas todas rosadas» / «cambia el fondo a #1E3A8A»: «Mueve la nota
// 2 mm a la derecha y ponla verde» painted all three slides green and never
// moved the note (eval pptx-nota-mover-verde). A named element or a movement
// goes to the loop, which edits that shape.
const SLIDE_BACKGROUND_RE = /\b(fondos?|background|ponlas|p[ií]ntalas|c[aá]mbialas|col[oó]realas|uniformi[sz]a\w*|todas)\b/i;
const SHAPE_TARGET_RE = /\b(notas?|cuadros?|recuadros?|t[ií]tulos?|subt[ií]tulos?|textos?|formas?|flechas?|celdas?|tablas?|im[aá]gen(?:es)?|logos?|letras?|fuentes?|bordes?|l[ií]neas?|[ií]conos?|gr[aá]fic[ao]s?|charts?|series?|barras?|columnas?|leyendas?|ejes?|botones|bot[oó]n|palabras?|frases?|mueve|mover|mu[eé]vela|desplaza\w*)\b|\d+(?:[.,]\d+)?\s*(?:mm|cm|pt|px)\b/i;
// «con fondo azul», «quiero el fondo negro», «que el fondo sea blanco». «El
// fondo del mar es azul» and «¿qué color de fondo uso?» only name one.
const BACKGROUND_WISH_RE = new RegExp(
  '^(?:(?:y|e|ahora|mejor|pero|ok|por favor|porfa\\w*|tambien|ya|dale|hola|oye|si|tod[oa]s?|las?|los|diapositivas?|laminas?|hojas?|paginas?)[\\s,]+)*'
  + '(?:(?:quiero|quisiera|prefiero|necesito|me gustaria|hazl[ao]s?|ponl[aeo]s?|pon|poner|usa|aplica|dale|dejal[ao]s?|que|con|en|tenga|lleve|vaya)\\s+)*'
  + '(?:(?:el|los|un|su|sus|mi)\\s+)?(?:color\\s+(?:de\\s+)?)?fondos?'
  + '(?:\\s+(?:sean?|queden?|esten?|vaya|tenga|en|de|a|color|todo|mas|bien|un|otro|general)){0,5}\\s+(?!del?\\b)',
);
/** «ponlas todas rosadas», «con fondo azul»: another color for a file. */
function isColorChange(text) {
  const t = normalizeIntentText(text);
  if (!COLOR_WORD_RE.test(t) || onlyTells(text)) return false;
  if (COLOR_ORDER_RE.test(t)) return true;
  const wish = BACKGROUND_WISH_RE.exec(t);
  return Boolean(wish) && COLOR_WORD_RE.test(t.slice(wish[0].length).split(' ')[0]);
}
function isSlideBackgroundColorRequest(text) {
  const t = String(text || '');
  return SLIDE_BACKGROUND_RE.test(t) && !SHAPE_TARGET_RE.test(t);
}
// A whole-deck color follow-up on a deck SiraGPT designed: «ahora en azul»,
// «ponla verde», «cámbiala a #1E3A8A», «ponlas todas rosadas». A named
// element («el título en rojo», «la gráfica en verde»), one slide («la
// portada azul», «la lámina 3») or a question keep their own paths.
const COLOR_SCOPE_SINGLE_SLIDE_RE = /\b(portada|contraportada)\b|\b(diapositiva|l[aá]mina|slide)\s+(\d+|final|[uú]ltima|primera|inicial)\b/i;
function isDeckColorRestyleRequest(text) {
  const raw = String(text || '');
  if (!raw.trim() || !COLOR_WORD_RE.test(raw)) return false;
  if (isQuestionOrAdviceRequest(raw)) return false;
  if (SHAPE_TARGET_RE.test(raw)) return false;
  const t = normalizeIntentText(raw);
  if (CHART_EDIT_TARGET_RE.test(t) || NON_DOC_OBJECT_RE.test(t)) return false;
  if (COLOR_SCOPE_SINGLE_SLIDE_RE.test(raw) && !SLIDE_BACKGROUND_RE.test(raw)) return false;
  return true;
}
// «agrega una lámina de gracias al final», «pon otra que diga gracias». «gracias,
// ahora agrega una lámina de costos» only says thanks.
const THANKS_SLIDE_RE = /\b(?:de|con|q|que|digan?|dice|diciendo|un|of|says?|saying|(?:agreg|anad|pon|inclu|add)\w*)\s+["'«“]?(?:(?:muchas|las)\s+)?(?:gracias|agradecimientos?|thanks|thank\s+you)\b/;
/** Whether the closing slide is all that is asked for. */
function asksOnlyForThanksSlide(text) {
  const clauses = normalizeIntentText(text).split(/[.,;\n]|\s(?:y|e|and|tambien|ademas|luego|despues)\s/).filter((clause) => clause.trim());
  const thanks = clauses.filter((clause) => THANKS_SLIDE_RE.test(clause) && /\b(?:laminas?|diapositivas?|slides?|ppt|final|cierre|(?:agreg|anad|pon|inclu|add)\w*)\b/.test(clause));
  const more = (clause) => {
    const { about, own } = readDocumentRequest(clause);
    return about || own.length > 0;
  };
  return thanks.length === 1 && clauses.every((clause) => clause === thanks[0] || !more(clause))
    && readDocumentRequest(thanks[0]).own.every((word) => /^(?:gracias|agradecimientos?|thanks|thank|digan?|dice|diciendo|says?|saying|cierre|despedida)$/.test(word));
}
/** The staged pptx carries «SiraDeco[<theme>]» shapes (create_presentation / sira_design). */
async function isSiraDesignedDeck(sandbox, rel) {
  try {
    const buf = await sandbox.readFile(rel);
    return require('./deck-append').isSiraDeckBuffer(buf);
  } catch (_) {
    return false;
  }
}
/**
 * Deterministic restyle of a SiraGPT deck with the requested color locked
 * (sira_design.restyle with themeFromColor tokens): backgrounds, cards,
 * chips, KPI tiles, footer and charts change together and every text keeps
 * WCAG contrast — unlike painting backgrounds + recoloring every run. No LLM
 * call. Returns { ok:false } on any failure so the caller falls through.
 */
async function restyleSiraDeckWithColor({ sandbox, executors, source, colorHex, onEvent }) {
  const emit = (ev) => { try { onEvent(ev); } catch (_) { /* trace only */ } };
  try {
    const { themeFromColor } = require('./design-theme');
    const theme = themeFromColor(colorHex);
    if (!theme) return { ok: false };
    await sandbox.writeFile('tmp/sira_theme.json', JSON.stringify({ ...theme, pinned: true }, null, 2));
    const code = [
      'import sys, json',
      "sys.path.insert(0, '/workspace/tmp')",
      'import sira_design as sd',
      `print(json.dumps(sd.restyle(${JSON.stringify(source)})))`,
    ].join('\n');
    emit({ type: 'tool_call', tool: 'execute_python', label: 'Ejecutando código', preview: `sira_design.restyle #${colorHex}` });
    const text = String(await executors.execute_python({ code }) || '');
    const line = text.split('\n').map((l) => l.trim()).reverse().find((l) => l.startsWith('{'));
    let report = null;
    try { report = line ? JSON.parse(line) : null; } catch (_) { report = null; }
    const ok = Boolean(report && report.ok === true && !text.startsWith('ERROR:')
      && (!Array.isArray(report.warnings) || report.warnings.length === 0));
    emit({ type: 'tool_result', tool: 'execute_python', ok, preview: text.slice(0, 2000), label: ok ? 'Verificando resultado' : 'Reintentando' });
    return { ok, report };
  } catch (err) {
    emit({ type: 'tool_result', tool: 'execute_python', ok: false, preview: err?.message || String(err), label: 'Reintentando' });
    return { ok: false };
  }
}
// Pictures are read by the vision runtime, never by the document runner: an
// attached screenshot must not turn «¿cuánto es?» into a document task.
const IMAGE_FILE_RE = /\.(?:png|jpe?g|gif|webp|bmp|tiff?|heic|heif|svg)$/i;
function isImageFile(file) {
  if (!file || typeof file !== 'object') return false;
  const mime = String(file.mimeType || file.type || '').toLowerCase();
  if (mime.startsWith('image/')) return true;
  return IMAGE_FILE_RE.test(String(file.name || file.originalName || file.filename || ''));
}

// «Sube a 15 … y resalta esa celda»: a formatting verb aimed at a concrete
// spot of the attached file is an edit even without a WORK_RE verb.
function isHighlightEdit(text) {
  try {
    return require('../agents/agentic-trigger').isHighlightEditRequest(text);
  } catch (_) { return false; }
}

// ── Follow-up edits of an existing document (incident 2026-09-28) ─────────
// «en la misma ppt ## deck.pptx puede agregarle un poco mas de diseño» never
// reached the runner: WORK_RE lists whole verbs (\bagrega\b) and misses the
// clitic forms («agregarle», «mejóralo», «hazla») and every design request
// («más diseño», «más profesional», «rediseña»). These detectors work on
// accent-free lowercase text so each conjugation needs one stem.
function normalizeIntentText(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Office family of a file format («pptm» → pptx…). Only these can be
// redesigned: sira_design restyles pptx / docx / xlsx.
const OFFICE_FAMILY = {
  pptx: 'pptx', pptm: 'pptx', potx: 'pptx', ppt: 'pptx',
  docx: 'docx', docm: 'docx', dotx: 'docx', doc: 'docx',
  xlsx: 'xlsx', xlsm: 'xlsx', xltx: 'xlsx', xls: 'xlsx',
};
function officeFamily(format) {
  const f = String(format || '').toLowerCase().replace(/^.*\./, '');
  return OFFICE_FAMILY[f] || null;
}

// Which Office file the words of the request name. «libro» alone is a book:
// only «libro de Excel / de cálculo» is a workbook.
const DECK_REF_RE = /\b(ppt|pptx|ppts|powerpoint|power\s+point|presentacion(?:es)?|diapositivas?|laminas?|slides?|deck|presentation)\b|\S\.(?:pptx?|pptm|potx)\b/;
const SHEET_REF_RE = /\b(excel|xlsx|hoja\s+de\s+calculo|planilla|libro\s+de\s+(?:excel|calculo)|spreadsheet|workbook)\b|\S\.(?:xlsx?|xlsm|xltx)\b/;
const WORD_REF_RE = /\b(word|docx)\b|\S\.(?:docx?|docm|dotx)\b/;
const GENERIC_DOC_REF_RE = /\b(documento|informe|reporte|archivo|pdf|document|report|file)\b/;
function officeFormatNamedIn(normalized) {
  const t = String(normalized || '');
  if (DECK_REF_RE.test(t)) return 'pptx';
  if (SHEET_REF_RE.test(t)) return 'xlsx';
  if (WORD_REF_RE.test(t)) return 'docx';
  return null;
}

// Image artifact formats: a prior png is edited by the chat loop's
// edit_image, never «redesigned» by the document runner.
const IMAGE_PRIOR_FORMATS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp', 'svg']);
// Parts of a deck / document a request can aim at: with an Office file in
// the chat, «ponle el logo a la portada» places the attached picture INTO
// the file (runner), it does not edit the picture.
const DOC_PART_RE = /\b(?:portada|diapositivas?|laminas?|slides?|paginas?|encabezados?|pies? de pagina|celdas?|hojas?|parrafos?|titulos? de la|seccion(?:es)?|capitulos?|cover|headers?|footers?|cells?|sheets?)\b/;
/**
 * An image edit / generation turn with image evidence (an attached picture
 * or a prior image artifact) and no document noun: the chat loop owns it.
 * With an Office artifact in the chat the picture is material for that file
 * unless the text names the picture itself as the object.
 */
function isImageMediaTurn(text, { files = [], priorArtifactFormat = null } = {}) {
  const t = normalizeIntentText(text);
  if (!t) return false;
  const list = Array.isArray(files) ? files : [];
  const fmt = String(priorArtifactFormat || '').toLowerCase().replace(/^.*\./, '');
  const imageAttached = list.some(isImageFile);
  const imagePrior = IMAGE_PRIOR_FORMATS.has(fmt);
  if (!imageAttached && !imagePrior) return false;
  if (list.some((f) => f && !isImageFile(f))) return false;
  if (officeFormatNamedIn(t) || DOC_NOUN_RE.test(String(text || '')) || GENERIC_DOC_REF_RE.test(t)) return false;
  let mediaIntent;
  try { mediaIntent = require('../agents/media-intent'); } catch (_) { return false; }
  if (officeFamily(priorArtifactFormat)) {
    const namesImage = mediaIntent._internal.ANY_IMAGE_REF.test(mediaIntent._internal.normalize(String(text || '')));
    if (DOC_PART_RE.test(t) || !namesImage) return false;
  }
  try {
    return mediaIntent
      .detectMediaIntents(String(text || ''), { hasImageAttachment: imageAttached, hasRecentImage: imagePrior })
      .some((i) => i && (i.kind === 'image-edit' || (i.kind === 'image' && i.confidence === 'high')));
  } catch (_) { return false; }
}

/**
 * The Office file a design request would restyle: a format named in the
 * text wins, then the conversation's latest artifact, then an uploaded
 * Office file; a generic «documento / informe» is a target of unknown format
 * ('document'). null = nothing Office to redesign.
 */
function resolveDesignTarget(text, { priorArtifactFormat = null, files = [] } = {}) {
  const t = normalizeIntentText(text);
  const named = officeFormatNamedIn(t);
  if (named) return named;
  const prior = officeFamily(priorArtifactFormat);
  if (prior) return prior;
  for (const file of Array.isArray(files) ? files : []) {
    const fam = officeFamily(file && (file.name || file.originalName || file.filename));
    if (fam) return fam;
  }
  return GENERIC_DOC_REF_RE.test(t) ? 'document' : null;
}

// Verbs. Improve verbs («mejora», «dale», «hazla», «que se vea…») take any
// design object; add verbs («agrégale», «ponle») need a visual one; change
// verbs only a GLOBAL look («cambia el diseño»).
const DESIGN_IMPROVE_VERB_RE = /\b(mejor(?:a|ar|ala|alo|alas|alos|ale|ales|en|emos|ame|arla|arlo|arle|arles)|estiliz\w*|dale|dales|dele|denle|ponle|ponles|ponele|hazl[ao]s?|haz\s+que|hacer\s+que|deja(?:l[ao]s?)?|dejal[ao]s?|vuelvel[ao]s?|que\s+se\s+vea\w*|que\s+luzca\w*|se\s+vea\w*|luzca\w*|improve|improving|make\s+(?:it|the\s+\w+)|polish|give\s+(?:it|the\s+\w+))\b/;
const DESIGN_TRUE_IMPROVE_RE = /\b(mejor(?:a|ar|ala|alo|alas|alos|ale|ales|en|emos|ame|arla|arlo|arle|arles)|improve|improving|polish)\b/;
const DESIGN_ADD_VERB_RE = /\b(agreg\w*|anad\w*|incorpor\w*|dar(?:le|les)?|poner(?:le|les)?|pon|mete\w*|meter\w*|sum\w*le|add|give)\b/;
const DESIGN_CHANGE_VERB_RE = /\b(cambi\w*|aplic\w*|actualiz\w*|renuev\w*|renov\w*|change|apply|update)\b/;
// Nouns / adjectives that only describe the LOOK of a file.
const DESIGN_VISUAL_RE = /\b(disen[oa]s?|disenad[oa]s?|format(?:o|os|ea\w*|eo)?|look|aspecto|apariencia|estetic\w*|visual\w*|colores|colorid[oa]s?|tipografi\w*|paletas?|bonit\w*|lind[oa]s?|vistos[oa]s?|llamativ\w*|presentable|design|layout|colors|typography|prettier|nicer|beautiful)\b/;
// «que se vea mejor», «make the deck look more professional».
const DESIGN_LOOK_PHRASE_RE = /\b(?:se\s+vea\w*|luzca\w*|se\s+mire\w*|look(?:s|ing)?)\s+(?:(?:mas|mucho|bastante|un\s+poco|more|much)\s+)*(?:mejor|bien|pro\w*|bonit\w*|elegante\w*|modern\w*|atractiv\w*|better|good|nice\w*|great|sleek|clean\w*)\b/;
// Visual elements: a design object only for a real improve verb («mejora
// los gráficos»); «agrégale gráficos / imágenes» adds CONTENT.
const DESIGN_ELEMENT_RE = /\b(graficos?|iconos?|imagenes|infografias?|charts|icons|images)\b/;
// Tone words also describe WRITING («hazlo más profesional», «más elegante»).
// They mean design only for a deck or a workbook, which have no prose
// register; a Word document with a tone word is a professional EDIT of its
// text (the quick editor's professional_edit), never a redesign.
const DESIGN_TONE_RE = /\b(profesional\w*|elegante\w*|modern[oa]s?|atractiv\w*|creativ[oa]s?|impactante\w*|sofisticad[oa]s?|ejecutiv[oa]s?|corporativ[oa]s?|minimalist\w*|estilos?|estilizad[oa]s?|pulid[oa]s?|limpi[oa]s?|professional|modern|polished|attractive|stylish|sleek|style|elegant|clean(?:er)?)\b/;
const DESIGN_GLOBAL_OBJECT_RE = /\b(disen[oa]s?|estilos?|look|aspecto|apariencia|paletas?|estetic\w*|design|style|layout)\b/;
// «mejora la presentación / la ppt / el excel»: the deck or the workbook
// itself is the object of the improve verb.
const IMPROVE_DECK_OR_SHEET_RE = /\bmejor(?:a|ar|ala|alo|alas|alos|en|emos|ame)\s+(?:(?:la|las|el|los|esta|estas|este|mi|mis|tu|tus)\s+)?(?:ppt|pptx|presentacion(?:es)?|diapositivas|laminas|slides|deck|powerpoint|excel|planilla|hoja\s+de\s+calculo)\b/;
// «rediseña / embellece / moderniza» need no design object.
const DESIGN_STANDALONE_RE = /\b(redisen\w*|embellec\w*|moderniz\w*|profesionaliz\w*|redesign\w*|restyl\w*|beautif\w*|revamp\w*)\b/;

// Exclusions — what a design upgrade is NOT.
// Content changes: the DESIGN WORKFLOW freezes the content, so a request to
// rewrite / translate / summarise / correct / make the text clearer is a
// content edit (quick editor professional_edit / surgical runner).
const CONTENT_CHANGE_RE = /\b(redaccion|redact\w*|escritura|escrib\w*|contenidos?|textos?|claridad|interesante\w*|coheren\w*|ortografi\w*|gramatic\w*|traduc\w*|traduzc\w*|reescrib\w*|reescrit[oa]s?|reformul\w*|parafrase\w*|corrig\w*|correg\w*|correccion\w*|resum(?:e|es|ir|irlo|irla|elo|ela|elos|elas|eme|emelo|iendo|id[oa]s?)|sintetiz\w*|ejemplos?|argument\w*|translat\w*|rewrit\w*|proofread\w*|summari[sz]\w*|wording|writing|content)\b/;
// «sin cambiar el contenido», «manteniendo el texto»: a design request that
// explicitly keeps the content is still design.
const KEEP_CONTENT_RE = /\b(?:sin\s+(?:cambiar|tocar|modificar|alterar|mover|perder|quitar)|manten\w*|conserv\w*|respet\w*|mismo|misma|igual|keep(?:ing)?|without\s+changing)\s+(?:(?:el|la|los|las|todo\s+el|todos\s+los|todo|su|sus|the)\s+)?(?:contenidos?|textos?|redaccion|informacion|datos|content|text)\b/g;
// Writing-register targets: the object is prose, not an Office file.
const WRITING_TARGET_RE = /\b(cartas?|correos?|e-?mails?|mails?|mensajes?|poemas?|poesias?|cuentos?|relatos?|historias?|introduccion|oracion(?:es)?|ensayos?|posts?|publicacion(?:es)?|tweets?|tuits?|captions?|bios?|biografia|discursos?|guion(?:es)?|cancion(?:es)?|slogans?|eslogan(?:es)?|titulares?|prompt|respuesta|explicacion|contestacion|letter|email|message|poem|essay|story)\b/;
// Academic documents follow their institution's norms (fonts, spacing,
// black headings): the template transform formats them, never a corporate
// restyle.
const ACADEMIC_DOC_RE = /\b(tesis|tesina|monografi\w*|articulo\s+cientifico|paper|informe\s+academico|trabajo\s+(?:de\s+)?(?:investigacion|grado|fin\s+de\s+(?:grado|carrera|master)|final|academico)|proyecto\s+de\s+(?:investigacion|tesis)|plan\s+de\s+tesis|thesis|dissertation)\b/;
// Citation styles / institutional templates: template transform (doc-engine).
const TEMPLATE_STANDARD_RE = /\b(apa|ieee|vancouver|upn|iso\s*690|chicago|mla|norma\w*|plantilla\w*|template)\b/;
// Converting / exporting is a new deliverable, not a redesign («ponlo en
// formato pdf», «pásalo a word», «exporta la ppt»).
const CONVERSION_RE = /\b(conviert\w*|convert\w*|export\w*|pasa(?:lo|la|los|las|r)?\s+a|guarda(?:lo|la|r)?\s+como)\b|\bformato\s+(?:pdf|word|docx|excel|xlsx|pptx?|html|markdown|md|csv|png|jpe?g|imagen|txt|odt|rtf|epub)\b/;
// Number formats are precise cell edits («dale formato de moneda a la C»).
const NUMBER_FORMAT_RE = /\b(moneda|monetari\w*|contable|divisas?|fechas?|porcentaje\w*|porcentual\w*|decimal\w*|condicional\w*|numeric\w*|numeros?|miles|currency|percent\w*|conditional|dates?|decimals?)\b/;
// A precise target → surgical edit, never a whole-file restyle.
const DESIGN_PRECISE_TARGET_RE = /\b(titulos?|subtitulos?|parrafos?|celdas?|columnas?|filas?|rango|textos?|palabras?|frases?|notas?|tablas?|encabezados?|portada|logo|logotipo|pie\s+de\s+pagina|(?:diapositivas?|laminas?|slides?|paginas?|hojas?|secciones|seccion|graficos?|imagen(?:es)?)\s+(?:n(?:ro|um)?\.?\s*)?\d+|(?:primera|segunda|tercera|cuarta|quinta|ultima|penultima)\s+(?:diapositiva|lamina|slide|pagina|hoja)|columna\s+[a-z]\b)/;
// Adding / removing units (slides, pages, sections, charts, images) is a
// STRUCTURAL edit: the design workflow keeps the same count and content.
const UNIT_NOUNS = '(?:laminas?|diapositivas?|slides?|paginas?|hojas?|secciones|seccion|filas?|columnas?|parrafos?|capitulos?|apartados?|tablas?|graficos?|graficas?|imagen(?:es)?|fotos?|diagramas?|portadas?|indices?|anexos?|pages?|sections?|rows?|columns?|tables?|charts?|images?)';
const STRUCTURAL_VERB = '(?:agreg\\w*|anad\\w*|insert\\w*|incorpor\\w*|inclu\\w*|sum\\w*le|sum(?:a|ar)|coloc\\w*|quit\\w*|elimin\\w*|borr\\w*|suprim\\w*|sac\\w*|add\\w*|remov\\w*|delet\\w*)';
const STRUCTURAL_DIRECT_RE = new RegExp(`\\b(?:${STRUCTURAL_VERB}|pon(?:le|les|er|erle)?)\\s+(?:(?:un|una|uno|unos|unas|otra|otro|otras|otros|el|la|los|las|mas|a|an|the|another|one|two|three|\\d{1,2}|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\\s+)?(?:(?:nuev[oa]s?|mas|ultim[oa]s?|primer[oa]?s?|new|more)\\s+)?${UNIT_NOUNS}\\b`);
const STRUCTURAL_COUNTED_RE = new RegExp(`\\b${STRUCTURAL_VERB}\\b.{0,30}?\\b(?:un|una|otra|otro|unos|unas|a|an|another|\\d{1,2}|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\\s+(?:(?:nuev[oa]s?|mas)\\s+)?${UNIT_NOUNS}\\b`);
// «diseño metodológico» and friends are thesis CONTENT, not visual design.
const RESEARCH_DESIGN_RE = /\bdisen[oa]s?\s+(?:metodologic\w*|de\s+(?:la\s+)?investigacion|de\s+(?:la\s+)?muestra|muestral|experimental|cuasi\w*|no\s+experimental|de\s+estudio|del\s+estudio|de\s+investigacion|curricular|instruccional)\b/g;
// Requests about the chat reply itself, not about a file.
const NON_DOC_OBJECT_RE = /\b(?:tu|su|la|esta|esa)\s+(?:respuesta|explicacion|mensaje|resumen|contestacion)\b/;
// Code/web targets belong to the coding/software paths, not the office runner.
const SOFTWARE_TARGET_RE = /\b(?:codigo|code|pagina\s+web|sitio\s+web|web|landing|app|aplicacion|componente|interfaz|frontend|backend|api|repo|repositorio|html|css|script|python)\b/;
const OFFICE_DOC_REF_RE = /\b(ppt|pptx|ppts|powerpoint|presentacion(?:es)?|diapositivas?|laminas?|slides?|deck|word|docx|documento|informe|excel|xlsx|hoja\s+de\s+calculo|planilla|libro\s+de\s+(?:excel|calculo)|pdf|presentation|document|report|spreadsheet|workbook)\b|\S\.(?:pptx?|docx?|xlsx?|pdf)\b/;
const SAME_DOC_CUE_RE = /\b(?:la|el|esta|este|esa|ese|en\s+la|en\s+el)\s+mism[oa]s?\b|##\s*\S{1,200}\.(?:pptx?|docx?|xlsx?|pdf)\b/;
const FOLLOWUP_EDIT_VERB_RE = /\b(agreg\w*|anad\w*|insert\w*|modific\w*|quit\w*|actualiz\w*|complet\w*|incorpor\w*|incluy\w*|incluir\w*|sac\w*le|sacal[ao]s?|elimin\w*|borr\w*|reemplaz\w*|sustitu\w*|corrig\w*|correg\w*|arregl\w*|edit\w*|ajust\w*)\b/;

// Questions and requests for advice are answered in the chat, never executed
// on a file («¿cómo puedo mejorar el diseño de mi presentación?», «¿qué le
// agregarías al informe?», «revisa el documento y dime qué corregir»).
const DESIGN_QUESTION_RE = /^(?:\W*)(?:que\s+es|que\s+significa|que\s+son|cual(?:es)?\s+(?:es|son)|explica\w*|define|definicion|por\s+que|como\s+se\s+define|dime\s+que\s+es|what\s+(?:is|are|does)|explain|why)\b/;
const ADVICE_RE = /\b(?:como\s+(?:puedo|podria|podemos|podriamos|hago|hacemos|hacer|se\s+puede|se\s+podria|deberia|debo|mejoro|mejorarias|mejorar(?:ia|la|lo)?|quedaria)|dame\s+(?:consejos|ideas|sugerencias|recomendaciones|tips|tu\s+opinion)|(?:consejos|ideas|sugerencias|recomendaciones|tips)\s+(?:para|de|sobre)|que\s+(?:opinas|piensas|te\s+parece|me\s+recomiendas|recomiendas|sugieres|me\s+sugieres|deberia|debo|podria|se\s+puede|se\s+podria|le\s+\w+(?:ias)|\w+(?:arias|erias|irias))|crees\s+que|te\s+parece\s+(?:que|bien)|dime\s+(?:que|como|si|cual|cuales|donde|en\s+que)|opinion\s+sobre|how\s+(?:can|could|do|should|would)\s+(?:i|we|you)|what\s+do\s+you\s+think|any\s+(?:tips|ideas|suggestions)|should\s+i)\b/;
// «¿puedes agregarle más diseño a la ppt?» is a request, not a question.
const POLITE_REQUEST_RE = /\b(?:puedes|podrias|pudieras|podras|podrian|pueden|quisieras|serias\s+tan|seria\s+posible|es\s+posible\s+que|me\s+ayudas?\s+a|can\s+you|could\s+you|would\s+you|will\s+you|please)\b|\bpuede\s+\w+(?:ar|er|ir)(?:le|la|lo|les|las|los|me|nos)?\b/;

function isQuestionOrAdviceRequest(text) {
  const raw = String(text || '').trim();
  const t = normalizeIntentText(raw);
  if (!t) return false;
  if (isReadOnlyDocumentReview(raw) || DESIGN_QUESTION_RE.test(t) || ADVICE_RE.test(t)) return true;
  if (POLITE_REQUEST_RE.test(t)) return false;
  return /\?\s*$/.test(raw) || /^¿/.test(raw);
}

function isStructuralUnitEdit(t) {
  return STRUCTURAL_DIRECT_RE.test(t) || STRUCTURAL_COUNTED_RE.test(t);
}

// Chart-local design is a surgical edit. It must never invoke the helper
// that restyles every sheet/slide or fall through to a prose-only editor.
const CHART_EDIT_TARGET_RE = /\b(?:grafic[ao]s?|charts?|series?|leyendas?|ejes?)\b/;
function isChartDocumentEdit(text) {
  const t = normalizeIntentText(text);
  if (!CHART_EDIT_TARGET_RE.test(t) || isQuestionOrAdviceRequest(text) || NON_DOC_OBJECT_RE.test(t)) return false;
  if (/\b(?:explica\w*|explain\w*|ensena\w*)\b/.test(t)) return false;
  if (SOFTWARE_TARGET_RE.test(t) && !OFFICE_DOC_REF_RE.test(t)) return false;
  return WORK_RE.test(t) || FOLLOWUP_EDIT_VERB_RE.test(t) || DESIGN_IMPROVE_VERB_RE.test(t)
    || DESIGN_STANDALONE_RE.test(t) || DESIGN_CHANGE_VERB_RE.test(t);
}

/**
 * A request to make an EXISTING Office document LOOK better (design /
 * format / professional look) without changing what it says. Pure text
 * classifier; `officeTarget` ('pptx' | 'docx' | 'xlsx' | 'document' | null)
 * is the file the request would restyle (resolveDesignTarget): tone words
 * («más profesional», «más elegante», «con más estilo») mean design only for
 * a deck or a workbook — for a Word document they ask for better WRITING.
 */
function isDesignUpgradeRequest(text, { officeTarget = null } = {}) {
  const t = normalizeIntentText(text)
    .replace(RESEARCH_DESIGN_RE, ' ')
    .replace(KEEP_CONTENT_RE, ' ');
  if (!t) return false;
  if (isQuestionOrAdviceRequest(text)) return false;
  if (NON_DOC_OBJECT_RE.test(t)) return false;
  if (CHART_EDIT_TARGET_RE.test(t)) return false;
  if (SOFTWARE_TARGET_RE.test(t) && !OFFICE_DOC_REF_RE.test(t)) return false;
  if (TEMPLATE_STANDARD_RE.test(t) || ACADEMIC_DOC_RE.test(t)) return false;
  if (CONTENT_CHANGE_RE.test(t) || WRITING_TARGET_RE.test(t)) return false;
  if (NUMBER_FORMAT_RE.test(t) || DESIGN_PRECISE_TARGET_RE.test(t) || CONVERSION_RE.test(t)) return false;
  if (isStructuralUnitEdit(t)) return false;
  if (DESIGN_STANDALONE_RE.test(t)) return true;
  const target = officeFormatNamedIn(t) || officeFamily(officeTarget) || null;
  const deckOrSheet = target === 'pptx' || target === 'xlsx';
  const visual = DESIGN_VISUAL_RE.test(t) || DESIGN_LOOK_PHRASE_RE.test(t);
  const tone = DESIGN_TONE_RE.test(t);
  if (DESIGN_TRUE_IMPROVE_RE.test(t) && DESIGN_ELEMENT_RE.test(t)) return true;
  if (IMPROVE_DECK_OR_SHEET_RE.test(t)) return true;
  if (DESIGN_LOOK_PHRASE_RE.test(t) && (visual || deckOrSheet || /\b(?:mejor|better)\b/.test(t))) return true;
  const verb = DESIGN_IMPROVE_VERB_RE.test(t) || DESIGN_ADD_VERB_RE.test(t);
  if (verb && visual) return true;
  if (verb && tone && deckOrSheet) return true;
  if (DESIGN_CHANGE_VERB_RE.test(t) && DESIGN_GLOBAL_OBJECT_RE.test(t) && (visual || deckOrSheet)) return true;
  return false;
}

/**
 * «agrégale una conclusión al word», «quítale la lámina 3 a la misma ppt»:
 * a clitic/conjugated edit verb aimed at a document (noun, file name, «##
 * file.ext» or «la misma …»). Never claims questions / advice or edits of the
 * chat reply itself («quita lo del documento de tu explicación»).
 */
function isFollowupDocumentEdit(text) {
  const t = normalizeIntentText(text);
  if (!t || !FOLLOWUP_EDIT_VERB_RE.test(t)) return false;
  if (isQuestionOrAdviceRequest(text)) return false;
  if (NON_DOC_OBJECT_RE.test(t)) return false;
  return OFFICE_DOC_REF_RE.test(t) || SAME_DOC_CUE_RE.test(t);
}

/**
 * A request for software that reads or converts documents still asks for code.
 * The chat's canonical classifier says so before any format noun is looked at;
 * a mini app is no project for it, and it is software too.
 */
function asksForSoftware(text) {
  const { detectCodingIntent, ordersSoftware } = require('../agents/software-build-intent');
  return detectCodingIntent(text).active || ordersSoftware(text);
}

function shouldRunAgentRunner({
  files = [],
  fileIds = [],
  hasPriorArtifacts = false,
  // Format of the conversation's latest artifact (resolved with the request
  // text). Callers that only know hasPriorArtifacts still claim design turns
  // that NAME their Office file («agrégale más diseño a la ppt»).
  priorArtifactFormat = null,
  text = '',
} = {}) {
  const documentFiles = (Array.isArray(files) ? files : []).filter((file) => !isImageFile(file));
  const hasFiles = documentFiles.length > 0
    || (Array.isArray(fileIds) && fileIds.length > 0);
  const t = meantWords(text);
  if (asksForSoftware(t)) return false;
  if (isReadOnlyDocumentReview(t)) return false;
  const imageTurn = isImageMediaTurn(t, { files, priorArtifactFormat });
  // Text-only runner-only claims (create-a-doc, style/color follow-ups). The
  // design-upgrade branch of isRunnerOnlyDocumentTurn is NOT a claim on its
  // own: without files or a prior artifact there is nothing to redesign.
  if (isCreateOrStyleRunnerOnly(t, { imageTurn })) return true;
  // A prior png still counts as prior work: the deck generated two turns
  // ago is edited by «agrégale una conclusión» even though the chat's
  // latest artifact is an image. Image edits of that png are excluded by
  // `imageTurn` on the work branch below, not here.
  const hasPrior = Boolean(hasPriorArtifacts || priorArtifactFormat);
  if ((hasFiles || hasPrior) && fileConversionTarget(t)) return true;
  // A design claim needs an Office file to restyle: named in the text, the
  // latest artifact (pptx/docx/xlsx), or an upload. A prior html page, image
  // or script is edited by the chat loop, never «redesigned» here.
  const designTarget = resolveDesignTarget(t, { priorArtifactFormat, files: documentFiles });
  const designClaim = (Boolean(designTarget) || hasFiles)
    && isDesignUpgradeRequest(t, { officeTarget: designTarget });
  const [officeFile = null] = officeFormatsOf(documentFiles, priorArtifactFormat);
  const work = worksOnFile(t, { attached: hasFiles, format: officeFile })
    || isHighlightEdit(t)
    || isFollowupDocumentEdit(t)
    || (['pptx', 'xlsx'].includes(designTarget) && isChartDocumentEdit(t))
    || designClaim;
  if ((hasFiles || hasPrior) && work && !imageTurn) return true;
  // «haz una presentación como esta» / «usa esta plantilla para una ppt de…»:
  // a format to follow + a deliverable noun is runner work even without a
  // WORK_RE verb (the surgical editor would refuse it as an edit).
  if (hasFiles && DOC_NOUN_RE.test(t) && hasTemplateCue(t)) return true;
  return false;
}

// «solo en la 2», «la lámina 3», «diapositivas 2 y 4», «la segunda»: the
// slides a background request names. null = no scope (whole deck).
const ORDINAL_SLIDE = { primera: 1, segunda: 2, tercera: 3, cuarta: 4, quinta: 5, sexta: 6, septima: 7, séptima: 7, octava: 8, novena: 9, decima: 10, décima: 10 };
function extractSlideScope(text) {
  const t = String(text || '').toLowerCase();
  if (/(?<!\p{L})(todas|todos|cada|toda la|todo el|entera|completa)(?!\p{L})/u.test(t)) return null;
  const nums = new Set();
  // «láminas 2 y 4», «diapositiva 3», «slides 2, 3 y 5», «solo en la 2», «en la 4».
  const listRe = /(?<!\p{L})(?:l[aá]minas?|diapositivas?|slides?|p[aá]ginas?|solo (?:en )?la|s[oó]lo (?:en )?la|en la|de la|a la|la)\s+(?:n(?:ro|[uú]m)?\.?\s*)?(\d{1,3}(?:\s*(?:,|y|e|-)\s*(?:la\s+)?\d{1,3})*)(?!\d)/gu;
  let m;
  while ((m = listRe.exec(t))) {
    for (const n of m[1].match(/\d{1,3}/g) || []) nums.add(Number(n));
  }
  const range = /(?<!\p{L})(?:de la|desde la|de las|entre la)\s+(\d{1,3})\s+(?:a|hasta|y)\s+la\s+(\d{1,3})(?!\d)/u.exec(t);
  if (range) { for (let i = Number(range[1]); i <= Math.min(Number(range[2]), Number(range[1]) + 60); i += 1) nums.add(i); }
  const ord = /(?<!\p{L})(primera|segunda|tercera|cuarta|quinta|sexta|s[eé]ptima|octava|novena|d[eé]cima)\s+(?:l[aá]mina|diapositiva|slide|p[aá]gina)(?!\p{L})/u.exec(t)
    || /(?<!\p{L})(?:l[aá]mina|diapositiva|slide)\s+(primera|segunda|tercera|cuarta|quinta)(?!\p{L})/u.exec(t);
  if (ord && ORDINAL_SLIDE[ord[1]]) nums.add(ORDINAL_SLIDE[ord[1]]);
  const last = /(?<!\p{L})(?:[uú]ltima|final|pen[uú]ltima)\s+(?:l[aá]mina|diapositiva|slide)(?!\p{L})/u.test(t)
    || /(?<!\p{L})(?:l[aá]mina|diapositiva|slide)\s+(?:final|[uú]ltima)(?!\p{L})/u.test(t);
  if (last) return { numbers: [...nums].sort((a, b) => a - b), unresolved: true };
  if (!nums.size) return null;
  return { numbers: [...nums].sort((a, b) => a - b), unresolved: false };
}

/**
 * The claim triggers whose ONLY correct fulfilment is an AgentRunner file:
 * create-a-document requests ("crea una ppt del embarazo celeste") and
 * style/color follow-ups ("ponlas todas rosadas"). When the runner fails on
 * one of these, the chat must show an honest error — falling through to the
 * LLM loop / generic document pipeline produced the 8-slide template decks.
 * (Edit turns claimed via attached files + a work verb are NOT runner-only:
 * the surgical document_edit path may still legitimately handle them.)
 */
function isCreateOrStyleRunnerOnly(text, { imageTurn = false } = {}) {
  const t = String(text || '');
  try {
    const { isSoftwareBuildRequest, isExplicitDocumentRequest } = require('../agents/software-build-intent');
    if (isSoftwareBuildRequest(t) && !isExplicitDocumentRequest(t)) return false;
  } catch (_) { /* classifier is local */ }
  if (isCreateDocumentRequest(t) || requestsSavExcelDelivery(t)) return true;
  // Follow-ups like "ponlas todas de color rosado" with no new upload; never
  // «¿por qué cambia de color el agua?».
  return !imageTurn && isColorChange(t);
}

/**
 * Also runner-only: a DESIGN upgrade of an Office file whose format is known
 * — named in the text («agrégale más diseño a la ppt») or the chat's latest
 * artifact (`priorArtifactFormat`: pptx / docx / xlsx). No other path can
 * redesign a file — the surgical editor only swaps text, and the chat loop
 * used to answer with an .html preview + a .py script instead of the deck. A
 * failed runner therefore ends with an honest error. A prior html page or
 * image is NOT an Office target: those turns keep the chat loop.
 */
function isRunnerOnlyDocumentTurn(text, { priorArtifactFormat = null, files = [] } = {}) {
  const t = String(text || '');
  if (asksForSoftware(t)) return false;
  if (isReadOnlyDocumentReview(t)) return false;
  if (fileConversionTarget(t)) return true;
  const imageTurn = isImageMediaTurn(t, { files, priorArtifactFormat });
  if (isCreateOrStyleRunnerOnly(t, { imageTurn })) return true;
  const named = officeFormatNamedIn(normalizeIntentText(t));
  const target = named || officeFamily(priorArtifactFormat);
  if (['pptx', 'xlsx'].includes(target) && isChartDocumentEdit(t)) return true;
  return Boolean(target) && isDesignUpgradeRequest(t, { officeTarget: target });
}

function defaultModel() {
  return process.env.SIRAGPT_AGENT_RUNNER_MODEL
    || process.env.SIRAGPT_DOC_AGENT_MODEL
    || process.env.OPENROUTER_MODEL
    || DEFAULT_MODEL;
}

/**
 * Only the model explicitly pinned by the operator (env) is forced to the
 * front of the provider ladder; the doc-agent DEFAULT_MODEL is an OpenRouter
 * slug and must NOT pin OpenRouter first (its exhausted balance / data-policy
 * 404s killed every "crea un word/ppt" turn in production).
 */
function explicitRunnerModel(env = process.env) {
  return env.SIRAGPT_AGENT_RUNNER_MODEL || env.SIRAGPT_DOC_AGENT_MODEL || env.OPENROUTER_MODEL || null;
}

const PICKER_LADDER_PROVIDERS = new Set(['DeepSeek', 'Meta', 'Gemini', 'xAI', 'OpenAI', 'OpenRouter']);

/**
 * "Provider:model" for the model picked in the composer. Unsupported
 * providers are kept here so the runner can report their unavailability
 * instead of selecting another model.
 */
// The picker row may carry an aggregator slug («deepseek/deepseek-v4-pro»):
// a direct provider API rejects it with a 400 that never fails over («The
// supported API model names are deepseek-flash, deepseek-v4-pro, but you
// passed deepseek/deepseek-v4-pro» — every runner turn failed). OpenRouter
// keeps the slug.
const DIRECT_SLUG_PREFIX = Object.freeze({
  Anthropic: /^anthropic\//i,
  DeepSeek: /^deepseek\//i,
  Gemini: /^(?:google|gemini)\//i,
  xAI: /^x-?ai\//i,
  Meta: /^meta\//i,
  OpenAI: /^openai\//i,
});

function runnerModelSpec(provider, model) {
  const p = String(provider || '').trim() || 'Unresolved';
  let m = String(model || '').trim();
  if (!m) return null;
  const prefix = DIRECT_SLUG_PREFIX[p];
  if (prefix) m = m.replace(prefix, '') || m;
  return `${p}:${m}`;
}

/**
 * Keep every AgentRunner model call on the same provider and model. When the
 * composer chose a model, an unavailable API cannot silently use the ladder.
 */
const RUNNER_PROVIDER_MESSAGE = 'El modelo seleccionado no está disponible. Reintenta o elige otro modelo.';

function runnerProviderError(err) {
  const failure = new Error(RUNNER_PROVIDER_MESSAGE);
  failure.code = 'E_PROVIDER';
  failure.failureOrigin = err ? 'upstream' : 'preflight';
  const status = Number(err?.status || err?.statusCode || err?.response?.status);
  if (Number.isFinite(status) && status > 0) failure.status = status;
  return failure;
}

/**
 * Display name for the runner's model in the honest failure copy: the
 * picker's catalog name for a "Provider:model" spec or a bare id, '' when
 * none is known (the loop then says «el modelo seleccionado»). Never a raw id.
 */
function runnerModelLabel(spec) {
  const raw = String(spec || '').trim();
  if (!raw) return null;
  const colon = raw.indexOf(':');
  const provider = colon > 0 ? raw.slice(0, colon) : '';
  const model = colon > 0 ? raw.slice(colon + 1) : raw;
  try {
    const label = require('../turn-progress').displayNameFor(model, provider === 'Unresolved' ? '' : provider);
    return label || null;
  } catch (_) {
    return null;
  }
}

/**
 * The picked model's provider has no usable key for the runner (the
 * preflight E_PROVIDER): «No pude generar el documento. <modelo> no pudo
 * responder: su conexión no está configurada. …» — the model by its display
 * name and the exact cause (owner policy). null for any other failure, or
 * when a key exists (the loop's own copy then says what happened).
 */
async function runnerUnconfiguredFailureMessage(pickedModel, { env = process.env, prisma = null } = {}) {
  const spec = String(pickedModel || '').trim();
  if (!spec) return null;
  try {
    const selected = parseModelSpec(spec);
    const provider = selected && selected.provider;
    if (!provider) return null;
    const runtime = require('../doc-agent/llm-runtime');
    const keys = provider === 'Anthropic'
      ? ['ANTHROPIC_API_KEY', 'SIRA_ANTHROPIC_API_KEY']
      : ((runtime.LADDER || []).find((rung) => rung.provider === provider) || {}).keys;
    // A provider the runner does not know is not «unconfigured».
    if (!Array.isArray(keys) || keys.length === 0) return null;
    if (keyFor({ keys }, env)) return null;
    // The picker's name: the catalog without a DB read, else the admin row
    // the picker lists (bounded read). Never a raw id.
    let modelLabel = runnerModelLabel(spec) || '';
    if (!modelLabel) {
      try {
        modelLabel = await require('../ai/picked-model-label').resolvePickedModelLabel({
          model: selected.model, provider, prisma,
        });
      } catch (_) { modelLabel = ''; }
    }
    const message = require('../ai/billing-failover').buildFailureMessage({ modelLabel, reason: 'unconfigured' });
    return message ? `No pude generar el documento. ${message}` : null;
  } catch (_) {
    return null;
  }
}

function resolveRunnerLlmCandidate({ pickedModel = null, env = process.env } = {}) {
  const requested = pickedModel || explicitRunnerModel(env);
  if (!requested) {
    const candidates = resolveDocAgentCandidates({ env });
    if (candidates.length) return candidates[0];
    throw runnerProviderError();
  }
  const selected = parseModelSpec(requested);
  if (selected?.provider === 'Anthropic') {
    const apiKey = keyFor({ keys: ['ANTHROPIC_API_KEY', 'SIRA_ANTHROPIC_API_KEY'] }, env);
    if (!apiKey) throw runnerProviderError();
    return { provider: 'Anthropic', model: selected.model, apiKey };
  }
  if (!selected?.provider || !PICKER_LADDER_PROVIDERS.has(selected.provider)) throw runnerProviderError();
  const candidates = resolveDocAgentCandidates({ model: requested, env });
  const candidate = candidates.find((entry) => entry.provider === selected.provider && entry.model === selected.model);
  if (!candidate) throw runnerProviderError();
  return candidate;
}

function createRunnerLlmClient({ pickedModel = null, env = process.env, createClient, anthropicSdkClient = null } = {}) {
  const selected = resolveRunnerLlmCandidate({ pickedModel, env });
  const client = createFailoverClient([selected], {
    createClient: createClient || ((candidate) => defaultCreateClient(candidate, { anthropicSdkClient })),
  });
  return {
    ...client,
    chat: { completions: { create: async (...args) => {
      try {
        const request = args[0];
        // Pro defaults to high-effort thinking, which shares max_tokens with
        // the JSON/code of a tool call. Reserve the runner's output budget for
        // a complete call; leave explicit thinking choices and other turns as-is.
        const proToolCall = selected.provider === 'DeepSeek'
          && /^deepseek-v4-pro$/i.test(String(selected.model || ''))
          && Array.isArray(request?.tools) && request.tools.length > 0
          && !Object.prototype.hasOwnProperty.call(request, 'reasoning_effort')
          && !Object.prototype.hasOwnProperty.call(request, 'thinking');
        return await client.chat.completions.create(
          proToolCall ? { ...request, reasoning_effort: 'none' } : request,
          ...args.slice(1),
        );
      } catch (err) {
        if (args[1]?.signal?.aborted || err?.name === 'AbortError' || err?.code === 'ABORT_ERR') throw err;
        const failure = runnerProviderError(err);
        failure.failureTransport = selected.provider === 'OpenRouter' ? 'aggregator' : 'direct';
        failure.failureProvider = selected.provider;
        throw failure;
      }
    } } },
  };
}

/** A run needs at least one configured provider (CI dummy keys do not count). */
function canCallLlm({ client, pickedModel = null } = {}) {
  if (client) return true;
  try { return Boolean(resolveRunnerLlmCandidate({ pickedModel })); }
  catch (_) { return false; }
}

function resolveOutputEditSource(name, sources) {
  const basename = (value) => String(value || '').split(/[\\/]/).pop().toLowerCase();
  const outputName = basename(name);
  const exact = sources.filter((file) => basename(file.name) === outputName);
  if (exact.length === 1) return exact[0];
  const editedBase = outputName.replace(/(?:[_ -](?:editado|edited|corregido|actualizado|titulo_actualizado))+(?=\.[^.]+$)/, '');
  const named = sources.filter((file) => basename(file.name) === editedBase);
  // Versioned redesigns: deck-v2.pptx comes from deck.pptx, deck-v3 from deck-v2.
  const versioned = outputName.match(/^(.*?)[-_ ]v(\d{1,3})(\.[^.]+)$/);
  if (!named.length && versioned) {
    const n = Number(versioned[2]);
    const candidates = [`${versioned[1]}${versioned[3]}`, n > 2 ? `${versioned[1]}-v${n - 1}${versioned[3]}` : null].filter(Boolean);
    const lineage = sources.filter((file) => candidates.includes(basename(file.name)));
    if (lineage.length === 1) return lineage[0];
  }
  if (named.length === 1) return named[0];
  // Duplicate names must not silently select an older reattached version.
  const relevant = exact.length ? exact : sources;
  const prior = relevant.filter((file) => file.isPriorArtifact);
  if (prior.length === 1) return prior[0];
  return relevant.length === 1 ? relevant[0] : null;
}

function isExplicitPdfConversion(instruction, files = []) {
  const hasOtherSource = files.some((file) => Buffer.isBuffer(file?.buffer) && !/\.pdf$/iu.test(String(file.name || '')));
  const hasPdfSource = files.some((file) => Buffer.isBuffer(file?.buffer) && /\.pdf$/iu.test(String(file.name || '')));
  return hasOtherSource && !hasPdfSource
    && /\b(?:convierte|convertir|convert|exporta|exportar|export|guarda|guardar|save)\b[^.!?\n]{0,120}\b(?:a|al|en|como|to|as)\s+(?:(?:un|el|a)\s+)?(?:archivo\s+)?pdf\b/iu.test(String(instruction || ''));
}

function requestsSavExcelDelivery(instruction) {
  const request = String(instruction || '');
  if (require('../agents/generated-artifact-followup').isSavXlsxPairEditRequest(request)) return true;
  return (CREATE_DOC_RE.test(request) || DIRECT_SAV_FILE_REQUEST_RE.test(request))
    && /(?:\bspss\b|\.sav\b)/i.test(request)
    && /(?:\bexcel\b|\.xlsx\b)/i.test(request);
}

function missingRequestedSavExcel(instruction, artifacts = []) {
  if (!requestsSavExcelDelivery(instruction)) return [];
  const formats = new Set(artifacts.map((artifact) => String(artifact?.format || artifact?.filename?.split('.').pop() || '').toLowerCase()));
  return [['sav', 'SAV'], ['xlsx', 'Excel']]
    .filter(([format]) => !formats.has(format))
    .map(([, label]) => label);
}

function completedSavExcelSummary(artifacts = [], verification = null) {
  const names = artifacts.map((artifact) => artifact.filename).filter(Boolean).join(', ');
  if (Number.isSafeInteger(verification?.comparedCells) && verification.comparedCells > 0) {
    const dimensions = Number.isSafeInteger(verification.rows) && Number.isSafeInteger(verification.columns)
      ? `Verifiqué ${verification.rows} filas × ${verification.columns} preguntas en ambos archivos, ` : 'Comparé ambos archivos: ';
    const labels = Number.isSafeInteger(verification.labelCount)
      ? `${verification.labelCount} etiquetas en el SAV y ` : '';
    const sourceProof = verification.sourceChangedCells === 1
      ? ' Comparé ambos archivos con los originales y confirmé que solo cambió la celda indicada.'
      : verification.responsesPreserved === true
        ? ' Comparé ambos archivos con los originales y confirmé que las respuestas se conservaron.'
        : '';
    return `Entregué ${names}. ${dimensions}${labels}${verification.comparedCells} valores idénticos entre SAV y Excel.${sourceProof}`;
  }
  return `Entregué ${names}. El SAV se pudo abrir; todavía no he comparado sus valores con los del Excel, así que no puedo afirmar que coincidan.`;
}

// Kill switch for the template-lineage gate (SIRAGPT_TEMPLATE_LINEAGE=0).
function templateLineageEnabled(env = process.env) {
  return String((env && env.SIRAGPT_TEMPLATE_LINEAGE) ?? '').trim() !== '0';
}

async function collectValidOutputs(sandbox, onEvent = () => {}, editContext = {}) {
  const outputs = await sandbox.collectOutputs();
  for (const out of outputs) {
    const ext = String(out.name).split('.').pop().toLowerCase();
    if (!out.buffer || out.buffer.length === 0) {
      out.valid = false;
      onEvent({ type: 'output_invalid', name: out.name, reason: 'empty_file' });
    } else if (['docx', 'xlsx', 'pptx'].includes(ext)) {
      try {
        assertBoundedOfficePackage(out.buffer);
        out.valid = isValidOoxml(out.buffer);
        if (!out.valid) onEvent({ type: 'output_invalid', name: out.name, reason: 'ooxml_structure' });
      } catch (error) {
        out.valid = false;
        const reason = error?.code === 'OFFICE_PACKAGE_LIMIT_EXCEEDED' ? 'office_package_limit_exceeded' : 'office_package_invalid';
        out.validation = { ok: false, passed: false, reason, engine: 'office_package_preflight' };
        onEvent({ type: 'output_invalid', name: out.name, reason });
      }
    } else if (MEDIA_PATH_RE.test(String(out.name))) {
      const verdict = await validateMediaOutput(sandbox, out);
      out.valid = verdict.ok;
      out.validation = verdict.ok ? verdict.validation
        : { ok: false, passed: false, engine: 'ffmpeg', reason: verdict.reason };
      if (!out.valid) onEvent({ type: 'output_invalid', name: out.name, reason: verdict.reason });
    } else if (ext === 'sav') {
      const verdict = await validateSavOutput(sandbox, out);
      out.valid = verdict.ok;
      out.validation = verdict.ok
        ? verdict.validation
        : { ok: false, passed: false, engine: 'pyreadstat', reason: verdict.reason };
      if (!out.valid) onEvent({ type: 'output_invalid', name: out.name, reason: verdict.reason });
    } else {
      out.valid = true;
    }
  }
  // Template fill: a deliverable of the template's format must descend from
  // the template (theme, masters, layouts, no sample leftovers). A deck the
  // model rebuilt from scratch is not delivered, however good it looks.
  const templateFill = editContext.templateFill;
  if (templateFill && Buffer.isBuffer(templateFill.buffer) && templateLineageEnabled()) {
    for (const out of outputs) {
      const ext = String(out.name || '').split('.').pop().toLowerCase();
      if (out.valid === false || ext !== String(templateFill.format || '').toLowerCase()) continue;
      let verdict;
      try { verdict = verifyTemplateLineage({ templateBuffer: templateFill.buffer, outputBuffer: out.buffer }); } catch (err) { verdict = { ok: false, reasons: [`lineage_error: ${err && err.message}`], checks: [] }; }
      out.validation = { ...(out.validation || {}), templateLineage: { ok: verdict.ok, checks: verdict.checks, reasons: verdict.reasons } };
      if (!verdict.ok) {
        out.valid = false;
        out.validation = { ...out.validation, ok: false, passed: false, engine: 'template_lineage', reason: 'template_not_followed', details: verdict.reasons.slice(0, 4) };
        onEvent({ type: 'output_invalid', name: out.name, reason: 'template_not_followed', details: verdict.reasons.slice(0, 4) });
      }
    }
  }
  for (const out of outputs) {
    const ext = String(out.name || '').split('.').pop().toLowerCase();
    const sources = (editContext.files || []).filter((file) => String(file.name || '').toLowerCase().endsWith(`.${ext}`));
    const source = resolveOutputEditSource(out.name, sources);
    if (out.valid && ext === 'pdf') {
      // The general agent also edits PDFs, outside the document-agent route.
      // Byte inequality proves neither a readable PDF nor a requested edit.
      const requiresPdfSource = editContext.isEdit && editContext.converts !== 'pdf' && !isExplicitPdfConversion(editContext.instruction, editContext.files);
      let proof = requiresPdfSource
        ? (source ? verifyContentChanged(source.buffer, out.buffer, ext) : { passed: false, reason: sources.length ? 'source_ambiguous' : 'source_missing' })
        : { passed: true };
      if (proof.passed) {
        const verdict = await validateEditedPdf({
          originalBuffer: requiresPdfSource ? source.buffer : null,
          editedBuffer: out.buffer,
          instruction: editContext.instruction,
        });
        proof = { passed: verdict.ok, reason: verdict.reason };
      }
      out.valid = proof.passed;
      out.validation = { ...proof, ok: proof.passed, engine: 'agent_runner_pdf_edit' };
      if (!out.valid) onEvent({ type: 'output_invalid', name: out.name, reason: proof.reason });
      continue;
    }
    if (out.valid && sources.length && editContext.isEdit) {
      let proof = source ? verifyContentChanged(source.buffer, out.buffer, ext, editContext.instruction,
        { redesign: editContext.wordRedesign === true }) : { passed: false, reason: 'source_ambiguous' };
      if (proof.passed && ext === 'pptx') {
        try {
          assertBoundedOfficePackage(source.buffer);
          const adapter = require('../document-editing/pptx-adapter');
          const before = adapter.listPptxSlides(source.buffer);
          const edit = parsePresentationTitleEdit(editContext.instruction, { slides: before });
          if (edit?.slideNumber) proof = verifySlideTitleEdit(source.buffer, out.buffer, edit);
          else if (isScopedSlideMutation(editContext.instruction) && before.length !== adapter.listPptxSlides(out.buffer).length)
            proof = { passed: false, reason: 'unrequested_slide_count_change' };
        } catch {
          proof = { passed: false, reason: 'office_source_invalid' };
        }
      }
      out.valid = proof.passed;
      out.validation = {
        ...proof, ok: proof.passed, engine: 'agent_runner_edit_delta',
        ...(ext === 'sav' && out.validation?.spss ? { spss: out.validation.spss } : {}),
        ...(MEDIA_PATH_RE.test(String(out.name)) && out.validation?.media ? { media: out.validation.media } : {}),
      };
      if (!out.valid) onEvent({ type: 'output_invalid', name: out.name, reason: proof.reason });
    }
  }
  // Check the actual deliverable, including create_presentation's deck-builder
  // path. Keep this out of saveArtifact: uploads and historical files are not
  // newly generated output and must remain available for editing.
  for (const out of outputs) {
    if (out.valid === false || !/\.pptx$/i.test(String(out.name || ''))) continue;
    let audit = auditPptxDesign(out.buffer);
    // A proven title-only edit must not force a redesign of untouched source
    // slides. Generation, redesign and ambiguous/multi-part edits stay strict.
    if (!audit.passed && editContext.isEdit
      && out.validation?.scope === 'requested_slide_title_and_unchanged_other_parts'
      && !(editContext.asksNew ?? asksForNewDocument(editContext.instruction, officeFormatsOf(editContext.files)))
      && !isDesignUpgradeRequest(editContext.instruction, { officeTarget: 'pptx' })) {
      const sources = (editContext.files || []).filter((file) => /\.pptx$/i.test(String(file.name || '')));
      const source = resolveOutputEditSource(out.name, sources);
      if (source) {
        const edit = parsePresentationTitleEdit(editContext.instruction);
        audit = preserveUnchangedPptxSourceIssues({ sourceBuffer: source.buffer, outputBuffer: out.buffer, audit, edit });
      }
    }
    out.valid = audit.passed;
    out.validation = {
      ...(out.validation || {}),
      ok: audit.passed,
      passed: audit.passed,
      pptxDesignAudit: audit,
      ...(!audit.passed ? { engine: 'pptx_design_preflight', reason: 'pptx_design_failed' } : {}),
    };
    if (!audit.passed) onEvent({
      type: 'output_invalid', name: out.name, reason: 'pptx_design_failed',
      details: audit.issues.filter((issue) => issue.severity === 'error').slice(0, 12),
    });
  }
  outputs.sort((a, b) => Number(b.valid !== false) - Number(a.valid !== false));
  return outputs;
}

/**
 * A persistent chat workspace (persistKey = chatId) keeps earlier turns'
 * outputs/. Those files are history, never this turn's deliverable: a loop
 * that stopped before editing re-delivered the previous deck as «Listo.
 * Generé …». At turn start they move to tmp/previous-outputs/ (still
 * readable), so outputs/ only holds what this turn writes. The latest version
 * the user works on is staged in uploads/ anyway.
 */
async function archivePreviousOutputs(sandbox) {
  if (!sandbox || !sandbox.persistent || typeof sandbox.exec !== 'function') return false;
  try {
    const res = await sandbox.exec(
      'rm -rf /workspace/tmp/previous-outputs && mkdir -p /workspace/tmp/previous-outputs'
        + ' && find /workspace/outputs -mindepth 1 -maxdepth 1 -exec mv {} /workspace/tmp/previous-outputs/ \\;',
      { timeoutMs: 20_000 },
    );
    return !res || res.exitCode === undefined || res.exitCode === 0;
  } catch (_) {
    return false;
  }
}

// Fallback when the archive could not run: never deliver a file identical to
// one that was already there before the turn.
async function fingerprintOutputs(sandbox) {
  const seen = new Map();
  if (!sandbox || !sandbox.persistent || typeof sandbox.collectOutputs !== 'function') return seen;
  try {
    for (const out of await sandbox.collectOutputs()) {
      if (out && out.name && Buffer.isBuffer(out.buffer)) {
        seen.set(out.name, require('crypto').createHash('sha256').update(out.buffer).digest('hex'));
      }
    }
  } catch (_) { /* no snapshot → nothing is excluded */ }
  return seen;
}

function dropPreviousTurnOutputs(outputs = [], previous = new Map(), onEvent = () => {}) {
  if (!previous || !previous.size) return outputs;
  return (Array.isArray(outputs) ? outputs : []).filter((out) => {
    const hash = out && Buffer.isBuffer(out.buffer)
      ? require('crypto').createHash('sha256').update(out.buffer).digest('hex') : null;
    const unchanged = Boolean(out && hash && previous.get(out.name) === hash);
    if (unchanged) {
      try { onEvent({ type: 'output_invalid', name: out.name, reason: 'previous_turn_output' }); } catch (_) { /* trace only */ }
    }
    return !unchanged;
  });
}

/**
 * The turn's office edits all left the file byte-identical: what the user
 * asked was already in the document. No output-retry nudge («you have NOT
 * produced a deliverable») — the honest answer is «ya estaba así».
 */
function noChangesNeeded(steps = []) {
  const edits = (Array.isArray(steps) ? steps : []).filter((s) => s && s.tool === 'office_edit' && s.ok !== false);
  return edits.length > 0 && edits.every(isUnchangedCopy);
}

// Use the verification history, including subsequent writes that reuse
// a name. A missing final copy must not resurrect a superseded draft.
function dropIntermediateOutputs(outputs = [], steps = []) {
  const { retired } = outputVersions(Array.isArray(steps) ? steps : []);
  if (!retired.size) return outputs;
  return outputs.filter(out => !retired.has('outputs/' + out.name));
}

function rejectedPptxOutputs(outputs, steps) {
  return dropIntermediateOutputs(outputs, steps).filter((out) => out.valid === false && out.validation?.reason === 'pptx_design_failed');
}

function pptxRepairFeedback(outputs, steps) {
  const rejected = rejectedPptxOutputs(outputs, steps);
  if (!rejected.length) return '';
  const findings = rejected.slice(0, 10).map((out) => ({
    file: out.name,
    issues: out.validation.pptxDesignAudit.issues.filter((issue) => issue.severity === 'error').slice(0, 12),
  }));
  return 'The actual PPTX output failed static design checks. Repair these slide/shape identifiers: '
    + JSON.stringify(findings) + '. '
    + 'Keep all requested content and the original template/theme; move off-slide text into the slide, '
    + 'use legible font sizes (including autofit scaling), and correct invisible text contrast. '
    + 'Do not delete content, hide text or replace the PPTX with another format to bypass validation. '
    + 'Overwrite the rejected file in /workspace/outputs/ (or remove its superseded version), preserve other valid outputs, '
    + 'then render_preview and inspect the corrected presentation. These static checks do not replace visual verification. ';
}

async function runAgentRunner({
  files = [],
  instruction,
  routingPrompt,
  // An orchestrated child receives a generated instruction which includes
  // data from earlier nodes. Only the user's own request decides web access.
  webDeclinedByOrchestrator,
  disableWebSearch = false,
  standaloneDocument = false,
  conversationContext = null,
  model,
  client,
  onEvent = () => {},
  driver,
  maxIterations = MAX_ITERATIONS_DEFAULT,
  tokenBudget = null,
  creditCeiling, startedAtMs, turnDeadlineMs, toolTimeoutOverrides, errorBudgetMax, toolCircuitThreshold,
  repairMaxAttempts, sharedToolLimits,
  signal,
  chatId = null,
  userId = null,
  persist = persistOutputs,
  // F4: optional system-prompt suffix (role prompt of an orchestrated
  // sub-agent). Empty for normal single-runner turns.
  systemAppend = '',
  verificationStart = null,
  // "Provider:model" picked in the composer (runnerModelSpec): first rung.
  pickedModel = null,
  // F4: text-producing sub-agents (researcher/data_analyst/verifier) may
  // legitimately finish without a file — skip the no-output retry loop for
  // them. Single-runner document turns keep the default (true).
  requireFileOutput = true,
  // F4: the global goal is repeated in each node instruction. Only nodes
  // producing a new document should reserve the larger creation budget.
  creationBudgetEligible = true,
  // F7 (multimodal) injectable seams — tests / provider routing only.
  openaiClient = null,
  synthesize = null,
  computerDriver = null,
  // Vision ladder client shared by verify_visual's reviewer and
  // describe_image (tests inject a fake; production builds it from the
  // configured providers).
  visionClient = null,
  // F8: cross-session memory + skills + per-user MCP. `prisma` is only used
  // by the MCP loader (mcp_servers rows); `memoryStore` / `mcpToolLoader`
  // are injectable for tests. `persistMemory` gates the post-turn episodic
  // note (opt-in on top of the SIRAGPT_AGENT_MEMORY flag).
  prisma = null,
  memoryStore = null,
  mcpToolLoader = null,
  persistMemory = true,
} = {}) {
  const modelInstruction = String(instruction || '').trim();
  if (!modelInstruction) throw new Error('runAgentRunner: instruction is required');
  const task = routingPrompt || modelInstruction;
  const noWeb = disableWebSearch === true || (webDeclinedByOrchestrator ?? declinesWebSearch(task));
  const turnTools = noWeb ? TOOL_DEFINITIONS.filter(tool => !WEB_TOOL_DEFINITIONS.includes(tool)) : TOOL_DEFINITIONS;
  let llm = client || null;
  const picked = parseModelSpec(pickedModel);
  const resolvedModel = model || picked?.model || defaultModel();
  // Most models are named only in the picker's admin row (GPT 6 Luna).
  const modelLabel = runnerModelLabel(pickedModel || resolvedModel) || (picked
    ? await require('../ai/picked-model-label').resolvePickedModelLabel({ model: picked.model, provider: picked.provider, prisma }).catch(() => '') : '');

  const abortScope = composeAbortSignals([signal], {
    timeoutMs: resolveMaxRuntimeMs(process.env.SIRAGPT_AGENT_RUNNER_MAX_RUNTIME_MS),
    timeoutReason: 'agent_runner_timeout',
  });
  // F3: guarantee exactly ONE 'cancelled' trace per aborted run, no matter
  // where the abort lands (inside the loop, between phases, in the sandbox).
  const rawOnEvent = progressObserver(onEvent);
  const cancellation = createTurnCancellation();
  const memoryLease = require('../memory/erasure').begin(userId);
  const pairFinalEvents = createSavXlsxFinalEventGate(task, rawOnEvent);
  let cancelledSeen = false;
  onEvent = (ev) => {
    if (ev && ev.type === 'cancelled') {
      if (cancelledSeen) return;
      cancelledSeen = true;
    }
    pairFinalEvents.onEvent(ev);
  };
  let sandbox = null;
  let f7 = null; // F7 (multimodal) extras — cleaned up in finally
  try {
    throwIfAborted(abortScope.signal);
    if (Number.isSafeInteger(turnDeadlineMs) && turnDeadlineMs > 0) {
      const now = Date.now();
      startedAtMs = Number.isSafeInteger(startedAtMs) && startedAtMs > 0 ? Math.min(startedAtMs, now) : now;
      if (now - startedAtMs >= turnDeadlineMs) {
        return { ...stopAtLimit('turn_deadline', onEvent), outputs: [], driver, model: resolvedModel };
      }
    }
    const verifying = verificationStart !== null;
    const reviewTargets = [];
    const existing = officeFormatsOf(files);
    // What the conversation says the request is (document-judge.js); without
    // it, its words decide.
    const asks = conversationContext?.asks || null;
    const asksNew = asks ? asks === 'new' : asksForNewDocument(task, existing);
    const surgical = verifying || asksNew ? null : trySurgicalPresentationFollowup({ instruction: task, files });
    if (surgical) return surgical;
    // This is an output-integrity gate, not the document-routing classifier:
    // same-format artifacts returned from an existing-file turn must contain
    // a real change unless the user explicitly asked to generate a new file.
    // Keep the generic document pipeline out of AgentRunner's dependency path.
    const earlyTemplate = detectTemplateIntent({
      prompt: task,
      fileNames: files.filter((f) => f && Buffer.isBuffer(f.buffer) && !f.isPriorArtifact).map((f) => f.name),
      priorArtifactNames: files.filter((f) => f && f.isPriorArtifact).map((f) => f.name),
    });
    // «crear una tabla en word» with that Word attached is a change to it: it
    // keeps the edit rules and the proof that nothing else was lost.
    const changesAttached = asksForDocumentPart(task) && files.some((file) => !file?.isPriorArtifact && Buffer.isBuffer(file?.buffer)
      && String(file.name || '').toLowerCase().endsWith(`.${requestedCreateFormat(task)}`));
    const editContext = { files, instruction: task,
      isEdit: !earlyTemplate.isTemplateFill
        && files.some((file) => Buffer.isBuffer(file?.buffer))
        && (!asksNew || SOURCE_COPY_RE.test(task) || changesAttached),
      asksNew,
      // «ahora en word» of a presentation: the file comes out in another format.
      converts: asks === 'change' ? convertedFormat(task, conversationContext.documents) : null };
    // Capacity queue progress (remote driver): one visible checkpoint when
    // the wait starts and another every ~10 s, so the user sees the turn is
    // alive instead of an instant «sandbox service 429» failure.
    let lastWaitEmitAt = 0;
    const onSandboxWait = (info = {}) => {
      const now = Date.now();
      if (info.attempt > 1 && now - lastWaitEmitAt < 10_000) return;
      lastWaitEmitAt = now;
      onEvent({
        type: 'stage',
        step: 'sandbox_wait',
        tool: 'agent_runner',
        label: 'Esperando un sandbox libre…',
        preview: `${Math.round((info.waitedMs || 0) / 1000)} s de ${Math.round((info.maxWaitMs || 0) / 1000)} s`,
      });
    };
    sandbox = await createSandbox({
      driver,
      signal: abortScope.signal,
      // The queue, output and trace still belong to this chat. Only the
      // workspace is temporary for a new, independent document.
      persistKey: standaloneDocument ? null : chatId || null,
      onWait: onSandboxWait,
    });
    // The remote driver allocates its container on the first I/O. A new-file
    // turn with no source bytes may fail at the model before using any tool;
    // keep that turn out of the limited container pool until first use.
    const hasSourceBytes = files.some((file) => Buffer.isBuffer(file?.buffer));
    const deferRemotePreparation = sandbox.driver === 'remote' && !hasSourceBytes;
    const announceSandbox = () => onEvent({
      type: 'sandbox_ready',
      driver: sandbox.driver,
      // F5: never claim isolation that is not there — the local driver
      // reports runtime 'none' / gvisor false.
      runtime: sandbox.runtime || null,
      gvisor: Boolean(sandbox.gvisor),
      persistent: Boolean(sandbox.persistent),
      label: 'Preparando entorno',
    });
    if (!deferRemotePreparation) announceSandbox();

    const names = [];
    const priorNames = [];
    const pictures = {};
    // Each staged upload with its File: transcribe_audio reuses that File
    // (and its queued job) instead of copying the recording into a new one.
    const stagedUploads = [];
    for (let i = 0; i < files.length; i += 1) {
      const f = files[i];
      if (!f || !Buffer.isBuffer(f.buffer)) continue;
      const name = sanitizeUploadRelativePath(f.relativePath, f.name, i);
      if (names.some((staged) => staged.toLowerCase() === name.toLowerCase())) {
        const error = new Error(`Hay varios archivos llamados ${name}. Indica cuál deseas editar; no modifiqué ninguno.`);
        error.code = 'DOCUMENT_EDIT_SOURCE_AMBIGUOUS';
        throw error;
      }
      await sandbox.putFile(`uploads/${name}`, f.buffer);
      names.push(name);
      if (/\.(?:png|jpe?g|webp|gif|avif|svg)$/i.test(name)) pictures[name] = f.buffer;
      if (verifying && i >= verificationStart) reviewTargets.push('uploads/' + name);
      // For one more document it is only the look to follow.
      if (f.isPriorArtifact && asks !== 'new') priorNames.push(name);
      else if (f.fileId) stagedUploads.push({ rel: `uploads/${name}`, fileId: String(f.fileId) });
    }
    let previousOutputs = new Map();
    let sandboxPrepared = false;
    let sandboxPreparing = null;
    let sandboxPreparationError = null;
    // Fail-open: without the engine the agent still edits with execute_python.
    // With the office tools on, a failed install is reported to the admin
    // turn-failure tracker (the user may end up without visual verification).
    const reportOfficeFailure = createOfficeFailureReporter({ userId, chatId });
    const prepareSandbox = () => {
      if (sandboxPrepared) return Promise.resolve();
      if (!sandboxPreparing) {
        sandboxPreparing = (async () => {
          throwIfAborted(abortScope.signal);
          if (deferRemotePreparation) announceSandbox();
          await verifySandboxRuntime(sandbox, { signal: abortScope.signal });
          await sandbox.exec('mkdir -p /workspace/outputs /workspace/previews /workspace/tmp /workspace/uploads', { timeoutMs: 10_000 });
          previousOutputs = (await archivePreviousOutputs(sandbox)) ? new Map() : await fingerprintOutputs(sandbox);
          const officeHelpersPy = loadOfficeHelpersPy();
          if (officeHelpersPy) {
            try { await sandbox.writeFile('tmp/office_helpers.py', officeHelpersPy); } catch (_) { /* agent writes its own code */ }
          }
          const siraDesignPy = loadSiraDesignPy();
          if (siraDesignPy) {
            try { await sandbox.writeFile('tmp/sira_design.py', siraDesignPy); } catch (_) { /* agent restyles with its own code */ }
          }
          const siraChartsPy = loadSiraChartsPy();
          if (siraChartsPy) {
            try { await sandbox.writeFile('tmp/sira_charts.py', siraChartsPy); } catch (_) { /* native libraries remain available */ }
          }
          const siraConvertPy = loadSiraConvertPy();
          if (siraConvertPy) {
            try { await sandbox.writeFile('tmp/sira_convert.py', siraConvertPy); } catch (_) { /* installed native engines remain available */ }
          }
          try { await installSiraOfficeEngine(sandbox); } catch (err) {
            if (officeEngineEnabled()) {
              reportOfficeFailure({ tool: 'office_engine', code: 'install_failed', error: err && err.message });
            }
          }
          sandboxPrepared = true;
        })().catch((error) => {
          sandboxPreparationError = error;
          throw error;
        });
      }
      return sandboxPreparing;
    };
    if (!deferRemotePreparation) await prepareSandbox();
    const toolSandbox = deferRemotePreparation ? {
      ...sandbox,
      exec: async (...args) => { await prepareSandbox(); return sandbox.exec(...args); },
      installPythonPackages: async (...args) => { await prepareSandbox(); return sandbox.installPythonPackages(...args); },
      putFile: async (...args) => { await prepareSandbox(); return sandbox.putFile(...args); },
      readFile: async (...args) => { await prepareSandbox(); return sandbox.readFile(...args); },
      writeFile: async (...args) => { await prepareSandbox(); return sandbox.writeFile(...args); },
      listFiles: async (...args) => { await prepareSandbox(); return sandbox.listFiles(...args); },
      collectOutputs: async (...args) => { await prepareSandbox(); return sandbox.collectOutputs(...args); },
    } : sandbox;
    const collectTurnOutputs = async () => {
      throwIfAborted(abortScope.signal);
      // A tool may have converted the preparation error into an observation.
      // It must never become a successful turn or trigger output retries.
      if (sandboxPreparationError) throw sandboxPreparationError;
      const collected = sandboxPrepared ? await collectValidOutputs(sandbox, onEvent, editContext) : [];
      throwIfAborted(abortScope.signal);
      return dropPreviousTurnOutputs(collected, previousOutputs, onEvent);
    };

    // ── F8 hook: memoria recall (DATA) + tools extra (skills / MCP) ────────
    const f8 = standaloneDocument || verifying ? { memoryBlock: '', toolDefinitions: [], executors: {} } : await prepareF8Extras({
      userId, chatId, instruction: task, prisma, memoryStore, mcpToolLoader, signal: abortScope.signal,
    });
    const pairEdit = require('../agents/generated-artifact-followup').isSavXlsxPairEditRequest(task);
    const isCreateRequest = !pairEdit && !changesAttached && (asks ? asksNew : isCreateDocumentRequest(task, existing) || requestsSavExcelDelivery(task));
    let creatingNewFile = isCreateRequest && !SOURCE_COPY_RE.test(task);
    // ── Template fill: the attached .pptx/.potx/.docx/.dotx is the FORMAT ──
    // The deliverable is built ON it (prompt TEMPLATE WORKFLOW +
    // create_presentation template=); the output must descend from it
    // (collectValidOutputs → verifyTemplateLineage) or it is not delivered.
    const templateIntent = detectTemplateIntent({ prompt: task, fileNames: names, priorArtifactNames: priorNames });
    let templateFill = null;
    if (!verifying && templateIntent.isTemplateFill) {
      creatingNewFile = true;
      const staged = files.find((f) => f && Buffer.isBuffer(f.buffer) && sanitizeUploadName(f.name, files.indexOf(f)) === templateIntent.templateFile)
        || files.find((f) => f && Buffer.isBuffer(f.buffer) && String(f.name || '').split(/[\\/]/).pop() === templateIntent.templateFile);
      let summary = null;
      try { summary = staged ? summarizeTemplate(staged.buffer) : null; } catch (_) { summary = null; }
      templateFill = {
        file: templateIntent.templateFile,
        format: templateIntent.outputFormat,
        summary: describeTemplateForPrompt(summary, templateIntent.templateFile),
        buffer: staged ? staged.buffer : null,
        contentFiles: templateIntent.contentFiles,
      };
      editContext.templateFill = templateFill;
      onEvent({ type: 'tool_call', tool: 'inspect_document', label: 'Leyendo la plantilla adjunta', preview: templateIntent.templateFile });
      onEvent({
        type: 'tool_result',
        tool: 'inspect_document',
        ok: Boolean(summary),
        label: 'Plantilla reconocida',
        preview: summary
          ? JSON.stringify({ template: templateIntent.templateFile, format: templateIntent.outputFormat, layouts: (summary.layouts || []).map((l) => l.name).slice(0, 20), sampleSlides: (summary.slides || []).length, masters: summary.masters })
          : JSON.stringify({ template: templateIntent.templateFile, format: templateIntent.outputFormat, note: 'inventario no disponible; el loop la inspecciona' }),
      });
    }
    // «agrégale más diseño / hazla más profesional» on an existing Office
    // file: the prompt switches to the DESIGN WORKFLOW (restyle the same
    // file, keep all content, <stem>-v2.<ext>) and the theme tokens are
    // saved next to sira_design.py. Computed here, not passed through
    // executeAgentRunnerTurn, so every entry point (chat, queue, doc route,
    // agent task) gets it.
    // The file it restyles: the last edited version first, else the upload.
    const designSource = [...priorNames, ...names].find((n) => OFFICE_FILE_RE.test(String(n))) || null;
    const designTarget = resolveDesignTarget(task, { priorArtifactFormat: designSource });
    const designUpgrade = !verifying && !creatingNewFile && !templateFill
      && Boolean(designSource)
      && isDesignUpgradeRequest(task, { officeTarget: designTarget });
    editContext.wordRedesign = designUpgrade && designTarget === 'docx';
    const designTheme = designUpgrade ? designThemeForTask(task) : null;
    if (designTheme) {
      try {
        await toolSandbox.writeFile('tmp/sira_theme.json', JSON.stringify(designTheme, null, 2));
        // Other themes, so a second «más diseño» on a redesigned file looks
        // different instead of producing an identical -v3.
        const { alternateThemes } = require('./design-theme');
        await toolSandbox.writeFile('tmp/sira_theme_alternates.json', JSON.stringify(alternateThemes(designTheme.id)));
      } catch (_) { /* tokens also ride in the prompt */ }
    }
    // Capability acquisition (sandbox-packages/policy.js): the operator's
    // allowlist decides what the agent may install into its own sandbox;
    // every gap and install reaches the timeline and the capability ledger.
    // The tool list is the process-level snapshot (TOOL_DEFINITIONS): the
    // prompt and the executor follow it, so the three can never disagree.
    const livePolicy = sandboxPackages.resolvePolicy();
    const installerOffered = livePolicy.enabled
      && TOOL_DEFINITIONS.some((d) => d && d.function && d.function.name === 'install_sandbox_package');
    const packagePolicy = installerOffered ? livePolicy : { ...livePolicy, enabled: false };
    // Names outside the curated list are vetted (sandbox-packages/vetting.js)
    // only when the offered install tool told the model so: same snapshot.
    const packageVetter = packagePolicy.enabled && packagePolicy.vetting
      && TOOL_DEFINITIONS.includes(VETTED_INSTALL_TOOL_DEFINITION)
      ? require('./sandbox-packages/vetting').sharedVetter()
      : null;
    // A retry or a later step cannot re-attach facts after the user cleared
    // memory. The provider-only block never enters the persisted transcript.
    const getTurnNotes = () => memoryLease.current() ? f8.memoryBlock : '';
    const palettes = await require('../media/picture-colors').measured(Object.values(pictures));
    const baseSystem = buildAgentRunnerPrompt({
      fileNames: names,
      colours: Object.fromEntries(Object.keys(pictures).map((name, index) => [name, palettes[index]])),
      priorArtifactNames: priorNames,
      creatingNewFile,
      designUpgrade,
      designTheme,
      templateFill: templateFill ? { file: templateFill.file, format: templateFill.format, summary: templateFill.summary } : null,
      packageInstaller: { enabled: packagePolicy.enabled, vetting: Boolean(packageVetter) },
    });
    const onCapabilityGap = (gap) => {
      const label = gap.allowed
        ? `Falta la librería «${gap.package || gap.name}»: está aprobada, el agente puede instalarla`
        : `Falta «${gap.package || gap.name}»: no está en la lista aprobada; se avisó al administrador`;
      try { onEvent({ type: 'stage', step: 'capability_gap', tool: 'agent_runner', label, preview: String(gap.name || '').slice(0, 80) }); } catch (_) { /* trace only */ }
      void capabilityLedger.recordCapabilityGap({
        userId, chatId, kind: gap.kind, name: gap.name, package: gap.package, allowed: gap.allowed, tool: gap.tool, source: 'agent-runner',
      });
    };
    const onCapabilityInstall = (info) => {
      const names = (Array.isArray(info.installed) ? info.installed : []).map((i) => i && i.name).filter(Boolean);
      const requested = Array.isArray(info.requested) ? info.requested : [];
      const label = info.ok
        ? `Librería instalada en el sandbox: ${(names.length ? names : requested).join(', ')}`
        : `No se pudo instalar ${requested.join(', ')} (${info.code || 'error'})`;
      try { onEvent({ type: 'stage', step: 'capability_install', tool: 'agent_runner', label }); } catch (_) { /* trace only */ }
      void capabilityLedger.recordCapabilityInstall({
        userId, chatId, requested, installed: info.installed, bytes: info.bytes, durationMs: info.durationMs, driver: info.driver, code: info.code,
      });
    };
    const system = systemAppend
      ? `${baseSystem}\n\n${String(systemAppend).trim()}`
      : baseSystem;
    const messages = [
      { role: 'system', content: system },
      ...[conversationContextMessage(standaloneDocument ? null : conversationContext)].filter(Boolean),
      { role: 'user', content: modelInstruction },
    ];

    let lastVerify = null;
    const verifies = [];
    // One vision ladder per turn: verify_visual's reviewer and describe_image
    // share it, so a text-only loop model (DeepSeek V4) never receives pixels.
    const visionFailover = (info) => { try { onEvent({ type: 'vision_failover', ...info }); } catch (_) { /* trace only */ } };
    const visionLadder = visionClient || buildVisionLadderClient({ pickedModel: model, onFailover: visionFailover });
    const executors = {
      ...makeToolExecutors(toolSandbox, {
        office: {
          onFailure: reportOfficeFailure,
          visionVerifier: buildVisionVerifier({
            pickedModel: model,
            client: visionLadder,
            onFailover: visionFailover,
          }),
          attachImages: loopSeesImages(),
          // Stage v2 thumbnails (render / verify) for the timeline.
          thumbs: agentThumbsEnabled(),
          onVerify: (v) => { lastVerify = v; verifies.push(v); recordVerify(v); },
        },
        // Only the authenticated runner context may determine search ownership.
        web: { userId, ...(noWeb ? { enabled: false } : {}) },
        // The user's words pick the deck theme when the model passes none.
        deck: { prompt: task },
        capability: { policy: packagePolicy, onGap: onCapabilityGap, onInstall: onCapabilityInstall, vetter: packageVetter },
      }),
      ...f8.executors,
    };
    const loopMaxTokens = documentTurnMaxTokens(names, process.env, {
      creatingNewFile: creatingNewFile && creationBudgetEligible,
    });

    // The critic has a separate permission set. Do not enter direct edit or
    // no-output retry paths, attach personal memories or deliver its report.
    if (verifying) {
      const uploads = names.map(name => 'uploads/' + name);
      const verification = require('./orchestrator/verification').createVerification({ uploads, targets: reviewTargets });
      const result = await runAgentLoop({
        client: llm, model: resolvedModel, modelLabel,
        subagentType: 'review', verification, tools: turnTools, executors,
        messages: [
          { role: 'system', content: [systemAppend, 'Staged files: ' + JSON.stringify(uploads),
            'Deliveries to inspect: ' + JSON.stringify(reviewTargets)].join('\n') },
          { role: 'user', content: modelInstruction },
        ],
        maxIterations, maxTokens: loopMaxTokens, tokenBudget, repairMaxAttempts, sharedToolLimits,
        creditCeiling, startedAtMs, turnDeadlineMs, toolTimeoutOverrides, errorBudgetMax, toolCircuitThreshold,
        signal: abortScope.signal,
        onEvent(event) {
          // A model verdict is only shown after checking the inspection record.
          const stage = verification.progress(event);
          if (stage) onEvent(stage);
        },
      }, cancellation);
      throwIfAborted(abortScope.signal);
      if (sandboxPreparationError) throw sandboxPreparationError;
      const review = result.stoppedReason === 'final' ? verification.summary(result) : { finalText: '' };
      const steps = result.steps.map(({ iteration, tool, ok, durationMs }) => ({ iteration, tool, ok, durationMs }));
      return { ...result, ...review, steps, outputs: [], driver: sandbox.driver, model: resolvedModel };
    }

    // Deterministic fast-paths are allowed ONLY for exact edits on an
    // EXISTING pptx (paint a color, append a thanks slide). Creating a NEW
    // deck must ALWAYS go through the LLM loop so the slide copy answers the
    // user's actual topic — a "crea una ppt + color" stub with filler bullets
    // is exactly the quality failure Phase 1 removes.
    const color = asksSeveralColours(task) ? null : inferColorFromText(task);
    const decks = names.filter((n) => /\.pptx$/i.test(n));
    const [pptxUpload] = decks;
    // «las dos en rosado»: each of them. With a Word among them, the loop does it.
    const asked = conversationContext?.asks === 'change' ? conversationContext.documents || [] : [];
    const recoloured = asked.length > 1 ? decks : decks.slice(0, 1);
    let fastPathUsed = false;
    let fastPathTool = color ? 'set_slide_background' : 'execute_python';
    // Slides a color request names («solo en la 2», «la última»): null = the
    // whole deck. One named slide scopes the repaint fast path; several or
    // an unresolved one go to the loop (office_edit set_slide_background{slides}).
    const slideScope = extractSlideScope(task);
    const scopedOne = slideScope && !slideScope.unresolved && slideScope.numbers.length === 1 ? slideScope.numbers[0] : null;
    const scopeBlocksFastPath = Boolean(slideScope) && scopedOne === null;
    // A deck this platform designed: a whole-deck color follow-up («ahora en
    // azul», «ponlas todas rosadas») restyles the whole design with that
    // color locked instead of repainting backgrounds over every text run.
    // Never on a deck built from the user's template (its format is theirs)
    // and never when the request names specific slides.
    let siraDeck = Boolean(pptxUpload) && !isCreateRequest && !templateFill && asked.every(({ format }) => format === 'pptx');
    for (const name of recoloured) siraDeck = siraDeck && await isSiraDesignedDeck(sandbox, `uploads/${name}`);
    // «en rosado y agrega una lámina de costos» is more than a colour.
    const { looks: onlyLooks, recolours } = readDocumentRequest(task);
    if (color && pptxUpload && siraDeck && !isCreateRequest && !designUpgrade && !templateFill && !slideScope && onlyLooks && recolours && isDeckColorRestyleRequest(task)) {
      let restyled = true;
      for (const name of recoloured) {
        restyled = restyled && (await restyleSiraDeckWithColor({
          sandbox: toolSandbox, executors, source: `uploads/${name}`, colorHex: color, onEvent,
        })).ok;
      }
      if (restyled) {
        fastPathUsed = true;
        fastPathTool = 'execute_python';
      }
    }
    // A redesign that mentions a color («rediséñala con fondo azul») is not a
    // plain repaint: the loop restyles the whole deck with that color.
    // «pon el fondo azul SOLO en la 2»: one named slide takes the fast path
    // scoped to it; several slides or «la última» go to the loop (office_edit
    // set_slide_background{slides}) — never a whole-deck repaint.
    if (!fastPathUsed && asked.length < 2 && color && pptxUpload && !isCreateRequest && !designUpgrade && !templateFill && !scopeBlocksFastPath && recolours && isSlideBackgroundColorRequest(task)) {
      onEvent({ type: 'tool_call', tool: 'set_slide_background', label: 'Ejecutando código', preview: scopedOne ? `${color} · lámina ${scopedOne}` : color });
      const painted = await executors.set_slide_background({ path: `uploads/${pptxUpload}`, color: `#${color}`, ...(scopedOne ? { slide_number: scopedOne } : {}) });
      onEvent({
        type: 'tool_result',
        tool: 'set_slide_background',
        ok: !String(painted).startsWith('ERROR:'),
        preview: painted,
        label: 'Verificando resultado',
      });
      fastPathUsed = !String(painted).startsWith('ERROR:');
    } else if (
      !fastPathUsed
      && asked.length < 2
      && pptxUpload
      && !designUpgrade
      && !templateFill
      && asksOnlyForThanksSlide(task)
    ) {
      onEvent({ type: 'tool_call', tool: 'execute_python', label: 'Ejecutando código', preview: siraDeck ? 'add_slide Gracias' : 'append_text_slide Gracias' });
      try {
        const srcBuf = await sandbox.readFile(`uploads/${pptxUpload}`);
        let added;
        let outName;
        if (siraDeck) {
          // The closing slide of the deck's own design (dark band, centred
          // title, renumbered footers), not a clone of the last slide.
          const { appendDesignedSlide, nextVersionName } = require('./deck-append');
          added = await appendDesignedSlide({
            PptxGenJS: require('pptxgenjs'), buffer: srcBuf, item: { title: 'Gracias', bullets: [], layout: 'closing' },
          });
          outName = nextVersionName(pptxUpload);
        } else {
          const { appendTextSlide } = require('./office-helpers');
          added = appendTextSlide({ buffer: srcBuf, title: 'Gracias' });
          outName = 'deck-gracias.pptx';
        }
        await sandbox.writeFile(`outputs/${outName}`, added.buffer);
        onEvent({
          type: 'tool_result',
          tool: 'execute_python',
          ok: true,
          preview: JSON.stringify({ ok: true, path: `/workspace/outputs/${outName}`, slide: added.slideNumber }),
          label: 'Verificando resultado',
        });
        fastPathUsed = true;
        fastPathTool = 'execute_python';
      } catch (err) {
        onEvent({
          type: 'tool_result',
          tool: 'execute_python',
          ok: false,
          preview: err?.message || String(err),
          label: 'Reintentando',
        });
      }
    }

    let outputs = await collectTurnOutputs();
    if (fastPathUsed && outputs.filter((o) => o.valid !== false).length > 0 && !rejectedPptxOutputs(outputs).length) {
      const previewTarget = outputs.find((o) => o.valid !== false);
      onEvent({ type: 'tool_call', tool: 'render_preview', label: 'Verificando resultado', preview: previewTarget.name });
      const preview = await executors.render_preview({ path: `outputs/${previewTarget.name}` });
      const rendered = previewRendered(preview);
      onEvent({
        type: 'tool_result',
        tool: 'render_preview',
        ok: rendered,
        preview,
        label: 'Verificando resultado',
      });
      const fastPathSteps = [
        { tool: fastPathTool, ok: true },
        { tool: 'render_preview', ok: rendered },
      ];
      if (!rendered) {
        reportOfficeFailure({
          tool: 'render_preview', code: 'preview_failed', fatal: true,
          error: 'La presentación se editó, pero no se pudo renderizar para verificarla.',
        });
        onEvent({ type: 'output_invalid', name: previewTarget.name, reason: 'preview_failed' });
        onEvent({ type: 'outputs', count: 0, names: [], label: 'Sin verificación visual' });
        return {
          finalText: 'No pude verificar visualmente la presentación editada. No entregué el archivo sin comprobar.',
          outputs: [],
          driver: sandbox.driver,
          model: resolvedModel,
          iterations: 0,
          steps: fastPathSteps,
          stoppedReason: 'verification_failed',
        };
      }
      const namesOut = outputs.map((o) => o.name).join(', ');
      const summary = color
        ? `Listo. Generé ${namesOut} con el color pedido (#${color}).`
        : `Listo. Generé ${namesOut}.`;
      onEvent({ type: 'outputs', count: outputs.length, names: outputs.map((o) => o.name), label: 'Listo' });
      return {
        finalText: summary,
        outputs,
        driver: sandbox.driver,
        model: resolvedModel,
        iterations: 0,
        steps: fastPathSteps,
        stoppedReason: 'fast_path',
      };
    }

    if (!llm) llm = createRunnerLlmClient({ pickedModel });

    // ── F7 (multimodal) hook ─────────────────────────────────────────────
    // Vision / voice / bounded computer-use extras. Kill switches:
    // SIRAGPT_AGENT_VISION / _VOICE / _COMPUTER (default ON in production,
    // OFF under NODE_ENV=test). Image attachments become real vision
    // content blocks on the FIRST LLM call; tool-produced images are
    // attached by the loop's own F7 hook. Fail-open: a broken multimodal
    // module never blocks the core loop. When a prepareF8Extras sibling
    // lands (memory/skills/MCP), merge its arrays the same way.
    try {
      const { prepareF7Extras } = require('./multimodal');
      f7 = prepareF7Extras({
        files,
        allowComputer: !noWeb,
        sandbox: toolSandbox,
        // describe_image looks at pixels: it rides the vision ladder (the
        // façade picks the model per call), never the loop's text model.
        // Without a ladder the tool is not offered (multimodal/index.js).
        client: visionLadder,
        model: null,
        openaiClient,
        synthesize,
        computerDriver,
        // transcribe_audio hands a long workspace recording to the durable
        // media queue, delivered in this chat (contract C7); a staged
        // attachment keeps its own File and job.
        owner: userId && chatId ? { userId, chatId, staged: stagedUploads } : null,
      });
      f7.applyToMessages(messages);
    } catch (_) { f7 = null; }
    const extraDefs = [
      ...(f8.toolDefinitions || []),
      ...((f7 && f7.toolDefinitions) || []),
    ];
    const loopTools = extraDefs.length
      ? [...turnTools, ...extraDefs]
      : turnTools;
    const loopExecutors = {
      ...executors,
      ...((f7 && f7.executors) || {}),
    };
    // ── end F7 hook ──────────────────────────────────────────────────────

    const turnUserMessages = messages.filter((message) => message.role === 'user');
    const turnMeter = createTurnMeter(tokenBudget, creditCeiling);
    // All model passes, including no-output repairs, share one deadline,
    // error allowance and tool failure history.
    const turnWallMs = documentTurnWallMs(process.env, { creatingNewFile });
    const executionLimits = createExecutionLimits({
      turnWallMs, startedAtMs, turnDeadlineMs, toolTimeoutOverrides, errorBudgetMax, toolCircuitThreshold, sharedToolLimits,
    });
    // A step limit is terminal. Release deferred progress without collecting,
    // publishing, or retrying the files left in the sandbox.
    const stopBeforeCollection = (result) => {
      if (result.stoppedReason === 'max_iterations') {
        const pending = assessDelivery(result).verificationNeeded || requestsSavExcelDelivery(task);
        pairFinalEvents.release({ ok: false, result, deliveryBlocked: true });
        throwIfAborted(abortScope.signal);
        if (pending) onEvent({ type: 'outputs', count: 0, names: [], label: 'Sin verificar' });
        throwIfAborted(abortScope.signal);
      }
      return { ...result, outputs: [], driver: sandbox.driver, model: resolvedModel };
    };
    let result = await runAgentLoop({
      turnMeter, executionLimits, repairMaxAttempts, getTurnNotes,
      client: llm,
      model: resolvedModel,
      modelLabel,
      messages,
      tools: loopTools,
      executors: loopExecutors,
      maxIterations,
      onEvent,
      signal: abortScope.signal,
      maxTokens: loopMaxTokens,
      turnWallMs: documentTurnWallMs(process.env, { creatingNewFile }),
      turnUserMessages,
    }, cancellation);
    throwIfAborted(abortScope.signal);
    if (result.stoppedReason === 'E_PROVIDER' || Object.hasOwn(TERMINAL_TOOL_FAILURES, result.stoppedReason)) {
      return stopBeforeCollection(result);
    }
    outputs = await collectTurnOutputs();

    let outputAttempt = 1;
    while (
      requireFileOutput
      && !abortScope.signal.aborted
      // Out of credits (OpenRouter/Anthropic 402): another loop pass costs
      // latency and cannot succeed — stop retrying and surface the reason.
      && result.stoppedReason !== 'llm_402'
      && !noChangesNeeded(result.steps)
      && (outputs.filter((o) => o.valid !== false).length === 0 || rejectedPptxOutputs(outputs, result.steps).length > 0)
      && outputAttempt < MAX_OUTPUT_RETRIES
    ) {
      outputAttempt += 1;
      onEvent({
        type: 'retry',
        reason: 'no_valid_output',
        attempt: outputAttempt,
        label: 'Reintentando',
      });
      const lineageRejects = outputs.filter((o) => o.valid === false && o.validation && o.validation.reason === 'template_not_followed');
      const designFeedback = pptxRepairFeedback(outputs, result.steps);
      messages.push({
        role: 'user',
        content: lineageRejects.length
          ? `Your output ${lineageRejects.map((o) => o.name).join(', ')} was REJECTED (attempt ${outputAttempt}/${MAX_OUTPUT_RETRIES}): it does not descend from the user's template uploads/${editContext.templateFill.file} — ${lineageRejects.flatMap((o) => (o.validation.details || [])).slice(0, 4).join('; ')}. `
            + `Build it ON the template: ${String(editContext.templateFill.format) === 'pptx' ? 'create_presentation with template="uploads/' + editContext.templateFill.file + '" and the full outline (or python-pptx Presentation(\'uploads/' + editContext.templateFill.file + '\') using ITS slide_layouts, removing its sample slides)' : 'python-docx Document(\'uploads/' + editContext.templateFill.file + '\') writing the content with ITS styles'}, `
            + 'save under /workspace/outputs/ and verify. Never start from scratch or restyle with a SiraGPT theme. If this is the last attempt and it still fails, report the error honestly.'
          : designFeedback
          ? designFeedback + `Attempt ${outputAttempt}/${MAX_OUTPUT_RETRIES}. If it still fails, report the error honestly.`
          : `You have NOT produced a valid deliverable in /workspace/outputs (attempt ${outputAttempt}/${MAX_OUTPUT_RETRIES}). `
          + 'Use execute_python (python-pptx / python-docx / openpyxl / zipfile / tmp/office_helpers.py) to CREATE or EDIT the file, '
          + 'save it under /workspace/outputs/, then call render_preview and inspect the result. Do this now. '
          + 'If this is the last attempt and it still fails, report the error honestly.',
      });
      result = await runAgentLoop({
        turnMeter, executionLimits, repairMaxAttempts, getTurnNotes,
        client: llm,
        model: resolvedModel,
        modelLabel,
        messages,
        tools: loopTools,
        executors: loopExecutors,
        maxIterations: Math.min(maxIterations, 8),
        onEvent,
        signal: abortScope.signal,
        maxTokens: loopMaxTokens,
        turnWallMs: documentTurnWallMs(process.env, { creatingNewFile }),
        turnUserMessages,
      }, cancellation);
      throwIfAborted(abortScope.signal);
      if (result.stoppedReason === 'E_PROVIDER' || Object.hasOwn(TERMINAL_TOOL_FAILURES, result.stoppedReason)) {
        return stopBeforeCollection(result);
      }
      outputs = await collectTurnOutputs();
    }
    outputs = dropIntermediateOutputs(outputs, result && result.steps);
    if (rejectedPptxOutputs(outputs).length && result.stoppedReason === 'final') {
      const hasOtherOutput = outputs.some((output) => output.valid !== false);
      result = {
        ...result,
        ...(!hasOtherOutput ? { stoppedReason: 'verification_failed' } : {}),
        finalText: 'No pude entregar la presentación: sigue teniendo errores de legibilidad o de estructura detectados al comprobar el archivo.'
          + (hasOtherOutput ? ' Los demás archivos válidos se conservan.' : ' No entregué el archivo sin corregir.'),
      };
    }

    // Compare the exact output bytes before persistence or file_artifact SSE.
    // A readable SAV plus an OOXML workbook is insufficient for an explicit
    // 20 × 20 request unless all 400 values and 20 SAV labels agree.
    const pairGate = await applySavXlsxDeliveryGate({ instruction: task, sources: files, outputs, result, sandbox });
    throwIfAborted(abortScope.signal);
    result = pairGate.result;
    outputs = pairGate.outputs;
    if (pairGate.active && !pairGate.ok && result.stoppedReason === 'verification_failed') {
      onEvent({ type: 'output_invalid', name: 'SAV/Excel', reason: 'sav_xlsx_matrix_invalid' });
    }

    // An edit that ends with its visual verification failed reaches the user
    // unverified: surface it to the admin turn-failure tracker.
    try {
      const verifyFailure = verificationFailureFromSteps(result && result.steps);
      if (verifyFailure) reportOfficeFailure(verifyFailure);
    } catch (_) { /* reporting never breaks a turn */ }
    // F.2 metrics + one [office-edit] line per document turn.
    recordOfficeTurn({ steps: result && result.steps, stoppedReason: result && result.stoppedReason, verifies, chatId });
    if (result && result.stoppedReason === 'final') {
      result = { ...result, finalText: withVisionHonesty(result.finalText, lastVerify) };
    }
    const delivery = assessDelivery(result);
    pairFinalEvents.release({ ok: pairGate.ok, result, deliveryBlocked: delivery.blocked });
    const deliverableOutputs = delivery.blocked
      ? outputs.map((output) => output.valid === false ? output : {
        ...output,
        valid: false,
        validation: { ...output.validation, passed: false,
          reason: delivery.verificationNeeded ? 'verification_incomplete' : 'turn_incomplete' },
      })
      : outputs;
    const validDeliverables = deliverableOutputs.filter((output) => output.valid !== false);
    onEvent({
      type: 'outputs',
      count: validDeliverables.length,
      names: validDeliverables.map((output) => output.name),
      label: delivery.verificationNeeded || (pairGate.active && !pairGate.ok)
        ? 'Sin verificar' : delivery.blocked || rejectedPptxOutputs(outputs).length ? 'Incompleto' : 'Listo',
    });
    // ── F8 hook: persist ONE short episodic note (opt-in, size-capped) so a
    // follow-up in a NEW conversation for the same user can recall this turn.
    try {
      await require('./memory').persistEpisode({
        userId,
        chatId,
        instruction: task,
        summary: delivery.blocked ? 'El trabajo no terminó o no se verificó; no se entregó.' : result.finalText,
        outputNames: deliverableOutputs.filter((o) => o.valid !== false).map((o) => o.name),
        store: memoryStore,
        persist: persistMemory && !standaloneDocument && memoryLease.current(),
      });
    } catch (_) { /* memory is best-effort */ }
    return { ...result, outputs: deliverableOutputs, driver: sandbox.driver, model: resolvedModel };
  } catch (err) {
    if (abortScope.signal.aborted) {
      const failure = cancellation.stop(abortScope.signal);
      try { onEvent({ type: 'cancelled', label: 'Cancelado', reportedUsage: failure.usage }); } catch (_) { /* trace only */ }
      throw failure;
    }
    throw err;
  } finally {
    memoryLease.close();
    // F7: release the computer-use driver (if one was materialised).
    try { if (f7) await f7.cleanup(); } catch (_) { /* best effort */ }
    // Cancel path included: destroy() removes the docker container / kills
    // the local process group, so a Stop never leaks a sandbox process.
    try { if (sandbox) await sandbox.destroy(); } finally { abortScope.cleanup(); }
  }
}

/**
 * Chat entry: load prior artifacts, run the loop, persist outputs as
 * download cards. Used by agentic-chat-stream as the generic preloop.
 */
async function runAgentRunnerForChat(params = {}) {
  if (params.onEvent) params = { ...params, onEvent: progressObserver(params.onEvent) };
  // Keep the erasure boundary open from before the first read until the
  // receipt exists. Re-opening it after persistence could revive a turn
  // that the user erased while storage was still writing.
  const lease = require('../memory/erasure').begin(params.userId);
  try {
    let prepared;
    try { prepared = await prepareTurnSources(params, loadFilesByIds); }
    catch (error) { return inputFailure(error, params.onEvent); }
    return await deliverChatTurn(prepared, lease);
  } finally { lease.close(); }
}

// Apply the same contract to the chat, queue and orchestration before a
// single download card, storage record or memory note can be created.
function prepareDelivery({ instruction, sourceFiles = [], conversationContext = null, run, completion, onEvent }) {
  const outputs = (run.outputs || []).filter(o => o && o.valid !== false && Buffer.isBuffer(o.buffer) && o.buffer.length);
  if (!outputs.length || requestsSavExcelDelivery(instruction)) return { outputs };
  const { asks = null, documents = [] } = conversationContext || {};
  const sources = asks === 'change' && documents.length ? documents : sourceFiles;
  const sourceFormats = new Set(sources.filter(file => /\.(?:docx|xlsx|pptx)$/i.test(file.name)).map(file => officeFamily(file.name)));
  const creates = asks ? asks === 'new' : isCreateDocumentRequest(instruction, [...sourceFormats]);
  const editing = sourceFormats.size > 0 && (asks === 'change' || SOURCE_COPY_RE.test(instruction) ||
    (!creates && (FOLLOWUP_EDIT_VERB_RE.test(normalizeIntentText(instruction))
      || STYLE_EDIT_RE.test(instruction) || isDesignUpgradeRequest(instruction) || isScopedSlideMutation(instruction))));
  const selection = selectOfficeDelivery({
    instruction, sourceFiles, outputs, nodes: run.nodes,
    editFormat: editing && sourceFormats.size === 1 ? [...sourceFormats][0] : null,
    createFormat: !sourceFiles.length && isCreateDocumentRequest(instruction) ? requestedOfficeFormat(instruction) : null,
  });
  if (!selection.error) return selection;
  const summary = selection.error;
  const stoppedReason = 'requested_artifact_missing';
  onEvent({ type: 'output_invalid', reason: stoppedReason, message: summary });
  completion.settle({ complete: false, artifacts: [], summary });
  return { failure: {
    ok: false, skipped: false, summary, stoppedReason, errorMessage: summary, artifacts: [],
    steps: run.steps || [], iterations: run.iterations, driver: run.driver,
    tokensUsed: run.tokensUsed, estimatedResponses: run.estimatedResponses,
    ...(run.orchestrated ? { orchestrated: true, runId: run.runId, nodes: run.nodes } : {}),
  } };
}

/** The notes of how the person likes documents of this kind, for a new one, and what this request adds to them. */
function documentStyle({ prisma, userId, sourceFiles = [], conversationContext, asked, learns }) {
  const styles = require('../style-notes');
  const formats = sourceFiles.map((file) => officeFamily(file?.name)).filter(Boolean);
  const { asks = null } = conversationContext || {};
  const creates = asks ? asks === 'new' : !formats.length || isCreateDocumentRequest(asked, formats);
  const kind = styles.KIND_OF[(creates && requestedCreateFormat(asked)) || formats[0]];
  return {
    style: creates ? styles.styleNote(userId, kind) : '',
    noted: learns ? styles.learn({ prisma, userId, kind, asked, goesOn: !creates }) : null,
  };
}

async function deliverChatTurn({
  prisma,
  userId,
  chatId,
  sourceFiles,
  priorArtifactId,
  instruction,
  routingPrompt,
  disableWebSearch,
  standaloneDocument = false,
  conversationContext,
  model,
  pickedModel = null,
  client,
  signal,
  onEvent = () => {},
  driver,
  maxIterations,
  tokenBudget, repairMaxAttempts,
  creditCeiling, startedAtMs, turnDeadlineMs, toolTimeoutOverrides, errorBudgetMax, toolCircuitThreshold,
  saveArtifact,
  memoryStore = null,
  persistMemory = true,
  // Agent Skills picked in the composer («+ → Skills») — names only.
  skills = [],
}, lease) {
  const requestedPair = requestsSavExcelDelivery(instruction);
  const { withholdCompletion, persistenceOutcome, rememberDelivery } = require('./delivery-confirmation');
  const completion = withholdCompletion(onEvent);
  const runnerEvent = completion.observe;
  const { style, noted } = documentStyle({ prisma, userId, sourceFiles, conversationContext, asked: routingPrompt || instruction, learns: persistMemory });
  const run = await runAgentRunner({
    files: sourceFiles,
    instruction,
    routingPrompt,
    disableWebSearch,
    standaloneDocument,
    conversationContext,
    model,
    pickedModel,
    client,
    onEvent: runnerEvent,
    // The lower-level runner only knows the sandbox output names.
    memoryStore, persistMemory: false,
    driver,
    maxIterations,
    tokenBudget, repairMaxAttempts,
    creditCeiling, startedAtMs, turnDeadlineMs, toolTimeoutOverrides, errorBudgetMax, toolCircuitThreshold,
    signal,
    chatId,
    userId,
    // F8: prisma feeds the per-user MCP loader (mcp_servers rows); the
    // injectables default to the real stores when absent.
    prisma,
    // Picked skills ride the runner's system prompt for this turn.
    systemAppend: [require('../chat-skills').selectedSkillsSuffix({ userId, names: skills }), style].filter(Boolean).join('\n\n'),
  });
  // A structurally readable OOXML file is not a verified deliverable when the
  // loop exhausted or could not run its verification gate. Never publish a
  // download card or report success for it, including on iteration limits.
  throwIfAborted(signal);
  const delivery = assessDelivery(run);
  const selection = delivery.blocked ? { outputs: [] }
    : prepareDelivery({ instruction: routingPrompt || instruction, sourceFiles, conversationContext, run, completion, onEvent });
  if (selection.failure) return selection.failure;
  const valid = selection.outputs;
  const persisted = await persistOutputs({
    outputs: valid,
    userId,
    chatId,
    prisma,
    onEvent,
    saveArtifact,
    atomicSavXlsxPair: requestedPair,
    signal,
  });
  throwIfAborted(signal);
  const artifacts = persisted.filter((artifact) => artifact?.id && artifact?.downloadUrl && !artifact.error);
  // A missing format is an incomplete *partial* delivery. With no delivered
  // files, preserve the loop's real failure (provider, quota, timeout, etc.).
  const missingFormats = artifacts.length ? missingRequestedSavExcel(instruction, artifacts) : [];
  const saved = persistenceOutcome(valid.length, artifacts);
  const rejectedEdit = !valid.length && (run.outputs || []).some((output) => output.validation?.passed === false);
  const summary = Object.hasOwn(TERMINAL_TOOL_FAILURES, run.stoppedReason)
    ? TERMINAL_TOOL_FAILURES[run.stoppedReason]
    : delivery.verificationNeeded
    ? 'No pude verificar los archivos generados. No entregué un resultado sin comprobar; vuelve a intentarlo.'
    : delivery.blocked
      ? 'No pude completar los archivos solicitados. No entregué un resultado parcial; vuelve a intentarlo.'
    : missingFormats.length
    ? `No pude completar los dos archivos solicitados: falta ${missingFormats.join(' y ')}. ${artifacts.length ? `Solo entregué ${artifacts.map((artifact) => artifact.filename).join(', ')}.` : 'No entregué archivos.'} Inténtalo de nuevo; no asumiré que el archivo faltante existe.`
    : saved.summary ? saved.summary
    : rejectedEdit ? 'No pude verificar el cambio solicitado en el documento original. No entregué una copia sin cambios ni una edición incorrecta.'
    : requestedPair && artifacts.length ? completedSavExcelSummary(artifacts, run.savXlsxVerification)
    : artifacts.length ? ((!selection.filtered && String(run.finalText || '').trim()) || `Listo. Generé ${artifacts.map((a) => a.filename).join(', ')}.`)
      : run.stoppedReason === 'edit_not_applied' ? String(run.finalText || 'No se aplicó la edición.')
        : 'No pude producir un archivo verificado. No entregué un resultado sin comprobar.';
  const complete = !delivery.blocked && artifacts.length > 0 && !missingFormats.length && !saved.partial;
  if (run.stoppedReason === 'final' && (complete || saved.partial)) {
    await rememberDelivery(lease, { userId, chatId, instruction, summary, memoryStore, persistMemory, standaloneDocument, artifacts });
  }
  throwIfAborted(signal);
  completion.settle({ complete, artifacts, summary });
  // A loop that "finished" without a deliverable is a no_output failure for
  // the caller — 'final'/'fast_path' only describe HOW the loop stopped.
  let failReason = saved.failed ? 'artifact_persistence_failed' : run.stoppedReason || 'no_output';
  if (failReason === 'final' || failReason === 'fast_path') failReason = 'no_output';
  return {
    ok: complete,
    ...(saved.partial ? { partial: true } : {}),
    summary,
    artifacts,
    styleNoted: complete ? await require('../../utils/within').within(2000, noted) : null,
    steps: run.steps || [],
    iterations: run.iterations,
    driver: run.driver,
    stoppedReason: delivery.blocked ? run.stoppedReason
      : missingFormats.length ? 'requested_artifact_missing'
        : saved.partial ? 'artifact_persistence_partial' : artifacts.length ? 'agent_runner' : failReason,
    // The delivery gate can block a turn for being incomplete, but it must
    // not replace the provider's primary failure when no file was produced.
    errorMessage: !artifacts.length && run.errorMessage ? run.errorMessage
      : delivery.blocked || missingFormats.length || saved.summary ? summary
        : null,
    priorArtifactId,
  };
}

/**
 * Honest Spanish failure copy per skip/fail reason. Shown to the user when
 * the runner claimed the turn but could not deliver a verified file —
 * NEVER replaced by the generic 8-slide pipeline template.
 */
const AGENT_RUNNER_FAILURE_COPY = {
  no_llm: 'no hay un modelo de IA disponible para el agente (falta configurar o habilitar la clave del proveedor)',
  llm_402: 'el proveedor de IA rechazó la petición por falta de créditos (HTTP 402); recarga créditos del modelo y vuelve a intentarlo',
  artifact_persistence_failed: 'no se pudieron guardar los archivos descargables',
  artifact_persistence_partial: 'solo se guardaron algunos de los archivos solicitados',
  no_output: 'el agente terminó sin producir un archivo verificado',
  verification_failed: 'el agente no pudo verificar que el archivo quedara correcto',
  max_iterations: 'el agente agotó sus pasos sin producir un archivo verificado',
  turn_wall: 'el agente agotó el tiempo máximo del turno antes de terminar y verificar el archivo; si ya había generado uno, no se entregó sin verificar',
  wall_clock: 'el agente agotó el tiempo máximo del turno antes de terminar y verificar el archivo; si ya había generado uno, no se entregó sin verificar',
  subtask_no_progress: 'el agente encadenó tres pasos fallidos seguidos y se detuvo para no girar en vacío',
  // Transient infrastructure: the document sandbox was full / slow.
  sandbox_capacity: 'el entorno de documentos está ocupado; reintenta en un momento',
  sandbox_timeout: 'el entorno de documentos tardó demasiado en responder; reintenta en un momento',
  sandbox_unavailable: 'no se pudo iniciar el entorno de documentos; reintenta en un momento',
  sandbox_capabilities_mismatch: 'el entorno de documentos necesita actualizarse para ofrecer las capacidades de esta versión; contacta con soporte',
  // F4 — orchestrator-specific honest failures
  budget_exceeded: 'el agente superó el presupuesto de iteraciones/tokens asignado a la tarea y se detuvo para no seguir consumiendo recursos',
  plan_failed: 'el director del agente no pudo construir un plan válido para la tarea multi-paso',
  template_not_followed: 'el archivo generado no seguía la plantilla adjunta (tema, masters o layouts distintos) y no se entregó',
};

/** Transient sandbox failures get their own reason instead of `exception`. */
function sandboxFailureReason(err) {
  if (!err) return null;
  if (err.code === 'sandbox_capabilities_mismatch' || err.code === 'sandbox_unavailable') return err.code;
  if (err.code === 'remote_sandbox_timeout') return 'sandbox_timeout';
  if (err.category === 'capacity' || err.code === 'sandbox_at_capacity' || /sandbox service 429|at_capacity/i.test(String(err.message || ''))) {
    return 'sandbox_capacity';
  }
  if (/remote_sandbox_timeout/i.test(String(err.message || err.code || err.reason || ''))) return 'sandbox_timeout';
  return null;
}

/**
 * The loop's transparent provider copy (which model, which cause: sin saldo,
 * clave rechazada, no responde, límite por minuto…) when `detail` is that
 * Spanish copy — never a raw provider text, URL or key.
 */
function publicRunnerProviderDetail(detail) {
  const text = String(detail || '').replace(/\s+/g, ' ').trim();
  if (!text || text.length > 400) return null;
  if (/https?:|\bsk-|Bearer\s|openrouter|api[_ ]?key\b/i.test(text)) return null;
  if (!/[áéíóúñ¿¡]/i.test(text)) return null;
  return text;
}

function buildAgentRunnerFailureMessage(reason, detail) {
  const key = String(reason || 'no_output');
  // The code stays structured (stoppedReason / reason); the visible text is
  // the loop's exact cause, without an «E_PROVIDER:» prefix.
  if (Object.hasOwn(TERMINAL_TOOL_FAILURES, key)) return TERMINAL_TOOL_FAILURES[key];
  if (key === 'E_PROVIDER') return `No pude generar el documento. ${publicRunnerProviderDetail(detail) || RUNNER_PROVIDER_MESSAGE}`;
  const why = AGENT_RUNNER_FAILURE_COPY[key] || `el agente no pudo completar la tarea (${key})`;
  const extra = detail ? ` Detalle técnico: ${String(detail).slice(0, 300)}` : '';
  return `No pude generar el documento: ${why}. `
    + 'Para no entregarte contenido de relleno, NO voy a usar la plantilla genérica en su lugar. '
    + `Corrige la causa e inténtalo de nuevo.${extra ? `\n\n${extra.trim()}` : ''}`;
}

/**
 * Chat/queue entry that prefers a BullMQ job + Redis SSE fan-out and
 * falls back to the in-process loop when Redis is down or we are in tests.
 */
const documentTurnQueue = createDocumentTurnQueue();

function executeAgentRunnerTurn(params = {}) {
  // The caller's deadline includes time spent behind earlier document turns.
  params = { ...params, ...serializableOptions(params) };
  if (params.onEvent) params.onEvent = progressObserver(params.onEvent);
  return documentTurnQueue.run({
    startedAtMs: params.startedAtMs,
    turnDeadlineMs: params.turnDeadlineMs,
    userId: params.userId,
    chatId: params.chatId,
    signal: params.signal,
  }, () => executeAgentRunnerTurnUnlocked(params)).catch((error) => {
    if (error instanceof ExecutionLimit) {
      return { ...stopAtLimit(error.code, params.onEvent), ok: false, skipped: false, summary: '', artifacts: [] };
    }
    if (error?.code !== 'E_QUOTA' || error?.reason !== 'document_turn_queue_full') throw error;
    return {
      ok: false,
      skipped: false,
      summary: '',
      artifacts: [],
      steps: [],
      stoppedReason: 'E_QUOTA',
      errorMessage: error.message,
    };
  });
}

async function executeAgentRunnerTurnUnlocked(params = {}) {
  if (params.documentTurn?.kind === 'same') return deliverAgain({ ...params, documents: params.documentTurn.documents });
  // «crea un excelente que…» asks for «un excel». The model reads the person's
  // own words, and how a short request for a new file was understood.
  const instruction = meantWords(params.routingPrompt || params.instruction);
  const said = String(params.instruction || '');
  const meant = said.length <= 600 && isCreateDocumentRequest(instruction) ? meantWords(said) : said;
  params = { ...params, routingPrompt: instruction, instruction: meant === said ? params.instruction : `${said}\n\n(Probablemente quiso escribir: «${meant}»)` };
  // Without an LLM only the PAINT fast-path can deliver: a color plus a style
  // edit ("ponlas rosadas") or an attached/prior pptx to repaint. Creating a
  // NEW deck always requires the LLM (content must match the topic), so a
  // create-doc request with a dummy key is honestly skipped, never stubbed.
  const hasTurnFiles = (Array.isArray(params.fileIds) && params.fileIds.length > 0)
    || (Array.isArray(params.attachedFiles) && params.attachedFiles.length > 0);
  const colorFastPath = Boolean(inferColorFromText(instruction))
    && isSlideBackgroundColorRequest(instruction)
    && (STYLE_EDIT_RE.test(instruction) || hasTurnFiles);
  const titleFastPath = isScopedSlideMutation(instruction) || Boolean(parsePresentationTitleEdit(instruction));
  if (!titleFastPath && !colorFastPath && !canCallLlm(params) && !params.client) {
    if (params.pickedModel || explicitRunnerModel()) {
      logProviderFailure({ failureOrigin: 'preflight' });
    }
    return {
      ok: false,
      skipped: true,
      summary: '',
      artifacts: [],
      steps: [],
      stoppedReason: params.pickedModel || explicitRunnerModel() ? 'E_PROVIDER' : 'no_llm',
      errorMessage: params.pickedModel || explicitRunnerModel() ? RUNNER_PROVIDER_MESSAGE : null,
    };
  }
  // Resolve once before dispatch: queued workers and specialists see the same
  // owner-scoped source, even if the conversation advances later.
  params = { ...params, conversationContext: await readTurnContext(params) };
  // F4 — genuinely multi-step goals run the hierarchical orchestrator
  // (planner → specialized sub-agents, each a full AgentRunner loop) instead
  // of one single-runner call. Same outcome contract: verified artifacts or
  // an honest failure reason — NEVER the generic pipeline. Kill switch:
  // SIRAGPT_AGENT_ORCHESTRATOR (default ON in production, OFF under test).
  let orchestrator = null;
  try { orchestrator = require('./orchestrator'); } catch (_) { orchestrator = null; }
  if (
    orchestrator
    && orchestrator.orchestratorEnabled()
    && orchestrator.shouldOrchestrate(instruction, {
      files: params.attachedFiles,
      fileIds: params.fileIds,
    })
  ) {
    try {
      return await orchestrator.runOrchestratorForChat(params);
    } catch (err) {
      // User cancellation is not a runner failure — let the caller unwind.
      if (params.signal?.aborted || err?.name === 'AbortError') throw err;
      const reason = err?.code === 'E_PROVIDER' ? 'E_PROVIDER' : isLlmCreditError(err) ? 'llm_402' : sandboxFailureReason(err) || 'exception';
      if (reason === 'E_PROVIDER') logProviderFailure(err);
      try { console.warn('[agent-runner] orchestrated turn failed:', reason, err && err.message); } catch (_) { /* ignore */ }
      return {
        ok: false,
        skipped: false,
        orchestrated: true,
        summary: '',
        artifacts: [],
        steps: [],
        stoppedReason: reason,
        errorMessage: err?.message || String(err),
      };
    }
  }
  if (isAsyncEnabled() && !params.forceSync && !params.client && params.userId) {
    let connection;
    try {
      connection = params.redis || require('../agents/agent-task-queue').createRedisConnection({
        label: 'agent-runner-pub', enableOfflineQueue: false,
        maxRetriesPerRequest: 1, connectTimeout: 5_000, commandTimeout: 5_000,
      });
    } catch { /* No producer exists yet. Local execution is still safe. */ }
    if (connection) {
      try {
        return await runQueuedDocument({
          instruction: params.instruction,
          routingPrompt: params.routingPrompt,
          userId: params.userId,
          disableMemory: params.disableMemory === true,
          disableWebSearch: params.disableWebSearch === true,
          chatId: params.chatId,
          fileIds: params.fileIds,
          fileMetadata: params.fileMetadata,
          model: params.model,
          pickedModel: params.pickedModel || null,
          tokenBudget: params.tokenBudget,
          repairMaxAttempts: params.repairMaxAttempts,
          ...serializableOptions(params),
          skills: Array.isArray(params.skills) ? params.skills : [],
          standaloneDocument: params.standaloneDocument,
          conversationContext: params.conversationContext,
        }, {
          connection, queueConnection: params.queueConnection || connection,
          onEvent: params.onEvent, signal: params.signal,
          runLocal: () => runLocalDocument(params),
        });
      } finally {
        if (!params.redis) {
          try { require('../agents/redis-resilience').disconnectRedisProducer(connection); }
          catch { /* already closed */ }
        }
      }
    }
  }
  return runLocalDocument(params);
}

async function runLocalDocument(params) {
  try {
    return await runAgentRunnerForChat(params);
  } catch (err) {
    // User cancellation is not a runner failure — let the caller unwind.
    if (params.signal?.aborted) throw err;
    // Never throw for real failures: the routes need the reason to show an
    // honest error instead of silently falling back to the generic pipeline.
    const reason = err?.code === 'E_PROVIDER' ? 'E_PROVIDER' : isLlmCreditError(err) ? 'llm_402' : sandboxFailureReason(err) || 'exception';
    if (reason === 'E_PROVIDER') logProviderFailure(err);
    try { console.warn('[agent-runner] turn failed:', reason, err && err.message); } catch (_) { /* ignore */ }
    return {
      ok: false,
      skipped: false,
      summary: '',
      artifacts: [],
      steps: [],
      stoppedReason: reason,
      errorMessage: err?.message || String(err),
      ...(reason === 'sandbox_capacity' || reason === 'sandbox_timeout' ? { category: 'capacity', retryable: true } : {}),
    };
  }
}

/**
 * /api/doc/generate entry — AgentRunner FIRST, pipeline ONLY when the runner
 * does not claim the request.
 *
 * Returns:
 *   - `null` when the request is NOT an AgentRunner turn (the caller then
 *     falls through to the source-preserving editor and the pipeline);
 *   - `{ content, file, format, artifacts }` when the runner delivered a
 *     verified file (exact shape the doc route streams to the client);
 *   - `{ agentRunnerClaimed: true, failed: true, reason, message }` when the
 *     runner claimed the turn but could not deliver. The caller MUST surface
 *     `message` as an honest error and MUST NOT fall back to the generic
 *     8-slide pipeline template — that silent fallback is exactly the
 *     production failure this shape removes.
 */
async function runAgentRunnerForDocRoute({
  prisma,
  userId,
  disableMemory = false,
  chatId = null,
  prompt,
  // Compatibility for callers that specify routing text separately. Prior
  // source material belongs in conversationContext, never in the prompt.
  routingPrompt = null,
  standaloneDocument = false,
  conversationContext,
  // What the message asks, read with its conversation (document-judge.js).
  documentTurn = null,
  fileIds = [],
  model,
  pickedModel = null,
  client,
  signal,
  driver,
  maxIterations,
  onStage = () => {},
  // Agent Skills picked in the composer («+ → Skills») — names only.
  skills = [],
} = {}) {
  const text = String(prompt || '').trim();
  if (!text) return null;
  // The upload client appends an exact, shared editing policy. Its examples
  // mention unrelated formats and "create", which would bypass edit proofs.
  // Keep all guidance for the model and ignore only that entire suffix for
  // routing, edit checks and delivery, never a partial or embedded quotation.
  const supplied = documentTurn?.request || String(routingPrompt || '').trim() || text;
  const routingText = fileIds.length && supplied.endsWith(DOCUMENT_EDITING_POLICY)
    ? supplied.slice(0, -DOCUMENT_EDITING_POLICY.length).trim() || supplied : supplied;
  let prior = false;
  let priorArtifactFormat = null;
  if (!standaloneDocument && !documentTurn?.engine && prisma && userId && chatId) {
    try {
      prior = await hasConversationArtifacts(prisma, { userId, chatId });
      if (prior) priorArtifactFormat = await getConversationArtifactFormat(prisma, { userId, chatId, instruction: routingText });
    } catch (_) { /* routing falls back to what was read */ }
  }
  if (!documentTurn?.engine && !shouldRunAgentRunner({ fileIds, hasPriorArtifacts: prior, priorArtifactFormat, text: routingText })) return null;
  const sendStage = progressObserver(onStage);
  const memoryOptions = await require('../memory/automatic').documentMemoryOptions(prisma, {
    userId, disableMemory, standaloneDocument,
  });
  const ran = await executeAgentRunnerTurn({
    prisma,
    userId,
    ...memoryOptions,
    chatId,
    fileIds,
    instruction: text,
    // Grounding guidance appended by the server can mention several formats.
    // Only the user's original request specifies the files to deliver.
    ...(routingText !== text ? { routingPrompt: routingText } : {}),
    standaloneDocument,
    conversationContext: standaloneDocument ? null : conversationContext,
    ...(documentTurn ? { documentTurn } : {}),
    model,
    pickedModel,
    client,
    signal,
    driver,
    maxIterations,
    skills,
    onEvent: (ev) => {
      // F3: one canonical stage shape for every runner step (tool_call /
      // tool_result / retry / thought / cancelled), Spanish label + tool name.
      const stage = toStageEvent(ev);
      if (stage) sendStage(stage);
    },
  });
  const failure = (reason, detail, message = null) => ({
    agentRunnerClaimed: true,
    failed: true,
    ...(terminalOutcome(ran) || reason === 'no_llm' ? { retryable: false } : {}),
    reason: String(reason || 'no_output'),
    message: message || buildAgentRunnerFailureMessage(reason, detail),
  });
  const partial = ran?.partial === true && ran.stoppedReason === 'artifact_persistence_partial';
  if (!ran || (!ran.ok && !partial) || !Array.isArray(ran.artifacts) || !ran.artifacts.length) {
    const reason = ran?.stoppedReason || 'no_output';
    if (reason === 'requested_artifact_missing') return failure(reason, null, terminalOutcome(ran));
    // A picked model without a connection is named with the exact cause.
    const unconfigured = String(reason) === 'E_PROVIDER'
      ? await runnerUnconfiguredFailureMessage(pickedModel, { prisma })
      : null;
    return failure(reason, ran?.errorMessage || null, unconfigured);
  }
  if (ran.artifacts.some(a => !a?.downloadUrl)) return failure('no_output', 'artifact sin downloadUrl');
  const files = ran.artifacts.map(artifact => ({
    type: 'doc',
    format: artifact.format,
    title: artifact.filename,
    explanation: ran.reviewPending ? 'Archivo guardado. Revisión pendiente.' : 'Archivo generado por el agente.',
    filename: artifact.filename,
    artifactId: documentArtifactId(artifact.id),
    url: artifact.downloadUrl,
    dataUrl: null,
    mime: artifact.mime,
    size: artifact.sizeBytes,
  }));
  return {
    content: ran.summary,
    format: files[0].format,
    file: files[0],
    ...(files.length > 1 ? { files } : {}),
    ...(partial ? { partial: true } : {}),
    ...(ran.reviewPending ? { reviewPending: true } : {}),
    artifacts: ran.artifacts,
  };
}

/**
 * The user's own files by id, with their bytes.
 * `maxBytesPerFile` (optional): a file over it is returned as
 * `{ name, fileId, skipped: 'too_large', size }` WITHOUT reading it — callers
 * that would drop it anyway (the chat sandbox caps uploads at 64 MB) never
 * pull a 1 GB video into this process just to throw it away.
 */
async function loadFilesByIds({ prisma, userId, fileIds, fileMetadata = [], maxBytesPerFile = null, signal }) {
  throwIfAborted(signal);
  if (!prisma?.file || !userId) return [];
  const ids = fileIds.map(String).filter(Boolean);
  if (!ids.length) return [];
  const normalizedMeta = require('../message-attachments').normalizeClientMetadata(fileMetadata, ids);
  const metaMap = new Map(normalizedMeta.map((m) => [String(m.id), m]));
  const rows = await prisma.file.findMany({
    where: { id: { in: ids }, userId: String(userId) },
  });
  throwIfAborted(signal);
  const rowById = new Map(rows.map((r) => [String(r.id), r]));
  const orderedRows = ids.map((id) => rowById.get(id)).filter(Boolean);
  const out = [];
  const { readSourceBuffer } = require('../source-preserving-document-edit');
  const objectStorage = require('../object-storage');
  const fs = require('fs/promises');
  const cap = Number(maxBytesPerFile) > 0 ? Number(maxBytesPerFile) : null;
  for (const row of orderedRows) {
    throwIfAborted(signal);
    const relativePath = metaMap.get(String(row.id))?.relativePath || undefined;
    const declared = Number(row.size);
    if (cap && Number.isFinite(declared) && declared > cap) {
      out.push({ name: row.originalName || row.filename, ...(relativePath ? { relativePath } : {}), fileId: row.id, skipped: 'too_large', size: declared });
      continue;
    }
    try {
      let buffer;
      if (row.path && objectStorage.isRemote && objectStorage.isRemote(row.path)) {
        const read = await readSourceBuffer(row);
        buffer = read.buffer;
        await read.cleanup().catch(() => {});
      } else if (row.path) {
        buffer = await fs.readFile(row.path, { signal });
      }
      if (Buffer.isBuffer(buffer) && buffer.length) {
        if (cap && buffer.length > cap) {
          // The stored size was stale or missing: still report, never deliver.
          out.push({ name: row.originalName || row.filename, ...(relativePath ? { relativePath } : {}), fileId: row.id, skipped: 'too_large', size: buffer.length });
        } else {
          out.push({ name: row.originalName || row.filename, ...(relativePath ? { relativePath } : {}), buffer, fileId: row.id });
        }
      }
    } catch (_) { /* skip unreadable */ }
  }
  return out;
}

const { logDocumentRouting, DOCUMENT_ROUTING_PATHS } = require('./telemetry');
const { toStageEvent, STAGE_LABELS } = require('./trace');

// F4 — orchestrator surface (lazy: ./orchestrator requires this module back).
function shouldOrchestrate(text, ctx) {
  return require('./orchestrator').shouldOrchestrate(text, ctx);
}
function steerAgentOrchestratorRun(runId, message, scope) {
  return require('./orchestrator').steer(runId, message, scope);
}
function orchestratorEnabled(env) {
  return require('./orchestrator').orchestratorEnabled(env);
}

module.exports = {
  extractSlideScope,
  templateLineageEnabled,
  sandboxFailureReason,
  dropIntermediateOutputs,
  archivePreviousOutputs,
  noChangesNeeded,
  documentTurnWallMs,
  isSlideBackgroundColorRequest,
  fingerprintOutputs,
  dropPreviousTurnOutputs,
  runnerModelSpec,
  shouldRunAgentRunner,
  createRunnerLlmClient,
  resolveRunnerLlmCandidate,
  explicitRunnerModel,
  canCallLlm,
  isRunnerOnlyDocumentTurn,
  isImageMediaTurn,
  isDesignUpgradeRequest,
  isFollowupDocumentEdit,
  isQuestionOrAdviceRequest,
  resolveDesignTarget,
  officeFamily,
  shouldOrchestrate,
  steerAgentOrchestratorRun,
  orchestratorEnabled,
  loadFilesByIds,
  logDocumentRouting,
  DOCUMENT_ROUTING_PATHS,
  toStageEvent,
  STAGE_LABELS,
  runAgentRunner,
  // Check the same boot-time definitions and live executor switch as the
  // eventual specialist. This reports capability, not network availability.
  researcherCanSearch() {
    return require('./tools').webToolsEnabled()
      && ['web_search', 'web_fetch'].every(name => TOOL_DEFINITIONS.some(tool => tool.function.name === name));
  },
  runAgentRunnerForChat,
  runAgentRunnerForDocRoute,
  prepareF8Extras,
  executeAgentRunnerTurn,
  buildAgentRunnerFailureMessage,
  runnerModelLabel,
  runnerUnconfiguredFailureMessage,
  canCallLlm,
  defaultModel,
  loadOfficeHelpersPy,
  loadSiraDesignPy,
  loadSiraChartsPy,
  designThemeForTask,
  installSiraOfficeEngine,
  SIRA_OFFICE_ENGINE_REL,
  buildVisionVerifier,
  buildVisionLadderClient,
  documentTurnMaxTokens,
  withVisionHonesty,
  MAX_ITERATIONS_DEFAULT,
  MAX_OUTPUT_RETRIES,
  CREATE_DOC_RE,
  DOC_NOUN_RE,
  DECK_NOUN_RE,
  CREATE_DECK_VERB_RE,
  CREATE_DECK_PHRASE_RE,
  SANDBOX_FILE_NOUN_RE,
  isSandboxFileRequest,
  isCreateDocumentRequest,
  isDeckColorRestyleRequest,
  isSiraDesignedDeck,
  STYLE_EDIT_RE,
  hasConversationArtifacts,
  getConversationArtifactFormat,
  collectValidOutputs,
  prepareDelivery,
  assessDelivery,
  missingRequestedSavExcel,
  requestsSavExcelDelivery,
  completedSavExcelSummary,
};
