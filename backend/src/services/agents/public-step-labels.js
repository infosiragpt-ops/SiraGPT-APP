'use strict';

// Keep the server's public rendering and the activity restored by the
// browser in sync. This module has no access to the task store or providers.
/** @param {string} [tool] */
function publicStepLabel(tool = '') {
  if (/^web_search$|search_web|academic_search/.test(tool)) return 'Búsqueda web';
  if (/browser|web_fetch|read_url/.test(tool)) return 'Lectura de páginas';
  if (/read_file|read_document|file_search|extract_text/.test(tool)) return 'Revisión de archivos';
  if (/spreadsheet|excel|xlsx/.test(tool)) return 'Preparación de la hoja de cálculo';
  if (/presentation|slides|pptx/.test(tool)) return 'Preparación de la presentación';
  if (/edit_document|patch_document/.test(tool)) return 'Edición del documento';
  if (/document|docx|pdf/.test(tool)) return 'Preparación del documento';
  if (/image/.test(tool)) return 'Preparación de la imagen';
  if (/memory/.test(tool)) return 'Consulta de memoria';
  if (/python|code_exec|calculate/.test(tool)) return 'Cálculo y análisis';
  if (tool === 'finalize') return 'Redacción de la respuesta';
  return 'Análisis de la solicitud';
}

/**
 * @typedef {'start'|'search'|'read'|'analysis'|'edit'|'prepare'|'create'|'check'|'answer'|'memory'|'work'} Category
 */
/** @type {Map<string, Category>} */
const labels = new Map([
  [publicStepLabel('web_search'), 'search'],
  [publicStepLabel('web_fetch'), 'read'],
  [publicStepLabel('read_file'), 'read'],
  [publicStepLabel('xlsx'), 'prepare'],
  [publicStepLabel('pptx'), 'prepare'],
  [publicStepLabel('document'), 'prepare'],
  [publicStepLabel('image'), 'prepare'],
  [publicStepLabel('edit_document'), 'edit'],
  [publicStepLabel('memory'), 'memory'],
  [publicStepLabel('python'), 'analysis'],
  [publicStepLabel('finalize'), 'answer'],
  [publicStepLabel(), 'analysis'],
  ['Agente de documentos trabajando', 'work'],
  ['Analizando adjunto', 'analysis'],
  ['Analizando documento adjunto', 'analysis'],
  ['Analizando imagen', 'analysis'],
  ['Construyendo matriz Vancouver', 'create'],
  ['Creando el documento con la transcripción', 'create'],
  ['Editando documento original', 'edit'],
  ['Formateando referencias', 'edit'],
  ['Leyendo archivo adjunto', 'read'],
  ['Leyendo documento adjunto', 'read'],
  ['Preparando entrega final', 'answer'],
  ['Preparando transcripción', 'prepare'],
  ['Recuperando respuesta desde el documento', 'read'],
  ['Revisando adjunto', 'check'],
  ['Analizando transcripción y adjuntos', 'analysis'],
  ['Analizando cada transcripción', 'analysis'],
  ['Buscando información...', 'search'],
  ['Analizando solicitud...', 'analysis'],
  ['Redactando respuesta...', 'answer'],
  ['Procesando solicitud...', 'start'],
  ['Transcripción de archivos', 'prepare'],
  ['Traducción', 'edit'],
  ['Creando la imagen', 'create'],
  ['Imagen lista', 'create'],
  ['Generando audio', 'create'],
  ['Audio generado', 'create'],
  ['Componiendo música', 'create'],
  ['Música generada', 'create'],
  ['Creando la página web', 'create'],
  ['Página web creada', 'create'],
  ['Dibujando el gráfico', 'create'],
  ['Gráfico listo', 'create'],
  ['Resolviendo el cálculo', 'analysis'],
  ['Cálculo resuelto', 'analysis'],
  ['Dibujando el plano', 'create'],
  ['Plano listo', 'create'],
  ['Creando la mini app', 'create'],
  ['Mini app lista', 'create'],
  ['Modelando en 3D', 'create'],
  ['Dibujando la pieza', 'create'],
  ['Dándole volumen', 'create'],
  ['Sigo con otro servicio 3D', 'create'],
  ['Modelo 3D listo', 'create'],
  ['Buscando en índices académicos', 'search'],
  ['Investigación completada', 'search'],
]);

/** @param {string} label */
function publicActivity(label) {
  return labels.get(label);
}

module.exports = { publicStepLabel, publicActivity };
