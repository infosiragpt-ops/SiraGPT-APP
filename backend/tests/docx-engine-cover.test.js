'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const PizZip = require('pizzip');
const { editWordDocument } = require('../src/services/docx-engine');
const { runChatDocumentEdit, toAssistantFiles } = require('../src/services/document-editor/chat-document-editor');
const { reviewSnapshot } = require('../src/services/docx-engine/intent-review');
const { createDocxSession } = require('../src/services/docx-engine/session');
const { coverRequest } = require('../src/services/docx-engine/cover-edit');

const YEAR = 'en el word puedes quitarle el año en la portada?';
const COVER = 'quitale la portada a este documento';
const RETURN_WORD = 'quitale la portada la primera pagina y dame el docuemto';
const PART = 'word/document.xml';
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const p = (text) => '<w:p><w:r><w:t>' + text + '</w:t></w:r></w:p>';
const start = p('PROYECTO DE INVESTIGACIÓN 2023–2026');
const date = '<w:p><w:r><w:t>Trujillo, 20</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>26</w:t></w:r></w:p>';
const page = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
const body = p('INTRODUCCIÓN') + p('El estudio abarca de 2023 a 2026.');
const xml = (buffer) => new PizZip(buffer).file(PART).asText();
function fixture(content = start + date + page + body) {
  const zip = new PizZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file(PART, '<w:document ' + W + '><w:body>' + content + '<w:sectPr><w:pgSz w:w="11906"/></w:sectPr></w:body></w:document>');
  zip.file('word/header1.xml', '<w:hdr ' + W + '>' + p('Facultad 2026') + '</w:hdr>');
  zip.file('word/media/logo.png', Buffer.from([1, 2, 9]));
  return zip.generate({ type: 'nodebuffer' });
}

function emptyClient() {
  const calls = [];
  return { calls, chat: { completions: { create: async (req) => {
    calls.push(req);
    return { choices: [{ message: { content: '' } }] };
  } } } };
}
function edit(buffer, instruction, options) {
  return editWordDocument({ buffer, filename: 'Tesis.docx', instruction, model: 'selected',
    client: emptyClient(), render: null, ...options });
}
function renderPages(...pageTexts) {
  return { pages: pageTexts.length, text: pageTexts.join('\n'), pageTexts };
}

const coverText = 'PROYECTO DE INVESTIGACIÓN 2023–2026 Trujillo, 2026';
const introText = 'INTRODUCCIÓN El estudio abarca de 2023 a 2026.';
function thesisRenderer(original, instruction, content = introText) {
  return async (bytes) => {
    if (bytes.equals(original)) return renderPages(coverText, content);
    return instruction === COVER ? renderPages(content) : renderPages('PROYECTO DE INVESTIGACIÓN 2023–2026 Trujillo', content);
  };
}

test('only an unambiguous request uses the scoped Word operation', async () => {
  assert.equal(coverRequest('¿Podrías quitar solo el año de la carátula, por favor?'), 'year');
  assert.equal(coverRequest('¡Quítale la portada a este documento!'), 'cover');
  for (const prompt of ['no quites la portada', 'quita la portada y cambia el título', 'borra el año del título', 'dame un resumen en 2 párrafos']) {
    assert.equal(coverRequest(prompt), null);
  }
  const empty = await edit(fixture(), 'Edita el título');
  assert.equal(empty.status, 'failed');
  assert.doesNotMatch(empty.message, /Necesito un dato más/);
});

