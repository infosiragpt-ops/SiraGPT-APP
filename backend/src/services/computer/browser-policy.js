'use strict';

const { currentPageFind } = require('./web-search-directive');

// Browser actions operate on the user's active tab. Files on the desktop are
// a separate capability. Keep this module free of the CDP and Docker clients.
const LIVE_BROWSER_TOOLS = Object.freeze([
  'computer_screenshot', 'computer_click', 'computer_type',
  'computer_scroll', 'computer_keypress', 'computer_navigate',
]);
const DRIVER_TOOLS = Object.freeze(['browser_navigate', 'browser_click', 'browser_type', 'browser_scroll']);
const PUBLIC_WEB_TOOLS = Object.freeze([
  'web_search', 'web_fetch', 'read_url', 'web_extract', 'deep_search', 'browse_page',
  'scientific_search', 'x_search', 'transcribe_url',
]);
const WEB_TOOLS = Object.freeze([...PUBLIC_WEB_TOOLS, ...LIVE_BROWSER_TOOLS, ...DRIVER_TOOLS]);

function hasDriver(ctx) {
  return typeof ctx?.browserAgent?.run === 'function' || typeof ctx?.browserDriver?.run === 'function'
    || typeof ctx?.browserAdapter?.driver === 'function' || typeof ctx?.browser?.driver === 'function'
    || typeof ctx?.browser?.run === 'function';
}

function webBlocked(capabilities, env = process.env) {
  const gate = String(env.SIRAGPT_GPT_CAPABILITIES_GATING || '').trim().toLowerCase();
  return capabilities?.webBrowsing === false && gate !== '0' && gate !== 'off';
}

// A request for facts, even live prices, need not expose the current page.
// These are selection hints. They never grant permission or run a tool.
function interactiveBrowserRequest(query) {
  const text = String(query || '').slice(0, 6000).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  if (/^\s*[¿?]?\s*(?:como (?:se |puedo |puede |funciona)|que es |how (?:can|does|do) |what is )/.test(text)) return false;
  if (/\b(?:no (?:uses?|abras?|entres? en)|sin (?:usar |abrir )?|do not (?:use|open)|without (?:using |opening )?)\s*(?:(?:el|mi|este|tu|the) )?(?:navegador|browser)\b/.test(text)) return false;
  const action = /\b(?:abre(?:me)?|abrir|usa(?:r)?|busca(?:r|me)?|investiga|entra|visita|consulta|revisa|lee|mira|comprueba|muestra(?:me)?|analiza|escribe|rellena|selecciona|pulsa|presiona|haz (?:clic|click|scroll)|desplazate|open|use|go to|search|look|read|click|type|press|fill|scroll|check)\b/;
  const surface = /\b(?:navegador|browser|pestana (?:actual|activa|abierta)|(?:esa|esta|la misma) (?:pestana|pagina|web)|pagina (?:abierta|actual)|(?:that|this|open|active|current) (?:page|tab))\b/;
  return currentPageFind(query) !== null || (action.test(text) && surface.test(text))
    || /\b(?:navega(?:r)? (?:a|en|por)|navigate to|browse to)\b/.test(text)
    || /\b(?:abre|abrir|entra (?:a|en)|visita|open|visit|go to)\b.{0,80}https?:\/\/\S+/.test(text);
}

function browserPins(query) {
  return interactiveBrowserRequest(query) ? LIVE_BROWSER_TOOLS : [];
}

module.exports = { LIVE_BROWSER_TOOLS, DRIVER_TOOLS, PUBLIC_WEB_TOOLS, WEB_TOOLS, hasDriver, webBlocked, interactiveBrowserRequest, browserPins };
