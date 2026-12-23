'use strict';

// Resolve all addresses against the unchanged document before writing. The
// reopened result is checked independently against these preconditions.
const X = require('./xml-scan');
const { createDocxSession } = require('./session');
const { looseKey, findAll, formatTextSplices, inheritedRPr, paragraphXmlClone, newRun, textRangesSplices } = require('./ops');
const { sectionIndex, sectionTarget } = require('./section-scope');
const { locateCell } = require('./table-proof');
const { roleOf } = require('./context-request');

const PART = 'word/document.xml';
const main = session => session.model(PART);
const plain = (model, p) => p.node.parent === model.body && !p.textbox && !p.cell;
const raw = (model, p) => X.outerXml(model.xml, p.node);
const missing = question => ({ question });
const noChange = { unchanged: true };
const matches = (haystack, needle) => {
  const text = looseKey(haystack);
  const key = looseKey(needle);
  if (!key) return false;
  const escaped = key.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&');
  return new RegExp('(?:^|[^\\p{L}\\p{N}])' + escaped + '(?:$|[^\\p{L}\\p{N}])', 'u').test(text);
};
const isBreak = (m, p) => /<w:(?:sectPr|pageBreakBefore)\b|<w:br\b[^>]*w:type=["']page/.test(raw(m, p));
const normal = (m, p) => plain(m, p) && !p.protectedReason && !p.hasObject && !p.props.list &&
  !isBreak(m, p) && !/^(?:heading|titulo|title|título)/i.test(p.props.style || '') && !X.descendants(p.node, 'w:hyperlink').length;

function tablePersonPlan(m, task) {
  const hits = [];
  for (const table of m.tables) {
    for (const row of table.rows) {
      for (let ci = 0; ci + 1 < row.cells.length; ci += 1) {
        const labelCell = row.cells[ci];
        const valueCell = row.cells[ci + 1];
        if (labelCell.tables.length || valueCell.tables.length || valueCell.vMerge === 'continue') continue;
        const labelText = labelCell.paragraphs.map(id => m.byId.get(id).paragraph.text).join(' ').trim();
        if (roleOf(labelText) !== task.role) continue;
        const valueParas = valueCell.paragraphs.map(id => m.byId.get(id).paragraph).filter(p => !p.textbox);
        if (!valueParas.length) continue;
        hits.push({ cell: valueCell, paras: valueParas });
      }
    }
  }
  if (hits.length !== 1) return null;
  const { cell, paras } = hits[0];
  if (paras.some(p => p.protectedReason || p.hasObject || p.props.sectionBreak || isBreak(m, p))) return null;
  const populated = paras.filter(p => p.text.trim());
  if (!populated.length) return null;
  if (populated.some(p => matches(p.text, task.value))) return noChange;
  if (task.ordinal && populated.length + 1 !== task.ordinal) {
    return missing('El orden solicitado no coincide con el bloque actual. ¿Después de qué nombre lo inserto?');
  }
  const anchor = populated.at(-1);
  if (anchor.node.parent !== cell.node) return null;
  const slot = cell.node.children.indexOf(anchor.node) + 1;
  return {
    op: 'insert_paragraph',
    args: { after: anchor.id, text: task.value, style_from: anchor.id },
    cellId: cell.id,
    anchorStart: anchor.node.end,
    slot,
    value: task.value,
    template: anchor,
  };
}

function personPlan(m, task) {
  if (!task.value) return missing('¿Qué nombre completo debo añadir al grupo indicado?');
  const paras = m.paragraphs.filter(p => plain(m, p));
  const heads = paras.filter(p => roleOf(p.text.split(/[:：]/, 1)[0]) === task.role);
  if (heads.some(p => p.text.includes(':') && matches(p.text.split(':').slice(1).join(':'), task.value))) return noChange;
  if (heads.length === 0) {
    const tableHit = tablePersonPlan(m, task);
    if (tableHit) return tableHit;
  }
  if (heads.length !== 1) return missing(heads.length
    ? 'Hay varios bloques con esa función. ¿En cuál debo añadir el nombre?'
    : 'No identifiqué el bloque de personas. ¿Después de qué nombre o encabezado lo coloco?');
  const header = heads[0];
  const index = paras.indexOf(header);
  const inline = /^([^:：]+)[:：]\s*(.+)$/u.exec(header.text);
  let anchor = header;
  let template = inline && header;
  let count = inline ? 1 : 0;
  const names = inline ? [inline[2]] : [];
  for (const next of paras.slice(index + 1)) {
    if (isBreak(m, next) || roleOf(next.text.split(/[:：]/, 1)[0])) break;
    const txt = next.text.trim();
    if (!txt && !count) continue;
    if (!txt || next.hasObject || next.props.list) break;
    if (count && /^(?:https?:\/\/|orcid\b|(?:correo|afiliaci[oó]n|instituci[oó]n)\s*:)|^[^\s@]+@/iu.test(txt)) { anchor = next; continue; }
    if (inline || /^(?:heading|titulo|title|título)/i.test(next.props.style || '') ||
        /[:：\d]/u.test(txt) || txt.length > 120 || /[.!?;]$/u.test(txt) ||
        (count && (template.props.style !== next.props.style || template.props.align !== next.props.align))) break;
    if (!/^[\p{L}\p{M}.'’,-]+(?:\s+[\p{L}\p{M}.'’,-]+){1,10}$/u.test(txt)) break;
    names.push(txt);
    count++;
    anchor = next;
    template = next;
  }
  if (!template || header.protectedReason || template.protectedReason || anchor.protectedReason || isBreak(m, anchor))
    return missing('¿Qué párrafo editable debo usar como referencia para el nuevo nombre?');
  if (names.some(name => matches(name, task.value))) return noChange;
  if (task.ordinal && count + 1 !== task.ordinal) return missing('El orden solicitado no coincide con el bloque actual. ¿Después de qué nombre lo inserto?');
  const value = inline ? task.label.charAt(0).toUpperCase() + task.label.slice(1) + ': ' + task.value : task.value;
  return insertion(m, anchor, 'after', value, template);
}

