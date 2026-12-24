'use strict';

// Only an explicit, complete command may reach the local engine. Once a
// formula fill is identified, an invalid suffix must not fall through to a
// generative edit or turn a multi-step request into a partial change.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const assertBoundedOfficePackage = bytes => require('../document-editing/edit-output-proof').assertBoundedOfficePackage(bytes);

const MAX_ROWS = 500;
const syntax = 'Indica un solo rango vertical de celdas vacías y una fórmula aritmética, por ejemplo «rellena C2:C20 con =A2*B2, ajusta las referencias por fila».';
const reasons = {
  range: syntax,
  limit: 'Divide la edición en rangos de hasta ' + MAX_ROWS + ' filas.',
  sheet: 'Selecciona una sola hoja por su nombre exacto, por ejemplo «En la hoja "Ventas", rellena C2:C20 con =A2*B2».',
  formula: 'Usa números, referencias A1 locales y operaciones aritméticas sencillas. Comprueba el rango y evita referencias circulares o divisiones por cero.',
  aggregate: 'Usa SUMA, PROMEDIO, MIN o MAX con un solo rango horizontal de 2 a 128 celdas numéricas de la misma hoja, por ejemplo =SUMA(A2:C2).',
  budget: 'Reduce el rango de origen o el de destino para leer como máximo 32 000 valores en total.',
  precision: 'Comprueba que los valores sean números de Excel de hasta 15 cifras significativas, sin pérdida de precisión por redondeo.',
  inputs: 'Cada referencia debe apuntar a una celda numérica visible con un valor directo, sin fórmulas ni combinaciones.',
  occupied: 'El destino debe estar vacío en todas las filas. Selecciona otra columna para conservar los datos existentes.',
  protected: 'Selecciona un libro y un rango visibles, sin protección, combinaciones ni reglas de validación en el destino.',
  unsupported: 'Necesito un XLSX sencillo, sin firmas, macros, vínculos externos, gráficos ni tablas dinámicas y con cálculo automático.',
};
const invalid = { ok: false, code: 'NO_VALID_OUTPUT',
  message: 'No pude verificar las fórmulas y la integridad de la copia de Excel. Conservé el original.' };
const decline = reason => Object.hasOwn(reasons, reason)
  ? { ok: false, code: 'NEEDS_INPUT', message: reasons[reason] + ' No modifiqué el original.' } : invalid;

