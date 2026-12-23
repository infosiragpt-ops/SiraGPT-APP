'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { analyzeRequestTokens } = require('../src/services/agents/request-token-intelligence');
const { buildUniversalTaskContract } = require('../src/services/agents/universal-task-contract');

function formats(rawUserRequest) {
  const result = analyzeRequestTokens({ rawUserRequest, fileIds: ['fixture'] });
  return result.requested_formats.map(item => item.extension);
}

function plannedOutputs(rawUserRequest) {
  const contract = buildUniversalTaskContract({ rawUserRequest, fileIds: ['fixture'] });
  return contract.multi_intent_dag.nodes.map(node => node.required_extension).filter(Boolean);
}

test('the same delivery cue selects aliases and extensions across document types', () => {
  const examples = [
    ['Analiza este PDF y dame también Word', '.docx'],
    ['Resume este Word y dame un Excel', '.xlsx'],
    ['Resume este Excel y dame un PowerPoint.', '.pptx'],
    ['Dame una presentación en Power Point a partir de datos.xlsx', '.pptx'],
    ['Analiza este PDF y dame un archivo de Word', '.docx'],
    ['De notas.pdf dame también un DOCX.', '.docx'],
    ['Analiza cuentas.final.xlsx y dame un PPTX!', '.pptx'],
    ['Con el archivo "avance.pptx", dame .XLSX.', '.xlsx'],
    ['Lee mi presupuesto.docx y dame el resultado en PDF.', '.pdf'],
    ['Lee este CSV y dame un JSON.', '.json'],
    ['Dame un CSV con datos de balance.xlsx', '.csv'],
  ];
  for (const [text, extension] of examples) {
    assert.deepEqual(formats(text), [extension], text);
    assert.deepEqual(plannedOutputs(text), [extension], text);
  }
});

test('file questions, filenames and refusals do not turn input formats into deliverables', () => {
  for (const source of ['Word', 'PowerPoint', 'Excel', 'PDF', 'propuesta.docx', 'presupuesto.xlsx', 'diapositivas.pptx', 'factura.pdf']) {
    const text = 'Dame el resumen de este ' + source + '.';
    assert.deepEqual(formats(text), [], text);
    assert.deepEqual(plannedOutputs(text), [], text);
  }
  for (const text of ['Dame solo texto, no me entregues Excel', 'Dame el resumen de este Word sin PowerPoint', 'Dame el contenido del Excel adjunto, no Word']) {
    assert.deepEqual(formats(text), [], text);
    assert.deepEqual(plannedOutputs(text), [], text);
  }
  for (const text of ['Dame el resumen de PowerPoint', 'Dame el resumen del documento Word', 'Dame el resumen de Word y Excel']) {
    assert.deepEqual(plannedOutputs(text), [], text);
  }
});

test('coordinated explicit outputs keep all formats and exclude negated ones', () => {
  assert.deepEqual(formats('Dame un Word y un PDF.'), ['.docx', '.pdf']);
  assert.deepEqual(formats('Analiza datos.xlsx y dame un Word, un PowerPoint y también PDF.'), ['.docx', '.pptx', '.pdf']);
  assert.deepEqual(formats('Lee el Word adjunto y dame Excel, pero no PDF.'), ['.xlsx']);
  assert.deepEqual(plannedOutputs('No quiero PDF, dame Word.'), ['.docx']);
});

