'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const PizZip = require('pizzip');
const { wordHttpApp, frames } = require('./helpers/word-http-app');

const available = spawnSync('python3', ['-I', '-B', '-c', 'import collections.abc,pptx']).status === 0;
if (process.env.CI) assert.ok(available, 'PPTX chat tests require python-pptx');
const mime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const rels = 'ppt/_rels/presentation.xml.rels';
const part = 'ppt/slides/slide2.xml';

function python(code, input) {
  const result = spawnSync('python3', ['-I', '-B', '-c', code], { input, timeout: 30000 });
  assert.equal(result.status, 0, result.stderr?.toString());
  return result.stdout;
}

function presentation() {
  return python(`import collections.abc,sys
from pptx import Presentation
d=Presentation()
for i in (1,2,3):
    slide=d.slides.add_slide(d.slide_layouts[1])
    slide.shapes.title.text='Reporte '+str(i)
    slide.placeholders[1].text='Cuerpo '+str(i)
    slide.notes_slide.notes_text_frame.text='Nota '+str(i)
    if i>1: slide.placeholders[1].click_action.target_slide=d.slides[0]
ids=d.slides._sldIdLst
ids.append(ids[1])
d.save(sys.stdout.buffer)`);
}

// python-pptx writes relative paths. Use the equivalent package-absolute
// representation in presentation.xml.rels only, then reopen with the library.
function fixture(source, mode) {
  const zip = new PizZip(source);
  const xml = zip.file(rels).asText();
  const tag = xml.match(/<Relationship\b[^>]*Target="slides\/slide2.xml"[^>]*\/>/)[0];
  const id = tag.match(/\sId="([^"]+)"/)[1];
  const type = tag.match(/\sType="([^"]+)"/)[1];
  let changed = '<Relationship Target="/ppt/slides/slide2.xml" Type="' + type + '" Id="' + id + '"/>';
  if (mode === 'external') changed = changed.replace('/>', ' TargetMode="External"/>');
  if (mode === 'duplicate') changed = tag + changed;
  if (mode === 'shared') changed = changed.replace('slide2.xml', 'slide1.xml');
  zip.file(rels, xml.replace(tag, changed));
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function read(bytes, title) {
  const titles = python(`import collections.abc,io,json,sys
from pptx import Presentation
d=Presentation(io.BytesIO(sys.stdin.buffer.read()))
assert [s.placeholders[1].text for s in d.slides]==['Cuerpo 1','Cuerpo 3','Cuerpo 2']
assert [s.notes_slide.notes_text_frame.text for s in d.slides]==['Nota 1','Nota 3','Nota 2']
assert d.slides[2].placeholders[1].click_action.target_slide.shapes.title.text=='Reporte 1'
print(json.dumps([s.shapes.title.text for s in d.slides]))`, bytes);
  assert.deepEqual(JSON.parse(titles), ['Reporte 1', 'Reporte 3', title]);
}

test('chat targets package-absolute PPTX slides in display order and refuses ambiguous or external relationships',
  { timeout: 60000, skip: !available }, async t => {
    const provider = require('../src/services/ai/custom-provider-client');
    let calls = 0;
    const rejectModel = async () => { calls++; throw new Error('unexpected model'); };
    t.mock.method(provider, 'resolveCustomConnectionForTurn', async () => ({
      isCustom: true, connection: { url: 'http://127.0.0.1:9/v1', authType: 'None' },
    }));
    t.mock.method(provider, 'createCustomProviderClient', () => ({
      chat: { completions: { create: rejectModel } }, responses: { create: rejectModel },
    }));
    const h = await wordHttpApp();
    t.after(h.close);
    t.mock.method(require('../src/services/documentRenderer'), 'isConvertible', () => false);
    const source = presentation();
    for (const mode of ['absolute', 'external', 'duplicate', 'shared']) {
      const input = fixture(source, mode);
      if (mode === 'absolute') read(input, 'Reporte 2');
      const id = await h.upload(input, mode + '.pptx', mime);
      const request = 'En la diapositiva 3 cambia el título a "Informe regional"';
      const send = () => h.edit(request, [id], mode, { model: 'qa-offline-model', provider: 'QA-offline-provider' })
        .then(frames).then(events => events.at(-1));
      const result = await send();
      const before = { ...h.counts };
      const response = await h.api('/api/chats/chat-1/document-edit/receipt', { headers: { 'Idempotency-Key': mode } });
      const receipt = await response.json();
      assert.equal(receipt.replayed, true);
      for (const replay of [receipt, await send()]) {
        assert.deepEqual(replay.files, result.files);
        assert.equal(replay.content, result.content);
      }
      assert.deepEqual(h.counts, before);
      assert.ok(fs.readFileSync(h.filesDb.files.get(id).path).equals(input));
      assert.equal(calls, 0);
      if (mode !== 'absolute') {
        assert.equal(result.ok, false, mode);
        assert.equal(result.code, 'NEEDS_INPUT', mode);
        assert.deepEqual(result.files, []);
        continue;
      }
      assert.equal(result.ok, true, result.content);
      assert.equal(result.files.length, 1);
      const attachment = await h.api(result.files[0].downloadUrl);
      assert.equal(attachment.status, 200);
      const bytes = Buffer.from(await attachment.arrayBuffer());
      read(bytes, 'Informe regional');
      const a = new PizZip(input); const b = new PizZip(bytes);
      const names = zip => Object.keys(zip.files).filter(name => !zip.files[name].dir).sort();
      assert.deepEqual(names(b), names(a));
      for (const name of names(a)) {
        if (name !== part) assert.ok(a.file(name).asNodeBuffer().equals(b.file(name).asNodeBuffer()), name);
      }
      assert.equal(b.file(part).asText(), a.file(part).asText().replace('Reporte 2', 'Informe regional'));
    }
  });
