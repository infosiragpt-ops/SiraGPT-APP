'use strict';

const { XMLParser } = require('fast-xml-parser');
const { analyzeRequestTokens } = require('../agents/request-token-intelligence');
const { detectTemplateIntent } = require('../document-template-intent');
const { assertBoundedOfficePackage } = require('../document-editing/edit-output-proof');
const { isReadOnlyDocumentReview } = require('../document-editing/review-intent');
const { fileConversionTarget } = require('./conversion-intent');
const { requestedCreateFormat } = require('./create-intent');

const OFFICE = new Map([
  ['docx', ['word/document.xml', 'wordprocessingml.document', 'document']],
  ['xlsx', ['xl/workbook.xml', 'spreadsheetml.sheet', 'workbook']],
  ['pptx', ['ppt/presentation.xml', 'presentationml.presentation', 'presentation']],
]);

function readOfficeXml(entry) {
  const xml = new TextDecoder('utf-8', { fatal: true }).decode(entry.asNodeBuffer());
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('Invalid Office XML');
  return xml;
}

function matchesMainPart(entry, family, rootName) {
  // Validate the complete document, but materialize only its root attributes.
  // Parsing the full tree again would be costly on a large Word document.
  const parser = new XMLParser({
    ignoreAttributes: false, ignoreDeclaration: true, ignorePiTags: true,
    processEntities: false, parseTagValue: false, preserveOrder: true, stopNodes: ['*'],
  });
  const roots = parser.parse(readOfficeXml(entry), true);
  if (roots.length !== 1) return false;
  const root = roots[0];
  const tag = Object.keys(root).find(key => key !== ':@');
  const [local, prefix] = tag.split(':').reverse();
  if (local !== rootName) return false;
  const namespace = root[':@']?.[prefix ? '@_xmlns:' + prefix : '@_xmlns'];
  const vocabulary = family.split('.')[0];
  return namespace === 'http://schemas.openxmlformats.org/' + vocabulary + '/2006/main'
    || namespace === 'http://purl.oclc.org/ooxml/' + vocabulary + '/main';
}

// A valid ZIP with [Content_Types].xml can still be an Excel workbook
// renamed to .docx. Check the main part and its declared type on the bytes
// actually selected for persistence, including outputs from fast paths.
function matchesOfficeFormat(buffer, format) {
  const [part, family, rootName] = OFFICE.get(format);
  try {
    const zip = assertBoundedOfficePackage(buffer);
    if (!matchesMainPart(zip.file(part), family, rootName)) return false;
    const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, processEntities: false });
    const types = parser.parse(readOfficeXml(zip.file('[Content_Types].xml')), true).Types;
    return [types.Override].flat().some(item => item?.['@_PartName'] === '/' + part
      && item['@_ContentType'] === 'application/vnd.openxmlformats-officedocument.' + family + '.main+xml');
  } catch (_) {
    return false;
  }
}

function outputFormat(output) {
  return String(output.name || '').match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
}

// Only the original turn describes the user's deliverables. A specialist's
// instructions, research notes and attachment names are not output requests.
function selectOfficeDelivery({ instruction, sourceFiles = [], outputs, nodes, editFormat, createFormat }) {
  const rawUserRequest = String(instruction || '');
  const analysis = analyzeRequestTokens({ rawUserRequest });
  if (isReadOnlyDocumentReview(rawUserRequest) || analysis.context.has_text_only_directive) {
    return { outputs: [], error: 'La solicitud era de solo lectura o texto. No adjunté archivos.' };
  }
  const conversion = fileConversionTarget(rawUserRequest);
  const wanted = new Set(analysis.requested_formats.map(f => f.extension.slice(1)));
  // «una carta de PRESENTACIÓN en word»: the word names no deck.
  const named = requestedCreateFormat(rawUserRequest);
  if (named && named !== 'pptx' && !/\b(?:pptx?|power\s*point|diapositivas?|slides?)\b/i.test(rawUserRequest)) wanted.delete('pptx');
  if (!wanted.size && conversion) wanted.add(conversion);
  const template = detectTemplateIntent({
    prompt: rawUserRequest,
    fileNames: sourceFiles.filter(f => !f.isPriorArtifact).map(f => f.name),
    priorArtifactNames: sourceFiles.filter(f => f.isPriorArtifact).map(f => f.name),
  });
  if (!wanted.size) {
    // For an edit ("corrige datos.xlsx") the filename identifies the source.
    // Its format is inherited unless the user explicitly rejected it.
    const inherited = template.outputFormat || editFormat;
    const fallback = inherited || createFormat;
    const rejected = analysis.excluded_formats.some(f => f.extension === '.' + fallback
      && (!inherited || f.reason !== 'input_document'));
    if (fallback && !rejected) wanted.add(fallback);
  }
  // A generic report can legitimately be Markdown. The SAV/Excel contract
  // and other non-Office requests have their own validation paths.
  if (![...wanted].some(format => OFFICE.has(format))) return { outputs };

  const producers = new Map();
  for (const node of nodes || []) {
    if (node.role === 'verifier') continue;
    for (const name of node.outputNames || []) producers.set(name, node.role);
  }
  const selected = outputs.filter(output => {
    const format = outputFormat(output);
    if (!wanted.has(format) || output.validation?.passed === false) return false;
    if (!OFFICE.has(format)) return true;
    if (producers.get(output.name) === 'researcher') return false;
    if (sourceFiles.some(source => source.buffer?.equals?.(output.buffer))) return false;
    return matchesOfficeFormat(output.buffer, format);
  });
  const available = new Set(selected.map(outputFormat));
  const missing = [...wanted].filter(format => !available.has(format));
  if (missing.length) {
    const list = missing.map(format => '.' + format).join(', ');
    return { outputs: [], error: 'No pude confirmar la entrega en ' + list + '. No adjunté archivos incompletos.' };
  }
  return { outputs: selected, filtered: selected.length !== outputs.length };
}

module.exports = { selectOfficeDelivery };
