'use strict';

// docx-image-adapter.js — surgical editing of images EMBEDDED inside a DOCX.
//
// WHY: a user attached a thesis .docx plus a photo and asked "la foto que te
// adjunto deseo que lo reemplaces por color azul". The source-preserving
// editor had ZERO image operations (only text/table/cell ops), so the request
// degraded to the generic text path and the user received a garbled dump of
// the document text instead of an edit. This adapter provides the missing
// primitives: enumerate the images a DOCX actually contains, recolor one in
// place, or swap its bytes for an attached replacement — all via PizZip part
// surgery so position, size, anchoring and the rest of the document stay
// byte-identical.
//
// Pure functions: input buffers in, output buffers out. No filesystem, no
// network. Callers own persistence and user messaging.

const path = require('node:path');
const { readPictures, listPictures, writePicture } = require('./office-picture-archive');
const { wordPictureIndex } = require('./docx-picture-parts');

// sharp is optional at runtime (mirrors document-visual-embed.js): recolor
// needs it, listing and byte-for-byte replacement do NOT. Lazy-require so a
// deployment without sharp still supports replace_image and clean errors.
let sharpModule = null;
function getSharp() {
  if (sharpModule === null) {
    try {
      // eslint-disable-next-line global-require
      sharpModule = require('sharp');
    } catch {
      sharpModule = false;
    }
  }
  return sharpModule || null;
}

const IMAGE_RELATIONSHIP_TYPE_SUFFIX = '/image';

// Formats sharp can neither decode nor re-encode for the recolor path. WMF/EMF
// are legacy Office vector formats — surfacing a clear Spanish error beats a
// cryptic sharp decode failure.
const RECOLOR_UNSUPPORTED_EXTENSIONS = new Set(['wmf', 'emf', 'bmp', 'ico', 'pict']);

// Per-part decompressed-size cap. Media beyond this is skipped, never loaded
// — the zip-bomb guard (a DEFLATE part can inflate ~1000x its on-wire size).
const MAX_MEDIA_PART_BYTES = Number(process.env.SIRAGPT_EDIT_MAX_MEDIA_BYTES || 50 * 1024 * 1024);

const MIME_TO_EXTENSION = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpeg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/tiff': 'tiff',
  'image/bmp': 'bmp',
};

async function imageFormat(bytes, declaredMime) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_MEDIA_PART_BYTES) {
    throw new Error('Imagen vacía o demasiado grande.');
  }
  const sharp = require('sharp');
  const decoder = sharp(bytes, { limitInputPixels: 16_000_000, failOn: 'error' });
  const { format, pages } = await decoder.metadata();
  const expected = String(declaredMime || '').toLowerCase().replace(/^image\/jpg$/, 'image/jpeg');
  if (!['png', 'jpeg', 'gif', 'webp'].includes(format) || pages > 1 ||
      (expected && expected !== 'application/octet-stream' && expected !== 'image/' + format)) {
    throw new Error('Se necesita una imagen estática cuyo formato corresponda a su contenido.');
  }
  // Parsing only the header would also accept truncated replacement images.
  await decoder.resize(1, 1).raw().toBuffer();
  return format;
}

function checkBitmapSignature(bytes, ext) {
  if (ext === 'png' && (bytes.length < 45 || bytes.readUInt32BE(0) !== 0x89504e47 ||
      bytes.readUInt32BE(4) !== 0x0d0a1a0a || bytes.readUInt32BE(12) !== 0x49484452 ||
      bytes.readUInt32BE(bytes.length - 8) !== 0x49454e44) ||
      ext === 'jpeg' && (bytes.length < 12 || bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9)) {
    throw new Error('El formato de la imagen no coincide con sus bytes o está incompleta.');
  }
}

