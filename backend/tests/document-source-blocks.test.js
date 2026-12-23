'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const PizZip = require('pizzip');
const { load } = require('cheerio');
const { parseCsv } = require('../src/utils/csv');
const { runAdvancedDocumentPipeline, validateDocument, INTERNAL } =
  require('../src/services/document-pipeline/advanced-document-pipeline');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'answer-conversion-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const table = [
  '| Equipo | Límite | Estado |',
  '|:---|---:|:---:|',
  '| Uno \\| Dos | 37 | |',
  '| "Sur" | 0 | A & B |',
].join('\n');
const sample = [
  '# Informe Nimbo 29', '', '## Registro', '',
  table, '', 'Ámbito | Prueba | Texto', 'Otra | frase | libre', '',
  '3. Paso de prueba', '4. Paso final', '',
  '~~~html', '<b>Prueba</b>', '    <i>interna</i>', '~~~',
].join('\n');
const render = (format, suppliedContent = sample) => runAdvancedDocumentPipeline({
  format, prompt: 'Convierte la respuesta conservando sus datos', outputDir: root,
  suppliedContent, storeByCaller: true, maxRepairAttempts: 0,
});
const rows = [['Equipo', 'Límite', 'Estado'], ['Uno | Dos', '37', ''], ['"Sur"', '0', 'A & B']];
function checkTampering(result, buffer, check) {
  const plan = result.plan;
  const expected = INTERNAL.expectedFor(plan.format, plan.template, plan.complexity, plan);
  const validation = validateDocument({ format: plan.format, buffer, expected });
  assert.equal(validation.checks[check], false);
  assert.equal(validation.hasBlockingFailure, true);
  assert.equal(validation.passed, false);
}

test('Word readback distinguishes ordered fields and text from structural success', async () => {
  const result = await render('docx');
  const zip = new PizZip(result.buffer);
  const xml = zip.file('word/document.xml').asText();
  const $ = load(xml, { xml: true });
  assert.equal(result.validation.checks.intactBody, true);
  assert.equal($('w\\:tbl').length, 1);
  assert.deepEqual($('w\\:tr').toArray().map(row => $(row).children('w\\:tc').toArray()
    .map(cell => $(cell).text())), rows);
  const lines = $('w\\:body > w\\:p').toArray().map(p => $(p).text());
  assert.equal(lines.filter(s => s === 'Informe Nimbo 29').length, 1);
  assert.deepEqual(lines.slice(0, 2), ['Informe Nimbo 29', 'Registro']);
  for (const line of ['3. Paso de prueba', '4. Paso final', '<b>Prueba</b>', '    <i>interna</i>']) {
    assert.ok(lines.includes(line), line);
  }
  for (const change of [
    xml.replace('>37<', '>38<'),
    xml.replace('3. Paso de prueba', '4. Paso final'),
    xml.replace('Uno | Dos', 'Dos | Uno'),
    xml.replace('    &lt;i&gt;', '&lt;i&gt;'),
  ]) {
    assert.notEqual(change, xml);
    zip.file('word/document.xml', change);
    checkTampering(result, zip.generate({ type: 'nodebuffer' }), 'intactBody');
  }
});

test('a Word conversion rejects unrelated prefixed paragraphs and a changed cover', async () => {
  const result = await render('docx');
  const zip = new PizZip(result.buffer);
  const xml = zip.file('word/document.xml').asText();
  const extra = '<w:p><w:r><w:t>Añadido 83</w:t></w:r></w:p>';
  for (const change of [
    xml.replace('<w:body>', '<w:body>' + extra),
    xml.replace('Informe Nimbo 29', 'Informe Nimbo 19'),
    xml.replace(/(<\/w:p>)/, '$1' + extra),
  ]) {
    assert.notEqual(change, xml);
    zip.file('word/document.xml', change);
    checkTampering(result, zip.generate({ type: 'nodebuffer' }), 'intactBody');
  }
});

test('an explicit title alone stays a single title on conversion', async () => {
  for (const format of ['docx', 'html', 'md', 'pdf']) {
    const result = await render(format, '# Ficha 37');
    assert.ok(result.validation.passed, format);
    let text = result.buffer.toString();
    if (format === 'docx') text = new PizZip(result.buffer).file('word/document.xml').asText();
    if (format === 'html') text = load(text)('main').text();
    if (format === 'pdf') text = (await require('pdf-parse')(require('../src/utils/pdf-js-input').toPdfJsData(result.buffer))).text;
    assert.equal(text.split('Ficha 37').length, 2, format);
    assert.ok(!text.includes('Contenido'), format);
  }
});