function insertion(m, anchor, side, value, template) {
  if (!value?.trim()) return missing('¿Qué texto exacto quieres insertar?');
  if (!anchor || anchor.node.parent !== m.body || anchor.protectedReason || anchor.props?.sectionBreak ||
      (side === 'before' && anchor.props && isBreak(m, anchor))) return missing('¿Qué párrafo o tabla debo usar como referencia sin mover el salto de sección?');
  if (!template && anchor.props && normal(m, anchor)) template = anchor;
  const slot = m.body.children.indexOf(anchor.node) + (side === 'after' ? 1 : 0);
  const sibling = m.body.children[side === 'after' ? slot : slot - 1];
  if (sibling && m.paragraphs.some(p => p.node === sibling && p.text === value)) return noChange;
  if (!template) {
    const choices = m.paragraphs.filter(p => normal(m, p));
    template = choices.find(p => p.node.start >= anchor.node.end) || choices.at(-1);
  }
  return { op: 'insert_paragraph', args: { [side]: anchor.id, text: value, ...(template ? { style_from: template.id } : {}) },
    slot, value, template: template || (anchor.props ? anchor : null) };
}

function replacement(m, p, from, value, cell, occurrence = null) {
  if (!p || p.protectedReason || p.hasObject || p.textbox || X.descendants(p.node, 'w:hyperlink').length)
    return missing('La ubicación contiene campos, enlaces o elementos protegidos. ¿Qué texto editable debo cambiar?');
  const hits = findAll(p.text, from, { matchCase: true });
  if (!from.trim()) return missing('¿Qué fragmento exacto y único debo reemplazar en esa ubicación?');
  const chosen = occurrence !== null
    ? (Number.isInteger(occurrence) && occurrence >= 1 && occurrence <= hits.length ? hits[occurrence - 1] : null)
    : (hits.length === 1 ? hits[0] : null);
  if (!chosen) return missing('¿Qué fragmento exacto y único debo reemplazar en esa ubicación?');
  const { start, end } = chosen;
  const next = p.text.slice(0, start) + value + p.text.slice(end);
  // Preserve an already complete label when the match is unique. With
  // repeated text only the selected span is replaced, even if the inserted
  // text happens to equal the entire old paragraph. Keep no-ops as
  // constraints so conflicting or overlapping clauses still fail.
  if (from === value || next === p.text || (hits.length === 1 && p.text === value))
    return { unchanged: true, p, start, end, op: 'replace_text' };
  return { op: cell ? 'set_cell' : 'replace_text',
    args: cell
      ? { cell: cell.id, text: value }
      : { target: p.id, find: from, replace: value, match_case: true, occurrence: occurrence ?? 1 },
    p, next, start, end, value };
}

