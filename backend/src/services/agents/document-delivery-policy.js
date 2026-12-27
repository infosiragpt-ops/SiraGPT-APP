const { isSoftwareBuildRequest, isExplicitDocumentRequest } = require('./software-build-intent');
const { isReadOnlyDocumentReview, isReviewOnlyRequest, asksForDocumentAdvice } = require('../document-editing/review-intent');
const { classifyAttachmentKinds } = require('./agentic-execution-profile');
const { asksForAFile } = require('../file-request');

function transcriptionToFileFormat(text) {
  try {
    const ma = require('../message-attachments');
    return ma.isTranscriptionRequest(text) ? ma.transcriptionFileOutputFormat(text) : null;
  } catch { return null; }
}

const WORDISH_RE = /\b(word|docx|informe|tesis|ensayo|monograf[ií]a|reporte|paper|art[ií]culo|marco te[oó]rico|legal|contrato|documento)\b/i;
const SHEET_RE = /\b(excel|xlsx|spreadsheet|tabla|tabular|kpi|dashboard|f[oó]rmula|c[aá]lculo|presupuesto|base de datos|costos|margen|filas|columnas)\b/i;
const DECK_RE = /\b(ppt|pptx|powerpoint|presentaci[oó]n|slides?|diapositivas?|pitch|defensa|exposici[oó]n|deck)\b/i;
const PDF_RE = /\b(pdf|certificado|formulario|imprimible|constancia|recibo)\b/i;
const LONG_DELIVERABLE_RE = /\b(extenso|profesional|completo|detallado|profund[oa]|acad[eé]mic[oa]|investigaci[oó]n|an[aá]lisis|estrategia|plan de negocio|consultor[ií]a|entregable)\b/i;
const TRANSCRIPTION_RE = /\b(tran?s?cr[ií]b\w*|tran?s?cr[ií]p(?:ci[oó]n|cion|t\w*)?|trnadscr\w*|trnasc\w*|transcirb\w*|trasncri\w*|transcip\w*|trancip\w*|transcrb\w*|trascr[ií](?:b|p)\w*|transcript(?:ion)?)\b/i;
const EXPLICIT_WORD_OUTPUT_RE = /\b(?:en|como|a|formato)\s+(?:un\s+|una\s+|el\s+|la\s+)?(?:word|docx|documento\s+word)\b|\b(?:word|docx|documento\s+word)\b/i;
const EXPLICIT_SHEET_OUTPUT_RE = /\b(?:en|como|a|formato)\s+(?:un\s+|una\s+|el\s+|la\s+)?(?:excel|xlsx|spreadsheet|hoja\s+de\s+c[aá]lculo)\b|\b(?:excel|xlsx|spreadsheet)\b/i;
const EXPLICIT_DECK_OUTPUT_RE = /\b(?:en|como|a|formato)\s+(?:un\s+|una\s+|el\s+|la\s+)?(?:ppt|pptx|power\s*point|powerpoint|presentaci[oó]n|diapositivas?)\b|\b(?:ppt|pptx|power\s*point|powerpoint)\b/i;
const EXPLICIT_PDF_OUTPUT_RE = /\b(?:en|como|a|formato)\s+(?:un\s+|una\s+|el\s+|la\s+)?pdf\b|\bpdf\b/i;
const WORD_OUTPUT_COMMAND_RE = /\b(?:genera(?:r|me)?|crea(?:r|me)?|haz(?:me)?|exporta(?:r|me)?|descarga(?:r|me)?|dame|prepara(?:r|me)?|redacta(?:r|me)?|elabora(?:r|me)?|devu[eé]lv(?:e|eme|elo)|entr[eé]ga(?:r|me)?|quiero|necesito)\b[^.?!]{0,160}\b(?:word|docx|documento\s+word)\b|\b(?:en|como|a|formato|formato\s+de)\s+(?:un\s+|una\s+|el\s+|la\s+)?(?:word|docx|documento\s+word)\b/i;
const WORD_SOURCE_TO_OTHER_FORMAT_RE = /\b(?:convierte|convertir|exporta(?:r|me)?|pasa(?:r|me)?|transforma(?:r|me)?)\b[^.?!]{0,140}\b(?:(?:mi|este|ese|el|la|su)\s+)?(?:documento\s+)?(?:word|docx|documento\s+word)\b[^.?!]{0,100}\b(?:a|como|en|formato|formato\s+de)\s+(?:pdf|excel|xlsx|pptx?|power\s*point|powerpoint|presentaci[oó]n|diapositivas?|slides?)\b/i;
const EXPLICIT_TRANSCRIPTION_OUTPUT_RE = /\b(?:en|como|a)\s+(?:un\s+|una\s+)?(?:word|docx|pdf|excel|xlsx|pptx|power\s*point|powerpoint|presentaci[oó]n)\b|\b(?:genera(?:r|me)?|crea(?:r|me)?|haz(?:me)?|exporta(?:r|me)?|descarga(?:r|me)?|dame|prepara(?:r|me)?|redacta(?:r|me)?|elabora(?:r|me)?|devu[eé]lv(?:e|eme|elo)|entr[eé]ga(?:r|me)?)\b.*\b(?:word|docx|pdf|excel|xlsx|pptx|power\s*point|powerpoint|documento|archivo|informe|reporte|presentaci[oó]n)\b|\b(?:quiero|necesito)\s+(?:un\s+|una\s+)?(?:word|docx|pdf|excel|xlsx|pptx|power\s*point|powerpoint|documento|archivo|informe|reporte|presentaci[oó]n)\b/i;
const DOCUMENT_UNDERSTANDING_RE = /\b(analiza(?:r|me)?|an[aá]lisis|resume(?:n|me)?|resumir|extrae(?:r|me)?|transcrib(?:e|ir|eme|irme)?|qu[eé]\s+dice|seg[uú]n\s+(?:el\s+)?documento|archivo\s+adjunto|documento\s+adjunto|evidencia)\b/i;
const DOCUMENT_SYNTHESIS_RE = /\b(analiza(?:r|me)?|an[aá]lisis|resume(?:n|me)?|resumir)\b/i;
// «en un solo párrafo», «en 3 líneas», «breve», «corto»: the user scoped the
// answer to the chat. A summary that short is never a Word deliverable.
const BREVITY_RE = /\b(?:(?:en\s+)?(?:un|1)\s+(?:solo|[uú]nico)\s+p[aá]rrafo|(?:en\s+)?(?:una|1)\s+(?:sola\s+)?(?:frase|oraci[oó]n|l[ií]nea)|(?:en\s+)?(?:\d{1,2}|dos|tres|cuatro|cinco|pocas?|unas\s+pocas)\s+(?:l[ií]neas?|frases?|oraciones|palabras|p[aá]rrafos?)|breve(?:mente)?|cort[oa]|r[aá]pid[oa]|resumid[oa])\b/i;
const CHAT_ONLY_DIRECTIVE_RE = /\b(?:no\s+(?:crees?|crear|generes?|generar|hagas?|hacer|exportes?|exportar|prepares?|preparar|descargues?|descargar)\s+(?:un\s+|una\s+|el\s+|la\s+)?(?:archivos?|documentos?|word|docx|pdf|excel|xlsx|pptx?|power\s*point|powerpoint|entregables?)|responde(?:r)?\s+(?:solo|solamente)?\s*(?:en\s+)?(?:el\s+)?chat|solo\s+en\s+chat|sin\s+(?:archivos?|documentos?|descarga|entregables?))\b/i;
// Read/inquiry intents about a previously-shared document. Matches
// phrases like "cuál es el título del word", "de qué trata el
// documento", "qué dice el pdf", "cómo se llama el archivo", "resume
// el word", "lee el documento", "ábreme el pdf", "cuántas páginas
// tiene el excel". These reference the file the user already shared
// in a previous turn (so `files` may be empty on the current turn)
// and must NOT be promoted to doc_required just because the prompt
// contains the literal word "word" / "documento" / "pdf".
const DOCUMENT_INQUIRY_RE = /\b(?:cu[aá]l(?:es)?|qu[eé]|c[oó]mo|de\s+qu[eé]|qui[eé]n(?:es)?|cu[aá]ndo|d[oó]nde|por\s+qu[eé]|cu[aá]nt[oa]s?|resume(?:me|n)?|res[uú]meme|lee(?:me)?|l[eé]eme|abre(?:me)?|[aá]breme|muestra(?:me)?|mu[eé]strame|dime|cu[eé]ntame|expl[ií]came|explica(?:me)?|busca(?:me)?|encuentra(?:me)?|de\s+qu[eé]\s+trata|sobre\s+qu[eé])\b[^.?!]{0,160}\b(?:word|docx|documento|archivo|pdf|excel|xlsx|hoja\s+de\s+c[aá]lculo|pptx|power\s*point|powerpoint|presentaci[oó]n|adjunto|texto)\b/i;
const EXPLICIT_DOCUMENT_OUTPUT_RE = /\b(?:en|como|a)\s+(?:un\s+|una\s+)?(?:word|docx|pdf|excel|xlsx|pptx|power\s*point|powerpoint|presentaci[oó]n|documento|archivo)\b|\b(?:genera(?:r|me)?|crea(?:r|me)?|haz(?:me)?|exporta(?:r|me)?|descarga(?:r|me)?|dame|prepara(?:r|me)?|redacta(?:r|me)?|elabora(?:r|me)?|devu[eé]lv(?:e|eme|elo)|entr[eé]ga(?:r|me)?)\b.*\b(?:word|docx|pdf|excel|xlsx|pptx|power\s*point|powerpoint|documento|archivo|informe|reporte|presentaci[oó]n)\b|\b(?:quiero|necesito)\s+(?:un\s+|una\s+)?(?:word|docx|pdf|excel|xlsx|pptx|power\s*point|powerpoint|documento|archivo|informe|reporte|presentaci[oó]n)\b/i;
const SOURCE_MAP_CHAT_RE = /\b(?:mapa\s+de\s+fuentes|fuentes?\s+por\s+(?:archivo|documento)|enumera\s+cada\s+archivo|cita\s+(?:la\s+)?fuente\s+por\s+documento)\b/i;

