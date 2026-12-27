/**
 * request-token-intelligence
 *
 * Deterministic Request Intelligence Layer that reads a user request as
 * ordered tokens, token windows and n-grams before any regex fallback.
 * It does not decide from one keyword. It scores intent from evidence:
 * action + object + output format + source needs + private-file context
 * + negation + delivery constraints.
 */

const VERSION = "token-intelligence-2026-05";
const { fileConversionIntent } = require("../agent-runner/conversion-intent");
const { hasNoSearchDirective } = require("../computer/web-search-directive");
const { inOrder } = require("../../utils/calm-text");
const { withoutWhereItIs } = require("../file-request");

const PIPELINE_BY_INTENT = Object.freeze({
  visual_artifact: "VisualArtifactPipeline",
  document_generation: "DocumentPipeline",
  spreadsheet_generation: "SpreadsheetPipeline",
  slide_generation: "SlidePipeline",
  code_generation: "CodePipeline",
  research_grounding: "ResearchGroundingPipeline",
  document_understanding: "RAGDocumentUnderstandingPipeline",
  external_action: "ActionExecutionPipeline",
  direct_answer: "DirectAnswerPipeline",
  image_generation: "ImagePipeline",
  image_editing: "ImagePipeline",
  automation: "ActionExecutionPipeline",
  translation: "DirectAnswerPipeline",
  summarization: "DirectAnswerPipeline",
  unknown: "DirectAnswerPipeline",
});

const FORMAT_DEFINITIONS = Object.freeze([
  { extension: ".svg", output_format: "SVG", artifact_type: "svg", pipeline: "VisualArtifactPipeline", intent: "visual_artifact", terms: ["svg", ".svg", "image svg", "vectorial", "vector"] },
  { extension: ".docx", output_format: "DOCX", artifact_type: "document", pipeline: "DocumentPipeline", intent: "document_generation", terms: ["word", "docx", ".docx", "documento word", "ms word"] },
  { extension: ".xlsx", output_format: "XLSX", artifact_type: "spreadsheet", pipeline: "SpreadsheetPipeline", intent: "spreadsheet_generation", terms: ["excel", "xlsx", ".xlsx", "hoja de calculo", "spreadsheet", "workbook"] },
  { extension: ".csv", output_format: "CSV", artifact_type: "csv", pipeline: "SpreadsheetPipeline", intent: "spreadsheet_generation", terms: ["csv", ".csv", "tsv", ".tsv"] },
  { extension: ".pptx", output_format: "PPTX", artifact_type: "presentation", pipeline: "SlidePipeline", intent: "slide_generation", terms: ["ppt", "pptx", ".pptx", "powerpoint", "power point", "presentacion", "diapositivas", "slides", "slide deck", "pitch deck"] },
  { extension: ".pdf", output_format: "PDF", artifact_type: "pdf", pipeline: "DocumentPipeline", intent: "document_generation", terms: ["pdf", ".pdf"] },
  { extension: ".html", output_format: "HTML", artifact_type: "html", pipeline: "CodePipeline", intent: "code_generation", terms: ["html", ".html", "pagina html"] },
  { extension: ".md", output_format: "Markdown", artifact_type: "markdown", pipeline: "DocumentPipeline", intent: "document_generation", terms: ["markdown", ".md", "md"] },
  { extension: ".json", output_format: "JSON", artifact_type: "code", pipeline: "CodePipeline", intent: "code_generation", terms: ["json", ".json"] },
]);