// A list index is meaningful only for a single unambiguous decimal series
// starting at 1, without restarts or nesting. Do not count body paragraphs.
function listPoint(m, session, number, suffix = null) {
  const list = m.paragraphs.filter(p => plain(m, p) && p.props.list);
  if (!list.length || !number || number > list.length ||
      m.paragraphs.filter(p => p.props.list).length !== list.length) return [];
  const ids = list.map(p => {
    const props = X.child(X.child(p.node, 'w:pPr'), 'w:numPr');
    const level = X.child(props, 'w:ilvl');
    const id = X.child(props, 'w:numId');
    return id && (!level || X.attr(m.xml, level, 'w:val') === '0') ? X.attr(m.xml, id, 'w:val') : null;
  });
  const xml = session.pkg.readEntryText('word/numbering.xml');
  if (!ids[0] || !xml || new Set(ids).size !== 1) return [];
  const root = X.scan(xml);
  const num = X.descendants(root, 'w:num').find(n => X.attr(xml, n, 'w:numId') === ids[0]);
  if (!num || X.child(num, 'w:lvlOverride')) return [];
  const ref = X.child(num, 'w:abstractNumId');
  const spec = ref && X.descendants(root, 'w:abstractNum').find(n => X.attr(xml, n, 'w:abstractNumId') === X.attr(xml, ref, 'w:val'));
  const lvl = spec && X.childrenNamed(spec, 'w:lvl').find(n => X.attr(xml, n, 'w:ilvl') === '0');
  const fmt = lvl && X.child(lvl, 'w:numFmt');
  const start = lvl && X.child(lvl, 'w:start');
  if (!fmt || X.attr(xml, fmt, 'w:val') !== 'decimal' || !start || X.attr(xml, start, 'w:val') !== '1') return [];
  const label = X.child(lvl, 'w:lvlText');
  if (suffix && (!label || X.attr(xml, label, 'w:val') !== '%1' + suffix)) return [];
  return [list[number - 1]];
}

