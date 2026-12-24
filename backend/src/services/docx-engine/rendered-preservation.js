'use strict';

const X = require('./xml-scan');

// Supplemental to the package and inverse XML proof, never a substitute.
// Word-wrap, PDF glyph runs and ligatures can split a word. Keep all visible
// punctuation, case, digits and order. Never filter arbitrary repeated lines.
const compact = s => String(s).normalize('NFC').replace(/[\s\u00ad\u200b]/gu, '');

// Only a single literal running header/footer and simple decimal PAGE are
// predictable. Complex fields, section-specific variants etc. fail closed if
// they can't be compared verbatim. The package guard checks the parts first.
function runningText(zip, kind) {
  const files = Object.keys(zip.files).filter(n => new RegExp('^word/' + kind + '\\d*\\.xml$').test(n));
  if (files.length !== 1) return null;
  const xml = zip.file(files[0]).asText();
  const root = X.scan(xml);
  if (X.descendants(root, 'w:fldChar').length || X.descendants(root, 'w:instrText').length) return null;
  const pieces = [];
  function read(n) {
    if (n.name === 'w:fldSimple') {
      if ((X.attr(xml, n, 'w:instr') || '').trim().toUpperCase() !== 'PAGE') return false;
      pieces.push(null);
    } else if (n.name === 'w:t') pieces.push(compact(X.decodeEntities(X.innerXml(xml, n))));
    else for (const c of n.children || []) if (!read(c)) return false;
    return true;
  }
  if (!read(root) || !pieces.some(Boolean)) return null;
  return i => pieces.map(p => p === null ? String(i) : p).join('');
}

function pagesOf(view) {
  const pages = view?.pageTexts || (view?.pages === 1 ? [view.text] : []);
  if (!Array.isArray(pages) || !Number.isSafeInteger(view?.pages) || !view.pages ||
      pages.length !== view.pages || pages.some(p => typeof p !== 'string' || !compact(p)) ||
      compact(pages.join('')) !== compact(view.text)) return null;
  return pages.map(compact);
}

function bodyOnly(a, b, zip) {
  const pages = a.concat(b);
  for (const kind of ['header', 'footer']) {
    const literal = runningText(zip, kind);
    if (!literal) continue;
    const edge = pages.map((_, i) => literal((i < a.length ? i : i - a.length) + 1));
    const prefix = pages.every((p,i) => p.startsWith(edge[i]));
    const suffix = pages.every((p,i) => p.endsWith(edge[i]));
    if (!prefix && !suffix) continue;
    for (let i = 0; i < pages.length; i++) {
      pages[i] = prefix ? pages[i].slice(edge[i].length) : pages[i].slice(0, -edge[i].length);
    }
  }
  if (!pages.every(Boolean)) return null;
  return [pages.slice(0, a.length).join(''), pages.slice(a.length).join('')];
}

function knownChanges(source, result, plan) {
  const position = e => e.p?.node.start ?? e.anchorStart ?? plan.before?.body.children[e.slot]?.start ?? Infinity;
  const changes = plan.edits.filter(e => !['set_format', 'sectionBreak'].includes(e.op))
    .sort((a,b) => position(a) - position(b) || (a.start ?? 0) - (b.start ?? 0));
  let i = 0, j = 0;
  for (const e of changes) {
    const from = e.op === 'insert_paragraph' ? '' : compact(e.p.text.slice(e.start, e.end));
    const to = compact(e.value);
    if (from === to) continue;
    // Match the next intact prefix and then precisely one allowed edit.
    // At most one candidate is taken, never a global string replacement.
    let matched = false;
    while (i <= source.length && j <= result.length) {
      if (source.startsWith(from, i) && result.startsWith(to, j)) {
        i += from.length; j += to.length;
        matched = true;
        break;
      }
      if (i === source.length || j === result.length || source[i] !== result[j]) return false;
      i++; j++;
    }
    if (!matched) return false;
  }
  return source.slice(i) === result.slice(j);
}

function verifyRenderedContent(before, after, plan, original) {
  const a = pagesOf(before), b = pagesOf(after);
  if (!a || !b || b.length < a.length) return false;
  if (plan.structural && plan.edits[0].op !== 'sectionBreak') return a.length === b.length ? null : false;
  const change = a.length !== b.length;
  if (!change && knownChanges(a.join(''), b.join(''), plan)) return true;
  const body = bodyOnly(a, b, original);
  return Boolean(body && knownChanges(body[0], body[1], plan));
}

module.exports = { verifyRenderedContent };