const LEXICON = Object.freeze({
  create: [
    "crea", "crear", "creame", "haz", "hazme", "genera", "generar", "generame",
    "prepara", "preparar", "elabora", "elaborar", "redacta", "redactar",
    "arma", "construye", "construir", "build", "make", "create", "generate",
    "prepare", "deliver", "desarrolla", "desarrollar", "programa", "programar",
  ],
  export: ["exporta", "exportar", "descarga", "descargar", "download", "entrega", "entregar", "entregame", "entregalo", "entregalos", "formato", "descargable"],
  understand: [
    "lee", "leer", "analiza", "analizar", "resume", "resumen", "resumir",
    "transcribe", "transcribir", "transcribeme", "transcripcion", "transcript",
    "extrae", "extraer", "identifica", "dime", "cual", "que", "quien",
    "cuando", "donde", "primera", "primer", "palabra", "parrafo", "contenido",
    "segun", "explica", "explicar", "menciona", "dice",
  ],
  research: [
    "busca", "buscar", "investiga", "investigar", "fuentes", "referencias",
    "citas", "citar", "bibliografia", "articulos", "papers", "paper", "doi",
    "scopus", "openalex", "crossref", "pubmed", "doaj", "scielo", "wos",
    "web of science", "semantic scholar", "cientifico", "cientificos",
    "academico", "academicos", "actual", "reciente", "reales", "verifica",
  ],
  freshness: [
    "hoy", "ahora", "actual", "actuales", "actualidad", "reciente",
    "recientes", "ultimo", "ultima", "ultimos", "ultimas", "latest",
    "today", "current", "news", "noticias", "paso hoy", "precio actual",
  ],
  noSearch: [
    "sin internet", "sin busqueda", "sin busqueda web", "no busques",
    "no buscar", "sin buscar internet", "sin buscar en internet",
    "sin buscar web", "sin consultar internet", "sin consultar la web",
    "no uses internet", "no consultes internet", "no consultes la web",
    "sin fuentes", "sin citas", "sin referencias",
  ],
  textOnly: [
    "solo texto", "solamente texto", "unicamente texto", "respuesta textual",
    "texto plano", "solo responde aqui", "responde aqui", "solo en el chat",
    "aqui en el chat", "sin archivo", "sin documento", "no generes archivo",
    "no crees archivo", "no hagas archivo", "no adjuntes archivo",
    "no hagas ppt", "no hagas word", "no crees ppt", "no crees word",
  ],
  data: [
    "datos", "dataset", "tabla", "tablas", "filas", "columnas", "formula",
    "formulas", "dashboard", "kpi", "metricas", "gastos", "registros",
    "limpia", "limpiar", "procesa", "procesar",
  ],
  code: [
    "codigo", "script", "funcion", "api", "backend", "frontend", "debug",
    "bug", "test", "tests", "lint", "build", "repositorio", "github",
    "repo", "git", "clone", "clona", "clonar", "commit", "push", "branch",
    "rama", "main", "ci", "actions", "checkout", "deploy", "despliegue", "python", "javascript", "typescript", "react",
    "nextjs", "next js", "node", "fastapi", "html", "css", "xml", "source",
  ],
  web: [
    "web", "website", "pagina web", "sitio web", "landing", "web app",
    "frontend", "react", "nextjs", "next js", "saas", "ecommerce",
    "e-commerce", "tienda online",
  ],
  visual: [
    "grafico", "grafica", "chart", "plot", "diagrama", "mermaid", "uml",
    "dashboard", "visualizacion", "logo", "icono", "infografia", "vectorial",
  ],
  image: ["imagen", "foto", "photo", "picture", "png", "jpg", "jpeg", "webp", "ilustracion", "render"],
  video: ["video", "clip", "animacion", "veo3", "veo 3", "sora", "mp4"],
  math: ["integral", "derivada", "ecuacion", "cronbach", "anova", "regresion", "probabilidad", "matriz", "varianza", "fisica", "quimica"],
  action: ["gmail", "correo", "email", "calendario", "calendar", "reserva", "reservar", "whatsapp", "telegram", "agenda"],
  fileContext: ["adjunto", "adjuntos", "subido", "cargado", "uploaded", "attached", "archivo", "documento", "este", "esta", "del", "de la", "segun"],
  negation: ["no", "ni", "sin", "nunca", "jamas", "excepto"],
  strict: ["100%", "reales", "verifica", "validar", "validado", "no inventes", "sin inventar", "doi", "preciso", "precisa"],
  longRunning: ["30 minutos", "60 minutos", "2 horas", "dos horas", "una hora", "sin parar", "sin detenerse", "autonomo", "autonoma", "autocorrige", "ejecuta pruebas"],
});
// «/goal», «modo goal»; not «the goal of this essay».
const GOAL_RE = /(?:^|\s)\/goal\b|\bmodo\s+goal\b|\bgoal\s+mode\b/i;

