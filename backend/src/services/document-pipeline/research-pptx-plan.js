'use strict';

const { buildPptxDeckManifest } = require('./pptx-prompt-contract');
const { clip, designOf, findingOrReason, reviewStep, sourceLink, warningFor, yearSpan } = require('./research-evidence');

function clean(value, max = 260) {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  const clipped = text.slice(0, max).trimEnd();
  const boundary = clipped.lastIndexOf(' ');
  return `${clipped.slice(0, boundary > 80 ? boundary : clipped.length).trimEnd()}…`;
}

function normalize(value = '') {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function sourceLabel(source = {}, index = 0) {
  const explicit = clean(source.label, 20).toUpperCase();
  return /^S\d{1,2}$/.test(explicit) ? `[${explicit}]` : `[S${index + 1}]`;
}

function sourceIdentity(source = {}, label = '') {
  return label + ' ' + [clip(source.title, 100), source.year, warningFor(source)].filter(Boolean).join(' · ');
}

function reportedFinding(source = {}, label = '') {
  return label + ' ' + clip(findingOrReason(source), 152);
}

function bibliography(source, count) {
  const compact = count > 6;
  const id = sourceLabel(source);
  const name = id + ' ' + clip(source.title, compact ? 38 : 98);
  const authors = (source.authors || []).join(', ');
  const href = sourceLink(source);
  const locator = source.doi ? 'DOI ' + source.doi : href ? 'Consultar publicación' : 'Sin enlace registrado';
  const detail = [!compact && clip(authors, 55), source.year, warningFor(source) || locator].filter(Boolean).join(' · ');
  return {
    name, excerpt: clip(detail, compact ? 42 : 106), href,
    note: [id + ' ' + source.title, authors, source.journal, source.year, warningFor(source), href].filter(Boolean).join(' · '),
  };
}

function sectionKind(title = '') {
  const value = normalize(title);
  if (/metod|busqueda|fuente|seleccion|obtuv|alcance/.test(value)) return 'method';
  if (/hallazgo|resultado|evidencia|sintesis/.test(value)) return 'finding';
  if (/limit|sesgo|calidad|certeza/.test(value)) return 'limitations';
  if (/implic|aplica|practic|recomend/.test(value)) return 'implications';
  if (/conclu|cierre|proximo|decision/.test(value)) return 'conclusion';
  return 'context';
}

function sectionSummary(kind) {
  if (kind === 'method') return 'Se revisaron las fichas seleccionadas y se extrajeron los datos de diseño y muestra.';
  if (kind === 'finding') return 'Cada resultado se atribuye al estudio que lo comunicó. Las omisiones quedan señaladas en su ficha.';
  if (kind === 'limitations') return 'Antes de comparar los estudios conviene revisar estos datos en la publicación original.';
  if (kind === 'implications') return 'La aplicación de cada resultado exige revisar población, método y contexto.';
  if (kind === 'conclusion') return 'Estas comprobaciones permitirán valorar si los resultados se pueden trasladar a otros contextos.';
  return 'Las etiquetas enlazan cada estudio con su ficha bibliográfica en las notas de la presentación.';
}

function evidenceForSection(sources, sectionIndex) {
  if (!sources.length) return [];
  const limit = Math.min(3, sources.length);
  const start = (sectionIndex * limit) % sources.length;
  return Array.from({ length: limit }, (_, offset) => sources[(start + offset) % sources.length]);
}

function bulletFor(source, kind, index) {
  const label = sourceLabel(source, index);
  if (kind === 'finding') return { text: reportedFinding(source, label) };
  if (kind === 'implications' || kind === 'conclusion') return { text: label + ' ' + reviewStep(source) };
  if (kind === 'method' || kind === 'limitations') {
    const availability = [
      warningFor(source) || clip(designOf(source), 46) || 'Diseño sin especificar',
      source.sampleSize ? 'Muestra de ' + clip(source.sampleSize, 36) : 'Sin datos de muestra',
    ].join(' · ');
    return { text: label + ' ' + availability };
  }
  return { text: sourceIdentity(source, label) };
}

function buildGroundedResearchPptxPlan({
  title,
  query = '',
  sections = [],
  slideTarget,
  researchSources = [],
  referenceBriefs = [],
} = {}) {
  const sources = (Array.isArray(researchSources) ? researchSources : [])
    .filter((source) => source && source.title)
    .slice(0, 12)
    .map((source, i) => ({ ...source, label: 'S' + (i + 1) }));
  const references = sources.length
    ? sources.map(source => bibliography(source, sources.length))
    : (Array.isArray(referenceBriefs) ? referenceBriefs : []).filter(reference => reference?.name);

  const manifest = buildPptxDeckManifest({ slideTarget, references });
  const requestedSections = (Array.isArray(sections) ? sections : []).map((section) => clean(section, 120)).filter(Boolean);
  const slideTitles = requestedSections.slice(0, manifest.contentSlides);
  while (slideTitles.length < manifest.contentSlides) {
    slideTitles.push(`Evidencia complementaria ${slideTitles.length + 1}`);
  }

  const slides = slideTitles.map((slideTitle, sectionIndex) => {
    const kind = sectionKind(slideTitle);
    const selected = evidenceForSection(sources, sectionIndex);
    const bullets = selected.map((source, sourceIndex) => bulletFor(source, kind, sourceIndex));
    const citations = selected.map((source, sourceIndex) => sourceLabel(source, sourceIndex));
    const summary = sectionSummary(kind);
    const useColumns = sectionIndex % 2 === 1 && bullets.length >= 1;
    const pair = selected.slice(0, 2);
    const keys = pair.map(sourceLabel);
    const columns = kind === 'method'
      ? [{ heading: 'Diseño y muestra', items: pair.map((s, i) => bulletFor(s, 'method', i).text) },
        { heading: 'Procedencia', items: pair.map((s, i) => sourceIdentity(s, keys[i])) }]
      : [{ heading: 'Resultados por estudio', items: pair.map((s, i) => reportedFinding(s, keys[i])) },
        { heading: 'Qué conviene comprobar', items: pair.map((s, i) => keys[i] + ' ' + reviewStep(s)) }];
    const shown = useColumns ? pair : selected;

    return {
      layout: useColumns ? 'two_column' : 'bullets',
      title: slideTitle,
      kicker: kind === 'finding' ? 'Evidencia reportada' : kind === 'method' ? 'Trazabilidad' : 'Síntesis verificable',
      summary,
      bullets: useColumns ? [] : bullets,
      columns: useColumns ? columns : undefined,
      takeaway: summary,
      notes: [summary, ...shown.map(s => sourceIdentity(s, sourceLabel(s)) + '\n' + findingOrReason(s))].join('\n\n'),
      sourceCitations: useColumns ? keys : citations,

    };
  });

  return {
    topic: clean(title, 160) || 'Síntesis científica',
    source: 'research:evidence-grounded',
    thesis: query ? 'Consulta original «' + clip(query, 134) + '»' :
      [sources.length === 1 ? 'Una publicación seleccionada' : sources.length + ' publicaciones seleccionadas', yearSpan(sources)].filter(Boolean).join(' · '),
    coverNotes: [query, ...references.map(ref => ref.note)].filter(Boolean).join('\n\n'),
    agenda: slides.map((slide) => slide.title).slice(0, 10),
    slides,
    references,
    manifest,
  };
}

module.exports = {
  buildGroundedResearchPptxPlan,
  INTERNAL: {
    bulletFor,
    clean,
    reportedFinding,
    sectionKind,
    sectionSummary,
    sourceIdentity,
    sourceLabel,
  },
};
