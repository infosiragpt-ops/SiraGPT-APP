'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('./helpers/synthetic-word');
const { editWordDocument } = require('../src/services/docx-engine');
const { parseContextRequest } = require('../src/services/docx-engine/context-request');
const { planContextEdit, checkContextEdit } = require('../src/services/docx-engine/context-edit');
const { createDocxSession } = require('../src/services/docx-engine/session');
const { runChatDocumentEdit, localWordInstruction } = require('../src/services/document-editor/chat-document-editor');

const paragraph = s => F.p(F.run(s));
const outline = (s, n) => F.p(F.run(s), '<w:outlineLvl w:val="' + n + '"/>');
const state = paragraph('Estado: Pendiente');
const link = F.p('<w:hyperlink r:id="link">' + F.run('Pendiente') + '</w:hyperlink>');
const field = F.p('<w:fldSimple w:instr=" REF estado ">' + F.run('Pendiente') + '</w:fldSimple>');
const ref = F.heading('Referencias') + paragraph('Ver la sección Resultados. Estado del vínculo: Pendiente.') + link + field;
const prompt = 'Cambia «Pendiente» por «Listo» solo en la sección Resultados.';

// Use the actual selector, planner, OOXML edits, inverse proof and save gate.
// Storage and ownership are synthetic. No model or remote renderer exists.
async function chat(input, instruction, render = null, names = ['informe.docx']) {
  assert.equal(localWordInstruction(instruction), true, instruction);
  const hash = F.digest(input);
  const saved = [];
  const sources = names.map((originalName, index) => ({ id: 'doc' + index, userId: 'user', originalName, path: 'fixture' + index }));
  let reads = 0;
  const result = await runChatDocumentEdit({
    prisma: {
      file: { findMany: async () => sources },
      message: { findMany: async () => [] },
    },
    userId: 'user', chatId: 'chat', fileIds: sources.map(s => s.id), instruction, llm: {},
    deps: {
      readSourceBuffer: async () => { reads++; return { buffer: input, cleanup: async () => {} }; },
      log() {},
      docxEngine: { docxEngineEnabled: () => true, editWordDocument: opts => editWordDocument({ ...opts, render }) },
      makeVisualVerifier: () => null,
      saveArtifact: ({ filename, base64 }) => {
        const bytes = Buffer.from(base64, 'base64');
        saved.push(bytes);
        return { id: 'copied', filename, format: 'docx', sizeBytes: bytes.length, downloadUrl: '/api/agent/artifact/copied' };
      },
    },
  });
  assert.equal(F.digest(input), hash, 'the source never changes');
  assert.equal(saved.length, result.ok ? 1 : 0, 'no partial output');
  if (!result.ok) return { result, reads };
  assert.equal(reads, 1);
  const proof = result.artifacts[0].validation;
  assert.equal(proof.passed, true);
  assert.equal(proof.inputSha256, hash);
  assert.equal(proof.outputSha256, F.digest(saved[0]));
  return { result, proof, copy: F.preserved(input, saved[0], hash) };
}

async function denied(input, instruction = prompt) {
  const { result } = await chat(input, instruction);
  assert.equal(result.ok, false, instruction);
  assert.equal(result.code, 'NEEDS_INPUT', result.message);
  assert.equal(result.artifacts?.length || 0, 0);
}

test('a reference mentioning a section never wins over its actual heading', async () => {
  const input = F.word(F.heading('Resumen') + state + F.heading('Resultados') + state + ref);
  const expected = F.inspect(input).xml.replace(F.heading('Resultados') + state,
    F.heading('Resultados') + paragraph('Estado: Listo'));
  for (const instruction of [
    prompt,
    'En la sección «Resultados», cambia «Pendiente» por «Listo».',
    'Cambia Pendiente por Listo solo en el apartado Resultados. Conserva todo lo demás.',
    'Replace “Pendiente” with “Listo” only in the “Resultados” section.',
  ]) {
    const { result, copy } = await chat(input, instruction);
    assert.equal(result.ok, true, result.message);
    assert.equal(copy.xml, expected);
  }
});

