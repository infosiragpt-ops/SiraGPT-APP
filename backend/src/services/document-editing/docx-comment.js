'use strict';

const { openDocxPackage, readOfficeXml, readSafeXml } = require('../docx-engine/package');
const { buildPartModel } = require('../docx-engine/model');
const { sectionIndex } = require('../docx-engine/section-scope');
const X = require('../docx-engine/xml-scan');

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const P = 'http://schemas.openxmlformats.org/package/2006/';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
const BODY = 'word/document.xml', NOTES = 'word/comments.xml';
const RELS = 'word/_rels/document.xml.rels', TYPES = '[Content_Types].xml';
const unsupported = 'No pude verificar un comentario clásico de Word en ese párrafo. Elige un párrafo de texto normal del cuerpo, sin campos, revisiones ni otros comentarios. Conservé el original.';

function check(ok) {
  if (!ok) throw new Error('unsupported_word_comment');
}

function root(xml, name, namespace, xmlns = 'xmlns') {
  const [node] = X.scan(xml).children;
  check(node?.name === name && X.attr(xml, node, xmlns) === namespace);
  return node;
}

function append(xml, node, child) {
  return node.selfClosing ? xml.slice(0, node.openEnd - 2) + '>' + child + '</' + node.name + '>' + xml.slice(node.end)
    : xml.slice(0, node.closeStart) + child + xml.slice(node.closeStart);
}

// Only the standard transitional, non-threaded comments part. Don't create
// a second comments stream beside a custom, external or modern one.
function graph(pkg) {
  const entries = [...pkg.originalEntries.keys()];
  check(!entries.some(name => name !== NOTES && /(?:^|\/)(?:comments[^/]*\.xml|people\.xml)$/i.test(name)));
  const existing = Boolean(pkg.zip.file(NOTES));
  const packageLinks = readOfficeXml(pkg.zip.file('_rels/.rels'));
  const packageRoot = root(packageLinks, 'Relationships', P + 'relationships');
  const parts = packageRoot.children.filter(node => X.attr(packageLinks, node, 'Type') === R + '/officeDocument');
  check(parts.length === 1 && parts[0].name === 'Relationship' &&
    [null, 'Internal'].includes(X.attr(packageLinks, parts[0], 'TargetMode')) &&
    [BODY, '/' + BODY].includes(X.attr(packageLinks, parts[0], 'Target')));
  const types = readOfficeXml(pkg.zip.file(TYPES));
  const typeRoot = root(types, 'Types', P + 'content-types');
  const main = [], comments = [];
  for (const item of typeRoot.children) {
    const name = X.attr(types, item, 'PartName');
    const mime = X.attr(types, item, 'ContentType');
    if (name === '/' + BODY) main.push(mime);
    if (name?.toLowerCase() === '/' + NOTES || /[.]comments(?:[.+]|$)/i.test(mime)) {
      check(item.name === 'Override' && name === '/' + NOTES && mime === TYPE + 'comments+xml');
      comments.push(item);
    }
  }
  check(main.length === 1 && main[0] === TYPE + 'document.main+xml' && comments.length === Number(existing));

  const relations = readOfficeXml(pkg.zip.file(RELS));
  const relRoot = root(relations, 'Relationships', P + 'relationships');
  const ids = new Set();
  let links = 0;
  for (const item of relRoot.children) {
    const id = X.attr(relations, item, 'Id'), type = X.attr(relations, item, 'Type');
    const target = X.attr(relations, item, 'Target');
    check(item.name === 'Relationship' && id && !ids.has(id) && target && type);
    ids.add(id);
    if (/\/comments/i.test(type) || /(?:^|\/)comments\.xml$/i.test(target)) {
      check(type === R + '/comments' && ['comments.xml', '/' + NOTES].includes(target) &&
        [null, 'Internal'].includes(X.attr(relations, item, 'TargetMode')));
      links++;
    }
  }
  check(links === Number(existing));
  const added = new Map();
  if (!existing) {
    let n = 1;
    while (ids.has('rId' + n)) n++;
    added.set(RELS, append(relations, relRoot, '<Relationship Id="rId' + n + '" Type="' + R + '/comments" Target="comments.xml"/>'));
    added.set(TYPES, append(types, typeRoot, '<Override PartName="/' + NOTES + '" ContentType="' + TYPE + 'comments+xml"/>'));
  }
  return added;
}

