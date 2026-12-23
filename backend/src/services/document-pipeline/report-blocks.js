'use strict';

// The renderer must distinguish an outline users can finish from content
// written by a model. Missing information never becomes invented findings.
const fields = [
  [/^resumen/i, 'Describe la decisión pendiente, el resultado principal y la evidencia que lo respalda.'],
  [/^contexto/i, 'Delimita el problema, el periodo analizado y las personas afectadas.'],
  [/^marco/i, 'Define los conceptos que se van a comparar e indica de dónde procede cada definición.'],
  [/^metod/i, 'Identifica la población, el criterio de selección y cómo se recogieron los datos.'],
  [/^kpi/i, 'Registra el indicador, su unidad, el valor observado y la fecha de medición.'],
  [/^(an[aá]lisis|discusi[oó]n)/i, 'Contrasta las alternativas y distingue lo que muestran los datos de lo que aún hace falta comprobar.'],
  [/^riesgos/i, 'Para cada riesgo, indica la señal de alerta, la persona responsable y la medida prevista.'],
  [/^plan de acci/i, 'Asigna una persona, una fecha y una medida de éxito a cada acción pendiente.'],
  [/^(resultados|hallazgos)/i, 'Anota el resultado, la fuente y el margen de incertidumbre. Indica qué cambió frente al punto de partida.'],
  [/^(conclusiones|cierre)/i, 'Responde a la pregunta inicial y describe los límites de la información disponible.'],
  [/^(referencias|recursos)/i, 'Registra el autor, la fecha, el título y un enlace verificable para cada fuente consultada.'],
  [/^recomendaciones/i, 'Ordena las propuestas por impacto y esfuerzo. Explica qué dato justificaría cambiar la prioridad.'],
  [/^identifica/i, 'Indica los nombres de las partes y la capacidad en que interviene cada una.'],
  [/^objeto$/i, 'Delimita el bien o servicio cubierto y las exclusiones acordadas.'],
  [/^obligaciones/i, 'Detalla las obligaciones de cada parte, los plazos y la forma de acreditar su cumplimiento.'],
  [/^confidencialidad/i, 'Identifica la información protegida, los usos permitidos y las excepciones.'],
  [/^vigencia/i, 'Indica la fecha de inicio, la duración y las condiciones de renovación o término.'],
  [/^resoluci/i, 'Especifica el procedimiento de comunicación y la instancia de resolución acordada.'],
  [/^firmas/i, 'Reserva un espacio para el nombre, el cargo, la fecha y la firma de cada parte.'],
  [/^objetivos/i, 'Describe qué podrá hacer el participante al terminar y cómo lo demostrará.'],
  [/^competencias/i, 'Relaciona cada habilidad con una situación concreta en la que deba aplicarse.'],
  [/^actividades/i, 'Establece la consigna, el material, el tiempo disponible y el producto esperado.'],
  [/^evaluaci/i, 'Indica las evidencias que se revisarán y los criterios de logro para cada una.'],
];

function tableTarget(plan) {
  if (!['docx', 'html', 'md', 'pdf', 'csv'].includes(plan?.format) || plan.researchReport ||
      plan.sourceContent || plan.qualityTargets?.professionalBlueprint || !plan.sections?.length) return -1;
  const ask = String(plan.userRequest || '');
  if (/\b(?:sin|without|no (?:uses?|incluyas?|quiero|agregues?))\s+(?:ningun[ao]s?\s+)?(?:tablas?|tables?|matri(?:z|ces))\b/i.test(ask)) return -1;
  if (plan.format !== 'csv' && !/\b(?:tablas?|tables?|matri(?:z|ces)|matrix)\b(?!\s+(?:de\s+)?(?:contenido|contents?|materias)\b)/i.test(ask)) return -1;
  const index = plan.sections.findIndex(s => /^(?:resultados|kpis?|hallazgos|obligaciones|actividades|datos|an[aá]lisis)/i.test(s));
  return Math.max(0, index);
}

function normalizeTable(input) {
  if (input == null) return null;
  const { headers, rows } = input;
  if (!Array.isArray(headers) || !Array.isArray(rows) || headers.length < 2 || headers.length > 8
    || !rows.length || rows.length > 100) throw new Error('invalid_report_table');
  const cells = [headers, ...rows].map(row => {
    if (!Array.isArray(row) || row.length !== headers.length) throw new Error('invalid_report_table');
    return row.map(value => {
      if (typeof value !== 'string' && !Number.isFinite(value)) throw new Error('invalid_report_value');
      const text = String(value);
      if (text.length > 600 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) throw new Error('invalid_report_value');
      return text;
    });
  });
  if (headers.some(h => !String(h).trim())) throw new Error('invalid_report_headers');
  return { headers: cells[0], rows: cells.slice(1) };
}

function prepareBlocks(plan) {
  if (plan.sourceContent || plan.researchReport || plan.qualityTargets?.professionalBlueprint
    || !['docx', 'pdf', 'html', 'md', 'csv'].includes(plan.format)) return;
  const target = tableTarget(plan);
  const blocks = plan.sections.map((section, index) => {
    const block = plan.blocks?.[index];
    const missing = block?._error || !block?.paragraph?.trim() || /no estuvo disponible para este intento/i.test(block.paragraph);
    if (missing) {
      plan.draft = true;
      const field = fields.find(([pattern]) => pattern.test(section));
      return { section, paragraph: field?.[1] || 'Incorpora los datos relevantes y anota las preguntas que queden pendientes.' };
    }
    return { ...block, table: normalizeTable(block.table) };
  });
  if (target >= 0 && !blocks.some(b => b.table) && !plan.formulaBlocks?.some(b => b.table)) {
    plan.draft = true;
    blocks[target].table = plan.format === 'csv' ? {
      headers: ['Sección', 'Dato pendiente', 'Respuesta', 'Fuente'],
      rows: blocks.map(block => [block.section, block.paragraph, '', '']),
    } : {
      headers: ['Elemento', 'Descripción', 'Fuente', 'Observaciones'],
      rows: Array.from({ length: 4 }, () => ['', '', '', '']),
    };
  }
  plan.blocks = blocks;
}

module.exports = { prepareBlocks, normalizeTable, tableTarget };
