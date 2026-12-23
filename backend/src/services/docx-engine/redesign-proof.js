'use strict';

// Validation for a design-only operation. Compare every non-display field
// in order, including run text, tables, lists, links and revision anchors.
// This is deliberately separate from the literal edit and template proofs.
const X = require('./xml-scan');
const { readSafeXml } = require('./package');
const { XMLValidator } = require('fast-xml-parser');

const BODY = 'word/document.xml';
const STYLES = 'word/styles.xml';
const TYPES = '[Content_Types].xml';
const RELS = 'word/_rels/document.xml.rels';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const FOOTER = /^word\/footer[1-9]\d*\.xml$/;
const EDITABLE_STYLES = new Set(['Normal', 'Title', 'Subtitle', 'Heading1', 'Heading2', 'Heading3', 'ListParagraph']);
const BORDER = /^w:(?:top|bottom|left|right|insideH|insideV)$/;
const COLOR = /^(?:[\da-f]{6}|auto)$/i;
const THEMES = /^(?:accent[1-6]|text[12]|background[12]|dark[12]|light[12]|hyperlink|followedHyperlink)$/;
const FONTS = /^[^<>&"'\\\x00-\x1F]{1,96}$/;
const BOOL = /^(?:true|false|0|1|on|off)$/;
const size = (lo, hi) => value => /^\d+$/.test(value) && Number(value) >= lo && Number(value) <= hi;
const hex = /^[a-f0-9]{2}$/i;
const fontProps = {
  ascii: FONTS, hAnsi: FONTS, cs: FONTS, eastAsia: FONTS,
  asciiTheme: FONTS, hAnsiTheme: FONTS, cstheme: FONTS, eastAsiaTheme: FONTS,
};
const colorProps = { val: COLOR, themeColor: THEMES, themeTint: hex, themeShade: hex };
const borderProps = { val: /^(?:single|double|none|nil|dashed|dotted)$/, sz: size(0, 48),
  space: size(0, 24), color: COLOR, themeColor: THEMES, themeTint: hex, themeShade: hex };

function allowed(attrs, spec) {
  return attrs.every(([key, value]) => {
    if (!key.startsWith('w:') || !Object.hasOwn(spec, key.slice(2))) return false;
    const test = spec[key.slice(2)];
    return typeof test === 'function' ? test(value) : test.test(value);
  });
}

function displayLeaf(node, attrs, kind) {
  const parent = node.parent.name;
  if (parent === 'w:rPr') {
    if (node.name === 'w:rFonts') return attrs.length && allowed(attrs, fontProps);
    if (node.name === 'w:color') return attrs.length && allowed(attrs, colorProps);
    if (node.name === 'w:b') return allowed(attrs, { val: BOOL });
    if (kind === 'style' && node.name === 'w:sz') return attrs.length && allowed(attrs, { val: size(16, 128) });
  }
  if (kind === 'style' && parent === 'w:pPr') {
    if (node.name === 'w:keepNext') return allowed(attrs, { val: BOOL });
    if (node.name === 'w:spacing') return allowed(attrs, {
      before: size(0, 1440), after: size(0, 1440), line: size(180, 720), lineRule: /^auto$/,
    });
  }
  if (kind === 'body' && parent === 'w:tcPr' && node.name === 'w:shd') {
    return allowed(attrs, { val: /^(?:clear|nil)$/, color: COLOR, fill: COLOR, themeFill: THEMES, themeFillTint: hex, themeFillShade: hex });
  }
  if (BORDER.test(node.name) && (parent === 'w:tblBorders' || parent === 'w:pBdr')) return allowed(attrs, borderProps);
  return false;
}

function parseWord(entry, name) {
  const xml = readSafeXml(entry);
  const root = X.scan(xml);
  if (root.children.length !== 1 || root.children[0].name !== name) throw Error('invalid_story');
  return { xml, top: root.children[0] };
}

function project(entry, main, addedId) {
  const { xml, top } = parseWord(entry, main ? 'w:document' : 'w:styles');
  const properties = [];
  let inserted = 0;
  let sections = 0;
  function nodeView(node, kind) {
    if (node.name === 'w:style') {
      if (X.attr(xml, node, 'w:type') !== 'paragraph' || !EDITABLE_STYLES.has(X.attr(xml, node, 'w:styleId'))) {
        kind = null;
      } else kind = 'style';
    }
    if (['w:object', 'w:drawing', 'w:pict', 'w:del', 'w:ins', 'w:fldSimple'].includes(node.name)) {
      return X.outerXml(xml, node);
    }
    if (node.name === 'w:sectPr') sections++;
    const attrs = X.attributes(xml, node);
    const empty = !node.children.length && !X.innerXml(xml, node);
    if (addedId && node.name === 'w:footerReference' && node.parent.name === 'w:sectPr'
      && sections === 1 && empty && attrs.length === 2 && X.attr(xml, node, 'w:type') === 'default'
      && X.attr(xml, node, 'r:id') === addedId) {
      inserted++;
      return null;
    }
    if (kind && empty && displayLeaf(node, attrs, kind)) {
      properties.push([node.name, attrs]);
      return null;
    }
    const children = [];
    let from = node.openEnd;
    const gap = end => {
      const text = xml.slice(from, end);
      if (text && (text.trim() || !node.children.length)) children.push(text);
    };
    for (const item of node.children) {
      gap(item.start);
      const child = nodeView(item, kind);
      if (child !== null) children.push(child);
      from = item.end;
    }
    gap(node.closeStart);
    if (kind && !attrs.length && !children.length &&
      ['w:pPr', 'w:rPr', 'w:pBdr', 'w:tblBorders'].includes(node.name)) return null;
    return [node.name, attrs, children];
  }
  const content = JSON.stringify(nodeView(top, main ? 'body' : null));
  if (addedId && inserted !== 1) throw Error('footer_link');
  return { content, properties: JSON.stringify(properties) };
}

// The helper may put PAGE / NUMPAGES in an empty, unlinked footer. Treat
// every other field code, literal, object or pre-existing footer as content.
function pageFooter(entry, numbered) {
  const { xml, top } = parseWord(entry, 'w:ftr');
  const attrs = node => X.attributes(xml, node);
  const children = (node, names) => {
    if (node.children.map(c => c.name).join(' ') !== names) return false;
    let position = node.openEnd;
    for (const child of node.children) {
      if (xml.slice(position, child.start).trim()) return false;
      position = child.end;
    }
    return !xml.slice(position, node.closeStart).trim();
  };
  const one = (node, key, value) => attrs(node).length === 1 && X.attr(xml, node, key) === value;
  if (!attrs(top).every(([key]) => key.startsWith('xmlns:') || key === 'mc:Ignorable')) return false;
  if (!children(top, 'w:p')) return false;
  const [p] = top.children;
  if (attrs(p).length || !children(p, numbered ? 'w:pPr w:fldSimple w:r w:fldSimple' : 'w:pPr')) return false;
  const [pr, page, separator, pages] = p.children;
  if (attrs(pr).length || !(children(pr, 'w:pStyle w:jc') || (!numbered && children(pr, 'w:pStyle')))) return false;
  const [style, align] = pr.children;
  if (!one(style, 'w:val', 'Footer') || !children(style, '')) return false;
  if (align && (!children(align, '') || attrs(align).length !== 1 || !X.attr(xml, align, 'w:val'))) return false;
  if (!numbered) return true;
  if (X.attr(xml, align, 'w:val') !== 'right') return false;
  for (const [node, name] of [[page, 'PAGE'], [pages, 'NUMPAGES']]) {
    if (!one(node, 'w:instr', name) || !children(node, 'w:r')) return false;
    const [run] = node.children;
    if (attrs(run).length || !children(run, 'w:t')) return false;
    const [text] = run.children;
    if (attrs(text).length || X.innerXml(xml, text) !== '1') return false;
  }
  if (attrs(separator).length || !children(separator, 'w:rPr w:t')) return false;
  const [fonts, text] = separator.children;
  if (attrs(fonts).length || !(children(fonts, 'w:rFonts w:color') || children(fonts, 'w:color'))) return false;
  return fonts.children.every(node => !X.innerXml(xml, node) && displayLeaf(node, attrs(node), 'body'))
    && one(text, 'xml:space', 'preserve') && X.innerXml(xml, text) === ' / ';
}

function insertion(a, b, file, tag, key, value) {
  const before = a.file(file).asText();
  const after = b.file(file).asText();
  if (XMLValidator.validate(before) !== true || XMLValidator.validate(after) !== true) throw Error('invalid_part');
  const [root] = X.scan(after).children;
  const hits = root.children.filter(item => item.name === tag && X.attr(after, item, key) === value);
  if (hits.length !== 1 || !hits[0].selfClosing) throw Error('unexpected_relationship');
  const [node] = hits;
  if (after.slice(0, node.start) + after.slice(node.end) !== before) throw Error('changed_relationships');
  return Object.fromEntries(X.attributes(after, node));
}

function validateNewFooter(a, b, part) {
  const type = insertion(a, b, TYPES, 'Override', 'PartName', '/' + part);
  if (Object.keys(type).length !== 2 ||
    type.ContentType !== 'application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml') throw Error('invalid_type');
  const rel = insertion(a, b, RELS, 'Relationship', 'Target', part.slice(5));
  if (Object.keys(rel).length !== 3 || !/^rId\d+$/.test(rel.Id) || rel.Type !== OFFICE + '/footer') {
    throw Error('invalid_relationship');
  }
  const rels = a.file(RELS).asText();
  if (X.scan(rels).children[0].children.some(node => X.attr(rels, node, 'Id') === rel.Id)) throw Error('id_collision');
  const { xml, top } = parseWord(a.file(BODY), 'w:document');
  const first = X.descendants(top, 'w:sectPr')[0];
  if (!first || X.childrenNamed(first, 'w:footerReference').some(node => X.attr(xml, node, 'w:type') === 'default')) {
    throw Error('existing_default');
  }
  return rel.Id;
}

function checkWordRedesign(a, b) {
  const fail = reason => ({ passed: false, reason });
  const names = zip => Object.keys(zip.files).filter(name => !zip.files[name].dir);
  const original = names(a);
  const added = names(b).filter(name => !a.file(name));
  if (added.length > 1 || added.some(name => !FOOTER.test(name))) return fail('word_part_added');
  if (original.some(name => !b.file(name))) return fail('word_part_missing');
  if (original.some(name => /^_xmlsignatures\/|vbaProject\.bin$/i.test(name))) return fail('unsupported_word_package');
  try {
    const addedId = added.length ? validateNewFooter(a, b, added[0]) : null;
    if (addedId && !pageFooter(b.file(added[0]), true)) return fail('word_pagination_changed');
    let changed = false;
    for (const name of original) {
      if (addedId && [TYPES, RELS].includes(name)) continue;
      const before = a.file(name), after = b.file(name);
      if (name === BODY || name === STYLES) {
        const main = name === BODY;
        const source = project(before, main);
        const result = project(after, main, main && addedId);
        if (source.content !== result.content) return fail(main ? 'word_content_changed' : 'word_style_structure_changed');
        if (source.properties !== result.properties) changed = true;
      } else if (!before.asNodeBuffer().equals(after.asNodeBuffer())) {
        if (!FOOTER.test(name) || !pageFooter(before, false) || !pageFooter(after, true)) {
          return fail('word_resource_changed');
        }
      }
    }
    if (!a.file(BODY) || !a.file(STYLES)) return fail('invalid_office_package');
    return changed ? { passed: true, scope: 'word_presentation_only' } : fail('unchanged_document_content');
  } catch {
    return fail('invalid_word_redesign');
  }
}

module.exports = { checkWordRedesign };
