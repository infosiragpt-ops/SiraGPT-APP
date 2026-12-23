'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const PizZip = require('pizzip');
const { parseSlideText } = require('../src/services/document-editing/slide-text-intent');
const { editSlideNotes } = require('../src/services/document-editing/slide-notes');
const { wordHttpApp, frames } = require('./helpers/word-http-app');

const append = 'Añade «Dar un ejemplo <A> & cerrar.» a las notas del presentador de la diapositiva 3.';
const replace = 'En la tercera diapositiva, reemplaza las notas del orador por «Pedir ejemplos».';
const extra = 'Dar un ejemplo <A> & cerrar.';
const mime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const note = 'ppt/notesSlides/notesSlide2.xml';
const slide = 'ppt/slides/slide2.xml';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const available = spawnSync('python3', ['-I', '-B', '-c', 'import collections.abc,pptx']).status === 0;
if (process.env.CI) assert.ok(available, 'PPTX speaker notes tests require python-pptx');

function python(code, arg, input) {
  const result = spawnSync('python3', ['-I', '-B', '-c', code, arg], { input, timeout: 30000 });
  assert.equal(result.status, 0, result.stderr?.toString());
  return result.stdout;
}

// Slide 3 is slide2.xml. New notes may have any unused part number.
function fixture(mode = 'normal') {
  return python(`import collections.abc
import io, sys
from pptx import Presentation
from pptx.util import Inches
d = Presentation()
mode = sys.argv[1]
for i in (1,2,3):
    s = d.slides.add_slide(d.slide_layouts[6])
    s.shapes.add_textbox(Inches(1),Inches(1),Inches(6),Inches(1)).text = 'Diapositiva ' + str(i)
    if mode == 'missing' or (mode == 'existing' and i == 2):
        continue
    f = s.notes_slide.notes_text_frame
    f.text = 'Nota ' + str(i) + ': Lima / Lima.'
    if i == 2:
        if mode == 'blank': f.text = '   '
        elif mode == 'empty': f.text = ''
        elif mode == 'multi': f.text = 'Primero\\nSegundo'
        if mode in ('normal', 'multi'):
            f.paragraphs[0].runs[0].font.bold = True
order = d.slides._sldIdLst
order.append(order[1])
d.save(sys.stdout.buffer)`, mode);
}

function read(bytes, expected, mode = 'normal') {
  python(`import collections.abc, io, json, sys
from pptx import Presentation
from pptx.opc.constants import RELATIONSHIP_TYPE as RT
d = Presentation(io.BytesIO(sys.stdin.buffer.read()))
expected, mode = json.loads(sys.argv[1])
assert len(d.slides)==3
for n,s in zip((1,3,2),d.slides):
    assert [sh.text for sh in s.shapes]==['Diapositiva '+str(n)]
    if mode == 'missing' and n != 2:
        assert not s.has_notes_slide
        continue
    assert s.has_notes_slide
    notes = s.notes_slide
    assert notes.part.part_related_by(RT.SLIDE) is s.part
    assert notes.part.part_related_by(RT.NOTES_MASTER) is d.notes_master.part
    f = notes.notes_text_frame
    assert f.text==(expected if n==2 else 'Nota '+str(n)+': Lima / Lima.'), f.text
    if n==2 and mode in ('normal','multi'):
        assert f.paragraphs[0].runs[0].font.bold`, JSON.stringify([expected, mode]), bytes);
}

