'use strict';

/**
 * Which pictures of a chat an order is about, and what the words alone say of
 * the ones that are plain without a model: «júntalas», «vuelve a la anterior»,
 * «anímala». One rule for the browser and the server. Pure: no I/O.
 */

const { picturesMeant, ordersIn, bindsPictures } = require('./media-request');

const OTHER_ONE = '(?:anterior|de antes|de arriba|primer[oa]?|segund[oa]|tercer[oa]?|cuart[oa]|quint[oa]|sext[oa]|ultim[oa]|original|inicial|version|opcion|otra?|\\d{1,2})\\b';
const FIRST_RE = /\b(?:primer[oa]?|original|inicial|first)\b/;
const AGAIN_RE = new RegExp([
  `^(?:(?:vuelve|volver|volvamos|regresa|regresar|regresemos)(?:me)? (?:a |al )(?:como )?|(?:me quedo|quedate|quedemonos|dejame|nos quedamos) con |prefiero |(?:me )?(?:gustaba|gusto|gustaron|gustaban) mas )(?:la |el |lo |las |los )?${OTHER_ONE}`,
  '^(?:deshaz|deshacer|undo|revert)\\b', '^(?:quita|borra|elimina|revierte|cancela)r? (?:el|ese|este|lo) (?:ultimo )?(?:cambio|que (?:hiciste|agregaste|cambiaste))\\b',
  '^(?:dej[ae]l[oa] |ponl[oa] |que quede )?(?:tal )?como (?:estaba|era|quedo)(?: antes| al principio)?$', '^(?:go|get|let s go) back to (?:the )?(?:previous|first|original|last|one)\\b', '^(?:i (?:liked|prefer)) the (?:previous|first|original|second|third|last)\\b',
].join('|'));
const PICTURE = '(?:imagen(?:es)?|fotos?|fotografias?|dibujos?|ilustracion(?:es)?|logos?|images?|pictures?|photos?|drawings?)';
const THIS_ONE = `(?:l[ao]s?|est[aeo]s?|es[aeo]s?|mis?|the|this|these) (?:(?:primera|segunda|tercera|ultima|misma|first|second|last|same) )?${PICTURE}`;
const SEVERAL = `(?:l[ao]s\\b| (?:tod[ao]s|amb[ao]s|(?:l[ao]s|est[ao]s|esas|esos) (?:(?:dos|tres|cuatro|cinco|seis|\\d{1,2})\\b|(?:\\w+ )?${PICTURE})|them|both|all|the (?:two|three|pictures|images|photos)|la (?:primera|segunda|tercera|cuarta|ultima))\\b)`;
// «un collage de gatos» is a new picture.
const JOIN_RE = new RegExp([
  '\\b(?:collage|mosaico)\\b(?! (?:de|con|of|with) (?!tod|amb|l[ao]s |est[ao]s|es[ao]s|mis |the |all|both|them|these))',
  `^(?:me )?(?:pon|coloca|muestra|compara|put|show|place)(?:me)?${SEVERAL}.*\\b(?:lado a lado|side by side)\\b`, `^(?:me )?(?:junta|une|combina|mezcla|fusiona|merge|combine|blend|put together|join)r?(?:me)?${SEVERAL}`,
].join('|'));
const BEFORE_AFTER_RE = /\b(?:antes y despu[eé]s|before and after)\W*$/i;
const CLIP = '(?:videos?|gif|animacion|clip|animation)';
const MOVE_RE = new RegExp([
  '^(?:me )?anima(?:r|me)?(?:l[oae]s?)?(?=$| (?:l[ao]s?|est[ae]s?|es[ae]s?|un poco|con|para|por|(?:en|como|a) (?:un )?gif)\\b)', '^animate (?:it|this|them|the)\\b', '^bring (?:it|them|this) to life\\b',
  '^(?:dale|darle|dales|give it) (?:vida|movimiento|life|motion|some (?:life|motion))\\b', '^(?:haz|hacer|hagas|make) (?:que )?(?:(?:se|it|them|this) )?(?:mueva|muevan|move|cobren? vida|tengan? movimiento)\\b',
  `^(?:conviert|transform|pas|haz|vuelv|pon)[a-z]{0,3}?(?:me)?(?:l[oae]s?| ${THIS_ONE}) (?:en |a )?(?:un |una )?${CLIP}\\b`, `^(?:turn|make|convert) (?:it|this|them|${THIS_ONE}) (?:in)?to an? ${CLIP}\\b`,
  // «haz un video de esta imagen», never «con las fotos de mi viaje».
  `^(?!no\\b).{0,40}\\b${CLIP}\\b.{0,24}\\b(?:de|con|desde|usando|of|with|from|using) (?:${THIS_ONE}|ell[ao]s?|est[aeo]s?|es[aeo]s?|l[ao]s? (?:primer|segund|tercer|cuart|quint|ultim)[ao]s?|it|this|them|these)(?=$| (?:con|en|que|donde|y|para|por|where|that|and|for|in)\\b| del? (?!mis?\\b|nuestr|una? ))`,
].join('|'));

