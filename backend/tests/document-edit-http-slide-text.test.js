'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const PizZip = require('pizzip');
const { parseSlideText } = require('../src/services/document-editing/slide-text-intent');
const { editSlide } = require('../src/services/document-editing/slide-text');
const { wordHttpApp, frames } = require('./helpers/word-http-app');

const prompt = 'En la diapositiva 3, cambia solo la segunda aparición de «Lima» por «Quito». Conserva los estilos y las notas.';
const target = { slide: 3, occurrence: 2, needle: 'Lima', replacement: 'Quito' };
const mime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const deck = 'ppt/presentation.xml';
const part = 'ppt/slides/slide2.xml';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const available = spawnSync('python3', ['-I', '-B', '-c', 'import collections.abc,pptx']).status === 0;
if (process.env.CI) assert.ok(available, 'PPTX chat tests require python-pptx');

function python(code, input) {
  const result = spawnSync('python3', ['-I', '-B', '-c', code], { input, timeout: 30000 });
  assert.equal(result.status, 0, result.stderr?.toString());
  return result.stdout;
}

function patch(bytes, name, before, after) {
  const zip = new PizZip(bytes);
  const xml = zip.file(name).asText();
  const next = xml.replace(before, after);
  assert.notEqual(next, xml, 'fixture not changed');
  zip.file(name, next);
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

// The visible third slide is slide2.xml. The second word spans two runs
// with distinct formatting. Identical words in notes must not be counted.
function presentation() {
  const bytes = python(`import collections.abc
from pptx import Presentation
from pptx.util import Inches,Pt
from pptx.dml.color import RGBColor
from io import BytesIO
import sys
p=Presentation()
for num in range(1,4):
    slide=p.slides.add_slide(p.slide_layouts[6])
    body=slide.shapes.add_textbox(Inches(1), Inches(1), Inches(7), Inches(2))
    para=body.text_frame.paragraphs[0]
    for i,fragment in enumerate(('Lima • ', 'Li', 'ma', ' y Lima.')):
        run=para.add_run()
        run.text=fragment
        run.font.bold=i==1
        run.font.italic=i==2
        run.font.size=Pt(20)
        run.font.color.rgb=RGBColor(10+i*30,40,80)
    slide.notes_slide.notes_text_frame.text=f'Nota de la página {num}: Lima / Lima.'
out=BytesIO()
p.save(out)
sys.stdout.buffer.write(out.getvalue())`);
  return patch(bytes, deck, /(<p:sldId\b[^>]*\/>)(<p:sldId\b[^>]*\/>)(<p:sldId\b[^>]*\/>)/, '$1$3$2');
}

function verifyBytes(input, output) {
  const before = new PizZip(input);
  const after = new PizZip(output);
  assert.deepEqual(Object.keys(after.files).sort(), Object.keys(before.files).sort());
  for (const name of Object.keys(before.files)) {
    if (name !== part) assert.deepEqual(after.file(name).asNodeBuffer(), before.file(name).asNodeBuffer(), name);
  }
}

function read(bytes, edited = false, followup = false) {
  python(`import collections.abc, sys
from io import BytesIO
from pptx import Presentation
p=Presentation(BytesIO(sys.stdin.buffer.read()))
assert len(p.slides)==3
for i,num in enumerate([1,3,2]):
    slide=p.slides[i]
    assert slide.notes_slide.notes_text_frame.text==f'Nota de la página {num}: Lima / Lima.'
    assert len(slide.shapes)==1
    runs=slide.shapes[0].text_frame.paragraphs[0].runs
    texts=['Lima • ','Li','ma',' y Lima.']
    if i==2 and ${edited ? 'True' : 'False'}:
        texts[1:3]=['Qui','to']
    if i==2 and ${followup ? 'True' : 'False'}:
        texts[3]=' y Puno.'
    assert [r.text for r in runs]==texts
    for j,r in enumerate(runs):
        assert r.font.bold==(j==1) and r.font.italic==(j==2)
        assert r.font.size.pt==20 and list(r.font.color.rgb)==[10+j*30,40,80]`, bytes);
}

test('only one explicit, fully scoped literal slide change is actionable', () => {
  for (const line of [prompt, prompt.replace('los estilos y las notas', 'el formato original y las notas del orador'),
    'Cambia solo el segundo «Lima» por «Quito» en la diapositiva 3.',
    'En la tercera diapositiva: reemplaza la aparición 2 de "Lima" por "Quito".',
    'Cambia «Lima» por «Quito» solo en la diapositiva 3, solo la segunda aparición.',
    'Replace the second occurrence of “Lima” with “Quito” on slide 3.']) {
    assert.deepEqual(parseSlideText(line), target, line);
  }
  assert.deepEqual(parseSlideText('En la lámina 3 cambia «Lima» por «Diapositiva 6».'),
    { ...target, replacement: 'Diapositiva 6', occurrence: null });
  for (const line of ['La segunda.', 'No ' + prompt, 'Me pidieron que cambiara el texto en la diapositiva 3.',
    '¿Cómo cambio el segundo «Lima» por «Quito» en la diapositiva 3?', 'En la diapositiva 3, pon «Lima» y «Quito» como ejemplos.',
    'En la diapositiva 3 cambia el primer título «Lima» por «Quito».',
    'En la diapositiva 3 cambia la segunda imagen de «Lima» por «Quito».',
    'Cambia «Lima» por «Quito» en todas las diapositivas.']) {
    assert.equal(parseSlideText(line), null, line);
  }
  for (const line of [prompt.replace('segunda', 'segunda y tercera'), prompt.replace('segunda aparición', 'aparición 0'),
    prompt.replace('segunda aparición', 'penúltima aparición'), prompt.replace('3,', '3 y en la diapositiva 2,'),
    prompt.replace('3,', '3 y 2,'), prompt.replace('3,', '0,'), prompt.replace('Quito', ''),
    prompt + ' Borra la primera.', prompt.replace('Quito', '\uE0001\uE001')]) {
    assert.equal(parseSlideText(line)?.error, 'selection', line);
  }
});

// Real HTTP multipart, router, reservation, OOXML, SSE and artifact transfer.
// Session, relational store and usage are in-memory doubles. No external model.
test('chat edits one occurrence on the requested slide and reuses the completed turn', { skip: !available, timeout: 60000 }, async t => {
  const h = await wordHttpApp();
  t.after(h.close);
  t.mock.method(require('../src/services/documentRenderer'), 'isConvertible', () => false);
  const prisma = require('../src/config/database');
  let providerLookups = 0;
  for (const [table, key, empty] of [[prisma.aiModel, 'findFirst', null], [prisma.aiModel, 'findUnique', null],
    [prisma.adminConnection, 'findMany', []]]) {
    const original = table[key];
    table[key] = async () => { providerLookups++; return empty; };
    t.after(() => { table[key] = original; });
  }
  const fake = { provider: 'QA-offline-provider', model: 'qa-offline-model' };
  const input = presentation();
  const id = await h.upload(input, 'Ciudades.pptx', mime);
  const other = await h.upload(input, 'Otra.pptx', mime);
  const edit = (key, line = prompt, ids = [id], extra = {}) => h.edit(line, ids, key, { ...fake, ...extra });
  const receipt = () => h.api('/api/chats/chat-1/document-edit/receipt', { headers: { 'Idempotency-Key': 'exact' } });
  const download = async done => {
    assert.equal(done.ok, true, done.content);
    assert.equal(done.files.length, 1);
    const file = done.files[0];
    assert.equal(file.format, 'pptx');
    assert.equal(file.validation.slide, 3);
    assert.equal(file.validation.occurrence, 2);
    assert.equal(file.validation.replacements, 1);
    assert.match(file.filename, /editado/i);
    const response = await h.api(file.downloadUrl);
    assert.equal(response.status, 200);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(file.validation.outputSha256, hash(bytes));
    return bytes;
  };
  read(input);
  await t.test('permission, owner and complete selection before reservation', async () => {
    for (const permission of ['protected', 'read']) {
      assert.equal((await edit('lock-' + permission, prompt, [id], { permission })).status, 403);
    }
    for (const ids of [[id, other], [id, 'gone'], ['missing']]) assert.equal((await edit('pick', prompt, ids)).status, 409);
    for (const ids of [[id, id], ['', id]]) assert.equal((await edit('bad', prompt, ids)).status, 400);
    const row = h.filesDb.files.get(id);
    h.filesDb.files.set(id, { ...row, userId: 'elsewhere' });
    try { assert.equal((await edit('owner')).status, 409); } finally { h.filesDb.files.set(id, row); }
    assert.deepEqual(h.counts, { engine: 0, quota: 0, usage: 0 });
  });

  const baseline = providerLookups;
  let copy;
  await t.test('one in-flight edit, single debit, private steps, matching receipt and download', async () => {
    let entered, release;
    const start = new Promise(resolve => { entered = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    h.control.beforeEdit = async options => { entered(options); await gate; };
    const running = edit('exact').then(frames);
    try {
      const options = await Promise.race([start, running.then(() => null)]);
      assert.equal(options?.llm.client, null);
      assert.equal(options.slideTarget.sources.length, 1);
      assert.equal((await receipt()).status, 202);
      const duplicate = await edit('exact');
      assert.equal(duplicate.status, 409);
      assert.equal((await duplicate.json()).error, 'DOCUMENT_EDIT_BUSY');
      assert.deepEqual(h.counts, { engine: 1, usage: 0, quota: 1 });
    } finally {
      h.control.beforeEdit = null;
      release();
    }
    const events = await running;
    const done = events.at(-1);
    copy = await download(done);
    verifyBytes(input, copy);
    read(copy, true);
    assert.equal(done.files[0].validation.inputSha256, hash(input));
    assert.equal(done.files[0].validation.documentEdit.sourceFileId, id);
    assert.deepEqual(events.filter(f => f.step === 'tool_result' && f.ok).map(f => f.tool), ['open', 'replace_text', 'verify_package']);
    const trace = JSON.stringify(h.db.rows[1].agentMetadata.activityTrace);
    assert.match(trace, /Reemplazando/);
    assert.match(trace, /Verificando/);
    assert.doesNotMatch(trace, /Lima|Quito|Ciudades/);
    const tail = await receipt();
    assert.equal(tail.status, 200);
    assert.deepEqual((await tail.json()).files, done.files);
    const replay = (await frames(await edit('exact'))).at(-1);
    assert.equal(replay.replayed, true);
    assert.equal(replay.assistantMessageId, done.assistantMessageId);
    assert.equal(replay.files[0].downloadUrl, done.files[0].downloadUrl);
    assert.equal((await edit('exact', prompt.replace('Quito', 'Puno'))).status, 409);
    assert.deepEqual(h.counts, { engine: 1, quota: 1, usage: 1 });
    assert.deepEqual(h.db.rows.map(r => r.role), ['USER', 'ASSISTANT']);
  });

  await t.test('a follow-up starts from the delivered copy', async () => {
    const line = 'En la diapositiva 3, cambia el último «Lima» por «Puno».';
    const done = (await frames(await edit('last', line))).at(-1);
    const next = await download(done);
    assert.equal(done.files[0].validation.inputSha256, hash(copy));
    verifyBytes(copy, next);
    read(next, true, true);
  });

  await t.test('no partial copy or guessed occurrence, even on unchanged text', async () => {
    for (const [key, line] of [
      ['ambiguous', 'En la diapositiva 3, cambia «Lima» por «Quito».'],
      ['bad-index', prompt.replace('segunda', 'cuarta').replace('Quito', 'Lima')],
      ['bad-slide', prompt.replace('3,', '4,')], ['case', prompt.replace('Lima', 'lima')],
      ['extra', prompt + ' Elimina la primera diapositiva.'], ['short', prompt.replace('Quito', 'Q')],
    ]) {
      const events = await frames(await edit(key, line, [id], { sourceVersion: 'attached' }));
      const done = events.at(-1);
      assert.equal(done.code, 'NEEDS_INPUT', key);
      assert.deepEqual(done.files, []);
      assert.equal(events.some(e => e.tool === 'verify_package' && e.ok), false);
    }
    assert.equal(h.counts.usage, 2);
  });

  await t.test('loss of access between selection and opening cannot redirect the edit', async () => {
    const row = h.filesDb.files.get(id);
    h.control.beforeEdit = () => h.filesDb.files.set(id, { ...row, deletedAt: new Date() });
    try {
      const result = (await frames(await edit('deleted', prompt, [id], { sourceVersion: 'attached' }))).at(-1);
      assert.equal(result.code, 'FILE_UNAVAILABLE');
      assert.deepEqual(result.files, []);
      assert.equal(h.counts.usage, 2);
    } finally {
      h.control.beforeEdit = null;
      h.filesDb.files.set(id, row);
    }
  });
  assert.equal(providerLookups, baseline);
  for (const file of [id, other]) assert.deepEqual(fs.readFileSync(h.filesDb.files.get(file).path), input);
  assert.equal((await edit('creative', 'Resume esta presentación y añade dos diapositivas.')).status, 503);
});

test('text boxes need an unambiguous reading order, not just a z-index', async () => {
  const PptxGenJS = require('pptxgenjs');
  const make = async boxes => {
    const p = new PptxGenJS();
    const slide = p.addSlide();
    for (const [x, y] of boxes) slide.addText('Lima', { x, y, w: 2, h: 0.6 });
    return Buffer.from(await p.write({ outputType: 'nodebuffer' }));
  };
  const request = { ...target, slide: 1, replacement: 'Q$& <Norte>' };
  for (const boxes of [[[1, 1], [1, 2], [1, 3]], [[1, 2], [4, 2], [7, 2]]]) {
    const input = await make(boxes);
    const result = editSlide(input, request);
    assert.equal(result.verify(result.buffer), true);
    const xml = new PizZip(result.buffer).file('ppt/slides/slide1.xml').asText();
    assert.deepEqual(xml.match(/<a:t>[^<]*<\/a:t>/g),
      ['<a:t>Lima</a:t>', '<a:t>Q$&amp; &lt;Norte&gt;</a:t>', '<a:t>Lima</a:t>']);
  }
  for (const boxes of [[[1, 2], [1, 1]], [[1, 1], [1.5, 1]], [[1, 3], [4, 1]]]) {
    const input = await make(boxes);
    assert.throws(() => editSlide(input, request), /order/);
  }
});

test('hidden, linked, protected or ambiguous targets fail closed before saving', { skip: !available }, () => {
  const original = presentation();
  const originalHash = hash(original);
  const lock = '<p:cNvSpPr txBox="1"/>';
  const rules = '<p:cNvSpPr txBox="1"><a:spLocks noTextEdit="1"/></p:cNvSpPr>';
  const moveOnly = patch(original, part, lock, rules.replace('noTextEdit', 'noMove'));
  const safe = editSlide(moveOnly, target);
  assert.equal(safe.verify(safe.buffer), true);
  read(safe.buffer, true);
  const linked = '<a:hlinkClick r:id="rId1"/></a:rPr><a:t>Li</a:t>';
  for (const [file, before, after] of [
    [part, lock, rules],
    [part, '<p:cNvPr id="2"', '<p:cNvPr id="1"'],
    [part, '<p:cNvPr id="2"', '<p:cNvPr hidden="1" id="2"'],
    [part, '<p:sld ', '<p:sld show="0" '],
    [part, '</a:rPr><a:t>Li</a:t>', linked],
    [part, /<a:r><a:rPr b="1".*?<\/a:r>/, '<a:fld type="slidenum"><a:t>Li</a:t></a:fld>'],
    [deck, '</p:presentation>', '<p:modifyVerifier/></p:presentation>'],
    [deck, 'id="257"', 'id="256"'],
    [deck, /(<p:sldId id="257" r:id=")[^"]+/, '$1missing'],
  ]) {
    const bytes = patch(original, file, before, after);
    const beforeHash = hash(bytes);
    assert.throws(() => editSlide(bytes, target));
    assert.equal(hash(bytes), beforeHash);
  }
  const unique = { ...target, occurrence: null, needle: 'Lima • ' };
  assert.throws(() => editSlide(original, { ...unique, occurrence: 0 }), /selection/);
  assert.throws(() => editSlide(original, { ...target, replacement: 'Lima' }), /same/);
  assert.throws(() => editSlide(original, { ...target, occurrence: 4, replacement: 'Lima' }), /occurrence/);
  const overlap = patch(original, part, 'Lima • ', 'banana ');
  assert.throws(() => editSlide(overlap, { ...target, needle: 'ana', occurrence: 1 }), /occurrence/);
  const split = patch(original, part, 'Lima • ', 'e\u0301 ');
  assert.throws(() => editSlide(split, { ...target, needle: 'e', occurrence: 1 }), /formatting/);
  assert.equal(hash(original), originalHash);
});

test('the verifier rejects a second change, a lost style, a changed note or an unedited source', { skip: !available }, () => {
  const source = presentation();
  const { buffer, verify } = editSlide(source, target);
  assert.equal(verify(buffer), true);
  assert.equal(verify(source), false);
  assert.equal(verify(patch(buffer, part, 'Lima • ', 'Quito • ')), false);
  assert.equal(verify(patch(buffer, part, 'b="1"', 'b="0"')), false);
  assert.equal(verify(patch(buffer, 'ppt/notesSlides/notesSlide2.xml', 'Lima / Lima', 'Quito / Lima')), false);
});

test('preserve a paragraph effect, decline an animation indexed into the original characters', { skip: !available }, () => {
  const source = presentation();
  const timeline = '<p:timing><p:tnLst><p:par><p:cTn id="1"><p:childTnLst><p:animEffect transition="in" filter="fade">' +
    '<p:cBhvr><p:cTn id="2"/><p:tgtEl><p:spTgt spid="2"><p:txEl><p:charRg st="7" end="10"/></p:txEl></p:spTgt>' +
    '</p:tgtEl></p:cBhvr></p:animEffect></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>';
  const add = timing => patch(source, part, '</p:sld>', timing + '</p:sld>');
  const offsets = add(timeline);
  const before = hash(offsets);
  assert.throws(() => editSlide(offsets, target), /animation/);
  assert.equal(hash(offsets), before);
  const paragraph = timeline.replace('charRg st="7" end="10"', 'pRg st="0" end="0"');
  const safe = editSlide(add(paragraph), target);
  assert.equal(safe.verify(safe.buffer), true);
  assert.ok(new PizZip(safe.buffer).file(part).asText().includes(paragraph));
  read(safe.buffer, true);
});
