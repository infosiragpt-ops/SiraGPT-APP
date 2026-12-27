'use strict';

/**
 * What a message ORDERS about a GitHub repository: to open a pull request in
 * it, or to bring it here and see it running. Both are read from the orders of
 * the message (orders-in-text) and from a repository that it names. «PR» is
 * also public relations and a heart interval, and «y/o», «24/7» or
 * «costo/beneficio» are written like the name of a repository.
 *
 * Local-preview uses the server chat workspace (`project_clone_repo` +
 * `project_preview_*`). Never tell the user to clone on their phone.
 */

const { readOrders } = require('../orders-in-text');

function normalize(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const OWNER_REPO_RE = /\b([A-Za-z0-9](?:[A-Za-z0-9._-]{0,38}))\/([A-Za-z0-9._-]{1,100})\b/;
const GITHUB_URL_RE = /https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9](?:[A-Za-z0-9._-]{0,38}))\/([A-Za-z0-9._-]{1,100})/i;
const PREFERRED_PORT_RE = /(?:(?:en\s+)?local(?:host)?(?:\s+en)?|puerto|port)\s*:?\s*(\d{2,5})\b|localhost:(\d{2,5})\b/i;

const PRONOUN = '(?:me|nos|te|lo|la|los|las|melo|mela)?';
const verb = (stems) => new RegExp(`^(?:${stems})${PRONOUN}$`);
const MAKES_PR = verb('abr(?:e|ir|as)|cre(?:a|ar|es)|ha(?:z|gas|cer)|envi(?:a|ar|es)|mand(?:a|ar|es)|sub(?:e|ir|as)|publi(?:ca|car|ques)|empuj(?:a|ar)|prepar(?:a|ar|es)|gener(?:a|ar|es)|open|create|make|send|submit|raise|push|prepare');
const OPENS_REPO = verb('abr(?:e|ir|as)|clon(?:a|ar|es)|deleg(?:a|ar|ues)|import(?:a|ar|es)|open|clone|checkout|import');
const RUNS_REPO = verb('corr(?:e|er|as)|ejecut(?:a|ar|es)|levant(?:a|ar|es)|inst(?:ala|alar|ales)|prueb(?:a|es)|probar|run|install|start');
const CHANGES_REPO = verb('cambi(?:a|ar|es)|arregl(?:a|ar|es)|corr(?:ige|ijas|egir)|implement(?:a|ar|es)|anad(?:e|ir|as)|agreg(?:a|ar|ues)|quit(?:a|ar|es)|elimin(?:a|ar|es)|modifi(?:ca|car|ques)|actuali(?:za|zar|ces)|fix|patch|change|add|implement|remove|update|commit');
const PULL_REQUEST_RE = /\bpull[ -]?requests?\b/;
const PR_RE = /\bprs?\b/;
const ABOUT_CODE_RE = /\b(?:repo|repositorio|github|rama|branch|commits?|codigo|code|cambios?|changes?|arreglo|fix|bug|error|tests?|readme)\b/;
const LOCAL_RE = /\b(?:en local|localhost|localmente|locally|la web|vista previa|preview|en mi navegador|corriendo|funcionando|running)\b/;

function looksLikeHostnameOwner(owner) {
  return /\./.test(String(owner || ''));
}

function parseOwnerRepo(raw) {
  const s = String(raw || '').trim()
    .replace(/^https?:\/\/(?:www\.)?github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '');
  const m = OWNER_REPO_RE.exec(s);
  if (!m) return null;
  const owner = m[1];
  const repo = m[2].replace(/\.git$/i, '');
  if (!owner || !repo || owner === '.' || repo === '.' || owner.includes('..') || repo.includes('..')) {
    return null;
  }
  if (owner.toLowerCase() === 'http' || owner.toLowerCase() === 'https') return null;
  if (looksLikeHostnameOwner(owner)) return null;
  return { owner, repo };
}

