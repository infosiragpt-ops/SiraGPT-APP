'use strict';

const { XMLParser } = require('fast-xml-parser');
const { excelColLetter } = require('../xlsx-safe-workbook');
const { listXlsxSheets, splitCellRef } = require('./xlsx-adapter');
const { assertBoundedOfficePackage } = require('./edit-output-proof');

const XL = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const BOOK = 'xl/workbook.xml';
const META = XMLParser.getMetaDataSymbol();
const key = (part, ref) => part + '!' + ref;
const attr = (node, name) => node?.[':@']?.['@_' + name];
const hidden = node => ['true', '1'].includes(attr(node, 'hidden'));
const own = (nodes, tag) => nodes.filter(n => Object.hasOwn(n, tag));

function requireSafe(ok) {
  if (ok) return;
  const error = new Error('No pude garantizar la integridad de las fórmulas o de una zona protegida u oculta. No se guardó ninguna copia.');
  error.code = 'XLSX_RECALC_UNSAFE';
  throw error;
}

// Metadata offsets let us remove just the exact value element, never rewrite a
// formula, a style or the surrounding XML. Keep CRLF offsets on the same basis.
function parse(xml, root) {
  requireSafe(xml && xml.length <= 6_000_000 && !/<!DOCTYPE|<!ENTITY/i.test(xml));
  let count = 0;
  for (const _ of xml.matchAll(/<[^/!?]/g)) requireSafe(++count <= 220_000);
  let nodes;
  try {
    nodes = new XMLParser({
      preserveOrder: true, captureMetaData: true, ignoreAttributes: false, parseTagValue: false,
    }).parse(xml.replaceAll('\r', ' '));
  } catch { requireSafe(false); }
  const roots = own(nodes, root);
  requireSafe(roots.length === 1 && attr(roots[0], 'xmlns') === XL);
  return roots[0][root];
}

function markPending(xml, nodes, calc) {
  if (!calc) {
    const next = nodes.find(n => /^(oleSize|customWorkbookViews|pivotCaches|smartTagPr|smartTagTypes|webPublishing|fileRecoveryPr|webPublishObjects|extLst)$/.test(Object.keys(n)[0]));
    const at = next ? next[META]?.startIndex : xml.lastIndexOf('</workbook>');
    requireSafe(at > 0 && xml[at] === '<');
    return xml.slice(0, at) + '<calcPr fullCalcOnLoad="1" forceFullCalc="1" calcCompleted="0"/>' + xml.slice(at);
  }
  const at = calc[META]?.startIndex;
  const tag = xml.slice(at).match(/^<calcPr\b[^<>]*>/)?.[0];
  requireSafe(tag);
  let next = tag;
  for (const [name, value] of [['fullCalcOnLoad', '1'], ['forceFullCalc', '1'], ['calcCompleted', '0']]) {
    const pattern = new RegExp('(\\s' + name + '\\s*=\\s*["\'])[^"\']*(["\'])');
    next = pattern.test(next) ? next.replace(pattern, (_, a, b) => a + value + b)
      : next.replace(/\/?>$/, end => ' ' + name + '="' + value + '"' + end);
  }
  return xml.slice(0, at) + next + xml.slice(at + tag.length);
}

