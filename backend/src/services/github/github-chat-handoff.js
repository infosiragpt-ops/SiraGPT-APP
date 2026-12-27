'use strict';

const { randomUUID } = require('node:crypto');
const { readOrders } = require('../orders-in-text');

const ACCOUNT = '(?:cuenta|usuario|perfil|sesion|acceso|account|user|profile)';
const CONNECTS_RE = new RegExp('^(?:(?:vuelv\\w*|volver)\\s+a\\s+)?'
  + '(?:(?:re)?conect\\w*|vincul\\w*|enlaz\\w*|autoriz\\w*|autentic\\w*|logue\\w*|connect|link|authorize'
  + '|(?:inici|abr)\\w*\\s+(?:una\\s+|mi\\s+)?sesion|acced\\w*|ingres\\w*|entr(?:ar|a|e)|(?:sign|log)\\s*in|login)'
  + `(?:\\s+(?:me|a|al|en|con|de|del|to|in|into|with|la|el|mi|tu|su|my|the|your|otra|vez|de nuevo|again|${ACCOUNT}))*\\s+github\\b`);
const HANDS_OVER_RE = /^(?:da(?:me|nos)|dar(?:me|nos)|pas(?:a|ar|e)\w*|envi(?:a|ar|e)\w*|mand(?:a|ar|e)\w*|abr(?:e|ir|a)\w*|muestr\w*|give|send|open|show)\b/;
const PAGE_RE = /\b(?:github|link|enlace|acceso|pagina|ventana|pestana|boton|page|window)\b/;
const TO_CONNECT_RE = /\b(?:(?:re)?conect\w*|vincul\w*|autoriz\w*|autentic\w*|logue\w*|login|(?:log|sign)\s*in|connect|authorize|(?:iniciar|inicie|abrir)\s+sesion|acceder|entrar|ingresar)\b/;
const ONLY_THE_PAGE_RE = /^\w+\s+(?:me\s+)?(?:(?:el|la|un|una|the|a)\s+)?(?:(?:link|enlace|acceso|pagina|page)\s+(?:(?:de|a|para|en|to|of)\s+)?)?github$/;
// «conecta GitHub con Vercel», «el login con GitHub de mi app», «GitHub por ssh»: not the person's account here.
const SOMETHING_ELSE_RE = /\b(?:apps?|aplicacion|web|sitio|proyectos?|servidor|backend|frontend|api|ssh|https?|terminal|consola|vercel|netlify|render|slack|jira|notion|trello|zapier|vs ?code|visual|editor|ide|actions|pages|copilot|desktop|enterprise|webhooks?|repo\w*|codigo|rama|branch|cli|express|next\w*|react|node|supabase|firebase|figma|heroku|aws|docker)\b/;

/**
 * Whether the message only asks to connect the person's own GitHub account:
 * «conecta GitHub», «pásame el enlace para loguearme». To build or repair the
 * sign-in of an app, to explain it, or to write about GitHub, is any other
 * message. Opening consent does not authorize any repository write.
 */
function isGithubConnectRequest(input) {
  const { orders } = readOrders(input);
  return orders.length > 0 && orders.length <= 2 && orders.every(({ said, no }) => {
    if (no || said.length > 300) return false;
    // «… para que veas mis repositorios»: what it is for, not what is asked.
    const asked = said.split(/\s+(?:para que|asi (?:puedes|ves|podras)|porque|ya que|so (?:that|you)|because)\b/)[0];
    if (!/\bgithub\b/.test(asked) || SOMETHING_ELSE_RE.test(asked)) return false;
    return CONNECTS_RE.test(asked)
      || (HANDS_OVER_RE.test(asked) && PAGE_RE.test(asked) && (TO_CONNECT_RE.test(asked) || ONLY_THE_PAGE_RE.test(asked)));
  });
}

const GITHUB_TOOLS = new Set([
  'github_open_repo', 'github_repo_list', 'github_repo_read', 'github_repo_write',
  'github_repo_exec', 'github_open_pull_request', 'github_publish_project', 'github_list_repos',
  'project_clone_repo', 'project_open_pull_request', 'project_pull_request_checks',
]);
const AUTH_CODES = new Set(['github_auth_required', 'github_not_connected', 'github_token_invalid', 'not_connected', 'E_GITHUB_CONNECT']);
function needsGithubConnection(tool, observation) {
  if (!GITHUB_TOOLS.has(tool) || !observation || typeof observation !== 'object' || observation.ok === true) return false;
  return [observation.code, observation.error, observation.status].some(value => typeof value === 'string' && AUTH_CODES.has(value));
}

function createGithubChatHandoff({ userId, chatId, signal, emit }) {
  let handoff = null;
  const validId = value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
  return {
    get pending() { return handoff; },
    async request() {
      if (signal?.aborted || !validId(userId) || !validId(chatId) || chatId.length > 64) return null;
      if (!handoff) {
        handoff = { type: 'github_connection_required', chatId, handoffId: randomUUID() };
        await emit(handoff);
      }
      return handoff;
    },
    async observe(tool, observation) {
      return needsGithubConnection(tool, observation) ? this.request() : null;
    },
  };
}

const GITHUB_HANDOFF_MESSAGE = 'La conexión con GitHub está pendiente de tu autorización. Continúa en la pestaña de GitHub; si el navegador bloquea la apertura, usa «Abrir GitHub». Cuando se confirme la conexión, retomaré la tarea pendiente de este chat con los permisos que ya autorizaste.';
module.exports = { isGithubConnectRequest, needsGithubConnection, createGithubChatHandoff, GITHUB_HANDOFF_MESSAGE };
