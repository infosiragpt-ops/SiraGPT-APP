'use strict';

// Pure DOM operations used by both the browser editor and the server adapter.
// A picture is an occurrence in its owner, not a file in ppt/media/. Multiple
// pictures can share one rId, and multiple owners can share one media part.
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const types = '[Content_Types].xml';
const children = (parent, ns, tag) => Array.from(parent?.children || []).filter(e => e.namespaceURI === ns && e.localName === tag);
const all = (parent, ns, tag) => Array.from(parent.getElementsByTagNameNS(ns, tag));
const unique = (parent, ns, tag) => {
  const matches = children(parent, ns, tag);
  return matches.length === 1 ? matches[0] : undefined;
};
const off = value => /^(?:0|false|off)$/i.test(value);
const canonical = name => name.normalize('NFC').toLowerCase();
const relFile = path => path.replace(/\/([^/]+)$/, '/_rels/$1.rels');
const mime = ext => ext === 'jpg' ? 'image/jpeg' : 'image/' + ext;
function check(ok) {
  if (!ok) throw new Error('Las referencias de imágenes de este archivo son ambiguas o incompatibles.');
}

function internalTarget(rels, target) {
  const base = rels.split('/').slice(0, -2);
  const parts = target.startsWith('/') ? [] : base;
  for (const token of target.split('/')) {
    if (token === '' || token === '.') continue;
    if (token === '..') { check(parts.length); parts.pop(); continue; }
    const name = decodeURIComponent(token);
    check(!/[\\/:?#\x00-\x1f]/.test(name) && name !== '.' && name !== '..');
    parts.push(name);
  }
  return parts.join('/');
}

function graph(names, xml) {
  const files = new Set(names);
  const used = new Set(names.map(canonical));
  check(files.size === names.length && used.size === names.length &&
    !names.some(name => /^_xmlsignatures\/|\/vbaProject\b/i.test(name)));
  const links = new Map(), owners = new Map();
  for (const file of names.filter(name => name.endsWith('.rels'))) {
    const root = xml(file).documentElement;
    check(root.namespaceURI === REL && root.localName === 'Relationships');
    const refs = new Map();
    links.set(file, refs);
    for (const node of children(root, REL, 'Relationship')) {
      const id = node.getAttribute('Id'), type = node.getAttribute('Type'), target = node.getAttribute('Target');
      check(id && !refs.has(id) && type && target && !/digital-signature|vbaProject/i.test(type));
      const external = node.getAttribute('TargetMode') === 'External';
      const path = external ? '' : internalTarget(file, target);
      refs.set(id, { node, type, path });
      if (path) {
        const key = canonical(path);
        used.add(key);
        owners.set(key, (owners.get(key) || 0) + 1);
      }
    }
  }
  const root = xml(types).documentElement;
  check(root.namespaceURI === CT && root.localName === 'Types');
  const overrides = new Map(), defaults = new Map();
  for (const item of Array.from(root.children)) {
    const override = item.localName === 'Override';
    const key = canonical(override ? (item.getAttribute('PartName') || '').slice(1) : item.getAttribute('Extension') || '');
    const entries = override ? overrides : defaults;
    check(key && !entries.has(key) && !/digital-signature|macroEnabled/i.test(item.getAttribute('ContentType') || ''));
    if (override) used.add(key);
    entries.set(key, item);
  }
  return { files, used, links, owners, root, overrides, defaults };
}

// Fork exactly as far up the ownership chain as necessary. An owner-local
// rel is safe to retarget only when the selected blip is its sole consumer.
function swapPicture(state, pic, extension) {
  check(pic?.editable && /^(?:png|jpe?g|gif|webp|bmp|tiff)$/.test(extension));
  const changed = new Set();
  const exclusive = !pic.repeated && !pic.shared;
  if (exclusive && mime(extension) === mime(pic.extension)) return { partName: pic.partName, changed, removed: null };

  const word = pic.part.startsWith('word/');
  let partName, seq = 0;
  do { partName = (word ? 'word/media/image' : 'ppt/media/image') + (++seq) + '.' + extension; }
  while (state.used.has(canonical(partName)) || state.used.has(canonical(relFile(partName))));
  let relation = pic.link;
  if (pic.repeated) {
    const ids = state.links.get(pic.relsName);
    let id, n = 0;
    do { id = 'rIdSiraImage' + (++n); } while (ids.has(id));
    relation = pic.link.cloneNode(true);
    relation.setAttribute('Id', id);
    pic.link.parentElement.appendChild(relation);
    pic.blip.setAttributeNS(R, pic.legacy ? 'r:id' : 'r:embed', id);
    changed.add(pic.part);
  }
  relation.setAttribute('Target', word ? partName.slice(5) : partName.replace(/^ppt\//, '../'));
  changed.add(pic.relsName);

  if (state.defaults.get(extension)?.getAttribute('ContentType') !== mime(extension)) {
    const override = !word || state.defaults.has(extension);
    const node = state.root.ownerDocument.createElementNS(CT, override ? 'Override' : 'Default');
    node.setAttribute('ContentType', mime(extension));
    if (override) node.setAttribute('PartName', '/' + partName);
    else node.setAttribute('Extension', extension);
    state.root.insertBefore(node, override ? null : state.root.firstChild);
    changed.add(types);
  }
  const old = exclusive && state.overrides.get(canonical(pic.partName));
  if (old) { old.remove(); changed.add(types); }
  return { partName, changed, removed: exclusive ? pic.partName : null };
}

// Re-resolve references in the exported package. Checking only the bytes of
// a newly added media part would accept an orphan never displayed in a document.
function verifyPictures(before, after, selectedIndex, partName) {
  check(after.images.length === before.images.length);
  for (const [i, prev] of before.images.entries()) {
    const next = after.images[i];
    check(prev.slideNumber === next.slideNumber && prev.part === next.part && prev.id === next.id &&
      prev.paragraph === next.paragraph && prev.scope === next.scope && prev.widthMm === next.widthMm &&
      prev.heightMm === next.heightMm && prev.floating === next.floating && prev.name === next.name && prev.cropped === next.cropped && prev.editable === next.editable);
    if (i === selectedIndex) check(next.editable && !next.shared && !next.repeated && next.partName === partName);
    else check(prev.relId === next.relId && prev.partName === next.partName);
  }
}

module.exports = { A, R, all, unique, children, check, off, canonical, relFile, mime, graph, swapPicture, verifyPictures };
