'use strict';

// Never persist provider prose, untrusted XML, filenames, thumbnails or
// expected_values as a diagnostic. These are the only public failure reasons.
function verificationOutcome({ report: r = {} } = {}) {
  const reject = (code, why) => ({ code: 'DOCX_' + code,
    message: why + ' No entregué una copia. El original se conserva.' });
  if (r.invalidPackage) return reject('PACKAGE_INVALID', 'No pude reabrir la copia como un documento Word válido.');
  if (r.partChanged) return reject('PART_CHANGED', 'Cambió o falta una parte del archivo que debía conservarse.');
  if (r.scopeChanged) return reject('SCOPE_MISMATCH', 'La copia no coincide con el cambio y la ubicación autorizados.');
  if (r.preservationError === 'incomplete_diff') return reject('DIFF_INCOMPLETE', 'No pude comparar el documento completo. Prueba con una sección más pequeña.');
  if (r.preservationError === 'paragraph_loss') return reject('CONTENT_MISSING', 'Faltan párrafos o contenido del original.');
  if (r.preservationError === 'paragraph_order') return reject('ORDER_CHANGED', 'Se alteró el orden de los párrafos.');
  if (r.sectionChanged) return reject('SECTION_CHANGED', 'La configuración de una sección cambió sin autorización.');
  if (r.tableChanged) return reject('TABLE_CHANGED', 'Cambió la estructura o el formato de una tabla.');
  if (r.preservationError) return reject('STRUCTURE_CHANGED', 'Cambió la numeración, un salto u otro elemento protegido.');
  if (r.noChange) return reject('NO_EFFECT', 'La operación no produjo un cambio comprobable.');
  if (r.missingCell) return reject('CELL_MISMATCH', 'No se confirmó el valor en la fila y columna indicadas. Comprueba las etiquetas.');
  if (r.missingValue) return reject('VALUE_MISSING', 'No encontré en la copia todos los valores esperados.');
  if (r.renderError === 'ORIGINAL_RENDER_FAILED') return reject('ORIGINAL_RENDER_FAILED', 'No pude abrir las páginas del original para cotejarlas.');
  if (r.renderError) return reject('RENDER_FAILED', 'No pude abrir la copia para comprobar sus páginas.');
  if (r.missingVisible) return reject('VALUE_NOT_VISIBLE', 'No pude confirmar todos los valores en las páginas de la copia.');
  if (r.renderedContentChanged && r.pageCountChanged) return reject('PAGE_CHANGE', 'Cambió la cantidad de páginas y no pude acreditar que solo se desplazara el contenido esperado.');
  if (r.renderedContentChanged) return reject('VISIBLE_CONTENT_CHANGED', 'No pude confirmar que las páginas conservaran todo el contenido visible en el orden esperado.');
  if (r.reviewError === 'timeout') return reject('REVIEW_TIMEOUT', 'Se agotó el tiempo de la revisión del contenido.');
  if (r.reviewError === 'provider') return reject('REVIEW_UNAVAILABLE', 'El modelo elegido no pudo completar la revisión del contenido.');
  if (r.reviewError) return reject('REVIEW_INVALID', 'La revisión del contenido no devolvió una decisión válida.');
  if (r.coverRejected) return reject('COVER_MISMATCH', 'No pude confirmar que solo cambiara lo pedido en la portada. Revisa los saltos de página.');
  if (r.intent?.tooLarge) return reject('REVIEW_LIMIT', 'El documento supera el límite de la revisión completa. Indica una sección o un fragmento concreto.');
  if (r.intent?.passed === false) return reject('INTENT_FAILED', 'La comparación con tu petición detectó cambios adicionales o incompletos.');
  if (r.visual?.checksOk === false) return reject('VISUAL_CHECK_FAILED', 'La comparación de las páginas detectó una diferencia de contenido o diseño.');
  if (r.visual?.ok === false) return reject('VISUAL_REJECTED', 'La revisión visual detectó diferencias pendientes de comprobar.');
  return reject('VERIFICATION_FAILED', 'La comparación del contenido o del formato detectó diferencias que no pude justificar.');
}

module.exports = { verificationOutcome };