function analyzeRequestTokens({ rawUserRequest = "", fileIds = [], conversationHistory = [] } = {}) {
  const raw = String(rawUserRequest || "");
  const normalized = normalize(raw);
  const tokens = tokenize(normalized);
  const ngrams = buildNgrams(tokens, 4);
  const terms = new Set([...tokens.map(t => t.value), ...ngrams.map(n => n.value)]);
  const evidence = buildEvidence(terms);
  const formatEvidence = readFormats({ normalized, tokens, terms, evidence });
  const context = buildContext({ raw, tokens, terms, evidence, fileIds, conversationHistory, requestedFormats: formatEvidence.requested_formats, textOnly: formatEvidence.textOnly });
  const intentScores = scoreIntents({ evidence, context, requestedFormats: formatEvidence.requested_formats, excludedFormats: formatEvidence.excluded_formats });
  const best = intentScores[0] || { intent: "direct_answer", score: 0.25, reasons: ["fallback"] };
  const pipeline = inferPipeline(best.intent, formatEvidence.requested_formats, context);

  return Object.freeze({
    version: VERSION,
    normalized_request: normalized,
    token_count: tokens.length,
    tokens,
    ngrams,
    evidence,
    requested_formats: formatEvidence.requested_formats,
    excluded_formats: formatEvidence.excluded_formats,
    context,
    intent_scores: intentScores,
    primary_intent: best.intent,
    pipeline,
    confidence: Number(Math.max(0.01, Math.min(0.99, best.score)).toFixed(2)),
    ambiguity_score: inferAmbiguity({ tokens, context, requestedFormats: formatEvidence.requested_formats, best }),
  });
}

function buildEvidence(terms) {
  const out = {};
  for (const [dimension, lexemes] of Object.entries(LEXICON)) {
    const matches = lexemes.filter(item => terms.has(normalize(item)));
    out[dimension] = Object.freeze({
      count: matches.length,
      present: matches.length > 0,
      matches,
    });
  }
  return Object.freeze(out);
}

// "Dame" alone can introduce a question about an uploaded document. Only
// the adjacent delivery phrase is output evidence, never the whole request.
const FORMAT_DELIVERY_RE = new RegExp("\\b(?:" + LEXICON.create.join("|")
  + "|dame|quiero|necesito|exporta|entrega|entregame)(?: tambien| ademas)?(?: un| una)?(?: (?:archivo|documento|libro|informe|reporte)(?: de)?)?$");
const FORMAT_TOPIC_RE = /\b(?:sobre|acerca de|about)(?: el| la| los| las)?(?: [a-z]+ de)?(?: microsoft)?$/;
const CONVERSION_TOPIC_RE = /\b(?:sobre|acerca de) (?:como )?(?:convertir|pasar|exportar|transformar)(?: [a-z]+ a)?$/;
const FORMAT_DESTINATION_RE = /\b(?:en|como)(?: formato)?(?: un| una)?$/;
const SUPPLIED_DOCUMENT_RE = /^(?:adjunto|subido|cargado|anterior|que (?:te )?(?:adjunte|subi|cargue|envie|mande))\b/;
const FILE_SUFFIXES = new Set(FORMAT_DEFINITIONS.flatMap(definition =>
  [definition.extension, ...definition.terms.filter(term => term.startsWith("."))]));

// Keep the original tokens intact. For format matching only, a final stop
// is punctuation, an isolated ".xlsx" is a format and "sales.xlsx" a file.
function deliveryToken(token) {
  let end = token.value.length;
  while (token.value[end - 1] === ".") end -= 1;
  const value = token.value.slice(0, end);
  const dot = value.lastIndexOf(".");
  if (dot > 0 && FILE_SUFFIXES.has(value.slice(dot))) {
    return { ...token, value: value.slice(dot), filename: true };
  }
  return value === token.value ? token : { ...token, value };
}

function extendDeliveryLists(tokens, groups) {
  // The catalog is ordered by format, but a list follows the user's order.
  const mentions = groups.flatMap(group => group.occurrenceEvidence)
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const firstConversion = mentions.find(mention => mention.converted);
  let previousEnd = -1;
  for (const mention of mentions) {
    if (firstConversion && mention.start < firstConversion.start) mention.source = true;
    if (mention.source || mention.negated || mention.start <= previousEnd) continue;
    const follows = previousEnd >= 0 && mention.start - previousEnd <= 5
      && tokens.slice(previousEnd + 1, mention.start).every(t => /^(y|e|tambien|ademas|un|una)$/.test(t.value));
    if (mention.delivery || follows) {
      mention.delivery = true;
      mention.output = true;
      previousEnd = mention.end;
    }
  }
}

