'use strict';

// «agrega la portada en este docuemto word porfavor» (GPT 6 Luna, prod
// 2026-12-23) ended in «No pude completar la edición del documento…»: no tool
// could add a cover, and the model's question was hidden behind that sentence.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { editWordDocument } = require('../src/services/docx-engine');
const soffice = require('../src/services/docx-engine/soffice');
const { coverAddRequest, coverRequest } = require('../src/services/docx-engine/cover-request');
const { runChatDocumentEdit } = require('../src/services/document-editor/chat-document-editor');
const { isDocumentEditRequest } = require('../src/services/agents/agentic-trigger');
const { resolveToolCallMode } = require('../src/services/agentic-chat-stream');
const { p, BREAK, PAGE, word, xml, render, block, chatModel, cover, edit, onlyTheCoverWasAdded } = require('./helpers/word-chat-model.cjs');

const ASK = 'agrega la portada en este docuemto word porfavor';

test('a request to add the cover is told apart from every other thing said about a cover', () => {
  for (const text of [ASK, 'agrega una portada', 'ponle una portada a este word', 'crea una portada para este documento', 'hazle una carátula a mi tesis',
    'quiero que le pongas una portada', 'necesito una portada para este trabajo', 'falta la portada, agrégala', '¿Podrías agregarle una portada, por favor?',
    'agregale la portda porfavor', 'agrega la portada y dame el documento', 'add a cover page to this document']) {
    assert.ok(coverAddRequest(text), text);
    assert.equal(coverAddRequest(text).otherEdits, false, text);
    assert.equal(coverRequest(text), null, text);
  }
  for (const text of ['agrega la portada y corrige la ortografía', 'agrega una portada y numera las páginas', 'agrega la portada y el índice'])
    assert.equal(coverAddRequest(text)?.otherEdits, true, text);
  assert.equal(coverAddRequest('agrega la portada y pon mi nombre Ana Torres').otherEdits, false);
  assert.equal(coverAddRequest('reemplaza la portada').replace, true);
  for (const text of ['agrega el logo en la portada', 'agrega mi nombre en la portada', 'no agregues la portada', '¿cómo agrego una portada?', 'quita la portada',
    'cambia el año de la portada', 'cambia la portada', '¿qué debe llevar la portada?', 'crea una portada de facebook para mi negocio', 'haz una portada para mi canal de youtube',
    'agrega un párrafo después de la portada', 'agrega la contraportada', 'resume la portada', 'dame un resumen en un solo párrafo'])
    assert.equal(coverAddRequest(text), null, text);
  const started = Date.now();
  for (const long of [`agrega ${'la '.repeat(5000)}x`, `agrega la portada ${'y el documento '.repeat(4000)}`, 'por favor '.repeat(5000)]) coverAddRequest(long);
  assert.ok(Date.now() - started < 500, 'linear on long messages');
});

test('«crea una portada para este documento» edits the file the user has; a Facebook cover does not', () => {
  for (const text of [ASK, 'crea una portada para este documento', 'hazle una portada a mi tesis', 'reemplaza la portada']) assert.equal(isDocumentEditRequest(text), true, text);
  for (const text of ['crea una portada de facebook para mi negocio', 'haz una portada para mi canal de youtube']) assert.equal(isDocumentEditRequest(text), false, text);
});

test('the exact request gets its cover from what the document says, and nothing else changes', async () => {
  const original = word();
  const model = chatModel(cover({ title: 'Gestión de la seguridad en una constructora de Sicuani, Cusco, 2026', document_type: 'Tesis',
    institution: 'Universidad Andina del Cusco', authors: ['Rosa Quispe Mamani'], advisors: ['Mg. Luis Huamán Soto'], place: 'Cusco – Perú', date: '2026' }));
  const out = await edit(original, ASK, model);
  assert.equal(out.ok, true, out.message);
  const added = onlyTheCoverWasAdded(original, out.buffer);
  for (const text of ['Universidad Andina del Cusco', 'Tesis', 'Gestión de la seguridad en una constructora de Sicuani, Cusco, 2026', 'Presentado por', 'Rosa Quispe Mamani', 'Asesor', 'Mg. Luis Huamán Soto', 'Cusco – Perú', '2026'])
    assert.ok(added.includes(`>${text}<`), text);
  // Its own section: same paper, no header or footer, and page 0 so the rest keeps its numbers.
  assert.match(added, /<w:sectPr><w:pgSz w:w="11906" w:h="16838"\/><w:pgMar [^>]+\/><w:pgNumType w:start="0"\/>/);
  assert.doesNotMatch(added, /footerReference|headerReference/);
  assert.match(added, /w:ascii="Arial"/, 'the font of the document');
  assert.deepEqual([out.verification.report.pagesBefore, out.verification.report.pagesAfter], [2, 3]);
  assert.match(out.summary, /^Agregué la portada al inicio de «LEVANTAMIENTO DE OBSERVACIONES\.docx»/);
  assert.match(out.summary, /\*\*Presentado por:\*\* Rosa Quispe Mamani/);
  assert.equal(model.requests.length, 1);
});

