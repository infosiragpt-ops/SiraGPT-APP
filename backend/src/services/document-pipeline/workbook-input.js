'use strict';

// Detect tables before any writer runs. CSV quoting is parsed by Python's
// strict csv.reader, never split on delimiters or expanded into instructions.
const { badTable, readTable } = require('./markdown-table');

function inlineTable(text) {
  text = String(text || '').replace(/\r\n?/g, '\n').trim();
  if (!text) return null;
  const fences = [...text.matchAll(/^(~{3}|\x60{3})(csv|tsv|txt|text)?[ \t]*\n([\s\S]*?)^\1[ \t]*$/gim)];
  if (fences.length > 1) throw badTable();
  if (fences.length) {
    const [, , kind, content] = fences[0];
    if (/^tsv$/i.test(kind || '')) return { text: content, delimiter: '\t' };
    if (/^csv$/i.test(kind || '')) return { text: content, delimiter: content.split('\n')[0].includes(';') ? ';' : ',' };
    text = content;
  } else if (/^(?:~~~|\x60{3})(?:csv|tsv)\b/im.test(text)) throw badTable();
  const lines = text.split('\n');
  for (let i = 0; i < lines.length - 1; i++) {
    const first = lines[i].trim();
    const next = lines[i + 1].trim();
    const separators = next.replace(/^\||\|$/g, '').split('|');
    if (first.includes('|') && separators.length > 1 && separators.every(s => /^:?-{3,}:?$/.test(s.trim()))) {
      const input = readTable(lines, i, 80);
      if (!input || input.end !== lines.length) throw badTable();
      const { headers, rows } = input.block;
      return { cells: [headers, ...rows], delimiter: '|' };
    }
    for (const delimiter of ['\t', ';', ',']) {
      if (!first.includes(delimiter) || !next.includes(delimiter)) continue;
      if (i === 0 && lines.length > 2 && /^(?:crea|haz|genera|arma|pasa|create|make)\b/i.test(first)) continue;
      return { text: lines.slice(i).join('\n'), delimiter };
    }
  }
  return null;
}

function workbookInput(prompt, referenceFiles = [], sourceContent = '') {
  const tables = [];
  const direct = inlineTable(sourceContent || prompt);
  if (direct) tables.push(direct);
  for (const ref of referenceFiles) {
    const name = ref.originalName || ref.name || '';
    if (!/\.(?:csv|tsv)$/i.test(name)) continue;
    const text = String(ref.extractedText || '');
    // Document chat only supplies a bounded extract. Refuse a partial table.
    if (!text || ref.truncated || text.length >= 12000) throw badTable();
    const table = inlineTable(text);
    if (!table) throw badTable();
    tables.push(table);
  }
  if (tables.length > 1) throw badTable();
  const request = String(prompt || '').split('\n')[0].normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const kind = /\b(inventario|stock|existencias|inventory|warehouse)\b/.test(request) ? 'inventory'
    : /\b(presupuesto|presupuestal|budget)\b/.test(request) ? 'budget'
      : /\b(ventas?|costos?|margen|sales|costs?|revenue)\b/.test(request) ? 'sales' : 'generic';
  const explicitExample = /\b(ejemplos?|fictici[oa]s?|simulad[oa]s?|simula|muestra de datos|demo|sample|example|synthetic)\b/.test(request);
  const blank = /\b(sin (?:datos|ejemplos?)|en blanco|vaci[oa]|blank|empty)\b/.test(request);
  return {
    table: tables[0] || null, kind,
    margin: /\b(margen(?:es)?|margins?|utilidad|beneficio|profit)\b/.test(request),
    example: !tables.length && !blank && explicitExample,
  };
}

function workbookTitle(prompt, options, fallback) {
  const command = String(prompt || '').split('\n')[0];
  const explicit = command.match(/\b(?:titulad[ao]|llamad[ao]|(?:con )?(?:el )?t[ií]tulo|titled|named)\s*[: ]\s*["“«]([^"”»]{1,112})["”»]/i)?.[1];
  if (explicit) return explicit.trim();
  if (options.table) return options.margin ? 'Análisis de márgenes' : 'Datos importados';
  if (options.kind === 'inventory') return /farmacia/i.test(command) ? 'Inventario de farmacia' : 'Inventario y reposición';
  if (options.kind === 'budget') return /familiar|hogar/i.test(command) ? 'Presupuesto familiar' : 'Presupuesto y ejecución';
  if (options.kind === 'sales') return 'Ventas, costos y margen mensual';
  const base = fallback.replace(/\b(?:en\s+)?(?:con\s+)?(?:datos\s+)?(?:de\s+)?(?:ejemplos?|fictici[oa]s?|simulad[oa]s?)\b/gi, '')
    .replace(/\s+/g, ' ').trim().replace(/^(?:de|sobre|con)\s+/i, '');
  return base && base.length >= 4 ? base[0].toUpperCase() + base.slice(1) : 'Libro de trabajo';
}

module.exports = { workbookInput, workbookTitle, badTable };