// A strict subset of A1 notation. Neither evaluate user formulas nor infer
// dependencies of functions such as INDIRECT, named ranges or external links.
// Oversized ranges trigger a warning without expanding them into a whole grid.
function references(text, part, byName, budget) {
  if (!text || text.length > 8192) return null;
  const cell = /(?:(?:'((?:[^']|''){1,62})'|([\p{L}\p{N}_.]{1,31}))!)?(\$?[A-Z]{1,3}\$?[1-9]\d{0,6})(?::(\$?[A-Z]{1,3}\$?[1-9]\d{0,6}))?(?![\p{L}\p{N}_.!])/iyu;
  const other = /(?:SUM|MIN|MAX|AVERAGE|COUNT|ROUND|IF|ABS|LEN|PRODUCT)\s*\(|\d+(?:\.\d+)?|[-+*/(),^%=<>&\s]+/iy;
  const refs = [];
  for (let i = 0; i < text.length;) {
    cell.lastIndex = other.lastIndex = i;
    const match = cell.exec(text);
    if (!match) {
      if (!other.test(text)) return null;
      i = other.lastIndex;
      continue;
    }
    i = cell.lastIndex;
    const name = match[1]?.replaceAll("''", "'") || match[2];
    const source = name ? byName.get(name.toLowerCase()) : part;
    const a = splitCellRef(match[3].replaceAll('$', ''));
    const b = match[4] ? splitCellRef(match[4].replaceAll('$', '')) : a;
    if (!source || !a || !b || a.row > b.row || a.colIndex > b.colIndex ||
      b.row > 1048576 || b.colIndex > 16384) return null;
    const size = (b.row - a.row + 1) * (b.colIndex - a.colIndex + 1);
    if (size > 4096 || size > budget.left) return null;
    budget.left -= size;
    for (let r = a.row; r <= b.row; r++) {
      for (let c = a.colIndex; c <= b.colIndex; c++) refs.push(key(source, excelColLetter(c) + r));
    }
  }
  return refs;
}

function columnVisibility(nodes) {
  const flags = new Int32Array(16386);
  for (const group of own(nodes, 'cols')) {
    for (const col of own(group.cols, 'col')) {
      if (!hidden(col)) continue;
      const first = Number(attr(col, 'min')); const last = Number(attr(col, 'max'));
      requireSafe(Number.isInteger(first) && Number.isInteger(last) && first > 0 && last <= 16384 && first <= last);
      flags[first]++; flags[last + 1]--;
    }
  }
  for (let i = 1; i <= 16384; i++) flags[i] += flags[i - 1];
  return flags;
}

function pendingNotice(report) {
  const manual = report.manual ? ' El cálculo está en modo manual.' : '';
  const retained = report.retained ? ' Conservé los resultados en zonas protegidas u ocultas. Otros lectores podrían mostrar valores anteriores.'
    : report.uncertain || report.alreadyPending ? ' Otros lectores podrían mostrar valores anteriores.' : '';
  return 'Recálculo pendiente.' + manual + retained + ' Recalcula y guarda la copia en Excel antes de usar los resultados.';
}