test('the first page and a request for the edited copy are a single action, never a second deletion', async () => {
  for (const prompt of [
    RETURN_WORD,
    'Quítale la portada, la primera página y dame el documento',
    'Elimina la carátula de la primera página y devuélveme el Word, por favor.',
    'Borra la primera página del documento y entrégame el archivo editado',
    'Quita la primera página',
  ]) assert.equal(coverRequest(prompt), 'cover', prompt);
  assert.equal(coverRequest('Quita el año de la portada y dame el Word'), 'year');
  for (const prompt of [
    'No quites la primera página', 'Explica cómo quitar la portada', 'quita la portada y la primera página',
    'quita la primera página del capítulo 2', 'borra la portada y dame el documento en PDF',
    'quita la portada y dame el documento y un resumen', 'quita solo el título de la primera página',
    'quita la portada y dame el documento original', 'quita la primera y la segunda página',
    'quita el año de la primera página', 'borra la carátula de la segunda página',
  ]) assert.equal(coverRequest(prompt), null, prompt);
  const original = fixture(start + date + page + body.repeat(420));
  const result = await edit(original, RETURN_WORD, { client: undefined, render: thesisRenderer(original, COVER, introText.repeat(420)) });
  assert.equal(result.ok, true, result.message);
  assert.equal(xml(result.buffer), xml(fixture(body.repeat(420))));
});

test('real thesis opens after each request and retains all XML from the introduction onward', async () => {
  const original = require('node:fs').readFileSync(require('node:path').join(__dirname, 'fixtures/office/tesis_demo.docx'));
  const read = (bytes) => createDocxSession(bytes).model(PART);
  const source = read(original);
  const intro = source.paragraphs.find((item) => item.text.includes('INTRODUCCIÓN'));
  const suffix = source.xml.slice(intro.node.start);
  for (const instruction of [YEAR, COVER, RETURN_WORD]) {
    const result = await editWordDocument({ buffer: original, instruction, client: emptyClient() });
    if (!await require('../src/services/docx-engine/soffice').sofficeAvailable()) {
      assert.equal(result.ok, false);
      assert.equal(result.buffer, undefined);
      assert.match(result.message, /portada/);
      continue;
    }
    assert.equal(result.ok, true, result.message);
    const output = read(result.buffer);
    assert.ok(output.xml.endsWith(suffix));
    if (instruction !== YEAR) assert.equal(output.paragraphs[0].text, intro.text);
    else assert.deepEqual(output.paragraphs.slice(0, 9).map((item) => item.text),
      source.paragraphs.slice(0, 9).map((item) => item.text.replace('Lima, 2024', 'Lima')));
    const { rendered, pagesAfter, pagesBefore } = result.verification.report;
    assert.equal(rendered, true);
    assert.equal(pagesAfter, pagesBefore - Number(instruction !== YEAR));
  }
});

test('the year alone is removed from a long Word cover, preserving split styles, study dates, body and other parts', async () => {
  const original = fixture(start + date + page + body.repeat(420));
  assert.equal(reviewSnapshot(original), null, 'larger than the full-model review window');
  const client = emptyClient();
  const result = await edit(original, YEAR, { client, render: thesisRenderer(original, YEAR, introText.repeat(420)) });
  assert.equal(result.ok, true, result.message);
  assert.equal(client.calls.length, 0);
  assert.equal(result.verification.ok, true);
  assert.equal(result.verification.report.intent.passed, true);
  assert.equal(xml(result.buffer), xml(original).replace('Trujillo, 20', 'Trujillo').replace('>26</w:t>', '></w:t>'));
  assert.deepEqual(result.verification.report.changedParts, [PART]);
  for (const name of ['word/header1.xml', 'word/media/logo.png']) {
    assert.deepEqual(new PizZip(result.buffer).file(name).asNodeBuffer(), new PizZip(original).file(name).asNodeBuffer());
  }
});

test('whole cover and its separator disappear, the first body paragraph and table survive exactly', async () => {
  const cover = start + '<w:tbl><w:tr><w:tc>' + date + '</w:tc></w:tr></w:tbl>';
  const keep = body + '<w:tbl><w:tr><w:tc>' + p('2026') + '</w:tc></w:tr></w:tbl>';
  const client = emptyClient();
  for (const [end, next] of [
    [page, keep],
    ['<w:p><w:pPr><w:sectPr/></w:pPr></w:p>', keep],
    ['', keep.replace('<w:p>', '<w:p><w:pPr><w:pageBreakBefore/></w:pPr>')],
    ['', keep.replace('<w:r>', '<w:r><w:br w:type="page"/>')],
  ]) {
    const original = fixture(cover + end + next);
    const result = await edit(original, COVER, { client, render: thesisRenderer(original, COVER, introText + ' 2026') });
    assert.equal(result.ok, true, result.message);
    assert.equal(xml(result.buffer), xml(fixture(next.replace('<w:pageBreakBefore/>', '').replace('<w:br w:type="page"/>', ''))));
    assert.equal(result.filename, 'Tesis (editado).docx');
  }
  assert.equal(client.calls.length, 0);
});

