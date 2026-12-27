/**
 * intent-triage — capa fina delante del LLM grande.
 *
 * Consume las señales que ya produce `buildSemanticIntentAnalysis`
 * (ambiguity_score + clarifying questions del task envelope) y decide
 * en O(ms) si el turno debe ejecutarse directo o si conviene hacer
 * una sola pregunta corta al usuario antes de gastar tokens.
 *
 * Política:
 *   score < lowThreshold  (0.5)  -> execute
 *   score >= highThreshold (0.8) -> ask  (usa pregunta heurística ya derivada)
 *   gray zone [low, high)        -> consulta a un LLM ligero (judge); fallback execute
 *
 * Tope de latencia: 400 ms por defecto. Cualquier error o timeout
 * cae silenciosamente a `execute` — el triage es nice-to-have y
 * nunca debe bloquear una respuesta.
 *
 * El módulo es puro: el `judge` se inyecta, lo que mantiene los
 * tests sin red y permite cambiar de proveedor sin tocar el callsite.
 */

const { buildClarificationOptions } = require('./clarification-options-builder');

const DEFAULTS = Object.freeze({
  lowThreshold: 0.5,
  highThreshold: 0.8,
  timeoutMs: 400,
  maxQuestionChars: 220,
});

const CLARIFICATION_OPTIONS_ENABLED = process.env.SIRAGPT_CLARIFY_OPTIONS_ENABLED !== '0';

function tryBuildOptions(analysis, prompt, recentTurns) {
  if (!CLARIFICATION_OPTIONS_ENABLED) return null;
  try {
    const result = buildClarificationOptions({ analysis, prompt, recentTurns });
    if (!result || !Array.isArray(result.options) || result.options.length < 2) return null;
    return result;
  } catch (_err) {
    return null;
  }
}

const SPANGLISH_RE = /[_]|input_under_specified|needs_clarification/i;
const CJK_TEXT_RE = /[\u3040-\u30ff\u3400-\u9fff]/;

function normalizeQuestion(raw, fallback) {
  let q = String(raw || "").trim();
  if (!q) q = String(fallback || "").trim();
  if (!q) return null;
  q = q.replace(/\s+/g, " ");
  if (SPANGLISH_RE.test(q)) {
    q = "¿Puedes dar un poco más de contexto sobre lo que esperas?";
  }
  if (q.length > DEFAULTS.maxQuestionChars) {
    q = q.slice(0, DEFAULTS.maxQuestionChars - 1).trim() + "…";
  }
  if (!/[¿?]/.test(q)) q = `¿${q.replace(/[.!]+$/, "")}?`;
  return q;
}

function pickHeuristicQuestion(analysis) {
  const envelope = analysis?.cira_task_envelope;
  const questions = envelope?.clarification_policy?.questions;
  if (Array.isArray(questions) && questions.length > 0) {
    return questions[0];
  }
  return null;
}

function clampScore(s) {
  if (typeof s !== "number" || !Number.isFinite(s)) return 0;
  if (s < 0) return 0;
  if (s > 1) return 1;
  return s;
}

// Score that drives the low / gray-zone decision (and therefore whether the
// LLM judge is consulted). The task contract's score is the calibrated one;
// the token-level score sits at ~0.62 for almost every ordinary prompt, so
// using it here would send nearly every turn to the judge (latency + cost).
function readScore(analysis) {
  const contractScore = analysis?.contract?.ambiguity_score;
  const s = typeof contractScore === "number" && Number.isFinite(contractScore)
    ? contractScore
    : analysis?.request_intelligence?.ambiguity_score;
  return clampScore(s);
}

// Score that may ESCALATE straight to a clarifying question. The contract
// score only takes the values {0.12, 0.15, 0.3, 0.45, 0.85, 1}, so it never
// flags a vague one-liner ("excel", "hazme uno", "un plan", "dame ideas"),
// while the token-level analysis does (0.85 for bare 1-3 token requests
// without files). Taking the max for the high threshold restores those asks
// without touching the gray zone.
function readEscalationScore(analysis) {
  const scores = [analysis?.contract?.ambiguity_score, analysis?.request_intelligence?.ambiguity_score]
    .filter((v) => typeof v === "number" && Number.isFinite(v))
    .map(clampScore);
  return scores.length ? Math.max(...scores) : 0;
}

