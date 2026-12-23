'use strict';

// Pure summaries of the selection. Abstracts, citations and article titles
// alone do not constitute a reported result. Keep the source labels stable.
const DESIGNS = new Map(Object.entries({
  rct: 'Ensayo aleatorizado', randomized_controlled_trial: 'Ensayo aleatorizado',
  systematic_review: 'Revisión sistemática', meta_analysis: 'Metaanálisis',
  cohort: 'Cohorte', cohort_study: 'Cohorte', case_control: 'Casos y controles',
  cross_sectional: 'Estudio transversal', review: 'Revisión', case_report: 'Caso clínico',
  observational: 'Estudio observacional', unknown: '',
}));
function designOf(source) {
  const design = String(source.studyType || '').trim();
  return DESIGNS.get(design.toLowerCase().replace(/[- ]/g, '_')) ?? design.replace(/_/g, ' ');
}
function warningFor(source) {
  switch (String(source.integrityStatus || '').toLowerCase()) {
    case 'retracted': return 'Artículo retractado';
    case 'withdrawn': return 'Artículo retirado';
    case 'expression_of_concern': return 'Advertencia editorial';
    default: return '';
  }
}
function findingFor(source) {
  return warningFor(source) ? '' : source.keyFinding || '';
}
function findingOrReason(source) {
  const warning = warningFor(source);
  if (warning) return warning + '. Se excluyó de la síntesis de resultados.';
  return findingFor(source) || 'Sin hallazgo disponible en la ficha.';
}
function cite(sources) {
  return sources.map(s => '[' + s.label + ']').join(' ');
}
function yearSpan(sources) {
  const years = sources.map(s => s.year).filter(Boolean);
  if (!years.length) return '';
  const min = Math.min(...years);
  const max = Math.max(...years);
  return min === max ? String(min) : min + '–' + max;
}
function clip(value, max) {
  const text = String(value || '');
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '');
  const boundary = cut.lastIndexOf(' ');
  return (boundary > max * 0.6 ? cut.slice(0, boundary) : cut).trimEnd() + '…';
}
function sourceLink(source) {
  return source.doi ? 'https://doi.org/' + source.doi : source.url || '';
}
function reviewStep(source) {
  if (warningFor(source)) return warningFor(source) + '. Verificar la nota editorial antes de citar el resultado.';
  if (!findingFor(source)) return 'Consultar el texto completo para identificar el desenlace principal y su magnitud.';
  if (!designOf(source) && !source.sampleSize) return 'Identificar el diseño y la población estudiada antes de comparar los resultados.';
  if (!designOf(source)) return 'Comprobar el diseño del estudio y cómo se seleccionó la muestra.';
  if (!source.sampleSize) return 'Confirmar el tamaño de la muestra, los criterios de inclusión y las pérdidas.';
  if (/review|meta/.test(source.studyType)) return 'Revisar los criterios de inclusión y el solapamiento de las muestras entre estudios.';
  if (/cohort/.test(source.studyType)) return 'Examinar las pérdidas durante el seguimiento y los factores de confusión.';
  if (/rct|random/.test(source.studyType)) return 'Comprobar la asignación de los grupos y el seguimiento de los participantes.';
  return 'Verificar los criterios de inclusión y la precisión del resultado en el estudio original.';
}
module.exports = { cite, clip, designOf, findingFor, findingOrReason, reviewStep, sourceLink, warningFor, yearSpan };
