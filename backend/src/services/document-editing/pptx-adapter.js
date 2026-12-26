'use strict';

// Surgical PPTX editing via raw OOXML (pizzip): slide-title text edits and
// embedded-image recolor/replace, Stage 3 of the DocumentEditingService.
// Owner spec: "En la diapositiva 3 cambia el título y conserva el diseño".
// Same doctrine as the DOCX/XLSX adapters — patch the exact parts, keep
// layouts/themes/backgrounds/positions byte-identical, never rebuild.

const PizZip = require('pizzip');
const { XMLParser } = require('fast-xml-parser');
const { imageFormat, recolorImageBytes } = require('./docx-image-adapter');
const { pictureIndex } = require('./pptx-picture-parts');
const { mime } = require('./office-picture-parts');
const { readPictures, listPictures, writePicture } = require('./office-picture-archive');

function xmlEscape(value) {
  return String(value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function unescapeXmlText(value) {
  return String(value)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

function invalidSlides() {
  const error = new Error('No pude identificar la diapositiva con seguridad. Revisa las referencias de la presentación. No se guardó ninguna copia.');
  error.code = 'PPTX_SLIDE_RELATION_UNSAFE';
  return error;
}

function readIndex(xml) {
  if (!xml) return {};
  if (xml.length > 6_000_000 || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw invalidSlides();
  try {
    return new XMLParser({ ignoreAttributes: false, processEntities: false }).parse(xml, true);
  } catch { throw invalidSlides(); }
}

function parseRels(relsXml = '') {
  const entries = readIndex(relsXml).Relationships?.Relationship;
  return [].concat(entries || []).map(link => ({
    id: link['@_Id'], type: link['@_Type'], target: link['@_Target'],
    mode: link['@_TargetMode'] ?? 'Internal',
  }));
}

// Resolve a slide-rels Target ("../media/image1.png") to a zip part name.
function resolveSlideRelTarget(target) {
  const clean = String(target).replace(/^\.\.\//, 'ppt/').replace(/^\//, '');
  return clean.startsWith('ppt/') ? clean : `ppt/slides/${clean}`;
}

// Slides in PRESENTATION order (sldIdLst), not zip order.
function listPptxSlides(buffer) {
  const zip = new PizZip(buffer);
  const presXml = zip.file('ppt/presentation.xml')?.asText() || '';
  const presRels = parseRels(zip.file('ppt/_rels/presentation.xml.rels')?.asText() || '');
  const relById = new Map();
  for (const rel of presRels) {
    if (!rel.id || relById.has(rel.id)) throw invalidSlides();
    relById.set(rel.id, rel);
  }
  const slides = [];
  const seen = new Set();
  const list = readIndex(presXml)['p:presentation']?.['p:sldIdLst'];
  if (Array.isArray(list)) throw invalidSlides();
  for (const entry of [].concat(list?.['p:sldId'] || [])) {
    // Never skip an unresolved entry: doing so silently renumbers later slides.
    const rel = relById.get(entry['@_r:id']);
    if (rel?.mode !== 'Internal' || !/\/slide$/.test(rel.type)) throw invalidSlides();
    // Relationship targets are relative to ppt/presentation.xml or absolute
    // from the package root. Also accept the existing ppt/slides/... form.
    const match = /^(?:\/?ppt\/|\.\/)?(slides\/[^/\\:?#]+\.xml)$/.exec(rel.target);
    if (!match) throw invalidSlides();
    const partName = 'ppt/' + match[1];
    const canonical = partName.normalize('NFC').toLowerCase();
    const part = zip.file(partName);
    if (!part || seen.has(canonical)) throw invalidSlides();
    seen.add(canonical);
    const xml = part.asText();
    const number = slides.length + 1;
    slides.push({
      number,
      partName,
      title: extractSlideTitle(xml),
      textSnippet: extractAllText(xml).slice(0, 160),
    });
  }
  return slides;
}

// The title placeholder is a <p:sp> whose <p:ph> has type="title" or
// "ctrTitle". Decks generated with pptxgenjs (including SiraGPT's own
// pipeline) ship NO typed placeholders — every text box is a plain shape —
// so we fall back to the first shape that carries text, which by authoring
// convention is the title. Without the fallback, editing a deck the
// platform itself generated would fail with "no tiene cuadro de título".
function findTitleShape(slideXml) {
  const shapes = [...String(slideXml).matchAll(/<p:sp>[\s\S]*?<\/p:sp>/g)];
  for (const m of shapes) {
    if (/<p:ph\b[^>]*type="(?:title|ctrTitle)"/.test(m[0])) {
      return { shape: m[0], start: m.index, end: m.index + m[0].length, via: 'placeholder' };
    }
  }
  for (const m of shapes) {
    if (/<a:t>[\s\S]*?<\/a:t>/.test(m[0])) {
      return { shape: m[0], start: m.index, end: m.index + m[0].length, via: 'first_text_shape' };
    }
  }
  return null;
}

function extractSlideTitle(slideXml) {
  const shape = findTitleShape(slideXml);
  if (!shape) return '';
  return [...shape.shape.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)]
    .map((t) => unescapeXmlText(t[1])).join('').trim();
}

function extractAllText(slideXml) {
  return [...String(slideXml).matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)]
    .map((t) => unescapeXmlText(t[1])).join(' ').replace(/\s+/g, ' ').trim();
}

function normalizeText(value = '') {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function replaceVisibleText(value, needle, replacement) {
  const source = String(value || '');
  const normalizedNeedle = normalizeText(needle);
  if (!normalizedNeedle) return source;
  const directIndex = normalizeText(source).indexOf(normalizedNeedle);
  if (directIndex < 0) return source;
  // Exact-run replacement is intentionally conservative. Slide text split
  // across multiple OOXML runs is left untouched instead of rewriting the
  // shape and losing character-level formatting.
  const escaped = String(needle).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const direct = new RegExp(escaped, 'i');
  if (direct.test(source)) return source.replace(direct, String(replacement || ''));
  if (normalizeText(source) === normalizedNeedle) return String(replacement || '');
  return source;
}

/**
 * Replace the title of slide N (1-based, presentation order). The new text
 * lands in the FIRST run of the title shape — inheriting its font/size/color
 * — and every other run in that shape is emptied, so multi-run titles don't
 * leave stale fragments. Layout, position and theme untouched.
 */
function setSlideTitle({ buffer, slideNumber, title }) {
  const zip = new PizZip(buffer);
  const slides = listPptxSlides(buffer);
  const slide = slides.find((s) => s.number === Number(slideNumber));
  if (!slide) {
    throw new Error(`la presentación tiene ${slides.length} diapositiva(s); no existe la diapositiva ${slideNumber}`);
  }
  let xml = zip.file(slide.partName)?.asText();
  if (!xml) throw new Error(`no pude leer la diapositiva ${slideNumber}`);
  const found = findTitleShape(xml);
  if (!found) {
    throw new Error(`la diapositiva ${slideNumber} no tiene un cuadro de título editable (su layout no define placeholder de título)`);
  }
  let firstDone = false;
  const newShape = found.shape.replace(/<a:t>[\s\S]*?<\/a:t>/g, () => {
    if (firstDone) return '<a:t></a:t>';
    firstDone = true;
    return `<a:t>${xmlEscape(title)}</a:t>`;
  });
  if (!firstDone) {
    throw new Error(`el cuadro de título de la diapositiva ${slideNumber} no tiene texto editable`);
  }
  xml = xml.slice(0, found.start) + newShape + xml.slice(found.end);
  zip.file(slide.partName, xml);
  return {
    buffer: zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' }),
    slideNumber: slide.number,
    partName: slide.partName,
    previousTitle: slide.title,
    newTitle: title,
  };
}

/**
 * Replace body text only inside one slide, preserving all other package
 * parts byte-for-byte. This is the scoped counterpart to the legacy
 * deck-wide replace operation.
 */
// «el año de la portada», «la fecha», «el correo», «el título»: the planner
// sometimes passes the DESCRIPTION of the text instead of the text itself
// (prod 2026-09-27: «no encontré el texto "año de la portada" dentro de la
// diapositiva 1» while the cover plainly showed «2024»). A descriptor is
// resolved against the slide's own text and ONLY when exactly one candidate
// exists — the editor never guesses between two years or two emails.
const DESCRIPTOR_PATTERNS = Object.freeze([
  { kind: 'year', mention: /\b(?:a[ñn]o|year)\b/i, find: /\b(?:19|20)\d{2}\b/g },
  { kind: 'date', mention: /\b(?:fecha|date)\b/i, find: /\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b|\b\d{1,2}\s+de\s+[a-záéíóúñ]+\s+(?:de\s+|del\s+)?\d{4}\b|\b\d{4}-\d{2}-\d{2}\b/gi },
  { kind: 'email', mention: /\b(?:correo|email|e-mail|mail)\b/i, find: /[\w.+-]{1,64}@[\w-]+(?:\.[\w-]+)+/g },
  { kind: 'phone', mention: /\b(?:tel[eé]fono|celular|m[oó]vil|phone|whatsapp)\b/i, find: /\+?\d[\d\s().-]{6,}\d/g },
  { kind: 'url', mention: /\b(?:url|enlace|link|web|sitio)\b/i, find: /\bhttps?:\/\/[^\s<>"']+|\bwww\.[^\s<>"']+/gi },
  { kind: 'percent', mention: /\b(?:porcentaje|percent(?:age)?)\b/i, find: /\d+(?:[.,]\d+)?\s?%/g },
]);

function resolveDescriptiveNeedle(needle, { texts = [], title = '' } = {}) {
  const description = String(needle || '');
  if (/\b(?:t[ií]tulo|title)\b/i.test(description)) {
    const clean = String(title || '').trim();
    return clean.length >= 3 ? { kind: 'title', needle: clean } : null;
  }
  const pattern = DESCRIPTOR_PATTERNS.find((entry) => entry.mention.test(description));
  if (!pattern) return null;
  const found = new Set();
  for (const text of texts) {
    for (const match of String(text || '').match(pattern.find) || []) found.add(match.trim());
  }
  if (found.size !== 1) return null;
  return { kind: pattern.kind, needle: [...found][0] };
}

function replaceSlideText({ buffer, slideNumber, needle, replacement = '' }) {
  const normalizedNeedle = normalizeText(needle);
  if (normalizedNeedle.length < 3) {
    throw new Error('no se especificó el texto exacto que debo reemplazar');
  }
  const zip = new PizZip(buffer);
  const slides = listPptxSlides(buffer);
  const slide = slides.find((item) => item.number === Number(slideNumber));
  if (!slide) {
    throw new Error(`la presentación tiene ${slides.length} diapositiva(s); no existe la diapositiva ${slideNumber}`);
  }
  const xml = zip.file(slide.partName)?.asText() || '';
  const applyReplace = (literal) => {
    const normalizedLiteral = normalizeText(literal);
    let changedCount = 0;
    const updated = xml.replace(/<a:t\b([^>]*)>([\s\S]*?)<\/a:t>/g, (full, attrs, value) => {
      const visible = unescapeXmlText(value);
      if (!normalizeText(visible).includes(normalizedLiteral)) return full;
      const next = replaceVisibleText(visible, literal, replacement);
      if (next === visible) return full;
      changedCount += 1;
      return `<a:t${attrs}>${xmlEscape(next)}</a:t>`;
    });
    return { updated, changedCount };
  };
  let { updated, changedCount } = applyReplace(needle);
  let resolvedNeedle = null;
  if (changedCount === 0) {
    const texts = [...xml.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)].map((m) => unescapeXmlText(m[1]));
    const resolved = resolveDescriptiveNeedle(needle, { texts, title: slide.title });
    if (resolved && normalizeText(resolved.needle) !== normalizedNeedle) {
      ({ updated, changedCount } = applyReplace(resolved.needle));
      if (changedCount > 0) resolvedNeedle = resolved;
    }
  }
  if (changedCount === 0) {
    throw new Error(`no encontré el texto "${needle}" dentro de la diapositiva ${slideNumber}`);
  }
  zip.file(slide.partName, updated);
  return {
    buffer: zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' }),
    slideNumber: slide.number,
    partName: slide.partName,
    ...(resolvedNeedle ? { resolvedNeedle: resolvedNeedle.needle, resolvedKind: resolvedNeedle.kind } : {}),
    changedCount,
  };
}

// Images across the deck in slide order → blip order within each slide.
function listPptxImages(buffer) {
  return listPictures(readPictures(buffer, pictureIndex));
}

async function editPicture({ buffer, imageIndex, color, replacementBytes, replacementMime }, recolor) {
  const archive = readPictures(buffer, pictureIndex);
  const { zip, state } = archive;
  const pic = Number.isInteger(imageIndex) && state.images[imageIndex];
  if (!pic) throw new Error('No existe esa imagen en la presentación.');
  if (!pic.editable) throw new Error('La imagen seleccionada está protegida o pertenece a un objeto no compatible.');
  const original = zip.file(pic.partName).asNodeBuffer();
  if (recolor) {
    await imageFormat(original, mime(pic.extension));
    replacementBytes = await recolorImageBytes({ bytes: original, extension: pic.extension, color });
    replacementMime = mime(pic.extension);
  }
  const ext = await imageFormat(replacementBytes, replacementMime);
  if (original.equals(replacementBytes)) throw new Error('La imagen no ha cambiado.');
  const { buffer: output, partName, retargeted } = writePicture(archive, pic, replacementBytes, ext);
  return { buffer: output, partName, checkPartName: partName, slideNumber: pic.slideNumber, retargeted };
}

function recolorPptxImage(options = {}) {
  return editPicture(options, true);
}

function replacePptxImage(options = {}) {
  return editPicture(options, false);
}

function solidBackgroundXml(hex) {
  const val = String(hex || 'FFFFFF').replace(/^#/, '').toUpperCase();
  return `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${val}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>`;
}

function applySolidBackground(slideXml, hex) {
  const bg = solidBackgroundXml(hex);
  if (/<p:bg[\s>]/.test(slideXml)) {
    return String(slideXml).replace(/<p:bg\b[\s\S]*?<\/p:bg>/, bg);
  }
  if (/<p:cSld\b[^>]*>/.test(slideXml)) {
    return String(slideXml).replace(/(<p:cSld\b[^>]*>)/, `$1${bg}`);
  }
  return slideXml;
}

// Some generated decks put an opaque rectangle behind every other object
// instead of using p:bg. Changing p:bg alone is invisible in those decks.
// Only that unambiguous backing object may be repainted: never a picture,
// grouped object, text box, translucent overlay or styled content shape.
function recolorCanvasBackingShape(slideXml, hex, canvas) {
  if (!canvas || !Number.isFinite(canvas.width) || !Number.isFinite(canvas.height)
    || canvas.width <= 0 || canvas.height <= 0) return slideXml;
  const tree = /<p:spTree\b[^>]*>([\s\S]*?)<\/p:spTree>/.exec(slideXml);
  if (!tree) return slideXml;
  const firstObject = /<p:(sp|pic|grpSp|graphicFrame|cxnSp)\b/.exec(tree[1]);
  if (!firstObject || firstObject[1] !== 'sp') return slideXml;
  const shape = /^<p:sp\b[^>]*>[\s\S]*?<\/p:sp>/.exec(tree[1].slice(firstObject.index))?.[0];
  if (!shape || /<p:(txBody|style)\b|\bhidden="(?:1|true)"/.test(shape)) return slideXml;
  const properties = /<p:spPr\b[^>]*>([\s\S]*?)<\/p:spPr>/.exec(shape)?.[1];
  if (!properties || !/<a:prstGeom\b[^>]*\bprst="rect"/.test(properties)) return slideXml;
  if (/<a:(effectDag|scene3d|sp3d|extLst)\b|<a:alpha[A-Za-z]*\b/.test(properties)
    || /<a:effectLst\b[^>]*>\s*\S[\s\S]*?<\/a:effectLst>/.test(properties)) return slideXml;
  const transform = /<a:xfrm\b([^>]*)>([\s\S]*?)<\/a:xfrm>/.exec(properties);
  if (!transform || /\b(?:flipH|flipV)="(?:1|true)"/.test(transform[1])) return slideXml;
  const rotation = /\brot="([^"]+)"/.exec(transform[1]);
  if (rotation && Number(rotation[1]) !== 0) return slideXml;
  const offset = /<a:off\b[^>]*>/.exec(transform[2])?.[0] || '';
  const extent = /<a:ext\b[^>]*>/.exec(transform[2])?.[0] || '';
  const number = (tag, attribute) => Number(new RegExp(`\\b${attribute}="(-?\\d+)"`).exec(tag)?.[1]);
  if (number(offset, 'x') !== 0 || number(offset, 'y') !== 0
    || number(extent, 'cx') !== canvas.width || number(extent, 'cy') !== canvas.height) return slideXml;
  // a:ln may itself contain solidFill; an outline is not the shape's fill.
  const fillProperties = properties.split(/<a:(?:ln|effectLst|effectDag|scene3d|sp3d|extLst)\b/)[0];
  const fill = /<a:solidFill\b[^>]*>[\s\S]*?<\/a:solidFill>/.exec(fillProperties)?.[0];
  if (!fill) return slideXml;
  const repainted = shape.replace(properties, properties.replace(fill,
    `<a:solidFill><a:srgbClr val="${hex}"/></a:solidFill>`));
  return slideXml.replace(shape, repainted);
}

function recolorTextRuns(slideXml, textHex) {
  const fill = `<a:solidFill><a:srgbClr val="${String(textHex).replace(/^#/, '').toUpperCase()}"/></a:solidFill>`;
  return String(slideXml).replace(/<a:rPr\b([^>]*)(?:\/>|>([\s\S]*?)<\/a:rPr>)/g, (full, attrs, inner) => {
    if (inner == null) return `<a:rPr${attrs}>${fill}</a:rPr>`;
    if (/<a:solidFill>/.test(inner)) {
      return `<a:rPr${attrs}>${inner.replace(/<a:solidFill>[\s\S]*?<\/a:solidFill>/, fill)}</a:rPr>`;
    }
    return `<a:rPr${attrs}>${fill}${inner}</a:rPr>`;
  });
}

function contrastTextHex(bgHex) {
  const raw = String(bgHex || 'FFFFFF').replace(/^#/, '');
  const n = Number.parseInt(raw, 16);
  if (!Number.isFinite(n)) return '1A1A1A';
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.58 ? '1A1A1A' : 'FFFFFF';
}

function setSlideBackgrounds({ buffer, color, allSlides = true, slideNumber = null, contrastText = true } = {}) {
  const hex = String(color || '').replace(/^#/, '').toUpperCase();
  if (!/^[0-9A-F]{6}$/.test(hex)) {
    throw new Error('color de fondo inválido');
  }
  const zip = new PizZip(buffer);
  const slides = listPptxSlides(buffer);
  if (!slides.length) throw new Error('la presentación no tiene diapositivas');
  const targets = (!allSlides && Number.isInteger(Number(slideNumber)))
    ? slides.filter((slide) => slide.number === Number(slideNumber))
    : slides;
  if (!targets.length) {
    throw new Error(`no existe la diapositiva ${slideNumber}`);
  }
  const textHex = contrastText ? contrastTextHex(hex) : null;
  const size = /<p:sldSz\b[^>]*>/.exec(zip.file('ppt/presentation.xml')?.asText() || '')?.[0] || '';
  const canvas = { width: Number(/\bcx="(\d+)"/.exec(size)?.[1]), height: Number(/\bcy="(\d+)"/.exec(size)?.[1]) };
  for (const slide of targets) {
    let xml = zip.file(slide.partName)?.asText() || '';
    xml = applySolidBackground(xml, hex);
    xml = recolorCanvasBackingShape(xml, hex, canvas);
    if (textHex) xml = recolorTextRuns(xml, textHex);
    zip.file(slide.partName, xml);
  }
  return {
    buffer: zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' }),
    changed: targets.length,
    color: hex,
    textColor: textHex,
  };
}

module.exports = {
  resolveDescriptiveNeedle,
  listPptxSlides,
  listPptxImages,
  setSlideTitle,
  replaceSlideText,
  recolorPptxImage,
  replacePptxImage,
  setSlideBackgrounds,
  INTERNAL: {
    findTitleShape,
    extractSlideTitle,
    extractAllText,
    parseRels,
    resolveSlideRelTarget,
    normalizeText,
    replaceVisibleText,
    applySolidBackground,
    contrastTextHex,
  },
};
