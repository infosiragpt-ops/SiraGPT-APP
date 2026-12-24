'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument, StandardFonts, degrees } = require('pdf-lib');
const { runDocumentAgent } = require('../src/services/doc-agent');
const { unquotedReplacementPairs } = require('../src/services/doc-agent/pdf-output-validation');
const { collectValidOutputs } = require('../src/services/agent-runner');

const instruction = 'En el PDF cambia solamente «Proyecto revisado» por «Proyecto final». Conserva «Aprobado» y CONTROL_SIN_CAMBIOS.';

async function pdfWith(title, { control = true } = {}) {
  const document = await PDFDocument.create();
  const page = document.addPage([595, 842]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.drawText(title, { x: 50, y: 710, size: 12, font });
  page.drawText('Aprobado', { x: 50, y: 680, size: 12, font });
  if (control) page.drawText('CONTROL_SIN_CAMBIOS', { x: 50, y: 650, size: 12, font });
  return Buffer.from(await document.save());
}

function clientThatWrites(bytes) {
  const encoded = bytes.toString('base64');
  let calls = 0;
  return { chat: { completions: { async create() {
    calls += 1;
    return { choices: [{ message: calls === 1 ? {
      content: null,
      tool_calls: [{ id: 'write-pdf', type: 'function', function: {
        name: 'bash', arguments: JSON.stringify({ command: `printf '%s' '${encoded}' | base64 -d > /workspace/outputs/editado.pdf` }),
      } }],
    } : { content: 'Terminé la edición.', tool_calls: [] } }] };
  } } } };
}

async function runWith(source, output, task = instruction) {
  const events = [];
  const result = await runDocumentAgent({
    files: [{ name: 'original.pdf', buffer: source }],
    instruction: task, model: 'test-selected-model', client: clientThatWrites(output),
    route: 'sandbox', driver: 'local', maxAttempts: 1,
    onEvent: (event) => events.push({ type: event.type, reason: event.reason }),
  });
  return { result, events };
}

async function runAgentOutputCheck(source, output, request) {
  const events = [];
  const outputs = await collectValidOutputs(
    { collectOutputs: async () => [{ name: 'editado.pdf', buffer: output }] },
    (event) => events.push(event),
    { files: [{ name: 'original.pdf', buffer: source }], instruction: request, isEdit: true },
  );
  return { output: outputs[0], events };
}

test('an unreadable PDF is rejected before the document editor can publish it', async () => {
  const source = await pdfWith('Proyecto revisado');
  const { result, events } = await runWith(source, Buffer.from('definitely not a PDF'));
  assert.equal(result.outputs.length, 1);
  assert.equal(result.outputs[0].valid, false);
  assert.ok(events.some((event) => event.type === 'output_invalid' && event.reason === 'pdf_unreadable'));
});

test('a byte-different PDF without the requested text change is rejected', async () => {
  const source = await pdfWith('Proyecto revisado');
  const unchanged = Buffer.concat([source, Buffer.from('\n% harmless trailing comment\n')]);
  const { result, events } = await runWith(source, unchanged);
  assert.equal(result.outputs.length, 1);
  assert.equal(result.outputs[0].valid, false);
  assert.ok(events.some((event) => event.type === 'output_invalid' && event.reason === 'pdf_edit_unverified'));
});

test('a reopened PDF passes when only the requested text changes at the same position', async () => {
  const source = await pdfWith('Proyecto revisado');
  const edited = await pdfWith('Proyecto final');
  const { result } = await runWith(source, edited);
  assert.equal(result.outputs.length, 1);
  assert.equal(result.outputs[0].valid, true);
  assert.equal(result.stoppedReason, 'final');
});

test('a PDF that drops an unrelated control is rejected despite containing the new title', async () => {
  const source = await pdfWith('Proyecto revisado');
  const edited = await pdfWith('Proyecto final', { control: false });
  const { result, events } = await runWith(source, edited);
  assert.equal(result.outputs[0].valid, false);
  assert.ok(events.some((event) => event.type === 'output_invalid' && event.reason === 'pdf_edit_unverified'));
});

test('the general agent rejects a readable PDF that keeps the old quoted title', async () => {
  const source = await pdfWith('Proyecto revisado');
  const unchanged = Buffer.concat([source, Buffer.from('\n% harmless trailing comment\n')]);
  const { output, events } = await runAgentOutputCheck(source, unchanged, instruction);
  assert.equal(output.valid, false);
  assert.equal(output.validation?.passed, false);
  assert.ok(events.some((event) => event.type === 'output_invalid' && event.reason === 'pdf_edit_unverified'));
});

test('the general agent rejects an unreadable PDF before it can be marked valid', async () => {
  const source = await pdfWith('Proyecto revisado');
  const { output, events } = await runAgentOutputCheck(source, Buffer.from('definitely not a PDF'), instruction);
  assert.equal(output.valid, false);
  assert.equal(output.validation?.passed, false);
  assert.ok(events.some((event) => event.type === 'output_invalid' && event.reason === 'pdf_unreadable'));
});

test('an unquoted literal PDF replacement is checked before marking the artifact valid', async () => {
  const source = await pdfWith('Proyecto revisado');
  const unchanged = Buffer.concat([source, Buffer.from('\n% harmless trailing comment\n')]);
  const request = 'Cambia Proyecto revisado por Proyecto final. Conserva Aprobado y CONTROL_SIN_CAMBIOS.';
  const { output } = await runAgentOutputCheck(source, unchanged, request);
  assert.equal(output.valid, false);
  assert.equal(output.validation?.passed, false);
  const edited = await pdfWith('Proyecto final');
  const { output: accepted } = await runAgentOutputCheck(source, edited, request);
  assert.equal(accepted.valid, true);
  assert.equal(accepted.validation?.passed, true);
});

test('an explicit unquoted replacement fails when its old text is absent from the source PDF', async () => {
  const source = await pdfWith('Proyecto revisado');
  const changedBytes = Buffer.concat([source, Buffer.from('\n% harmless trailing comment\n')]);
  const request = 'Cambia Título fantasma por Proyecto final. Conserva Aprobado.';
  const { output, events } = await runAgentOutputCheck(source, changedBytes, request);
  assert.equal(output.valid, false);
  assert.equal(output.validation?.reason, 'pdf_source_text_missing');
  assert.ok(events.some((event) => event.type === 'output_invalid' && event.reason === 'pdf_source_text_missing'));
});

test('the unquoted parser keeps conservation prose out of the replacement value', async () => {
  const request = 'Cambia Proyecto revisado por Proyecto final y conserva Aprobado y CONTROL_SIN_CAMBIOS';
  assert.deepEqual(unquotedReplacementPairs(request), [{ before: 'Proyecto revisado', after: 'Proyecto final' }]);
  assert.deepEqual(unquotedReplacementPairs('Cambia el color rojo por azul.'), []);
  const source = await pdfWith('Proyecto revisado');
  const edited = await pdfWith('Proyecto final');
  const { output } = await runAgentOutputCheck(source, edited, request);
  assert.equal(output.valid, true);
});

test('a PDF edit without its source fails closed while new PDF generation remains valid', async () => {
  const source = await pdfWith('Proyecto revisado');
  const sandbox = { collectOutputs: async () => [{ name: 'editado.pdf', buffer: source }] };
  const edit = await collectValidOutputs(sandbox, () => {}, { files: [], instruction, isEdit: true });
  assert.equal(edit[0].valid, false);
  assert.equal(edit[0].validation?.reason, 'source_missing');
  const wrongFormat = await collectValidOutputs(sandbox, () => {}, {
    files: [{ name: 'fuente.docx', buffer: Buffer.from('source file') }], instruction, isEdit: true,
  });
  assert.equal(wrongFormat[0].valid, false);
  assert.equal(wrongFormat[0].validation?.reason, 'source_missing');
  const generated = await collectValidOutputs(sandbox, () => {}, { files: [], instruction: 'Crea un PDF', isEdit: false });
  assert.equal(generated[0].valid, true);
});

test('explicit conversion from a non-PDF source accepts only a readable PDF result', async () => {
  const output = await pdfWith('Proyecto final');
  const context = {
    files: [{ name: 'fuente.docx', buffer: Buffer.from('source file') }],
    instruction: 'Convierte el DOCX adjunto a PDF.', isEdit: true,
  };
  const readable = await collectValidOutputs(
    { collectOutputs: async () => [{ name: 'convertido.pdf', buffer: output }] }, () => {}, context,
  );
  assert.equal(readable[0].valid, true);
  assert.equal(readable[0].validation?.reason, 'pdf_readable');
  const unreadable = await collectValidOutputs(
    { collectOutputs: async () => [{ name: 'convertido.pdf', buffer: Buffer.from('not a PDF') }] }, () => {}, context,
  );
  assert.equal(unreadable[0].valid, false);
  assert.equal(unreadable[0].validation?.reason, 'pdf_unreadable');
});

test('the general agent accepts a verified PDF literal edit', async () => {
  const source = await pdfWith('Proyecto revisado');
  const edited = await pdfWith('Proyecto final');
  const { output } = await runAgentOutputCheck(source, edited, instruction);
  assert.equal(output.valid, true);
  assert.equal(output.validation?.passed, true);
});

async function reports(pages, { backwards = false, move = 0 } = {}) {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (const lines of pages) {
    const page = document.addPage([420, 620]);
    const placements = lines.map((text, index) => ({ text, y: 510 - index * 34 }));
    for (const { text, y } of backwards ? placements.reverse() : placements) {
      page.drawText(text, { x: 42 + move, y, size: 13, font });
    }
  }
  return Buffer.from(await document.save());
}

const repeat = [['Informe', 'Mayo', 'Mayo'], ['Otro', 'Mayo / Mayo', 'Control']];
const target = 'En la página 2 del PDF cambia solo la segunda aparición de «Mayo» por «Junio».';
const correct = [['Informe', 'Mayo', 'Mayo'], ['Otro', 'Mayo / Junio', 'Control']];
const excessive = [['Informe', 'Junio', 'Junio'], ['Otro', 'Junio / Junio', 'Control']];

test('both agent paths retain the first occurrence and both lines on the other page', async () => {
  const original = await reports(repeat);
  const edited = await reports(correct);
  const general = await runAgentOutputCheck(original, edited, target);
  assert.equal(general.output.validation.reason, 'pdf_literal_edit_verified');
  assert.equal(general.output.valid, true);
  const local = await runWith(original, edited, target);
  assert.equal(local.result.outputs[0].valid, true);
});

test('bulk replacement must not be accepted as a scoped edit in either agent', async () => {
  const source = await reports(repeat);
  const edited = await reports(excessive);
  const general = await runAgentOutputCheck(source, edited, target);
  assert.equal(general.output.valid, false);
  const local = await runWith(source, edited, target);
  assert.equal(local.result.outputs[0].valid, false);
  assert.ok(local.events.some(event => event.type === 'output_invalid' && event.reason === 'pdf_edit_unverified'));
});

test('first instead of second, unrelated text, moved text and out-of-bounds targets fail', async () => {
  const source = await reports(repeat);
  const wrong = [['Informe', 'Mayo', 'Mayo'], ['Otro', 'Junio / Mayo', 'Control']];
  for (const [buffer, request] of [
    [await reports(wrong), target], [await reports(correct, { move: 5 }), target],
    [await reports([correct[0], [...correct[1], 'Extra']]), target],
    [await reports(excessive), target.replace('segunda', 'quinta')],
    [await reports(excessive), target.replace('página 2', 'página 20')],
    [await reports(excessive), target.replace('página 2', 'página 1 y 2')],
    [await reports(excessive), target.replace('segunda', 'penúltima')],
  ]) {
    assert.equal((await runAgentOutputCheck(source, buffer, request)).output.valid, false, request);
  }
});

test('explicit all, page-specific all, occurrence and last refer to the original layout', async () => {
  const source = await reports(repeat, { backwards: true });
  const one = [['Informe', 'Mayo', 'Junio'], repeat[1]];
  for (const [pages, request] of [
    [excessive, 'Reemplaza todas las apariciones de «Mayo» por «Junio».'],
    [[repeat[0], excessive[1]], 'En la segunda página cambia todas las apariciones de «Mayo» por «Junio».'],
    [one, 'Replace the second occurrence of "Mayo" with "Junio" in the PDF.'],
    [one, 'Reemplaza la aparición 2 de «Mayo» por «Junio».'],
    [correct, 'Replace the last occurrence of "Mayo" with "Junio".'],
    [correct, 'En la página 2 cambia la segunda aparición de Mayo por Junio.'],
  ]) {
    const result = await runAgentOutputCheck(source, await reports(pages), request);
    assert.equal(result.output.validation.reason, 'pdf_literal_edit_verified', request);
    assert.equal(result.output.valid, true, request);
  }
  const vague = await runAgentOutputCheck(source, await reports(excessive), 'Cambia «Mayo» por «Junio».');
  assert.equal(vague.output.valid, false);
});

test('literal replacement values are not templates or a second pass over new content', async () => {
  const source = await reports([['Inicial', 'Nuevo', 'Control']]);
  const task = 'Cambia «Inicial» por «Nuevo» y «Nuevo» por «Final».';
  const intended = await reports([['Nuevo', 'Final', 'Control']]);
  const cascade = await reports([['Final', 'Final', 'Control']]);
  assert.equal((await runAgentOutputCheck(source, intended, task)).output.valid, true);
  assert.equal((await runAgentOutputCheck(source, cascade, task)).output.valid, false);
  const cash = await reports([['$&', 'Nuevo', 'Control']]);
  assert.equal((await runAgentOutputCheck(source, cash, 'Cambia «Inicial» por «$&».')).output.valid, true);
});


test('unchanged text coordinates do not excuse a page rotated or cropped around them', async () => {
  const original = await reports(repeat);
  for (const change of ['rotate', 'crop']) {
    const altered = await PDFDocument.load(await reports(correct));
    const page = altered.getPage(0);
    if (change === 'rotate') page.setRotation(degrees(180));
    else {
      page.setMediaBox(-20, -20, 510, 710);
      page.setCropBox(30, 35, 420, 620);
    }
    const result = await runAgentOutputCheck(original, Buffer.from(await altered.save()), target);
    assert.equal(result.output.valid, false, change);
  }
});

test('quoted literals that resemble selectors stay literal, including scope words in the new text', async () => {
  const original = await reports([['Page 3', 'Control']]);
  const result = await runAgentOutputCheck(original, await reports([['Page 7', 'Control']]), 'Replace "Page 3" with "Page 7".');
  assert.equal(result.output.valid, true);
  const many = await reports(repeat);
  const global = await reports(excessive);
  for (const request of [
    'Cambia «Mayo» por «Junio». Conserva todo lo demás.',
    'En las páginas 1 a 2 cambia «Mayo» por «Junio».',
    'En la página 1 y la página 2 cambia «Mayo» por «Junio».',
    'Reemplaza todas las apariciones de «Mayo» por «Junio», excepto la primera.',
    'Reemplaza todas las apariciones de «Mayo» por «Junio» menos la segunda.',
  ]) {
    assert.equal((await runAgentOutputCheck(many, global, request)).output.valid, false, request);
  }
});

test('multiple changes cannot offset each other or edit overlapping text', async () => {
  const source = await reports([['Mayo', 'Control']]);
  const edited = await reports([['Enero', 'Control']]);
  const request = 'Cambia «Mayo» por «Enero» y «ay» por «al».';
  assert.equal((await runAgentOutputCheck(source, edited, request)).output.valid, false);
});
