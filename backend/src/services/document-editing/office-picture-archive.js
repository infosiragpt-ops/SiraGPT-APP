'use strict';

const { swapPicture, verifyPictures } = require('./office-picture-parts');

let xmlTools;
function readPictures(buffer, pictureIndex) {
  const { assertBoundedOfficePackage } = require('./edit-output-proof');
  const zip = assertBoundedOfficePackage(buffer);
  if (!xmlTools) {
    const { window } = new (require('jsdom').JSDOM)('');
    xmlTools = { parser: new window.DOMParser(), serializer: new window.XMLSerializer() };
  }
  const docs = new Map();
  let xmlBytes = 0;
  const xml = (name) => {
    if (!docs.has(name)) {
      const bytes = zip.file(name)?.asNodeBuffer();
      if (!bytes || bytes.length > 6 * 1024 * 1024 || (xmlBytes += bytes.length) > 20 * 1024 * 1024) {
        throw new Error('El tamaño o la estructura del documento no es compatible.');
      }
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(text)) throw new Error('XML no compatible.');
      const doc = xmlTools.parser.parseFromString(text, 'application/xml');
      if (doc.getElementsByTagName('parsererror').length) throw new Error('XML del documento no válido.');
      docs.set(name, doc);
    }
    return docs.get(name);
  };
  const state = pictureIndex(Object.keys(zip.files), xml);
  return { zip, xml, state, pictureIndex };
}

function listPictures({ zip, state }) {
  const loaded = new Map();
  return state.images.map(({ blip, link, ...image }) => {
    if (!loaded.has(image.partName)) loaded.set(image.partName, zip.file(image.partName).asNodeBuffer());
    return { ...image, bytes: loaded.get(image.partName) };
  });
}

function writePicture({ zip, xml, state, pictureIndex }, pic, replacementBytes, ext) {
  const original = zip.file(pic.partName).asNodeBuffer();
  const { partName, changed, removed } = swapPicture(state, pic, ext);
  zip.file(partName, replacementBytes);
  if (removed) zip.remove(removed);
  for (const name of changed) zip.file(name, xmlTools.serializer.serializeToString(xml(name)));
  const output = zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
  const proof = readPictures(output, pictureIndex);
  verifyPictures(state, proof.state, pic.index, partName);
  if (!proof.zip.file(partName).asNodeBuffer().equals(replacementBytes) ||
      (partName !== pic.partName && !removed && !proof.zip.file(pic.partName).asNodeBuffer().equals(original))) {
    throw new Error('No se pudo verificar la imagen editada.');
  }
  return {
    buffer: output, partName, retargeted: partName !== pic.partName,
    relId: proof.state.images[pic.index].relId,
  };
}

module.exports = { readPictures, listPictures, writePicture };