test('a research subject is not a second deliverable, even when it names Office software', () => {
  for (const [text, wanted] of [
    ['Investiga sobre Excel y crea una presentación.', ['.pptx']],
    ['Crea una presentación sobre Excel', ['.pptx']],
    ['Crea una presentación sobre cómo convertir Word a PDF', ['.pptx']],
    ['Crea un documento Word a partir de las diapositivas', ['.docx']],
    ['Crea un archivo de Excel', ['.xlsx']],
    ['Prepara un archivo de Excel', ['.xlsx']],
    ['Necesito un archivo de Word', ['.docx']],
    ['Elabora un archivo de PowerPoint', ['.pptx']],
    ['Convierte este PDF a Word y Excel', ['.docx', '.xlsx']],
    ['Convierte este PDF a Excel y Word', ['.docx', '.xlsx']],
    ['Convierte el PDF a Word y a PowerPoint', ['.docx', '.pptx']],
    ['Convierte el PDF a un Excel', ['.xlsx']],
    ['Pasa los datos de detalle.xlsx a Word y PowerPoint', ['.docx', '.pptx']],
    ['Convierte el Word a PDF', ['.pdf']],
    ['Genera un archivo en Markdown sobre Excel', ['.md']],
    ['Investiga acerca de Word y crea un Excel.', ['.xlsx']],
    ['Investiga sobre Excel y dame también un Excel.', ['.xlsx']],
    ['Analiza datos.xlsx y dame un PowerPoint sobre fórmulas de Excel.', ['.pptx']],
    ['Crea una presentación con balance.xlsx', ['.pptx']],
    ['Usa balance.xlsx y crea Word', ['.docx']],
    ['Lee este Word y crea resumen.xlsx', ['.xlsx']],
    ['Genera un informe llamado resumen.docx', ['.docx']],
  ]) {
    assert.deepEqual(formats(text), wanted, text);
    assert.deepEqual(plannedOutputs(text), wanted, text);
  }
});

test('a format exclusion does not turn an explicit list of other files into a text-only request', () => {
  for (const [text, wanted] of [
    ['Dame Word y PowerPoint sin PDF', ['.docx', '.pptx']],
    ['Analiza el Excel adjunto y dame Word y PDF sin PowerPoint', ['.docx', '.pdf']],
    ['Crea un informe Word y Excel sin PowerPoint.', ['.docx', '.xlsx']],
    ['Crea Word y Excel sin PowerPoint ni PDF.', ['.docx', '.xlsx']],
    ['Lee las cifras de datos.xlsx y dame un PowerPoint y un PDF sin Word.', ['.pptx', '.pdf']],
  ]) {
    assert.deepEqual(formats(text), wanted, text);
    assert.deepEqual(plannedOutputs(text), wanted, text);
    assert.equal(analyzeRequestTokens({ rawUserRequest: text }).context.has_text_only_directive, false);
  }
  for (const text of ['Solo texto. Dame Word y Excel sin PDF.', 'Sin Word, dame DOCX y Excel sin PDF.']) {
    assert.deepEqual(formats(text), [], text);
    assert.deepEqual(plannedOutputs(text), [], text);
  }
});

test('rejecting one format permits an explicit request for another format only', () => {
  for (const [text, wanted, rejected] of [
    ['Sin Word, dame Excel', '.xlsx', '.docx'],
    ['Dame un PowerPoint, sin PDF.', '.pptx', '.pdf'],
    ['No me entregues un PPTX, dame un DOCX.', '.docx', '.pptx'],
    ['Sin Excel, genera un PDF.', '.pdf', '.xlsx'],
    ['Analiza este Word y dame PDF sin XLSX', '.pdf', '.xlsx'],
  ]) {
    const analysis = analyzeRequestTokens({ rawUserRequest: text });
    assert.equal(analysis.context.has_text_only_directive, false, text);
    assert.deepEqual(analysis.requested_formats.map(item => item.extension), [wanted], text);
    assert.ok(analysis.excluded_formats.some(item => item.extension === rejected), text);
    const contract = buildUniversalTaskContract({ rawUserRequest: text });
    assert.equal(contract.required_extension, wanted, text);
    assert.deepEqual(plannedOutputs(text), [wanted], text);
    assert.ok(contract.required_tools.includes('create_document'), text);
    assert.ok(!contract.forbidden_tools.includes('create_document'), text);
    assert.ok(!contract.user_constraints.includes('text_only:user_requested'), text);
  }
});