// Keep the synchronous Word adapter available without sharp. The async
// chat path additionally decodes the full replacement when available.
async function validateDocxReplacement(bytes, declaredMime) {
  const mime = String(declaredMime || '').toLowerCase().split(';')[0].trim();
  const ext = MIME_TO_EXTENSION[mime];
  if (Buffer.isBuffer(bytes) && ['png', 'jpeg', 'gif', 'webp'].includes(ext) && getSharp()) {
    await imageFormat(bytes, mime);
  }
}

function xmlUnescape(value = '') {
  return String(value || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function escapeRegExp(value = '') {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hexToRgb(color = '') {
  const raw = String(color || '').trim().replace(/^#/, '');
  const hex = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw;
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) {
    throw new Error(`Color inválido «${color}». Usa un color con formato #RRGGBB (por ejemplo #2563EB).`);
  }
  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16),
  };
}

// Resolve a relationship Target ("media/image1.png", "../media/x.png",
// "/word/media/x.png") against the directory the .rels file describes.
function resolveRelTargetPartName(relsPath, target = '') {
  const clean = String(target || '').trim();
  if (!clean) return '';
  if (clean.startsWith('/')) return clean.replace(/^\/+/, '');
  // word/_rels/document.xml.rels describes parts that live under word/.
  const ownerDir = path.posix.dirname(path.posix.dirname(relsPath));
  return path.posix.normalize(path.posix.join(ownerDir, clean));
}

function parseRelationships(relsXml = '') {
  const rels = [];
  const elements = String(relsXml || '').match(/<Relationship\b[^>]*\/?>/g) || [];
  for (const element of elements) {
    const id = element.match(/\bId="([^"]+)"/)?.[1] || '';
    const type = element.match(/\bType="([^"]+)"/)?.[1] || '';
    const target = element.match(/\bTarget="([^"]+)"/)?.[1] || '';
    const external = /\bTargetMode="External"/i.test(element);
    if (!id || !target || external) continue;
    if (!type.endsWith(IMAGE_RELATIONSHIP_TYPE_SUFFIX)) continue;
    rels.push({ id, target: xmlUnescape(target) });
  }
  return rels;
}

// Document order + alt text: walk <a:blip r:embed="rIdX"> occurrences in the
// owner part XML; the enclosing <wp:docPr name/descr> (which Word writes right
// before the blip inside the same <w:drawing>) carries the user-visible alt
// text — the best label we have for clarification questions.
function collectBlipOrder(partXml = '') {
  const order = [];
  const blipRe = /<a:blip\b[^>]*r:embed="([^"]+)"/g;
  let match;
  while ((match = blipRe.exec(partXml))) {
    const relId = match[1];
    let altText = '';
    const docPrStart = partXml.lastIndexOf('<wp:docPr', match.index);
    if (docPrStart >= 0) {
      const docPrTag = partXml.slice(docPrStart, partXml.indexOf('>', docPrStart) + 1);
      altText = xmlUnescape(docPrTag.match(/\bdescr="([^"]*)"/)?.[1] || docPrTag.match(/\bname="([^"]*)"/)?.[1] || '');
    }
    order.push({ relId, altText });
  }
  // VML fallback (legacy header/footer logos use <v:imagedata r:id=…>).
  const vmlRe = /<v:imagedata\b[^>]*r:id="([^"]+)"/g;
  while ((match = vmlRe.exec(partXml))) {
    const relId = match[1];
    order.push({ relId, altText: '' });
  }
  return order;
}

