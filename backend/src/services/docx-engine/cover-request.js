'use strict';

// Shared by the direct editor and chat retries. Keep the whole command
// anchored: asking for the resulting file is not a second edit. Any other
// instruction (including a conversion) stays with the general editor.
function coverRequest(instruction) {
  const text = String(instruction || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[¿?¡!.,]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(?:por favor )?(?:en (?:el|este|mi) (?:word|documento|archivo) )?(?:(?:me )?puedes |podrias )?/, '')
    .replace(/ por favor$/, '')
    .replace(/ y (?:dame|devuelveme|entregame|pasame) (?:el |mi )?(?:documento|docuemto|docuemnto|documeto|documnto|docuento|word|docx|archivo)(?: de word)?(?: editado| modificado)?$/, '')
    .replace(/ (?:a este|de este|al|del|de mi|a mi) (?:documento|word|archivo)(?: de word)?$/, '');
  const match = /^(?:quita|elimina|borra|retira)r?(?:le|me)? (?:solo |unicamente )?(.+)$/.exec(text);
  if (!match) return null;
  if (/^(?:el )?ano (?:de |en )(?:la )?(?:caratula|portada)$/.test(match[1])) return 'year';
  return /^(?:la )?(?:primera pagina|(?:caratula|portada)(?: (?:(?:de|en) )?(?:la )?primera pagina)?)$/.test(match[1])
    ? 'cover' : null;
}

// Callers pass owner-resolved metadata, never a prompt-supplied filename.
function isSingleWordCoverEdit(instruction, files) {
  if (!Array.isArray(files) || files.length !== 1) return false;
  const file = files[0];
  return /\.docx$/i.test(file?.originalName || file?.name || file?.filename || '') && Boolean(coverRequest(instruction));
}

module.exports = { coverRequest, isSingleWordCoverEdit };
