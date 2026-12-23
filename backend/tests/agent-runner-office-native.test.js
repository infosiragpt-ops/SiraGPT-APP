'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const office = require('../src/services/agent-runner/tools.office');
const { makeToolExecutors } = require('../src/services/agent-runner/tools');
const { createSandbox } = require('../src/services/doc-agent/sandbox');

const PY = path.join(__dirname, 'python');
function python(command, args = [], input) {
  const proc = spawnSync('python3', ['-B', '-c', 'import sys;sys.path.insert(0,sys.argv[1]);' + command, PY, ...args],
    { input, timeout: 60_000, maxBuffer: 8_000_000 });
  assert.equal(proc.status, 0, String(proc.stderr));
  return proc.stdout;
}

const available = spawnSync('python3', ['-c', 'import lxml,pptx,openpyxl,docx']).status === 0;
const render = process.env.SIRA_TEST_LIBREOFFICE === '1';
if (process.env.CI || render) assert.ok(available, 'native Office tests require lxml, openpyxl, python-docx and python-pptx');

async function engine(t) {
  const sandbox = await createSandbox({ driver: 'local' });
  t.after(() => sandbox.destroy());
  await sandbox.exec('mkdir -p /workspace/outputs /workspace/uploads /workspace/previews /workspace/tmp', { timeoutMs: 10_000 });
  assert.equal(await office.installOfficeEngine(sandbox), true);
  const events = [];
  return { sandbox, events, agent: makeToolExecutors(sandbox, { office: { enabled: true } }),
    tools: office.makeOfficeToolExecutors(sandbox, { visionVerifier: null, onVerify: v => events.push(v) }) };
}