// Body in document order, then active headers and footers in numeric order.
// Never collapse matching rIds: Word often reuses one for several drawings.
function readDocxPictures(buffer) {
  const archive = readPictures(buffer, wordPictureIndex);
  // Some incomplete legacy packages have no officeDocument root. Keep the
  // existing WMF/EMF diagnostic available, without enabling writes through
  // the legacy tag scanner or exposing unreferenced media.
  const { zip, state } = archive;
  if (!state.files.has('_rels/.rels') && state.files.has('word/document.xml') && !state.files.has('word/settings.xml')) {
    const relsPath = 'word/_rels/document.xml.rels';
    const refs = state.links.get(relsPath);
    for (const { relId, altText } of collectBlipOrder(zip.file('word/document.xml').asText())) {
      const link = refs?.get(relId);
      if (!link?.type.endsWith('/image') || !/^word\/media\/[^/]+\.(?:emf|wmf)$/i.test(link.path) || !state.files.has(link.path)) continue;
      state.images.push({ index: state.images.length, relId, relsPath, altText, scope: 'body', editable: false,
        partName: link.path, extension: link.path.split('.').pop().toLowerCase() });
    }
  }
  if (archive.state.images.some(p => archive.zip.file(p.partName).asNodeBuffer().length > MAX_MEDIA_PART_BYTES)) {
    const error = new Error('La imagen excede el límite de edición.');
    error.code = 'OFFICE_PACKAGE_LIMIT_EXCEEDED';
    throw error;
  }
  return archive;
}

function listDocxImages(buffer) {
  try { return listPictures(readDocxPictures(buffer)); }
  catch (error) {
    // Preserve the empty-list contract for oversized packages. The archive
    // reader enforces the central-directory and cumulative limits first.
    if (error.code === 'OFFICE_PACKAGE_LIMIT_EXCEEDED') return [];
    throw error;
  }
}

function pickImage(images, imageIndex) {
  const index = typeof imageIndex === 'number' || /^\d+$/.test(imageIndex) ? Number(imageIndex) : -1;
  if (!Number.isInteger(index) || index < 0 || index >= images.length) {
    throw new Error(`No existe la imagen ${Number.isFinite(index) ? index + 1 : String(imageIndex)} en el documento (contiene ${images.length} imagen(es)).`);
  }
  const selected = images[index];
  if (!selected.editable) throw new Error('La imagen ' + selected.extension.toUpperCase() + ' no se puede editar en este documento.');
  return selected;
}

// Re-encode preserving the original container so the part name (and therefore
// the relationship + content type) can stay untouched — zero XML changes is
// the safest possible DOCX mutation.
function encoderForExtension(pipeline, extension) {
  if (extension === 'jpg' || extension === 'jpeg') return pipeline.jpeg({ quality: 92 });
  if (extension === 'webp') return pipeline.webp();
  if (extension === 'gif') return pipeline.gif();
  if (extension === 'tiff' || extension === 'tif') return pipeline.tiff();
  return pipeline.png();
}

// Monochrome professional recolor: greyscale (luminance) + tint with the
// requested chroma. Alpha survives (logos on transparent backgrounds keep
// their silhouette); the media part is overwritten under the SAME name so
// position/size/anchor and every other byte of the document are untouched.
//
// NOTE: sharp applies its operations in a FIXED internal order (tint runs
// before greyscale regardless of chaining order), so a single
// .greyscale().tint() pipeline yields a plain grey image. Two passes —
// greyscale to an intermediate lossless PNG, then tint + final encode —
// produce the intended duotone.
// Format-agnostic duotone recolor of raw image bytes. Shared by the DOCX and
// PPTX adapters — the two-pass pipeline (greyscale→PNG→tint) exists because
// sharp applies tint BEFORE greyscale in its fixed internal order, so a
// single chained call yields plain grey.
async function recolorImageBytes({ bytes, extension, color }) {
  const ext = String(extension || '').toLowerCase();
  if (RECOLOR_UNSUPPORTED_EXTENSIONS.has(ext)) {
    throw new Error(`La imagen está en formato ${ext.toUpperCase()} (formato heredado de Office) y no puedo recolorearla directamente. Conviértela a PNG o JPG e inténtalo de nuevo.`);
  }
  const sharp = getSharp();
  if (!sharp) {
    throw new Error('La edición de imágenes no está disponible en este despliegue (falta el módulo sharp).');
  }
  const rgb = hexToRgb(color);
  try {
    let base = sharp(bytes);
    if (ext === 'png' || ext === 'webp' || ext === 'gif') base = base.ensureAlpha();
    const grey = await base.greyscale().png().toBuffer();
    return await encoderForExtension(sharp(grey).tint(rgb), ext).toBuffer();
  } catch (err) {
    throw new Error(`No pude procesar la imagen (${ext.toUpperCase()}): ${err?.message || 'formato no soportado'}.`);
  }
}

