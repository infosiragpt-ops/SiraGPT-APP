'use strict';

// The same bounded OOXML reader and relationship graph as the photo editor.
// Slide numbers always follow presentation.xml, never filenames or ZIP order.
const { readPictures } = require('./office-picture-archive');
const { pictureIndex } = require('./pptx-picture-parts');
const { A, R, all, children, off, relFile, unique } = require('./office-picture-parts');
const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const deck = 'ppt/presentation.xml';
const graphemes = new Intl.Segmenter('es', { granularity: 'grapheme' });

const messages = {
  selection: 'Indica una diapositiva, una aparición y ambos textos entre comillas. Por ejemplo, «En la tercera diapositiva cambia la segunda aparición de “Lima” por “Quito”».',
  occurrence: 'Comprueba la diapositiva, el texto exacto con sus mayúsculas y el número de aparición. Si se repite, indica cuál cambiar.',
  order: 'Hay varios cuadros de texto y el orden de lectura no es inequívoco. Incluye más contexto entre comillas para seleccionar uno solo.',
  formatting: 'No pude conservar los estilos de ese fragmento. Selecciona una frase más corta que no incluya enlaces ni campos automáticos.',
  animation: 'Este cuadro tiene una animación por caracteres. Para conservarla, selecciona un cuadro sin ese tipo de animación.',
  protected: 'Selecciona texto visible y editable en un cuadro de texto normal de una presentación .pptx sin firmas ni protección.',
  same: 'El texto seleccionado ya coincide con el solicitado.',
};

function ensure(ok, code = 'protected') {
  if (!ok) throw new Error(code);
}

function open(buffer, number) {
  ensure(Buffer.isBuffer(buffer) && buffer.length <= 16 * 1024 * 1024);
  const { zip, xml, state } = readPictures(buffer, pictureIndex);
  const list = unique(xml(deck).documentElement, P, 'sldIdLst');
  const ids = children(list, P, 'sldId');
  const numbers = ids.map(entry => entry.getAttribute('id'));
  ensure(ids.length === list.children.length && numbers.every(id => /^[1-9]\d{0,9}$/.test(id)) &&
    new Set(numbers).size === ids.length);
  const item = ids[number - 1];
  ensure(item, 'occurrence');
  const part = state.links.get(relFile(deck)).get(item.getAttributeNS(R, 'id')).path;
  ensure(state.overrides.get(part.toLowerCase())?.getAttribute('ContentType') ===
    'application/vnd.openxmlformats-officedocument.presentationml.slide+xml');
  const doc = xml(part);
  const root = doc.documentElement;
  ensure(doc.childNodes.length === 1 && !off(root.getAttribute('show')) && !all(root, '*', 'AlternateContent').length);
  const tree = unique(unique(root, P, 'cSld'), P, 'spTree');
  const group = unique(tree, P, 'nvGrpSpPr');
  ensure(group && visible(unique(group, P, 'cNvPr')) && !locked(group, 'grpSpLocks'));
  return { zip, xml, state, part, root, tree };
}

function visible(props) {
  return props && (!props.hasAttribute('hidden') || off(props.getAttribute('hidden')));
}

function locked(parent, type) {
  return all(parent, A, type).some(lock => ['noSelect', 'noTextEdit'].some(attr =>
    lock.hasAttribute(attr) && !off(lock.getAttribute(attr))));
}

function paragraphText(p) {
  const spans = [];
  let text = '';
  for (const child of p.children) {
    if (child.namespaceURI !== A) continue;
    if (child.localName === 'br') text += '\n';
    if (!['r', 'fld'].includes(child.localName)) continue;
    const node = unique(child, A, 't');
    if (!node && child.localName === 'fld') { text += '\n'; continue; }
    ensure(node && !node.children.length);
    spans.push({ node, start: text.length, end: text.length + node.textContent.length });
    text += node.textContent;
  }
  ensure(all(p, A, 't').length === spans.length);
  return { text, spans };
}

function box(shape) {
  const transform = unique(unique(shape, P, 'spPr'), A, 'xfrm');
  const origin = unique(transform, A, 'off'), size = unique(transform, A, 'ext');
  ensure(origin && size && Number(transform.getAttribute('rot')) === 0 &&
    ['flipV', 'flipH'].every(name => !transform.hasAttribute(name) || off(transform.getAttribute(name))), 'order');
  const x = Number(origin.getAttribute('x')), y = Number(origin.getAttribute('y'));
  const w = Number(size.getAttribute('cx')), h = Number(size.getAttribute('cy'));
  ensure(origin.hasAttribute('x') && origin.hasAttribute('y') && [x, y, w, h].every(Number.isSafeInteger) &&
    x >= 0 && y >= 0 && w > 0 && h > 0, 'order');
  return { x, y, w, h };
}