function resolve(session, m, task, sections) {
  if (task.kind === 'sectionReplace') {
    const target = sectionTarget(sections, task);
    return target.question ? target : replacement(m, target.paragraph, task.from, task.value, null, target.occurrence);
  }
  if (task.kind === 'person') return personPlan(m, task);
  if (task.kind === 'invalidDate') return missing('¿Qué fecha válida debo usar, con día, mes y año?');
  if (task.kind === 'afterTable') {
    const tables = m.tables.filter(t => t.node.parent === m.body);
    const table = task.index === null ? (tables.length === 1 && tables[0]) : tables[task.index - 1];
    if (!table) return missing('¿Debajo de qué tabla debo colocar la nota? Indica el número de tabla.');
    return insertion(m, table, 'after', task.value);
  }
  if (task.kind === 'cell') {
    const hit = locateCell(m, task.row, task.column);
    if (!hit || hit.cell.paragraphs.length !== 1) return missing('No encontré una sola celda para esa fila y columna. ¿Qué tabla y etiquetas debo usar?');
    if (hit.value === task.value) return noChange;
    if (hit.value !== task.from) return missing('El valor actual de esa celda no coincide con el indicado. ¿Qué texto debo reemplazar?');
    return replacement(m, m.byId.get(hit.cell.paragraphs[0]).paragraph, hit.value, task.value, hit.cell);
  }
  const paragraphs = m.paragraphs.filter(p => plain(m, p));
  const context = task.context || task.qualifier || '';
  const point = /^(?:del |el )?(?:punto|actividad|item) (\d+)(?: de la lista(?: numerada)?)?$/.exec(looseKey(context));
  let candidates = point ? listPoint(m, session, Number(point[1])) : paragraphs;
  if (task.context && !point) {
    const exact = candidates.filter(p => p.text.includes(context) && matches(p.text, context));
    const labels = candidates.filter(p => /[:：]/.test(p.text) && looseKey(p.text.split(/[:：]/, 1)[0]) === looseKey(context));
    // "En la fase norte" identifies a label. A note mentioning that phase
    // is not a second label. Quoted "contiene" retains its literal scope.
    candidates = task.quotedContext ? exact : labels.length && task.kind === 'replace'
      ? labels : candidates.filter(p => matches(p.text, context));
  }
  if (task.kind === 'format') {
    const hits = candidates.filter(p => p.text.includes(task.text));
    if (hits.length !== 1 || hits[0].text.indexOf(task.text) !== hits[0].text.lastIndexOf(task.text))
      return missing('¿Qué frase única quieres formatear? Indica también el párrafo si se repite.');
    const p = hits[0];
    if (p.protectedReason || p.hasObject || X.descendants(p.node, 'w:hyperlink').length ||
        findAll(p.text, task.text).length !== 1 || p.map.some(({ seg }) => seg.kind !== 't'))
      return missing('La selección cruza un campo, un enlace o un salto. ¿Qué texto simple debo formatear?');
    const props = { [task.property]: task.enable };
    const patches = formatTextSplices(m.xml, p, task.text, props);
    const expected = X.applySplices(raw(m, p), patches.map(s => ({ ...s, start: s.start - p.node.start, end: s.end - p.node.start })));
    if (!patches.length || expected === raw(m, p)) return noChange;
    return { op: 'set_format', args: { target: p.id, text: task.text, ...props }, p, next: p.text, expected, value: task.text };
  }
  if (task.kind === 'paragraph') {
    if (candidates.length !== 1) return missing('¿Qué frase identifica un único párrafo de referencia?');
    const anchor = candidates[0];
    // A heading's body follows it even when the requested insertion goes
    // before it. Never inherit emphasis from the end of the prior section.
    const neighbor = task.heading && m.body.children[m.body.children.indexOf(anchor.node) + 1];
    const sibling = neighbor && m.paragraphs.find(p => p.node === neighbor && normal(m, p));
    return insertion(m, anchor, task.side, task.value, sibling || (normal(m, anchor) ? anchor : null));
  }
  if (task.kind === 'date') {
    const hits = [];
    for (const p of candidates) {
      const pattern = /\b(\d{1,2})\s+de\s+(\p{L}+)(?:\s+de[l]?\s+(\d{4}))?\b/giu;
      for (const match of p.text.matchAll(pattern)) {
        if (Number(match[1]) !== Number(task.day) || looseKey(match[2]) !== task.month || (task.year && match[3] !== task.year)) continue;
        if (task.qualifier.startsWith('de ')) {
          const left = looseKey(p.text.slice(0, match.index)).split(/[,.;\n]/).at(-1);
          if (!matches(left, task.qualifier.slice(3))) continue;
        }
        let value = task.value;
        if (match[3] && !task.newYear) {
          const [day, month] = value.split(' de ');
          if (!require('./context-request').dateValue(day, looseKey(month), match[3])) return missing('¿Qué fecha válida debo usar en ese año?');
          value += ' de ' + match[3];
        }
        hits.push([p, match[0], value]);
      }
    }
    if (hits.length !== 1) return missing('¿En qué frase figura la fecha que quieres cambiar? Hay varias coincidencias o la fecha no coincide.');
    return replacement(m, ...hits[0]);
  }
  if (task.kind === 'field') candidates = candidates.filter(p => looseKey(p.text.split(/[:：]/, 1)[0]) === looseKey(context));
  if (task.field && !['texto', 'valor'].includes(task.field)) candidates = candidates.filter(p =>
    matches(p.text.slice(0, p.text.indexOf(task.from)), task.field));
  candidates = candidates.filter(p => p.text.includes(task.from));
  if (task.kind === 'first' && candidates.length) {
    const firstHit = m.paragraphs.find(p => p.text.includes(task.from));
    if (candidates[0] !== firstHit) return missing('La primera aparición está fuera de los párrafos del cuerpo. ¿Qué ubicación quieres editar?');
    candidates = [firstHit];
  }
  if (candidates.length !== 1) return missing('¿Qué párrafo contiene tanto la referencia como el valor que quieres cambiar? Indica una frase que lo distinga.');
  return replacement(m, candidates[0], task.from, task.value, null, task.kind === 'first' ? 1 : null);
}

