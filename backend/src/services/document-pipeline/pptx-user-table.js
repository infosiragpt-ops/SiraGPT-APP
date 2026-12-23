'use strict';

const { normalizeNativeChart, requestsChart, MAX_POINTS, MAX_SERIES } = require('./pptx-native-chart');

// A deliberately small offline grammar: one explicit chart of a known type,
// one rectangular Markdown table and a source. No guessed units, aggregates,
// locales, percentages or category matches. The normal designer handles
// other briefs. An ambiguous value must never turn into zero.
const types = [
  ['column', /\b(?:columnas?|columns?)\b/],
  ['bar', /\b(?:barras?|bars?)\b/],
  ['line', /\b(?:lineas?|lines?)\b/],
  ['area', /\b(?:areas?)\b/],
  ['pie', /\b(?:circular|pastel|torta|pie)\b/],
  ['doughnut', /\b(?:dona|anillo|doughnut|donut)\b/],
  ['scatter', /\b(?:dispersion|scatter)\b/],
];

// Structural instructions are checked against the actual chart layout and
// type. A caption reading "gráfico de columnas" is not evidence of a chart.
function chartRequirement(normalized) {
  const words = normalized.replace(/\b(?:un|una|an?|nativ[oa]s?|native|editables?)\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (/^(?:grafic[oa]s?|charts?)$/.test(words)) return '*';
  const hint = words.match(/^grafic[oa]s? (?:de )?([a-z]+)$/)?.[1] || words.match(/^([a-z]+) charts?$/)?.[1];
  return hint && types.find(([, pattern]) => pattern.test(hint))?.[0];
}

function invalid() {
  throw Object.assign(new Error('Revisa la tabla del gráfico. Usa una categoría por fila, encabezados únicos y cifras sin unidades ni separadores de miles. Indica la fuente en una línea aparte.'), {
    code: 'E_PARAMS', pptxChartRequirement: true,
  });
}

function row(line) {
  if (!line.startsWith('|') || !line.endsWith('|') || line.includes('\\|')) invalid();
  const cells = line.slice(1, -1).split('|').map(s => s.trim());
  if (cells.some(cell => !cell || cell.length > 120 || /[\x00-\x1f]/.test(cell))) invalid();
  return cells;
}

function number(text) {
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text)) invalid();
  const value = Number(text);
  if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER
    || text.replace(/[-.]/g, '').replace(/^0+/, '').length > 15) invalid();
  return value;
}

function chartFromTable(request) {
  const text = String(request ?? '');
  if (!text.includes('|') || !requestsChart(text)) return null;
  const lines = text.replace(/\r\n?/g, '\n').trim().split('\n').map(s => s.trim());
  const start = lines.findIndex(line => line.startsWith('|'));
  if (start < 1 || !/^\|\s*:?-{3,}:?\s*\|/.test(lines[start + 1] || '')) return null;
  const instruction = lines.slice(0, start).filter(line => !/^(?:fuente|source)\s*:/i.test(line)).join(' ')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const hints = instruction.match(/\b(?:grafic[oa]s?|charts?)\b/g) || [];
  if (hints.length !== 1 || /s$/.test(hints[0])) return null;
  const match = types.filter(([, re]) => re.test(instruction));
  if (match.length !== 1 || match[0][0] === 'scatter' || /\b(?:apilad\w*|stacked|colores?|colors?|ejes?|axes|filtra\w*|ordena\w*|sort|filter|agrupa\w*|promedio|average|porcentaje\w*|percent\w*)\b|#\w{6}\b/.test(instruction)) return null;
  const sources = lines.filter(line => /^(?:fuente|source)\s*:/i.test(line));
  const source = sources[0]?.split(':').slice(1).join(':').trim();
  if (sources.length !== 1 || !source || source.length > 100) invalid();
  const rows = lines.slice(start);
  if (rows.at(-1) === sources[0]) rows.pop();
  if (rows.length > MAX_POINTS + 2 || rows.length < 3) invalid();
  const [headers, dashes, ...records] = rows.map(row);
  if (headers.length < 2 || headers.length > MAX_SERIES + 1 || dashes.length !== headers.length
    || !dashes.every(cell => /^:?-{3,}:?$/.test(cell)) || records.some(r => r.length !== headers.length)) invalid();
  const labels = records.map(r => r[0]);
  for (const list of [labels, headers]) {
    if (new Set(list.map(s => s.normalize('NFC').toLowerCase())).size !== list.length
      || list.some(value => /^[=+@-]/.test(value))) invalid();
  }
  const series = headers.slice(1).map((name, i) => ({ name, values: records.map(r => number(r[i + 1])) }));
  const title = headers.length === 2 ? headers[1] + ' por ' + headers[0] : 'Comparación por ' + headers[0];
  const chart = normalizeNativeChart({
    type: match[0][0], title, source, labels, series,
    showLegend: series.length > 1 || ['pie', 'doughnut'].includes(match[0][0]),
  });
  return {
    layout: 'chart', title, chart, kicker: 'Datos de la tabla',
    notes: 'Las categorías y los valores se muestran en el orden de la tabla original. Fuente: ' + source,
  };
}

module.exports = { chartFromTable, chartRequirement };
