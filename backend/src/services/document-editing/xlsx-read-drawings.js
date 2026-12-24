'use strict';

// ExcelJS matches literal xdr:wsDr / xdr:oneCellAnchor names. openpyxl
// can use the same namespace as a default. Adapt a *reader-only* package,
// never the bytes used for editing, validation hashes or delivery.
const XDR = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
const XMLNS = 'http://www.w3.org/2000/xmlns/';
const MAIN = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006/relationships';
const LINKS = /^xl\/(?:worksheets|drawings)\/_rels\/[^/]+\.xml\.rels$/;
const path = require('node:path').posix;
const DRAWINGS = /^xl\/drawings\/[^/]+\.xml$/;
let tools;

function invalidDrawing() {
  const error = new Error('No pude validar el dibujo o sus referencias en el libro. No se guardó ninguna copia.');
  error.code = 'XLSX_DRAWING_UNSAFE';
  return error;
}

function readPart(bytes, ns, name) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(text)) throw invalidDrawing();
  let count = 0;
  for (const _ of text.matchAll(/<[^/!?]/g)) if (++count > 50000) throw invalidDrawing();
  if (!tools) {
    const { window } = new (require('jsdom').JSDOM)('');
    tools = { parser: new window.DOMParser(), serializer: new window.XMLSerializer() };
  }
  const doc = tools.parser.parseFromString(text, 'application/xml');
  const root = doc.documentElement;
  if (root.namespaceURI !== ns || root.localName !== name || doc.getElementsByTagName('parsererror').length) throw invalidDrawing();
  return doc;
}

// ExcelJS can silently discard an unresolved image or accept a truncated
// relationships document. Check links in their own part's scope, including
// both absolute OPC targets and ../media or ../drawings relative paths.
function drawingLinks(zip, entry, bytes) {
  const doc = readPart(bytes, PACKAGE, 'Relationships');
  const images = new Set(); const ids = new Set();
  for (const node of doc.documentElement.children) {
    if (node.namespaceURI !== PACKAGE || node.localName !== 'Relationship') throw invalidDrawing();
    const id = node.getAttribute('Id');
    if (!id || ids.has(id)) throw invalidDrawing();
    ids.add(id);
    const type = node.getAttribute('Type');
    if (type !== REL + '/drawing' && type !== REL + '/image') continue;
    if (type === REL + '/image' && node.getAttribute('TargetMode') === 'External') continue;
    const target = node.getAttribute('Target');
    if (!target || (node.getAttribute('TargetMode') || 'Internal') !== 'Internal') throw invalidDrawing();
    const owner = path.dirname(path.dirname(entry.name));
    const part = target.startsWith('/') ? target.slice(1) : path.join(owner, target);
    if (!zip.file(part)) throw invalidDrawing();
    if (type === REL + '/image') images.add(id);
  }
  return images;
}

function normalizeDrawing(bytes, images) {
  const doc = readPart(bytes, XDR, 'wsDr');
  const root = doc.documentElement;
  for (const blip of doc.getElementsByTagNameNS(MAIN, 'blip')) {
    const id = blip.getAttributeNS(REL, 'embed');
    if (id !== null && !images?.has(id)) throw invalidDrawing();
  }
  const nodes = Array.from(doc.getElementsByTagNameNS(XDR, '*'));
  if (nodes.every(node => node.prefix === 'xdr')) return null;

  // Preserve nested DrawingML, relationship attributes, text and children.
  // Never apply blind tag replacements to other namespaces or XML strings.
  for (const node of nodes.reverse()) {
    const binding = node.lookupNamespaceURI('xdr');
    if (binding && binding !== XDR) throw invalidDrawing();
    const replacement = doc.createElementNS(XDR, 'xdr:' + node.localName);
    for (const attr of node.attributes) {
      if (attr.name === 'xmlns' && attr.value === XDR) continue;
      replacement.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
    }
    if (node === root) replacement.setAttributeNS(XMLNS, 'xmlns:xdr', XDR);
    while (node.firstChild) replacement.appendChild(node.firstChild);
    node.parentNode.replaceChild(replacement, node);
  }
  return tools.serializer.serializeToString(doc);
}

async function loadWithDrawings(workbook, buffer) {
  const { assertBoundedOfficePackage } = require('./edit-output-proof');
  const zip = assertBoundedOfficePackage(buffer);
  try {
    let total = 0; let changed = false;
    function read(entry) {
      const bytes = entry.asNodeBuffer();
      if (bytes.length > 6 * 1024 * 1024 || (total += bytes.length) > 20 * 1024 * 1024) throw invalidDrawing();
      return bytes;
    }
    const drawings = zip.file(DRAWINGS);
    const links = new Map();
    if (drawings.length) {
      for (const entry of zip.file(LINKS)) links.set(entry.name, drawingLinks(zip, entry, read(entry)));
    }
    for (const entry of drawings) {
      const rels = 'xl/drawings/_rels/' + path.basename(entry.name) + '.rels';
      const normalized = normalizeDrawing(read(entry), links.get(rels));
      if (normalized !== null) {
        zip.file(entry.name, normalized);
        changed = true;
      }
    }
    await workbook.xlsx.load(changed ? zip.generate({ type: 'nodebuffer' }) : buffer);
  } catch {
    throw invalidDrawing();
  }
}

module.exports = { loadWithDrawings };
