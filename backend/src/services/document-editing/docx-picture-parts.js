'use strict';

const { A, R, all, unique, check, canonical, off, relFile, mime, graph } = require('./office-picture-parts');
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const VML = 'urn:schemas-microsoft-com:vml';
const body = 'word/document.xml';
const settings = 'word/settings.xml';
const styles = 'word/styles.xml';
const owner = /^word\/(header|footer)\d*\.xml$/;

function wordPictureXml(name) {
  return [body, settings, styles, '[Content_Types].xml'].includes(name) || name.endsWith('.rels') || owner.test(name);
}

const val = el => el?.getAttributeNS(W, 'val');
const enabled = el => !off(val(el));
const is = (el, ns, tag) => el?.namespaceURI === ns && el.localName === tag;
const hidden = el => el?.hasAttribute('hidden') && !off(el.getAttribute('hidden'));
const invisible = el => el && ['vanish', 'webHidden'].some(tag => all(el, W, tag).some(enabled));

// A bitmap has no useful redline representation. Exclude hidden runs,
// protected sections, fields and tracked content rather than flattening it.
function hiddenStyles(doc) {
  const blocked = new Set(), defaults = new Map(), links = new Map();
  if (!doc) return () => false;
  const defaultHidden = all(doc, W, 'rPrDefault').some(invisible);
  for (const style of all(doc, W, 'style')) {
    const key = style.getAttributeNS(W, 'styleId');
    if (!key) continue;
    if (invisible(style)) blocked.add(key);
    if (style.hasAttributeNS(W, 'default') && !off(style.getAttributeNS(W, 'default'))) {
      defaults.set(style.getAttributeNS(W, 'type'), key);
    }
    const base = val(unique(style, W, 'basedOn'));
    if (base) links.set(key, base);
  }
  return (props, type) => {
    if (defaultHidden || invisible(props)) return true;
    let key = val(unique(props, W, type === 'character' ? 'rStyle' : 'pStyle')) || defaults.get(type);
    for (let n = 0; key; n++) {
      if (n > 32 || blocked.has(key)) return true;
      key = links.get(key);
    }
    return false;
  };
}

function safeParagraph(p, styled) {
  if (styled(unique(p, W, 'pPr'), 'paragraph')) return false;
  for (let el = p.parentElement; el; el = el.parentElement) {
    if (el.namespaceURI !== W || !['document', 'body', 'hdr', 'ftr', 'tc', 'tr', 'tbl'].includes(el.localName)) return false;
    const props = unique(el, W, el.localName + 'Pr');
    if (!props) continue;
    if (is(el, W, 'tbl') && styled(props, 'table')) return false;
    if (['hidden', 'del', 'ins', 'cellDel', 'cellIns', 'cellMerge'].some(tag => all(props, W, tag).some(enabled))) return false;
    if (['vMerge', 'hMerge'].some(tag => all(props, W, tag).some(item => val(item) !== 'restart'))) return false;
  }
  return true;
}

function drawing(blip, legacy) {
  if (legacy) {
    const shape = blip.parentElement;
    if (!is(shape, VML, 'shape') || !is(shape.parentElement, W, 'pict') ||
        /visibility\s*:\s*hidden|display\s*:\s*none/i.test(shape.getAttribute('style') || '')) return;
    return { wrapper: shape.parentElement, name: shape.getAttribute('alt') || '', cropped: false };
  }
  const fill = blip.parentElement, pic = fill?.parentElement;
  const data = pic?.parentElement, graphic = data?.parentElement, frame = graphic?.parentElement;
  const wrapper = frame?.parentElement;
  if (!is(wrapper, W, 'drawing') || !is(frame, WP, 'inline') && !is(frame, WP, 'anchor') ||
      !is(graphic, A, 'graphic') || !is(data, A, 'graphicData') || data.getAttribute('uri') !== PIC ||
      unique(data, PIC, 'pic') !== pic || unique(pic, PIC, 'blipFill') !== fill || unique(fill, A, 'blip') !== blip ||
      blip.hasAttributeNS(R, 'link') || all(wrapper, A, 'blip').length !== 1 ||
      ['svgBlip', 'AlternateContent', 'imgLayer', 'media'].some(tag => all(wrapper, '*', tag).length)) return;
  const props = unique(frame, WP, 'docPr');
  const size = unique(frame, WP, 'extent');
  if (!props || !size || hidden(props) || hidden(unique(unique(pic, PIC, 'nvPicPr'), PIC, 'cNvPr')) ||
      frame.hasAttribute('locked') && !off(frame.getAttribute('locked'))) return;
  const locks = [...all(wrapper, A, 'picLocks'), ...all(wrapper, A, 'graphicFrameLocks')];
  if (locks.some(lock => Array.from(lock.attributes).some(attr => !['noChangeAspect', 'noChangeArrowheads'].includes(attr.localName) &&
    !attr.name.startsWith('xmlns') && !off(attr.value)))) return;
  const width = Number(size.getAttribute('cx')), height = Number(size.getAttribute('cy'));
  if (![width, height].every(v => Number.isSafeInteger(v) && v > 0 && v < 1e9)) return;
  const rect = unique(fill, A, 'srcRect');
  return {
    wrapper, name: (props.getAttribute('descr') || props.getAttribute('name') || props.getAttribute('title') || '').slice(0, 160),
    cropped: !!rect && ['t', 'b', 'l', 'r'].some(k => Number(rect.getAttribute(k)) !== 0),
    widthMm: Math.round(width / 3600) / 10, heightMm: Math.round(height / 3600) / 10,
    floating: frame.localName === 'anchor',
  };
}