test('native Office operations round-trip, fail atomically and preserve sources', { skip: !available }, () => {
  const result = spawnSync('python3', ['-B', path.join(PY, 'test_sira_office_native.py'), '-v'],
    { encoding: 'utf8', timeout: 90_000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Ran \d+ tests/);
});

test('template tool writes speaker notes, then edits and verifies the correct slide in a real package',
  { skip: !available, timeout: 140_000 }, async t => {
    const { sandbox, agent, tools, events } = await engine(t);
    const initial = python('import io;from test_sira_office_native import deck;f=io.BytesIO();deck(f,notes="No conservar");sys.stdout.buffer.write(f.getvalue())');
    const template = 'uploads/modelo.pptx';
    const args = { topic: 'Observatorio', template, title: 'Datos 2026', filename: 'resumen.pptx' };
    await sandbox.putFile(template, initial);
    const notes = 'Revisar con el equipo.\n' + 'Zona alta. '.repeat(140) + 'Fin.';
    const outline = [{ title: 'Crecimiento', bullets: ['Norte'], notes }];
    assert.match(await agent.create_presentation({ ...args, outline: [{}, ...outline] }), /^ERROR: E_PARAMS/);
    assert.match(await agent.create_presentation({ ...args, outline: [{ title: 'X', notes: 'x'.repeat(16001) }] }), /^ERROR: E_PARAMS/);
    const response = await agent.create_presentation({ ...args, outline });
    assert.doesNotMatch(response, /^ERROR:/);
    const created = JSON.parse(response);
    assert.equal(created.notesSlides, 1);
    assert.deepEqual(created.warnings, []);
    const src = 'outputs/resumen.pptx';
    const dst = 'outputs/con-notas.pptx';
    const inspect = JSON.parse(await tools.inspect_document({ path: src, slide: 2 })).slides[0];
    assert.equal(inspect.notes_truncated, true);
    assert.equal(inspect.notes, notes.slice(0, 1200));
    const first = await sandbox.readFile(src);
    const wrong = await tools.office_edit({ src, dst, ops: [
      { op: 'set_slide_notes', slide: 2, text: 'Cambio', expected_text: inspect.notes },
    ] });
    assert.match(wrong, /^ERROR:[\s\S]*notas cambiaron/);
    await assert.rejects(sandbox.readFile(dst));
    const edit = JSON.parse(await tools.office_edit({ src, dst, ops: [
      { op: 'set_slide_notes', slide: 2, text: 'Analizar el cambio', expected_text: notes },
      { op: 'set_slide_notes', slide: 2, text: 'Pedir ejemplos', append: true },
    ] }));
    assert.equal(edit.ok, true);
    const actual = 'Analizar el cambio\nPedir ejemplos';
    // Follow the actual slide relationship. Templates can reserve part numbers.
    const part = python('import io;from pptx import Presentation;print(Presentation(io.BytesIO(sys.stdin.buffer.read())).slides[1].notes_slide.part.partname)', [], first);
    assert.deepEqual(edit.changed_parts, [part.toString().trim().slice(1)]);
    const allNotes = 'import io,json;from test_sira_office_native import slide_data;print(json.dumps([v[1] for v in slide_data(io.BytesIO(sys.stdin.buffer.read()))]))';
    assert.deepEqual(JSON.parse(python(allNotes, [], first)), [null, notes]);
    assert.deepEqual(JSON.parse(python(allNotes, [], await sandbox.readFile(dst))), [null, actual]);
    assert.deepEqual(await sandbox.readFile(src), first);
    assert.deepEqual(await sandbox.readFile(template), initial);
    if (render) {
      for (const [slide, text, valid] of [[2, actual, true], [2, 'Crecimiento', false], [1, actual, false]]) {
        const result = await tools.verify_visual({ before: src, after: dst, checklist: ['Revisar notas del orador'],
          expect: { notes: [{ slide, text }], contains: [{ page: 2, text: 'Crecimiento' }], same_page_count: true,
            allowed_parts: edit.changed_parts } });
        const summary = typeof result === 'string' ? result : result.text;
        assert.equal(events.at(-1)?.passed, valid, summary);
        assert.equal(events.at(-1).checksOk, valid);
        assert.match(summary, valid ? /VEREDICTO: VERIFICADO/ : /notas del orador sin confirmar/);
      }
    }
  });

test('a render from an older engine without notes verification cannot attest to speaker notes', async () => {
  const old = {
    async exec() { return { stdout: JSON.stringify({ ok: true, summary: 'Render OK' }) }; },
    async writeFile() {},
  };
  const tools = office.makeOfficeToolExecutors(old);
  const out = await tools.verify_visual({ after: 'outputs/nota.pptx', checklist: ['Notas'],
    expect: { notes: [{ slide: 2, text: 'Contexto' }] } });
  assert.match(out, /^ERROR: verificación fallida[\s\S]*notas del orador sin confirmar/);
});

test('native callout and text remain separate, addressable shapes in the saved deck',
  { skip: !available, timeout: 100_000 }, async t => {
    const { sandbox, tools, events } = await engine(t);
    const initial = python('import io;from test_sira_office_native import deck;f=io.BytesIO();deck(f,notes="Guion original");sys.stdout.buffer.write(f.getvalue())');
    const src = 'uploads/fondo.pptx';
    const dst = 'outputs/demanda.pptx';
    await sandbox.putFile(src, initial);
    const ops = [
      { op: 'insert_shape', name: 'Demanda', preset: 'roundRect', slide: 1, text: '+14 %', bold: true,
        x_mm: 13, y_mm: 45, w_mm: 81, h_mm: 40, fill: '193B89', size_pt: 22, alt: 'Incremento porcentual' },
      { op: 'insert_textbox', name: 'Zona', slide: 1, text: 'Zona norte', x_mm: 107, y_mm: 45, w_mm: 95, h_mm: 40,
        color: '153562', size_pt: 19, align: 'center', valign: 'middle' },
    ];
    const edited = JSON.parse(await tools.office_edit({ src, dst, ops }));
    assert.deepEqual(edited.changed_parts, ['ppt/slides/slide1.xml']);
    const slide = JSON.parse(await tools.inspect_document({ path: dst, slide: 1 })).slides[0];
    assert.equal(slide.notes, 'Guion original');
    assert.deepEqual(slide.shapes.slice(-2).map(s => [s.name, s.text, s.x_mm, s.h_mm]),
      [['Demanda', '+14 %', 13, 40], ['Zona', 'Zona norte', 107, 40]]);
    const bytes = await sandbox.readFile(dst);
    const invalid = await tools.office_edit({ src, dst, ops: [...ops, { ...ops[0], name: 'Fuera', x_mm: 300 }] });
    assert.match(invalid, /^ERROR:/);
    assert.deepEqual(await sandbox.readFile(src), initial);
    assert.deepEqual(await sandbox.readFile(dst), bytes);
    if (render) {
      const result = await tools.verify_visual({ before: src, after: dst, checklist: ['Dos formas nuevas'],
        expect: { contains: ['Balance 2024', 'Zona norte', '+14 %'], notes: [{ slide: 1, text: 'Guion original' }],
          same_page_count: true, allowed_parts: edited.changed_parts } });
      assert.equal(events.at(-1)?.passed, true, typeof result === 'string' ? result : result.text);
    }
  });

test('native edits require both a fresh read and a check of the final output, including direct operation receipts', () => {
  const { needsVerification, outputReceipt } = require('../src/services/agent-runner/verify');
  const gate = steps => needsVerification(steps, { strict: true }).reason;
  const read = path => ({ tool: 'inspect_document', ok: true, args: { path } });
  const check = path => ({ tool: 'verify_visual', ok: true, args: { after: path } });
  const ops = ['set_text_format', 'insert_shape', 'insert_textbox', 'set_slide_notes', 'insert_row', 'delete_row', 'insert_column', 'delete_column', 'set_range', 'fill_formula'];
  for (const op of ops) {
    const ext = /_(row|column)$/.test(op) ? 'docx' : /^(set_range|fill_formula)$/.test(op) ? 'xlsx' : 'pptx';
    const src = 'uploads/source.' + ext, dst = 'outputs/current.' + ext, after = 'outputs/revision.' + ext;
    const next = { tool: 'office_edit', args: { src: dst, dst: after, ops: [{ op: ext === 'docx' ? 'set_cell_text' : ext === 'xlsx' ? 'set_cell_style' : 'set_fill' }] }, ok: true };
    assert.ok(office.OFFICE_OPS.includes(op));
    for (const tool of [op, 'office_edit']) {
      const args = { src, ops: [{ op }] };
      const receipt = outputReceipt(tool, args, JSON.stringify({ ok: true, dst }));
      assert.equal(receipt.writtenOutput, dst);
      const write = { tool, args, ...receipt, ok: true };
      assert.equal(gate([write]), 'missing_visual_verify');
      assert.equal(gate([read(dst), write, check(dst), read(src)]), 'missing_document_inspection');
      assert.equal(gate([write, read(dst), check(dst)]), null);
      assert.equal(gate([write, read(dst), next, check(after)]), 'missing_document_inspection');
      assert.equal(gate([write, next, read(after), check(after)]), null);
      assert.equal(gate([write, next, read(after), check(after), { ...read(after), ok: false }]), 'missing_document_inspection');
    }
  }
});

test('Word agent changes table structure and cells, rejects stale deletion, then reopens and renders the saved copy',
  { skip: !available, timeout: 120_000 }, async t => {
    const { sandbox, agent, tools, events } = await engine(t);
    const src = 'uploads/informe.docx', dst = 'outputs/revision.docx';
    const initial = python('from test_sira_office_native import NativeTest;c=NativeTest();c.setUp();c.word_table();sys.stdout.buffer.write(c.src.read_bytes());c.doCleanups()');
    await sandbox.putFile(src, initial);
    const before = JSON.parse(await agent.inspect_document({ path: src }));
    assert.deepEqual(before.tables[0], { t: 0, cols: 3, rows: 4, structural_editable: true });
    const line = async (path, selection) => JSON.parse(await agent.inspect_document({ path, table: 0, ...selection })).values;
    const row = await line(src, { row: 2 });
    assert.deepEqual(row, ['Sur', '24', '47']);
    assert.deepEqual(await line(src, { col: 2 }), ['Final', '47', '47', '27']);
    const ops = [
      { op: 'delete_row', table: 0, row: 2, expected: row },
      { op: 'delete_column', table: 0, col: 1, expected: ['Base', '24', '35'] },
      { op: 'insert_column', table: 0, col: 2, values: ['Control', 'Correcto', 'Revisar'] },
      { op: 'insert_row', table: 0, row: 2, values: ['Centro', '19', ''] },
      { op: 'set_cell_text', table: 0, row: 2, col: 2, expected_text: '', text: 'En curso' },
    ];
    const res = await agent.office_edit({ src, dst, ops });
    assert.doesNotMatch(res, /^ERROR:/);
    const edit = JSON.parse(res);
    assert.deepEqual(edit.applied.map(item => item.op), ops.map(item => item.op));
    assert.deepEqual(edit.changed_parts, ['word/document.xml']);
    const result = JSON.parse(await agent.inspect_document({ path: dst, query: 'En curso' }));
    assert.deepEqual(result.paragraphs.map(p => p.table), [{ t: 0, row: 2, col: 2 }]);
    assert.deepEqual(await line(dst, { row: 2, col: 2 }), ['En curso']);
    const file = await sandbox.readFile(dst);
    const values = python('import io,json;from docx import Document;d=Document(io.BytesIO(sys.stdin.buffer.read()));print(json.dumps([[c.text for c in r.cells] for r in d.tables[0].rows]))', [], file);
    assert.deepEqual(JSON.parse(values), [['Sede', 'Final', 'Control'], ['Sur', '47', 'Correcto'],
      ['Centro', '19', 'En curso'], ['Norte', '27', 'Revisar']]);
    const stale = await agent.office_edit({ src, dst, ops: [ops[0], { ...ops[1], expected: ['Base', '24', '99'] }] });
    assert.match(stale, /^ERROR:[\s\S]*no coincide/);
    assert.deepEqual(await sandbox.readFile(src), initial);
    assert.deepEqual(await sandbox.readFile(dst), file);
    if (render) {
      for (const [index, valid] of [[2, true], [3, false]]) {
        const verification = await tools.verify_visual({ before: src, after: dst, checklist: ['Actualizar la tabla'],
          expect: { allowed_parts: edit.changed_parts, not_contains: ['Base'],
            tables: [{ table: 0, rows: 4, cols: 3, cells: [{ row: index, col: 2, text: 'En curso' }] }],
            contains: ['Conservar antes', 'Centro', 'En curso', 'Norte', 'Revisar', 'Otra tabla', 'Conservar después'] } });
        const summary = typeof verification === 'string' ? verification : verification.text;
        assert.equal(events.at(-1)?.passed, valid, summary);
        assert.equal(events.at(-1).checksOk, valid);
        if (!valid) assert.match(summary, /tabla de Word sin confirmar/);
      }
    }
  });

test('an incomplete spreadsheet receipt cannot attest to cells or stored formulas', async () => {
  for (const key of ['cells', 'formulas']) {
    const old = {
      async exec() { return { stdout: JSON.stringify({ ok: true, summary: 'Render OK', [key]: { ok: true, checked: 1 } }) }; },
      async writeFile() {},
    };
    const tools = office.makeOfficeToolExecutors(old);
    const out = await tools.verify_visual({ after: 'outputs/datos.xlsx', checklist: ['Importes'],
      expect: { [key]: key === 'cells' ? { '1!D3': 80, '1!D4': 32 } : { '1!D3': '=B3*C3', '1!D4': '=B4*C4' } } });
    assert.match(out, /^ERROR: verificación fallida[\s\S]*Excel sin confirmar/);
  }
});

// A verify_visual call can spend up to 170 s converting two PDFs and a
// recalculated workbook. Give each independent verdict a fresh sandbox and
// its own timeout, so the negative case cannot inherit the first receipt.
for (const valid of (render ? [true, false] : [true])) {
  const title = valid
    ? 'spreadsheet tools write a typed matrix, translate a block and reopen the saved formulas'
    : 'spreadsheet tools reject type coercion and a different formula with the same result';
  test(title,
    { skip: !available, timeout: 195_000 }, async t => {
      const { sandbox, agent, tools, events } = await engine(t);
      const initial = python('import io;from test_sira_office_native import ledger;f=io.BytesIO();ledger(f);sys.stdout.buffer.write(f.getvalue())');
      const src = 'uploads/base.xlsx', dst = 'outputs/plan.xlsx';
      await sandbox.putFile(src, initial);
      const read = async (path, range) => JSON.parse(await agent.inspect_document({ path, sheet: '1', range })).sheets[0].cells;
      const cells = await read(src, 'B2:C3');
      assert.deepEqual(cells.map(c => c.value), [2, 6, 3, 11]);
      const ops = [
        { op: 'set_range', sheet: '1', range: 'B2:C3', values: [[5, 6], [4, 20]],
          expected: [cells.slice(0, 2), cells.slice(2)].map(row => row.map(c => c.value)) },
        { op: 'fill_formula', sheet: '1', range: 'D2:D4', formula: '=B2*C2' },
        { op: 'fill_formula', sheet: '1', range: 'E2:E4', formula: "=D2*$F$1+'O''Brien! Plan'!$C$2" },
      ];
      const saved = JSON.parse(await agent.office_edit({ src, dst, ops }));
      assert.equal(saved.ok, true);
      assert.deepEqual(saved.applied.map(o => o.changed), [3, 3, 3]);
      const out = await sandbox.readFile(dst);
      const formulas = await read(dst, 'D3:E3');
      assert.deepEqual(formulas.map(c => c.formula), ['=B3*C3', "=D3*$F$1+'O''Brien! Plan'!$C$2"]);
      const stale = await agent.office_edit({ src, dst, ops: [ops[1], { ...ops[0], expected: [[2, 6], [3, 99]] }] });
      assert.match(stale, /^ERROR:[\s\S]*C3 ya no coincide/);
      if (render) {
        const base = { before: src, after: dst, checklist: ['Recalcular los importes y el impuesto'] };
        assert.equal(events.length, 0);
        const verified = await tools.verify_visual({ ...base, expect: { allowed_parts: saved.changed_parts,
          cells: { '1!D2': 30, '1!D3': 80, '1!D4': 32, '1!E3': 18.4, "'O''Brien! Plan'!C2": 4,
            '1!G1': valid ? true : 1, '1!H1': valid ? 1 : '1' },
          formulas: { '1!D3': valid ? '=B3*C3' : '=C3*B3', '1!E3': formulas[1].formula } } });
        const summary = typeof verified === 'string' ? verified : verified.text;
        assert.equal(events.length, 1, summary);
        assert.equal(events[0].passed, valid, summary);
        assert.equal(events[0].checksOk, valid, summary);
        if (!valid) {
          assert.match(summary, /Excel sin confirmar/);
          for (const addr of ['1!G1', '1!H1', '1!D3']) assert.ok(summary.includes('✗ ' + addr), summary);
        }
      }
      assert.deepEqual(await sandbox.readFile(src), initial);
      assert.deepEqual(await sandbox.readFile(dst), out);
    });
}

test('an exact style requirement cannot be attested by a renderer that only checks text', async () => {
  const old = { async exec() { return { stdout: JSON.stringify({ ok: true, summary: 'Render OK' }) }; }, async writeFile() {} };
  const tools = office.makeOfficeToolExecutors(old);
  const spec = { slide: 1, shape: 'Plan', find: 'En revisión', occurrence: 2, bold: true };
  const out = await tools.verify_visual({ after: 'outputs/plan.pptx', checklist: ['Segunda frase en negrita'],
    expect: { slide_styles: [spec] } });
  assert.match(out, /^ERROR: verificación fallida[\s\S]*formato de diapositiva sin confirmar/);
});

test('PowerPoint native styling checks the exact phrase, slide, shape and remaining text', {
  skip: !available, timeout: 110_000,
}, async t => {
  const { sandbox, agent, tools, events } = await engine(t);
  const src = 'uploads/plan.pptx', dst = 'outputs/avance.pptx';
  const initial = python('import io;from test_sira_office_native import phrase_deck;f=io.BytesIO();phrase_deck().save(f);sys.stdout.buffer.write(f.getvalue())');
  await sandbox.putFile(src, initial);
  const spec = { slide: 1, shape: 'Plan', find: 'En revisión', occurrence: 2, color: 'C12D4E', bold: true, size_pt: 25 };
  const saved = JSON.parse(await agent.office_edit({ src, dst, ops: [{ op: 'set_text_format', ...spec }] }));
  assert.equal(saved.ok, true);
  assert.equal(saved.applied[0].matches, 1);
  assert.equal(saved.applied[0].runs_formatted, 2);
  assert.deepEqual(saved.changed_parts, ['ppt/slides/slide1.xml']);
  assert.deepEqual(await sandbox.readFile(src), initial);
  const updated = await sandbox.readFile(dst);
  const read = JSON.parse(await agent.inspect_document({ path: dst, detail: true, slide: 1, query: 'Lima' }));
  const shape = read.slides[0].shapes[0];
  assert.equal(shape.name, 'Plan');
  assert.equal(shape.style_runs_truncated, false);
  assert.equal(shape.style_runs.filter(s => s.bold && s.color === spec.color && s.size_pt === 25)
    .map(r => r.text).join(''), 'En revisión');
  assert.equal(read.slides[0].notes, spec.find);
  if (!render) return;
  for (const occurrence of [2, 1]) {
    const ok = occurrence === 2;
    const result = await tools.verify_visual({ before: src, after: dst, checklist: ['Destacar solo la segunda fila'],
      expect: { slide_styles: [{ ...spec, occurrence, preserve_others: true }], allowed_parts: saved.changed_parts } });
    const summary = typeof result === 'string' ? result : result.text;
    assert.equal(events.at(-1)?.passed, ok, summary);
    assert.equal(events.at(-1).checksOk, ok, summary);
    assert.match(summary, ok ? /VEREDICTO: VERIFICADO/ : /formato de diapositiva sin confirmar/);
  }
  assert.deepEqual(await sandbox.readFile(dst), updated);
});