test('a model that only asks no longer hides behind a generic failure: the document already had the data', async () => {
  const original = word();
  const out = await edit(original, ASK, chatModel(() => 'Para agregar la portada necesito el título, el autor y la universidad.'));
  assert.equal(out.ok, true, out.message);
  const added = onlyTheCoverWasAdded(original, out.buffer);
  for (const text of ['Gestión de la seguridad en una constructora de Sicuani, Cusco, 2026', 'Rosa Quispe Mamani', 'Mg. Luis Huamán Soto', 'Universidad Andina del Cusco']) assert.ok(added.includes(`>${text}<`), text);
  assert.ok(added.includes('>[Ciudad]<') && added.includes('>[Año]<'));
  assert.deepEqual(out.verification.report.intent.missing_information, ['ciudad', 'año']);
  assert.match(out.summary, /Lo que no consta quedó entre corchetes/);
});

test('nothing invented reaches the cover, and a cited author never displaces the real one', async () => {
  const original = word();
  const out = await edit(original, `${ASK}. Mi ciudad es Sicuani`, chatModel(cover({ title: 'Tratado de astronomía lunar', institution: 'Universidad de Harvard',
    authors: ['Juan Ramírez'], advisors: ['Dra. Elena Paz'], place: 'Sicuani – Perú', date: '2019', details: [{ label: 'Código', value: '20193344' }] })));
  assert.equal(out.ok, true, out.message);
  const added = onlyTheCoverWasAdded(original, out.buffer);
  assert.doesNotMatch(added, /astronom|Harvard|Ramírez|Elena|2019/);
  assert.ok(added.includes('>Rosa Quispe Mamani<') && added.includes('>Sicuani – Perú<') && added.includes('>[Año]<'));
});