/** The formats asked for. In «un Word basado en Excel» or «la tabla que está en el PDF», the second one is what it is made from. */
function readFormats({ normalized, tokens, terms, evidence }) {
  const read = detectRequestedFormats({ tokens, terms, evidence });
  const own = withoutWhereItIs(normalized);
  if (own === normalized || !read.requested_formats.length) return read;
  const asked = new Set(detectRequestedFormats({ tokens: tokenize(own), terms, evidence }).requested_formats.map(({ extension }) => extension));
  const [given, requested] = [false, true].map((wanted) => read.requested_formats.filter(({ extension }) => asked.has(extension) === wanted));
  return { ...read, requested_formats: requested, excluded_formats: [...read.excluded_formats, ...given.map((format) => ({ ...format, reason: "input_document" }))] };
}

function detectRequestedFormats({ tokens, terms, evidence }) {
  const requested = [];
  const excluded = [];
  const text = tokensText(tokens);
  const rejectsFormat = REJECT_FORMAT_RE.test(text);
  const conversion = fileConversionIntent(text);
  const checkDelivery = terms.has("dame") || rejectsFormat || Boolean(conversion?.isDestination);
  const formatTokens = tokens.map(deliveryToken);
  const formatWords = new Set(formatTokens.map(t => t.value));
  const groups = [];
  for (const definition of FORMAT_DEFINITIONS) {
    const occurrences = [];
    for (const term of definition.terms) {
      const normalizedTerm = normalize(term);
      if (!formatWords.has(normalizedTerm.split(" ", 1)[0])) continue;
      occurrences.push(...findTermOccurrences(formatTokens, normalizedTerm));
    }
    if (occurrences.length === 0) continue;
    const occurrenceEvidence = occurrences.map(occurrence =>
      classifyFormatOccurrence({ tokens: formatTokens, occurrence, evidence, checkDelivery, conversion }));
    groups.push({ definition, occurrenceEvidence });
  }

  extendDeliveryLists(formatTokens, groups);
  for (const { definition, occurrenceEvidence } of groups) {
    const excludedOnly = occurrenceEvidence.every(item => item.negated);
    const outputEvidence = occurrenceEvidence.find(item => item.output);
    const inputOnly = occurrenceEvidence.length > 0 && occurrenceEvidence.every(item => item.input && !item.output);

    // The contract's fallback sees "dame" as a generation verb. Carry
    // unambiguous input references through so it cannot invent an output.
    const sourceOnly = (checkDelivery && inputOnly) || occurrenceEvidence.every(item => item.source || item.negated);
    if (excludedOnly || sourceOnly) {
      const reason = excludedOnly ? "negated_by_user" : "input_document";
      excluded.push({ ...definition, reason, evidence: occurrenceEvidence.flatMap(e => e.evidence).slice(0, 8) });
      continue;
    }
    if (inputOnly) continue;
    if (outputEvidence || evidence.create.present || evidence.export.present) {
      requested.push({
        extension: definition.extension,
        output_format: definition.output_format,
        artifact_type: definition.artifact_type,
        pipeline: definition.pipeline,
        intent: definition.intent,
        evidence: occurrenceEvidence.flatMap(e => e.evidence).slice(0, 8),
      });
    }
  }
  // Only relax a format-specific refusal when a separate output is explicit.
  // A filename or a mention of the rejected format by another alias cannot
  // override it. A blanket refusal of files always wins.
  const alternative = rejectsFormat && requested.length > 0
    && excluded.some(item => item.reason === "negated_by_user")
    && requested.every(format => groups.some(group => group.definition.extension === format.extension
      && group.occurrenceEvidence.some(item => item.delivery && !item.source)
      && !group.occurrenceEvidence.some(item => item.negated)));
  const textOnly = TEXT_ONLY_RE.test(text) || (rejectsFormat && !alternative);
  if (textOnly && requested.length > 0) {
    return {
      textOnly,
      requested_formats: [],
      excluded_formats: dedupeFormats([
        ...excluded,
        ...requested.map((item) => ({
          ...item,
          reason: "text_only_by_user",
          evidence: ["text_only_directive"],
        })),
      ]),
    };
  }
  return {
    textOnly,
    requested_formats: dedupeFormats(requested),
    excluded_formats: dedupeFormats(excluded),
  };
}

