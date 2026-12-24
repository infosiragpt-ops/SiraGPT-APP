'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const PizZip = require('pizzip');
const F = require('./helpers/synthetic-word');
const { editWordDocument } = require('../src/services/docx-engine');
const { createDocxSession } = require('../src/services/docx-engine/session');
const { verifyEditedDocx } = require('../src/services/docx-engine/verify');
const { runChatDocumentEdit } = require('../src/services/document-editor/chat-document-editor');

const compound = 'Cambia la fecha del párrafo de 15 a 20 de mayo de 2027, cambia solo la celda Estado de Diagnóstico de Pendiente a Completado y añade una nota bajo la tabla: “Validar los hitos”. Conserva todo lo demás.';
const localOnly = { chat: { completions: { create: () => { throw new Error('Unexpected model call'); } } } };
const edit = (buffer, instruction, extra = {}) => editWordDocument({ buffer, instruction, render: null, client: localOnly, ...extra });

test('three independent contextual operations are atomic and checked against the reopened package', async () => {
  const input = F.word();
  const hash = F.digest(input);
  const stages = [];
  const result = await edit(input, compound, { onEvent: e => stages.push(e) });
  assert.equal(result.ok, true, result.message);
  const after = F.preserved(input, result.buffer, hash);
  const expected = F.defaultRows.map(r => [...r]);
  expected[1][1] = 'Completado';
  assert.deepEqual(after.tables, [expected]);
  assert.ok(after.xml.includes(F.date.replace('>15<', '>20<')));
  assert.ok(after.xml.includes(F.last));
  assert.ok(after.xml.includes(F.people));
  assert.match(after.xml, /<\/w:tbl><w:p>.*?Validar los hitos<\/w:t><\/w:r><\/w:p><w:p>/);
  assert.equal(result.verification.ok, true);
  assert.equal(result.changes.length, 3);
  assert.ok(stages.some(e => e.status === 'running'));
  assert.ok(stages.some(e => e.status === 'done'));
});

test('role headings locate the end of a group without borrowing titles or identifiers', async () => {
  for (const prompt of ['en el documeto word aggregate un autor mas que es Vera Cano Sol', 'Agrega una coautora: Vera Cano Sol', 'Incluye a Vera Cano Sol como autora']) {
    const input = F.word();
    const hash = F.digest(input);
    const r = await edit(input, prompt);
    assert.ok(r.ok, r.message);
    const out = F.preserved(input, r.buffer, hash);
    const name = out.paragraphs.indexOf('Vera Cano Sol');
    assert.equal(name, 4);
    assert.match(out.xml, /<w:b\/><w:i\/><\/w:rPr><w:t[^>]*>Vera Cano Sol/);
    assert.ok(out.xml.includes(F.author + F.identifier));
    assert.ok(out.xml.includes(F.advisor));
    assert.equal(out.nodes('hyperlink').length, 1);
    const again = await edit(r.buffer, prompt);
    assert.equal(again.status, 'no_changes_needed');
    assert.equal(again.buffer, undefined);
  }
});

test('date range wording with an elided year retains the explicit document context', async () => {
  const input = F.word(F.date.replace('mayo', 'marzo') + F.p(F.run('Cierre el 15 de marzo de 2027.')));
  const after = await edit(input, 'Cambia la fecha de inicio del 15 de marzo al 20 de abril de 2027 y conserva formato y contenido.');
  assert.ok(after.ok, after.message);
  const { paragraphs } = F.inspect(after.buffer);
  assert.deepEqual(paragraphs.slice(1), ['La fecha de inicio es el 20 de abril de 2027. Continúa sin cambios.', 'Cierre el 15 de marzo de 2027.']);
});

