'use strict';

// Structural changes need a narrower contract than "allow layout changes".
// Resolve a complete instruction once against the original. Reopen the result
// and require the exact authorized bytes in *every* member of the ZIP.
const X = require('./xml-scan');
const { XMLValidator } = require('fast-xml-parser');
const MAIN = 'word/document.xml';
const NUMBERING = 'word/numbering.xml';
const LABELS = {
  removeParagraph: 'Retirando el párrafo indicado',
  sectionBreak: 'Insertando el salto de sección',
  numberList: 'Numerando la lista',
};
const isStructural = t => Object.hasOwn(LABELS, t.kind);
const missing = question => ({ question });
const simple = (p, body) => p.node.parent === body && !p.hasObject && !p.protectedReason &&
  !p.props.sectionBreak && !p.cell && !p.textbox && !p.node.children.some(n => !['w:pPr', 'w:r'].includes(n.name)) &&
  X.descendants(p.node, 'w:r').every(r => r.children.every(n => ['w:rPr', 'w:t'].includes(n.name)));

function breakAt(m, anchor, type) {
  const later = m.body.children.slice(m.body.children.indexOf(anchor.node) + 1);
  if (!later.some(n => ['w:p', 'w:tbl'].includes(n.name))) return null;
  let source;
  for (const element of later) {
    if (element.name === 'w:sectPr') { source = element; break; }
    const props = element.name === 'w:p' && X.child(element, 'w:pPr');
    if (props && X.child(props, 'w:sectPr')) { source = X.child(props, 'w:sectPr'); break; }
  }
  // A title page, restart, printer-specific markup or historical revision
  // cannot safely be repeated in the new section without further guidance.
  const allowed = ['w:headerReference', 'w:footerReference', 'w:type', 'w:pgSz', 'w:pgMar', 'w:cols', 'w:docGrid', 'w:vAlign'];
  if (!source || source.children.some(c => !allowed.includes(c.name))) return null;
  const refs = source.children.filter(c => ['w:headerReference', 'w:footerReference'].includes(c.name));
  const props = source.children.filter(c => !refs.includes(c) && c.name !== 'w:type');
  const join = nodes => nodes.map(c => X.outerXml(m.xml, c)).join('');
  const section = '<w:sectPr>' + join(refs) + '<w:type w:val="' + type + '"/>' + join(props) + '</w:sectPr>';
  const pp = X.child(anchor.node, 'w:pPr');
  if (pp && (pp.selfClosing || X.child(pp, 'w:pPrChange'))) return null;
  const at = pp ? pp.closeStart : anchor.node.openEnd;
  return [{ start: at, end: at, text: pp ? section : '<w:pPr>' + section + '</w:pPr>' }];
}