test('grouped sections edit original offsets, not inserted text, across formatted runs and page sections', async () => {
  const location = F.heading('Resultados') + F.p(F.run('Sede: ') + F.run('Li', '<w:b/>') + F.run('ma', '<w:i/>'));
  const divider = F.p('', '<w:sectPr><w:type w:val="nextPage"/></w:sectPr>');
  const input = F.word(F.heading('Resumen') + paragraph('Lima | Callao') + divider + location + ref);
  const instruction = 'En la sección «Resumen», cambia «Lima» por «Cusco» y «Callao» por «Lima»; ' +
    'en el apartado «Resultados», cambia «Lima» por «Piura».';
  // This renderer simulates text extraction only. A text change elsewhere
  // must still prevent delivery even if package validation passed.
  const extracted = async bytes => ({ pages: 1, text: F.inspect(bytes).paragraphs.join(' ') });
  const { result, proof, copy } = await chat(input, instruction, extracted);
  assert.equal(result.ok, true, result.message);
  assert.equal(proof.report.intent.passed, true);
  assert.deepEqual(proof.changes.map(c => c.op), ['replace_text', 'replace_text', 'replace_text']);
  assert.ok(copy.paragraphs.includes('Cusco | Lima'));
  assert.ok(copy.paragraphs.includes('Sede: Piura'));
  assert.ok(copy.xml.includes(divider) && copy.xml.includes(ref));
  assert.equal(copy.nodes('b').length, F.inspect(input).nodes('b').length);
  assert.equal(copy.nodes('i').length, F.inspect(input).nodes('i').length);
  const wrong = await chat(input, instruction, async bytes => {
    const view = await extracted(bytes);
    if (view.text.includes('Cusco')) view.text = view.text.replace('Referencias', 'Referencias alteradas');
    return view;
  });
  assert.equal(wrong.result.ok, false);
});

test('native outline depth, inherited styles and body overrides delimit parent and child sections', async () => {
  const input = F.word(F.heading('Resultados') + paragraph('Presentación') +
    F.p(F.run('Méthode'), '<w:pStyle w:val="Local"/>') + state +
    outline('Muestra', 2) + paragraph('Zona: Norte') + outline('Conclusiones', 1) + state + ref);
  const { zip } = F.inspect(input);
  zip.file('word/styles.xml', zip.file('word/styles.xml').asText().replace('</w:styles>',
    '<w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Nivel"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Local"><w:name w:val="Sous-titre"/><w:basedOn w:val="Base"/></w:style></w:styles>'));
  const bytes = zip.generate({ type: 'nodebuffer' });
  const { result, copy } = await chat(bytes,
    'In section "Méthode", replace "Pendiente" with "En curso" and "Norte" with "Sur".');
  assert.equal(result.ok, true, result.message);
  assert.equal(copy.xml, F.inspect(bytes).xml.replace(state, paragraph('Estado: En curso')).replace('Zona: Norte', 'Zona: Sur'));
  const parent = await chat(bytes, 'En la sección Resultados, cambia «Norte» por «Oeste».');
  assert.equal(parent.copy.xml, F.inspect(bytes).xml.replace('Zona: Norte', 'Zona: Oeste'));
  await denied(bytes);
  await denied(F.word(F.p(F.run('Resultados'), '<w:pStyle w:val="Heading1"/><w:outlineLvl w:val="9"/>') + state + ref));
});

test('ordinals count only matches inside the selected heading and preserve all other occurrences', async () => {
  const input = F.word(F.heading('Resumen') + state + F.heading('Resultados') + state +
    paragraph('Pendiente → Pendiente') + ref);
  await denied(input);
  const { result, copy } = await chat(input,
    'En la sección Resultados, cambia la segunda aparición de «Pendiente» por «Listo» y la tercera aparición de «Pendiente» por «Final».');
  assert.equal(result.ok, true, result.message);
  assert.equal(copy.xml, F.inspect(input).xml.replace('Pendiente → Pendiente', 'Listo → Final'));
  await denied(F.word(F.heading('Resultados') + state + ref),
    'Replace the second occurrence of "Pendiente" with "Listo" only in section Resultados.');
});

