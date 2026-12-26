'use strict';

/**
 * Software vs document routing.
 *
 * "créame una web de ventas" is a software/code deliverable (HTML/CSS/JS or
 * a small app), not a Document Sandbox Word/PDF. True document asks
 * ("rédactame un informe de ventas en Word") still win.
 *
 * Domain phrases like "datos de ventas" or "copy de ventas para el brochure"
 * must not force the coding plane.
 */

function normalize(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const CREATE_RE = /\b(crea(?:r|me)?|haz(?:me)?|genera(?:r|me)?|desarrolla(?:r|me)?|programa(?:r|me)?|construye(?:r|me)?|implementa(?:r|me)?|disena(?:r|me)?|maqueta(?:r|me)?|arma(?:r|me)?|build|make|develop|quiero|necesito)\b/;

const SOFTWARE_NOUN_RE = /\b(sitio web|pagina web|website|webpage|landing page|landing|web app|aplicacion web|aplicacion|ecommerce|e-commerce|tienda online|saas|software|app|(?:una|un|mi)\s+web|web\s+(?:de|para|app|con)|pagina(?:\s+(?:de|para))\s+\w+)\b/;

const OFFICE_FORMAT_RE = /\b(word|docx|pdf|excel|xlsx|pptx?|powerpoint|power\s*point)\b/;

const DOCUMENT_NOUN_RE = /\b(informe|ensayo|reporte|tesis|monografia|brochure|folleto|propuesta|contrato|manual|documento|presentacion|diapositivas?|copy)\b/;

const COPY_OR_DATA_RE = /\b(datos de ventas|copy de ventas|analisis de ventas|tabla de ventas|cifras de ventas|copy\b.{0,40}\bbrochure|copy\b.{0,40}\bfolleto)\b/;

const DIAGRAM_RE = /\b(diagrama|mermaid|organigrama|grafico|grafica|chart|uml|swot|foda|mapa mental)\b/;

const STACK_DELIVERABLE_RE = /\b(app web|web app|sitio web|pagina web|landing|e-?commerce|tienda online)\b/;
const STACK_HINT_RE = /\b(next\.?js|react|tailwind|html|css|javascript|typescript|vite)\b/;

function isCopyOrDataAsk(text) {
  return COPY_OR_DATA_RE.test(normalize(text));
}

function isExplicitDocumentRequest(text) {
  const n = normalize(text);
  if (!n) return false;
  if (/\b(?:en|como|a|formato)\s+(?:un\s+|una\s+|el\s+|la\s+)?(?:word|docx|pdf|excel|xlsx|pptx?|powerpoint|documento\s+word)\b/.test(n)) {
    return true;
  }
  if (OFFICE_FORMAT_RE.test(n) && (CREATE_RE.test(n) || DOCUMENT_NOUN_RE.test(n))) {
    return true;
  }
  if (CREATE_RE.test(n) && DOCUMENT_NOUN_RE.test(n) && !SOFTWARE_NOUN_RE.test(n)) {
    return true;
  }
  return false;
}

function isSoftwareBuildRequest(text) {
  const n = normalize(text);
  if (!n) return false;
  if (isCopyOrDataAsk(n)) return false;
  if (DIAGRAM_RE.test(n)) return false;
  if (isExplicitDocumentRequest(n)) return false;
  if (CREATE_RE.test(n) && SOFTWARE_NOUN_RE.test(n)) return true;
  return STACK_DELIVERABLE_RE.test(n) && STACK_HINT_RE.test(n);
}

function shouldBlockOfficeCreateDocument(filename, requestText) {
  const ext = String(filename || '').toLowerCase().replace(/^.*\./, '');
  if (!/^(docx|xlsx|pptx|pdf)$/.test(ext)) return false;
  return isSoftwareBuildRequest(requestText) && !isExplicitDocumentRequest(requestText);
}

const E_SOFTWARE_CODE = 'E_SOFTWARE_CODE';

function softwareCodeBlockMessage() {
  return `${E_SOFTWARE_CODE}: esta solicitud pide software con codigo real (HTML/CSS/JS o una app), no un Word/PDF. Usa create_artifact tipo html o archivos .html/.css/.js.`;
}

module.exports = {
  normalize,
  isCopyOrDataAsk,
  isExplicitDocumentRequest,
  isSoftwareBuildRequest,
  shouldBlockOfficeCreateDocument,
  E_SOFTWARE_CODE,
  softwareCodeBlockMessage,
};


// A clear software task starts in the chat itself. This is turn intent, not
// authorization: the server still verifies account, chat and project ownership.
const CODE_ACTION_RE = /\b(?:crea(?:r|me|nos)?|crees|haz(?:me)?|hagas|genera(?:r|me)?|desarrolla(?:r|me)?|desarrolles|construye|construyas|implementa(?:r)?|implementes|programa(?:r)?|corrige|corregir|arregla(?:r)?|repara(?:r)?|edita(?:r)?|modifica(?:r)?|cambia(?:r)?|refactoriza(?:r)?|optimiza(?:r)?|anade|agrega|depura(?:r)?|revisa(?:r)?|verifica(?:r)?|analiza(?:r)?|prueba(?:r)?|ejecuta(?:r)?|clona(?:r)?|abre|abrir|build|create|make|develop|fix|debug|review|inspect|test|refactor|update|implement|clone|open)\b/;
const CODE_CONTEXT_RE = /\b(?:codigo|source code|codebase|repositorio|repo|github|software|sofware|aplicacion|app|web|website|backend|frontend|fullstack|full stack|api|endpoint|script|funcion|function|componente|component|programa|javascript|typescript|python|react|next\.?js|vue|svelte|django|flask|rust|golang|java|c\+\+)\b/;
const SENSITIVE_PROJECT_LABEL_RE = /\b(?:sk[-_]|rk_(?:live|test)_|pk_(?:live|test)_|gh[pousr]_|github_pat_|xox[abprs]-|AKIA|ASIA|AIza|Bearer\s|Basic\s|eyJ[\w-]{8,}\.|BEGIN\s+(?:RSA\s+|OPENSSH\s+)?PRIVATE\s+KEY)|[a-z]:\/\/[^\s/@]+:[^\s/@]+@/i;
const CODE_CREATE_RE = /\b(?:crea(?:r|me|nos)?|crees|genera(?:r|me)?|haz(?:me)?|desarrolla(?:r|me)?|programa(?:r|me)?|construye|build|create|make|develop)\b/;
const SOURCE_FILE_RE = /\b[\w.-]+\.(?:[cm]?[jt]sx?|py|rb|rs|go|java|kt|swift|c|cpp|cs|h|html|css|scss|sql|sh)\b/;
const NON_SOFTWARE_CODE_RE = /\b(?:codigo|code)\s+(?:qr|postal|de\s+(?:verificacion|seguridad|acceso|descuento|seguimiento|activacion|barras|whatsapp))\b/;
const CODE_FOLLOWUP_RE = /\b(?:continua|continuar|sigue|prosigue|arregla|corrige|cambia|anade|agrega|quita|elimina|modifica|actualiza|hazlo|prueba|ejecuta|implementa|refactoriza|optimiza|revisa|verifica|instala|configura|publica|despliega|deploy|fix|update|continue|run|test|add|remove)\b/;
const WORKSPACE_EDIT_ACTION_RE = /\b(?:pon(?:le|me)?|anade(?:le|lo|la|los|las)|agrega(?:le|lo|la|los|las)|conecta|integra|haz)\b/;
const WORKSPACE_EDIT_TARGET_RE = /\b(?:fondo|colores?|diseno|interfaz|botones?|pantallas?|carrito|login|inicio de sesion|base de datos|autenticacion|registro|menu|navegacion|formularios?)\b/;
const WORKSPACE_APPEARANCE_RE = /^(?:(?:por favor|ahora)\s+)*(?:(?:quiero|necesito)\s+)?que\s+(?:se\s+vea|luzca|sea)\s+(?:(?:un\s+poco\s+)?mas\s+)?(?:modern[oa]|limpi[oa]|minimalista|elegante|profesional|clar[oa]|oscur[oa]|azul|rojo|verde|blanco|negro)\b/;
const EXPLANATION_ONLY_RE = /^(?:(?:por favor|quiero saber|necesito saber|dime)\s+)*(?:explica(?:me)?|ensena(?:me)?|que es|que significa|como (?:se |puedo |puede |funciona|crear|programar)|how (?:to|does)|what (?:is|does)|tutorial|pasos para)\b/;
const NEGATED_CODE_RE = /\b(?:no\s+(?:(?:quiero|necesito)\s+que\s+)?(?:crees|hagas|edites|modifiques|cambies|programes|construyas|pongas|conectes|integres|anadas|agregues)|(?:do not|don't)\s+(?:create|build|edit|modify|change))\b/;
const WORKSPACE_REUSE_CONSTRAINT_RE = /\b(?:no\s+(?:(?:quiero|necesito)\s+que\s+)?(?:crees|hagas|construyas)\s+(?:otro|un\s+nuevo)\s+proyecto|(?:do not|don't)\s+(?:create|build)\s+(?:another|a\s+new)\s+project)\b/g;
// In a project with Coding open, «un botón para exportar a PDF» is a feature and «hazme un Excel» is still a document.
const OWN_DOCUMENT_RE = /^(?:(?:por favor|ahora|oye)\s+)*(?:crea|genera|haz|prepara|redacta|elabora|exporta|convierte|pasa|pon|dame|quiero|necesito)(?:r|me|lo|la|melo|mela)?\s+(?:(?:esto|eso|todo|un|una|el|la|en|a|nuevo|nueva)\s+)*(?:(?:archivo|documento|hoja|reporte|informe|tabla)\s+(?:(?:de|en)\s+)?)?(?:word|docx|pdf|excel|xlsx|pptx?|powerpoint|presentacion|diapositivas?|informe|documento)\b/;
const FILE_WORK_RE = /\b(?:resum|transcri|traduc|subtitul|summar|translat)\w*/;
const OFFICE_FILE_RE = /\b(?:word|docx|excel|xlsx|powerpoint|pptx?|pdf|documento|presentacion|diapositivas?)\b/;
const BUILDS_FROM_RE = /\b(?:implementa|crea|haz|programa|construye|desarrolla|maqueta|usa|integra|aplica|sigu|segun|basa|como)\w*/;

// «hola», «ok, gracias», «¿cómo estás?» are courtesy, never work. With Coding open on a project, «sí», «dale», «no» or
// «ok» answer what the assistant has just asked.
const COURTESY_RE = /^(?:(?:hola+|holi|hi|hey|hello|buenas(?: tardes| noches)?|buenos dias|(?:(?:muchas|mil) )?gracias|thanks|ty|adios|bye|chao|chau|hasta luego|saludos|de nada|np|que tal|como (?:estas|vas|andas)|quien eres|ok(?:ay|ey|a)?|vale|perfecto|listo|genial|entendido|si|sip|yes|yeah|no|nop|dale|claro|de acuerdo)(?: |$))+$/;
const ANSWER_RE = /^(?:ok(?:ay|ey|a)?|vale|perfecto|listo|genial|entendido| )+$|\b(?:si|sip|yes|yeah|no|nop|dale|claro|de acuerdo)\b/;

function words(text) {
  return normalize(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** «sí», «dale», «no», «ok»: nothing but an answer. */
function isAnswer(text) {
  const said = words(text);
  return COURTESY_RE.test(said) && ANSWER_RE.test(said);
}

function stripFencedCode(text) {
  return text.replace(/(`{3,}(?!`)|~{3,}(?!~))[^\r\n]*\r?\n[\s\S]*?(?:\1|$)/g, ' ');
}

function chatGithubRepository(text) {
  const raw = stripFencedCode(String(text || ''));
  const url = /(?:^|[\s(<"'])(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9][A-Za-z0-9._-]{0,38})\/([A-Za-z0-9._-]{1,100})/i.exec(raw);
  const named = url || /\b(?:repo(?:sitorio)?|github|pr\s+en|pull request\s+en)\s+(?:de\s+|en\s+)?([A-Za-z0-9][A-Za-z0-9_-]{0,38})\/([A-Za-z0-9._-]{1,100})/i.exec(raw);
  if (!named) return null;
  const owner = named[1];
  const repo = named[2].replace(/\.git$/i, '').replace(/[.,]+$/, '');
  if (!repo || owner.includes('..') || repo.includes('..') || /^(?:settings|login|signup|features|topics)$/i.test(owner)) return null;
  return `https://github.com/${owner}/${repo}`;
}

function codingProjectName(text, repositoryUrl = null) {
  const raw = String(text || '');
  if (SENSITIVE_PROJECT_LABEL_RE.test(raw) || SENSITIVE_PROJECT_LABEL_RE.test(repositoryUrl || '')) return 'Proyecto de código';
  if (require('../../utils/secret-redactor').redactString(raw) !== raw) return 'Proyecto de código';
  if (repositoryUrl) return repositoryUrl.split('/').slice(-2).join('/').slice(0, 80);
  // A label, never an excerpt containing source code, URLs or credentials.
  const safe = String(text || '').split(/```/)[0]
    .replace(/https?:\/\/\S+|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, '')
    .split(/\b(?:api[_ -]?key|token|password|secret|clave|contrasena|contraseña)\b/i)[0]
    .replace(/[\r\n]+/g, ' ').trim();
  const named = /\b(?:llamad[ao]|nombre|named|called)\s+["“']([^"”'\n]{1,64})["”']/i.exec(safe);
  const product = /\b(?:sitio web|p[aá]gina web|web app|app web|aplicaci[oó]n web|tienda online|landing page|landing|e-?commerce|software|aplicaci[oó]n|app|web|api|script)\b(?:\s+(?:de|para)\s+[^,;.!?:]{1,65})?/i.exec(safe);
  const candidate = (named?.[1] || product?.[0] || 'Proyecto de código')
    .split(/\s+(?:con|usando|utilizando|que|y\s+(?:crea|genera|necesito|quiero|backend|frontend))\b/i)[0]
    .replace(/[<>\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return candidate ? candidate[0].toUpperCase() + candidate.slice(1) : 'Proyecto de código';
}

function detectCodingIntent(text, options = {}) {
  const none = { active: false, kind: null, projectName: null, repositoryUrl: null };
  const raw = String(text || '');
  const hasInlineCode = /```(?:javascript|typescript|jsx|tsx|js|ts|python|py|ruby|rb|rust|rs|golang|go|java|kotlin|kt|swift|c|cpp|csharp|cs|php|html|css|scss|sql|bash|sh|shell|json|yaml|yml)\s*\r?\n[\s\S]*?```/i.test(raw);
  // Source-code comments and strings are task data, never routing instructions.
  const normalizedPrompt = normalize(stripFencedCode(raw));
  const n = options.hasWorkspace ? normalizedPrompt.replace(WORKSPACE_REUSE_CONSTRAINT_RE, ' ').trim() : normalizedPrompt;
  // Coding is open on a project: what the words alone do not tell is about it too.
  const inProject = options.coding === true && options.hasWorkspace === true;
  if ((!n && !(inProject && raw.trim())) || options.modality) return none;
  // Greetings, instructions about documents and explicit educational asks
  // never create a cloud project, including inside an existing coding chat.
  if (COURTESY_RE.test(words(n)) && !(inProject && isAnswer(n))) return none;
  if (/\b(?:api[ _-]?key|clave de api|token de acceso|contrasena)\b/.test(n) && !/\b(?:app|aplicacion|software|web|backend|frontend|codigo|repositorio|script)\b/.test(n) && !options.hasWorkspace) return none;
  if (!inProject && (EXPLANATION_ONLY_RE.test(n) || NEGATED_CODE_RE.test(n) || NON_SOFTWARE_CODE_RE.test(n))) return none;
  const buildsDocumentSoftware = /\b(?:app|aplicacion|software|web)\s+(?:para|que)\b/.test(n) && CODE_ACTION_RE.test(n);
  const targetsSoftware = /\b(?:app|aplicacion|software|sofware|backend|frontend|web|script|codigo|repositorio|api)\b/.test(n) && CODE_ACTION_RE.test(n);
  if (inProject) {
    if (OWN_DOCUMENT_RE.test(n) && !buildsDocumentSoftware) return none;
    if (options.hasAttachments && (FILE_WORK_RE.test(n) || (OFFICE_FILE_RE.test(n) && !BUILDS_FROM_RE.test(n)))) return none;
  } else {
    if ((isExplicitDocumentRequest(n) && !buildsDocumentSoftware) || (DIAGRAM_RE.test(n) && !targetsSoftware) || isCopyOrDataAsk(n)) return none;
    if (DOCUMENT_NOUN_RE.test(n) && !targetsSoftware) return none;
  }
  if (/\b(?:crea|genera|hazme)\b\s+(?:(?:una?|la|el)\s+)?(?:imagen|video|musica|cancion|audio|voz)\b/.test(n)) return none;
  const repositoryUrl = chatGithubRepository(text);
  const action = CODE_ACTION_RE.test(n);
  const repoAsk = /\b(?:repo(?:sitorio)?|github|pull request|pr)\b/.test(n);
  const codeAsk = CODE_CONTEXT_RE.test(n) || SOURCE_FILE_RE.test(n) || hasInlineCode;
  let kind = null;
  if (action && (repositoryUrl || repoAsk)) kind = 'repository';
  else if (isSoftwareBuildRequest(n) || (buildsDocumentSoftware && action) || (CODE_CREATE_RE.test(n) && codeAsk)) kind = 'create';
  else if (action && codeAsk) kind = /\b(?:revisa|revisar|verifica|verificar|analiza|analizar|review|inspect)\b/.test(n) ? 'review' : 'edit';
  else if (options.hasWorkspace && !options.hasAttachments && (CODE_FOLLOWUP_RE.test(n)
    || (WORKSPACE_EDIT_ACTION_RE.test(n) && WORKSPACE_EDIT_TARGET_RE.test(n))
    || WORKSPACE_APPEARANCE_RE.test(n))) kind = 'followup';
  else if (inProject) kind = 'followup';
  if (!kind) return none;
  return { active: true, kind, projectName: codingProjectName(text, repositoryUrl), repositoryUrl };
}

Object.assign(module.exports, { detectCodingIntent, isAnswer, codingProjectName, chatGithubRepository });
