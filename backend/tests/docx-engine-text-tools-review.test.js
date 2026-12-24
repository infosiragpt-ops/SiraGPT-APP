'use strict';

// What the review found in the Word editor when the picked model writes its
// calls as text (GPT 6 Luna): edits lost in silence, questions hidden, removals
// always refused, and a review that could not tell which table was edited.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const PizZip = require('pizzip');
const reactAgent = require('../src/services/react-agent');
const { editWordDocument } = require('../src/services/docx-engine');
const { explainsItself } = require('../src/services/docx-engine/agent');
const { changedRegions } = require('../src/services/docx-engine/intent-review');
const { runChatDocumentEdit } = require('../src/services/document-editor/chat-document-editor');
const { parsePromptedToolCalls } = require('../src/services/agents/prompted-tool-calling');
const { createPromptedToolClient } = require('../src/services/document-editor/prompted-tool-client');
const { p, block, word, render, PAGE } = require('./helpers/word-chat-model.cjs');

const cellXml = (inner) => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${inner}</w:tc>`;
const table = (...rows) => `<w:tbl><w:tblPr/><w:tblGrid>${rows[0].map(() => '<w:gridCol w:w="2000"/>').join('')}</w:tblGrid>${rows.map((cells) =>
  `<w:tr>${cells.map((cell) => cellXml(cell.startsWith('<') ? cell : p(cell))).join('')}</w:tr>`).join('')}</w:tbl>`;
const texts = (buffer) => [...new PizZip(buffer).file('word/document.xml').asText().matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]);
const FINISH = (summary = 'Hice el cambio.', values = [], status = 'done') => block('finish', { status, summary, expected_values: values });
const REVIEW = (args) => block('review_document_edit', args);
const PASSED = REVIEW({ passed: true, issues: [], missing_information: [] });

/** `replies`: what the model writes, one per call (the last repeats); `reviewer`: its answer when it reviews. */
function textModel(replies, reviewer = PASSED) {
  const seen = { edits: [], reviews: [] };
  const plain = { chat: { completions: { create: async (payload) => {
    const review = /Revisa una edición real de Word/.test(payload.messages[0].content);
    (review ? seen.reviews : seen.edits).push(payload);
    const reply = review ? reviewer : replies[Math.min(seen.edits.length, replies.length) - 1];
    const content = typeof reply === 'function' ? reply(payload, (review ? seen.reviews : seen.edits).length) : reply;
    if (content instanceof Error) throw content;
    return { choices: [{ message: { content }, finish_reason: 'stop' }] };
  } } } };
  return { plain, client: createPromptedToolClient(plain), seen };
}
const edit = (buffer, instruction, model, options = {}) => editWordDocument({ buffer, filename: 'Tesis.docx', instruction, model: 'gpt-6-luna', client: model.client, render, ...options });
/** The chat's own editor, which also reads the request before the model does. */
async function chat(buffer, instruction, model) {
  const saved = [];
  const row = { id: 'f1', userId: 'owner', originalName: 'Tesis.docx', path: 'tesis.docx' };
  const result = await runChatDocumentEdit({
    prisma: { file: { findMany: async () => [row] }, message: { findMany: async () => [] } }, userId: 'owner', chatId: 'chat', fileIds: ['f1'], instruction, onEvent: () => {},
    llm: { client: model.plain, model: 'gpt-6-luna', provider: 'OpenAI', toolCallMode: 'prompted' },
    deps: { env: { NODE_ENV: 'test' }, artifactDir: os.tmpdir(), extractFileIds: (files) => (files || []).map((file) => file.id), readSourceBuffer: async () => ({ buffer, cleanup: async () => {} }),
      docxEngine: { ...require('../src/services/docx-engine'), docxEngineEnabled: () => true, editWordDocument: (args) => editWordDocument({ ...args, render }) },
      saveArtifact: (input) => { saved.push(input); return { ...input, format: 'docx', id: 'abcdef', downloadUrl: '/x', sizeBytes: 1 }; } },
  });
  return { result, output: saved[0] && Buffer.from(saved[0].base64, 'base64') };
}

const SAMPLE = [p('CAPÍTULO 1'), p('La muestra fue de 100 personas.'), p('El estudio se hizo en Lima.')].join('');
const TO_120 = block('replace_text', { find: '100 personas', replace: '120 personas' });

test('an edit that was not applied is sent back once instead of being announced as done', async () => {
  const unreadable = '```tool_call\n{"tool":"replace_text","args":{"find":"en Lima","replace":"en "Lima Norte""}}\n```';
  const wrong = { unreadable, 'unknown tool': block('edit_paragraph', { id: 'p2', text: 'x' }), 'text not found': block('replace_text', { find: 'en Lima metropolitana', replace: 'en Lima Norte' }) };
  for (const [name, bad] of Object.entries(wrong)) {
    const model = textModel([`${TO_120}\n${bad}\n${FINISH('Cambié la muestra y la ciudad.')}`, `${block('replace_text', { find: 'en Lima', replace: 'en Lima Norte' })}\n${FINISH('Cambié la muestra y la ciudad.', ['Lima Norte'])}`]);
    const out = await edit(word(SAMPLE), 'cambia 100 personas por 120 y Lima por Lima Norte', model);
    assert.equal(out.ok, true, `${name}: ${out.message}`);
    assert.deepEqual(texts(out.buffer).slice(1), ['La muestra fue de 120 personas.', 'El estudio se hizo en Lima Norte.'], name);
    assert.match(model.seen.edits[1].messages.map((message) => message.content).join('\n'), /Una llamada de este mismo mensaje no se aplicó/, name);
  }
});

test('questions reach the user whatever verb they carry; claims of work do not', () => {
  for (const text of ['El documento tiene dos capítulos con resultados. ¿En cuál quieres que agregue la conclusión?', '¿Dónde quieres que inserte la tabla?', 'Necesito que me digas qué párrafo quieres que elimine.',
    '¿Quieres que cambie también la fuente?', 'Para llenar la ficha necesito tu nombre completo y tu DNI.', 'No encuentro la tabla 5 en el documento.']) assert.equal(explainsItself(text), true, text);
  for (const text of ['He actualizado la tabla 3 con los valores indicados; no hay más cambios pendientes.', 'He mejorado la redacción de la introducción. Dime si quieres que ajuste algo más.',
    'Se corrigió la ortografía de todo el documento. No hay más errores.']) assert.equal(explainsItself(text), false, text);
});

test('closing without changes ends at the second time, with what the model said', async () => {
  const already = 'El documento ya dice 100 personas, así que no hay nada que cambiar.';
  for (const reply of [FINISH(already), block('finalize', { answer: already })]) {
    const model = textModel([reply]);
    const out = await edit(word(SAMPLE), 'pon bien el numero de personas', model);
    assert.deepEqual([out.ok, model.seen.edits.length], [false, 2]);
    assert.match(out.message, /ya dice 100 personas/);
  }
});

test('code of a tool call is never what the user reads', async () => {
  for (const json of ['{"tool":"replace_text","args":{"find":"¿Qué es?","replace":"¿Qué "es"?"}}', "{'tool':'replace_text','args':{'find':'¿Qué es?'}}", '{“tool”:“replace_text”,“args”:{“find”:“¿Qué es?”}}']) {
    const out = await edit(word(SAMPLE), 'cambia la pregunta', textModel([`\`\`\`tool_call\n${json}\n\`\`\``]));
    assert.equal(out.ok, false);
    assert.doesNotMatch(out.message, /tool|replace_text|[{}`]/);
    assert.match(out.message, /sin aplicar ningún cambio/);
  }
});

test('what the user asked to remove is removed, and only that', async () => {
  const body = p('Este párrafo sobra.') + p('El estudio se hizo en Lima. Esta frase sobra.') + table(['Escala', 'Frecuencia'], ['De acuerdo', '20'], ['Neutral', '10']) + p('Fin.');
  const cases = [
    ['borra el parrafo que dice que sobra', block('delete', { target: 'p0' }), ['El estudio se hizo en Lima. Esta frase sobra.', 'Escala', 'Frecuencia', 'De acuerdo', '20', 'Neutral', '10', 'Fin.']],
    ['borra la frase que sobra', block('replace_text', { find: ' Esta frase sobra.', replace: '' }), ['Este párrafo sobra.', 'El estudio se hizo en Lima.', 'Escala', 'Frecuencia', 'De acuerdo', '20', 'Neutral', '10', 'Fin.']],
    ['quita la fila neutral', block('delete', { target: 't0.r2' }), ['Este párrafo sobra.', 'El estudio se hizo en Lima. Esta frase sobra.', 'Escala', 'Frecuencia', 'De acuerdo', '20', 'Fin.']],
    ['elimina la tabla', block('delete', { target: 't0' }), ['Este párrafo sobra.', 'El estudio se hizo en Lima. Esta frase sobra.', 'Fin.']],
    ['vacia la frecuencia de neutral', block('set_cell', { cell: 't0.r2.c1', text: '' }), ['Este párrafo sobra.', 'El estudio se hizo en Lima. Esta frase sobra.', 'Escala', 'Frecuencia', 'De acuerdo', '20', 'Neutral', 'Fin.']],
  ];
  for (const [instruction, call, expected] of cases) {
    const out = await edit(word(body), instruction, textModel([`${call}\n${FINISH()}`]));
    assert.equal(out.ok, true, `${instruction}: ${out.message}`);
    assert.deepEqual(texts(out.buffer).filter(Boolean), expected, instruction);
  }
  // A field of the form with two paragraphs, emptied or filled with one line.
  const control = (inner) => `<w:sdt><w:sdtPr><w:alias w:val="Observaciones"/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
  for (const text of ['', 'Sin observaciones.']) {
    const out = await edit(word(p('Ficha') + control(p('Primera línea.') + p('Segunda línea.')) + p('Fin.')), 'deja las observaciones como te digo', textModel([`${block('fill_content_control', { control: 'Observaciones', text })}\n${FINISH()}`]));
    assert.equal(out.ok, true, `«${text}»: ${out.message}`);
    assert.deepEqual(texts(out.buffer).filter(Boolean), ['Ficha', ...(text ? [text] : []), 'Fin.']);
  }
  // A removal nobody made still blocks the file.
  const { verifyEditedDocx } = require('../src/services/docx-engine/verify');
  const lost = await verifyEditedDocx({ originalBuffer: word(body), editedBuffer: word(body.replace(p('Este párrafo sobra.'), '')), changedParts: ['word/document.xml'], expectedValues: [] });
  assert.equal(lost.ok, false);
});