test('absent, duplicate, invalid, partial and protected targets never produce a copy', async () => {
  for (const [body, instruction] of [
    [F.people, 'Añade otro autor'],
    [F.people + F.people, 'Añade otro autor: Vera Cano Sol'],
    [F.advisor, 'Añade una autora: Vera Cano Sol'],
    [F.table(), 'Cambia solo la celda Estado de Diagnóstico de Iniciada a Finalizada'],
    [F.table() + F.table(), 'Cambia solo la celda Estado de Diagnóstico de Pendiente a Completado'],
    [F.date + F.table(), compound.replace('Diagnóstico', 'Otra fase')],
    [F.date, 'Cambia la fecha de inicio del 15 de mayo al 31 de abril de 2027'],
    [F.date + F.table(), 'Añade una nota bajo la tabla'],
  ]) {
    const src = F.word(body);
    const hash = F.digest(src);
    const r = await edit(src, instruction);
    assert.equal(r.ok, false, instruction);
    assert.ok(['needs_input', 'cannot'].includes(r.status), r.status);
    assert.equal(r.buffer, undefined);
    assert.equal(F.digest(src), hash);
    assert.doesNotMatch(r.message, /Listo|Apliqué|he editado/i);
  }
});

test('finish checks composite cell expectations structurally, even when the render interleaves columns', async () => {
  const originalBuffer = F.word(F.table() + F.p(F.run('Completado')));
  for (const [cell, expected, ok] of [
    ['t0.r1.c1', 'Diagnóstico – Estado: Completado', true],
    ['t0.r1.c1', 'Diagnóstico – Otra columna: Completado', false],
    ['t0.r3.c1', 'Diagnóstico – Estado: Completado', false],
    ['t0.r1.c2', 'Diagnóstico – Estado: Completado', false],
    ['t0.r1.c1', 'Diagnóstico – Estado: Pendiente', false],
  ]) {
    const s = createDocxSession(originalBuffer);
    s.apply('set_cell', { cell, text: 'Completado' });
    const v = await verifyEditedDocx({ originalBuffer, editedBuffer: s.save(), changedParts: s.changedParts(),
      expectedValues: [expected], render: async () => ({ pages: 1, text: 'Estado Fecha Diagnóstico 16/05/2027 Completado' }) });
    assert.equal(v.ok, ok, cell + ' ' + v.issues.join(' '));
  }
});

test('direct table anchor inserts outside the table even when it is the last block', () => {
  const s = createDocxSession(F.word(F.table()));
  s.apply('insert_paragraph', { after: 't0', text: 'Una observación.' });
  const after = F.inspect(s.save());
  assert.deepEqual(after.tables, [F.defaultRows]);
  assert.equal(after.paragraphs.at(-1), 'Una observación.');
  assert.match(after.xml, /<\/w:tbl><w:p>.*Una observación\..*<\/w:p><w:sectPr>/);
});

test('Boreal variants identify one paragraph and preserve the other two mentions and run properties', async () => {
  const target = F.p(F.run('Fase norte: ', '<w:b/>') + F.run('Pendiente', '<w:i/>'));
  const other = F.p(F.run('Fase sur: Pendiente')) + F.p(F.run('Resumen: Pendiente'));
  const input = F.word(target + other);
  const hash = F.digest(input);
  for (const prompt of [
    'Cambia Pendiente por En curso solo en la fase norte, conservando todo lo demás.',
    'En el párrafo que contiene «Fase norte», cambia «Pendiente» por «En curso». Conserva el formato y el contenido restante y entrega una copia.',
    'Cambia "Pendiente" por "En curso" en el párrafo que contiene "Fase norte". Conserva el formato y entrega una copia.',
    'Cambia "Pendiente" por "En curso" en el párrafo que contiene "Fase norte".',
  ]) {
    const { result, output } = await chat(input, prompt);
    assert.ok(result.ok, result.message);
    const doc = F.preserved(input, output, hash);
    assert.ok(doc.xml.includes(target.replace('Pendiente', 'En curso') + other), prompt);
  }
});

