'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { mockWorkerTransport, makeLegacyFixtures } = require('./helpers/synthetic-legacy-office');
const { createLegacyConverter, ConversionError, legacyMimeForExtension } = require('../src/services/legacy-format-converter');

test('Office binaries go through the exact task in a mock transport with real local LibreOffice',
  { skip: process.env.SIRA_TEST_LIBREOFFICE !== '1', timeout: 240000 }, async t => {
    const source = await makeLegacyFixtures();
    const events = [];
    const sandbox = require('../src/services/doc-agent/sandbox');
    const open = mockWorkerTransport(source, events);
    t.mock.method(sandbox, 'createSandbox', open);
    const convert = createLegacyConverter({ open });
    const path = require('node:path');
    const root = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'sira-legacy-qa-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const prevDir = process.env.UPLOAD_DIR;
    process.env.UPLOAD_DIR = root;
    t.after(() => {
      if (prevDir === undefined) delete process.env.UPLOAD_DIR;
      else process.env.UPLOAD_DIR = prevDir;
    });
    const renderer = require('../src/services/documentRenderer');
    const processor = require('../src/services/fileProcessor');
    const run = require('node:util').promisify(require('node:child_process').execFile);
    const parts = { doc: 'word/document.xml', xls: 'xl/workbook.xml', ppt: 'ppt/presentation.xml' };
    for (const [type, data] of Object.entries(source)) {
      const originalname = 'Documento.' + type.toUpperCase();
      const filePath = path.join(root, 'original' + type);
      await fs.writeFile(filePath, data);
      const entry = { originalname, path: filePath, mimetype: legacyMimeForExtension(type), size: data.length };
      const [read, copy] = await Promise.all([
        processor.processFile(entry), convert(data, type),
      ]);
      assert.equal(read.success, true);
      if (type === 'doc') assert.equal(read.extractedText, 'Río azul\nRío azul');
      if (type === 'xls') {
        assert.match(read.extractedText, /Sheet: Llegadas.*Diego\t0.*Sheet: Salidas.*Tarde\t17/s);
        assert.doesNotMatch(read.extractedText, /Reservado|FUERA_DEL_RESUMEN/);
      }
      if (type === 'ppt') assert.equal(read.extractedText, '[Slide 1]\nSol\n[Slide 2]\nLuna');
      assert.ok(new (require('pizzip'))(copy).file(parts[type]));
      const input = { id: 'upload-' + type, path: filePath, originalName: originalname, mimeType: entry.mimetype };
      const first = await Promise.all([renderer.renderToPdf(input), renderer.renderToPdf(input)]);
      assert.equal(first[0].pdfPath, first[1].pdfPath);
      assert.equal((await renderer.renderToPdf(input)).engine, 'cache');
      assert.equal(events.filter(e => e.input === type && e.output === 'source.pdf').length, 1);
      const { stdout } = await run('pdftotext', ['-layout', first[0].pdfPath, '-'], { timeout: 10000 });
      assert.match(stdout, { doc: /Río azul[\s\S]*Río azul/, ppt: /Sol[\s\S]*Luna/, xls: /Lucía[\s\S]*Tarde/ }[type]);
      assert.doesNotMatch(stdout, /FUERA_DEL_RESUMEN/);
      assert.deepEqual(await fs.readFile(filePath), data);
    }
    assert.equal(events.length, 9);
    assert.equal(new Set(events.map(e => e.name)).size, 9);
    for (const event of events) {
      assert.equal(event.dropped, true);
      await assert.rejects(fs.stat(event.name), { code: 'ENOENT' });
    }
  });

const ole = Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(504)]);
const zip = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.alloc(40)]);
const digest = bytes => require('node:crypto').createHash('sha256').update(bytes).digest('hex');
const receipt = (ext, mode, body, input = ole) =>
  ['office-v1', ext, mode, digest(input), body.length, digest(body)].join(' ');
function fake(overrides = {}) {
  const calls = [];
  const worker = {
    driver: 'remote', persistent: false, persistKey: null,
    async putFile(name) { calls.push(name); },
    async exec(command) {
      calls.push(command);
      const [ext, mode] = command.split(' ').slice(-2);
      return { exitCode: 0, stdout: receipt(ext, mode, zip) };
    },
    async readFile(name) { calls.push(name); return zip; },
    async destroy() { calls.push('destroy'); },
    ...overrides,
  };
  return { worker, calls, open: async () => worker };
}