function planContextEdit(session, tasks) {
  const { planStructure, isStructural } = require('./structural-edit');
  if (tasks.some(isStructural)) return tasks.length === 1
    ? planStructure(session, tasks[0])
    : missing('Para poder verificar la estructura, indica ese cambio por separado.');
  const before = main(session);
  const sections = tasks.some(t => t.kind === 'sectionReplace') ? sectionIndex(session, before) : null;
  const edits = [];
  const constraints = [];
  for (const task of tasks) {
    const change = resolve(session, before, task, sections);
    if (change.question) return change;
    if (change.unchanged && !change.p) continue;
    const same = constraints.filter(e => e.p ? e.p === change.p : (e.cellId || '') === (change.cellId || '') && e.slot === change.slot);
    if (same.some(e => e.op !== 'replace_text' || change.op !== 'replace_text' ||
        (e.start < change.end && change.start < e.end)))
      return missing('Hay indicaciones distintas para la misma ubicación. ¿Qué cambio debe quedar allí?');
    constraints.push(change);
    if (change.unchanged) continue;
    // Work right to left within a paragraph. A replacement containing
    // another needle must not become the target of a subsequent edit.
    const later = edits.find(e => e.p === change.p && e.start < change.start);
    if (later) edits.splice(edits.indexOf(later), 0, change);
    else edits.push(change);
  }
  return { before, edits };
}

