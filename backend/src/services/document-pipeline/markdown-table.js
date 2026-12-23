'use strict';

// Converting an existing answer must not add, drop or shift fields. A
// Markdown table has a delimiter row. Also accept the fully wrapped pipe
// rows exported by older chat clients. Ordinary prose containing | stays text.
function badTable() {
  const err = new Error('Revisa la tabla. Usa un único encabezado, el mismo número de columnas por fila y cierra todas las comillas.');
  err.code = 'E_PARAMS';
  return err;
}

function pipeRow(raw, limit = 63) {
  const line = raw.trim();
  let field = '';
  let lastPipe = false;
  const cells = [];
  for (let i = line.startsWith('|') ? 1 : 0; i < line.length; i++) {
    const ch = line[i];
    lastPipe = ch === '|';
    if (lastPipe) {
      cells.push(field.trim());
      if (cells.length > limit) throw badTable();
      field = '';
    } else if (ch === '\\' && (line[i + 1] === '|' || line[i + 1] === '\\')) {
      field += line[++i];
    } else field += ch;
  }
  if (!lastPipe) cells.push(field.trim());
  if (cells.length > limit) throw badTable();
  return cells;
}

const wrapped = line => line.startsWith('|') && line.endsWith('|');
function readTable(lines, start, limit = 63) {
  const first = lines[start].trim();
  const next = (lines[start + 1] || '').trim();
  if (!first.includes('|') || !next.includes('|')) return null;
  const separator = /^[|:\s-]+$/.test(next) && next.includes('-');
  if (!separator && !(wrapped(first) && wrapped(next))) return null;
  const headers = pipeRow(first, limit);
  if (headers.length < 2) return null;
  if (headers.some(cell => !cell)) throw badTable();
  if (separator) {
    const divider = pipeRow(next, limit);
    if (headers.length !== divider.length || !divider.every(cell => /^:?-{3,}:?$/.test(cell))) throw badTable();
  }
  const rows = [];
  let end = start + (separator ? 2 : 1);
  for (; end < lines.length; end++) {
    const line = lines[end].trim();
    if (!line.includes('|') || (!separator && !wrapped(line))) break;
    const cells = pipeRow(line, limit);
    if (cells.length !== headers.length || rows.length >= 2000) throw badTable();
    rows.push(cells);
  }
  if (!rows.length) throw badTable();
  return { block: { type: 'table', headers, rows }, end };
}

// A pasted table can be the complete answer to export. Distinguish a
// conversion request from an instruction to calculate or write about it.
// Never treat cell contents as the name of the document or as instructions.
function pastedTable(text) {
  if (!text.includes('|') || !/[\r\n]/.test(text)) return null;
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const divider = lines.findIndex((line, i) => i > 0 && lines[i - 1].includes('|')
    && line.includes('|') && line.includes('---') && /^[\s:|-]+$/.test(line));
  if (divider <= 0) return null;
  const start = divider - 1;
  const prefix = lines.slice(0, start);
  if (prefix.some(line => /^\s*(?:\x60{3}|~{3})/.test(line))) return null;
  const heading = prefix.find(line => /^\s*#\s+/.test(line));
  const isAttribution = line => /^\s*(?:fuente|source|nota|note)\s*:/i.test(line);
  const request = prefix.filter(line => line !== heading && !isAttribution(line)).join('\n').trim();
  const label = request.match(/\b(?:titulad[ao]|llamad[ao]|(?:con )?(?:el )?t[ií]tulo|titled|named)\s*[: ]\s*["“«]([^"”»]{1,112})["”»]/i);
  const title = heading?.replace(/^\s*#\s+/, '').trim() || label?.[1]?.trim();
  // A quoted title can include “Informe” or “Resumen” without requesting
  // analysis or a summary of the pasted rows.
  const ask = (label ? request.replace(label[0], ' ') : request).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const onlyCopy = !ask || (/\b(?:word|docx|pdf|html|csv|markdown|md|documento|archivo|tabla|table)\b/.test(ask)
    && !/\b(?:sin tablas?|no incluyas?|grafi\w*|conclu\w*|resum\w*|anal\w*|recom\w*|explic\w*|informe|report\w*|calcula\w*|agreg\w*|extrae\w*|filtra\w*|ordena\w*|transforma los datos|porcentaje\w*|total\w*|agrupa\w*|tradu\w*|sort|mean|calculate|average|summari\w*|chart\w*)\b/.test(ask));
  const body = lines.slice(start);
  const convertible = onlyCopy && body.every(line => !line.trim() || line.includes('|') || isAttribution(line));
  return {
    request, title,
    source: convertible ? [...prefix.filter(isAttribution), ...body].join('\n').trim() : '',
  };
}

module.exports = { badTable, readTable, pastedTable };