test('explicit occurrence words are local to each pair and the original heading', async () => {
  const row = (a, b) => F.p(F.run(a, '<w:b/>') + F.run(' | ') + F.run(b, '<w:i/>'));
  const repeat = row('Pendiente', 'Pendiente');
  const start = F.heading('Resumen') + repeat + F.heading('Resultados') + state;
  const input = F.word(start + repeat + repeat + ref);
  const instruction = 'En la sección «Resumen», cambia la última ocurrencia de «Pendiente» por «Aceptado»; ' +
    'en la sección «Resultados», cambia la segunda ocurrencia de «Pendiente» por «Pendiente corregido», ' +
    'la cuarta mención de «Pendiente» por «Cerrado» y la última aparición de «Pendiente» por «Firmado».';
  const parsed = parseContextRequest(instruction);
  assert.deepEqual(parsed.map(t => [t.section, t.occurrence]), [
    ['Resumen', 'last'], ['Resultados', 2], ['Resultados', 4], ['Resultados', 'last'],
  ]);
  const { result, copy } = await chat(input, instruction);
  assert.equal(result.ok, true, result.message);
  const expected = start.replace(repeat, row('Pendiente', 'Aceptado')) +
    row('Pendiente corregido', 'Pendiente') + row('Cerrado', 'Firmado');
  assert.equal(copy.xml, F.inspect(input).xml.replace(start + repeat + repeat, expected));

  const english = 'Replace the fourth occurrence of “Pendiente” with “Closed” only in the “Resultados” section. ' +
    'In the “Resumen” section, replace the last occurrence of “Pendiente” with “Signed”.';
  const other = await chat(input, english);
  assert.equal(other.result.ok, true, other.result.message);
  assert.equal(other.copy.xml, F.inspect(input).xml.replace(start + repeat + repeat,
    start.replace(repeat, row('Pendiente', 'Signed')) + repeat + row('Closed', 'Pendiente')));
});

test('a missing, protected or conflicting occurrence leaves every requested section unchanged', async () => {
  const header = F.heading('Resumen') + state + F.heading('Resultados');
  const prefix = 'En la sección «Resumen», cambia «Pendiente» por «Visto» y en la sección «Resultados», cambia la ';
  const one = F.word(header + state + ref);
  const pair = F.word(header + state + state + ref);
  const last = 'última ocurrencia de «Pendiente» por «Listo»';
  await denied(one, prefix + 'cuarta ocurrencia de «Pendiente» por «Listo».');
  await denied(one, prefix + 'última ocurrencia de «Ausente» por «Listo».');
  await denied(pair, prefix + last + ' y la segunda ocurrencia de «Pendiente» por «Otro».');
  await denied(pair, prefix + last + ' y la segunda aparición de «Pendiente» por «Pendiente».');
  for (const tail of [link, field, link + state, F.heading('Resultados') + state])
    await denied(F.word(header + state + tail + ref), prefix + last + '.');
  const literal = 'En la sección «Resultados», cambia «Pendiente» por «la cuarta ocurrencia de la última mención».';
  const result = await chat(one, literal);
  assert.equal(result.copy.xml, F.inspect(one).xml.replace(F.heading('Resultados') + state,
    F.heading('Resultados') + paragraph('Estado: la cuarta ocurrencia de la última mención')));
});

test('malformed section selectors never delegate a partial edit to a different location or provider', async () => {
  const file = { id: 'doc', userId: 'owner', originalName: 'qa.docx', path: 'synthetic' };
  const prefix = 'En la sección «Resultados», cambia ';
  for (const instruction of [
    prefix + 'la segunda y la última ocurrencia de «Pendiente» por «Otro».',
    prefix + 'la primera y cuarta ocurrencias de «Pendiente» por «Otro».',
    prefix + 'la ocurrencia 2 y 4 de «Pendiente» por «Otro».',
    prefix + 'la undécima mención de «Pendiente» por «Otro».',
    prefix + 'la aparición 0 de «Pendiente» por «Otro».',
    prefix + 'la 0ª coincidencia de «Pendiente» por «Otro».',
    prefix + '«Estado» por «Visto» y la cuarta o segunda mención de «Pendiente» por «Otro».',
    'Cambia la segunda y cuarta aparición de «Pendiente» por «Otro» en la sección «Resumen».',
    'Replace the first and last occurrence of "Pendiente" with "Ready" in section Resumen.',
  ]) {
    assert.equal(parseContextRequest(instruction), null, instruction);
    assert.equal(localWordInstruction(instruction), false, instruction);
    const unexpected = () => assert.fail('unexpected fallback for ' + instruction);
    const result = await runChatDocumentEdit({
      prisma: { file: { findMany: async () => [file] }, message: { findMany: async () => [] } },
      userId: 'owner', chatId: 'chat', fileIds: ['doc'], instruction,
      llm: { client: { chat: { completions: { create: unexpected } } } },
      deps: { readSourceBuffer: unexpected, saveArtifact: unexpected, parseDocxPrecisionRequest: unexpected, log() {} },
    });
    assert.equal(result.code, 'NEEDS_INPUT', instruction);
    assert.equal(result.artifacts?.length || 0, 0);
  }
  for (const instruction of ['La segunda.', 'La última.', 'The last one.', '¿Cuál es la cuarta ocurrencia en la sección «A»?']) {
    assert.equal(parseContextRequest(instruction), null);
    assert.equal(localWordInstruction(instruction), false);
  }
});