function classifyFormatOccurrence({ tokens, occurrence, evidence, checkDelivery, conversion }) {
  const start = occurrence.start;
  const end = occurrence.end;
  const before = tokens.slice(Math.max(0, start - 8), start).map(t => t.value);
  const after = tokens.slice(end + 1, Math.min(tokens.length, end + 8)).map(t => t.value);
  const window = [...before, ...tokens.slice(start, end + 1).map(t => t.value), ...after];
  const beforeText = before.join(" ");
  const afterText = after.join(" ");
  // A new delivery clause ends a previous negation ("no X, dame Y").
  const words = checkDelivery ? beforeText.replace(REJECT_FORMAT_RE, "").split(" ") : before;
  const scope = checkDelivery ? words.slice(words.lastIndexOf("dame") + 1) : words;
  const negated = scope.slice(-4).some(t => LEXICON.negation.includes(t));
  const generationTerms = new Set([...LEXICON.create, ...LEXICON.export].map(normalize));
  const understandTerms = new Set(LEXICON.understand.map(normalize));
  const localGeneration = before.slice(-4).some(t => generationTerms.has(t));
  const localUnderstanding = before.slice(-6).some(t => understandTerms.has(t));
  const nearBeforeText = before.slice(-5).join(" ");
  const inputLeadIn = /\b(basado en|basada en|a partir de|desde|datos de|archivo de|del archivo|de la hoja|de los datos|con datos de|usando datos de|segun)\s*(?:un|una|el|la|los|las|este|esta|ese|esa|mi|mis)?\s*$/.test(beforeText);
  const input = inputLeadIn
    || /\b(del|de la|de el|este|esta|ese|esa|mi|mis|adjunto|subido|cargado|uploaded|attached|segun)\b/.test(nearBeforeText)
    || /\b(adjunto|subido|cargado|uploaded|attached|anterior)\b/.test(afterText)
    || (localUnderstanding && !localGeneration);
  const deliveryVerb = FORMAT_DELIVERY_RE.test(beforeText);
  const destination = FORMAT_DESTINATION_RE.test(nearBeforeText);
  const converted = conversion?.isDestination?.(beforeText);
  const namedOutput = converted || deliveryVerb || destination || /\b(?:llamad[oa]|con nombre|named)$/.test(nearBeforeText);
  const sourceFilename = tokens[start].filename === true && !namedOutput;
  const supplied = sourceFilename || SUPPLIED_DOCUMENT_RE.test(afterText);
  const direct = !supplied && deliveryVerb;
  // "Una presentación sobre Excel" has one deliverable. A later explicit
  // "y dame un Excel" is a separate occurrence and can still be requested.
  const source = sourceFilename || FORMAT_TOPIC_RE.test(beforeText) || CONVERSION_TOPIC_RE.test(beforeText)
    || (inputLeadIn && !deliveryVerb) || (checkDelivery && !direct && (supplied
    || /\b(?:este|esta|ese|esa|del|de (?:un|una|la|mi))$/.test(nearBeforeText)
    || (!localGeneration && /\bmi$/.test(nearBeforeText))));
  const delivery = converted || direct || (checkDelivery && !source && destination);
  const explicitOutput = (!inputLeadIn && /\b(en|como|a|formato)\s+(?:un|una|el|la)?\s*$/.test(nearBeforeText))
    || /\b(exporta|exportar|descarga|descargar|download|entrega|entregar)\b/.test(nearBeforeText)
    || /\b(final|descargable|editable|para descargar|de salida)\b/.test(afterText);
  const output = explicitOutput || localGeneration || ((!input && !negated) && (evidence.create.present || evidence.export.present));
  return {
    start,
    end,
    converted,
    delivery,
    negated,
    source,
    input,
    output,
    evidence: window.slice(0, 16),
  };
}

const TEXT_ONLY_RE =
  /\b(?:solo|solamente|unicamente)\s+(?:texto|respuesta|contenido|explicacion|responde(?:r)?\s+(?:aqui|en\s+el\s+chat))\b|\b(?:solo\s+)?responde(?:me)?\s+(?:aqui|en\s+el\s+chat)\b|\b(?:solo\s+)?(?:aqui|aca)\s+en\s+el\s+chat\b|\brespuesta\s+textual\b|\btexto\s+plano\b|\bno\s+(?:me\s+)?adjuntes\s+nada\b|\b(?:sin|no|no\s+(?:me\s+)?(?:crees?|crear|generes?|generar|hagas?|hacer|entregues?|entregar|produzcas?|producir|adjuntes?|adjuntar))\s+(?:un\s+|una\s+|el\s+|la\s+|ningun\s+)?(?:archivos?|documentos?|adjuntos?)\b/i;
