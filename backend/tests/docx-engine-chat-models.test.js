'use strict';

// Models without native tools (GPT 6 Luna, prod 2026-12-23) edit a Word by
// writing their calls as text. Three rules lost their work: a goodbye in the
// same message threw the edits away, what they asked was hidden behind a
// generic failure, and a long document or one page more was always rejected.
const test = require('node:test');
const assert = require('node:assert/strict');
const PizZip = require('pizzip');
const { editWordDocument } = require('../src/services/docx-engine');
const { pagesFollowText, explainsItself } = require('../src/services/docx-engine/agent');
const { changedRegions, reviewSnapshot } = require('../src/services/docx-engine/intent-review');
const { createPromptedToolClient } = require('../src/services/document-editor/prompted-tool-client');
const { parsePromptedToolCalls } = require('../src/services/agents/prompted-tool-calling');

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const p = (text, rPr = '') => `<w:p><w:r>${rPr}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
function word(body) {
  const zip = new PizZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file('word/document.xml', `<w:document ${W}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`);
  return zip.generate({ type: 'nodebuffer' });
}
const xml = (buffer) => new PizZip(buffer).file('word/document.xml').asText();
const texts = (buffer) => [...xml(buffer).matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]);
/** 1 page per 600 characters of text. */
const render = async (buffer) => {
  const text = texts(buffer).join('\n');
  const pageTexts = text.match(/[\s\S]{1,600}/g);
  return { pages: pageTexts.length, text, pageTexts };
};
const block = (tool, args) => `\`\`\`tool_call\n${JSON.stringify({ tool, args })}\n\`\`\``;
const PASSED = block('review_document_edit', { passed: true, issues: [], missing_information: [] });
function chatModel(...replies) {
  const seen = { edits: [], reviews: [] };
  const plain = { chat: { completions: { create: async (payload) => {
    const review = /Revisa una edición real de Word/.test(payload.messages[0].content);
    (review ? seen.reviews : seen.edits).push(payload);
    const content = review ? seen.review ?? PASSED : replies[Math.min(seen.edits.length, replies.length) - 1];
    return { choices: [{ message: { content } }] };
  } } } };
  return { client: createPromptedToolClient(plain), seen };
}
const edit = (buffer, instruction, model, options) => editWordDocument({ buffer, filename: 'Tesis.docx', instruction, model: 'gpt-6-luna', client: model.client, render, ...options });
const FINISH = (values = []) => block('finish', { status: 'done', summary: 'Cambié la ciudad.', expected_values: values });
const REPLACE = block('replace_text', { find: 'Lima', replace: 'Cusco' });