function isAttachedFactQuestion(requestText, files = []) {
  if (!Array.isArray(files) || files.length === 0) return false;
  if (hasExplicitDocumentOutputRequest(requestText) || asksForDocumentAdvice(requestText)) return false;
  const text = normalizeIntentText(requestText);
  return /\b(?:documento|archivo|adjunto|word|docx|excel|xlsx|pdf|pptx|presentacion)\b/.test(text)
    && /\b(?:cual(?:es)?|quien(?:es)?|cuanto|cuanta|cuantos|cuantas|donde|cuando|por que|como se llama|que (?:es|fue|fecha|numero|nombre))\b/.test(text);
}

function normalizeIntentText(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function withCollapsedRepeats(textNorm) {
  return `${textNorm} ${String(textNorm).replace(/([a-z])\1+/g, '$1')}`;
}

function requestWantsMinimalProofreadingLight(prompt = '') {
  const text = normalizeIntentText(prompt);
  if (!text) return false;
  const hay = withCollapsedRepeats(text);
  const correctionNoun = /\b(correccion(?:es)?|correcci\w*|ortografia|gramatica|redaccion|erratas?|errores?)\b/.test(hay);
  const correctionAction = /\b(aplic\w*|haz|hacer|realiz\w*|corrig\w*|correg\w*|revis\w*|arregl\w*|ajust\w*|mejora\w*)\b/.test(hay);
  return correctionNoun && correctionAction;
}

function isSourcePreservingEditLight(requestText, files) {
  const hasFiles = Array.isArray(files) ? files.length > 0 : Boolean(files);
  if (!hasFiles) return false;
  const text = normalizeIntentText(requestText);
  if (!text) return false;
  // "realiza una ppt de 30 diapositivas de la tesis.pdf" is a NEW deck, not a PDF edit.
  if (wantsNewPresentationDeliverable(requestText)) return false;
  const hay = withCollapsedRepeats(text);
  if (requestWantsMinimalProofreadingLight(text)) return true;

  const editVerb = /\b(agreg\w*|anad\w*|insert\w*|incorpor\w*|inclu\w*|pon|poner|coloc\w*|aplic\w*|modific\w*|edit\w*|corrig\w*|correg\w*|mejora\w*|mejorar\w*|arregl\w*|ajust\w*|actualiz\w*|reemplaz\w*|quit\w*|elimin\w*|borr\w*|complet\w*|formate\w*|optim\w*)\b/.test(hay);
  if (!editVerb) return false;

  const existingDocRef = /\b(mi|mismo|misma|este|esta|ese|esa|documento|archivo|adjunto|subido|cargado|word|docx|excel|xlsx|pptx|powerpoint|pdf|tesis)\b/.test(text);
  const documentRegion = /\b(portada|caratula|titulo|encabezado|pie de pagina|indice|tabla|hoja|celda|fila|columna|diapositiva|pagina|seccion|capitulo|anexo|anexos|apendice)\b/.test(text);
  const preservation = /\b(sin cambiar|no cambies|no modificar lo demas|mismo word|mismo documento|conservar|preservar|mantener)\b/.test(text);
  const explicitFreshDeliverable = /\b(?:genera(?:r|me)?|crea(?:r|me)?|haz(?:me)?|realiz(?:a|ar|ame)?|dame|prepara(?:r|me)?|redacta(?:r|me)?|elabora(?:r|me)?)\b[^.?!]{0,160}\b(?:un\s+|una\s+|el\s+|la\s+)?(?:word|docx|documento|informe|reporte|tesis|ppt|pptx|powerpoint|presentaci[oó]n|diapositivas?)\b/.test(text);
  if (explicitFreshDeliverable && !/\b(mi|mismo|misma|este|esta|ese|esa|adjunto|subido|cargado)\b/.test(text) && !documentRegion && !preservation) return false;
  return existingDocRef || documentRegion || preservation;
}

let sourcePreservingEditMod = null;
function isSourcePreservingEdit(requestText, files) {
  try {
    if (!sourcePreservingEditMod) {
      sourcePreservingEditMod = require('../source-preserving-document-edit');
    }
    return sourcePreservingEditMod.isSourcePreservingEditRequest(requestText, Array.isArray(files) ? files : []);
  } catch {
    return isSourcePreservingEditLight(requestText, files);
  }
}

const PALETTES = {
  academic: {
    id: 'academic',
    label: 'Academic',
    colors: { primary: '#17324D', surface: '#FFFFFF', neutral: '#E5E7EB', accent: '#7F1D1D' },
  },
  business: {
    id: 'business',
    label: 'Business',
    colors: { primary: '#0F172A', surface: '#F8FAFC', neutral: '#475569', accent: '#059669', warning: '#D97706' },
  },
  pitch: {
    id: 'pitch',
    label: 'Pitch',
    colors: { primary: '#111827', surface: '#FFFFFF', accent: '#F97316', secondary: '#06B6D4' },
  },
  tesis_upn: {
    id: 'tesis_upn',
    label: 'Tesis UPN',
    colors: { primary: '#102A43', surface: '#FFF7ED', neutral: '#CBD5E1', accent: '#C2410C' },
  },
};

function compactText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function wordCount(value) {
  const text = compactText(value);
  if (!text) return 0;
  return text.split(/\s+/).filter(Boolean).length;
}

function estimateWords({ goal, displayGoal, finalText } = {}) {
  const existingWords = wordCount(finalText);
  if (existingWords) return existingWords;

  const text = `${goal || ''} ${displayGoal || ''}`;
  let estimate = Math.max(180, wordCount(text) * 22);
  if (LONG_DELIVERABLE_RE.test(text)) estimate += 650;
  if (/\b(10|15|20|30|40|50|\d+\s+(p[aá]ginas|hojas|slides?|diapositivas?|art[ií]culos|fuentes))\b/i.test(text)) estimate += 550;
  if (/\b(paso a paso|conclusiones|referencias|bibliograf[ií]a|metodolog[ií]a|resultados)\b/i.test(text)) estimate += 350;
  return estimate;
}

/**
 * True when the user wants a NEW PowerPoint deck (not a surgical edit of an
 * uploaded .pptx). PDF/Word/images may be attached as *sources*, but the
 * deliverable is a fresh .pptx — never "preserve PDF + annexes".
 *
 * Live bug: "realiza una ppt profesional en 30 ppts de la tesis.pdf" was
 * routed through source-preserving PDF edit and returned the PDF with a
 * generic annex page in under a second.
 */
function wantsNewPresentationDeliverable(text) {
  const t = normalizeIntentText(text);
  if (!t) return false;
  const deckNoun = /\b(?:ppt|pptx|ppts?|power\s*point|powerpoint|presentaci[oó]n(?:es)?|diapositivas?|slides?|deck)\b/.test(t);
  if (!deckNoun) return false;
  // "agrega 5 ppts más en estas mismas/mimas diapositivas" is an EDIT of the
  // attached deck, not "create 5 new PowerPoints". The live bug routed that
  // through docintel + a fresh deck instead of source-preserving add_slide.
  const addMoreSlides = /\b(?:agreg\w*|anad\w*|insert\w*|inclu\w*|incorpor\w*)\s+\d+\s+(?:ppt|ppts?|slides?|diapositiv\w*|laminas?)\s+m[aá]s\b/.test(t);
  const sameDeckCue = /\b(?:estas?|estos?|mism[oa]s?|mim[oa]s)\s+(?:ppt|pptx|ppts?|powerpoint|presentaci[oó]n|diapositiv\w*|laminas?)\b/.test(t)
    || /\ben\s+(?:estas?|estos?|la|el|mi)\s+(?:mism[oa]s?|mim[oa]s\s+)?(?:ppt|pptx|diapositiv\w*|presentaci[oó]n)\b/.test(t)
    || /##\s*\S{1,200}\.(?:pptx?|ppt)\b/.test(t);
  if (addMoreSlides || sameDeckCue) return false;
  // Explicit edit of an existing deck → not a *new* deliverable.
  const editExistingDeck = /\b(?:mi|mismo|misma|este|esta|ese|esa|estas|estos)\s+(?:ppt|pptx|ppts?|power\s*point|powerpoint|presentaci[oó]n|diapositiv\w*)\b/.test(t)
    || /\b(?:edita|modifica|corrige|actualiza|cambia|mejora|reemplaza|borra|elimina|agrega|inserta|anade)\b[^.?!]{0,120}\b(?:(?:en|de|del|la|el|mi|este|esta|estas|mism\w*|mim\w*)\s+)?(?:ppt|pptx|ppts?|powerpoint|presentaci[oó]n|diapositiv\w*)\b/.test(t)
    || /\b(?:en|de)\s+(?:la\s+)?diapositiva\s+\d+\b/.test(t);
  if (editExistingDeck) return false;
  const createVerb = /\b(?:genera(?:r|me)?|crea(?:r|me)?|haz(?:me)?|realiz(?:a|ar|ame|arlo|arla)?|elabora(?:r|me)?|prepara(?:r|me)?|arma(?:r|me)?|dise[nñ]a(?:r|me)?|dame|devu[eé]lv(?:e|eme|elo)|entr[eé]ga(?:r|me)?|quiero|necesito|construy(?:e|a|e)\w*)\b/.test(t);
  const slideCount = /\b\d+\s*(?:ppt|ppts?|diapositivas?|slides?)\b/.test(t)
    || /\ben\s+\d+\s*(?:ppt|ppts?|diapositivas?|slides?)\b/.test(t)
    || /\b(?:de|con)\s+\d+\s*(?:ppt|ppts?|diapositivas?|slides?)\b/.test(t);
  return createVerb || slideCount;
}

function detectFormat(text, requestedFormat) {
  const explicitWordOutput = WORD_OUTPUT_COMMAND_RE.test(text) && !WORD_SOURCE_TO_OTHER_FORMAT_RE.test(text);
  if (explicitWordOutput) return 'docx';
  const requested = compactText(requestedFormat).toLowerCase().replace(/^\./, '');
  if (['docx', 'xlsx', 'pptx', 'pdf'].includes(requested)) return requested;
  // New-deck creation always wins over "pdf" / "tesis" tokens in the prompt
  // (those are sources, not the output format).
  if (wantsNewPresentationDeliverable(text)) return 'pptx';
  const explicitDeck = EXPLICIT_DECK_OUTPUT_RE.test(text);
  const explicitPdf = EXPLICIT_PDF_OUTPUT_RE.test(text);
  const explicitSheet = EXPLICIT_SHEET_OUTPUT_RE.test(text);
  const explicitWord = EXPLICIT_WORD_OUTPUT_RE.test(text) && !WORD_SOURCE_TO_OTHER_FORMAT_RE.test(text);
  if (explicitDeck && !explicitWord) return 'pptx';
  if (explicitPdf && !explicitWord) return 'pdf';
  if (explicitSheet && !explicitWord) return 'xlsx';
  if (explicitWord) return 'docx';
  if (SHEET_RE.test(text)) return 'xlsx';
  if (DECK_RE.test(text)) return 'pptx';
  if (PDF_RE.test(text)) return 'pdf';
  if (WORDISH_RE.test(text) || LONG_DELIVERABLE_RE.test(text)) return 'docx';
  return 'docx';
}

function detectTemplate(text, format) {
  if (/\b(upn|tesis upn)\b/i.test(text)) return 'tesis_upn';
  if (/\b(tesis|acad[eé]mic|paper|art[ií]culo|apa|universidad|investigaci[oó]n)\b/i.test(text)) return 'academic';
  if (format === 'xlsx') return 'business';
  if (format === 'pptx' || /\b(pitch|startup|inversionistas?|ventas|marca|marketing)\b/i.test(text)) return 'pitch';
  return 'business';
}

function detectComplexity(text, estimatedWords) {
  if (estimatedWords >= 1800 || /\b(extremadamente|avanzado|corporativo|varias hojas|formulas|validaciones|automatizaci[oó]n)\b/i.test(text)) return 'high';
  if (estimatedWords >= 900 || LONG_DELIVERABLE_RE.test(text)) return 'standard';
  return 'simple';
}

// Classification is intentionally driven by the user's request text only.
// The assistant's draft answer can mention "documento", "informe" or
// "tabla" while answering a plain question, and matching on that text
// would auto-promote conversational turns to doc_required.
function attachmentKindsFrom(files = [], fileMetadata = []) {
  const fromMeta = classifyAttachmentKinds(fileMetadata);
  if (fromMeta.total > 0) return fromMeta;
  return classifyAttachmentKinds(files);
}

function classifyMode(requestText, estimatedWords, format, files = [], options = {}) {
  if (options.transcriptionOnly || options.chatOnlyDirective) return 'chat_only';
  if (isAttachedFactQuestion(requestText, files)) return 'chat_only';
  // “El Word” may name the source. A comparison is not a request for an
  // automatic Word just because the file format is mentioned.
  if (Array.isArray(files) && files.length && isReviewOnlyRequest(options.userRequest || requestText)) return 'chat_only';
  if (isSoftwareBuildRequest(requestText) && !isExplicitDocumentRequest(requestText)) {
    return 'chat_only';
  }
  const documentUnderstanding = DOCUMENT_UNDERSTANDING_RE.test(requestText);
  // «transcribir en un docuemnto word»: a typo-tolerant explicit file output
  // (shared detector) counts as much as a correctly spelled one.
  const typoTolerantFileFormat = Boolean(options.transcriptionToFile);
  const explicitOutput = EXPLICIT_DOCUMENT_OUTPUT_RE.test(requestText) || typoTolerantFileFormat;
  const explicitFileFormat = typoTolerantFileFormat
    || EXPLICIT_WORD_OUTPUT_RE.test(requestText)
    || EXPLICIT_SHEET_OUTPUT_RE.test(requestText)
    || EXPLICIT_DECK_OUTPUT_RE.test(requestText)
    || EXPLICIT_PDF_OUTPUT_RE.test(requestText);
  // "Revisa y dime los riesgos" asks for feedback. A word like "resumen"
  // inside the question must not force an automatic Word on policy rebuild.
  if (Array.isArray(files) && files.length && !explicitOutput && !explicitFileFormat
    && isReadOnlyDocumentReview(options.userRequest || requestText)) return 'chat_only';
  // "resume el Word adjunto en el chat" is an explicit chat answer, even
  // if a source-preserving edit heuristic would otherwise fire.
  if (/\ben\s+el\s+chat\b/i.test(requestText) && !explicitOutput) {
    return 'chat_only';
  }
  if (Array.isArray(files) && files.length > 0 && SOURCE_MAP_CHAT_RE.test(requestText) && !explicitFileFormat) {
    return 'chat_only';
  }
  // A source-preserving edit needs an actual source file to preserve. Without
  // an attachment, transform phrasings like "resume el word" are read/answer
  // intent, not an edit, and must fall through to the inquiry short-circuit
  // below (otherwise they wrongly auto-generate a brand-new document).
  // «resume el documento en 3 líneas» / «dame un resumen en un solo párrafo»:
  // a summary the user scoped that short is a chat answer, never a Word —
  // decided before the source-preserving heuristic can claim the file.
  if (Array.isArray(files) && files.length > 0 && DOCUMENT_SYNTHESIS_RE.test(requestText) && BREVITY_RE.test(requestText) && !explicitFileFormat) {
    return 'chat_only';
  }
  if (Array.isArray(files) && files.length > 0 && isSourcePreservingEdit(requestText, files)) return 'doc_required';
  // Read/inquiry intent about a doc the user already shared in a
  // prior turn must short-circuit BEFORE the WORDISH/SHEET/DECK/PDF
  // check below — otherwise "cuál es el título del word?" matches
  // WORDISH on the literal "word" and gets promoted to doc_required,
  // generating a brand-new DOCX instead of answering the question.
  if (DOCUMENT_INQUIRY_RE.test(requestText) && !explicitOutput) {
    return 'chat_only';
  }
  if (documentUnderstanding && !explicitOutput) {
    // Uploaded Office/PDF + "dame un resumen" / "análisis" must produce a
    // downloadable file. The live failure was a finished task that only
    // painted the chat summary — the Word card never appeared.
    // Short questions ("qué dice el PDF") stay in chat.
    // Image-only attachments are vision Q&A: the user asked for a paragraph
    // in chat, not a generated Word. Forcing doc_required made finalize
    // demand create_document + verify_artifact and ended in verification_failed.
    const kinds = attachmentKindsFrom(files, options.fileMetadata);
    const onlyImages = kinds.total > 0 && kinds.documentCount === 0 && kinds.imageCount > 0;
    if (onlyImages && !explicitFileFormat) {
      return 'chat_only';
    }
    if (Array.isArray(files) && files.length > 0 && DOCUMENT_SYNTHESIS_RE.test(requestText)) {
      return 'doc_required';
    }
    return estimatedWords >= 900 || LONG_DELIVERABLE_RE.test(requestText) ? 'doc_suggested' : 'chat_only';
  }
  if (Array.isArray(files) && files.length > 0 && !explicitOutput) {
    return estimatedWords >= 900 || LONG_DELIVERABLE_RE.test(requestText) ? 'doc_suggested' : 'chat_only';
  }
  // «presupuesto 120», «¿qué es un PDF?», «no quiero un Word»: the words of a document, and nobody asks for one.
  const explicitDocument = (WORDISH_RE.test(requestText) || SHEET_RE.test(requestText) || DECK_RE.test(requestText) || PDF_RE.test(requestText))
    && asksForAFile(options.userRequest || requestText);
  // «transcribe en un docuemnto exel»: the strict SHEET/DECK/PDF regexes miss
  // the misspelled format word, but the typo-tolerant detector already knows
  // the user asked for a file — this is a required deliverable, not chat.
  if (explicitDocument || typoTolerantFileFormat) return 'doc_required';
  if (estimatedWords >= 900) return 'doc_suggested';
  if (estimatedWords >= 500 || LONG_DELIVERABLE_RE.test(requestText)) return 'doc_suggested';
  if (format !== 'docx' && estimatedWords >= 300) return 'doc_suggested';
  return 'chat_only';
}

function hasExplicitDocumentOutputRequest(value) {
  return EXPLICIT_DOCUMENT_OUTPUT_RE.test(compactText(value));
}

// Motivos que declaran explícitamente que el documento es opcional / no
// automático. Si uno de estos aparece junto a mode:"doc_required" hay una
// contradicción: la política dice "sugerir" pero los flags fuerzan.
const SUGGESTION_REASON_RE = /no\s+autom[aá]tic|sugerid|opcional/i;
const VALID_MODES = new Set(['chat_only', 'doc_suggested', 'doc_required']);

// Punto único de coherencia para cualquier documentPolicy, venga del builder,
// del payload del cliente o de estado persistido. Garantiza invariantes para
// que `mode`, `autoGenerate` y `reason` no puedan volver a divergir:
//   1. doc_required  ⇒ autoGenerate:true  (entregable impuesto)
//   2. todo lo demás ⇒ autoGenerate:false (sugerencia/chat, requiere usuario)
//   3. un reason que menciona "no automático"/"sugerido"/"opcional" es
//      incompatible con doc_required: la intención declarada (sugerir) gana y
//      degrada el modo a doc_suggested.
function normalizeDocumentPolicyCoherence(policy) {
  if (!policy || typeof policy !== 'object') return policy;
  let mode = VALID_MODES.has(policy.mode) ? policy.mode : 'chat_only';
  const reason = typeof policy.reason === 'string' ? policy.reason : '';
  if (mode === 'doc_required' && SUGGESTION_REASON_RE.test(reason)) {
    mode = 'doc_suggested';
  }
  const autoGenerate = mode === 'doc_required';
  if (mode === policy.mode && autoGenerate === policy.autoGenerate) {
    return policy;
  }
  return { ...policy, mode, autoGenerate };
}

function hasChatOnlyDirective(value) {
  return CHAT_ONLY_DIRECTIVE_RE.test(compactText(value));
}

function buildDocumentDeliveryPolicy({
  goal,
  displayGoal,
  finalText,
  files = [],
  fileMetadata = [],
  requestedFormat = null,
} = {}) {
  const requestText = compactText(`${goal || ''} ${displayGoal || ''}`);
  // `text` mixes request + draft answer and is only used for descriptive
  // signals (template / table hints / complexity). Routing-critical
  // decisions (format, mode) must come from `requestText` so the
  // assistant's wording can never promote a chat turn to doc_required.
  const text = compactText(`${requestText} ${finalText || ''}`);
  // Shared detector (message-attachments): tolerates «docuemnto word» etc.
  const transcriptionToFile = transcriptionToFileFormat(requestText);
  const transcriptionOnly = TRANSCRIPTION_RE.test(requestText) && !transcriptionToFile && !EXPLICIT_TRANSCRIPTION_OUTPUT_RE.test(requestText);
  const chatOnlyDirective = hasChatOnlyDirective(requestText);
  const explicitOutput = hasExplicitDocumentOutputRequest(requestText);
  const sourceMapChat = Array.isArray(files) && files.length > 0 && SOURCE_MAP_CHAT_RE.test(requestText)
    && !(
      EXPLICIT_WORD_OUTPUT_RE.test(requestText)
      || EXPLICIT_SHEET_OUTPUT_RE.test(requestText)
      || EXPLICIT_DECK_OUTPUT_RE.test(requestText)
      || EXPLICIT_PDF_OUTPUT_RE.test(requestText)
    );
  const documentUnderstanding = DOCUMENT_UNDERSTANDING_RE.test(requestText);
  const estimated = estimateWords({ goal, displayGoal, finalText });
  const format = transcriptionToFile || detectFormat(requestText, requestedFormat);
  const template = detectTemplate(text, format);
  const mode = classifyMode(requestText, estimated, format, Array.isArray(files) ? files : [], {
    transcriptionOnly,
    transcriptionToFile,
    chatOnlyDirective,
    fileMetadata,
    userRequest: displayGoal || goal,
  });
  const tableSignals = SHEET_RE.test(text);
  const complexity = detectComplexity(text, estimated);
  const reason = (() => {
    if (transcriptionOnly) return 'Solicitud de transcripción literal; se responde en chat salvo que el usuario pida un archivo.';
    if (chatOnlyDirective) return 'El usuario pidio responder en chat y no generar archivos.';
    if (sourceMapChat) return 'Solicitud de mapa de fuentes sobre adjuntos; se responde en chat y no se genera archivo.';
    if (
      DOCUMENT_UNDERSTANDING_RE.test(requestText)
      && !EXPLICIT_DOCUMENT_OUTPUT_RE.test(requestText)
      && mode !== 'doc_required'
    ) {
      return 'Solicitud de analisis documental; se responde primero en chat y se sugiere documento solo si hace falta.';
    }
    if (mode === 'chat_only') return 'Respuesta conversacional corta; no requiere archivo.';
    // Los motivos de "sugerencia" (documento opcional, no automático) deben
    // quedar confinados a doc_suggested. Si se filtran a doc_required el
    // reason contradice autoGenerate:true. Por eso se resuelven aquí, antes
    // de los motivos imperativos de doc_required.
    if (mode === 'doc_suggested') {
      return estimated >= 900
        ? 'Respuesta prevista extensa; documento sugerido, no automatico.'
        : 'La respuesta tiene suficiente densidad para sugerir un documento profesional.';
    }
    // mode === 'doc_required': entregable impuesto. El motivo nunca debe
    // insinuar opcionalidad para no divergir de autoGenerate:true.
    if (format === 'xlsx') return 'Solicitud tabular/de datos; Excel requerido.';
    if (format === 'pptx') return 'Solicitud de presentación; PowerPoint requerido.';
    if (format === 'pdf') return 'Solicitud imprimible/formal; PDF requerido.';
    return 'Entregable documental explícito; Word requerido.';
  })();

  return normalizeDocumentPolicyCoherence({
    mode,
    format,
    template,
    complexity,
    reason,
    autoGenerate: mode === 'doc_required',
    thresholds: {
      wordCount: wordCount(finalText),
      estimatedWords: estimated,
      tableSignals,
      fileCount: Array.isArray(files) ? files.length : 0,
      transcriptionOnly,
      explicitOutput,
      chatOnlyDirective,
      documentUnderstanding,
    },
    palette: PALETTES[template] || PALETTES.business,
  });
}

module.exports = {
  PALETTES,
  buildDocumentDeliveryPolicy,
  isAttachedFactQuestion,
  normalizeDocumentPolicyCoherence,
  detectComplexity,
  detectFormat,
  detectTemplate,
  estimateWords,
  hasChatOnlyDirective,
  hasExplicitDocumentOutputRequest,
  wantsNewPresentationDeliverable,
  wordCount,
};