test('text-only and whole-file bans override a competing format request', () => {
  for (const text of [
    'Solo texto. Sin Word, dame Excel',
    'Dame PDF, sin archivo',
    'Sin archivos, dame también Word',
    'Sin documentos, dame Excel',
    'No me adjuntes archivos, dame PDF',
    'No adjuntes nada. Sin Word, dame Excel',
    'Dame un Word sin adjuntos',
    'Dame el resumen de este Excel sin PDF',
    'Dame el resumen de ventas.xlsx sin Word',
    'Sin Word, dame DOCX',
  ]) {
    const analysis = analyzeRequestTokens({ rawUserRequest: text });
    assert.equal(analysis.context.has_text_only_directive, true, text);
    assert.deepEqual(analysis.requested_formats, [], text);
    const contract = buildUniversalTaskContract({ rawUserRequest: text });
    assert.equal(contract.artifact_required, false, text);
    assert.equal(contract.required_extension, null, text);
    assert.ok(contract.forbidden_tools.includes('create_document'), text);
    assert.ok(contract.user_constraints.includes('text_only:user_requested'), text);
  }
});

test('Spanish PDF delivery requests survive punctuation and a preceding source document', () => {
  for (const ending of ['dame PDF', 'dame también PDF.', 'dame un PDF', 'DAME TAMBIÉN UN .PDF.']) {
    const text = 'Analiza este Excel y ' + ending;
    assert.deepEqual(formats(text), ['.pdf'], text);
  }
  assert.deepEqual(formats('Dame un PDF con los datos de mi Excel adjunto'), ['.pdf']);
  assert.deepEqual(formats('Dame el resumen en PDF de este PDF.'), ['.pdf']);
  assert.deepEqual(formats('Genera mi Word y dame también PDF.'), ['.docx', '.pdf']);
});

test('a secondary PDF is a separate output while Excel remains input', () => {
  const rawUserRequest = 'Haz un informe en Word, analiza este Excel y dame también PDF.';
  assert.deepEqual(formats(rawUserRequest), ['.docx', '.pdf']);
  const contract = buildUniversalTaskContract({ rawUserRequest, fileIds: ['fixture'] });
  assert.equal(contract.multi_intent_dag.enabled, true);
  const outputs = contract.multi_intent_dag.nodes.map(node => node.required_extension).filter(Boolean);
  assert.deepEqual(outputs, ['.docx', '.pdf']);
});

test('asking about a supplied PDF must not request a new file', () => {
  for (const text of [
    'Dame el resumen de este PDF',
    'Dame el resumen de este PDF.',
    'Dame el resumen de un PDF',
    'Dame los datos del PDF adjunto.',
    'Dame un resumen de mi Excel y del PDF',
    'Dame el PDF que te envié',
    'Dame PDF adjunto',
    'Dame PDF anterior',
    'Dame PDF que subí',
    'Dame el título del archivo informe.pdf',
    'Dame solo texto, sin PDF',
    'No me entregues PDF',
  ]) {
    assert.deepEqual(formats(text), [], text);
    const contract = buildUniversalTaskContract({ rawUserRequest: text, fileIds: ['fixture'] });
    assert.equal(contract.artifact_required, false, text);
    assert.ok(!contract.multi_intent_dag.nodes.some(node => node.required_extension), text);
  }
});

test('existing explicit outputs and English source references keep their roles', () => {
  assert.deepEqual(formats('Create a Word report and export PDF'), ['.docx', '.pdf']);
  assert.deepEqual(formats('Summarize the attached PDF'), []);
  assert.deepEqual(formats('Analiza este Excel y exporta PDF'), ['.pdf']);
  assert.deepEqual(formats('Analiza este PDF y exporta el resumen en Word'), ['.docx']);
  const summary = buildUniversalTaskContract({
    rawUserRequest: 'Analiza este PDF y dame el resumen en Word', fileIds: ['fixture'],
  });
  assert.equal(summary.required_extension, '.docx');
});
