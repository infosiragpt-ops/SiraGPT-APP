'use strict';

const { buildPartModel, cellText } = require('./model');
const { looseKey } = require('./ops');
const X = require('./xml-scan');

const MAIN = 'word/document.xml';
const canonical = value => String(value).normalize('NFC').replace(/\s+/g, ' ').trim();

// Resolve both axes in the same rectangular table. Do not guess offsets for
// merged/omitted cells, multi-level headers or repeated labels.
function locateCell(model, rowName, columnName) {
  const hits = [];
  for (const table of model.tables) {
    if (table.parentCell || table.node.parent !== model.body || table.rows.length < 2) continue;
    const [head, ...rows] = table.rows;
    const cols = head.cells.filter(c => looseKey(cellText(model, c)) === looseKey(columnName));
    if (!cols.length) continue;
    const named = rows.filter(row => row.cells.some(c => looseKey(cellText(model, c)) === looseKey(rowName)));
    if (!named.length) continue;
    if (cols.length !== 1 || named.length !== 1 || [head, named[0]].some(row =>
      row.cells.length !== head.cells.length || X.descendants(row.node, 'w:gridBefore').length ||
      row.cells.some(c => c.tables.length || c.gridSpan !== 1 || c.vMerge || X.descendants(c.node, 'w:hMerge').length))) return null;
    const cell = named[0].cells[cols[0].col];
    if (!cell || !named[0].cells.some(c => c !== cell && looseKey(cellText(model, c)) === looseKey(rowName))) return null;
    hits.push({ cell, table, value: cellText(model, cell) });
  }
  return hits.length === 1 ? hits[0] : null;
}

// Legacy model replies sometimes describe a cell as "row – column: value".
// This is a relationship, never an unordered bag of words. The same address
// must exist before and after and the value there must actually have changed.
function resolveCellClaims(values, original, edited, issues) {
  let before;
  let after;
  const proofs = [];
  const literals = [];
  for (const value of values) {
    const ref = /^(.{1,128}?)\s+[–—\-|]\s+([^:\n]{1,128}):\s*(.+)$/u.exec(value);
    if (!ref) { literals.push(value); continue; }
    const [, row, column, expected] = ref;
    const read = zip => buildPartModel({ name: MAIN, label: 'document', xml: zip.file(MAIN).asText() });
    before ||= read(original);
    after ||= read(edited);
    if (!after.tables.length && !before.tables.length && after.paragraphs.some(p => !p.cell && p.text.includes(value)) &&
      !before.paragraphs.some(p => !p.cell && p.text.includes(value))) {
      literals.push(value);
      continue;
    }
    const was = locateCell(before, row, column);
    const now = locateCell(after, row, column);
    if (!was || !now || was.cell.id !== now.cell.id || canonical(was.value) === canonical(now.value) ||
      canonical(now.value) !== canonical(expected) || now.cell.paragraphs.some(id => after.byId.get(id).paragraph.protectedReason)) {
      issues.push('No pude confirmar el nuevo valor en la intersección de la fila y la columna indicadas. Verifica las etiquetas y la celda editada.');
      continue;
    }
    proofs.push({ address: now.cell.id, changed: true });
    literals.push(expected);
  }
  return { proofs, literals };
}

// A text edit cannot change a table style, grid, row or cell property,
// even if the same words still render. Preserve the location of each node.
function tableShape(xml) {
  const roots = X.descendants(X.scan(xml), 'w:tbl');
  const records = (node, tags) => node.children.filter(n => tags.includes(n.name)).map(n => X.outerXml(xml, n));
  const children = (node, tag) => node.children.filter(n => n.name === tag);
  return JSON.stringify(roots.map(t => [
    X.startTag(xml, t), records(t, ['w:tblPr', 'w:tblGrid']),
    children(t, 'w:tr').map(r => [
      X.startTag(xml, r), records(r, ['w:trPr', 'w:tblPrEx']),
      children(r, 'w:tc').map(c => [X.startTag(xml, c), records(c, ['w:tcPr'])]),
    ]),
  ]));
}

module.exports = { locateCell, resolveCellClaims, tableShape };