const REJECT_FORMAT_RE =
  /\b(?:sin|no\s+(?:me\s+)?(?:crees?|crear|generes?|generar|hagas?|hacer|entregues?|entregar|produzcas?|producir|adjuntes?|adjuntar))\s+(?:un\s+|una\s+|el\s+|la\s+)?(?:docx|word|ppt|pptx|powerpoint|power\s+point|presentacion|pdf|excel|xlsx)\b/i;

const PRIVATE_FILE_REFERENCE_RE =
  /\b(?:adjunt[oa]s?|subido|cargado|uploaded|attached)\b|\b(?:este|esta|ese|esa|el|la|mi|mis)\s+(?:archivo|documento|pdf|word|docx|excel|xlsx|ppt|pptx)\b|\b(?:archivo|documento|pdf|word|docx|excel|xlsx|ppt|pptx)\s+(?:adjunto|subido|cargado|anterior)\b/i;

function tokensText(tokens) {
  return tokens.map(t => t.value).join(" ");
}

function hasTextOnlyRequest(raw, analysis) {
  if (analysis?.context?.has_text_only_directive) return true;
  const text = normalize(raw);
  if (TEXT_ONLY_RE.test(text)) return true;
  if (!REJECT_FORMAT_RE.test(text)) return false;
  if (analysis?.normalized_request === text && analysis.context?.has_text_only_directive === false) return false;
  return analyzeRequestTokens({ rawUserRequest: raw }).context.has_text_only_directive;
}

function hasTextOnlyDirective(tokens) {
  return hasTextOnlyRequest(tokensText(tokens));
}

function hasExplicitPrivateFileReference(tokens, textOnly = hasTextOnlyDirective(tokens)) {
  if (textOnly) return false;
  return PRIVATE_FILE_REFERENCE_RE.test(tokensText(tokens));
}

const ASKS_WHAT_IS_NEW = [
  inOrder(/\b(?:que|cual|quien|cuando|donde|precio|resultado|marcador|noticias?)\b/i, /\b(?:hoy|ahora|actual(?:es)?|actualidad|reciente(?:s)?|ultim[oa]s?|latest|today|current|202[0-9])\b/i),
  inOrder(/\b(?:hoy|ahora|actual(?:es)?|actualidad|reciente(?:s)?|ultim[oa]s?|latest|today|current)\b/i, /\b(?:noticias?|paso|ocurrio|precio|estado|resultado|marcador|avance)\b/i),
];

function isFreshnessLookup(tokens) {
  const text = tokensText(tokens);
  return ASKS_WHAT_IS_NEW.some((pattern) => pattern.test(text))
    || /\b(?:latest news|what happened today|que paso hoy|ultimas noticias)\b/i.test(text);
}

function isContextualFollowup(tokens, conversationHistory = []) {
  if (!Array.isArray(conversationHistory) || conversationHistory.length === 0) return false;
  const text = tokensText(tokens).trim();
  if (!text || tokens.length > 10) return false;
  return /^(?:sigue|continua|adelante|dale|completa|otra vez|de nuevo|repite|repitelo|eso|esa|ese|esto|lo\s+anterior|con\s+eso|sobre\s+eso|exacto|exactamente|mejor|mejoralo|hazlo|traducelo|resumelo|amplia|amplialo|expande|detalla|profundiza|mas|menos|shorter|longer|y\s+(?:entonces|ahora|luego|despues|por que|que)|el\s+(?:primero|segundo|tercero|cuarto|quinto|ultimo)|la\s+(?:primera|segunda|tercera|cuarta|quinta|ultima)|punto\s+\d+)\b/i.test(text)
    || /\b(?:lo\s+anterior|del\s+hilo|mismo\s+hilo|misma\s+conversacion|con\s+eso|sobre\s+eso|eso\s+que\s+dijiste|respuesta\s+anterior)\b/i.test(text)
    || /\b(?:punto|parte|opcion|fila|columna|slide|diapositiva)\s+\d+\b/i.test(text)
    || /\b(?:mas|menos)\s+(?:formal|casual|corto|largo|claro|simple|profesional|oscuro|detallado)\b/i.test(text)
    || /\b(?:en|como)\s+(?:pdf|word|docx|excel|xlsx|pptx|powerpoint|espanol|ingles)\b/i.test(text);
}