function alter(input, name, before, after) {
  const zip = new PizZip(input);
  const xml = zip.file(name).asText();
  const next = xml.replace(before, after);
  assert.notEqual(next, xml, 'fixture not changed');
  zip.file(name, next);
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

test('one quoted speaker instruction, never a question, preservation suffix or partial selection', () => {
  const wanted = { kind: 'notes', slide: 3, append: false, text: 'Pedir ejemplos' };
  for (const line of [replace, 'Cambia las notas de la diapositiva 3 por «Pedir ejemplos».',
    'Replace the speaker notes on slide 3 with “Pedir ejemplos”.']) {
    assert.deepEqual(parseSlideText(line), wanted, line);
  }
  for (const line of ['Añade «Pedir ejemplos» a las notas del presentador de la diapositiva 3.',
    'En la lámina 3, añade a las notas del orador «Pedir ejemplos».',
    'Agrega a las notas del presentador de la diapositiva 3 el texto «Pedir ejemplos».',
    'Append “Pedir ejemplos” to the speaker notes on slide 3.']) {
    assert.deepEqual(parseSlideText(line), { ...wanted, append: true }, line);
  }
  assert.deepEqual(parseSlideText(replace.replace('Pedir ejemplos', 'Diapositiva 2: ¿Qué sigue?')),
    { ...wanted, text: 'Diapositiva 2: ¿Qué sigue?' });
  assert.equal(parseSlideText('En la diapositiva 3 cambia «Lima» por «Cusco». Conserva las notas.').needle, 'Lima');
  for (const line of ['Crea notas para todas las diapositivas.', 'No ' + append, 'Ella dijo: ' + append,
    '¿Cómo añado «Pedir ejemplos» a las notas de la diapositiva 3?', 'La tercera.', 'Edita el título de la diapositiva 3 a «Ventas».']) {
    assert.equal(parseSlideText(line), null, line);
  }
  for (const line of [append + ' Borra el título.', append.replace('3.', '3 y 1.'), append.replace('3.', '0.'),
    replace.replace('tercera diapositiva', 'diapositiva 3 y en la diapositiva 2'),
    replace.replace('Pedir ejemplos', ' '), replace.replace('Pedir ejemplos', 'a'.repeat(2001)),
    replace.replace('Pedir ejemplos', 'A\u0000B'), replace.replace('Pedir ejemplos', '\uE0000\uE001'),
    'En las notas del presentador de la diapositiva 3, cambia «Lima» por «Quito».',
    'En la diapositiva 3, cambia «Lima» por «Quito» solo en las notas del presentador.']) {
    assert.equal(parseSlideText(line)?.error, 'selection', line);
  }
});

test('rejects shared, protected or ambiguous notes before invoking the editor', { skip: !available }, async () => {
  const input = fixture();
  const unsafe = [
    alter(input, slide, '<p:sld ', '<p:sld show="0" '),
    alter(input, note, 'id="3"', 'id="3" hidden="1"'),
    alter(input, note, /(<p:cNvPr id="3".*?<a:spLocks) /, '$1 noTextEdit="1" '),
    alter(input, note, 'type="sldImg"', 'type="body"'),
    alter(input, 'ppt/notesMasters/notesMaster1.xml', 'name="Notes Placeholder', 'hidden="1" name="Notes Placeholder'),
    alter(input, 'ppt/notesSlides/_rels/notesSlide2.xml.rels', 'notesMaster1.xml', 'notesMaster2.xml'),
    alter(input, note, '<a:t>', '<a:hlinkClick/><a:t>'),
    alter(input, note, '<a:r>', '<a:fld/><a:r>'),
    alter(input, note, '<a:r>', '<a:br/><a:r>'),
    alter(input, 'ppt/notesSlides/_rels/notesSlide2.xml.rels', 'slides/slide2.xml', 'slides/slide1.xml'),
    alter(input, 'ppt/slides/_rels/slide1.xml.rels', 'notesSlide1.xml', 'notesSlide2.xml'),
    alter(input, 'ppt/presentation.xml', '<p:sldIdLst>', '<p:modifyVerifier/><p:sldIdLst>'),
    alter(input, note, 'Lima / Lima.', 'x'.repeat(16000)),
  ];
  const signed = new PizZip(input);
  signed.file('_xmlsignatures/sig1.xml', '<Signature/>');
  unsafe.push(signed.generate({ type: 'nodebuffer' }));
  let calls = 0;
  for (const candidate of unsafe) {
    const result = await editSlideNotes(candidate, parseSlideText(append), null, () => { calls++; });
    assert.equal(result.code, 'NEEDS_INPUT');
    assert.equal(result.buffer, undefined);
  }
  assert.equal(calls, 0);
});

// HTTP upload, edit, sandboxed Python engine, receipt and native download.
// Auth, database, provider catalogue, billing and thumbnails stay synthetic.
test('offline speaker edits preserve the deck and debit an idempotent turn once', { skip: !available, timeout: 120000 }, async t => {
  const h = await wordHttpApp();
  t.after(h.close);
  t.mock.method(require('../src/services/documentRenderer'), 'isConvertible', () => false);
  const driver = require('../src/services/doc-agent/sandbox');
  const create = driver.createSandbox;
  let corrupt;
  const runs = t.mock.method(driver, 'createSandbox', async options => {
    const sandbox = await create({ ...options, driver: 'local' });
    const read = sandbox.readFile;
    sandbox.readFile = async path => {
      const bytes = await read.call(sandbox, path);
      return corrupt && path === 'outputs/copy.pptx' ? corrupt(bytes) : bytes;
    };
    return sandbox;
  });
  const prisma = require('../src/config/database');
  let providers = 0;
  for (const [table, key, value] of [[prisma.aiModel, 'findFirst', null], [prisma.aiModel, 'findUnique', null],
    [prisma.adminConnection, 'findMany', []]]) {
    const original = table[key];
    table[key] = async () => { providers++; return value; };
    t.after(() => { table[key] = original; });
  }
  const input = fixture('multi');
  const id = await h.upload(input, 'Notas.pptx', mime);
  const request = (key, line = append, ids = [id], options = {}) => h.edit(line, ids, key,
    { model: 'qa-offline-model', provider: 'QA-offline-provider', ...options });
  const fetchReceipt = () => h.api('/api/chats/chat-1/document-edit/receipt', { headers: { 'Idempotency-Key': 'notes' } });
  const copy = async (done, original, mode = 'append') => {
    assert.equal(done.ok, true, done.content);
    assert.equal(done.files.length, 1);
    const file = done.files[0];
    assert.equal(file.format, 'pptx');
    assert.equal(file.validation.slide, 3);
    assert.equal(file.validation.notes, mode);
    assert.equal(file.validation.inputSha256, hash(original));
    const res = await h.api(file.downloadUrl);
    assert.equal(res.status, 200);
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.equal(file.validation.outputSha256, hash(bytes));
    return bytes;
  };
  for (const permission of ['protected', 'read']) assert.equal((await request('read', append, [id], { permission })).status, 403);
  assert.equal((await request('ambiguous', append, [id, 'gone'])).status, 409);
  assert.deepEqual(h.counts, { engine: 0, usage: 0, quota: 0 });
  const baseline = providers;
  let first;
  await t.test('one in-flight launch, receipt recovery, private steps and one appended paragraph', async () => {
    let release, entered;
    const gate = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { entered = resolve; });
    h.control.beforeEdit = async options => { entered(options); await gate; };
    const running = request('notes').then(frames);
    try {
      const options = await Promise.race([started, running.then(() => null)]);
      assert.equal(options?.llm.client, null);
      assert.equal(options.slideTarget.sources.length, 1);
      assert.equal((await fetchReceipt()).status, 202);
      assert.equal((await request('notes')).status, 409);
    } finally { h.control.beforeEdit = null; release(); }
    const events = await running;
    const done = events.at(-1);
    first = await copy(done, input);
    read(first, 'Primero\nSegundo\n' + extra, 'multi');
    const a = new PizZip(input), b = new PizZip(first);
    for (const key of Object.keys(a.files)) if (key !== note && !a.files[key].dir) {
      assert.deepEqual(a.file(key).asNodeBuffer(), b.file(key).asNodeBuffer(), key);
    }
    assert.deepEqual(events.filter(e => e.step === 'tool_result' && e.ok).map(e => e.tool), ['open', 'set_slide_notes', 'verify_package']);
    const trace = JSON.stringify(h.db.rows[1].agentMetadata.activityTrace);
    assert.match(trace, /Actualizando las notas del presentador/);
    assert.doesNotMatch(trace, /Dar un ejemplo|Primero|Segundo|Notas.pptx/);
    const receipt = await fetchReceipt();
    assert.equal(receipt.status, 200);
    assert.deepEqual((await receipt.json()).files, done.files);
    const replay = (await frames(await request('notes'))).at(-1);
    assert.equal(replay.replayed, true);
    assert.equal(replay.assistantMessageId, done.assistantMessageId);
    assert.equal((await request('notes', replace)).status, 409);
    assert.deepEqual(h.counts, { engine: 1, usage: 1, quota: 1 });
    assert.equal(runs.mock.callCount(), 1);
  });
  await t.test('an independent retry cannot duplicate the last speaker paragraph', async () => {
    const events = await frames(await request('fresh-key'));
    const done = events.at(-1);
    assert.equal(done.code, 'NO_CHANGES_NEEDED');
    assert.deepEqual(done.files, []);
    assert.equal(events.some(e => e.tool === 'set_slide_notes'), false);
    assert.equal(runs.mock.callCount(), 1);
    // NO_CHANGES_NEEDED on a new turn is metered per the document-edit
    // contract. Replaying that key uses the original receipt without another debit.
    assert.deepEqual(h.counts, { engine: 2, usage: 2, quota: 2 });
    const replay = (await frames(await request('fresh-key'))).at(-1);
    assert.equal(replay.replayed, true);
    assert.equal(replay.assistantMessageId, done.assistantMessageId);
    assert.deepEqual(h.counts, { engine: 2, usage: 2, quota: 2 });
    read(first, 'Primero\nSegundo\n' + extra, 'multi');
  });
  await t.test('replace the entire body in the latest copy only, detect a real no-op', async () => {
    const next = await copy((await frames(await request('replace', replace))).at(-1), first, 'replace');
    read(next, 'Pedir ejemplos', 'multi');
    read(first, 'Primero\nSegundo\n' + extra, 'multi');
    const result = (await frames(await request('same', replace))).at(-1);
    assert.equal(result.code, 'NO_CHANGES_NEEDED');
    assert.deepEqual(result.files, []);
    const again = (await frames(await request('one-line', append.replace(extra, 'Pedir ejemplos')))).at(-1);
    assert.equal(again.code, 'NO_CHANGES_NEEDED');
    assert.deepEqual(again.files, []);
    assert.equal(runs.mock.callCount(), 2);
  });
  await t.test('an earlier paragraph or partial suffix is not an exact match at the end', async () => {
    for (const word of ['Primero', 'gundo']) {
      const events = await frames(await request('word-' + word, append.replace(extra, word), [id], { sourceVersion: 'attached' }));
      read(await copy(events.at(-1), input), 'Primero\nSegundo\n' + word, 'multi');
    }
  });
  for (const mode of ['missing', 'existing', 'empty', 'blank']) {
    await t.test('append without a leading blank line to ' + mode + ' notes', async () => {
      const source = fixture(mode);
      const file = await h.upload(source, mode + '.pptx', mime);
      const bytes = await copy((await frames(await request(mode, append, [file], { sourceVersion: 'attached' }))).at(-1), source);
      read(bytes, extra, mode);
      assert.deepEqual(fs.readFileSync(h.filesDb.files.get(file).path), source);
    });
  }
  await t.test('reject unrelated slide edits, a forged note, invalid ranges and a missing backlink', async () => {
    const usage = h.counts.usage;
    for (const [key, transform] of [
      ['slide', bytes => alter(bytes, slide, 'Diapositiva 2', 'Otra')],
      ['wrong', bytes => alter(bytes, note, 'Dar un ejemplo', 'Otro ejemplo')],
      ['backlink', bytes => alter(bytes, 'ppt/notesSlides/_rels/notesSlide2.xml.rels', 'slides/slide2.xml', 'slides/slide1.xml')],
      ['range', null], ['selection', null],
    ]) {
      corrupt = transform;
      const prompt = key === 'range' ? append.replace('3.', '4.') : transform ? append : append.replace('3.', '3 y 1.');
      const events = await frames(await request(key, prompt, [id], { sourceVersion: 'attached' }));
      const done = events.at(-1);
      assert.equal(done.code, transform ? 'NO_VALID_OUTPUT' : 'NEEDS_INPUT', key);
      assert.deepEqual(done.files, []);
      if (transform) assert.ok(events.some(e => e.tool === 'verify_package' && e.step === 'tool_result' && e.ok === false));
    }
    assert.equal(h.counts.usage, usage);
  });
  await t.test('new notes cannot replace a master relationship or change the slide order', async () => {
    const usage = h.counts.usage;
    const file = await h.upload(fixture('missing'), 'New.pptx', mime);
    for (const [key, transform] of [
      ['deck', bytes => alter(bytes, 'ppt/presentation.xml', 'id="257"', 'id="274"')],
      ['master', bytes => alter(bytes, 'ppt/notesMasters/_rels/notesMaster1.xml.rels', 'theme1.xml', 'theme9.xml')],
    ]) {
      corrupt = transform;
      const events = await frames(await request(key, append, [file], { sourceVersion: 'attached' }));
      assert.equal(events.at(-1).code, 'NO_VALID_OUTPUT', key);
      assert.deepEqual(events.at(-1).files, []);
      assert.ok(events.some(e => e.tool === 'verify_package' && e.step === 'tool_result' && e.ok === false));
    }
    assert.equal(h.counts.usage, usage);
  });
  assert.equal(providers, baseline);
  assert.deepEqual(fs.readFileSync(h.filesDb.files.get(id).path), input);
  read(input, 'Primero\nSegundo', 'multi');
});
