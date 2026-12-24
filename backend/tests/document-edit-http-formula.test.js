'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const PizZip = require('pizzip');
const { parseFormulaFill, fillFormula } = require('../src/services/document-editor/formula-fill');
const { operationHistory } = require('../src/services/document-editor/operation-history');
const { wordHttpApp, frames } = require('./helpers/word-http-app');

const prompt = 'rellena C2:C20 con =A2*B2, ajusta las referencias por fila';
const mixed = 'En la hoja «Ventas Perú», rellena C2:C20 con =($A2*B$1)+$F$1, ajusta las referencias por fila';
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const first = 'xl/worksheets/sheet1.xml';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const second = 'xl/worksheets/sheet2.xml';
const available = spawnSync('python3', ['-I', '-B', '-c', 'import lxml,openpyxl']).status === 0;
if (process.env.CI) assert.ok(available, 'XLSX chat tests require lxml and openpyxl');

function python(code, input) {
  const result = spawnSync('python3', ['-I', '-B', '-c', code], { input, timeout: 30000 });
  assert.equal(result.status, 0, result.stderr?.toString());
  return result.stdout;
}

function patch(bytes, part, before, after) {
  const zip = new PizZip(bytes);
  const xml = zip.file(part).asText();
  const next = xml.replace(before, after);
  assert.notEqual(next, xml, 'fixture not changed');
  zip.file(part, next);
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function book(multiple = false) {
  const bytes = python(`from openpyxl import Workbook
from openpyxl.styles import PatternFill, Font
from io import BytesIO
import sys
w=Workbook()
s=w.active
s.title='Ventas Perú'
s.append(['Unidades',4,'Importe','Dependiente',None,7])
for i in range(2,21):
    s.cell(i,1,i)
    s.cell(i,2,21-i)
    c=s.cell(i,3)
    c.number_format='#,##0.00'
    c.fill=PatternFill('solid',fgColor='FFF6CE')
    c.font=Font(name='Calibri',bold=True)
    s.cell(i,4, f'=C{i}+2')
s.freeze_panes='A2'
${multiple ? "w.create_sheet('Resumen')['A1']=\"='Ventas Perú'!C20+3\"" : ""}
out=BytesIO()
w.save(out)
sys.stdout.buffer.write(out.getvalue())`);
  // Synthetic stale caches in the target and in a dependent worksheet.
  const stale = patch(bytes, first, /(<f>C20\+2<\/f>)<v><\/v>/, '$1<v>999</v>');
  return multiple ? patch(stale, second, /<\/f><v><\/v>/, '</f><v>777</v>') : stale;
}

function verify(input, copy, variant) {
  assert.notDeepEqual(copy, input);
  const before = new PizZip(input);
  const after = new PizZip(copy);
  assert.deepEqual(Object.keys(after.files), Object.keys(before.files));
  for (const part of Object.keys(before.files)) {
    if (![first, second, 'xl/workbook.xml'].includes(part)) {
      assert.deepEqual(after.file(part).asNodeBuffer(), before.file(part).asNodeBuffer(), part);
    }
  }
  python(`from openpyxl import load_workbook
from io import BytesIO
import sys
b=sys.stdin.buffer.read()
w=load_workbook(BytesIO(b))
s=w['Ventas Perú']
assert w.calculation.fullCalcOnLoad and w.calculation.forceFullCalc
assert s.freeze_panes=='A2'
for i in range(2,21):
    assert s.cell(i,1).value==i and s.cell(i,2).value==21-i
    c=s.cell(i,3)
    assert c.data_type=='f' and c.value==${variant === 'mixed' ? "f'=($A{i}*B$1)+$F$1'" : "f'=A{i}*B{i}'"}
    assert c.number_format=='#,##0.00' and c.font.bold and c.fill.fgColor.rgb.endswith('FFF6CE')
    assert s.cell(i,4).value==f'=C{i}+2'
values=load_workbook(BytesIO(b),data_only=True)
assert values['Ventas Perú']['D20'].value is None
assert values['Ventas Perú']['C20'].value is None
if 'Resumen' in w.sheetnames:
    assert w['Resumen']['A1'].value=="='Ventas Perú'!C20+3"
    assert values['Resumen']['A1'].value is None`, copy);
}

test('only explicit, complete A1 column fills are actionable', () => {
  assert.deepEqual(parseFormulaFill(prompt), { sheet: null, range: 'C2:C20', formula: '=A2*B2', count: 19 });
  assert.deepEqual(parseFormulaFill(mixed), { sheet: 'Ventas Perú', range: 'C2:C20', formula: '=($A2*B$1)+$F$1', count: 19 });
  assert.equal(parseFormulaFill('Fill the range c2:c501 with =A2*B2, adjust references per row.').count, 500);
  for (const text of ['¿Cómo relleno C2:C20 con =A2*B2?', 'Me dijo: «' + prompt + '»', 'No ' + prompt, 'Rellena C2:C20 con datos']) {
    assert.equal(parseFormulaFill(text), null, text);
  }
  assert.equal(parseFormulaFill('Rellena C2:C502 con =A2*B2').error, 'limit');
  assert.equal(parseFormulaFill('Rellena C2:C20 con =A2*B2.').formula, '=A2*B2');
  for (const text of ['C2:D20', 'C20:C2', 'XFE1:XFE2', 'XFD1048576:XFD1048577', 'C2:C5 y E2:E5']) {
    assert.equal(parseFormulaFill('Rellena ' + text + ' con =A2*B2').error, 'range', text);
  }
});

function localSandbox(t, intercept) {
  const driver = require('../src/services/doc-agent/sandbox');
  const create = driver.createSandbox;
  return t.mock.method(driver, 'createSandbox', async options => {
    const sandbox = await create({ ...options, driver: 'local' });
    intercept?.(sandbox);
    return sandbox;
  });
}

const rowTotal = 'En la hoja «Ventas», rellena D2:D20 con =SUMA(A2:C2), ajusta las referencias por fila';

function aggregateBook() {
  const bytes = python(`import io, sys
from openpyxl import Workbook
from openpyxl.styles import Font,PatternFill
w=Workbook()
s=w.active
s.title='Ventas'
s.append(['Lote A','Lote B','Lote C','Resultado','Referencia',None,1.25,-3.75,2.5])
for row in range(2,21):
    data = [-2.5,0,2.5] if row == 2 else [row-11,row*.25,2.5]
    s.append([*data,None,'=D'+str(row)+'+1'])
    d=s['D'+str(row)]
    d.number_format='#,##0.00'
    d.font=Font(bold=True,color='084C61')
    d.fill=PatternFill('solid',fgColor='EFFBFD')
    s['M'+str(row)]=84
s.column_dimensions['M'].hidden=True
s.freeze_panes='A2'
o=w.create_sheet('Resumen')
o['A1']='=Ventas!D20+3'
o['B1']='Sin cambios'
w.properties.creator='QA'
w.properties.title='Ventas de ejemplo'
out = io.BytesIO()
w.save(out)
sys.stdout.buffer.write(out.getvalue())`);
  const stale = patch(bytes, first, /(<f>D20\+1<\/f>)<v><\/v>/, '$1<v>999</v>');
  return patch(stale, second, /<\/f><v><\/v>/, '</f><v>777</v>');
}

function verifyAggregate(source, copy, fn, ref) {
  const a = new PizZip(source), b = new PizZip(copy);
  assert.deepEqual(Object.keys(a.files), Object.keys(b.files));
  for (const part of Object.keys(a.files)) {
    if (![first, second, 'xl/workbook.xml'].includes(part)) {
      assert.deepEqual(a.file(part).asNodeBuffer(), b.file(part).asNodeBuffer(), part);
    }
  }
  python(`from io import BytesIO
from openpyxl import load_workbook
import math, sys
data = sys.stdin.buffer.read()
book = load_workbook(BytesIO(data))
values = load_workbook(BytesIO(data), data_only=True)
assert book.sheetnames == ['Ventas','Resumen']
assert book.calculation.forceFullCalc and book.calculation.fullCalcOnLoad
s = book['Ventas']
assert s.freeze_panes == 'A2' and s.column_dimensions['M'].hidden
fn, span = ${JSON.stringify(fn)}, ${JSON.stringify(ref)}
for i in range(2,21):
    inputs = [-2.5, 0, 2.5] if i == 2 else [i-11, i*.25, 2.5]
    assert [s.cell(i,j).value for j in (1,2,3)] == inputs
    assert s[f'M{i}'].value == 84 and s[f'E{i}'].value == f'=D{i}+1'
    if '$1' in span: inputs = [1.25,-3.75,2.5]
    if '$2' in span: inputs = [-2.5,0,2.5]
    number = {'SUM':sum,'MIN':min,'MAX':max,'AVERAGE':lambda row:sum(row)/len(row)}[fn](inputs)
    translated = span if '$2' in span else span.replace('2',str(i))
    target = s[f'D{i}']
    assert target.value == f'={fn}({translated})', target.value
    assert target.number_format == '#,##0.00' and target.font.bold and target.fill.fgColor.rgb.endswith('EFFBFD')
    cached = values['Ventas'][f'D{i}'].value
    assert type(cached) in (int,float) and math.isclose(cached, number, rel_tol=1e-14)
    assert values['Ventas'][f'E{i}'].value is None
assert values['Resumen']['A1'].value is None
assert book['Resumen']['A1'].value == '=Ventas!D20+3' and book['Resumen']['B1'].value == 'Sin cambios'`, copy);
}

test('row aggregates accept exactly one local range and canonicalize the function only', () => {
  assert.deepEqual(parseFormulaFill(rowTotal), {
    formula: '=SUM(A2:C2)', range: 'D2:D20', count: 19, aggregate: 'SUM', sheet: 'Ventas',
  });
  const mixed = 'On sheet "Ventas", fill D2:D20 with = average ( $a2 : c2 ), adjust references by row.';
  assert.equal(parseFormulaFill(mixed).formula, '=AVERAGE($A2:C2)');
  for (const expression of ['SUM(A2)', 'SUM(A2,C2)', 'SUM(A2:C2)+1', 'SUM(A2:C2;F2)', 'AVERAGE(SUM(A2:C2))',
    'SUM(Ventas!A2:C2)', 'SUM([A.xlsx]Ventas!A2:C2)', 'MIN(A:C)', 'MAX(2:2)', 'ABS(A2:C2)', 'SUM(A2:C2) y elimina B1']) {
    assert.equal(parseFormulaFill(rowTotal.replace('SUMA(A2:C2)', expression)).error, 'aggregate', expression);
  }
  for (const line of ['No ' + rowTotal, '¿Cómo ' + rowTotal + '?', 'Me encargaron: ' + rowTotal]) {
    assert.equal(parseFormulaFill(line), null);
  }
});

test('chat downloads an aggregate with original styles, translated formulas and verified numeric caches',
  { skip: !available, timeout: 120000 }, async t => {
    const h = await wordHttpApp();
    t.after(h.close);
    t.mock.method(require('../src/services/documentRenderer'), 'isConvertible', () => false);
    const sandbox = localSandbox(t);
    const source = aggregateBook();
    const id = await h.upload(source, 'Ventas.xlsx', mime);
    const options = { provider: 'QA-offline-provider', model: 'qa-offline-model', sourceVersion: 'attached' };
    h.control.beforeEdit = args => {
      assert.equal(args.llm.client, null);
      assert.equal(args.formulaTarget.sources.length, 1);
    };
    for (const [name, canonical, span] of [
      ['SUMA', 'SUM', 'A2:C2'], ['SUM', 'SUM', '$A2:$C2'], ['PROMEDIO', 'AVERAGE', '$A2:C2'],
      ['AVERAGE', 'AVERAGE', 'G$1:$I$1'], ['MIN', 'MIN', '$A2:$C2'], ['MAX', 'MAX', '$A$2:C$2'],
    ]) {
      const line = rowTotal.replace('SUMA', name).replace('A2:C2', () => span);
      const edit = () => h.edit(line, [id], 'row-' + name, options);
      const events = await frames(await edit());
      const done = events.at(-1);
      assert.equal(done.ok, true, done.content);
      assert.deepEqual(events.filter(e => e.step === 'tool_result' && e.ok).map(e => e.tool), ['open', 'set_cells', 'verify_package']);
      assert.equal(done.files.length, 1);
      const file = done.files[0];
      assert.equal(file.validation.inputSha256, hash(source));
      assert.equal(file.validation.formulaCount, 19);
      assert.equal(file.validation.cachedFormulaCount, 19);
      assert.equal(file.validation.recalculateOnOpen, true);
      const download = await h.api(file.downloadUrl);
      assert.equal(download.status, 200);
      const copy = Buffer.from(await download.arrayBuffer());
      assert.equal(file.validation.outputSha256, hash(copy));
      verifyAggregate(source, copy, canonical, span);
      const replay = (await frames(await edit())).at(-1);
      assert.equal(replay.replayed, true);
      assert.equal(replay.assistantMessageId, done.assistantMessageId);
    }
    assert.equal(sandbox.mock.callCount(), 6);
    assert.deepEqual(h.counts, { engine: 6, quota: 6, usage: 6 });
    const again = (await frames(await h.edit(rowTotal, [id], 'again', { ...options, sourceVersion: undefined }))).at(-1);
    assert.equal(again.code, 'NEEDS_INPUT');
    assert.deepEqual(again.files, []);
    assert.equal(h.counts.usage, 6);
    assert.deepEqual(fs.readFileSync(h.filesDb.files.get(id).path), source);
  });

const rowMaximum = rowTotal.replace('D2:D20', 'F2:F20').replace('SUMA(A2:C2)', 'MAX($A2:C2)');

test('chat chains two fills on the latest copy and keeps independent results, including zero',
  { skip: !available, timeout: 60000 }, async t => {
    const h = await wordHttpApp();
    t.after(h.close);
    t.mock.method(require('../src/services/documentRenderer'), 'isConvertible', () => false);
    const sandbox = localSandbox(t);
    const original = aggregateBook();
    const id = await h.upload(original, 'Ventas.xlsx', mime);
    let current = original;
    for (const [key, line] of [['sum', rowTotal], ['max', rowMaximum]]) {
      const edit = () => h.edit(line, [id], key, { provider: 'qa-offline', model: 'qa-offline' });
      const done = (await frames(await edit())).at(-1);
      assert.equal(done.ok, true, done.content);
      assert.equal(done.files.length, 1);
      const { downloadUrl, validation } = done.files[0];
      assert.equal(validation.inputSha256, hash(current));
      assert.equal(validation.cachedFormulaCount, 19);
      const response = await h.api(downloadUrl);
      assert.equal(response.status, 200);
      current = Buffer.from(await response.arrayBuffer());
      assert.equal(validation.outputSha256, hash(current));
      verifyAggregate(original, current, 'SUM', 'A2:C2');
      const replay = (await frames(await edit())).at(-1);
      assert.equal(replay.replayed, true);
      assert.equal(replay.assistantMessageId, done.assistantMessageId);
    }
    assert.deepEqual(h.counts, { engine: 2, quota: 2, usage: 2 });
    assert.equal(sandbox.mock.callCount(), 2);
    assert.deepEqual(fs.readFileSync(h.filesDb.files.get(id).path), original);
    python(`import io, sys
from openpyxl import load_workbook
data = sys.stdin.buffer.read()
s = load_workbook(io.BytesIO(data)).active
values = load_workbook(io.BytesIO(data), data_only=True).active
assert values['D2'].value == 0 and values['D20'].value == 16.5
for i in range(2,21):
    assert s[f'F{i}'].value == f'=MAX($A{i}:C{i})'
    assert values[f'F{i}'].value == max(s.cell(i,j).value for j in (1,2,3))`, current);
  });

test('previous aggregate caches require identical verified inputs and an exact independent recomputation',
  { skip: !available, timeout: 60000 }, async t => {
    localSandbox(t);
    const run = (source, line) => fillFormula(source, parseFormulaFill(line), undefined, operationHistory(() => {}));
    const sum = await run(aggregateBook(), rowTotal);
    assert.equal(sum.ok, true, sum.message);
    // Change an operand, forge an unrelated cache, introduce a dependency
    // on the new output, and use a disjoint but otherwise valid input row.
    let source = patch(sum.buffer, first, '<c r="B2" t="n"><v>0</v>', '<c r="B2" t="n"><v>4</v>');
    source = patch(source, first, /<f>SUM\(A3:C3\)<\/f><v>[^<]+<\/v>/, '<f>SUM(A3:C3)</f><v>999</v>');
    source = patch(source, first, /<f>SUM\(A4:C4\)<\/f><v>[^<]+<\/v>/, '<f>MAX(F4:H4)</f><v>0</v>');
    source = patch(source, first, /<f>SUM\(A5:C5\)<\/f><v>[^<]+<\/v>/, '<f>SUM(G1:I1)</f><v>0</v>');
    source = patch(source, first, 'SUM(A6:C6)', 'SUM(A6:C6)+0');
    const digest = hash(source);
    const result = await run(source, rowMaximum);
    assert.equal(result.ok, true, result.message);
    assert.equal(hash(source), digest);
    python(`import io, sys
from openpyxl import load_workbook
data = sys.stdin.buffer.read()
s = load_workbook(io.BytesIO(data)).active
v = load_workbook(io.BytesIO(data), data_only=True).active
assert v['B2'].value == 4 and v['F2'].value == 4
assert [s[f'D{i}'].value for i in range(2,7)] == [
    '=SUM(A2:C2)', '=SUM(A3:C3)', '=MAX(F4:H4)', '=SUM(G1:I1)', '=SUM(A6:C6)+0']
assert all(v[f'D{i}'].value is None for i in range(2,7))
assert v['D7'].value == 0.25 and v['D20'].value == 16.5`, result.buffer);
    const hidden = patch(sum.buffer, first, '<cols>', '<cols><col min="4" max="4" hidden="1"/>');
    const withHidden = await run(hidden, rowMaximum);
    assert.equal(withHidden.ok, true, withHidden.message);
    assert.match(new PizZip(withHidden.buffer).file(first).asText(), /<f>SUM\(A2:C2\)<\/f><\/c>/);
    const arithmetic = await run(sum.buffer, rowMaximum.replace('MAX($A2:C2)', 'A2*B2'));
    assert.equal(arithmetic.ok, true, arithmetic.message);
    assert.match(new PizZip(arithmetic.buffer).file(first).asText(), /<f>SUM\(A2:C2\)<\/f><\/c>/);
  });

async function rejectAggregate(source, label, instruction = rowTotal, reason) {
  const original = Buffer.from(source);
  const result = await fillFormula(source, parseFormulaFill(instruction), undefined, operationHistory(() => {}));
  assert.equal(result.code, 'NEEDS_INPUT', label);
  assert.equal(result.buffer, undefined, label);
  if (reason) assert.match(result.message, reason, label);
  assert.deepEqual(source, original, label);
}

test('row aggregates reject ambiguous inputs including text zero, underflow and lossy decimals',
  { skip: !available, timeout: 120000 }, async t => {
    localSandbox(t);
    const clean = aggregateBook();
    const zero = '<c r="B2" t="n"><v>0</v></c>';
    for (const [label, cell] of [
      ['empty', ''], ['text zero', '<c r="B2" t="inlineStr"><is><t>0</t></is></c>'],
      ['boolean false', zero.replace('t="n"', 't="b"')],
      ['cached formula', zero.replace('<v>', '<f>A2+C2</f><v>')],
      ['noncanonical number', zero.replace('>0<', '>1_000<')],
    ]) {
      await rejectAggregate(patch(clean, first, zero, cell), label, rowTotal, /numérica visible/);
    }
    for (const raw of ['1e-309', '1e308', '9007199254740993', '0.10000000000000001']) {
      await rejectAggregate(patch(clean, first, zero, zero.replace('>0<', '>' + raw + '<')), raw, rowTotal, /precisión/);
    }
    const lossy = patch(clean, first, '<v>-2.5</v>', '<v>999999999999999</v>');
    await rejectAggregate(lossy, 'total cannot be represented exactly', rowTotal, /precisión/);
    const rounded = patch(clean, 'xl/workbook.xml', '<calcPr ', '<calcPr fullPrecision="0" ');
    await rejectAggregate(rounded, 'precision as displayed', rowTotal, /precisión/);
  });

test('row aggregate guardrails cover all translated inputs, targets and work limits',
  { skip: !available, timeout: 120000 }, async t => {
    localSandbox(t);
    const source = aggregateBook();
    for (const [label, from, to] of [
      ['last target zero', '<c r="D20" s="1" t="n"></c>', '<c r="D20" s="1" t="n"><v>0</v></c>'],
      ['last source hidden', '<row r="20"', '<row r="20" hidden="1"'],
      ['middle source hidden', '<cols>', '<cols><col min="2" max="2" hidden="1"/>'],
      ['middle source merged', '</worksheet>', '<mergeCells count="1"><mergeCell ref="B12:C12"/></mergeCells></worksheet>'],
      ['protected sheet', '</worksheet>', '<sheetProtection sheet="1"/></worksheet>'],
    ]) {
      await rejectAggregate(patch(source, first, from, to), label);
    }
    for (const range of ['B2:B2', 'C2:A2', 'A2:B3', 'A$2:C2', 'A2:D2', 'A3:D3', 'A1048576:C1048576']) {
      await rejectAggregate(source, range, rowTotal.replace('A2:C2', () => range));
    }
    await rejectAggregate(source, '129 columns', rowTotal.replace('D2:D20', 'ZZ2:ZZ20').replace('A2:C2', 'A2:DY2'), /128/);
    await rejectAggregate(source, '32500 values', rowTotal.replace('D2:D20', 'ZZ2:ZZ501').replace('A2:C2', 'A2:BM2'), /32 000/);
  });

test('aggregate transfers reject a changed cache even when the formula and style agree', { skip: !available }, async t => {
  const input = aggregateBook();
  let changed = false;
  localSandbox(t, sandbox => {
    const read = sandbox.readFile;
    sandbox.readFile = async path => {
      const bytes = await read.call(sandbox, path);
      const altered = patch(bytes, first, '<f>SUM(A2:C2)</f><v>0</v>', '<f>SUM(A2:C2)</f><v>99</v>');
      changed = true;
      return altered;
    };
  });
  const result = await fillFormula(input, parseFormulaFill(rowTotal), undefined, operationHistory(() => {}));
  assert.equal(changed, true);
  assert.equal(result.code, 'NO_VALID_OUTPUT');
  assert.equal(result.buffer, undefined);
});

test('aggregate budget includes repeated absolute inputs and allows exactly 32,000 verified readings',
  { skip: !available, timeout: 60000 }, async t => {
    const source = python(`from io import BytesIO
from openpyxl import Workbook
import sys
w = Workbook()
w.active.title = 'Ventas'
w.active.append(list(range(1,129)))
out = BytesIO()
w.save(out)
sys.stdout.buffer.write(out.getvalue())`);
    const line = 'Rellena DY2:DY251 con =SUMA($A$1:$DX$1)';
    localSandbox(t);
    const result = await fillFormula(source, parseFormulaFill(line), undefined, operationHistory(() => {}));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.validation.cachedFormulaCount, 250);
    python(`from io import BytesIO
from openpyxl import load_workbook
import sys
b = sys.stdin.buffer.read()
w = load_workbook(BytesIO(b)).active
values = load_workbook(BytesIO(b),data_only=True).active
assert w.max_row == 251 and w.max_column == 129
for i in range(2,252):
    assert w[f'DY{i}'].value == '=SUM($A$1:$DX$1)'
    assert values[f'DY{i}'].value == 8256`, result.buffer);
    await rejectAggregate(source, '32128 values', line.replace('251', '252'), /32 000/);
    const other = parseFormulaFill(line.replace('DY2:DY251', 'DZ2:DZ251').replace('SUMA', 'MAX'));
    const full = await fillFormula(result.buffer, other, undefined, operationHistory(() => {}));
    assert.equal(full.ok, true, full.message);
    python(`from io import BytesIO
from openpyxl import load_workbook
import sys
b = sys.stdin.buffer.read()
s = load_workbook(BytesIO(b)).active
v = load_workbook(BytesIO(b), data_only=True).active
for i in range(2,252):
    assert s[f'DY{i}'].value == '=SUM($A$1:$DX$1)' and v[f'DY{i}'].value is None
    assert v[f'DZ{i}'].value == 128`, full.buffer);
  });

