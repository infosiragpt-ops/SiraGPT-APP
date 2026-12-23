'use strict';

const { test, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const PDFDocument = require('pdfkit');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-input-fixture-'));
const filename = path.join(root, 'prueba.pdf');
const body = ['Equipo Nimbo 372', 'Margen anual 0,42'];
let bytes;
before(async () => {
  const doc = new PDFDocument();
  const chunks = [];
  const done = once(doc, 'end');
  doc.on('data', data => chunks.push(data));
  doc.text(body[0]);
  doc.addPage().text(body[1]);
  doc.end();
  await done;
  bytes = Buffer.concat(chunks);
  fs.writeFileSync(filename, bytes);
});
after(() => fs.rmSync(root, { force: true, recursive: true }));

function check(text) {
  for (const line of body) assert.ok(text.includes(line), line);
}

test('Coding reads a two-page document from an offset Buffer without consuming adjacent bytes', async () => {
  const { extractPdfText } = require('../src/services/codex/workspace-media');
  const backing = Buffer.allocUnsafeSlow(bytes.length + 179);
  for (const offset of [1, 13, 59, 126, 177]) {
    backing.fill(42);
    bytes.copy(backing, offset);
    const data = backing.subarray(offset, offset + bytes.length);
    const result = await extractPdfText(data);
    assert.equal(result.pages, 2);
    check(result.text);
    assert.deepEqual(data, bytes);
    await extractPdfText(data, { pdfParseImpl: async input => {
      assert.ok(!Buffer.isBuffer(input));
      assert.ok(input instanceof Uint8Array);
      assert.equal(input.byteOffset, 0);
      assert.equal(input.buffer.byteLength, bytes.length);
      return { numpages: 2, text: body.join('\n') };
    } });
  }
});

test('orchestration native parser reads the complete PDF after external parsers are bypassed', async () => {
  const { createDocumentParserDispatch } = require('../src/orchestration/document-parser-dispatch');
  const parser = createDocumentParserDispatch({ env: {} });
  for (let i = 0; i < 4; i++) check(await parser.parseNative(filename, { name: 'prueba.pdf' }));
});

test('document and Marker fallbacks use the actual small PDF when optional engines are unavailable', async t => {
  const oldMarker = process.env.MARKER_PYTHON_PATH;
  const oldOutput = process.env.MARKER_OUTPUT_DIR;
  process.env.MARKER_PYTHON_PATH = path.join(root, 'missing-marker');
  process.env.MARKER_OUTPUT_DIR = path.join(root, 'tmp');
  const marker = require('../src/services/document-parsers/marker');
  if (oldMarker === undefined) delete process.env.MARKER_PYTHON_PATH;
  else process.env.MARKER_PYTHON_PATH = oldMarker;
  if (oldOutput === undefined) delete process.env.MARKER_OUTPUT_DIR;
  else process.env.MARKER_OUTPUT_DIR = oldOutput;
  const fallback = await marker.parsePdfWithMarkerFallback(filename);
  assert.equal(fallback.parser, 'pdf-parse');
  assert.equal(fallback.metadata.pages, 2);
  check(fallback.text);
  const { parseDocument } = require('../src/services/document-parsers');
  const unavailable = async () => { throw new Error('Optional parser disabled in the fixture'); };
  t.mock.method(marker, 'parseWithMarker', unavailable);
  t.mock.method(require('../src/services/document-parsers/docling'), 'parseWithDocling', unavailable);
  t.mock.method(require('../src/services/document-parsers/markitdown'), 'parseWithMarkitdown', unavailable);
  const parsed = await parseDocument(filename, 'application/pdf');
  assert.equal(parsed.parser, 'pdf-parse');
  assert.equal(parsed.metadata.pages, 2);
  check(parsed.text);
});
