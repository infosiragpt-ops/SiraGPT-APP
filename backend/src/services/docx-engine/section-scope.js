'use strict';

// Resolve an outline section, not a physical page, section break, running
// header, bookmark, TOC item or a paragraph that happens to mention it.
const X = require('./xml-scan');
const { looseKey, findAll } = require('./ops');

function outlineLevel(xml, pPr) {
  const outline = pPr && X.child(pPr, 'w:outlineLvl');
  if (!outline) return null;
  const value = X.attr(xml, outline, 'w:val');
  return /^[0-9]$/.test(value) ? Number(value) : NaN;
}

function hiddenText(xml, node) {
  if (!node) return false;
  return ['w:vanish', 'w:webHidden'].some(name => X.descendants(node, name)
    .some(n => !/^(?:false|0|off)$/i.test(X.attr(xml, n, 'w:val'))));
}

function styles(session) {
  const xml = session.pkg.readEntryText('word/styles.xml');
  const definitions = new Map();
  const cache = new Map();
  let defaultStyle, defaultCharacter;
  const root = xml && X.child(X.scan(xml), 'w:styles');
  if (xml && !root) return null;
  for (const node of root ? X.childrenNamed(root, 'w:style') : []) {
    const id = X.attr(xml, node, 'w:styleId');
    if (!id || definitions.has(id)) return null;
    const type = X.attr(xml, node, 'w:type');
    if (type === 'paragraph' && /^(?:true|1|on)$/i.test(X.attr(xml, node, 'w:default'))) defaultStyle = id;
    if (type === 'character' && /^(?:true|1|on)$/i.test(X.attr(xml, node, 'w:default'))) defaultCharacter = id;
    const basedOn = X.child(node, 'w:basedOn');
    const label = X.child(node, 'w:name');
    const name = looseKey((label && X.attr(xml, label, 'w:val')) || id);
    // Some built-in styles omit outlineLvl. A direct level, including 9
    // (body text), takes precedence over a localized built-in style name.
    const standard = /^(?:heading|titulo|titre|uberschrift|titolo|cabecalho)\s*([1-9])$/.exec(name);
    const level = type === 'paragraph'
      ? outlineLevel(xml, X.child(node, 'w:pPr')) ?? (standard ? Number(standard[1]) - 1 : null) : null;
    const hidden = hiddenText(xml, node);
    definitions.set(id, { parent: basedOn && X.attr(xml, basedOn, 'w:val'), level, hidden });
  }
  function lookup(id, depth = 0) {
    if (!id || !definitions.has(id)) return { level: 9, hidden: false };
    if (depth > 32) return { level: NaN, hidden: true };
    if (!cache.has(id)) {
      const style = definitions.get(id);
      const parent = lookup(style.parent, depth + 1);
      cache.set(id, { level: style.level ?? parent.level, hidden: Boolean(style.hidden || parent.hidden) });
    }
    return cache.get(id);
  }
  const defaultHidden = lookup(defaultCharacter).hidden || hiddenText(xml, root && X.child(root, 'w:docDefaults'));
  return { lookup, defaultStyle, defaultHidden };
}

// A REF field can re-evaluate on open even when its own XML has not
// changed. Bookmark ranges can begin and end in different paragraphs.
function bookmarkTargets(m) {
  const targets = new Set();
  const active = new Set();
  X.walk(m.body, node => {
    if (node.name === 'w:p' && active.size) targets.add(node);
    if (node.name !== 'w:bookmarkStart' && node.name !== 'w:bookmarkEnd') return;
    const id = X.attr(m.xml, node, 'w:id');
    if (node.name === 'w:bookmarkStart') active.add(id);
    else active.delete(id);
    for (let p = node.parent; p; p = p.parent) if (p.name === 'w:p') targets.add(p);
  });
  return targets;
}

function sectionIndex(session, m) {
  const info = styles(session);
  if (!info) return null;
  const bookmarks = bookmarkTargets(m);
  const rows = [];
  const hiddenCells = new Set();
  for (const table of m.tables || []) {
    const style = X.child(X.child(table.node, 'w:tblPr') || { children: [] }, 'w:tblStyle');
    if (style && info.lookup(X.attr(m.xml, style, 'w:val')).hidden) {
      for (const row of table.rows) for (const cell of row.cells) hiddenCells.add(cell.id);
    }
  }
  for (const p of m.paragraphs) {
    const style = info.lookup(p.props.style || info.defaultStyle);
    const level = outlineLevel(m.xml, X.child(p.node, 'w:pPr')) ?? style.level;
    if (!Number.isInteger(level)) return null;
    const hidden = info.defaultHidden || style.hidden || hiddenCells.has(p.cell) ||
      X.descendants(p.node, 'w:rStyle').some(n => info.lookup(X.attr(m.xml, n, 'w:val')).hidden);
    const body = p.node.parent === m.body && !p.cell && !p.textbox;
    const unsafe = !body || hidden || p.protectedReason || p.hasObject || X.descendants(p.node, 'w:hyperlink').length;
    rows.push({ p, level, hidden, unsafe, bookmark: bookmarks.has(p.node), heading: level < 9 && !p.cell && !p.textbox });
  }
  return rows;
}

function sectionTarget(rows, task) {
  const key = looseKey(task.section);
  const headings = rows?.filter(r => r.heading && looseKey(r.p.text) === key);
  if (!key || headings?.length !== 1 || headings[0].unsafe)
    return { question: 'Indica el nombre de un único título de Word con nivel de esquema. Si se repite, señala una frase específica del párrafo.' };
  const head = headings[0];
  let count = 0;
  let target;
  for (let i = rows.indexOf(head) + 1; i < rows.length; i++) {
    const row = rows[i];
    if (row.heading && row.level <= head.level) break;
    const hits = findAll(row.p.text, task.from, { matchCase: true });
    if (!hits.length) continue;
    if (row.bookmark)
      return { question: 'El texto forma parte de un marcador de Word. Una referencia en otra sección podría cambiar al abrirlo. Indica un fragmento fuera del marcador.' };
    if (row.heading || row.unsafe)
      return { question: 'La coincidencia incluye un título, una tabla, un enlace o texto protegido. Indica una frase de un párrafo editable.' };
    // Keep scanning through the section even after finding a candidate.
    // A later protected match makes the entire selection unsafe.
    const nth = task.occurrence === 'last' ? hits.length : (task.occurrence ?? 1) - count;
    if (nth > 0 && nth <= hits.length) target = { paragraph: row.p, occurrence: nth };
    count += hits.length;
  }
  if (!target || (!task.occurrence && count !== 1))
    return { question: 'No hay una única coincidencia en esa sección. Indica el texto exacto y, si se repite, qué aparición quieres cambiar.' };
  return target;
}

module.exports = { sectionIndex, sectionTarget };