// A BARE request has nothing to answer about yet: a deliverable or a generic
// verb with no topic («excel», «un plan», «dame ideas», «hazlo ya»), one of
// the vague formulas below, or input with no content («?», «123», «NULL»).
// Only bare requests may escalate on the token score: that score is 0.85 for
// ANY prompt under 3 tokens, so without this gate «buen día», «thank you»,
// «2+2» or «explícame recursión» were answered with a clarifying question.
const BARE_DELIVERABLES = new Set([
  'informe', 'informes', 'reporte', 'reportes', 'documento', 'documentos', 'doc', 'word', 'excel', 'pdf',
  'ppt', 'pptx', 'powerpoint', 'presentacion', 'presentaciones', 'diapositivas', 'slides', 'plan', 'planes',
  'hoja', 'hojas', 'calculo', 'planilla', 'planillas', 'laminas',
  'resumen', 'resumenes', 'tabla', 'tablas', 'grafico', 'graficos', 'imagen', 'imagenes', 'foto', 'fotos',
  'logo', 'logos', 'video', 'videos', 'cancion', 'canciones', 'musica', 'audio', 'idea', 'ideas', 'lista',
  'listas', 'contenido', 'material', 'texto', 'textos', 'articulo', 'ensayo', 'carta', 'correo', 'email',
  'mensaje', 'codigo', 'script', 'app', 'aplicacion', 'pagina', 'web', 'landing', 'sitio', 'report',
  'document', 'presentation', 'chart', 'image', 'picture', 'song', 'list', 'content', 'text', 'essay',
  'letter', 'code', 'page', 'website', 'site', 'summary', 'table', 'spreadsheet', 'deck',
]);
const BARE_VERBS = new Set([
  'haz', 'hazme', 'hazlo', 'hazla', 'hacer', 'hacelo', 'hace', 'crea', 'creame', 'crealo', 'crear', 'genera',
  'generame', 'generalo', 'generar', 'dame', 'damelo', 'quiero', 'necesito', 'prepara', 'preparame',
  'preparalo', 'preparala', 'escribe', 'escribeme', 'redacta', 'redactame', 'arma', 'armame', 'elabora',
  'elaborame', 'manda', 'mandame', 'pasame', 'make', 'create', 'give', 'write', 'generate', 'need', 'want',
  'build', 'do',
]);
const BARE_FILLERS = new Set([
  'un', 'una', 'unos', 'unas', 'el', 'la', 'los', 'las', 'lo', 'algo', 'uno', 'eso', 'esto', 'ese', 'esa',
  'que', 'de', 'del', 'para', 'con', 'por', 'favor', 'porfa', 'me', 'mi', 'ya', 'ahora', 'rapido', 'pls',
  'plz', 'please', 'a', 'an', 'the', 'some', 'something', 'one', 'it', 'me', 'now',
]);
const BARE_JUNK = new Set(['null', 'undefined', 'none', 'nan', 'test', 'asdf', 'xxx']);

function looksLikeUnintelligiblePrompt(promptText) {
  const s = String(promptText || '').trim();
  if (!s) return false;
  if (/\d\s*[-+*/^%=]\s*\d/.test(s)) return false;
  const norm = s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
  if (!/[a-z0-9]/i.test(norm)) return true;
  const words = norm.split(/\s+/).filter(Boolean);
  if (words.length > 3) return false;
  return words.every((w) => {
    const letters = w.replace(/[^a-z]/g, '');
    if (letters.length < 4) return false;
    if (/^(.)\1{3,}$/.test(letters)) return true;
    if (!/[aeiou]/.test(letters) && letters.length >= 5 && !/^(?:rhythm|myths?|crypts?|glyphs?|nymphs?|lynch|synths?|psych|trysts?)$/.test(letters)) return true;
    if (/^(?:asdf|sdfg|dfgh|fghj|ghjk|hjkl|qwer|wert|erty|zxcv|xcvb|cvbn)/.test(letters)) return true;
    return false;
  });
}

function isBareRequest(promptText) {
  const text = String(promptText || '').trim();
  if (!text) return false;
  if (looksLikeUnintelligiblePrompt(text)) return true;
  if (looksLikeVagueRequest(text)) return true;
  const norm = text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
  if (!/\p{L}/u.test(norm)) {
    // «?», «...», «123» carry no request; «2+2» or «15*3» is a computation.
    return !/\d\s*[-+*/x^%=]\s*\d/.test(norm);
  }
  const words = norm.match(/[\p{L}\p{N}]+/gu) || [];
  if (!words.length || words.length > 6) return false;
  return words.every((word) => BARE_DELIVERABLES.has(word) || BARE_VERBS.has(word)
    || BARE_FILLERS.has(word) || BARE_JUNK.has(word));
}