test('what the user types is used, with their typos corrected and their acronym spelled out', async () => {
  const original = word(p('Compras de la semana: arroz, leche y pan.'));
  const out = await edit(original, 'agrega la portada con el título "Lista de compras", soy ana torrez de la UPN, Lima 2026', chatModel(cover({ title: 'Lista de compras',
    authors: ['Ana Torres'], institution: 'Universidad Privada del Norte', place: 'Lima', date: '2026' })));
  assert.equal(out.ok, true, out.message);
  const added = onlyTheCoverWasAdded(original, out.buffer);
  for (const text of ['Lista de compras', 'Ana Torres', 'Universidad Privada del Norte', 'Lima', '2026']) assert.ok(added.includes(`>${text}<`), text);
  assert.doesNotMatch(added, /\[/);
});

test('a first section that was «continuous» does not climb onto the cover, and a file numbered from 5 stays numbered from 5', async () => {
  const original = word(p('Plan de mejora del almacén central') + BREAK + p('Detalle'), `<w:sectPr><w:type w:val="continuous"/>${PAGE}<w:pgNumType w:start="5"/></w:sectPr>`);
  const out = await edit(original, 'agrega una portada', chatModel(cover({ title: 'Plan de mejora del almacén central' })));
  assert.equal(out.ok, true, out.message);
  const after = xml(out.buffer);
  assert.match(after, /<w:pgNumType w:start="4"\/><w:cols w:space="708"\/><\/w:sectPr><\/w:pPr>/);
  assert.ok(after.endsWith(xml(original).split('<w:type w:val="continuous"/>')[1]));
  assert.match(after, /<w:sectPr><w:type w:val="nextPage"\/><w:pgSz/);
  assert.match(after, />\[Nombre y apellidos\]</);
  assert.doesNotMatch(after, /universidad|asesor/i, 'a plan has no academic gaps');
});

const COVERED = ['UNIVERSIDAD ANDINA DEL CUSCO', 'Facultad de Ingeniería', 'TESIS', 'Seguridad en obras de Sicuani', 'Autor: Rosa Quispe Mamani', 'Asesor: Mg. Luis Huamán Soto', 'Cusco, 2026']
  .map((text) => p(text, '<w:pPr><w:jc w:val="center"/></w:pPr>')).join('') + BREAK + p('INTRODUCCIÓN') + p('Los accidentes detienen la obra.');

test('a Word that already has a cover is not given a second one; «reemplaza la portada» rebuilds it with its data', async () => {
  const original = word(COVERED);
  const model = chatModel(cover({ title: 'Seguridad en obras de Sicuani', authors: ['Rosa Quispe Mamani'] }));
  const kept = await edit(original, ASK, model);
  assert.equal(kept.ok, false);
  assert.match(kept.message, /ya empieza con una portada.*«reemplaza la portada»/);
  assert.equal(model.requests.length, 0);
  const out = await edit(original, 'reemplaza la portada', model);
  assert.equal(out.ok, true, out.message);
  const after = xml(out.buffer);
  assert.equal(after.split('INTRODUCCIÓN').length, 2);
  assert.ok(after.endsWith(xml(original).slice(xml(original).indexOf(p('INTRODUCCIÓN')))));
  assert.doesNotMatch(after, /UNIVERSIDAD ANDINA DEL CUSCO/, 'the old lines are gone');
  assert.match(after, />Rosa Quispe Mamani</);
  assert.match(after, />Mg\. Luis Huamán Soto</);
  assert.deepEqual([out.verification.report.pagesBefore, out.verification.report.pagesAfter], [2, 2]);
  assert.match(out.summary, /^Reemplacé la portada de/);
});

test('«agrega la portada y…» does both; when the rest cannot be done the cover is delivered and that is said', async () => {
  const original = word();
  const data = { title: 'Gestión de la seguridad en una constructora de Sicuani, Cusco, 2026', authors: ['Rosa Quispe Mamani'] };
  const both = await edit(original, 'agrega la portada y cambia el título Introducción por Presentación', chatModel((system) => (/editor de documentos Word/.test(system)
    ? `${block('replace_text', { find: 'Introducción', replace: 'Presentación' })}\n${block('finish', { status: 'done', summary: 'Cambié el título.', expected_values: ['Presentación'] })}` : cover(data)(system))));
  assert.equal(both.ok, true, both.message);
  assert.match(xml(both.buffer), />Rosa Quispe Mamani</);
  assert.match(xml(both.buffer), />Presentación</);
  assert.deepEqual([both.verification.report.pagesBefore, both.verification.report.pagesAfter], [2, 3]);
  assert.doesNotMatch(both.summary, /quedó idéntico/);

  for (const failure of [() => block('finish', { status: 'cannot', summary: 'No encontré errores de ortografía.' }), () => new Error('503')]) {
    const part = await edit(original, 'agrega la portada y corrige la ortografía', chatModel((system) => (/editor de documentos Word/.test(system) ? failure() : cover(data)(system))));
    assert.equal(part.ok, true, part.message);
    onlyTheCoverWasAdded(original, part.buffer);
    assert.match(part.summary, /\*\*Falta lo demás que pediste\.\*\*/);
  }
});

test('a cover asked in other words reaches the same place through the editor, alone or with more edits', async () => {
  const original = word();
  const data = { title: 'Gestión de la seguridad en una constructora de Sicuani, Cusco, 2026', authors: ['Rosa Quispe Mamani', 'Juan Ramírez'] };
  const ask = 'quiero que el documento empiece con una primera hoja que diga la universidad, el título y mi nombre';
  assert.equal(coverAddRequest(ask), null);
  let turn = 0;
  const alone = await edit(original, ask, chatModel(() => (turn++ ? block('finish', { status: 'done', summary: '' }) : block('insert_cover', data))));
  assert.equal(alone.ok, true, alone.message);
  assert.doesNotMatch(onlyTheCoverWasAdded(original, alone.buffer), /Ramírez/);
  assert.doesNotMatch(alone.summary, /Falta lo demás/);

  turn = 0;
  const late = [`${block('replace_text', { find: 'Introducción', replace: 'Presentación' })}\n${block('insert_cover', data)}`, `${block('undo', {})}\n${block('insert_cover', data)}`,
    `${block('replace_text', { find: 'Introducción', replace: 'Presentación' })}\n${block('finish', { status: 'done', summary: 'Cambié el título.', expected_values: [] })}`];
  const model = chatModel((system) => (/Revisa una edición/.test(system) ? block('review_document_edit', { passed: true, issues: [], missing_information: [] }) : late[turn++]));
  const both = await edit(original, `${ask} y que la introducción se llame presentación`, model);
  assert.equal(both.ok, true, both.message);
  assert.ok(model.requests[1].messages.some((message) => /La portada va antes que cualquier otro cambio/.test(message.content)));
  assert.match(xml(both.buffer), />Rosa Quispe Mamani</);
  assert.match(xml(both.buffer), />Presentación</);
});

test('a cover that would move the rest of the document is never delivered', async () => {
  const original = word();
  const moved = async (buffer) => {
    const pages = await render(buffer);
    if (!buffer.equals(original)) { pages.pageTexts[1] = pages.pageTexts[1].replace('Observación 1', ''); pages.text = pages.pageTexts.join('\n'); }
    return pages;
  };
  const out = await edit(original, ASK, chatModel(cover({ title: 'Gestión de la seguridad en una constructora de Sicuani, Cusco, 2026' })), { render: moved });
  assert.equal(out.ok, false);
  assert.equal(out.buffer, undefined);
  assert.match(out.message, /El original se conserva/);
});

test('a provider that fails is reported as such, never as an empty cover', async () => {
  await assert.rejects(edit(word(), ASK, chatModel(() => new Error('503 upstream'))), /503/);
});

test('the chat delivers the Word with its cover for the message of the screenshot (GPT 6 Luna, tools by text)', async () => {
  const original = word();
  const upload = { id: 'upload1', userId: 'owner', originalName: 'LEVANTAMIENTO DE OBSERVACIONES.docx', path: 'doc.docx' };
  const saved = [];
  const labels = [];
  const model = chatModel(() => '¿Me indicas el título, el autor y la universidad?');
  const result = await runChatDocumentEdit({
    prisma: { file: { findMany: async ({ where }) => (where.id.in.includes(upload.id) ? [upload] : []) }, message: { findMany: async () => [] } },
    userId: 'owner', chatId: 'chat', fileIds: [upload.id], instruction: ASK, onEvent: (event) => labels.push(event.label),
    llm: { client: model.plain, model: 'gpt-6-luna', provider: 'OpenAI', toolCallMode: resolveToolCallMode('OpenAI', 'gpt-6-luna') },
    deps: {
      env: { NODE_ENV: 'test' }, artifactDir: require('node:os').tmpdir(), extractFileIds: (files) => (files || []).map((f) => f.id),
      readSourceBuffer: async () => ({ buffer: original, cleanup: async () => {} }),
      docxEngine: { docxEngineEnabled: () => true, editWordDocument: (args) => editWordDocument({ ...args, render }) },
      saveArtifact: (input) => { saved.push(input); return { ...input, format: 'docx', id: 'abcdef', downloadUrl: '/api/agent/artifact/abcdef', sizeBytes: 1 }; },
    },
  });
  assert.equal(result.ok, true, result.message);
  assert.equal(result.artifacts.length, 1);
  assert.match(saved[0].filename, /editado/);
  onlyTheCoverWasAdded(original, Buffer.from(saved[0].base64, 'base64'));
  assert.equal(model.requests[0].tools, undefined, 'the tools travel as text for this model');
  assert.ok(labels.includes('Reuniendo los datos de la portada') && labels.includes('Armando la portada'));
});

test('LibreOffice shows one new page and the same numbers on the rest', async (t) => {
  if (!(await soffice.sofficeAvailable())) return t.skip('LibreOffice is not installed here');
  const real = async (buffer) => soffice.pdfInfo(await soffice.renderDocxToPdf(buffer));
  const out = await edit(word(), ASK, chatModel(cover({ title: 'Gestión de la seguridad en una constructora de Sicuani, Cusco, 2026', authors: ['Rosa Quispe Mamani'] })), { render: real });
  assert.equal(out.ok, true, out.message);
  const pages = (await real(out.buffer)).pageTexts;
  assert.equal(pages.length, 3);
  assert.doesNotMatch(pages[0], /Página/);
  assert.match(pages[1], /LEVANTAMIENTO DE OBSERVACIONES/);
  assert.match(pages[1], /Página\s*1\b/);
  assert.doesNotMatch(pages[1], /Página\s*2\b/);
  assert.match(pages[2], /Introducción/);
  assert.match(pages[2], /Página\s*2\b/);
  const thesis = fs.readFileSync(path.join(__dirname, 'fixtures/office/tesis_larga_demo.docx'));
  assert.match((await edit(thesis, ASK, chatModel(() => ''), { render: real })).message, /ya empieza con una portada/);
});