function parseFormulaFill(text) {
  if (typeof text !== 'string') return null;
  const line = text.trim();
  if (!/^(?:(?:por favor|please),?\s+)?(?:(?:en (?:la )?hoja|on (?:the )?sheet)\s+.{1,42}?\s+)?(?:rellena|llena|completa|fill)\s+(?:(?:el |the )?(?:rango|range)\s+)?\$?[A-Z]{1,3}\$?\d+\s*:/i.test(line)
      || !/(=|f[oó]rmula)/i.test(line)) return null;
  if (line.length > 500 || /[\r\n]/.test(line)) return { error: 'range' };
  const match = /^(?:(?:por favor|please),?\s+)?(?:(?:en (?:la )?hoja|on (?:the )?sheet)\s+(?:"([^"]{1,31})"|«([^»]{1,31})»|“([^”]{1,31})”|'([^']{1,31})'|([\p{L}\p{N}_.-]{1,31})),?\s+)?(?:rellena|llena|completa|fill)\s+(?:(?:el |the )?(?:rango|range)\s+)?([a-z]{1,3})([1-9]\d{0,6}):([a-z]{1,3})([1-9]\d{0,6})\s+(?:con|with)\s+(?:(?:la |the )?f[oó]rmula\s+)?(=.+)$/iu.exec(line);
  if (!match) return { error: 'range' };
  const sheet = match.slice(1, 6).find(Boolean) || null;
  const [first, start, last, end, expression] = match.slice(6);
  const column = first.toUpperCase();
  const count = Number(end) - Number(start) + 1;
  if (column !== last.toUpperCase() || count < 1 || Number(end) > 1048576 ||
      (column.length === 3 && column > 'XFD')) return { error: 'range' };
  if (count > MAX_ROWS) return { error: 'limit' };
  const formula = expression.replace(/\.$/, '')
    .replace(/[,;]\s*(?:ajusta(?:ndo)? (?:las )?referencias por fila|adjust (?:the )?references (?:by|per) row)$/i, '').trim();
  // The Office engine checks the actual token grammar and every translated
  // reference against the workbook. Never concatenate model/user input into code.
  if (formula.length > 256) return { error: 'formula' };
  if (formula.includes(':') || /^= *[A-Z]+ *\(/i.test(formula)) {
    // Excel stores invariant function names regardless of the user's locale.
    const aggregate = /^= *(SUMA?|PROMEDIO|AVERAGE|MIN|MAX) *\( *(\$?[A-Z]{1,3}\$?[1-9]\d{0,6}) *: *(\$?[A-Z]{1,3}\$?[1-9]\d{0,6}) *\)$/i.exec(formula);
    if (!aggregate) return { error: 'aggregate' };
    const [, name, left, right] = aggregate.map(value => value.toUpperCase());
    const fn = { SUMA: 'SUM', PROMEDIO: 'AVERAGE' }[name] || name;
    return { sheet, range: column + start + ':' + column + end, formula: '=' + fn + '(' + left + ':' + right + ')', count, aggregate: fn };
  }
  if (!/^=[A-Za-z0-9$ .()+*/-]+$/.test(formula)) return { error: 'formula' };
  return { sheet, range: column + start + ':' + column + end, formula, count };
}

const digest = buffer => createHash('sha256').update(buffer).digest('hex');
async function applyFill(input, request, signal) {
  if (input.length > 8 * 1024 * 1024) return decline('unsupported');
  assertBoundedOfficePackage(input);
  const { createSandbox } = require('../doc-agent/sandbox');
  const { installOfficeEngine } = require('../agent-runner/tools.office');
  const sandbox = await createSandbox({ signal });
  try {
    if (!await installOfficeEngine(sandbox)) return invalid;
    await sandbox.writeFile('tmp/fill_formula.py', await fs.readFile(path.join(__dirname, 'fill_formula.py'), 'utf8'));
    await sandbox.writeFile('tmp/request.json', JSON.stringify(request));
    await sandbox.putFile('uploads/source.xlsx', input);
    const result = await sandbox.exec('cd /workspace && python3 -B /workspace/tmp/fill_formula.py', { timeoutMs: 30000, signal });
    if (result.exitCode !== 0 || result.timedOut || result.overflowed) return invalid;
    const report = JSON.parse(result.stdout);
    if (report.ok !== true) return decline(report.reason);
    return { ok: true, report, buffer: await sandbox.readFile('outputs/copy.xlsx') };
  } finally {
    await sandbox.destroy().catch(() => {});
  }
}

async function fillFormula(input, request, signal, operation) {
  if (request.error) return decline(request.error);
  try {
    const candidate = await operation('set_cells', 'Rellenando las fórmulas en una copia', 'edit',
      () => applyFill(input, request, signal), result => result.ok);
    if (!candidate.ok) return candidate;
    return await operation('verify_package', 'Verificando el rango y las fórmulas de la copia', 'check', () => {
      const { buffer, report } = candidate;
      if (!Buffer.isBuffer(buffer) || report.count !== request.count || report.range !== request.range ||
          report.cached !== (request.aggregate ? request.count : 0) ||
          report.input !== digest(input) || report.output !== digest(buffer) || input.equals(buffer)) return invalid;
      assertBoundedOfficePackage(buffer);
      return { ok: true, buffer, validation: { passed: true, formulaCount: report.count, recalculateOnOpen: true,
        ...(report.cached ? { cachedFormulaCount: report.cached } : {}) } };
    }, result => result.ok);
  } catch (error) {
    if (signal?.aborted || error.name === 'AbortError') throw error;
    return invalid;
  }
}

module.exports = { parseFormulaFill, fillFormula };