test('copying an answer with references keeps both the reference text and the verified source', async () => {
  for (const format of ['docx', 'html']) {
    const result = await runAdvancedDocumentPipeline({
      format, prompt: 'Convierte el contenido', suppliedContent: sample, outputDir: root, storeByCaller: true,
      referenceFiles: [{ id: 'ref-1', name: 'Prueba.txt', extractedText: 'Reporte de estaciones NIM-910' }],
    });
    assert.equal(result.validation.checks.intactBody, true);
    assert.equal(result.validation.passed, true);
    const text = format === 'docx' ? new PizZip(result.buffer).file('word/document.xml').asText() : result.buffer.toString();
    assert.match(text, /NIM-910/);
    assert.match(text, /Uno \| Dos/);
  }
});

test('Markdown readback catches extra text even if the original is an exact suffix', async () => {
  for (const original of [sample, 'Una propuesta de trabajo.']) {
    const result = await render('md', original);
    checkTampering(result, Buffer.from('# Ajeno\n\n' + result.buffer.toString()), 'intactBody');
  }
});

test('HTML readback checks the title, paragraphs, code, heading and bullet order', async () => {
  const result = await render('html', sample + '\n- Lima\n- Puno\n');
  const text = result.buffer.toString();
  for (const change of [
    text.replace('<h1>', '<h1>Ajeno '),
    text.replace('<h2>', '<h2>Otro '),
    text.replace('<p>', '<p>Ajeno</p><p>'),
    text.replace('<pre ', '<pre>Ajeno</pre><pre '),
    text.replace('<li>Lima</li><li>Puno</li>', '<li>Puno</li><li>Lima</li>'),
    text.replace('    &lt;i&gt;', '&lt;i&gt;'),
  ]) {
    assert.notEqual(change, text);
    checkTampering(result, Buffer.from(change), 'intactBody');
  }
});

test('HTML displays inert code and rejects a changed table in valid markup', async () => {
  const result = await render('html');
  const html = result.buffer.toString();
  const $ = load(html);
  assert.equal($('table').length, 1);
  assert.equal($('tbody td').first().text(), 'Uno | Dos');
  assert.equal($('pre code').text(), '<b>Prueba</b>\n    <i>interna</i>');
  assert.equal($('main b, main i, script').length, 0);
  assert.equal(result.validation.checks.intactRows, true);
  checkTampering(result, Buffer.from(html.replace('>37<', '>38<')), 'intactRows');
});

test('HTML indexes the original outer headings, escapes link text and preserves nested headings', async () => {
  const body = '# Informe\n## A & B\nUno\n### Detalle\nDos\n## <img src=x>\nTres\n## A & B\nCuatro';
  const { buffer, validation } = await render('html', body);
  assert.equal(validation.passed, true);
  const $ = load(buffer.toString());
  assert.deepEqual($('nav a').toArray().map(a => [$(a).attr('href'), $(a).text()]), [
    ['#s0', 'A & B'], ['#s1', '<img src=x>'], ['#s2', 'A & B'],
  ]);
  assert.equal($('img').length, 0);
  assert.equal($('#s0 h3').text(), 'Detalle');
  assert.equal($('section').last().find('p').text(), 'Cuatro');
});

test('CSV cells are intact, Markdown remains verbatim and PDF has one title', async () => {
  const csv = await render('csv', table);
  assert.deepEqual(parseCsv(csv.buffer.toString(), { headers: false }).rows, rows);
  const md = await render('md');
  assert.equal(md.buffer.toString().trim(), sample);
  const pdf = await render('pdf');
  const { text } = await require('pdf-parse')(require('../src/utils/pdf-js-input').toPdfJsData(pdf.buffer));
  assert.equal(text.split('Informe Nimbo 29').length, 2);
  assert.match(text, /Uno\s*\|\s*Dos/);
  assert.match(text, /3\. Paso de prueba/);
  assert.match(text, /4\. Paso final/);
});

test('conversion handles two-column unwrapped tables, fenced data, checkboxes and escaped endings', () => {
  const parse = INTERNAL.parseSourceContentBlocks;
  assert.deepEqual(parse('Grupo | Ruta\n--- | ---\nSur | salida\\|')[0].rows, [['Sur', 'salida|']]);
  assert.deepEqual(parse('| A | B |\n| 3 | 4 |')[0].rows, [['3', '4']]);
  assert.deepEqual(parse('~~~md\n' + table + '\n~~~'), [{ type: 'code', text: table }]);
  assert.equal(parse('[x] Propuesta aprobada')[0].text, '[x] Propuesta aprobada');
  assert.equal(parse('~~~sh\necho listo')[0].text, '~~~sh\necho listo');
});