async function chat(input, instruction, client = localOnly, extra = {}) {
  const log = [];
  let output;
  const stages = [];
  const result = await runChatDocumentEdit({
    prisma: { file: { findMany: async () => [{ id: 'f1', userId: 'test', originalName: 'prueba.docx', path: 'test' }] },
      message: { findMany: async () => [] } }, userId: 'test', chatId: 'test-chat', fileIds: ['f1'], instruction,
    llm: { provider: 'OpenAI', model: 'gpt-6-luna', client }, onEvent: e => stages.push(e),
    deps: {
      readSourceBuffer: async () => ({ buffer: input, cleanup: async () => {} }),
      docxEngine: { docxEngineEnabled: () => true, editWordDocument: (opts) => editWordDocument({ ...opts, render: null, ...extra }) },
      makeVisualVerifier: () => null, log: (...args) => log.push(args),
      saveArtifact: v => {
        output = Buffer.from(v.base64, 'base64');
        return { id: 'test123', filename: v.filename, format: 'docx', sizeBytes: output.length, downloadUrl: '/api/agent/artifact/test123' };
      },
    },
  });
  return { result, output, stages, log };
}

test('editor and independent review use the selected native tool transport; simulated provider rejects incompatible calls', async () => {
  const calls = [];
  const reply = (name, args) => ({ choices: [{ message: { tool_calls: [{ id: 'call-' + calls.length, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
  const client = { chat: { completions: { create: async payload => {
    calls.push(payload);
    if (payload.reasoning_effort !== 'none') throw Object.assign(new Error('incompatible tool payload'), { status: 400 });
    if (calls.length === 1) return reply('set_cell', { cell: 't0.r1.c1', text: 'Completado' });
    if (calls.length === 2) return reply('finish', { status: 'done', summary: 'Actualicé una celda.', expected_values: ['Diagnóstico – Estado: Completado'] });
    if (calls.length === 3) return reply('review_document_edit', { passed: true, issues: [], missing_information: [] });
    throw new Error('redundant call');
  } } } };
  const { result, output } = await chat(F.word(F.table()), 'Actualiza el avance de la primera etapa según la indicación anterior.', client);
  assert.equal(result.ok, true, result.message);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(c => c.model === 'gpt-6-luna'));
  assert.equal(F.inspect(output).tables[0][1][1], 'Completado');
});

test('an invalid file and a refused provider do not turn into unsupported success statements', async () => {
  const bad = new PizZip();
  bad.file('word/not-a-doc.xml', 'broken');
  const invalid = await chat(bad.generate({ type: 'nodebuffer' }), 'Actualiza el avance de la primera etapa.');
  assert.ok(!invalid.result.ok && !invalid.output);
  assert.match(invalid.result.message, /abrir|inválido|válido/i);
  const failed = await chat(F.word(), 'Actualiza el avance de la primera etapa.', { chat: { completions: {
    create: async () => ({ choices: [{ message: { content: 'Listo, ya está todo editado.' } }] }),
  } } });
  assert.ok(!failed.result.ok && !failed.output);
  assert.doesNotMatch(failed.result.message, /Listo|ya está todo/i);
});

test('Litoral: inline author inherits centered layout with no invented affiliation, unrelated changes or duplicated labels', async () => {
  const role = F.p(F.run('Autora: Elena Mar', '<w:b/>'), F.center);
  const src = F.word(role + F.identifier + F.advisor + F.last, { title: 'Litoral' });
  const original = F.inspect(src).xml;
  const hash = F.digest(src);
  for (const [instruction, position] of [
    ['Agrega a Mario Sol como segundo autor de este documento. Conserva el resto y el formato, sin inventar datos, y entrégame una copia Word', F.identifier],
    ['Inserta «Autor: Mario Sol» después de «Autora: Elena Mar».', role],
  ]) {
    const { result, output } = await chat(src, instruction);
    assert.ok(result.ok, result.message);
    const after = F.preserved(src, output, hash);
    assert.ok(after.xml.includes(position + '<w:p>'));
    const start = after.xml.indexOf(position) + position.length;
    const end = after.xml.indexOf('</w:p>', start) + 6;
    assert.equal(after.xml.slice(0, start) + after.xml.slice(end), original);
    const added = after.xml.slice(start, end);
    assert.match(added, /w:jc w:val="center"/);
    assert.match(added, /<w:b\/>/);
    assert.deepEqual(after.paragraphs.filter(t => !F.inspect(src).paragraphs.includes(t)), ['Autor: Mario Sol']);
    assert.equal(after.nodes('hyperlink').length, 1);
  }
});

test('Boreal: verify true sibling order even when adding a line moves later pages', async () => {
  const anchor = F.heading('Observaciones');
  const src = F.word(anchor + F.p(F.run('Después', '<w:i/>')) + F.last);
  const r = await edit(src, 'Inserta el párrafo «La revisión será quincenal.» después del encabezado «Observaciones».',
    { render: async bytes => {
      const lines = F.inspect(bytes).paragraphs;
      const pageTexts = bytes === src ? [lines.join(' ')] : [lines.slice(0, 3).join(' '), lines.slice(3).join(' ')];
      return { pages: pageTexts.length, pageTexts, text: pageTexts.join(' ') };
    } });
  assert.ok(r.ok, r.message);
  assert.equal(r.verification.report.pageCountChanged, true);
  const after = F.preserved(src, r.buffer, F.digest(src));
  assert.deepEqual(after.paragraphs.slice(1, 4), ['Observaciones', 'La revisión será quincenal.', 'Después']);
  assert.ok(after.xml.includes(anchor));
  assert.ok(after.xml.includes(F.last));
});

test('Dunas and Brisa: complete words retain style at both ends, including punctuation outside the match', async () => {
  for (const [before, expected, repeat, prompts] of [
    [F.run('Presupuesto aprobado: ') + F.run('1.250', '<w:b/>') + F.run(' unidades.', '<w:i/>'),
      F.run('Presupuesto aprobado: ') + F.run('1.400', '<w:b/>') + F.run(' unidades.', '<w:i/>'), '1.250',
      ['Cambia «1.250» por «1.400» en el párrafo que contiene «Presupuesto aprobado». Conserva la negrita, el texto repetido y el formato.',
        'Cambia "1.250" por "1.400" en el párrafo que contiene "Presupuesto aprobado".']],
    [F.run('Prioridad: ') + F.run('alta', '<w:b/>') + F.run(' y ') + F.run('urgente', '<w:i/>') + F.run('.'),
      F.run('Prioridad: ') + F.run('moderada', '<w:b/>') + F.run(' y ') + F.run('planificada', '<w:i/>') + F.run('.'), 'alta y urgente',
      ['Cambia solo la primera aparición de «alta y urgente» por «moderada y planificada», conservando la negrita, la cursiva y el resto.',
        'Cambia "alta y urgente" por "moderada y planificada" en el párrafo que contiene "Prioridad".']],
  ]) {
    const src = F.word(F.p(before) + F.p(F.run('Referencia: ' + repeat)) + F.last);
    const hash = F.digest(src);
    for (const prompt of prompts) {
      const { result, output } = await chat(src, prompt);
      assert.ok(result.ok, result.message);
      const after = F.preserved(src, output, hash);
      assert.equal(after.xml, F.inspect(src).xml.replace(before, expected));
    }
  }
});

test('Cumbre: one list item and one mitigation only, preserve numbering, break, styles and repeated values exactly', async () => {
  const num = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="6"/></w:numPr>';
  const list = [1, 2, 3].map(i => F.p(F.run('Actividad ' + i + ' el ') + F.run('10 de junio de 2027', '<w:b/>'), num));
  const breakPage = F.p('<w:r><w:br w:type="page"/></w:r>');
  const risk = F.p(F.run('Riesgo A: mitigación ') + F.run('revisión semanal', '<w:i/>'));
  const body = list.join('') + breakPage + F.heading('Riesgos') + risk + risk.replace('Riesgo A', 'Riesgo B') + F.p(F.run('Cierre el 10 de junio de 2027'));
  const input = F.word(body, { extras: { 'word/numbering.xml': '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="6"><w:abstractNumId w:val="1"/></w:num></w:numbering>' } });
  const hash = F.digest(input);
  const { result, output } = await chat(input, 'Cambia la fecha del punto 2 de la lista numerada del 10 de junio al 17 de junio de 2027 y cambia la mitigación del Riesgo A de «revisión semanal» a «revisión quincenal» conservando numeración, formato y salto.');
  assert.ok(result.ok, result.message);
  const doc = F.preserved(input, output, hash);
  assert.equal(doc.xml, F.inspect(input).xml.replace(list[1], list[1].replace('10 de junio', '17 de junio')).replace(risk, risk.replace('semanal', 'quincenal')));
});

test('Boreal: bold only the requested span, preserve each character, italic, color, prefixes and suffixes', async () => {
  const input = F.word(F.p(F.run('Fase norte: estado Pendiente')) + F.p(F.run('Inicio | Fase sur: ', '<w:i/>') +
    F.run('estado Pendiente | Fin', '<w:color w:val="AABBCC"/>')) + F.last);
  const hash = F.digest(input);
  for (const prompt of ['Pon en negrita «Fase sur: estado Pendiente». Conserva el resto y el formato.',
    'Aplica negrita a la frase «Fase sur: estado Pendiente», sin cambiar palabras ni otros estilos.']) {
    const { result, output } = await chat(input, prompt);
    assert.ok(result.ok, result.message);
    const after = F.preserved(input, output, hash);
    assert.deepEqual(after.paragraphs, F.inspect(input).paragraphs);
    const styles = after.nodes('r', after.nodes('p')[2]).map(r => [after.text(r), !!after.nodes('b', r).length, !!after.nodes('i', r).length, after.nodes('color', r)[0]?.getAttribute('w:val')]);
    assert.deepEqual(styles, [['Inicio | ', false, true, undefined], ['Fase sur: ', true, true, undefined],
      ['estado Pendiente', true, false, 'AABBCC'], [' | Fin', false, false, 'AABBCC']]);
    assert.ok(after.xml.includes(F.p(F.run('Fase norte: estado Pendiente'))));
    assert.ok(after.xml.includes(F.last));
  }
  const ambiguous = await chat(input, 'Pon en negrita «Pendiente».');
  assert.equal(ambiguous.result.ok, false);
  assert.equal(ambiguous.output, undefined);
});

test('a paragraph after an explicitly named heading uses the body style even if it is only manually bold', async () => {
  const label = F.p(F.run('Acuerdos', '<w:b/>'));
  const body = F.p(F.run('Texto normal', '<w:lang w:val="es-PE"/>') + F.run(' restante.', '<w:i/>'));
  const src = F.word(label + body);
  const hash = F.digest(src);
  const out = await edit(src, 'Inserta el párrafo «Recibir al equipo.» después del encabezado «Acuerdos».');
  assert.equal(out.ok, true, out.message);
  const doc = F.preserved(src, out.buffer, hash);
  const added = doc.xml.split(label)[1].split(body)[0];
  assert.ok(added.includes('Recibir al equipo.'));
  assert.match(added, /<w:lang w:val="es-PE"/);
  assert.doesNotMatch(added, /<w:(?:b|i)\b/);
});

test('verification failures keep specific codes through the editor, even if a later model reply claims success', async () => {
  const input = F.word(F.table());
  const hash = F.digest(input);
  const secret = 'CONFIDENCIAL-123';
  for (const [code, expected, review, extra] of [
    ['DOCX_CELL_MISMATCH', ['Informe – Estado: Completado']],
    ['DOCX_VALUE_MISSING', [secret]],
    ['DOCX_REVIEW_INVALID', ['Completado'], {}],
    ['DOCX_REVIEW_TIMEOUT', [], new Error('timeout ' + secret)],
    ['DOCX_INTENT_FAILED', [], { passed: false, issues: [secret], missing_information: [] }],
    ['DOCX_RENDER_FAILED', [], undefined, { render: async () => { throw new Error(secret); } }],
    ['DOCX_ORIGINAL_RENDER_FAILED', [], undefined, { render: async b => {
      if (F.digest(b) === hash) throw new Error(secret);
      return { pages: 1, text: 'Completado' };
    } }],
    ['DOCX_PAGE_CHANGE', [], undefined, { render: async b => ({ pages: F.digest(b) === hash ? 1 : 2, text: 'Completado' }) }],
    ['DOCX_VISUAL_CHECK_FAILED', [], undefined, { visualVerify: async () => ({ checksOk: false, ok: false, text: secret }) }],
  ]) {
    let calls = 0;
    const reply = (name, args) => ({ choices: [{ message: { tool_calls: [{ id: 'n' + calls, type: 'function',
      function: { name, arguments: JSON.stringify(args) } }] } }] });
    const client = { chat: { completions: { create: async payload => {
      calls++;
      if (payload.tools?.[0]?.function.name === 'review_document_edit') {
        if (review instanceof Error) throw review;
        return reply('review_document_edit', review ?? { passed: true, issues: [], missing_information: [] });
      }
      if (calls === 1) return reply('set_cell', { cell: 't0.r1.c1', text: 'Completado' });
      if (calls === 2) return reply('finish', { status: 'done', expected_values: expected, summary: secret });
      return { choices: [{ message: { content: 'Listo, aquí está la copia. ' + secret } }] };
    } } } };
    const { result, output, log } = await chat(input, 'Actualiza el avance de la primera etapa.', client, extra);
    assert.equal(result.code, code);
    assert.equal(result.ok, false, code);
    assert.equal(output, undefined);
    assert.match(result.message, /original/i);
    assert.doesNotMatch(result.message, /Listo|aquí está|CONFIDENCIAL|Diagnóstico/);
    assert.deepEqual(log, [['docx_verification_rejected', { code }]]);
    assert.equal(F.digest(input), hash);
    if (/REVIEW|RENDER/.test(code)) assert.ok(calls <= 3, code);
  }
});

test('paragraphs inserted on either side of a heading inherit its body, not emphasis from a different section', async () => {
  const previous = F.p(F.run('Texto final del capítulo anterior.', '<w:i/>'));
  const body = F.p(F.run('Texto del capítulo siguiente.', '<w:lang w:val="es-PE"/>'));
  const note = F.p(F.run('Revisar las actas.', '<w:lang w:val="es-PE"/>'));
  for (const heading of [F.heading('Acuerdos'), F.p(F.run('Acuerdos', '<w:b/>'))]) {
    const src = F.word(previous + heading + body);
    const hash = F.digest(src);
    for (const side of ['antes', 'después']) {
      const out = await edit(src, 'Inserta el párrafo «Revisar las actas.» ' + side + ' del encabezado «Acuerdos».');
      assert.equal(out.ok, true, out.message);
      const expected = F.inspect(src).xml.replace(heading, side === 'antes' ? note + heading : heading + note);
      assert.equal(F.preserved(src, out.buffer, hash).xml, expected);
    }
  }
});

test('table-based author/tesista rows accept new authors while preserving all other cells and formatting', async () => {
  for (const label of ['Tesista', 'Autor(es):']) {
    const src = F.word(F.table([['Campo', 'Valor'], [label, 'Rosa Quispe Mamani'], ['Asesor', 'Mg. Luis Huamán']]));
    const hash = F.digest(src);
    const out = await edit(src, 'Agrega al word un autor más: Luis Carrera');
    assert.equal(out.ok, true, out.message);
    const after = F.preserved(src, out.buffer, hash);
    const valueCell = after.nodes('tc', after.nodes('tr', after.nodes('tbl')[0])[1])[1];
    assert.deepEqual(after.nodes('p', valueCell).map(after.text), ['Rosa Quispe Mamani', 'Luis Carrera']);
    assert.match(after.xml, /<w:color w:val="314058"\/><\/w:rPr><w:t[^>]*>Luis Carrera/);
    assert.equal(after.tables[0][2][1], 'Mg. Luis Huamán');
    const again = await edit(out.buffer, 'Agrega un autor más: Luis Carrera');
    assert.equal(again.status, 'no_changes_needed');
    assert.equal(again.buffer, undefined);
  }
});
