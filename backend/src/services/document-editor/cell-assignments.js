'use strict';

const { assertBoundedOfficePackage } = require('../document-editing/edit-output-proof');
const { cellValueKind, listXlsxSheets, splitCellRef } = require('../document-editing/xlsx-adapter');
const { pendingNotice } = require('../document-editing/xlsx-recalculation');
const { readXlsxBuffer } = require('../xlsx-safe-workbook');

const decline = message => ({ ok: false, code: 'NEEDS_INPUT', message: message + ' No se guardó una copia.' });
const invalid = { ok: false, code: 'NO_VALID_OUTPUT',
  message: 'No pude comprobar las celdas, los tipos y la integridad del XLSX. Conservé el original.' };
const unsafe = 'Elige celdas de datos visibles, sin fórmulas, combinaciones, protección, vínculos ni validaciones.';

// Check each reference in the package as well as in the workbook reader.
// Readers can collapse duplicate XML coordinates into one apparent cell.
function uniqueCoordinates(xml, addresses, writing) {
  const seen = new Set();
  for (const [, ref] of xml.matchAll(/<c\b[^>]*\sr\s*=\s*["']([A-Za-z]+\d+)["']/g)) {
    const address = ref.toUpperCase();
    if (!addresses.has(address)) continue;
    if (seen.has(address) || ref !== address) return false;
    seen.add(address);
  }
  return !writing || seen.size === addresses.size;
}

async function inspect(input, operations) {
  const addresses = new Set(operations.map(op => op.cellRef));
  if (addresses.size !== operations.length) return decline('Indica cada celda una sola vez en el pedido.');
  if (addresses.size > 12 || input.length * addresses.size > 64 * 1024 * 1024) {
    return decline('Divide los cambios en grupos de hasta 12 celdas y usa menos celdas para libros grandes.');
  }
  const zip = assertBoundedOfficePackage(input);
  if (Object.keys(zip.files).some(path => /^(?:_xmlsignatures\/|xl\/(?:vbaProject\.bin|charts\/|pivotTables\/|externalLinks\/))/i.test(path))) {
    return decline('Usa un XLSX sencillo sin firmas, macros, gráficos, tablas dinámicas ni referencias externas.');
  }
  const book = await readXlsxBuffer(input);
  const cue = operations[0].sheetCue;
  const sheets = book.worksheets.filter(sheet => !cue || sheet.name.toLowerCase() === cue.toLowerCase());
  if (sheets.length !== 1) return decline('Selecciona la hoja por su nombre completo, por ejemplo «En la hoja "Ventas", cambia la celda A2 a 10».');
  const sheet = sheets[0];
  const tabs = listXlsxSheets(input);
  const tab = tabs.find(s => s.sheetId === String(sheet.id));
  if (!tab || tabs.filter(s => s.partName === tab.partName).length !== 1 ||
      sheet.state !== 'visible' || sheet.sheetProtection) return decline(unsafe);
  const xml = zip.file(tab.partName)?.asText();
  if (!xml || !uniqueCoordinates(xml, addresses, false) || /<f\b[^>]*\st=["'](?:array|dataTable)["']/.test(xml)) {
    return decline('Usa celdas sin direcciones duplicadas ni fórmulas matriciales.');
  }
  const edits = [];
  const expected = new Map();
  for (const op of operations) {
    const pos = splitCellRef(op.cellRef);
    if (!pos || pos.row > sheet.rowCount || pos.colIndex > sheet.columnCount || !op.value.length) {
      return decline('Indica un valor y una celda dentro del área de datos existente.');
    }
    const cell = sheet.getCell(op.cellRef);
    if (cell.isMerged || cell.dataValidation || sheet.getRow(pos.row).hidden || sheet.getColumn(pos.colIndex).hidden ||
        (cell.value != null && !['string', 'number'].includes(typeof cell.value))) return decline(unsafe);
    const type = cellValueKind(op.value, op.quoted);
    const value = type === 'number' ? Number(op.value) : op.value;
    expected.set(op.cellRef, value);
    // Do not invalidate dependents of a no-op. Check every other target
    // before reporting success, even if the first cell was already right.
    if (cell.value !== value) edits.push(op);
  }
  return { ok: true, sheet: sheet.name, part: tab.partName, addresses, expected, edits };
}

async function assignCells(file, plan, operation) {
  const { executeOfficeLiteralEdits, validateEditedBuffer } = require('../source-preserving-document-edit').INTERNAL;
  const input = file.buffer;
  try {
    const scope = await operation('locate', 'Comprobando la hoja y las celdas', 'document',
      () => inspect(input, plan.operations), result => result.ok);
    if (!scope.ok) return scope;
    if (!scope.edits.length) return { ok: false, code: 'NO_CHANGES_NEEDED',
      message: 'Las celdas ya tienen los valores y tipos solicitados. Conservé el original.' };
    const result = await operation('set_cells', 'Actualizando las celdas en una copia', 'edit',
      () => executeOfficeLiteralEdits({ input, format: 'xlsx', plan: { ...plan, operations: scope.edits },
        sourceFile: { originalName: file.name } }), out => Boolean(out.buffer));
    if (result.clarification) return decline(unsafe);
    const { buffer, operations, recalculation } = result;
    const validation = await operation('verify_package', 'Verificando la copia de Excel', 'check', async () => {
      if (operations.length !== scope.edits.length ||
          operations.some((op, i) => op.address !== scope.edits[i].cellRef || op.allowedPartNames[0] !== scope.part)) return null;
      const xml = assertBoundedOfficePackage(buffer).file(scope.part)?.asText();
      if (!xml || !uniqueCoordinates(xml, scope.addresses, true)) return null;
      const sheet = (await readXlsxBuffer(buffer)).getWorksheet(scope.sheet);
      if (!sheet || [...scope.expected].some(([address, value]) => sheet.getCell(address).value !== value)) return null;
      return validateEditedBuffer(buffer, 'xlsx', [], { beforeBuffer: input, operations });
    }, report => report?.passed === true);
    if (validation?.passed !== true) return invalid;
    let summary = 'Actualicé ' + operations.length + (operations.length === 1 ? ' celda' : ' celdas') +
      ' en una copia de Excel. Conservé el original.';
    if (recalculation?.pending) {
      validation.recalculation = recalculation;
      summary += ' ' + pendingNotice(recalculation);
    }
    return { ok: true, buffer, validation, summary };
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    if (err?.code === 'XLSX_CELL_PRECISION_REQUIRED') return { ok: false, code: 'NEEDS_INPUT', message: err.message };
    if (err?.code === 'XLSX_RECALC_UNSAFE') return decline(unsafe);
    if (['XLSX_DRAWING_UNSAFE', 'OFFICE_PACKAGE_INVALID', 'OFFICE_PACKAGE_LIMIT_EXCEEDED'].includes(err?.code)) {
      return decline('El libro contiene partes no verificables. Usa un XLSX válido y de menor tamaño.');
    }
    return invalid;
  }
}

module.exports = { assignCells };
