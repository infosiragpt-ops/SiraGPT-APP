'use strict';

// Untrusted tool errors may include exception bodies or private arguments.
function liveErrorCategory(text) {
  const t = String(text || '');
  if (/time ?out|timed out|tiempo agotado|ETIMEDOUT/i.test(t)) return 'tiempo agotado';
  if (/\b(401|403)\b|unauthori[sz]ed|forbidden|permission|permiso|denied|denegad/i.test(t)) return 'sin permiso';
  if (/\b404\b|not found|no encontr/i.test(t)) return 'no encontrado';
  if (/ECONN|ENOTFOUND|network|fetch failed|socket hang up|conexi[oó]n/i.test(t)) return 'conexión fallida';
  if (/budget|l[ií]mite|limit|exhausted|agotad/i.test(t)) return 'límite alcanzado';
  return 'falló la ejecución';
}

module.exports = { liveErrorCategory };