test('ordinal parsing stays inside the literal section edit, never a title, a note or a question', () => {
  const { prepareContextRequest, isSectionReplacement } = require('../src/services/docx-engine/section-request');
  const command = 'En la sección «Última aparición», cambia la décima ocurrencia de «última» por «primera». ' +
    'No cambies las otras ocurrencias.';
  const pair = parseContextRequest(command);
  assert.equal(pair.length, 1);
  assert.deepEqual(pair[0], { kind: 'sectionReplace', section: 'Última aparición', from: 'última', value: 'primera', occurrence: 10 });
  for (const text of [
    'La segunda.', 'La última.', 'En la sección «A», modifica la cuarta fila de «Ventas» por «Gastos».',
    'En la sección «A», cambia el subtítulo «segunda y cuarta ocurrencias de A» por «B».',
    'En la sección «A», cambia «B» por «C» y traduce el documento.',
    'En la sección «A», cambia la cuarta aparición de «B» por «C» si llega la aprobación.',
    'Alguien escribió «En la sección A, cambia la segunda y cuarta aparición de B por C».',
    '¿Cómo cambio la cuarta ocurrencia de «B» por «C» en la sección «A»?',
  ]) {
    assert.equal(isSectionReplacement(text), false, text);
    assert.ok(!prepareContextRequest(text)?.invalidSelector, text);
  }
});

test('a repeated selection may expand to the full paragraph while other occurrences and sections keep their text and style', async () => {
  const fragment = 'Pendiente / Pendiente';
  const first = F.run('Pendiente', '<w:b/>');
  const join = F.run(' / ');
  const last = text => F.run(text, '<w:i/>');
  const line = F.p(first + join + last('Pendiente'));
  const expected = F.p(first + join + last(fragment));
  const input = F.word(F.heading('Resumen') + state + F.heading('Resultados') + line + ref);
  const original = F.inspect(input).xml;
  const select = 'En la sección «Resultados», cambia la segunda aparición de «Pendiente» por «Pendiente / Pendiente»';
  await denied(input, 'En la sección «Resultados», cambia «Pendiente» por «Pendiente / Pendiente».');
  const single = await chat(input, select + '.');
  assert.equal(single.result.ok, true, single.result.message);
  assert.equal(single.copy.xml, original.replace(line, expected));
  assert.ok(single.copy.paragraphs.includes('Pendiente / Pendiente / Pendiente'));

  const both = select + ' y en la sección «Resumen», cambia «Pendiente» por «Validado».';
  const combined = await chat(input, both);
  assert.equal(combined.result.ok, true, combined.result.message);
  assert.deepEqual(combined.proof.changes.map(c => c.op), ['replace_text', 'replace_text']);
  const firstChange = original.replace('Estado: Pendiente', 'Estado: Validado');
  assert.equal(combined.copy.xml, firstChange.replace(line, expected));
  const plan = planContextEdit(createDocxSession(input), parseContextRequest(both));
  assert.equal(plan.edits.length, 2);
  // Omission and moving the change to the first run both leave all the
  // requested strings in the document. The reopened proof must reject both.
  const wrong = F.p(F.run(fragment, '<w:b/>') + join + last('Pendiente'));
  for (const wrongXml of [firstChange, firstChange.replace(line, wrong)]) {
    const { zip } = F.inspect(input);
    zip.file(F.PART, wrongXml);
    assert.equal(checkContextEdit(plan, zip.generate({ type: 'nodebuffer' })).passed, false);
  }
  assert.equal(F.inspect(input).xml, original);
});