function extractGithubHttpsUrl(text) {
  const m = GITHUB_URL_RE.exec(String(text || ''));
  if (!m) return null;
  const parsed = parseOwnerRepo(`${m[1]}/${m[2]}`);
  if (!parsed) return null;
  return {
    owner: parsed.owner,
    repo: parsed.repo,
    url: `https://github.com/${parsed.owner}/${parsed.repo}`,
  };
}

// «y/o», «24/7», «km/h», «12/05», «a/b»: written like owner/repository, never one.
const NOT_A_REPO_RE = /^(?:\d[\d.,]*\/|(?:y|o|e|u|and|or|el|ella|los|las|si|no|a|b|c|n|s|p|km|m|kg|mg|g|ml|l|hz|usd|w|w\/o)\/|[^/]+\/(?:o|y|u|or|and|h|hr|hora|s|seg|dia|mes|ano|a|b|c|n|s\/n|no|si|\d[\d.,]*)$)/i;
// Said of a repository: «el repo acme/tienda», «clona acme/tienda», «un PR en acme/tienda».
const NAMED_REPO_RE = /\b(?:repo(?:sitorio|sitory)?|github|(?:pr|pull[ -]?request)\s+(?:en|a|para|in|on|to|for|against)|clon(?:a|ar|es|ame|alo)|clone|fork(?:ea|ear)?|checkout|abre|abrir|abreme|open|importa|importar|import|trabaj(?:a|ar|emos|es)\s+(?:en|sobre|con)|work\s+on)\s+(?:(?:el|la|un|de|del|en|the|a|of|repo|repositorio|repository|llamado|named)\s+){0,3}([A-Za-z0-9][A-Za-z0-9_-]{0,38}\/[A-Za-z0-9._-]{1,100})/gi;

function extractOwnerRepo(text) {
  const fromUrl = extractGithubHttpsUrl(text);
  if (fromUrl) return { owner: fromUrl.owner, repo: fromUrl.repo };
  const said = String(text || '').normalize('NFC').replace(/https?:\/\/\S+/gi, ' ');
  for (const [, pair] of said.matchAll(NAMED_REPO_RE)) {
    const clean = pair.replace(/[.,]+$/, '');
    if (!NOT_A_REPO_RE.test(clean)) {
      const named = parseOwnerRepo(clean);
      if (named) return named;
    }
  }
  return null;
}