test('«cambia Lima por Cusco en todo el documento» changes every one', async () => {
  const doc = word(p('La muestra se tomó en Lima.') + p('CAPÍTULO 2') + p('Los resultados de Lima se muestran.'));
  const reply = `${block('replace_text', { find: 'Lima', replace: 'Cusco', all: true })}\n${FINISH('Cambié Lima por Cusco.', ['Cusco'])}`;
  for (const instruction of ['cambia Lima por Cusco en todo el documento', 'reemplaza Lima por Cusco en toda la tesis', 'cambia "Lima" por "Cusco" en todo el documento', 'cambia Lima por Cusco en el documento']) {
    const { result, output } = await chat(doc, instruction, textModel([reply]));
    assert.equal(result.ok, true, `${instruction}: ${result.message}`);
    assert.deepEqual(texts(output), ['La muestra se tomó en Cusco.', 'CAPÍTULO 2', 'Los resultados de Cusco se muestran.'], instruction);
  }
});

test('pages that appear with nothing on them are refused, whatever the header says; a bigger letter may add pages', async () => {
  const header = `<w:sectPr><w:footerReference w:type="default" r:id="rId9"/>${PAGE}</w:sectPr>`;
  /** One page per 25 paragraphs, with a running header; a bigger letter fits half. */
  const pages = async (buffer) => {
    const xml = new PizZip(buffer).file('word/document.xml').asText();
    const perPage = /<w:sz w:val="28"\/>/.test(xml) ? 12 : 25;
    const lines = [...xml.matchAll(/<w:p[ >].*?<\/w:p>/gs)].map((m) => [...m[0].matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((t) => t[1]).join(''));
    const pageTexts = Array.from({ length: Math.ceil(lines.length / perPage) }, (_, i) => `Gestión administrativa\n${lines.slice(i * perPage, (i + 1) * perPage).join('\n')}\nPágina ${i + 1}`);
    return { pages: pageTexts.length, text: pageTexts.join('\n'), pageTexts };
  };
  const body = Array.from({ length: 20 }, (_, i) => p(`Párrafo ${i}: la supervisión reduce los accidentes.`)).join('') + p('CAPÍTULO 2') + p('Los resultados se muestran.');
  const blank = await edit(word(body, header), 'pon el capitulo 2 en una hoja nueva', textModel([`${block('insert_paragraph', { before: 'p20', text: '\n'.repeat(25) })}\n${FINISH('El capítulo 2 empieza en otra hoja.')}`]), { render: pages });
  assert.equal(blank.ok, false);
  assert.match(blank.message, /cantidad de páginas/);
  const bigger = Array.from({ length: 22 }, (_, i) => block('set_format', { target: `p${i}`, size_pt: 14 }));
  const size = await edit(word(body, header), 'pon todo el texto en letra 14', textModel([bigger.slice(0, 12).join('\n'), `${bigger.slice(12).join('\n')}\n${FINISH('Puse el texto en letra 14.')}`]), { render: pages });
  assert.equal(size.ok, true, size.message);
  assert.deepEqual([size.verification.report.pagesBefore, size.verification.report.pagesAfter], [1, 2]);
});

test('the review knows which table and which chapter it is looking at', () => {
  const likert = (n) => p(`Tabla ${n}. Opinión de los encuestados`) + table(['Escala', 'Frecuencia'], ['De acuerdo', '20'], ['Neutral', '10']);
  const doc = (changed) => word(p('CAPÍTULO IV: RESULTADOS') + [4, 5, 6].map((n) => (n === changed ? likert(n).replace('>20<', '>25<') : likert(n))).join(''));
  const place = (changed) => JSON.stringify(changedRegions(doc(0), doc(changed)).changed_regions);
  assert.match(place(5), /Tabla 5/);
  assert.match(place(6), /Tabla 6/);
  assert.doesNotMatch(place(5), /Tabla 6\. Opinión de los encuestados","row/);
});

test('a decision of the review counts when it is one; two different ones, or none, never deliver', async () => {
  const yes = { passed: true, issues: [], missing_information: [] };
  const no = { passed: false, issues: ['Faltó cambiar la fecha.'], missing_information: [] };
  const flat = '```tool_call\n{"tool":"review_document_edit","passed":true,"issues":[],"missing_information":[]}\n```';
  const cases = [[`${REVIEW(yes)}\n${REVIEW(yes)}`, true], [flat, true], [REVIEW({ passed: true, issues: ['Ninguno'], missing_information: [] }), true],
    [REVIEW({ passed: true, issues: [], missing_information: Array.from({ length: 15 }, (_, i) => `Falta el dato ${i}`) }), true],
    [`Si todo estuviera bien respondería ${JSON.stringify(yes)}, pero falta la fecha:\n${JSON.stringify(no)}`, false], [`Formato si aprueba:\n${REVIEW(yes)}\nMi decisión:\n${REVIEW(no)}`, false], ['Todo correcto.', false]];
  for (const [reviewer, ok] of cases) assert.equal((await edit(word(SAMPLE), 'cambia 100 personas por 120', textModel([`${TO_120}\n${FINISH()}`], reviewer))).ok, ok, reviewer.slice(0, 90));
  // An incomplete decision is asked once more.
  const slip = textModel([`${TO_120}\n${FINISH()}`], (_payload, n) => (n === 1 ? REVIEW({ passed: true, issues: [] }) : PASSED));
  assert.equal((await edit(word(SAMPLE), 'cambia 100 personas por 120', slip)).ok, true);
  assert.equal(slip.seen.reviews.length, 2);
});

test('a finished edit survives a passing error of the provider, reminders and a double close', async () => {
  const busy = Object.assign(new Error('Service Unavailable'), { status: 503 });
  const passing = textModel([`${TO_120}\n${FINISH()}`], (_payload, n) => (n === 1 ? busy : PASSED));
  assert.equal((await chat(word(SAMPLE), 'cambia 100 personas por 120', passing)).result.ok, true);
  const slow = textModel(['Voy a hacerlo.', 'Lo haré ahora.', TO_120, 'Listo, cambié la muestra.', FINISH()]);
  assert.equal((await edit(word(SAMPLE), 'cambia 100 personas por 120', slow)).ok, true);
  const twice = textModel([`${TO_120}\n${FINISH()}\n${FINISH()}`, `${block('replace_text', { find: 'Lima', replace: 'Cusco' })}\n${FINISH()}`],
    (_payload, n) => (n === 1 ? REVIEW({ passed: false, issues: ['Falta la ciudad.'], missing_information: [] }) : PASSED));
  const out = await edit(word(SAMPLE), 'cambia 100 personas por 120 y Lima por Cusco', twice);
  assert.equal(out.ok, true, out.message);
  assert.equal(twice.seen.reviews.length, 2, 'the second close of the message was not another round');
});

test('fifteen corrections spread over a long thesis can be reviewed and delivered', async () => {
  const doc = word(Array.from({ length: 200 }, (_, i) => p(`Párrafo ${i}: ${'la supervición permanente reduce los accidentes de los trabajadores en la obra y mejora la productividad. '.repeat(4)}`)).join(''));
  const fixes = Array.from({ length: 15 }, (_, i) => block('replace_text', { find: 'supervición', replace: 'supervisión', target: `p${i * 13}`, all: true }));
  const model = textModel([fixes.slice(0, 12).join('\n'), `${fixes.slice(12).join('\n')}\n${FINISH('Corregí quince párrafos.')}`]);
  const out = await edit(doc, 'corrige la ortografia', model);
  assert.equal(out.ok, true, out.message);
  assert.equal(JSON.parse(model.seen.reviews[0].messages[1].content).changed_regions.length, 15);
});

test('arguments are understood and explained: visible style names, colours, and calls written flat', async () => {
  const styles = '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Ttulo1"><w:name w:val="heading 1"/></w:style></w:styles>';
  const zip = new PizZip(word(SAMPLE));
  zip.file('word/styles.xml', styles);
  const doc = zip.generate({ type: 'nodebuffer' });
  const styled = await edit(doc, 'pon CAPÍTULO 1 como titulo 1', textModel([`${block('set_format', { target: 'p0', style: 'Título 1' })}\n${FINISH()}`]));
  assert.equal(styled.ok, true, styled.message);
  assert.match(new PizZip(styled.buffer).file('word/document.xml').asText(), /<w:pStyle w:val="Ttulo1"\/>/);
  const colour = textModel([`${block('set_format', { target: 'p0', color: 'rojo' })}\n${FINISH()}`, `${block('set_format', { target: 'p0', color: 'FF0000' })}\n${FINISH()}`]);
  assert.equal((await edit(doc, 'pon CAPÍTULO 1 en rojo', colour)).ok, true);
  assert.match(colour.seen.edits[1].messages.map((message) => message.content).join('\n'), /usa hexadecimal, por ejemplo FF0000/);
  const flat = textModel(['```tool_call\n{"tool":"replace_text","find":"100 personas","replace":"120 personas"}\n```\n```tool_call\n{"tool":"finish","status":"done","summary":"Cambié la muestra.","expected_values":["120 personas"]}\n```']);
  const out = await edit(word(SAMPLE), 'cambia 100 personas por 120', flat);
  assert.equal(out.ok, true, out.message);
  assert.equal(texts(out.buffer)[1], 'La muestra fue de 120 personas.');
});

test('an example or a list of records in an answer stays text', async () => {
  const known = new Set(['web_search']);
  const envelope = '```json\n{"role":"assistant","tool_calls":[{"id":"c1","type":"function","function":{"name":"web_search","arguments":"{}"}}]}\n```';
  const records = '```json\n[{"name":"Laptop","price":999},{"name":"Mouse","price":15}]\n```';
  for (const text of [envelope, records]) assert.deepEqual(parsePromptedToolCalls(text, known).toolCalls, [], text);
  let searches = 0;
  const openai = { chat: { completions: { create: async () => ({ choices: [{ message: { role: 'assistant', content: `Aquí tienes:\n${records}` }, finish_reason: 'stop' }], usage: {} }) } } };
  const out = await reactAgent.run(openai, { query: 'muéstrame un ejemplo', maxSteps: 3, model: 'gpt-6-luna', toolCallMode: 'prompted',
    tools: [{ name: 'web_search', description: 'Busca', parameters: { type: 'object', properties: { query: { type: 'string' } } }, execute: async () => { searches += 1; return {}; } }] });
  assert.equal(searches, 0);
  assert.match(out.finalAnswer, /"Laptop"/);
});