// Resolve only headers and footers actually referenced by sections. A shared
// header is one editable occurrence even if Word renders it on many pages.
function parts(state, document) {
  const bySection = new Set();
  for (const scope of ['header', 'footer']) {
    for (const ref of all(document, W, scope + 'Reference')) {
      const link = state.links.get(relFile(body))?.get(ref.getAttributeNS(R, 'id'));
      if (is(ref.parentElement, W, 'sectPr') && !is(ref.parentElement.parentElement, W, 'sectPrChange') &&
          link?.type === R + '/' + scope && owner.exec(link.path)?.[1] === scope && state.files.has(link.path)) {
        bySection.add(link.path);
      }
    }
  }
  return [body, ...Array.from(bySection).sort((a, b) =>
    Number(a.includes('/footer')) - Number(b.includes('/footer')) || a.localeCompare(b, 'en', { numeric: true }))];
}

function wordPictureIndex(names, xml) {
  const state = graph(names, xml);
  const images = [];
  const office = [...(state.links.get('_rels/.rels')?.values() || [])].filter(link => link.type === R + '/officeDocument');
  if (office.length !== 1 || office[0].path !== body || !state.files.has(body) ||
      state.overrides.get(body)?.getAttribute('ContentType') !==
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml') return { ...state, images };
  const main = xml(body);
  check(is(main.documentElement, W, 'document'));
  if (state.files.has(settings)) {
    const options = xml(settings);
    check(!all(options, W, 'documentProtection').some(el => !off(el.getAttributeNS(W, 'enforcement'))) &&
      !all(options, W, 'trackRevisions').some(enabled) && !all(options, W, 'writeProtection').length);
  }
  const styled = hiddenStyles(state.files.has(styles) ? xml(styles) : null);
  for (const part of parts(state, main)) {
    const relsName = relFile(part);
    const refs = state.links.get(relsName);
    if (!refs || !Array.from(refs.values()).some(link => link.type === R + '/image')) continue;
    const scope = owner.exec(part)?.[1] || 'body';
    const root = xml(part).documentElement;
    check(is(root, W, scope === 'body' ? 'document' : scope === 'header' ? 'hdr' : 'ftr'));
    const paragraphs = new Map(all(root, W, 'p').map((p, i) => [p, i]));
    const uses = new Map();
    const possible = [];
    let fields = 0;
    for (const el of all(root, '*', '*')) {
      for (const attr of Array.from(el.attributes)) {
        if (attr.namespaceURI === R) uses.set(attr.value, (uses.get(attr.value) || 0) + 1);
      }
      if (is(el, W, 'fldChar')) {
        const type = el.getAttributeNS(W, 'fldCharType');
        if (type === 'begin') fields++;
        if (type === 'end') fields = Math.max(0, fields - 1);
      }
      if (!fields && (is(el, A, 'blip') || is(el, VML, 'imagedata'))) possible.push(el);
    }
    for (const [ordinal, blip] of possible.entries()) {
      const legacy = blip.namespaceURI === VML;
      const relId = blip.getAttributeNS(R, legacy ? 'id' : 'embed');
      const rel = refs.get(relId);
      if (rel?.type !== R + '/image' || !/^word\/media\/[^/]+\.[\w]+$/i.test(rel.path) || !state.files.has(rel.path)) continue;
      const info = drawing(blip, legacy);
      if (!info) continue;
      const { wrapper, ...metadata } = info;
      const run = wrapper.parentElement;
      const p = is(run?.parentElement, W, 'hyperlink') ? run.parentElement.parentElement : run?.parentElement;
      if (!is(run, W, 'r') || !paragraphs.has(p) || styled(unique(run, W, 'rPr'), 'character') || !safeParagraph(p, styled)) continue;
      const partName = rel.path;
      const extension = partName.split('.').pop().toLowerCase();
      const content = state.overrides.get(canonical(partName)) || state.defaults.get(extension);
      const actual = content?.getAttribute('ContentType')?.toLowerCase();
      if (actual !== mime(extension) && !(actual === 'image/jpg' && extension === 'jpg') &&
          !(actual === 'image/x-' + extension && /^(?:wmf|emf)$/.test(extension)) || state.files.has(relFile(partName))) continue;
      // Several writers reuse the same wp:docPr id on every drawing. This
      // occurrence id stays stable across a fork of r:embed or r:id.
      images.push({ index: images.length, id: 'picture-' + ordinal, ...metadata,
        part, paragraph: paragraphs.get(p), scope, legacy, editable: true, altText: metadata.name,
        relsPath: relsName, relsName, relId, partName, extension, blip, link: rel.node,
        repeated: uses.get(relId) > 1, shared: state.owners.get(canonical(partName)) > 1 });
    }
  }
  return { ...state, images };
}

module.exports = { wordPictureXml, wordPictureIndex };