// Post-pass on a bounded, already verified literal edit. Follow proven edges
// through read-only sheets too, but never modify their XML. Unknown edges only
// mark the workbook pending. They do not authorize changes to other cells.
function invalidateXlsxResults(buffer, operations) {
  const zip = assertBoundedOfficePackage(buffer);
  const book = zip.file(BOOK)?.asText();
  const nodes = parse(book, 'workbook');
  const calcs = own(nodes, 'calcPr');
  requireSafe(calcs.length <= 1);
  const calc = calcs[0];
  const report = {
    pending: true, manual: attr(calc, 'calcMode') === 'manual',
    alreadyPending: ['0', 'false'].includes(attr(calc, 'calcCompleted')),
    cleared: 0, retained: 0, uncertain: false,
  };
  const targets = new Set();
  const touched = new Set();
  for (const op of operations) {
    if (op.kind === 'format_range') {
      touched.add(op.partName);
      continue;
    }
    for (const { partName, address } of op.locations || [{ partName: op.allowedPartNames[0], address: op.address }]) {
      requireSafe(partName && address);
      targets.add(key(partName, address));
      touched.add(partName);
    }
  }
  const unchanged = { buffer, changed: [], report: report.alreadyPending ? report : null };
  const sheets = listXlsxSheets(buffer);
  const declarations = own(nodes, 'sheets')[0]?.sheets || [];
  const tabs = own(declarations, 'sheet');
  const byName = new Map();
  requireSafe(tabs.length === sheets.length);
  for (const [i, { partName, relId }] of sheets.entries()) {
    const name = attr(tabs[i], 'name')?.toLowerCase();
    requireSafe(name && !byName.has(name) && attr(tabs[i], 'r:id') === relId && zip.file(partName));
    byName.set(name, partName);
  }

  const seen = new Set(); const reverse = new Map(); const cached = [];
  const budget = { left: 100_000 };
  let needsCalculation = false;
  for (const [i, { partName }] of sheets.entries()) {
    const xml = zip.file(partName).asText();
    if (!touched.has(partName) && (!targets.size || !/<(?:[\w.-]+:)?f(?=[\s/>])/.test(xml))) continue;
    let sheet;
    try { sheet = parse(xml, 'worksheet'); } catch (error) {
      if (touched.has(partName)) throw error;
      report.uncertain = true;
      continue;
    }
    const locked = (attr(tabs[i], 'state') || 'visible') !== 'visible' ||
      sheet.some(n => n.sheetProtection || n.protectedRanges);
    requireSafe(!locked || !touched.has(partName));
    if (!targets.size) continue;
    const columns = columnVisibility(sheet);
    const data = own(sheet, 'sheetData');
    requireSafe(data.length === 1);
    let formulas = 0;
    for (const row of own(data[0].sheetData, 'row')) {
      for (const cell of own(row.row, 'c')) {
        const address = attr(cell, 'r');
        const here = key(partName, address);
        const formula = own(cell.c, 'f')[0];
        if (!formula && !targets.has(here)) continue;
        const position = splitCellRef(address);
        requireSafe(position && position.colIndex <= 16384 && !seen.has(here));
        seen.add(here);
        const readonly = locked || hidden(row) || columns[position.colIndex] > 0;
        requireSafe(!readonly || !targets.has(here));
        if (!formula) continue;
        formulas++;
        requireSafe(seen.size <= 50_000);
        if (targets.has(here)) needsCalculation = true;
        const refs = !formula[':@'] && formula.f.length === 1 && references(formula.f[0]?.['#text'], partName, byName, budget);
        if (!refs) { report.uncertain = true; continue; }
        for (const ref of refs) {
          if (!reverse.has(ref)) reverse.set(ref, []);
          reverse.get(ref).push(here);
        }
        const value = own(cell.c, 'v')[0];
        // <v/> and <v></v> are placeholders. A literal <v>0</v> is a real cached result.
        if (value?.v.length) cached.push({ here, partName, readonly, at: value[META]?.startIndex });
      }
    }
    if ((xml.match(/<(?:[\w.-]+:)?f(?=[\s/>])/g) || []).length !== formulas) report.uncertain = true;
  }
  for (const ref of targets) requireSafe(seen.has(ref));
  const affected = new Set(targets);
  for (const ref of affected) {
    for (const next of reverse.get(ref) || []) {
      needsCalculation = true;
      affected.add(next);
    }
  }
  if (!needsCalculation && !report.uncertain) return unchanged;

  const edits = new Map();
  for (const { partName, here, at, readonly } of cached) {
    if (!affected.has(here)) continue;
    if (readonly) { report.retained++; continue; }
    if (!edits.has(partName)) edits.set(partName, []);
    edits.get(partName).push(at);
  }
  for (const [part, offsets] of edits) {
    const xml = zip.file(part).asText();
    const fragments = [];
    let start = 0;
    const value = /<v>[^<]*<\/v>|<v\s*\/>/y;
    for (const at of offsets) {
      value.lastIndex = at;
      requireSafe(at >= start && value.test(xml));
      fragments.push(xml.slice(start, at));
      start = value.lastIndex;
      report.cleared++;
    }
    zip.file(part, fragments.join('') + xml.slice(start));
  }
  const marked = markPending(book, nodes, calc);
  if (marked !== book) zip.file(BOOK, marked);
  const changed = [...edits.keys(), ...(marked !== book ? [BOOK] : [])];
  return { buffer: changed.length ? zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' }) : buffer, changed, report };
}

module.exports = { invalidateXlsxResults, pendingNotice };