function numberBullets(session, m) {
  const xml = session.pkg.readEntryText(NUMBERING);
  if (!xml || XMLValidator.validate(xml) !== true) return null;
  const root = X.scan(xml).children[0];
  if (root.name !== 'w:numbering') return null;
  const items = m.paragraphs.filter(p => p.props.list);
  const id = items[0]?.props.numId;
  if (!id || items.some((p, i) => !simple(p, m.body) || p.props.numId !== id || (p.props.level || '0') !== '0' ||
      (i && m.body.children[m.body.children.indexOf(items[0].node) + i] !== p.node))) return null;
  const nums = X.childrenNamed(root, 'w:num');
  const defs = X.childrenNamed(root, 'w:abstractNum');
  const find = (nodes, attr, val) => {
    const matches = nodes.filter(c => X.attr(xml, c, attr) === val);
    return matches.length === 1 ? matches[0] : null;
  };
  const num = find(nums, 'w:numId', id);
  const ref = num && X.child(num, 'w:abstractNumId');
  const def = ref && find(defs, 'w:abstractNumId', X.attr(xml, ref, 'w:val'));
  if (!def || X.child(num, 'w:lvlOverride') || X.child(def, 'w:numStyleLink') || X.child(def, 'w:styleLink')) return null;
  const lvl = find(X.childrenNamed(def, 'w:lvl'), 'w:ilvl', '0');
  const fmt = lvl && X.child(lvl, 'w:numFmt');
  if (!fmt || X.attr(xml, fmt, 'w:val') !== 'bullet' || X.child(lvl, 'w:lvlPicBulletId')) return null;
  const next = (nodes, key) => nodes.reduce((max, n) => Math.max(max, Number(X.attr(xml, n, key)) + 1), 1);
  const newId = next(nums, 'w:numId'), newDef = next(defs, 'w:abstractNumId');
  if (![newId, newDef].every(n => Number.isSafeInteger(n) && n < 2147483647)) return null;
  // Add a new definition. Never edit a symbol font or an existing numbering
  // style used by a different list, header or footnote.
  const keep = tag => {
    const node = X.child(lvl, tag);
    return node ? X.outerXml(xml, node) : '';
  };
  const definition = '<w:abstractNum w:abstractNumId="' + newDef + '"><w:multiLevelType w:val="singleLevel"/>' +
    '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/>' + keep('w:suff') +
    '<w:lvlText w:val="%1."/>' + keep('w:lvlJc') + keep('w:pPr') + '</w:lvl></w:abstractNum>';
  const instance = '<w:num w:numId="' + newId + '"><w:abstractNumId w:val="' + newDef + '"/></w:num>';
  const numbering = X.applySplices(xml, [
    { start: nums[0].start, end: nums[0].start, text: definition },
    { start: nums.at(-1).end, end: nums.at(-1).end, text: instance },
  ]);
  const splices = [];
  for (const p of items) {
    const ids = X.descendants(p.node, 'w:numId');
    if (ids.length !== 1 || !ids[0].selfClosing) return null;
    const node = ids[0];
    const text = X.outerXml(m.xml, node).replace(/(\bw:val\s*=\s*["'])\d+(["'])/, (_, a, b) => a + newId + b);
    if (text === X.outerXml(m.xml, node)) return null;
    splices.push({ start: node.start, end: node.end, text });
  }
  return { splices, numbering, target: items[0].id };
}

function planStructure(session, task) {
  const m = session.model(MAIN);
  let patch;
  if (task.kind === 'numberList') {
    patch = numberBullets(session, m);
    if (!patch) return missing('No encontré una única lista de viñetas simple y continua. ¿Qué elementos debo numerar?');
  } else {
    const anchors = m.paragraphs.filter(p => p.text === task.context);
    const anchor = anchors[0];
    if (anchors.length !== 1 || !simple(anchor, m.body) || anchor.props.list ||
        /<w:(?:pageBreakBefore|pPrChange|sectPr)\b/.test(X.outerXml(m.xml, anchor.node)))
      return missing('Necesito el texto exacto de un único párrafo editable, sin elementos protegidos ni saltos.');
    const splices = task.kind === 'removeParagraph'
      ? [{ start: anchor.node.start, end: anchor.node.end, text: '' }] : breakAt(m, anchor, task.type);
    if (!splices || (task.kind === 'removeParagraph' && !m.paragraphs.some(p => p !== anchor && p.text && p.node.parent === m.body)))
      return missing('No puedo aplicar el cambio sin alterar la estructura de esa sección. ¿Qué otra ubicación puedo usar?');
    patch = { splices, target: anchor.id };
  }
  const expected = new Map([[MAIN, X.applySplices(m.xml, patch.splices)]]);
  if (patch.numbering) expected.set(NUMBERING, patch.numbering);
  function matches(zip) {
    if (Object.keys(zip.files).filter(k => !zip.files[k].dir).length !== session.pkg.originalEntries.size) return false;
    for (const [key, bytes] of session.pkg.originalEntries) {
      const wanted = expected.has(key) ? Buffer.from(expected.get(key)) : bytes;
      if (!zip.file(key)?.asNodeBuffer().equals(wanted)) return false;
    }
    return true;
  }
  return {
    structural: true, matches,
    edits: [{ op: task.kind, label: LABELS[task.kind] }],
    apply() {
      session.commit(MAIN, patch.splices);
      if (patch.numbering) session.pkg.parts.set(NUMBERING, { name: NUMBERING, label: 'numbering',
        xml: patch.numbering, original: session.pkg.readEntryText(NUMBERING) });
      session.changes.push({ op: task.kind, target: patch.target, before: '', after: LABELS[task.kind] });
    },
  };
}

module.exports = { planStructure, isStructural };
