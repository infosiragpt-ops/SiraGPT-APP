'use strict';

const {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, Header, Footer,
  AlignmentType, BorderStyle, WidthType, TableLayoutType, PageNumber, HeadingLevel,
  Bookmark, ExternalHyperlink, InternalHyperlink,
} = require('docx');
const {
  cite, clip, designOf, findingFor, findingOrReason, reviewStep, sourceLink, warningFor, yearSpan,
} = require('./research-evidence');

const ink = '132949';
const blue = '1756B4';
const slate = '405772';
const margin = 1160;
const line = { style: BorderStyle.SINGLE, color: 'D6E2EF', size: 6, space: 5 };
const font = 'Arial';
function run(text, style = {}) {
  return new TextRun({ font, color: ink, size: 22, text, ...style });
}
function paragraph(children, style = {}) {
  return new Paragraph({
    children: typeof children === 'string' ? [run(children)] : children,
    spacing: { after: 100, line: 296 }, widowControl: true, ...style,
  });
}
function heading(text, anchor, style = {}) {
  const label = run(text, { size: 29, bold: true });
  const item = anchor ? new Bookmark({ id: anchor, children: [label] }) : label;
  return paragraph([item], {
    heading: HeadingLevel.HEADING_1, keepNext: true, keepLines: true,
    spacing: { before: 220, after: 92 }, ...style,
  });
}
function reference(source) {
  const names = source.authors.slice(0, 5).join(', ') + (source.authors.length > 5 ? ' et al.' : '');
  const href = sourceLink(source);
  const children = [
    run('[' + source.label + ']  ', { bold: true, color: blue }),
    run(source.title, { bold: true, size: 21 }),
  ];
  const detail = [names, source.journal, source.year, warningFor(source)].filter(Boolean).join('  ·  ');
  if (detail) children.push(run(detail, { size: 20, break: 1, color: slate }));
  if (href) {
    children.push(run('', { break: 1 }));
    children.push(new ExternalHyperlink({
      link: href, children: [run(source.doi ? 'DOI ' + source.doi : 'Consultar publicación', {
        color: blue, size: 20, underline: {},
      })],
    }));
  }
  return paragraph(children, { keepLines: true, spacing: { before: 100, after: 130, line: 260 } });
}

function matrix(sources, pageWidth) {
  const width = pageWidth - 2 * margin;
  const columnWidths = [Math.floor(width * 0.32), Math.floor(width * 0.22)];
  columnWidths.push(width - columnWidths[0] - columnWidths[1]);
  const body = sources.map(s => [
    '[' + s.label + ']  ' + s.title,
    [designOf(s) || 'Diseño sin especificar', s.sampleSize ? 'Muestra de ' + s.sampleSize : 'Muestra sin indicar'].join(' · '),
    findingOrReason(s),
  ]);
  const data = [['Fuente y estudio', 'Diseño y muestra', 'Hallazgo registrado'], ...body];
  const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
  return new Table({
    width: { size: width, type: WidthType.DXA }, columnWidths, layout: TableLayoutType.FIXED,
    borders: { bottom: line, top: none, left: none, right: none, insideHorizontal: line, insideVertical: none },
    margins: { top: 120, left: 120, bottom: 120, right: 120 },
    rows: data.map((row, i) => new TableRow({
      tableHeader: i === 0, cantSplit: true,
      children: row.map((value, j) => new TableCell({
        width: { size: columnWidths[j], type: WidthType.DXA },
        shading: { fill: i === 0 ? ink : i % 2 ? 'F0F5FB' : 'FFFFFF' },
        children: [paragraph([run(value, {
          size: 19, bold: i === 0 || j === 0, color: i === 0 ? 'FFFFFF' : ink,
        })], { spacing: { after: 0, line: 240 } })],
      })),
    })),
  });
}