test('validates fixed commands and bytes before any work, and keeps uploads out of local workspaces', async () => {
  const w = fake();
  const convert = createLegacyConverter(w);
  for (const ext of [null, 1, [], '__proto__', '../doc', 'txt', 'docx', 'doc ', '.doc', 'doc\n']) {
    await assert.rejects(convert(ole, ext), { status: 415 });
  }
  await assert.rejects(convert(ole, 'doc', { purpose: 'anything' }), { status: 415 });
  await assert.rejects(convert(Buffer.alloc(512), 'doc'), { status: 422 });
  await assert.rejects(convert(ole.subarray(0, 8), 'xls'), { status: 422 });
  assert.deepEqual(w.calls, []);
  for (const changes of [{ driver: 'local' }, { driver: 'other' }, { persistent: true }, { persistKey: 'old' }]) {
    const rejected = fake(changes);
    await assert.rejects(createLegacyConverter(rejected)(ole, 'doc'), { status: 503 });
    assert.deepEqual(rejected.calls, ['destroy']);
  }
  assert.equal(await convert(ole, 'PPT'), zip);
  assert.deepEqual(w.calls, ['convert.py', 'source.ppt', 'python3 -I -B convert.py ppt copy', 'source.pptx', 'destroy']);
});

test('does not accept an empty file, error page, stale output, partial output or ZIP as text', async () => {
  for (const [purpose, value] of [['copy', Buffer.alloc(0)], ['copy', Buffer.alloc(500)], ['text', zip], ['preview', zip], ['preview', Buffer.from('%PDF-1.4')],
    ['text', Buffer.of(0)], ['text', Buffer.from([254])], ['text', Buffer.alloc(2_000_001)]]) {
    const w = fake({ readFile: async () => value, exec: async () => ({ exitCode: 0, stdout: receipt('xls', purpose, value) }) });
    await assert.rejects(createLegacyConverter(w)(ole, 'xls', { purpose }), ConversionError);
    assert.equal(w.calls.at(-1), 'destroy');
  }
  for (const [result, status] of [[{ exitCode: 65 }, 422], [{ timedOut: true }, 504],
    [{ exitCode: 0, overflowed: true }, 503], [{ exitCode: 1, stderr: '/private/fixture' }, 503]]) {
    const w = fake({ exec: async () => result });
    await assert.rejects(createLegacyConverter(w)(ole, 'doc'), { status, message: 'Office conversion unavailable' });
    assert.deepEqual(w.calls, ['convert.py', 'source.doc', 'destroy']);
  }
});

test('a changed document, wrong command, shortened or substituted result cannot satisfy a receipt', async () => {
  for (const stdout of ['', receipt('doc', 'copy', zip, Buffer.alloc(512)), receipt('xls', 'copy', zip),
    receipt('doc', 'text', zip), receipt('doc', 'copy', zip.subarray(1)), receipt('doc', 'copy', Buffer.alloc(zip.length))]) {
    const w = fake({ exec: async () => ({ exitCode: 0, stdout }) });
    await assert.rejects(createLegacyConverter(w)(ole, 'doc'), { status: 503 });
    assert.equal(w.calls.at(-1), 'destroy');
  }
});

test('obeys caller cancellation during an uncooperative command and releases late acquisitions', { timeout: 4000 }, async () => {
  const ctrl = new AbortController();
  const started = Promise.withResolvers();
  const wait = Promise.withResolvers();
  const w = fake({ exec: () => { started.resolve(); return wait.promise; } });
  const outcome = createLegacyConverter(w)(ole, 'ppt', { signal: ctrl.signal });
  await started.promise;
  ctrl.abort();
  await assert.rejects(outcome, { status: 499 });
  wait.resolve({ exitCode: 0 });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(w.calls, ['convert.py', 'source.ppt', 'destroy']);
  const late = fake();
  const obtain = Promise.withResolvers();
  const timer = setTimeout(() => obtain.resolve(late.worker), 100);
  try {
    await assert.rejects(createLegacyConverter({ open: () => obtain.promise, timeoutMs: 10 })(ole, 'xls'), { status: 504 });
    obtain.resolve(late.worker);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(late.calls, ['destroy']);
  } finally { clearTimeout(timer); }
});