// Real multipart upload, router, reservation, sandbox, XLSX engine, SSE,
// download and replay. Auth, Prisma, usage and the optional preview are local doubles.
test('chat applies and verifies one XLSX copy offline, or rejects the entire turn', { skip: !available, timeout: 120000 }, async t => {
  const h = await wordHttpApp();
  t.after(h.close);
  t.mock.method(require('../src/services/documentRenderer'), 'isConvertible', () => false);
  const sandbox = localSandbox(t);
  const prisma = require('../src/config/database');
  const catalog = require('../src/services/ai-product-os/model-router');
  const getModel = catalog.getModel;
  t.mock.method(catalog, 'getModel', name => name === 'restricted'
    ? { plans: ['ENTERPRISE'], name: 'Restricted demo' } : getModel(name));
  let providerLookups = 0;
  for (const [table, key, empty] of [[prisma.aiModel, 'findFirst', null], [prisma.aiModel, 'findUnique', null],
    [prisma.adminConnection, 'findMany', []]]) {
    const original = table[key];
    table[key] = async () => { providerLookups++; return empty; };
    t.after(() => { table[key] = original; });
  }
  const fake = { provider: 'QA-offline-provider', model: 'qa-offline-model' };
  const seen = [];
  h.control.beforeEdit = options => { seen.push(options.llm.client); };
  const input = book();
  const multi = book(true);
  const id = await h.upload(input, 'Ventas.xlsx', mime);
  const other = await h.upload(multi, 'Varias.xlsx', mime);
  const edit = (key, line = prompt, ids = [id], extra = {}) => h.edit(line, ids, key, { ...fake, ...extra });
  const download = async done => {
    assert.equal(done.ok, true, done.content);
    assert.equal(done.files.length, 1);
    const file = done.files[0];
    assert.equal(file.format, 'xlsx');
    assert.equal(file.validation.formulaCount, 19);
    assert.equal(file.validation.recalculateOnOpen, true);
    assert.match(file.filename, /editado/i);
    const response = await h.api(file.downloadUrl);
    assert.equal(response.status, 200);
    return Buffer.from(await response.arrayBuffer());
  };

  await t.test('owner, permission and complete file selection before reserving or opening bytes', async () => {
    for (const permission of ['protected', 'read']) {
      assert.equal((await edit('lock-' + permission, prompt, [id], { permission })).status, 403);
    }
    h.auth.user.plan = 'PRO';
    try {
      const rejected = await edit('plan', prompt, [id], { model: 'restricted' });
      const body = await rejected.text();
      assert.equal(rejected.status, 403);
      assert.equal(JSON.parse(body).error, 'plan_does_not_include_model');
    } finally { h.auth.user.plan = 'ENTERPRISE'; }
    for (const ids of [[id, other], [id, 'gone'], ['missing']]) assert.equal((await edit('pick', prompt, ids)).status, 409);
    for (const ids of [[id, id], ['', id]]) assert.equal((await edit('bad', prompt, ids)).status, 400);
    const row = h.filesDb.files.get(id);
    h.filesDb.files.set(id, { ...row, userId: 'elsewhere' });
    try { assert.equal((await edit('owner')).status, 409); } finally { h.filesDb.files.set(id, row); }
    assert.deepEqual(h.counts, { engine: 0, quota: 0, usage: 0 });
    assert.equal(sandbox.mock.callCount(), 0);
  });

  const lookupsAfterRejections = providerLookups;
  await t.test('exact prompt, visible operations and idempotent receipt for a real downloaded workbook', async () => {
    const events = await frames(await edit('exact'));
    const done = events.at(-1);
    const copy = await download(done);
    verify(input, copy, 'relative');
    assert.equal(done.files[0].validation.inputSha256, hash(input));
    assert.equal(done.files[0].validation.outputSha256, hash(copy));
    assert.equal(done.files[0].validation.documentEdit.sourceFileId, id);
    const trace = JSON.stringify(h.db.rows[1].agentMetadata.activityTrace);
    assert.match(trace, /Editando las celdas/);
    assert.match(trace, /Verificando la copia/);
    assert.doesNotMatch(trace, /C2:C20|A2\*B2|Ventas/);
    const receipt = await h.api('/api/chats/chat-1/document-edit/receipt', { headers: { 'Idempotency-Key': 'exact' } });
    assert.equal(receipt.status, 200);
    assert.deepEqual((await receipt.json()).files, done.files);
    assert.match(done.content, /recalcularán al abrir/i);
    assert.deepEqual(events.filter(f => f.step === 'tool_result' && f.ok).map(f => f.tool), ['open', 'set_cells', 'verify_package']);
    const replay = (await frames(await edit('exact'))).at(-1);
    assert.equal(replay.replayed, true);
    assert.equal(replay.assistantMessageId, done.assistantMessageId);
    assert.equal(replay.files[0].downloadUrl, done.files[0].downloadUrl);
    assert.equal((await edit('exact', mixed)).status, 409);
    assert.deepEqual(h.counts, { engine: 1, quota: 1, usage: 1 });
    assert.equal(sandbox.mock.callCount(), 1);
    assert.deepEqual(h.db.rows.map(r => r.role), ['USER', 'ASSISTANT']);
  });

  await t.test('mixed and absolute references, exact sheet, stale caches removed on both tabs', async () => {
    for (const [key, line] of [['unspecified', prompt], ['wrong', mixed.replace('Perú', 'Otro')]]) {
      const done = (await frames(await edit(key, line, [other]))).at(-1);
      assert.equal(done.code, 'NEEDS_INPUT');
      assert.deepEqual(done.files, []);
      assert.match(done.content, /nombre exacto/);
    }
    const done = (await frames(await edit('mixed', mixed, [other]))).at(-1);
    verify(multi, await download(done), 'mixed');
  });

  await t.test('no fallback or partial copy for an ambiguous command or previously filled destination', async () => {
    for (const [key, line] of [['second', prompt + '; borra A2'], ['wide', 'Rellena C2:D20 con =A2*B2'], ['again', prompt]]) {
      const done = (await frames(await edit(key, line))).at(-1);
      assert.equal(done.ok, false);
      assert.deepEqual(done.files, []);
      assert.equal(done.code, 'NEEDS_INPUT');
    }
    assert.equal(h.counts.usage, 2);
  });
  await t.test('loss of access after reservation cannot redirect the edit', async () => {
    const row = h.filesDb.files.get(id);
    const opened = sandbox.mock.callCount();
    const before = h.control.beforeEdit;
    h.control.beforeEdit = () => h.filesDb.files.set(id, { ...row, deletedAt: new Date() });
    try {
      const result = (await frames(await edit('deleted', prompt, [id], { sourceVersion: 'attached' }))).at(-1);
      assert.equal(result.code, 'FILE_UNAVAILABLE');
      assert.deepEqual(result.files, []);
      assert.equal(sandbox.mock.callCount(), opened);
      assert.equal(h.counts.usage, 2);
    } finally {
      h.control.beforeEdit = before;
      h.filesDb.files.set(id, row);
    }
  });
  assert.equal(providerLookups, lookupsAfterRejections);
  assert.ok(seen.length && seen.every(client => client === null));
  assert.deepEqual(fs.readFileSync(h.filesDb.files.get(id).path), input);
  assert.deepEqual(fs.readFileSync(h.filesDb.files.get(other).path), multi);
  assert.equal((await edit('unrelated', 'Resume las cifras de este Excel.')).status, 503);
});