// Verify the inverse diff on freshly opened bytes. Remove ONLY the intended
// new siblings and restore ONLY the targeted text. All other XML, including
// run/paragraph formatting, breaks, fields and table geometry must match.
function checkContextEdit(plan, bytes) {
  if (plan.structural) {
    const zip = require('../document-editing/edit-output-proof').assertBoundedOfficePackage(bytes);
    const passed = plan.matches(zip);
    return { passed, issues: passed ? [] : ['La copia no coincide con el cambio de estructura solicitado.'],
      checkedOperations: 1, method: 'exact-structural-xml' };
  }
  const { before, edits } = plan;
  const after = main(createDocxSession(bytes));
  const bodyAdditions = edits.filter(e => !e.p && !e.cellId).sort((a, b) => a.slot - b.slot);
  const cellAdditions = edits.filter(e => !e.p && e.cellId).sort((a, b) => a.slot - b.slot);
  const undo = [];
  const added = new Set();
  const fail = () => ({ passed: false, issues: ['La copia no coincide con el texto, la posición o el formato solicitados.'] });
  for (const [i, e] of bodyAdditions.entries()) {
    const node = after.body.children[e.slot + i];
    const p = after.paragraphs.find(candidate => candidate.node === node);
    if (!p || p.text !== e.value || p.protectedReason || p.hasObject || p.cell || p.props.sectionBreak ||
        p.runs.length !== 1 || p.map.some(({ seg }) => seg.kind !== 't') ||
        node.children.some(n => !['w:r', 'w:pPr'].includes(n.name)) || isBreak(after, p)) return fail();
    const run = newRun(e.template ? inheritedRPr(before, e.template) : '', e.value);
    const expected = e.template ? paragraphXmlClone(before.xml, e.template, run) : '<w:p>' + run + '</w:p>';
    if (raw(after, p) !== expected) return fail();
    added.add(p);
    undo.push({ start: node.start, end: node.end, text: '' });
  }
  const seenByCell = new Map();
  for (const e of cellAdditions) {
    const offset = seenByCell.get(e.cellId) || 0;
    seenByCell.set(e.cellId, offset + 1);
    const cell = after.byId.get(e.cellId)?.cell;
    const node = cell?.node.children[e.slot + offset];
    const p = after.paragraphs.find(candidate => candidate.node === node);
    if (!p || p.text !== e.value || p.protectedReason || p.hasObject || p.cell !== e.cellId || p.props.sectionBreak ||
        p.runs.length !== 1 || p.map.some(({ seg }) => seg.kind !== 't') ||
        node.children.some(n => !['w:r', 'w:pPr'].includes(n.name)) || isBreak(after, p)) return fail();
    const run = newRun(e.template ? inheritedRPr(before, e.template) : '', e.value);
    const expected = e.template ? paragraphXmlClone(before.xml, e.template, run) : '<w:p>' + run + '</w:p>';
    if (raw(after, p) !== expected) return fail();
    added.add(p);
    undo.push({ start: node.start, end: node.end, text: '' });
  }
  const current = after.paragraphs.filter(p => !added.has(p));
  if (current.length !== before.paragraphs.length) return fail();
  for (const e of edits.filter(e => e.p)) {
    const orig = e.p;
    const ranges = edits.filter(edit => edit.p === orig);
    if (ranges[0] !== e) continue;
    const p = current[before.paragraphs.indexOf(orig)];
    const next = ranges.length === 1 ? e.next : X.applySplices(orig.text, ranges.map(r => ({ start: r.start, end: r.end, text: r.value })));
    if (!p || p.text !== next || p.cell !== orig.cell) return fail();
    if (e.op === 'set_format') {
      if (raw(after, p) !== e.expected) return fail();
      undo.push({ start: p.node.start, end: p.node.end, text: raw(before, orig) });
      continue;
    }
    if (p.map.length !== orig.map.length) return fail();
    // Bound every changed w:t and its attributes too. An equal paragraph
    // string can still hide letters moved into the wrong run.
    const textPatches = textRangesSplices(before.xml, orig, ranges)
      .map(s => ({ ...s, start: s.start - orig.node.start, end: s.end - orig.node.start }));
    if (X.applySplices(raw(before, orig), textPatches) !== raw(after, p)) return fail();
    const restore = [];
    for (const [i, { seg }] of p.map.entries()) {
      const old = orig.map[i].seg;
      if (seg.kind !== old.kind) return fail();
      if (seg.text === old.text) continue;
      if (old.kind !== 't' || !ranges.some(r => old.end > r.start && old.start < r.end)) return fail();
      restore.push({ start: seg.node.start - p.node.start, end: seg.node.end - p.node.start, text: X.outerXml(before.xml, old.node) });
    }
    if (X.applySplices(raw(after, p), restore) !== raw(before, orig)) return fail();
    undo.push({ start: p.node.start, end: p.node.end, text: raw(before, orig) });
  }
  if (X.applySplices(after.xml, undo) !== before.xml) return fail();
  return { passed: true, issues: [], checkedOperations: edits.length, method: 'reopened-xml' };
}

module.exports = { planContextEdit, checkContextEdit, listPoint };