test('ambiguous or oversized source tables cannot become apparently valid exports', async () => {
  const invalid = [
    '| A | B |\n|---|---|\n| 1 |',
    '| A | B |\n|---|---|\n| 1 | 2 | 3 |',
    '| A | B |\n|---|---|---|\n| 1 | 2 |',
    '| A | B |\n|---|---|',
    '| A | |\n|---|---|\n| 1 | 2 |',
    '|A'.repeat(64) + '|\n' + '|---'.repeat(64) + '|\n' + '|0'.repeat(64) + '|',
    '| A | B |\n|---|---|\n' + '| 1 | 2 |\n'.repeat(2001),
  ];
  for (const sample of invalid) {
    assert.throws(() => INTERNAL.parseSourceContentBlocks(sample), { code: 'E_PARAMS' });
  }
  for (const format of ['docx', 'html', 'csv']) await assert.rejects(render(format, invalid[0]), { code: 'E_PARAMS' });
  await assert.rejects(render('csv', table.replace('37', '=3+4')), { code: 'E_PARAMS' });
  assert.deepEqual(fs.readdirSync(root), []);
});

test('an otherwise valid changed Word is stopped before delivery, not merely scored lower', async t => {
  const { Packer } = require('docx');
  const original = Packer.toBuffer;
  let changed = false;
  t.mock.method(Packer, 'toBuffer', async function (...args) {
    const input = await original.apply(this, args);
    const doc = new PizZip(input);
    const xml = doc.file('word/document.xml').asText();
    if (!xml.includes('>37<')) return input;
    doc.file('word/document.xml', xml.replace('>37<', '>38<'));
    changed = true;
    return doc.generate({ type: 'nodebuffer' });
  });
  await assert.rejects(render('docx'), error => error.code === 'E_PARAMS'
    && error.validation?.checks?.intactBody === false && error.validation?.checks?.table === true);
  assert.ok(changed);
  assert.deepEqual(fs.readdirSync(root), []);
});

test('a table pasted into the prompt becomes editable content, not a title or a template', async () => {
  for (const format of ['docx', 'pdf', 'md', 'html', 'csv']) {
    const prompt = 'Crea un ' + format + ' titulado «Informe de pedidos del norte» con esta tabla\n' + table;
    const result = await runAdvancedDocumentPipeline({ format, prompt, outputDir: root, storeByCaller: true });
    assert.equal(result.plan.title, 'Informe de pedidos del norte', format);
    assert.equal(result.plan.sourceContent, table);
    assert.doesNotMatch(result.plan.userRequest, /Uno|Dos|37/);
    assert.doesNotMatch(result.artifact.filename, /Uno|Dos|37/);
    assert.ok(!result.plan.draft);
    assert.ok(result.validation.passed);
    if (format === 'docx') {
      const xml = new PizZip(result.buffer).file('word/document.xml').asText();
      assert.match(xml, /Uno \| Dos/);
      assert.match(xml, />37</);
      assert.equal((xml.match(/<w:tc>/g) || []).length, 9);
    } else if (format === 'md') assert.ok(result.buffer.toString().endsWith(table));
    else if (format === 'csv') assert.deepEqual(parseCsv(result.buffer.toString(), { headers: false }).rows, rows);
    else if (format === 'pdf') {
      const pdf = await require('pdf-parse')(require('../src/utils/pdf-js-input').toPdfJsData(result.buffer));
      assert.match(pdf.text, /Uno \| Dos/);
      assert.match(pdf.text, /37/);
    } else assert.equal(load(result.buffer.toString())('tr').length, 3);
  }
});

test('copy detection leaves new calculations, analyses and transformations to their own flows', () => {
  const { buildPlan } = require('../src/services/document-pipeline/advanced-document-pipeline');
  for (const request of [
    'Analiza la tabla y genera un informe',
    'Crea un Word, ordena la tabla y agrega los totales',
    'Traduce esta tabla y genera un Word',
    'Crea un informe en Word titulado «Presupuesto» y analiza esta tabla',
    'Crea un Word sin tablas, calcula promedios',
  ]) {
    const plan = buildPlan({ format: 'docx', prompt: request + '\n' + table });
    assert.ok(!plan.sourceContent, request);
    assert.doesNotMatch(plan.title, /Uno|Dos|37|\|/);
  }
});

test('a file type mentioned in a data cell never overrides the requested format', async () => {
  const answer = await runAdvancedDocumentPipeline({
    prompt: 'Crea un PDF con esta tabla\n| Aplicación | Unidades |\n|---|---|\n| Excel | 12 |',
    outputDir: root, storeByCaller: true,
  });
  assert.equal(answer.plan.format, 'pdf');
  assert.equal(answer.buffer.toString('latin1', 0, 5), '%PDF-');
  assert.doesNotMatch(answer.plan.title, /Excel|12/);
  assert.ok(answer.events.some(e => e.message === 'Organizando el contenido original'));
});