function locate({ tree, root }, { needle, occurrence }) {
  const matches = [];
  const shapes = new Set();
  const paragraphs = all(root, A, 'p');
  ensure(paragraphs.length <= 5000);
  for (const paragraph of paragraphs) {
    const { text, spans } = paragraphText(paragraph);
    const first = text.indexOf(needle);
    if (first < 0) continue;
    const body = paragraph.parentElement, shape = body.parentElement;
    ensure(shape?.parentElement === tree && shape.namespaceURI === P && shape.localName === 'sp' &&
      unique(shape, P, 'txBody') === body);
    const props = unique(shape, P, 'nvSpPr');
    ensure(visible(unique(props, P, 'cNvPr')) && !locked(props, 'spLocks'));
    shapes.add(shape);
    let previousEnd = 0;
    for (let start = first; start >= 0; start = text.indexOf(needle, start + 1)) {
      ensure(matches.length < 500 && start >= previousEnd, 'occurrence');
      previousEnd = start + needle.length;
      matches.push({ paragraph, text, spans, start, end: start + needle.length });
    }
  }
  ensure(occurrence || matches.length === 1, 'occurrence');
  const index = occurrence === 'last' ? matches.length : occurrence || 1;
  ensure(matches[index - 1], 'occurrence');
  // Never silently interpret z-order as reading order. Multiple text boxes
  // must form one unambiguous row or column in the same order as their XML.
  if (shapes.size > 1) {
    const boxes = [...shapes].map(box);
    const vertical = Math.max(...boxes.map(b => b.x)) < Math.min(...boxes.map(b => b.x + b.w)) &&
      boxes.every((item, i) => !i || boxes[i - 1].y + boxes[i - 1].h <= item.y);
    const horizontal = Math.max(...boxes.map(b => b.y)) < Math.min(...boxes.map(b => b.y + b.h)) &&
      boxes.every((item, i) => !i || boxes[i - 1].x + boxes[i - 1].w <= item.x);
    ensure(vertical || horizontal, 'order');
  }
  return { ...matches[index - 1], index };
}

function changeSpan({ paragraph, text, spans, start, end }, replacement) {
  const pieces = spans.filter(span => span.end > start && span.start < end && span.start < span.end);
  const source = graphemes.segment(text);
  const chars = Array.from(graphemes.segment(replacement), entry => entry.segment);
  ensure(pieces.length && pieces.length <= chars.length, 'formatting');
  let cursor = 0;
  for (const [i, { node, start: offset, end: limit }] of pieces.entries()) {
    const run = node.parentElement;
    const lo = Math.max(start, offset), hi = Math.min(end, limit);
    ensure(run.localName === 'r' && !all(run, A, 'hlinkClick').length && !all(run, A, 'hlinkMouseOver').length &&
      source.containing(lo)?.index === lo && (hi === text.length || source.containing(hi)?.index === hi), 'formatting');
    // Keep every original run and its properties, even when a word was split
    // over several runs. Never cut inside a user-perceived character.
    const boundary = Math.round(chars.length * (hi - start) / (end - start));
    const next = Math.min(chars.length - (pieces.length - i - 1), Math.max(cursor + 1, boundary));
    node.textContent = node.textContent.slice(0, lo - offset) + chars.slice(cursor, next).join('') + node.textContent.slice(hi - offset);
    cursor = next;
  }
  ensure(paragraphText(paragraph).text === text.slice(0, start) + replacement + text.slice(end), 'formatting');
}

function editSlide(input, request) {
  ensure(!request.error && request.needle?.length && request.replacement?.length &&
    Number.isSafeInteger(request.slide) && request.slide > 0 &&
    (request.occurrence == null || request.occurrence === 'last' ||
      (Number.isSafeInteger(request.occurrence) && request.occurrence > 0)), 'selection');
  const { zip, part, root, tree } = open(input, request.slide);
  const hit = locate({ tree, root }, request);
  const shape = hit.paragraph.parentElement.parentElement;
  const id = unique(unique(shape, P, 'nvSpPr'), P, 'cNvPr').getAttribute('id');
  ensure(/^[1-9]\d{0,9}$/.test(id) && all(root, '*', 'cNvPr').filter(node => node.getAttribute('id') === id).length === 1);
  // A character animation stores offsets into the old text. Keeping the XML
  // unchanged could leave the effect on only part of the replacement.
  ensure(!all(root, P, 'spTgt').some(node => node.getAttribute('spid') === id && all(node, P, 'charRg').length), 'animation');
  changeSpan(hit, request.replacement);
  ensure(request.needle !== request.replacement, 'same');
  zip.file(part, root.outerHTML);
  const buffer = zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
  // The expected DOM and parts stay inside this call. The verifier never
  // accepts a path, a shape id or a success flag supplied by the caller.
  function verify(bytes) {
    try {
      const after = open(bytes, request.slide);
      if (after.part !== part || !root.isEqualNode(after.root) || bytes.equals(input)) return false;
      const names = Object.keys(zip.files);
      return names.length === Object.keys(after.zip.files).length &&
        names.every(name => zip.files[name].dir
          ? after.zip.files[name]?.dir
          : after.zip.file(name)?.asNodeBuffer().equals(zip.file(name).asNodeBuffer()));
    } catch { return false; }
  }
  return { buffer, verify, index: hit.index };
}

async function replaceSlideText(input, request, operation) {
  try {
    const candidate = await operation('replace_text', 'Reemplazando el texto de la diapositiva', 'edit',
      () => editSlide(input, request));
    const ok = await operation('verify_package', 'Verificando texto, formato y notas', 'check',
      () => candidate.verify(candidate.buffer), Boolean);
    if (!ok) throw new Error('verification');
    return { ok: true, buffer: candidate.buffer,
      validation: { passed: true, slide: request.slide, occurrence: candidate.index, replacements: 1 } };
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    if (Object.hasOwn(messages, error.message)) return { ok: false,
      code: error.message === 'same' ? 'NO_CHANGES_NEEDED' : 'NEEDS_INPUT',
      message: messages[error.message] + ' Conservé el original.' };
    return { ok: false, code: 'NO_VALID_OUTPUT',
      message: 'No pude verificar la presentación o el formato del cambio. Conservé el archivo original.' };
  }
}

module.exports = { editSlide, replaceSlideText, openSlide: open, visible, locked };