function buildContext({ raw, tokens, terms, evidence, fileIds, conversationHistory, requestedFormats, textOnly }) {
  const hasFiles = Array.isArray(fileIds) && fileIds.length > 0;
  const hasHistoryFiles = Array.isArray(conversationHistory)
    && conversationHistory.slice(-6).some(m => Array.isArray(m?.files) && m.files.length > 0);
  const noSearch = hasNoSearchDirective(raw);
  const freshnessLookup = !noSearch && isFreshnessLookup(tokens);
  const contextualFollowup = isContextualFollowup(tokens, conversationHistory);
  const explicitPrivateFileReference = hasExplicitPrivateFileReference(tokens, textOnly);
  const goalCommand = GOAL_RE.test(raw);
  const asksExistingDocumentQuestion = evidence.understand.present
    && (hasFiles || hasHistoryFiles || explicitPrivateFileReference)
    && !textOnly
    && requestedFormats.length === 0;
  return Object.freeze({
    has_files: hasFiles || hasHistoryFiles,
    has_generation_action: evidence.create.present || evidence.export.present,
    has_research_requirement: !noSearch && (evidence.research.present || freshnessLookup),
    has_freshness_lookup: freshnessLookup,
    has_no_search_directive: noSearch,
    has_text_only_directive: textOnly,
    has_contextual_followup: contextualFollowup,
    has_private_file_reference: explicitPrivateFileReference,
    has_data_work: evidence.data.present,
    has_code_work: evidence.code.present,
    has_web_build: evidence.web.present && (evidence.create.present || evidence.code.present),
    has_visual_work: evidence.visual.present,
    has_math_work: evidence.math.present,
    has_external_action: evidence.action.present,
    has_goal_command: goalCommand,
    has_long_running_signal: evidence.longRunning.present || goalCommand,
    asks_existing_document_question: asksExistingDocumentQuestion,
    token_density: tokens.length > 0 ? Number(((Object.values(evidence).filter(e => e.present).length) / tokens.length).toFixed(3)) : 0,
    primary_format: requestedFormats[0]?.extension || null,
  });
}

function scoreIntents({ evidence, context, requestedFormats, excludedFormats }) {
  const formatIntentBoost = requestedFormats.reduce((acc, item) => {
    acc[item.intent] = (acc[item.intent] || 0) + 0.35;
    return acc;
  }, {});
  const scores = {
    visual_artifact: 0.08 + (formatIntentBoost.visual_artifact || 0) + weight(evidence.visual, 0.18) + (context.has_generation_action ? 0.14 : 0),
    document_generation: 0.08 + (formatIntentBoost.document_generation || 0) + (context.has_generation_action ? 0.12 : 0) + (evidence.research.present ? 0.06 : 0),
    spreadsheet_generation: 0.06 + (formatIntentBoost.spreadsheet_generation || 0) + weight(evidence.data, 0.16) + (context.has_generation_action ? 0.1 : 0),
    slide_generation: 0.06 + (formatIntentBoost.slide_generation || 0) + (context.has_generation_action ? 0.11 : 0),
    code_generation: 0.07 + weight(evidence.code, 0.2) + (context.has_web_build ? 0.22 : 0) + (context.has_generation_action ? 0.08 : 0),
    research_grounding: 0.08
      + (context.has_no_search_directive ? -0.24 : weight(evidence.research, 0.26))
      + (context.has_research_requirement ? 0.12 : 0)
      + (context.has_freshness_lookup ? 0.24 : 0),
    document_understanding: 0.06 + (context.asks_existing_document_question ? 0.54 : 0) + weight(evidence.understand, 0.1),
    image_generation: 0.06 + weight(evidence.image, 0.23) + (context.has_generation_action ? 0.12 : 0),
    image_editing: 0.04 + (evidence.image.present && termsHaveAny(evidence, ["edita", "modifica", "retoca"]) ? 0.4 : 0),
    external_action: 0.05 + weight(evidence.action, 0.24) + (context.has_goal_command ? 0.5 : 0),
    direct_answer: 0.25,
  };

  if (context.asks_existing_document_question) {
    scores.document_generation -= 0.3;
    scores.spreadsheet_generation -= 0.24;
    scores.slide_generation -= 0.24;
    scores.visual_artifact -= 0.2;
  }
  if (excludedFormats.some(f => f.extension === ".docx")) scores.document_generation -= 0.18;
  if (context.has_text_only_directive) {
    scores.visual_artifact -= 0.32;
    scores.document_generation -= 0.34;
    scores.spreadsheet_generation -= 0.3;
    scores.slide_generation -= 0.34;
    scores.image_generation -= 0.18;
    scores.direct_answer += 0.22;
  }
  if (context.has_contextual_followup) scores.direct_answer += 0.18;
  if (context.has_math_work && !context.has_generation_action) scores.direct_answer += 0.18;
  if (context.has_long_running_signal && (context.has_research_requirement || requestedFormats.length > 0 || context.has_code_work)) {
    scores.code_generation += 0.08;
    scores.research_grounding += 0.08;
  }

  return Object.entries(scores)
    .map(([intent, score]) => ({
      intent,
      score: Number(Math.max(0.01, Math.min(0.99, score)).toFixed(2)),
      reasons: reasonsForIntent(intent, { evidence, context, requestedFormats }),
    }))
    .sort((a, b) => b.score - a.score);
}