// PR-12: detección de peticiones vagas para fallback determinista
// en zona gris. Retorna un string descriptor (categoría) si el prompt
// es vago, o null si parece concreto. Sólo se usa cuando NO hay judge
// disponible — es un cinturón y tirantes para no caer silenciosamente
// a execute en producciones sin LLM judge configurado.
function looksLikeVagueRequest(promptText) {
  if (!promptText || typeof promptText !== "string") return null;
  const t = promptText.trim().toLowerCase();
  if (!t) return null;
  const isShortish = t.split(/\s+/).filter(Boolean).length <= 8;
  // Medium_conflict puede aparecer en prompts más largos: "prepara material
  // que sirva para imprimir o para web" (9 tokens). Lo chequeamos primero
  // sin el guard de longitud.
  if (/\b(?:tanto\s+\w+\s+como\s+\w+|para\s+\w+\s+o\s+para\s+\w+|audio\s+o\s+video|imagen\s+o\s+texto|imprimir\s+o\s+(?:digital|web|pantalla|en\s+pantalla)|impresi[oó]n\s+o\s+(?:digital|web)|formato\s+\w+\s+o\s+\w+)\b/.test(t)) {
    return "medium_conflict";
  }
  // Resto de heurísticas requieren prompt cortish (filtra detalle largo)
  if (!isShortish) return null;
  // 1. Acciones genéricas sin objeto concreto
  if (
    /^(?:algo|cualquier(?:a)?\s+cosa|lo\s+que\s+sea|haz(?:me)?\s+algo|hazme\s+uno|dame\s+uno)\b/.test(t)
    || (
      /^(?:por\s+favor\s+)?(?:crea(?:me)?|genera(?:me)?|haz(?:me)?|prepara(?:me)?|arma(?:me)?|necesito|quiero)\s+(?:algo|una?\s+(?:cosa|material|contenido))\b/.test(t)
      && !/\b(?:word|docx?|excel|xlsx?|ppt|pptx?|powerpoint|presentaci[oó]n|pdf|imagen|foto|logo|video|audio|voz|canci[oó]n|m[uú]sica|c[oó]digo|web|app)\b/.test(t)
    )
  ) {
    return "generic_action";
  }
  // 2. Verbos de transformación sin fuente
  if (/^(?:h[aá]zme?\s+(?:un|una)\s+(?:resumen|traducci[oó]n|an[aá]lisis|s[ií]ntesis|reporte|informe)|trad[uú]ce(?:me)?|analiza|resume|sintetiza|corre|ejecuta)\s*(?:el\s+(?:c[oó]digo|texto|archivo|documento|adjunto))?\s*$/.test(t)) {
    return "transform_no_source";
  }
  // 3. Referencias deícticas a contexto inexistente
  if (/^(?:el|la|los|las)\s+\w+\s+(?:que|de|del|que\s+pediste|que\s+te\s+ped[ií])/.test(t)) {
    return "context_ref_no_history";
  }
  // 5. Petición de ayuda sin scope
  if (/^(?:ay[uú]dame(?:\s+a\s+\w+)?|necesito\s+ayuda|qu[eé]\s+puedo\s+hacer|por\s+d[oó]nde\s+empiezo)\s*$/.test(t)) {
    return "help_no_scope";
  }
  return null;
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("triage_judge_timeout")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * @param {object} args
 * @param {object} args.analysis  — output of buildSemanticIntentAnalysis
 * @param {string} args.prompt    — current user message text
 * @param {Array}  [args.recentTurns=[]] — [{role, text}] last 0-2 turns for judge context
 * @param {Function} [args.judge] — async ({prompt, recentTurns, hintedQuestion}) => {action, question?}
 * @param {object} [args.options]
 * @returns {Promise<{action:'execute'|'ask', question?:string, reason:string, source:string, score:number}>}
 */
async function triageIntent({ analysis, prompt, recentTurns = [], judge, options = {} } = {}) {
  const cfg = { ...DEFAULTS, ...options };
  const score = readScore(analysis);
  // With prior turns a terse message is usually an ANSWER ("resumen" after
  // "¿qué necesitas de la tesis?"): the token-level score ignores history, so
  // it may only escalate on a fresh conversation.
  const hasHistory = Array.isArray(recentTurns) && recentTurns.length > 0;
  const promptText = String(prompt || "").trim();
  // Only a bare request («excel», «un plan») may escalate on the token score.
  const escalationScore = hasHistory || !isBareRequest(promptText) ? score : readEscalationScore(analysis);
  const needsFlag = Boolean(analysis?.needs_clarification);
  const heuristicQ = pickHeuristicQuestion(analysis);

  if (!promptText) {
    return { action: "execute", reason: "empty_prompt", source: "skip", score };
  }

  // Conversational short turns (saludos, follow-ups, chit-chat) no deben ser
  // bloqueadas por la heurística de ambigüedad: el LLM ya tiene el historial
  // y un "hola" / "gracias" / "¿cómo estás?" no necesita aclaración previa.
  // Esto contrarresta el sesgo de `inferAmbiguity` que asigna 0.85 a cualquier
  // prompt de <3 tokens sin archivos adjuntos.
  const wordCount = promptText.split(/\s+/).filter(Boolean).length;
  const isShortTurn = wordCount <= 6;
  // Saludos/agradecimientos puros: la frase ENTERA es chitchat (anclado a ^ y $)
  // para que "hola necesito X" NO se trate como saludo.
  const looksLikeChitChat = isShortChitchatPrompt(promptText);
  // Follow-ups deícticos/continuativos cortos: solo cuando el turno actual
  // explícitamente referencia el contexto anterior. Evita pasar prompts
  // ambiguos como "el reporte" al LLM solo porque haya historial.
  const looksLikeFollowUp = /^(?:[¿¡]\s*)?(?:sigue|continua|contin[uú]a|adelante|dale|ok|listo|claro|m[aá]s|otra\s+vez|de\s+nuevo|repite|rep[ií]telo|repetir|eso|esa|ese|esto|eso\s+mismo|exacto|exactamente|y\s+(?:entonces|luego|despues|despu[eé]s|ahora|por\s+qu[eé]|qu[eé])|y\s+bien|ampl[ií]a|ampl[ií]alo|expande|explica|detalla|profundiza|resume|mejor|mej[oó]ralo|hazlo|trad[uú]celo|res[uú]melo|completa|shorter|longer)(?:\b|[\s!.?¿¡,])/i.test(promptText)
    || /^(?:[¿¡]\s*)?(?:el\s+(?:primero|segundo|tercero|cuarto|quinto|[uú]ltimo)|la\s+(?:primera|segunda|tercera|cuarta|quinta|[uú]ltima)|punto\s+\d+)\b/i.test(promptText)
    || /\b(?:punto|parte|opci[oó]n|fila|columna|slide|diapositiva)\s+\d+\b/i.test(promptText)
    || /\b(?:m[aá]s|menos)\s+(?:formal|casual|corto|largo|claro|simple|profesional|oscuro|detallado)\b/i.test(promptText)
    || /\b(?:en|como)\s+(?:pdf|word|docx|excel|xlsx|pptx|powerpoint|espa[nñ]ol|ingl[eé]s)\b/i.test(promptText);
  const hasPriorTurns = Array.isArray(recentTurns) && recentTurns.length > 0;
  if (isShortTurn && (looksLikeChitChat || (looksLikeFollowUp && hasPriorTurns))) {
    return {
      action: "execute",
      reason: looksLikeChitChat ? "short_chitchat" : "short_followup_with_history",
      source: "heuristic_override",
      score,
    };
  }

  // Concrete CJK questions can look "short" or under-specified to Spanish/
  // English heuristics. Do not ask a clarification just because the tokenizer
  // cannot segment Japanese/Chinese/Korean text.
  if (CJK_TEXT_RE.test(promptText) && /[？?]/.test(promptText)) {
    return { action: "execute", reason: "cjk_question", source: "heuristic_override", score };
  }

  // Unintelligible / keyboard-smash input on a fresh chat → ask immediately
  // instead of guessing or fabricating an answer.
  if (!hasHistory && looksLikeUnintelligiblePrompt(promptText)) {
    return {
      action: "ask",
      question: "No entendí bien tu petición. ¿Me puedes explicar con un poco más de detalle qué necesitas?",
      reason: "unintelligible_prompt",
      source: "heuristic",
      score: Math.max(score, 0.9),
    };
  }

  // High-confidence ambiguity → ask immediately with heuristic question.
  if (needsFlag || escalationScore >= cfg.highThreshold) {
    const built = tryBuildOptions(analysis, promptText, recentTurns);
    // A server-verified coding request already has a delivery target. This
    // applies only to the envelope's generic format question. Keep specific
    // missing-input or disambiguation options, including the request brief.
    const policy = analysis?.cira_task_envelope?.clarification_policy;
    if (cfg.codingDelivery === true && policy?.question_kind === "delivery_format"
      && policy.questions?.length === 1 && (!built || built.source === "canonical_fallback")) {
      return { action: "execute", reason: "coding_delivery_resolved", source: "heuristic_override", score };
    }
    const baseQuestion = built?.question || heuristicQ;
    const question = normalizeQuestion(
      baseQuestion,
      "¿Puedes dar un poco más de contexto sobre lo que esperas?"
    );
    if (question) {
      const out = {
        action: "ask",
        question,
        reason: needsFlag ? "envelope_needs_clarification" : "ambiguity_score_high",
        source: "heuristic",
        score: Math.max(score, escalationScore),
      };
      if (built && built.options && built.options.length > 0) {
        out.options = built.options;
        out.optionsSource = built.source;
      }
      return out;
    }
  }

  // Clearly clear → execute.
  if (score < cfg.lowThreshold) {
    return { action: "execute", reason: "ambiguity_score_low", source: "heuristic", score };
  }

  // Gray zone → consult lightweight judge if available.
  if (typeof judge !== "function") {
    // No-judge fallback: en zona gris sin LLM, aplicar una segunda
    // heurística determinista que detecta peticiones vagas obvias.
    // El usuario espera ASK en producción (con judge) o en tests, no
    // execute silencioso.
    const vague = looksLikeVagueRequest(promptText);
    if (vague) {
      const built = tryBuildOptions(analysis, promptText, recentTurns);
      const question = normalizeQuestion(
        built?.question || heuristicQ,
        "¿Puedes precisar un poco más sobre lo que esperas?"
      );
      const out = {
        action: "ask",
        question,
        reason: `gray_zone_vague:${vague}`,
        source: "heuristic_vague",
        score,
      };
      if (built && built.options && built.options.length > 0) {
        out.options = built.options;
        out.optionsSource = built.source;
      }
      return out;
    }
    return { action: "execute", reason: "gray_zone_no_judge", source: "fallback", score };
  }

  try {
    const verdict = await withTimeout(
      Promise.resolve(judge({
        prompt: promptText,
        recentTurns: Array.isArray(recentTurns) ? recentTurns.slice(-2) : [],
        hintedQuestion: heuristicQ || null,
      })),
      cfg.timeoutMs
    );
    if (verdict && verdict.action === "ask") {
      const built = tryBuildOptions(analysis, promptText, recentTurns);
      const question = normalizeQuestion(verdict.question || built?.question, heuristicQ);
      if (question) {
        const out = {
          action: "ask",
          question,
          reason: "judge_ask",
          source: "judge",
          score,
        };
        if (built && built.options && built.options.length > 0) {
          out.options = built.options;
          out.optionsSource = built.source;
        }
        return out;
      }
    }
    return { action: "execute", reason: "judge_execute", source: "judge", score };
  } catch (err) {
    return {
      action: "execute",
      reason: `judge_failed:${err && err.message ? err.message.slice(0, 60) : "unknown"}`,
      source: "fallback",
      score,
    };
  }
}

const SHORT_CHITCHAT_RE = /^(?:[¿¡]\s*)?(?:hola|hi|hello|hey|holi|holaa+|buenas|buenos\s+d[ií]as|buenas\s+tardes|buenas\s+noches|qu[eé]\s+tal|c[oó]mo\s+est[aá]s|c[oó]mo\s+vas?|c[oó]mo\s+andas|qu[eé]\s+hay|qu[eé]\s+pasa|qu[eé]\s+onda|saludos|gracias|muchas\s+gracias|mil\s+gracias|ok(?:ay)?|vale|listo|perfecto|genial|s[ií]|no|claro|entendido|de\s+acuerdo|adi[oó]s|chao|hasta\s+luego|bye)[\s!.?¿¡,]*$/i;

function isShortChitchatPrompt(text) {
  const promptText = String(text || '').trim();
  if (!promptText) return false;
  const wordCount = promptText.split(/\s+/).filter(Boolean).length;
  return wordCount <= 6 && SHORT_CHITCHAT_RE.test(promptText);
}

/** A question of the app as the chat shows it, with its answers to choose from. */
function questionWithOptions(question, options = []) {
  if (options.length < 2) return question;
  return `${question}\n\n${options.map((label, index) => `${index + 1}. ${label}`).join('\n')}\n\nResponde con el número de la opción o describe otra.`;
}

module.exports = {
  questionWithOptions,
  triageIntent,
  isShortChitchatPrompt,
  DEFAULTS,
  // exposed for tests
  _internal: { normalizeQuestion, pickHeuristicQuestion, readScore, withTimeout, looksLikeVagueRequest, isBareRequest },
};
