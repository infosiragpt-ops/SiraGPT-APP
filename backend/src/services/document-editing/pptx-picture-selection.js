'use strict';

const { ORDINALS, maskDocumentFilenames, resolveSlideScope } = require('./presentation-title-intent');

const picture = '(?:imagen|foto(?:grafia)?|figura|logo(?:tipo)?|image|picture|photo)';
const ordinals = [...Object.keys(ORDINALS), 'ultima', 'ultimo', 'last'].join('|');
const prefix = new RegExp('\\b(' + ordinals + ')\\s+' + picture + '\\b', 'g');
const suffix = new RegExp('\\b' + picture + '\\s*(?:n(?:ro|umero|o)?\\.?\\s*|#\\s*)?(\\d+)\\b', 'g');
const range = new RegExp('\\b(?:' + ordinals + '|\\d+)\\s*(?:,|y|e|and|o|or|a|al|hasta|to|through|-)\\s*(?:(?:la|el|the)\\s+)?(?:' + ordinals + '|\\d+)\\b');
const multiple = /\b(?:imagenes|fotos|fotografias|figuras|logos|logotipos|images|pictures|photos|ambas|ambos|both|excepto|except|menos|todas|todos|each|every)\b/;
const unclear = /\b(?:penultim[oa]|antepenultim[oa]|siguiente|anterior|next|previous|penultimate|izquierd[ao]|derech[ao]|left|right|no|not|never|nunca)\b/;

// An ordinal must belong to its noun. In “segunda diapositiva, primera
// imagen”, the first ordinal is not the index of the picture. Do not fall
// back to the only picture if the user explicitly requested another one.
function selectPicture(images, request) {
  const text = maskDocumentFilenames(request)
    .replace(/["“«][^“«"”»]*["”»]/g, ' ')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ');
  const scope = resolveSlideScope(request);
  const { slideNumber } = scope;
  const pool = slideNumber == null ? images : images.filter(image => image.slideNumber === slideNumber);
  const ambiguous = { pool, slideNumber };
  if (scope.ambiguous || scope.allSlides || multiple.test(text) || range.test(text) || unclear.test(text) ||
      (slideNumber == null && /\b(?:diapositivas?|slides?|laminas?)\b/.test(text))) return ambiguous;

  const indexes = [
    ...Array.from(text.matchAll(prefix), ([, value]) => ORDINALS[value] ?? pool.length),
    ...Array.from(text.matchAll(suffix), ([, value]) => Number(value)),
  ];
  if (indexes.length > 1 || (!indexes.length && pool.length !== 1)) return ambiguous;
  const selected = indexes[0] ?? 1;
  const target = pool[selected - 1];
  if (!target || !Number.isSafeInteger(selected)) return ambiguous;
  const position = images.filter(img => img.slideNumber === target.slideNumber).indexOf(target) + 1;
  return { target, position };
}

module.exports = { selectPicture };