function extractPreferredPort(text) {
  const m = PREFERRED_PORT_RE.exec(String(text || ''));
  if (!m) return null;
  const port = Number(m[1] || m[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return port;
}

const orderedIn = (text) => readOrders(text).orders.filter((order) => !order.no);

/** «abre un PR en acme/tienda que…», «crea un pull request con el arreglo»; not «crea un plan de PR para mi marca». */
function isGithubPrRequest(text) {
  const orders = orderedIn(text);
  if (!orders.length) return false;
  const repository = hasGithubRepoRef(text);
  if (orders.some((order) => {
    const thing = order.object.join(' ');
    if (!MAKES_PR.test(order.verb)) return false;
    return PULL_REQUEST_RE.test(thing) || (PR_RE.test(thing) && (repository || ABOUT_CODE_RE.test(order.sentence)));
  })) return true;
  return repository && orders.some((order) => OPENS_REPO.test(order.verb)) && orders.some((order) => CHANGES_REPO.test(order.verb));
}

function hasGithubRepoRef(text) {
  return Boolean(extractOwnerRepo(text));
}

/**
 * Clone / open / «dame la web en local» of a repository that the message names.
 * «explica este código de github.com/…» only reads it.
 */
function isGithubLocalRunRequest(text) {
  if (!hasGithubRepoRef(text)) return false;
  return orderedIn(text).some(({ verb: said, sentence }) => OPENS_REPO.test(said) || RUNS_REPO.test(said)
    || (!/^(?:explic|resum|describ|analiz|explain|summar|describe|analy)/.test(said) && LOCAL_RE.test(sentence)));
}

function isGithubRepoWorkRequest(text) {
  return isGithubPrRequest(text) || isGithubLocalRunRequest(text);
}

function isGithubLocalPreviewRequest(text) {
  return isGithubLocalRunRequest(text) && !isGithubPrRequest(text);
}

function buildGithubLocalReadyMessage(opened) {
  const fullName = (opened && (opened.fullName || `${opened.owner || ''}/${opened.repo || ''}`)) || 'el repositorio';
  const htmlUrl = (opened && opened.htmlUrl) || (fullName.includes('/') ? `https://github.com/${fullName}` : '');
  const files = Array.isArray(opened && opened.files) ? opened.files.slice(0, 12) : [];
  const extra = Number(opened && opened.fileCount) > files.length
    ? ` (y ${Number(opened.fileCount) - files.length} más)`
    : '';
  const fileLines = files.length
    ? files.map((name) => `- \`${name}\``).join('\n')
    : '- (sin archivos de texto en el workspace)';
  return [
    `Abrí **${fullName}** en un workspace aislado de Sira (servidor, no tu teléfono ni tu laptop).`,
    htmlUrl ? `Repo: ${htmlUrl}` : '',
    `Archivos visibles${extra}:`,
    fileLines,
    '',
    'Para ver la web en local, el servidor clona el repo y llama `project_preview_start`; no clones en tu equipo.',
    'Si GitHub no está conectado y el repo es privado, ve a [/conexiones](/conexiones).',
  ].filter((line) => line !== '').join('\n');
}

function buildLocalPreviewReadyMessage({ cloned, preview, preferredPort } = {}) {
  const fullName = (cloned && cloned.repository && cloned.repository.fullName)
    || (cloned && cloned.fullName)
    || 'el repositorio';
  const webUrl = cloned && cloned.repository && cloned.repository.webUrl;
  const previewUrl = preview && preview.ok && preview.previewUrl;
  if (previewUrl) {
    const lines = [
      `Cloné **${fullName}** en el workspace del chat (servidor de Sira, no tu teléfono ni tu laptop).`,
      webUrl ? `Repo: ${webUrl}` : '',
      `Esta es tu web en local: ${previewUrl}`,
    ];
    if (preferredPort) {
      const actual = preview && Number.isInteger(preview.port) ? preview.port : null;
      if (actual && actual !== preferredPort) {
        lines.push(`Pediste el puerto ${preferredPort}; el runner asignó ${actual}. Usa el enlace de preview, no localhost:${preferredPort}.`);
      } else {
        lines.push(`Pediste el puerto ${preferredPort}. El runner asigna el puerto del sandbox; el enlace de preview es el equivalente a «en local».`);
      }
    } else {
      lines.push('El puerto lo asigna el runner; el enlace de preview es tu «web en local».');
    }
    lines.push('Si el enlace deja de responder, pide de nuevo «dame la web en local».');
    return lines.filter((line) => line !== '').join('\n');
  }
  const err = (preview && preview.message) || (cloned && cloned.message) || 'No se pudo levantar la vista previa.';
  return [
    `Cloné **${fullName}** en el servidor.`,
    `No pude levantar la vista previa: ${err}`,
    'No hace falta clonar el repo en tu teléfono. Reintenta; si el repo es privado, conecta GitHub en [/conexiones](/conexiones).',
  ].join('\n');
}

function buildLocalPreviewErrorMessage(result) {
  const message = (result && result.message) || 'No se pudo clonar el repositorio en el servidor.';
  const code = result && result.code;
  if (code === 'codex_forbidden' || code === 'github_auth_required' || code === 'no_chat_context') {
    return message;
  }
  return `${message}\nNo hace falta clonar el repo en tu teléfono. Si es privado, conecta GitHub en [/conexiones](/conexiones).`;
}

module.exports = {
  normalize,
  parseOwnerRepo,
  extractOwnerRepo,
  extractGithubHttpsUrl,
  extractPreferredPort,
  isGithubPrRequest,
  isGithubLocalRunRequest,
  isGithubLocalPreviewRequest,
  isGithubRepoWorkRequest,
  hasGithubRepoRef,
  buildGithubLocalReadyMessage,
  buildLocalPreviewReadyMessage,
  buildLocalPreviewErrorMessage,
  OWNER_REPO_RE,
};
