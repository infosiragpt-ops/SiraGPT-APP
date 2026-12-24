'use strict';

const { A, R, all, unique, children, check, off, canonical, relFile, mime, graph } = require('./office-picture-parts');
const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const deck = 'ppt/presentation.xml';

function pictureXml(name) {
  return name === '[Content_Types].xml' || name === deck || name.endsWith('.rels') || /^ppt\/slides\/[^/]+\.xml$/.test(name);
}

// Only independent p:pic objects. A video poster or alternate SVG fallback
// would otherwise appear to have changed while the actual object had not.
function pictureMetadata(blip, tree, ids) {
  const fill = blip.parentElement, pic = fill?.parentElement;
  if (!tree || pic?.parentElement !== tree || pic.namespaceURI !== P || pic.localName !== 'pic' ||
      unique(pic, P, 'blipFill') !== fill || unique(fill, A, 'blip') !== blip || blip.hasAttributeNS(R, 'link') ||
      ['ph', 'videoFile', 'audioFile', 'media', 'svgBlip', 'AlternateContent', 'imgLayer'].some(tag => all(pic, '*', tag).length)) return;
  const nv = unique(pic, P, 'nvPicPr');
  const props = unique(nv, P, 'cNvPr');
  const id = props?.getAttribute('id') || '';
  if (!/^[1-9]\d{0,9}$/.test(id) || ids.get(id) !== 1 || props.hasAttribute('hidden') && !off(props.getAttribute('hidden'))) return;
  if (all(pic, A, 'picLocks').some(lock => lock.children.length || Array.from(lock.attributes)
    .some(attr => attr.localName !== 'noChangeAspect' && !off(attr.value)))) return;
  return { id, name: (props.getAttribute('name') || '').slice(0, 120), cropped: !!unique(fill, A, 'srcRect') };
}

function pictureIndex(names, xml) {
  const state = graph(names, xml);
  const main = xml(deck);
  const office = [...(state.links.get('_rels/.rels')?.values() || [])].filter(link => link.type === R + '/officeDocument');
  check(office.length === 1 && office[0].path === deck && main.documentElement.namespaceURI === P &&
    main.documentElement.localName === 'presentation' && state.overrides.get(deck)?.getAttribute('ContentType') ===
      'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml');
  const slides = unique(main.documentElement, P, 'sldIdLst');
  check(slides && !all(main, P, 'modifyVerifier').length && slides.children.length <= 200);
  const images = [], visited = new Set();
  for (const [slide, entry] of children(slides, P, 'sldId').entries()) {
    const ref = state.links.get(relFile(deck))?.get(entry.getAttributeNS(R, 'id'));
    check(ref?.type === R + '/slide' && /^ppt\/slides\/[^/]+\.xml$/.test(ref.path) && !visited.has(ref.path));
    const part = ref.path;
    visited.add(part);
    const root = xml(part).documentElement;
    check(root.namespaceURI === P && root.localName === 'sld');
    if (off(root.getAttribute('show'))) continue;
    const tree = unique(unique(root, P, 'cSld'), P, 'spTree');
    const group = unique(tree, P, 'nvGrpSpPr');
    const props = unique(group, P, 'cNvPr');
    if (!props || props.hasAttribute('hidden') && !off(props.getAttribute('hidden')) ||
        all(group, A, 'grpSpLocks').some(lock => lock.hasAttribute('noSelect') && !off(lock.getAttribute('noSelect')))) continue;
    const ids = new Map(), uses = new Map();
    for (const el of all(root, '*', '*')) {
      if (el.localName === 'cNvPr') {
        const id = el.getAttribute('id');
        ids.set(id, (ids.get(id) || 0) + 1);
      }
      for (const attr of Array.from(el.attributes)) {
        if (attr.namespaceURI === R) uses.set(attr.value, (uses.get(attr.value) || 0) + 1);
      }
    }
    const relsName = relFile(part);
    for (const blip of all(root, A, 'blip')) {
      const relId = blip.getAttributeNS(R, 'embed');
      const rel = state.links.get(relsName)?.get(relId);
      if (rel?.type !== R + '/image' || !/^ppt\/media\/[^/]+\.[\w]+$/i.test(rel.path) || !state.files.has(rel.path)) continue;
      const partName = rel.path;
      const extension = partName.split('.').pop().toLowerCase();
      const content = state.overrides.get(canonical(partName)) || state.defaults.get(extension);
      const valid = content?.getAttribute('ContentType')?.toLowerCase() === mime(extension) && !state.files.has(relFile(partName));
      const metadata = valid && pictureMetadata(blip, tree, ids);
      images.push({ index: images.length, slideNumber: slide + 1, part, relsName, relId, partName, extension,
        editable: !!metadata, ...metadata, blip, link: rel.node, repeated: uses.get(relId) > 1,
        shared: state.owners.get(canonical(partName)) > 1 });
    }
  }
  return { ...state, images };
}

module.exports = { pictureXml, pictureIndex };