const THESE = '(?:tod[ao]s|amb[ao]s|ell[ao]s|(?:l[ao]s|est[ao]s|es[ao]s|mis) (?:(?:dos|tres|cuatro|cinco|seis|\\d{1,2})\\b|(?:\\w+ )?(?:imagenes|fotos|fotografias|dibujos|ilustraciones|logos)\\b)|them|these|both|all|(?:the|my) (?:two|three|\\d{1,2}|pictures|images|photos))\\b';
const ONE_BY_ONE_RE = new RegExp([
  `^(?:me )?(?:pon|met[ae]|junt[ae]|un[ae]|convierte|pas[ae]|transforma|haz|arma|put|turn|make|convert)(?:me)?(?:l[ao]s\\b| ${THESE}).*\\bgifs?\\b`,
  `\\bgifs?\\b.{0,24}\\b(?:con|de|usando|with|from|of|using) ${THESE}`,
].join('|'));

/** «haz un gif con estas fotos»: they go one after another. Only «anímalas» makes them move. */
const oneByOne = (text) => ordersIn(text).some((order) => ONE_BY_ONE_RE.test(order));

/** What the words order of the pictures of the chat, when nobody read the message: «again», «join», «move», or null. */
function pictureAct(text) {
  const orders = ordersIn(text);
  if (bindsPictures(text) || BEFORE_AFTER_RE.test(text) || oneByOne(text) || orders.some((order) => JOIN_RE.test(order))) return 'join';
  // «vuelve a la primera y ponla en azul» changes it.
  if (orders.length !== 1) return null;
  return MOVE_RE.test(orders[0]) ? 'move' : AGAIN_RE.test(orders[0]) ? 'again' : null;
}

/**
 * The pictures of an order, by their places in the list: the ones in view and
 * then the older ones, the newest first. The words of the message complete a
 * model that only said what to do, and correct one that named another than «la
 * segunda».
 *
 * @param {'edit'|'join'|'again'|'move'} act
 * @param {number[]} said  the places that the model said
 * @param {string} text
 * @param {{ inView: number, total: number }} among
 * @returns {number[]}
 */
function placesOf(act, said, text, { inView, total }) {
  const meant = picturesMeant(text, inView);
  if (act === 'join') {
    const [first = 0, ...others] = said.length ? said : meant || [];
    return others.length ? [first, ...others]
      : [...new Set([first, ...Array(Math.max(2, inView)).keys()])].filter((place) => place < total);
  }
  const corrects = said.length === 1 && said[0] < inView && meant?.length === 1;
  if (said.length && !corrects) return said;
  if (meant || act !== 'again' || total === inView) return meant || [0];
  // «vuelve a la anterior» is the newest of the older ones, «a la original» the oldest.
  return [ordersIn(text).some((order) => FIRST_RE.test(order)) ? total - 1 : inView];
}

module.exports = { pictureAct, placesOf, oneByOne };