async function recolorDocxImage({ buffer, imageIndex, color } = {}) {
  const archive = readDocxPictures(buffer);
  const target = pickImage(archive.state.images, imageIndex);
  const bytes = archive.zip.file(target.partName).asNodeBuffer();
  const recolored = await recolorImageBytes({ bytes, extension: target.extension, color });
  const result = writePicture(archive, target, recolored, target.extension);
  return { ...result, newPartName: result.partName, scope: target.scope };
}

function nextMediaPartName(zip, extension) {
  let max = 0;
  for (const name of Object.keys(zip.files)) {
    const match = name.match(/^word\/media\/image(\d+)\./);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `word/media/image${max + 1}.${extension}`;
}

function ensureDefaultContentType(zip, extension, mime) {
  const file = zip.file('[Content_Types].xml');
  if (!file) throw new Error('DOCX inválido: falta [Content_Types].xml.');
  let xml = file.asText();
  if (new RegExp(`<Default[^>]*Extension="${escapeRegExp(extension)}"`, 'i').test(xml)) return;
  xml = xml.replace('</Types>', `<Default Extension="${extension}" ContentType="${mime}"/></Types>`);
  zip.file('[Content_Types].xml', xml);
}

function retargetRelationship(zip, relsPath, relId, newTarget) {
  const file = zip.file(relsPath);
  if (!file) throw new Error(`DOCX inválido: falta ${relsPath}.`);
  const xml = file.asText();
  const elementRe = new RegExp(`<Relationship\\b[^>]*\\bId="${escapeRegExp(relId)}"[^>]*/?>`);
  const element = xml.match(elementRe)?.[0];
  if (!element) throw new Error(`No encontré la relación ${relId} en ${relsPath}.`);
  const patched = element.replace(/\bTarget="[^"]*"/, `Target="${newTarget}"`);
  zip.file(relsPath, xml.replace(element, patched));
}

// Keep the synchronous API and preserve the original part for a unique
// same-format replacement. Repeated drawings fork their own relationship.
function replaceDocxImage({ buffer, imageIndex, replacementBytes, replacementMime } = {}) {
  if (!Buffer.isBuffer(replacementBytes) || !replacementBytes.length || replacementBytes.length > MAX_MEDIA_PART_BYTES) {
    throw new Error('Necesito una imagen nueva válida dentro del límite de edición.');
  }
  const replacementExt = MIME_TO_EXTENSION[String(replacementMime || '').toLowerCase().split(';')[0].trim()];
  if (!replacementExt) {
    throw new Error('El formato de la imagen nueva no es compatible. Adjunta un PNG, JPG, WebP o GIF.');
  }
  checkBitmapSignature(replacementBytes, replacementExt);
  const archive = readDocxPictures(buffer);
  const target = pickImage(archive.state.images, imageIndex);
  const result = writePicture(archive, target, replacementBytes, replacementExt);
  return { ...result, partName: target.partName, newPartName: result.partName, scope: target.scope };
}

module.exports = {
  imageFormat,
  validateDocxReplacement,
  listDocxImages,
  recolorDocxImage,
  recolorImageBytes,
  replaceDocxImage,
  INTERNAL: {
    collectBlipOrder,
    ensureDefaultContentType,
    getSharp,
    hexToRgb,
    nextMediaPartName,
    parseRelationships,
    resolveRelTargetPartName,
    retargetRelationship,
  },
};