test('no unbounded deletion, lone body year, ambiguous years, protected content or empty body', async () => {
  const title = 'PROYECTO DE INVESTIGACIÓN 2023–2026';
  for (const [text, instruction, first = coverText] of [
    [start + date + body, COVER, coverText + ' ' + introText],
    [start + page + body, YEAR, title],
    [start + p('2025') + p('2026') + page + body, YEAR, title + ' 2025 2026'],
    [start + date + p('2025') + page + body, YEAR, coverText + ' 2025'],
    [p('I. INTRODUCCIÓN') + p('Texto del primer capítulo') + page + body, COVER, 'I. INTRODUCCIÓN Texto del primer capítulo'],
    [p('1. Planteamiento del problema') + page + body, COVER, '1. Planteamiento del problema'],
    [start + p('2025') + page, COVER, title + ' 2025'],
    [start + '<w:del>' + date + '</w:del>' + page + body, COVER],
    [start + '<w:ins>' + date + '</w:ins>' + page + body, YEAR],
    [start + '<w:p><w:bookmarkStart w:id="1"/></w:p>' + page + body + '<w:p><w:bookmarkEnd w:id="1"/></w:p>', COVER],
  ]) {
    const result = await edit(fixture(text), instruction, { render: async () => renderPages(first, introText) });
    assert.equal(result.ok, false);
    assert.equal(result.status, 'needs_input');
    assert.equal(result.buffer, undefined);
    assert.match(result.message, /portada|carátula/i);
    assert.doesNotMatch(result.message, /Necesito un dato más/);
  }
});

test('an inline logo surrounded by page-one text belongs to the cover, a boundary or floating logo is ambiguous', async () => {
  const logo = '<w:p xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:r><w:drawing><wp:inline/></w:drawing></w:r></w:p>';
  const original = fixture(start + logo + date + body);
  const edited = await edit(original, RETURN_WORD, { render: thesisRenderer(original, COVER) });
  assert.equal(edited.ok, true, edited.message);
  assert.equal(xml(edited.buffer), xml(fixture(body)));
  for (const ambiguous of [start + date + logo, start + logo.replace('wp:inline', 'wp:anchor') + date]) {
    const source = fixture(ambiguous + body);
    const blocked = await edit(source, RETURN_WORD, { render: thesisRenderer(source, COVER) });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.buffer, undefined);
  }
});

test('a missing separator can be proved by actual page text, never by a stale cached break', async () => {
  const original = fixture(start + date + body);
  const before = renderPages(coverText, introText);
  const after = renderPages(before.pageTexts[1]);
  const result = await edit(original, 'Elimina la carátula', { render: async (b) => b === original ? before : after });
  assert.equal(result.ok, true, result.message);
  assert.equal(xml(result.buffer), xml(fixture(body)));
  const later = fixture(start + date + body + page + p('Metodología'));
  const implicit = await edit(later, COVER, { render: async (bytes) => bytes === later
    ? renderPages(...before.pageTexts, 'Metodología') : renderPages(before.pageTexts[1], 'Metodología') });
  assert.equal(implicit.ok, true, implicit.message);
  assert.equal(xml(implicit.buffer), xml(fixture(body + page + p('Metodología'))));
  const stale = fixture(start + '<w:p><w:r><w:lastRenderedPageBreak/></w:r></w:p>' + date + body);
  assert.equal((await edit(stale, COVER)).ok, false);
});