test('the native engine declines unsafe inputs without changing the source', { skip: !available, timeout: 120000 }, async t => {
  const clean = book();
  const op = operationHistory(() => {});
  localSandbox(t);
  for (const [label, from, to] of [
    ['occupied final cell', /(<c r="C20"[^>]*>)(?:<\/c>)/, '$1<v>42</v></c>'],
    ['protected', '</worksheet>', '<sheetProtection sheet="1"/></worksheet>'],
    ['hidden source', '<sheetData>', '<cols><col min="1" max="1" hidden="1"/></cols><sheetData>'],
    ['hidden destination', '<row r="20"', '<row r="20" hidden="1"'],
    ['merged', '</worksheet>', '<mergeCells count="1"><mergeCell ref="C19:C20"/></mergeCells></worksheet>'],
    ['validation', '</worksheet>', '<dataValidations count="1"><dataValidation sqref="C20"/></dataValidations></worksheet>'],
    ['source formula', '<v>20</v>', '<f>C20</f><v>20</v>'],
  ]) {
    const bytes = patch(clean, first, from, to);
    const before = Buffer.from(bytes);
    const result = await fillFormula(bytes, parseFormulaFill(prompt), undefined, op);
    assert.equal(result.code, 'NEEDS_INPUT', label);
    assert.equal(result.buffer, undefined);
    assert.deepEqual(bytes, before);
  }
  const formatted = code => {
    const custom = patch(clean, 'xl/styles.xml', '<numFmts count="0"/>',
      '<numFmts count="1"><numFmt numFmtId="164" formatCode="' + code + '"/></numFmts>');
    return patch(custom, 'xl/styles.xml', 'numFmtId="4"', 'numFmtId="164"');
  };
  const currency = formatted('&quot;S/&quot; #,##0.00');
  const hiddenInput = patch(formatted(';;;'), first, '<c r="B20"', '<c r="B20" s="1"');
  const sparse = patch(currency, first, /<c r="C20"[^>]*><\/c>/, '');
  const positive = await fillFormula(sparse, parseFormulaFill('Rellena C2:C20 con =A2/B2'), undefined, op);
  assert.equal(positive.ok, true, positive.message);
  python(`import io,sys
from openpyxl import load_workbook
s=load_workbook(io.BytesIO(sys.stdin.buffer.read())).active
assert s['C2'].number_format=='"S/" #,##0.00' and s['C20'].value=='=A20/B20'`, positive.buffer);
  const hidden = await fillFormula(hiddenInput, parseFormulaFill('Rellena G2:G20 con =A2*B2'), undefined, op);
  assert.equal(hidden.code, 'NEEDS_INPUT');
  assert.match(hidden.message, /visibles/);
  assert.equal((await fillFormula(formatted(';;;'), parseFormulaFill(prompt), undefined, op)).code, 'NEEDS_INPUT');
  for (const formula of ['A2+', 'A2*B2)', 'C2+1', 'C3+2', 'A2/0', 'A2/(B2-B2)', 'A1048576+B2',
    'SUM(A2)', "'[other.xlsx]Sales'!A1", 'A2+B2 y borra C1']) {
    const request = parseFormulaFill('Rellena C2:C20 con =' + formula);
    const result = await fillFormula(clean, request, undefined, op);
    assert.equal(result.code, 'NEEDS_INPUT', formula);
    assert.equal(result.buffer, undefined);
  }
});

test('a changed transfer after native verification cannot be saved', { skip: !available }, async t => {
  const input = book();
  localSandbox(t, sandbox => { sandbox.readFile = async () => input; });
  const result = await fillFormula(input, parseFormulaFill(prompt), undefined, operationHistory(() => {}));
  assert.equal(result.code, 'NO_VALID_OUTPUT');
  assert.equal(result.buffer, undefined);
});