test('one matching label stays idempotent, but a no-op cannot authorize a missing or conflicting occurrence', async () => {
  const input = F.word(F.heading('Resultados') + state + ref);
  const prefix = 'En la sección «Resultados», cambia la ';
  const label = await chat(input, prefix + 'primera aparición de «Pendiente» por «Estado: Pendiente».');
  assert.equal(label.result.code, 'NO_CHANGES_NEEDED');
  await denied(input, prefix + 'segunda aparición de «Pendiente» por «Pendiente» y «Estado» por «Situación».');
  const repeated = F.word(F.heading('Resultados') + paragraph('Pendiente / Pendiente') + ref);
  const noop = prefix + 'segunda aparición de «Pendiente» por «Pendiente»';
  assert.equal((await chat(repeated, noop + '.')).result.code, 'NO_CHANGES_NEEDED');
  await denied(repeated, noop + ' y la segunda aparición de «Pendiente» por «Listo».');
  await denied(repeated, noop + ' y la tercera aparición de «Pendiente» por «Listo».');
  const edited = await chat(repeated, noop + ' y la primera aparición de «Pendiente» por «Listo».');
  assert.equal(edited.copy.xml, F.inspect(repeated).xml.replace('Pendiente / Pendiente', 'Listo / Pendiente'));
});

test('invalid or ambiguous headings, protected text and wrong locations never redirect a change', async () => {
  for (const body of [
    paragraph('Resultados') + state,
    F.heading('Resultados') + state + F.heading('RESULTADOS'),
    F.heading('Resultados') + paragraph('Otro valor'),
    F.heading('Resultados') + link,
    F.heading('Resultados') + field,
    F.heading('Resultados') + state + F.table(),
    F.heading('Resultados') + F.p(F.run('Pendiente', '<w:vanish/>')),
    F.heading('Resultados') + F.p(F.run('Pendiente', '<w:webHidden/>')),
    F.heading('Resultados') + outline('Pendiente', 1),
    F.p(F.run('Resultados', '<w:vanish/>'), '<w:pStyle w:val="Heading1"/>') + state,
  ]) await denied(F.word(body + ref));
});

test('a missing second destination or overlapping pairs cancel the whole request before any save', async () => {
  const input = F.word(F.heading('Resumen') + state + F.heading('Resultados') + state + ref);
  for (const instruction of [
    'En la sección «Resumen», cambia «Pendiente» por «Listo» y en la sección «Falta», cambia «Pendiente» por «Listo».',
    'En la sección «Resumen», cambia «Pendiente» por «Listo» y «Ausente» por «Otro».',
    'En la sección «Resultados», cambia «Pendiente» por «Listo» y «Estado: Pendiente» por «Otra frase».',
    'En la sección «Resultados», cambia «Pendiente» por «Listo» y «Pendiente» por «Distinto».',
    'En la sección «Resultados», cambia «Pendiente» por «Listo» y «Pendiente» por «Pendiente».',
    'En la sección «Resultados», cambia «Pendiente» por «Pendiente» y «Pendiente» por «Listo».',
  ]) await denied(input, instruction);
});

test('unchanged clauses neither duplicate the paragraph nor block a disjoint edit', async () => {
  const input = F.word(F.heading('Resultados') + state + ref);
  const unchanged = await chat(input, 'En la sección «Resultados», cambia «Pendiente» por «Estado: Pendiente».');
  assert.equal(unchanged.result.code, 'NO_CHANGES_NEEDED');
  const { copy } = await chat(input, 'En la sección «Resultados», cambia «Pendiente» por «Pendiente» y «Estado» por «Situación».');
  assert.equal(copy.xml, F.inspect(input).xml.replace('Estado: Pendiente', 'Situación: Pendiente'));
});

test('localized outline names work while inherited hidden styles stay protected', async () => {
  const head = F.p(F.run('Resultados'), '<w:pStyle w:val="Local"/>');
  const withStyles = body => {
    const { zip } = F.inspect(F.word(head + body + ref));
    zip.file('word/styles.xml', zip.file('word/styles.xml').asText().replace('</w:styles>',
      '<w:style w:type="paragraph" w:styleId="Local"><w:name w:val="Título 1"/></w:style>' +
      '<w:style w:type="character" w:styleId="Base"><w:rPr><w:vanish/></w:rPr></w:style>' +
      '<w:style w:type="character" w:styleId="Private"><w:basedOn w:val="Base"/></w:style></w:styles>'));
    return zip.generate({ type: 'nodebuffer' });
  };
  const visible = withStyles(state);
  const { copy } = await chat(visible, prompt);
  assert.equal(copy.xml, F.inspect(visible).xml.replace(state, paragraph('Estado: Listo')));
  await denied(withStyles(F.p(F.run('Pendiente', '<w:rStyle w:val="Private"/>'))));
});