function inspect(pkg) {
  const additions = graph(pkg);
  const body = pkg.part(BODY);
  root(body.xml, 'w:document', W, 'xmlns:w');
  const xml = pkg.zip.file(NOTES) ? readSafeXml(pkg.zip.file(NOTES)) : '<w:comments xmlns:w="' + W + '"/>';
  const notes = root(xml, 'w:comments', W, 'xmlns:w');
  const records = new Map();
  for (const node of notes.children) {
    const id = X.attr(xml, node, 'w:id');
    check(node.name === 'w:comment' && /^(?:0|[1-9]\d{0,8})$/.test(id) && !records.has(id));
    records.set(id, { simple: X.childrenNamed(node, 'w:p').length === 1,
      text: X.descendants(node, 'w:t').map(t => X.decodeEntities(X.innerXml(xml, t))).join('') });
  }
  for (const part of pkg.parts.values()) {
    if (part !== body) check(!/<w:comment(?:RangeStart|RangeEnd|Reference)\b/.test(part.xml));
  }
  const styles = pkg.zip.file('word/styles.xml');
  if (styles) readSafeXml(styles);
  const model = buildPartModel(body);
  const rows = sectionIndex({ pkg }, model);
  check(rows);
  const { paragraphs } = model;
  const tags = new Set(['w:commentRangeStart', 'w:commentRangeEnd', 'w:commentReference']);
  X.walk(X.scan(body.xml), node => {
    if (!tags.has(node.name)) return;
    const item = records.get(X.attr(body.xml, node, 'w:id'));
    check(item && !item[node.name]);
    item[node.name] = node;
  });
  for (const item of records.values()) {
    const start = item['w:commentRangeStart'], end = item['w:commentRangeEnd'], ref = item['w:commentReference'];
    check(start && end && ref && start.parent.name === 'w:p' && start.parent === end.parent &&
      ref.parent.name === 'w:r' && ref.parent.parent === start.parent && start.end <= end.start && end.end <= ref.start);
  }
  return { additions, paragraphs, rows, records, xml, notes, body };
}

function select(state, request) {
  const direct = state.paragraphs.filter(p => p.node.parent.name === 'w:body');
  const matches = request.number ? [direct[request.number - 1]] : state.paragraphs.filter(p => p.text === request.paragraphText);
  const para = matches[0];
  if (matches.length !== 1 || !para) return null;
  const row = state.rows.find(item => item.p === para);
  check(row && !row.unsafe && !row.bookmark && para.text.trim());
  // A numbered paragraph counts body paragraphs, including titles. Do not
  // silently skip earlier table paragraphs or other nested stories.
  if (request.number) check(state.paragraphs[request.number - 1] === para &&
    state.rows.slice(0, request.number).every(r => !r.hidden && !r.p.protectedReason && r.p.text.trim()));
  return { para, number: direct.indexOf(para) + 1 };
}