function normalized(text) {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}
function results(items) {
  return items.map(s => paragraph([
    run('[' + s.label + ']  ', { color: blue, bold: true }), run(clip(findingFor(s), 270)),
  ]));
}
function contentFor(section, { sources, found, query, gaps }) {
  const topic = normalized(section);
  if (/^referencias|^bibliografia/.test(topic)) return sources.map(reference);
  if (/resumen|introduccion|contexto/.test(topic)) {
    const span = yearSpan(sources);
    const count = sources.length;
    const inventory = count === 1 ? 'Se seleccionó una fuente' : 'Se seleccionaron ' + count + ' fuentes';
    const available = found.length
      ? 'Hay hallazgos disponibles en ' + found.length + ' de ' + count + ' fichas ' + cite(found) + '.'
      : 'Las fichas seleccionadas no aportan resultados que se puedan sintetizar.';
    return [paragraph(inventory + (span ? ' (' + span + '). ' : '. ') + available)];
  }
  if (/pregunta|alcance|objetivo|hipotesis/.test(topic)) {
    return [paragraph(query ? 'Consulta original «' + query + '».' : 'Se comparan las publicaciones seleccionadas ' + cite(sources) + '.'),
      paragraph('La selección recoge ' + sources.filter(s => s.sampleSize).length + ' fichas con datos de muestra y ' +
        sources.filter(s => designOf(s)).length + ' con diseño identificado. La matriz permite contrastar esos datos por estudio.')];
  }
  if (/metodo|busqueda|seleccion|estrategia/.test(topic)) {
    const linked = sources.filter(s => sourceLink(s));
    return [paragraph('La revisión parte de la selección manual de resultados. Se contrastaron año, diseño, muestra y hallazgo principal. ' +
      (linked.length ? 'Se puede consultar la publicación mediante un DOI o enlace en ' + cite(linked) + '.' :
        'Faltan enlaces o identificadores para localizar las publicaciones.'))];
  }
  if (/limit|sesgo|calidad|certeza/.test(topic)) {
    const caveats = ['Falta información para evaluar el riesgo de sesgo y la comparabilidad de los resultados.'];
    for (const [key, items] of gaps) if (items.length) caveats.push(key + ' ' + cite(items) + '.');
    return [paragraph(caveats.join(' '))];
  }
  if (/conclu|implic|decision|recomend|pasos/.test(topic)) {
    const priority = sources.find(s => warningFor(s)) || sources.find(s => !findingFor(s)) ||
      sources.find(s => !designOf(s) || !s.sampleSize) || sources[0];
    return [paragraph(found.length > 1
      ? 'Para comparar los resultados de ' + cite(found) + ' hay que confirmar que se midió el mismo desenlace en poblaciones comparables.'
      : found.length ? 'El resultado disponible en ' + cite(found) + ' necesita contraste con otros estudios antes de generalizarlo.'
        : 'La selección solo permite localizar publicaciones. Se necesitan resultados para responder a la consulta.'),
    paragraph([run('Prioridad ' + cite([priority]) + '  ', { color: blue, bold: true }), run(reviewStep(priority))])];
  }
  if (/hallazgos|sintesis|resultados|evidencia|discusion/.test(topic)) {
    if (!found.length) return [paragraph('La selección no aporta hallazgos utilizables. La matriz identifica qué falta en cada ficha.')];
    const items = results(found.slice(0, 4));
    if (found.length > 4) items.push(paragraph('Los demás resultados ' + cite(found.slice(4)) + ' se detallan en la matriz.'));
    return items;
  }
  // Custom headings get evidence only when a term is present in a reported
  // result. Do not fill an unrelated section with a made-up paragraph.
  const terms = normalized(section).split(/\W+/).filter(t => t.length > 4);
  const matches = found.filter(s => terms.some(term => normalized(findingFor(s)).includes(term)));
  return matches.length ? results(matches) : [paragraph('Las fichas seleccionadas no incluyen un hallazgo explícito sobre «' + section + '».')];
}

async function buildResearchDocx(plan, size) {
  const sources = plan.researchSources;
  const found = sources.filter(findingFor);
  const gaps = [
    ['Hay una advertencia editorial en', sources.filter(warningFor)],
    ['Falta el diseño en', sources.filter(s => !designOf(s))],
    ['Falta la muestra en', sources.filter(s => !s.sampleSize)],
    ['Falta el hallazgo en', sources.filter(s => !warningFor(s) && !findingFor(s))],
  ];
  const query = plan.researchQuery;
  const sections = plan.sections;
  const children = [
    paragraph([run(plan.title, { size: 48, bold: true })], {
      heading: HeadingLevel.TITLE, spacing: { before: 30, after: 160 }, keepNext: true,
    }),
  ];
  if (query && !sections.some(h => /pregunta|alcance|objetivo|hipotesis/.test(normalized(h)))) {
    children.push(paragraph('Consulta original «' + query + '».'));
  }
  const index = [run('Índice   ', { color: slate, bold: true, size: 19 })];
  sections.forEach((title, i) => {
    if (i) index.push(run('   ·   ', { color: slate, size: 19 }));
    index.push(new InternalHyperlink({
      anchor: 'section' + i, children: [run(title, { size: 19, color: blue })],
    }));
  });
  children.push(paragraph(index, { spacing: { after: 160, line: 246 }, border: { bottom: line } }));
  sections.forEach((title, i) => {
    children.push(heading(title, 'section' + i), ...contentFor(title, { sources, found, gaps, query }));
  });
  children.push(heading('Matriz de evidencia científica', null, { pageBreakBefore: true }),
    matrix(sources, size.width));
  if (!sections.some(h => /^referencias|^bibliografia/.test(normalized(h)))) {
    children.push(heading('Referencias'), ...sources.map(reference));
  }
  return Packer.toBuffer(new Document({
    creator: 'SiraGPT', title: plan.title, description: 'Síntesis de las fichas seleccionadas',
    styles: { default: { document: { run: { font, size: 22, color: ink } } } },
    sections: [{
      properties: { page: { size, margin: { top: 1280, bottom: 1280, left: margin, right: margin, header: 660, footer: 620 } } },
      headers: { default: new Header({ children: [paragraph([
        run('SÍNTESIS CIENTÍFICA', { size: 17, bold: true, color: blue, characterSpacing: 24 }),
      ], { border: { bottom: line } })] }) },
      footers: { default: new Footer({ children: [paragraph([
        run('Página  ', { size: 18, color: slate }),
        new TextRun({ font, color: ink, bold: true, size: 18, children: [PageNumber.CURRENT] }),
        new TextRun({ font, color: slate, size: 18, children: ['  de  ', PageNumber.TOTAL_PAGES] }),
      ], { alignment: AlignmentType.RIGHT, border: { top: line } })] }) },
      children,
    }],
  }));
}

module.exports = { buildResearchDocx };