test('disjoint explicit contextual edits may target one paragraph without changing its references', async () => {
  const input = F.word(paragraph('Proyecto Sol | Pendiente | Lima') + ref);
  const { result, copy } = await chat(input, 'En el párrafo que contiene «Proyecto Sol», cambia «Pendiente» por «Listo» ' +
    'y cambia «Lima» por «Cusco» en el párrafo que contiene «Proyecto Sol».');
  assert.equal(result.ok, true, result.message);
  assert.equal(copy.xml, F.inspect(input).xml.replace('Proyecto Sol | Pendiente | Lima', 'Proyecto Sol | Listo | Cusco'));
});

test('a selected file or uniquely named DOCX is required before reading any source', async () => {
  const input = F.word(F.heading('Resultados') + state + ref);
  const names = ['Informe.docx', 'Modelo Informe.docx'];
  for (const [instruction, files] of [
    [prompt, names],
    ['In the “Resultados” section, change “Pendiente” to “Listo”.', names],
    ['En la sección «Modelo Informe.docx», cambia «Pendiente» por «Listo».', names],
    ['En la sección Resultados, cambia «Pendiente» por «Informe.docx».', names],
    ['En «Ausente.docx», ' + prompt, names],
    ['En «Ausente.docx», ' + prompt, [names[0]]],
    ['En «Informe.docx», ' + prompt, ['Informe.docx', 'INFORME.docx']],
  ]) {
    const { result, reads } = await chat(input, instruction, null, files);
    assert.equal(result.code, 'DOCX_EDIT_SOURCE_AMBIGUOUS', instruction);
    assert.equal(reads, 0);
    assert.match(result.message, /nombre exacto/);
  }
  for (const [instruction, files, id] of [
    ['En el archivo «Modelo Informe.docx», ' + prompt, names, 'doc1'],
    ['En Informe.docx, ' + prompt, names, 'doc0'],
    [prompt, [names[1]], 'doc0'],
  ]) {
    const { proof, copy, result } = await chat(input, instruction, null, files);
    assert.equal(result.ok, true, result.message);
    assert.equal(proof.documentEdit.sourceFileId, id);
    assert.equal(copy.xml, F.inspect(input).xml.replace(state, paragraph('Estado: Listo')));
  }
});

test('REF bookmarks, including spanning bookmarks, cannot drive a change in another section on open', async () => {
  const start = '<w:bookmarkStart w:id="42" w:name="estado"/>';
  const end = '<w:bookmarkEnd w:id="42"/>';
  const head = F.heading('Resultados');
  for (const body of [
    F.p(start + F.run('Pendiente') + end),
    F.p(start + F.run('Inicio')) + state + F.p(F.run('Fin') + end),
  ]) await denied(F.word(head + body + ref));
  // An independent bookmark elsewhere does not make the whole section read-only.
  const input = F.word(head + F.p(start + F.run('Texto del marcador') + end) + state + ref);
  const { result, copy } = await chat(input, prompt);
  assert.equal(result.ok, true, result.message);
  assert.equal(copy.xml, F.inspect(input).xml.replace(state, paragraph('Estado: Listo')));
});

test('reopened XML proof rejects a wrong occurrence even when both values are present', () => {
  const input = F.word(F.heading('Resumen') + state + F.heading('Resultados') + state + ref);
  const plan = planContextEdit(createDocxSession(input), parseContextRequest(prompt));
  assert.equal(plan.edits.length, 1);
  const { zip, xml } = F.inspect(input);
  zip.file(F.PART, xml.replace(state, paragraph('Estado: Listo')));
  const proof = checkContextEdit(plan, zip.generate({ type: 'nodebuffer' }));
  assert.equal(proof.passed, false);
});

test('quoted commands stay literal and extra instructions cannot be discarded', () => {
  const pair = 'En la sección «Costos y gastos», cambia «A» por «B, y cambia “X” por “Y”».';
  assert.equal(parseContextRequest(pair)[0].value, 'B, y cambia “X” por “Y”');
  for (const extra of [' si es viernes', ' y borra las notas', ' excepto en la tabla', ' solo si está aprobado']) {
    assert.equal(parseContextRequest('En la sección «Resultados», cambia «Pendiente» por «Listo»' + extra), null);
  }
  assert.equal(parseContextRequest('En el capítulo 5 cambia el subtítulo «DESARROLLO 5» por «ANÁLISIS DE RESULTADOS».'), null);
  assert.equal(parseContextRequest('En la sección «Resultados», cambia «A» por «B»' + ' y «C» por «D»'.repeat(8)), null);
});
