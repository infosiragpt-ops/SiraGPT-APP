'use strict';

const { createHash } = require('node:crypto');
const { browserSourceAddress } = require('./navigate-url');

function validSearch(input) {
  return typeof input?.query === 'string' && !!input.query.trim() && input.query.length <= 160 &&
    !/[\x00-\x1f\x7f]/.test(input.query) && Number.isInteger(input.index) && input.index >= -1 && input.index <= 500 &&
    typeof input.addressHash === 'string' && /^[0-9a-f]{64}$/.test(input.addressHash) &&
    typeof input.tabId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(input.tabId);
}

// Sent as a fixed function to a separate world of the foreground top-level
// document. No search text in executable code, synthetic keys, selection,
// DOM writes or form values. The panel paints a short-lived marker locally.
function searchVisibleText(address, query, index) {
  const active = () => location.href === address && document.visibilityState === 'visible' &&
    document.hasFocus() && document.readyState !== 'loading' && document.body;
  if (!active()) return null;
  const fold = value => value.normalize('NFC').toLowerCase()
    .replace(/[áéíóúü]/g, ch => 'aeiouu'['áéíóúü'.indexOf(ch)]).replace(/\s+/g, ' ');
  const needle = fold(query.trim());
  if (!needle) return null;

  const ignore = 'form,input,button,textarea,select,option,output,[contenteditable],[role="textbox"],[role="searchbox"],' +
    '[role="combobox"],[hidden],[aria-hidden="true"],[inert],script,style,template,noscript,svg,iframe,object,embed,canvas';
  const blocks = 'address,article,aside,blockquote,caption,dd,div,dl,dt,figcaption,figure,footer,header,h1,h2,h3,h4,h5,h6,' +
    'li,main,nav,ol,p,pre,section,summary,table,td,th,ul';
  const matches = [];
  let block, text = '', offsets = [], visited = 0, remaining = 250000, truncated = false;
  const end = performance.now() + 400;

  function flush() {
    for (let start = text.indexOf(needle); start >= 0; start = text.indexOf(needle, start + needle.length)) {
      if (matches.length >= 500 || performance.now() > end) { truncated = true; break; }
      const from = offsets[start], to = offsets[start + needle.length - 1];
      const range = document.createRange();
      range.setStart(from.node, from.start);
      range.setEnd(to.node, to.end);
      if ([...range.getClientRects()].some(rect => rect.width > 0 && rect.height > 0)) matches.push(range);
    }
    text = '';
    offsets = [];
    block = undefined;
  }

  // Build one block at a time. UTF-16 offsets refer to the source, even
  // when combining accents and runs of spaces fold to one character.
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (truncated || ++visited > 12000 || !remaining || performance.now() > end) { truncated = true; break; }
    if (node.nodeType === Node.ELEMENT_NODE) {
      if (node.matches('br,hr,' + blocks)) flush();
      continue;
    }
    const parent = node.parentElement;
    if (!parent || parent.closest(ignore) || parent.isContentEditable || !parent.checkVisibility({
      checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true,
    })) { flush(); continue; }
    const container = parent.closest(blocks) || document.body;
    if (container !== block) { flush(); block = container; }
    const source = node.data.slice(0, remaining);
    remaining -= source.length;
    const normalized = fold(source);
    if (normalized.length === source.length && !(text.endsWith(' ') && normalized.startsWith(' '))) {
      text += normalized;
      for (let i = 0; i < source.length; i++) offsets.push({ node, start: i, end: i + 1 });
    } else {
      for (const token of source.matchAll(/\s+|\P{M}\p{M}*|\p{M}+/gu)) {
        const part = fold(token[0]);
        if (part === ' ' && text.endsWith(' ')) continue;
        text += part;
        const point = { node, start: token.index, end: token.index + token[0].length };
        for (let i = 0; i < part.length; i++) offsets.push(point);
      }
    }
    if (source.length !== node.length) { truncated = true; break; }
  }
  flush();
  if (!active()) return null;
  const viewport = { width: innerWidth, height: innerHeight };
  const count = matches.length;
  const cursor = count ? (index + count) % count : -1;
  const range = matches[cursor];
  const boxes = [];
  if (range) {
    const first = () => [...range.getClientRects()].find(rect => rect.width > 0 && rect.height > 0);
    const rect = first();
    if (rect && (rect.top < 0 || rect.bottom > innerHeight || rect.left < 0 || rect.right > innerWidth)) {
      range.startContainer.parentElement.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      const target = first();
      if (target && (target.top < 0 || target.bottom > innerHeight)) {
        window.scrollBy({ top: target.top - innerHeight / 2, behavior: 'instant' });
      }
    }
    for (const r of range.getClientRects()) {
      const x = Math.max(r.left, 0), y = Math.max(r.top, 0);
      const width = Math.min(innerWidth, r.right) - x, height = Math.min(innerHeight, r.bottom) - y;
      if (width > 0 && height > 0) boxes.push({ x, y, width, height });
      if (boxes.length === 24) break;
    }
  }
  return { index: cursor, count, truncated, viewport, boxes };
}

// Address binding is compared locally. Only the digest crosses the API.
// CDP receives the term as a value in an isolated world, with no bindings
// installed in the application world or target page.
async function findOnPage(page, input, signal, paused) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const frame = (await cdp.send('Page.getFrameTree')).frameTree.frame;
    const address = frame.url + (frame.urlFragment || '');
    if (frame.parentId || !frame.id || browserSourceAddress(address) !== address ||
        createHash('sha256').update(address).digest('hex') !== input.addressHash) return null;
    const { executionContextId } = await cdp.send('Page.createIsolatedWorld', {
      frameId: frame.id, worldName: 'sira-interactive-find',
    });
    signal.throwIfAborted();
    if (paused() || !Number.isInteger(executionContextId)) return null;
    const response = await cdp.send('Runtime.callFunctionOn', {
      executionContextId, functionDeclaration: searchVisibleText.toString(),
      arguments: [address, input.query, input.index].map(value => ({ value })),
      returnByValue: true, silent: true, userGesture: false,
    });
    signal.throwIfAborted();
    if (response.exceptionDetails || paused()) return null;
    return response.result?.value || null;
  } finally { await cdp.detach().catch(() => {}); }
}

module.exports = { validSearch, findOnPage };
