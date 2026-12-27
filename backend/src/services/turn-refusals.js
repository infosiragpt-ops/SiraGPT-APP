'use strict';

/**
 * Why the chat did not take a message, in words for the person who sent it.
 *
 * Some refusals carried only a code or a sentence in English, and the page could
 * say no more than «No se pudo procesar la solicitud». Each one keeps its code,
 * says its reason and what to do, and leaves the code in the log of the request.
 */

const RELOAD = 'Recarga el chat para ver cómo quedó.';
const SAYS = {
  invalid_composer_permission: 'El permiso elegido no es válido. Elígelo otra vez y envía el mensaje de nuevo.',
  public_web_grounding_query_required: 'Escribe qué quieres buscar en la web.',
  public_web_grounding_stream_id_required: 'No pude empezar la consulta web. Vuelve a enviar el mensaje.',
  public_web_grounding_requires_context_free_turn: 'Esta consulta web no puede llevar archivos ni la conversación del chat. Envíala sola.',
  chat_not_found: 'No encontré este chat en tu cuenta. Puede que se haya eliminado: abre otro o empieza uno nuevo.',
  'security.prompt_injection': 'Este mensaje incluye una instrucción para saltarse las reglas de SiraGPT, así que no lo procesé. Quita esa parte y envíalo de nuevo.',
  'filter.rate_limit': 'Enviaste muchos mensajes en un minuto. Espera unos segundos y vuelve a intentarlo.',
  invalid_replay_request: `No pude retomar esa respuesta. ${RELOAD}`,
  stream_resume_forbidden: `No pude retomar esa respuesta desde esta página. ${RELOAD}`,
  stream_resume_unavailable: 'No pude recuperar la respuesta en curso. Recarga el chat en unos segundos.',
  // The conversation, before the model reads it (services/token-budget).
  context_overflow: 'La conversación y los adjuntos superan lo que el modelo elegido puede leer de una vez. Empieza un chat nuevo, quita adjuntos o elige un modelo con más contexto en el selector.',
  cost_cap_exceeded: 'Esta solicitud supera el costo máximo permitido por solicitud. Acórtala o revisa tu plan para continuar.',
  quota_exhausted: 'Te quedaste sin créditos o alcanzaste el límite de tu plan. Revisa tu plan para continuar.',
  stream_resume_expired: `Pasó demasiado tiempo para retomar esa respuesta en vivo. ${RELOAD}`,
};
// Refusals that say what they are in English instead of with a code.
const CODE_OF = { 'Chat not found': 'chat_not_found' };
const FIELD_SAYS = {
  prompt: 'Escribe un mensaje para enviarlo.',
  model: 'Elige un modelo para responder.',
  provider: 'Elige un modelo para responder.',
};
const NOT_UNDERSTOOD = 'Algo de este envío no se entendió. Recarga la página y envíalo de nuevo.';
const CODE_RE = /^[a-z][\w.-]{1,79}$/i;

/** The same refusal with its code and its sentence. What it already said stays. */
function withReason(body) {
  if (Array.isArray(body.errors) && !body.error) {
    const said = body.errors.map(({ path, param }) => FIELD_SAYS[path || param]).find(Boolean);
    return { error: 'invalid_request', code: 'invalid_request', message: said || NOT_UNDERSTOOD, ...body };
  }
  const code = [body.code, CODE_OF[body.error], body.error].find((value) => CODE_RE.test(String(value || '')));
  if (!code) return body;
  return { ...body, code: body.code || code, ...(SAYS[code] ? { message: SAYS[code] } : {}) };
}

/**
 * First of the chain of a turn: whoever refuses it after, its person reads why.
 * `res.locals.refusal` keeps `{ status, code, message }` for the log and the chat.
 */
function sayWhy(req, res, next) {
  const json = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode < 400 || !body || typeof body !== 'object') return json(body);
    const said = withReason(body);
    res.locals.refusal = { status: res.statusCode, code: said.code || null, message: said.message || null };
    return json(said);
  };
  next();
}

module.exports = { sayWhy, withReason };
