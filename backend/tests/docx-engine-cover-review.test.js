'use strict';

// What the review of «agrega la portada» found: data that is not the
// document's, covers that could not be replaced, and phrases read as something
// else. One case per defect.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const PizZip = require('pizzip');
const { editWordDocument } = require('../src/services/docx-engine');
const { coverAddRequest, wantsCover } = require('../src/services/docx-engine/cover-request');
const { runChatDocumentEdit } = require('../src/services/document-editor/chat-document-editor');
const { p, run, BREAK, PAGE, SECTION, word, xml, render, block, chatModel, cover, edit, onlyTheCoverWasAdded } = require('./helpers/word-chat-model.cjs');

const ASK = 'agrega la portada';
const TITLE = 'Gestión de la seguridad en una constructora de Sicuani';
const centred = (text) => p(text, '<w:pPr><w:jc w:val="center"/></w:pPr>');
const table = (...rows) => `<w:tbl><w:tblPr/><w:tblGrid>${rows[0].map(() => '<w:gridCol w:w="2500"/>').join('')}</w:tblGrid>${rows.map((cells) =>
  `<w:tr>${cells.map((text) => `<w:tc><w:tcPr><w:tcW w:w="2500" w:type="dxa"/></w:tcPr>${p(text)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`;
const asksOnly = () => chatModel(() => '¿Me das el título, el autor y la universidad?');
/** The text of the page that was added. */
async function addedCover(body, instruction, data, options = {}) {
  const original = word(body, options.section);
  const out = await edit(original, instruction, data ? chatModel(cover(data)) : asksOnly(), options);
  assert.equal(out.ok, true, out.message);
  const added = onlyTheCoverWasAdded(original, out.buffer);
  return { out, added, lines: [...added.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]) };
}
const has = (lines, ...wanted) => { for (const text of wanted) assert.ok(lines.includes(text), `${text} | ${lines.join(' · ')}`); };
const lacks = (lines, pattern) => assert.ok(!lines.some((line) => pattern.test(line)), `${pattern} | ${lines.join(' · ')}`);

test('a new cover, a change of the one there is, another file, another place and a question are five different things', () => {
  const kind = (text) => { const request = coverAddRequest(text); return request && [request.replace && 'replace', request.otherEdits && 'rest'].filter(Boolean).join('+'); };
  const expect = (value, phrases) => { for (const text of phrases) assert.equal(kind(text), value, text); };
  expect('', ['nesecito una portada para mi tesis', 'dame una portada para mi tesis', 'me haces la portada', 'haceme la portada', 'mi tesis no tiene portada', 'al documento le falta la portada',
    'quiero que mi tesis tenga caratula', 'portada para mi tesis', 'dame el word con portada', 'agrgale una portada a mi tesis', '¿puedes agregar la portada?', 'agrega la portada al inicio', 'agrega la portada con el logo de la universidad']);
  expect('rest', ['agrega portada e indice', 'agrega la portada, corrige la ortografia', 'agrega la portada. corrige la ortografia', 'ponle portada, numero de paginas y encabezado',
    'ponle portada y formato apa 7', 'agrega la portada y completa las conclusiones']);
  expect('replace', ['quita la portada y pon una nueva', 'elimina la portada y crea otra', 'cambia la portada por una mas bonita', 'agrega una nueva portada', 'quiero una portada nueva', 'reemplaza la portada y pon mi nombre Ana Torres']);
  expect(null, [
    // the cover that is already there
    'agrega a la portada mi nombre Ana Torres', 'agregale a la portada el codigo 20201234', 'ponle a la portada el logo', 'pon la portada en negrita', 'haz la portada mas bonita',
    // another file, or a cover of something else
    'hazme solo la portada en un word aparte', 'hazme la portada en otro word', 'crea la portada en un archivo nuevo', 'hazme una portada en ppt', 'crea una portada en pdf', 'haz una portada para mi negocio',
    'create a cover letter for a data analyst job', 'hazme una cover letter', 'make a cover photo for facebook',
    // another place
    'agrega una caratula antes del capitulo 2', 'agrega una caratula para los anexos', 'agrega una portada para cada capitulo', 'agrega una portada al final', 'agrega una hoja de presentacion despues de la portada',
    // questions
    'necesito una portada para mi tesis, que datos debe llevar?', 'quiero hacer una portada, como la hago?', 'falta la portada?', 'puedes crear portadas?', 'quiero una portada, que me recomiendas?']);
  const started = Date.now();
  for (const text of [`necesito ${'una portada '.repeat(4000)}`, `quita la portada ${'y pon '.repeat(4000)}`, `¿${'falta la portada '.repeat(3000)}?`, `cambia la portada por ${'una mas '.repeat(4000)}`]) { coverAddRequest(text); wantsCover(text, text); }
  assert.ok(Date.now() - started < 500, 'linear on long messages');
});

test('a heading or a figure of a table is never the author, the company or the city', async () => {
  const quotes = centred(TITLE) + table(['Empresa', 'Precio', 'Plazo'], ['Hierros del Sur', '4500', '10 días'], ['Aceros Lima', '4700', '8 días']) + p('Se recomienda la primera.');
  const { lines } = await addedCover(quotes, `${ASK}, soy Rosa Quispe Mamani`, { title: TITLE, authors: ['Rosa Quispe Mamani'] });
  has(lines, TITLE, 'Rosa Quispe Mamani');
  lacks(lines, /Precio|Hierros|Plazo/);
  const group = centred(TITLE) + table(['Integrantes', 'Código', 'Participación'], ['Juan Pérez Rojas', '2020114', '100%'], ['Ana Soto Vega', '2020115', '100%']);
  const team = await addedCover(group, ASK, { title: TITLE, authors: ['Juan Pérez Rojas', 'Ana Soto Vega'] });
  has(team.lines, 'Juan Pérez Rojas', 'Ana Soto Vega');
  lacks(team.lines, /Código|Participación|2020114/);
});

test('who wrote a cited study, a table or the book is not who wrote the document', async () => {
  const cited = centred(TITLE) + p('Tesista: Rosa Quispe Mamani') + p('1. Introducción') + p('Tabla 1. Accidentes por año') + p('Elaborado por: Juan Ramírez Soto') + p('Autor: Pedro Salas Rojas') + p('Año: 2019');
  const { lines } = await addedCover(cited, ASK, null);
  has(lines, 'Rosa Quispe Mamani', '[Año]');
  lacks(lines, /Ramírez|Salas|2019/);
  const book = centred('Análisis literario de Cien años de soledad') + p('Autor: Gabriel García Márquez') + p('Editorial: Sudamericana') + p('Género: Novela') + p('Año: 1967') + p('Resumen de la obra.');
  const report = await addedCover(book, ASK, { title: 'Análisis literario de Cien años de soledad' });
  has(report.lines, '[Nombre y apellidos]');
  lacks(report.lines, /García|1967/);
});

test('initials that spell an everyday word do not let an invented name through', async () => {
  const { lines } = await addedCover(centred(TITLE) + p('La obra se hizo en la ciudad.'), 'agrega una portada', { title: TITLE, authors: ['Luis Alvarado', 'Elena Núñez'], institution: 'Universidad Nacional Abierta' });
  lacks(lines, /Alvarado|Núñez|Abierta/);
  has(lines, '[Nombre y apellidos]');
});

test('the title keeps to the document: no invented city or year, no section heading in its place', async () => {
  const text = p('La seguridad en obra reduce los accidentes de los trabajadores de la constructora.') + p('Los accidentes detienen la obra.');
  const invented = await addedCover(text, ASK, { title: 'Seguridad en obra y accidentes de los trabajadores, Arequipa, 2024' });
  lacks(invented.lines, /Arequipa|2024/);
  const chapter = await addedCover(centred('Introducción') + text, ASK, { title: 'Introducción' });
  has(chapter.lines, '[Título del trabajo]');
  assert.ok(chapter.out.verification.report.intent.missing_information.includes('título del trabajo'));
});

test('a plan has no adviser or university gaps, and a group of twelve is printed whole', async () => {
  const plan = centred('Plan comercial de Inversiones Andinas') + p('Doce asesores de ventas visitarán a los clientes. Según el Instituto Nacional de Estadística, el sector creció.');
  const business = await addedCover(plan, ASK, { title: 'Plan comercial de Inversiones Andinas' });
  lacks(business.lines, /asesor|universidad/i);
  has(business.lines, '[Nombre y apellidos]', '[Fecha]');
  const names = ['Ana Soto', 'Bruno Lara', 'Carla Peña', 'Diego Mora', 'Elsa Ríos', 'Fabio Luna', 'Gina Paz', 'Hugo Vera', 'Irene Gil', 'Jorge Cano', 'Katia Díaz', 'Luis Roca'];
  const team = await addedCover(centred(TITLE) + p(`Integrantes: ${names.join('; ')}`), ASK, { title: TITLE, authors: names });
  has(team.lines, ...names);
});

test('what the user typed with a slip is used as corrected', async () => {
  const { lines } = await addedCover(centred(TITLE), `${ASK}, soy ana ruis, facultad de ing. industrial`, { title: TITLE, authors: ['Ana Ruiz'], units: ['Facultad de Ingeniería Industrial'] });
  has(lines, 'Ana Ruiz', 'Facultad de Ingeniería Industrial');
});

test('the labels follow the document: its language, its script and what it calls the teacher', async () => {
  const english = await addedCover(centred('The impact of social media on academic performance') + p('This paper is about the use of the networks by the students and the effects of that use on the grades of the class.'),
    'add a cover page to this document', { title: 'The impact of social media on academic performance' });
  has(english.lines, 'Presented by', '[Full name]', '[Date]');
  const russian = await addedCover(centred('Безопасность труда на предприятиях') + p('Автор: Иван Сергеевич Петров') + p('Москва 2026'), ASK, { title: 'Безопасность труда на предприятиях', authors: ['Иван Сергеевич Петров'], place: 'Москва', date: '2026' });
  has(russian.lines, 'Иван Сергеевич Петров', 'Москва', '2026');
  const school = await addedCover(centred('La célula y sus partes') + p('Profesor: Mario Quispe Ccama') + p('Una consultora que asesora a sus residentes ayudó con el trabajo.'), ASK, { title: 'La célula y sus partes', advisors: ['Mario Quispe Ccama'] });
  has(school.lines, 'Profesor', 'Mario Quispe Ccama');
  lacks(school.lines, /Asesora/);
});

test('a gap reads like the rest of the cover once it is filled, and the page keeps its spacing', async () => {
  const { added, out } = await addedCover(centred(TITLE), `${ASK} con el logo de la universidad`, { title: TITLE });
  assert.doesNotMatch(added.replace(/<w:color w:val="000000"\/>/g, ''), /<w:color/);
  assert.match(added, /<w:contextualSpacing w:val="0"\/>/, 'Normal may say «no space between paragraphs of the same style»');
  assert.match(added, />\[Logo de la institución\]</);
  assert.match(out.summary, /entre corchetes[\s\S]*«completa la portada con mi nombre/);
  assert.match(out.message || out.verification.report.intent.missing_information.join(), /insértalo en ese espacio desde Word/);
});

test('«Página 1 de 4»: the summary says the total now counts the cover', async () => {
  const zip = new PizZip(word(centred(TITLE) + p('Detalle')));
  zip.file('word/footer1.xml', zip.file('word/footer1.xml').asText().replace('</w:fldSimple>', '</w:fldSimple><w:r><w:t> de </w:t></w:r><w:fldSimple w:instr=" NUMPAGES "><w:r><w:t>2</w:t></w:r></w:fldSimple>'));
  const out = await edit(zip.generate({ type: 'nodebuffer' }), ASK, chatModel(cover({ title: TITLE })));
  assert.match(out.summary, /el total «de N» ahora cuenta también la portada/);
});

const BODY = p('INTRODUCCIÓN') + p('Los accidentes detienen la obra.') + BREAK + p('Conclusiones');
test('the cover it added can be taken off again, and replaced without leaving two', async () => {
  const original = word(centred(TITLE) + p('Tesista: Rosa Quispe Mamani') + BREAK + BODY);
  const first = await edit(original, ASK, asksOnly());
  assert.equal(first.ok, true, first.message);
  assert.match((await edit(first.buffer, ASK, asksOnly())).message, /ya empieza con una portada/);
  const removed = await edit(first.buffer, 'quita la portada', asksOnly());
  assert.equal(removed.ok, true, removed.message);
  assert.equal(xml(removed.buffer), xml(original));
  const again = await edit(first.buffer, 'reemplaza la portada y pon mi nombre Ana Torres Quispe', chatModel(cover({ title: TITLE, authors: ['Ana Torres Quispe'] })));
  assert.equal(again.ok, true, again.message);
  const pages = (await render(again.buffer)).pageTexts;
  assert.equal(pages.length, (await render(first.buffer)).pageTexts.length);
  assert.match(pages[0], /Ana Torres Quispe/);
  assert.equal(xml(again.buffer).split('<w:pgNumType w:start="0"/>').length, 2, 'one cover');
});

test('covers with few academic signs are replaced too; the numbers of the other pages stay', async () => {
  const covers = {
    apa: centred('Impacto de las redes sociales en el rendimiento') + centred('Ana Torres Vega') + centred('Facultad de Psicología, Universidad de Lima') + centred('PSI-204: Métodos de investigación') + centred('Dr. Carlos Medina Prado') + centred('12 de octubre de 2025'),
    minimal: centred('La gestión del agua en la cuenca') + centred('Ana Torres') + centred('Lima, 2026'),
    company: centred('CONSTRUCTORA LOS ANDES') + centred('Informe de seguridad en obra') + centred('Elaborado por: Luis Rojas Diaz') + centred('Marzo de 2026'),
  };
  const numbered = `<w:sectPr>${PAGE}<w:pgNumType w:start="1"/></w:sectPr>`;
  for (const [name, old] of Object.entries(covers)) {
    const original = word(old + BREAK + BODY, numbered);
    const out = await edit(original, 'reemplaza la portada', asksOnly());
    assert.equal(out.ok, true, `${name}: ${out.message}`);
    const [before, after] = [await render(original), await render(out.buffer)];
    assert.equal(after.pages, before.pages, name);
    assert.deepEqual(after.pageTexts.slice(1), before.pageTexts.slice(1), name);
    // The old cover was page 1 of this section; the text was page 2 and still is.
    assert.match(xml(out.buffer), /<w:pgNumType w:start="1"\/><w:cols[\s\S]*<w:pgNumType w:start="2"\/>/, name);
  }
});

test('the approval page of the jury is not a cover: the cover goes before it and it stays', async () => {
  const approval = centred('HOJA DE APROBACIÓN DEL JURADO') + centred('Universidad Andina del Cusco') + centred('Facultad de Ingeniería') + centred('Autor: Rosa Quispe Mamani') + centred('Asesor: Mg. Luis Huamán Soto') + BREAK;
  const { lines } = await addedCover(approval + BODY, ASK, { title: TITLE });
  assert.ok(lines.length > 3);
});

test('«reemplaza la portada» is only offered when it can be done', async () => {
  const academic = centred('UNIVERSIDAD ANDINA DEL CUSCO') + centred('TESIS') + centred(TITLE) + centred('Autor: Rosa Quispe Mamani') + centred('Asesor: Mg. Luis Huamán Soto') + centred('Cusco, 2026');
  const plain = await edit(word(academic + BREAK + BODY), ASK, asksOnly());
  assert.match(plain.message, /escribe «reemplaza la portada»/);
  // «Primera página diferente» with a header of its own.
  const own = SECTION.replace('<w:footerReference', '<w:headerReference w:type="first" r:id="rId9"/><w:footerReference').replace('</w:sectPr>', '<w:titlePg/></w:sectPr>');
  const linked = await edit(word(academic + BREAK + BODY, own), ASK, asksOnly());
  assert.equal(linked.ok, false);
  assert.match(linked.message, /ya empieza con una portada[\s\S]*bórrala en Word y pídeme una nueva/);
});

/** Two uploads in one chat, edited through the route the composer uses. */
async function chatEdit({ instruction, files, model, history = [] }) {
  const uploads = files.map(({ name }, i) => ({ id: `upload${i}`, userId: 'owner', originalName: name, path: name }));
  const saved = [];
  const result = await runChatDocumentEdit({
    prisma: { file: { findMany: async ({ where }) => uploads.filter((row) => where.id.in.includes(row.id)) }, message: { findMany: async () => history } },
    userId: 'owner', chatId: 'chat', fileIds: uploads.map((row) => row.id), instruction, onEvent: () => {},
    llm: { client: model.plain, model: 'gpt-6-luna', provider: 'OpenAI', toolCallMode: 'prompted' },
    deps: {
      env: { NODE_ENV: 'test' }, artifactDir: os.tmpdir(), extractFileIds: (list) => (list || []).map((file) => file.id),
      readSourceBuffer: async (row) => ({ buffer: files[uploads.findIndex((other) => other.id === row.id)].buffer, cleanup: async () => {} }),
      docxEngine: { ...require('../src/services/docx-engine'), docxEngineEnabled: () => true, editWordDocument: (args) => editWordDocument({ ...args, render }) },
      saveArtifact: (input) => { saved.push(input); return { ...input, format: 'docx', id: `abcdef${saved.length}`, downloadUrl: '/x', sizeBytes: 1 }; },
    },
  });
  return { result, saved: saved.map((input) => ({ name: input.filename, buffer: Buffer.from(input.base64, 'base64') })) };
}

test('two Word files: the cover goes on the one named, with the data of the other, which is not touched', async () => {
  const thesis = { name: 'tesis.docx', buffer: word(centred(TITLE) + BODY) };
  const data = { name: 'datos.docx', buffer: word(p('Universidad: Universidad Andina del Cusco') + p('Tesista: Rosa Quispe Mamani') + p('Asesor: Mg. Luis Huamán Soto')) };
  const model = chatModel(cover({ title: TITLE, institution: 'Universidad Andina del Cusco', authors: ['Rosa Quispe Mamani'], advisors: ['Mg. Luis Huamán Soto'] }));
  const { result, saved } = await chatEdit({ instruction: 'agrega la portada a tesis.docx con los datos de datos.docx', files: [thesis, data], model });
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(saved.map((file) => file.name), ['tesis-editado.docx']);
  const added = onlyTheCoverWasAdded(thesis.buffer, saved[0].buffer);
  for (const text of ['Universidad Andina del Cusco', 'Rosa Quispe Mamani', 'Mg. Luis Huamán Soto']) assert.ok(added.includes(`>${text}<`), text);
});

test('a cover is never added on the model’s own account', async () => {
  const original = word(centred(TITLE) + p('El estudio se hiso en Lima.'));
  for (const instruction of ['no le pongas portada, solo corrige la ortografia', 'corrige la ortografia']) {
    let turn = 0;
    const steps = [block('insert_cover', { title: TITLE }), `${block('replace_text', { find: 'hiso', replace: 'hizo' })}\n${block('finish', { status: 'done', summary: 'Corregí «hizo».', expected_values: ['hizo'] })}`];
    const out = await edit(original, instruction, chatModel((system) => (/Revisa una edición/.test(system) ? block('review_document_edit', { passed: true, issues: [], missing_information: [] }) : steps[Math.min(turn++, 1)])));
    assert.equal(out.ok, true, out.message);
    assert.equal((await render(out.buffer)).pages, 1, instruction);
    assert.match(xml(out.buffer), /se hizo en Lima/);
  }
  assert.equal(wantsCover('sí, agrégala', 'agrega la portada'), true, 'said in an earlier message');
  assert.equal(wantsCover('mi word no tiene portada, agrégala'), true);
});