test('a later manual break cannot authorize losing the first chapter without a page map', async () => {
  const chapter = p('1. Planteamiento del problema') + p('Este contenido debe conservarse.');
  const original = fixture(start + date + chapter + page + p('2. Metodología'));
  for (const render of [null, async () => ({ pages: 3, text: 'Sin separación de páginas.' })]) {
    for (const request of [COVER, YEAR]) {
      const result = await edit(original, request, { render });
      assert.equal(result.ok, false);
      assert.equal(result.buffer, undefined);
      assert.match(result.message, /portada/);
    }
  }
  const second = '1. Planteamiento del problema Este contenido debe conservarse.';
  const render = async (b) => b === original ? renderPages(coverText, second, '2. Metodología') : renderPages(second, '2. Metodología');
  const verified = await edit(original, COVER, { render });
  assert.equal(verified.ok, true, verified.message);
  assert.equal(xml(verified.buffer), xml(fixture(chapter + page + p('2. Metodología'))));
});

test('incorrect rendered results and negative visual checks block delivery even for precise cover edits', async () => {
  const original = fixture();
  const before = renderPages(coverText, introText);
  for (const [instruction, after] of [
    [YEAR, before], [COVER, before], [COVER, renderPages('Otra página')], [YEAR, renderPages('Trujillo')],
    [COVER, { pages: 1, text: 'Sin datos de paginación' }],
  ]) {
    const result = await edit(original, instruction, { render: async (b) => b === original ? before : after });
    assert.equal(result.ok, false);
    assert.equal(result.buffer, undefined);
  }
  let seen;
  const refused = await edit(original, COVER, { render: async (b) => b === original ? before : renderPages(before.pageTexts[1]),
    visualVerify: async (options) => { seen = options; return { ok: false, checksOk: false }; } });
  assert.equal(seen?.removedCoverPage, true);
  assert.equal(refused.ok, false);
  assert.equal(refused.buffer, undefined);
});

test('chat delivers a verified downloadable Word for a fresh upload and for a follow-up after a summary', async () => {
  const upload = { id: 'upload1', userId: 'owner', originalName: 'Proyecto.docx', path: 'doc.docx' };
  const original = fixture();
  const prisma = {
    file: { findMany: async ({ where }) => where.userId === upload.userId && where.id.in.includes(upload.id) ? [upload] : [] },
    message: { findMany: async () => [{ role: 'ASSISTANT', content: 'Resumen en dos párrafos.' },
      { role: 'USER', content: 'Resume', files: [{ id: upload.id, filename: upload.originalName }] }] },
  };
  for (const [fileIds, instruction] of [[[upload.id], COVER], [[], YEAR], [[upload.id], RETURN_WORD]]) {
    const saved = [];
    const deps = {
      env: { NODE_ENV: 'test' }, artifactDir: require('node:os').tmpdir(),
      extractFileIds: (files) => (files || []).map((f) => f.id),
      readSourceBuffer: async () => ({ buffer: original, cleanup: async () => {} }),
      docxEngine: { docxEngineEnabled: () => true, editWordDocument: (args) => editWordDocument({
        ...args, render: thesisRenderer(original, instruction === YEAR ? YEAR : COVER),
      }) },
      saveArtifact: (input) => {
        saved.push(input);
        return { ...input, format: 'docx', id: 'abcdef', downloadUrl: '/api/agent/artifact/abcdef', sizeBytes: Buffer.from(input.base64, 'base64').length };
      },
    };
    const result = await runChatDocumentEdit({ prisma, userId: 'owner', chatId: 'chat', fileIds, instruction,
      llm: { client: instruction === RETURN_WORD ? null : emptyClient(), model: 'selected' }, deps });
    assert.equal(result.ok, true, result.message);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].ownerUserId, 'owner');
    assert.equal(saved[0].validation.documentEdit.sourceFileId, upload.id);
    const [file] = toAssistantFiles(result.artifacts);
    assert.equal(file.validation.passed, true);
    assert.equal(file.downloadUrl, '/api/agent/artifact/abcdef');
    const content = createDocxSession(Buffer.from(saved[0].base64, 'base64')).model(PART).paragraphs.map((x) => x.text);
    assert.equal(content[0], instruction === YEAR ? 'PROYECTO DE INVESTIGACIÓN 2023–2026' : 'INTRODUCCIÓN');
    assert.ok(content.includes('El estudio abarca de 2023 a 2026.'));
  }
});