function inferPipeline(intent, requestedFormats, context) {
  if (requestedFormats.length > 1) return "MultiIntentPipeline";
  const primaryFormat = requestedFormats[0];
  if (primaryFormat) {
    if (primaryFormat.extension === ".svg" && context.has_code_work && !context.has_visual_work) return "CodePipeline";
    return primaryFormat.pipeline;
  }
  return PIPELINE_BY_INTENT[intent] || "DirectAnswerPipeline";
}

function inferAmbiguity({ tokens, context, requestedFormats, best }) {
  if (tokens.length === 0) return 1;
  if (context.has_text_only_directive) return 0.12;
  if (context.has_contextual_followup) return 0.15;
  if (tokens.length < 3 && !context.has_files) return 0.85;
  if (best.score < 0.55) return 0.62;
  if (requestedFormats.length === 0 && context.has_generation_action && !context.has_web_build && !context.has_code_work && !context.has_research_requirement) return 0.45;
  return 0.15;
}

function reasonsForIntent(intent, { evidence, context, requestedFormats }) {
  const reasons = [];
  if (requestedFormats.length > 0) reasons.push(`formats:${requestedFormats.map(f => f.extension).join(",")}`);
  for (const [name, value] of Object.entries(evidence)) {
    if (value.present && reasons.length < 6) reasons.push(`${name}:${value.matches.slice(0, 3).join("|")}`);
  }
  if (context.asks_existing_document_question) reasons.push("private_file_question");
  if (intent === "direct_answer" && reasons.length === 0) reasons.push("no_artifact_or_tool_evidence");
  return reasons.slice(0, 8);
}

function findTermOccurrences(tokens, term) {
  const parts = term.split(" ").filter(Boolean);
  const out = [];
  for (let i = 0; i <= tokens.length - parts.length; i += 1) {
    let ok = true;
    for (let j = 0; j < parts.length; j += 1) {
      if (tokens[i + j].value !== parts[j]) {
        ok = false;
        break;
      }
    }
    if (ok) out.push({ start: i, end: i + parts.length - 1, value: term });
  }
  return out;
}

function tokenize(normalized) {
  const matches = String(normalized || "").match(/[a-z0-9.]+|[%]/g) || [];
  return matches.map((value, index) => Object.freeze({ index, value }));
}

function buildNgrams(tokens, max = 4) {
  const out = [];
  for (let size = 2; size <= max; size += 1) {
    for (let i = 0; i <= tokens.length - size; i += 1) {
      out.push(Object.freeze({
        start: i,
        end: i + size - 1,
        value: tokens.slice(i, i + size).map(t => t.value).join(" "),
      }));
    }
  }
  return out;
}

function normalize(text) {
  return String(text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function weight(evidenceItem, perMatch) {
  if (!evidenceItem?.present) return 0;
  return Math.min(0.34, evidenceItem.count * perMatch);
}

function termsHaveAny(evidence, items) {
  const normalizedItems = new Set(items.map(normalize));
  return Object.values(evidence).some(value => value.matches?.some(m => normalizedItems.has(m)));
}

function dedupeFormats(items) {
  const seen = new Set();
  return items.filter(item => {
    if (seen.has(item.extension)) return false;
    seen.add(item.extension);
    return true;
  });
}

module.exports = {
  VERSION,
  FORMAT_DEFINITIONS,
  analyzeRequestTokens,
  hasTextOnlyRequest,
  INTERNAL: {
    normalize,
    tokenize,
    buildNgrams,
    detectRequestedFormats,
    scoreIntents,
    hasTextOnlyDirective,
    hasExplicitPrivateFileReference,
  },
};