test('edits and the goodbye in one message: the edits are applied, whatever the goodbye is called', async () => {
  for (const goodbye of [FINISH(['Cusco']), block('finalize', { answer: 'Cambié la ciudad.' })]) {
    const model = chatModel(`Hecho.\n${REPLACE}\n${goodbye}`);
    const out = await edit(word(p('El estudio se hizo en Lima.')), 'pon Cusco donde dice la capital', model);
    assert.equal(out.ok, true, out.message);
    assert.deepEqual(texts(out.buffer), ['El estudio se hizo en Cusco.']);
    assert.equal(model.seen.edits.length, 1);
    const protocol = model.seen.edits[0].messages[0].content;
    assert.match(protocol, /To end, call the `finish` tool/);
    assert.doesNotMatch(protocol, /finalize/, 'this loop ends one way only');
    assert.match(protocol, /"cells": \[\{ "cell": string, "text": string/, 'the shape of each argument is spelled out');
  }
});

test('loops that end with finalize still do, and work sent along with it is not dropped', async () => {
  const reply = async (content) => (await createPromptedToolClient({ chat: { completions: { create: async () => ({ choices: [{ message: { content } }] }) } } })
    .chat.completions.create({ messages: [{ role: 'system', content: 'x' }], tools: [{ type: 'function', function: { name: 'bash', parameters: {} } }] })).choices[0].message;
  const alone = await reply(block('finalize', { answer: 'Listo el archivo.' }));
  assert.equal(alone.content, 'Listo el archivo.');
  assert.equal(alone.tool_calls, undefined);
  const both = await reply(`${block('bash', { cmd: 'python edit.py' })}\n${block('finalize', { answer: 'Listo.' })}`);
  assert.deepEqual(both.tool_calls.map((call) => call.function.name), ['bash']);
});

test('calls written by hand are read: line breaks inside a string, a trailing comma, a list in one block', () => {
  const known = new Set(['insert_paragraph', 'replace_text']);
  const names = (content) => parsePromptedToolCalls(content, known).toolCalls.map((call) => [call.function.name, JSON.parse(call.function.arguments)]);
  assert.deepEqual(names('```tool_call\n{"tool": "insert_paragraph", "args": {"after": "p3", "text": "Primera línea\nSegunda \\"línea\\"",}}\n```'),
    [['insert_paragraph', { after: 'p3', text: 'Primera línea\nSegunda "línea"' }]]);
  assert.deepEqual(names('```json\n[{"tool":"replace_text","args":{"find":"a","replace":"b"}},{"tool":"insert_paragraph","args":{"text":"c"}}]\n```').map(([name]) => name), ['replace_text', 'insert_paragraph']);
  assert.deepEqual(names('```tool_call\n{"tool": "replace_text", "args": {"find": "a" "replace": "b"}}\n```'), []);
});

test('a call that cannot be read is asked again instead of ending the edit', async () => {
  const model = chatModel('```tool_call\n{"tool": "replace_text", "args": {"find": "Lima" "replace": "Cusco"}}\n```', `${REPLACE}\n${FINISH(['Cusco'])}`);
  const out = await edit(word(p('El estudio se hizo en Lima.')), 'pon Cusco donde dice la capital', model);
  assert.equal(out.ok, true, out.message);
  assert.match(model.seen.edits[1].messages.at(-1).content, /No pude leer tu bloque tool_call/);
});

test('a review written as plain JSON counts; one that never decides still blocks the delivery', async () => {
  const source = word(p('El estudio se hizo en Lima.'));
  for (const [review, ok] of [['{"passed": true, "issues": [], "missing_information": []}', true], ['Todo se ve bien.', false], ['{"passed": true}', false]]) {
    const model = chatModel(`${REPLACE}\n${FINISH(['Cusco'])}`);
    model.seen.review = review;
    const out = await edit(source, 'pon Cusco donde dice la capital', model);
    assert.equal(out.ok, ok, review);
    if (!ok) assert.equal(model.seen.reviews.length, 2, 'it was asked once more');
  }
});

test('what the model asks or explains reaches the user; a false «listo» does not', async () => {
  const source = word(p('El estudio se hizo en Lima.'));
  const asks = 'Para completar la tabla necesito el código del estudiante y la fecha de sustentación.';
  const question = await edit(source, 'completa los datos que faltan', chatModel(asks));
  assert.deepEqual([question.ok, question.status, question.message], [false, 'needs_input', asks]);
  const claim = await edit(source, 'mejora la redacción', chatModel('Listo, ya mejoré la redacción de la introducción.'));
  assert.equal(claim.status, 'failed');
  assert.match(claim.message, /respondió sin aplicar ningún cambio en el Word/);
  for (const text of ['No encuentro la tabla 5 en el documento.', '¿Qué capítulo quieres cambiar?']) assert.equal(explainsItself(text), true, text);
  for (const text of ['', 'ok', 'Listo, ya lo hice.', 'Aquí tienes el documento editado.', 'Agregué el párrafo. ¿Algo más?', 'El documento trata de Lima.']) assert.equal(explainsItself(text), false, text);
});

test('added text may add pages; pages that appear with no text to explain them are still rejected', async () => {
  const filler = p('Los accidentes detienen la obra y bajan la productividad de la cuadrilla. '.repeat(7).trim());
  const added = 'La conclusión principal es que la supervisión reduce los accidentes. '.repeat(6).trim();
  const out = await edit(word(filler + p('Fin del capítulo.')), 'agrega una conclusión al final', chatModel(`${block('insert_paragraph', { after: 'p1', text: added })}\n${FINISH()}`));
  assert.equal(out.ok, true, out.message);
  assert.deepEqual([out.verification.report.pagesBefore, out.verification.report.pagesAfter], [1, 2]);
  assert.match(out.summary, /pasó de 1 página a 2 páginas/);
  const report = (pagesBefore, pagesAfter, visibleBefore, visibleAfter) => ({ pagesBefore, pagesAfter, visibleBefore, visibleAfter });
  assert.equal(pagesFollowText(report(10, 11, 9000, 9040)), true);
  assert.equal(pagesFollowText(report(10, 9, 9000, 8700)), true);
  assert.equal(pagesFollowText(report(1, 2, 500, 500)), false, 'same text');
  assert.equal(pagesFollowText(report(10, 9, 9000, 9200)), false, 'more text cannot lose a page');
  assert.equal(pagesFollowText(report(10, 25, 9000, 9040)), false, 'forty letters are not fifteen pages');
  assert.equal(pagesFollowText({}), false);
});

test('a thesis too long to be reviewed whole is reviewed by what changed', async () => {
  const chapter = (n) => p(`Capítulo ${n}. Desarrollo`, '<w:rPr><w:b/></w:rPr>') + Array.from({ length: 60 }, (_, i) => p(`Párrafo ${n}.${i}: la supervisión permanente reduce los accidentes en la obra.`)).join('');
  const source = word(Array.from({ length: 14 }, (_, n) => chapter(n)).join('') + p('El estudio se hizo en Lima.'));
  assert.equal(reviewSnapshot(source), null, 'the whole does not fit');
  const model = chatModel(`${REPLACE}\n${block('replace_text', { find: 'Párrafo 3.7:', replace: 'Párrafo 3.7 (revisado):' })}\n${FINISH(['Cusco'])}`);
  const out = await edit(source, 'pon Cusco donde dice la capital y marca como revisado el párrafo 3.7', model);
  assert.equal(out.ok, true, out.message);
  const seen = JSON.parse(model.seen.reviews[0].messages[1].content);
  assert.equal(seen.changed_regions.length, 2);
  assert.ok(seen.headings_of_the_document.includes('Capítulo 3. Desarrollo'));
  const [first, second] = seen.changed_regions.map((region) => [region.original, region.edited].map((units) => units.filter((unit) => !unit.unchanged).map((unit) => unit.paragraph.text)));
  assert.match(first[1][0], /^Párrafo 3\.7 \(revisado\)/);
  assert.deepEqual(second, [['El estudio se hizo en Lima.'], ['El estudio se hizo en Cusco.']]);
  assert.match(model.seen.reviews[0].messages[0].content, /todo lo demás es idéntico al original/);
  // A document that fits is still compared whole.
  const short = chatModel(`${REPLACE}\n${FINISH(['Cusco'])}`);
  await edit(word(p('El estudio se hizo en Lima.')), 'pon Cusco donde dice la capital', short);
  assert.ok(JSON.parse(short.seen.reviews[0].messages[1].content).original_document);
});

test('changed regions: format-only changes, table rows with their headings, insertions and removals', () => {
  const cell = (text) => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${p(text)}</w:tc>`;
  const table = (value) => `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr>${cell('Etapa')}${cell('Avance')}</w:tr><w:tr>${cell('Primera')}${cell(value)}</w:tr></w:tbl>`;
  const base = p('Uno') + p('Dos') + table('Pendiente') + p('Tres');
  const regions = (body) => changedRegions(word(base), word(body)).changed_regions;
  assert.equal(changedRegions(word(base), word(base)), null, 'nothing changed');
  const [bold] = regions(p('Uno') + p('Dos', '<w:rPr><w:b/></w:rPr>') + table('Pendiente') + p('Tres'));
  assert.equal(bold.edited.find((unit) => !unit.unchanged).paragraph.runs[0].format.bold, true);
  const [row] = regions(p('Uno') + p('Dos') + table('Completado') + p('Tres'));
  const changed = row.edited.find((unit) => !unit.unchanged);
  assert.deepEqual(changed.header, ['Etapa', 'Avance']);
  assert.deepEqual(changed.row.map((c) => c.paragraphs[0].text), ['Primera', 'Completado']);
  const [added] = regions(p('Uno') + p('Nuevo') + p('Dos') + table('Pendiente') + p('Tres'));
  assert.deepEqual([added.original.filter((unit) => !unit.unchanged).length, added.edited.filter((unit) => !unit.unchanged).map((unit) => unit.paragraph.text)], [0, ['Nuevo']]);
  assert.equal(regions(p('Dos') + table('Pendiente') + p('Tres')).length, 1);
});

test('authorized paragraph deletion, row deletion, and cell clearing pass verification while undo resets deletion budget', async () => {
  const { createDocxSession } = require('../src/services/docx-engine/session');
  const { verifyEditedDocx } = require('../src/services/docx-engine/verify');
  const cell = (text) => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${p(text)}</w:tc>`;
  const table = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>`
    + `<w:tr>${cell('Etapa')}${cell('Estado')}</w:tr>`
    + `<w:tr>${cell('Diagnóstico')}${cell('Pendiente')}</w:tr>`
    + `<w:tr>${cell('Cierre')}${cell('Borrador')}</w:tr></w:tbl>`;

  // 1) Paragraph deletion via delete tool succeeds when the model asks for it and review approves.
  const srcParas = word(p('Uno') + p('Dos a eliminar') + p('Tres'));
  const delPara = await edit(srcParas, 'elimina el párrafo que habla del punto dos', chatModel(`${block('delete', { target: 'p1' })}\n${FINISH()}`));
  assert.equal(delPara.ok, true, delPara.message);
  assert.deepEqual(createDocxSession(delPara.buffer).model('word/document.xml').paragraphs.map((item) => item.text), ['Uno', 'Tres']);

  // 2) Row deletion via delete tool succeeds.
  const srcTable = word(table);
  const delRow = await edit(srcTable, 'elimina la última fila de la tabla', chatModel(`${block('delete', { target: 't0.r2' })}\n${FINISH()}`));
  assert.equal(delRow.ok, true, delRow.message);
  assert.equal(createDocxSession(delRow.buffer).model('word/document.xml').tables[0].rows.length, 2);

  // 3) Clearing a cell with set_cell(text="") succeeds.
  const cleared = await edit(srcTable, 'borra el estado de Diagnóstico dejándolo vacío', chatModel(`${block('set_cell', { cell: 't0.r1.c1', text: '' })}\n${FINISH()}`));
  assert.equal(cleared.ok, true, cleared.message);
  assert.equal(createDocxSession(cleared.buffer).model('word/document.xml').byId.get('t0.r1.c1').cell.paragraphs.map((id) => createDocxSession(cleared.buffer).model('word/document.xml').byId.get(id).paragraph.text).join(''), '');

  // 4) Undoing a delete resets deletionBudget, and silent extra paragraph loss without budget is still rejected.
  const s = createDocxSession(srcParas);
  const snap = s.snapshot();
  s.apply('delete', { target: 'p1' });
  assert.equal(s.deletionBudget()['word/document.xml'].paragraphs, 1);
  s.restore(snap);
  assert.equal(s.deletionBudget(), null);
  const truncated = word(p('Uno'));
  const rejected = await verifyEditedDocx({ originalBuffer: srcParas, editedBuffer: truncated, changedParts: ['word/document.xml'], allowedDeletions: { 'word/document.xml': { paragraphs: 1, populated: 1, allowRemovedMarkers: true } } });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.report.preservationError, 'paragraph_loss');
});

test('vision-ladder translates max_tokens to max_completion_tokens for first-party OpenAI models', async () => {
  const { createVisionClient } = require('../src/services/agent-runner/multimodal/vision-ladder');
  const seen = [];
  const client = createVisionClient([{ provider: 'OpenAI', model: 'gpt-6-luna', apiKey: 'test', baseURL: 'https://api.openai.com/v1' }], {
    createClient: () => ({ chat: { completions: { create: async (payload) => {
      seen.push(payload);
      return { choices: [{ message: { content: '{"veredicto":"ok","items":[],"problemas":[]}' } }] };
    } } } }),
  });
  await client.chat.completions.create({ model: 'ignored', messages: [], max_tokens: 4000, temperature: 0 });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].model, 'gpt-6-luna');
  assert.equal(seen[0].max_completion_tokens, 4000);
  assert.equal('max_tokens' in seen[0], false);
});