function prepare(pkg, request) {
  const state = inspect(pkg);
  const selected = select(state, request);
  if (!selected) return { ok: false, code: 'NEEDS_INPUT',
    message: 'No encontré un único párrafo con ese selector. Indica su número desde 1, contando el título, o su texto completo. No cambié el Word.' };
  const { para, number } = selected;
  const { additions, body, records, xml, notes } = state;
  for (const previous of records.values()) {
    if (previous['w:commentRangeStart'].parent.start === para.node.start) {
      const covered = X.descendants(para.node, 'w:t').every(t =>
        previous['w:commentRangeStart'].end <= t.start && previous['w:commentRangeEnd'].start >= t.end);
      if (covered && previous.simple && previous.text === request.text) return { ok: false, code: 'NO_CHANGES_NEEDED',
        message: 'El párrafo ya tiene ese comentario. No lo dupliqué.' };
      check(false);
    }
  }
  const runs = X.childrenNamed(para.node, 'w:r');
  check(runs.length && para.node.children.every((node, i) => node.name === 'w:r' || (i === 0 && node.name === 'w:pPr')));
  for (const run of runs) {
    check(run.children.every((node, i) => node.name === 'w:t' || (i === 0 && node.name === 'w:rPr')));
  }
  let index = 0;
  while (records.has(String(index))) index++;
  const id = String(index);
  const tag = ' w:id="' + id + '"';
  const begin = '<w:commentRangeStart' + tag + '/>';
  const end = '<w:commentRangeEnd' + tag + '/><w:r><w:commentReference' + tag + '/></w:r>';
  const comment = '<w:comment' + tag + ' w:author="SiraGPT"><w:p><w:r><w:annotationRef/></w:r>' +
    '<w:r><w:t xml:space="preserve">' + X.escapeText(request.text) + '</w:t></w:r></w:p></w:comment>';
  const at = (position, text) => ({ start: position, end: position, text });
  additions.set(BODY, X.applySplices(body.xml, [at(runs[0].start, begin), at(runs.at(-1).end, end)]));
  additions.set(NOTES, append(xml, notes, comment));
  for (const [path, content] of additions) pkg.writeEntryText(path, content);
  return { ok: true, id, number, buffer: pkg.zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' }),
    additions, begin, end, previousCount: records.size };
}

function verify(pkg, request, edit) {
  const decoded = openDocxPackage(edit.buffer);
  const { body, paragraphs, records } = inspect(decoded);
  const item = records.get(edit.id);
  const para = paragraphs.filter(p => p.node.parent.name === 'w:body')[edit.number - 1];
  check(item?.text === request.text && records.size === edit.previousCount + 1 &&
    item['w:commentRangeStart'].parent.start === para.node.start);
  const start = item['w:commentRangeStart'].start, end = item['w:commentRangeEnd'].start;
  const runs = X.childrenNamed(para.node, 'w:r');
  check(runs.length > 1 && start + edit.begin.length === runs[0].start && end === runs.at(-2).end &&
    body.xml.startsWith(edit.begin, start) && body.xml.startsWith(edit.end, end));
  // Removing just the new range markers and reference run must reproduce
  // every byte of the source body, including all text and formatting.
  check(body.xml.slice(0, start) + body.xml.slice(start + edit.begin.length, end) +
    body.xml.slice(end + edit.end.length) === pkg.part(BODY).original);
  const expected = new Map(pkg.originalEntries);
  for (const [path, content] of edit.additions) expected.set(path, Buffer.from(content));
  check(decoded.originalEntries.size === expected.size);
  for (const [path, content] of expected) check(Buffer.from(content).equals(decoded.originalEntries.get(path)));
  return { passed: true, scope: 'word_native_comment', commentId: edit.id,
    paragraphNumber: edit.number, textAndFormattingPreserved: true, changedParts: [...edit.additions.keys()] };
}

async function addWordComment(buffer, request, operation) {
  try {
    const pkg = openDocxPackage(buffer);
    const edit = await operation('add_word_comment', 'Anclando el comentario al párrafo', 'edit',
      () => prepare(pkg, request), result => result?.ok === true);
    if (!edit.ok) return edit;
    const validation = await operation('verify_package', 'Comprobando el comentario y el texto original', 'check',
      () => verify(pkg, request, edit), result => result?.passed === true);
    check(validation?.passed === true);
    return { ok: true, buffer: edit.buffer, validation,
      summary: 'Añadí un comentario de Word en el párrafo ' + edit.number + ' de la copia. El texto original y su formato siguen intactos.' };
  } catch {
    return { ok: false, code: 'DOCX_EDIT_UNSUPPORTED', message: unsupported };
  }
}

module.exports = { addWordComment };
