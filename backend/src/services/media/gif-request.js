'use strict';

/**
 * When a message asks for an animated GIF, and when it asks for the video that
 * is already there as one. Pure: the page reads the same words.
 */

const { meantWords } = require('../meant-words');
const { PICTURE_IN_VIEW } = require('./media-request');

const fold = (text) => meantWords(String(text || '').slice(0, 600)).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const NO_GIF_RE = /\b(?:no|ni|sin|nada de|en (?:vez|lugar) de|not|without|instead of)\s+(?:[a-z]+\s+){0,3}gifs?\b/;

/** «conviértela en gif», «anímala como gif»: what moves is given as a GIF. */
const wantsGif = (text) => { const said = fold(text); return /\bgifs?\b/.test(said) && !NO_GIF_RE.test(said); };

// All that a message says when it only changes the type of the file.
const VERB_RE = new RegExp(`^(?:${[
  'convierte', 'convierta', 'convertir', 'pasa', 'pasar', 'pase', 'cambia', 'cambiar', 'transforma', 'transformar', 'exporta', 'exportar', 'descarga', 'descargar',
  'guarda', 'guardar', 'da', 'dar', 'manda', 'mandar', 'envia', 'enviar', 'haz', 'hacer', 'haga', 'pon', 'poner', 'genera', 'generar', 'crea', 'crear', 'saca', 'sacar',
].join('|')})(?:me|nos)?(?:l[oae]s?)?$`);
const PLAIN = new Set(('el la lo los las un una este esta ese esa eso esto mismo misma en a al de del como con y o por para favor porfa porfavor please pls que sea '
  + 'ahora tambien ya ok si bien gracias quiero quisiera necesito puedes podrias me video clip animacion formato archivo version tipo animado animada gif gifs '
  + 'convert turn make give send download save change export want need can could you i would like it this that the to into an as of too now file format same animated').split(' '));

const NUMBERS = new Map(Object.entries({
  dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, doce: 12, quince: 15, veinte: 20, treinta: 30,
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20, thirty: 30,
}));
/** What is said, with its numbers in digits: a dictated message says «cinco». */
const inDigits = (text) => fold(text).replace(/[a-z]+/g, (word) => NUMBERS.get(word) || word);

const isPlain = (word) => PLAIN.has(word) || VERB_RE.test(word);
const wordsIn = (text) => inDigits(text).match(/[a-z0-9]+/g) || [];

/** «pásalo a gif», «dámelo en gif»: the same video, nothing new about it. */
const onlyAsksGif = (text) => wantsGif(text) && wordsIn(text).every(isPlain);

// «de los primeros 3 segundos», «del 0:05 al 0:12», «que te mandé»: which part, of which video.
const PART = new Set(('mi te adjunto adjunte mande envie subi pase segundo segundos seg s minuto minutos min m primer primero primeros primera primeras ultimo ultimos ultima ultimas '
  + 'desde hasta entre inicio principio comienzo final fin parte solo corto corta cortalo recorta recortalo toma usa no mejor pero mas largo otro haces hagas dure empieza empiece termine '
  + 'my attached sent second seconds sec minute minutes from until between start beginning end only part first last short cut trim').split(' '));
/** Beside a video of the person: that video, or a part of it, as it is. */
const asksPart = (text) => wordsIn(text).every((word) => isPlain(word) || PART.has(word) || /^\d+s?$/.test(word));
/** «haz un gif de los primeros 3 segundos de este video». */
const gifOfVideo = (text) => wantsGif(text) && asksPart(text);
const NAMES_PART_RE = /\d ?(?:s|segs?|segundos?|sec|seconds?|m|min|minutos?|minutes?)\b|\b(?:segundos?|seconds?|minutos?|minutes?|min|al?|desde|hasta|from|to|until) (?:el )?\d|\d:\d|\b(?:inicio|principio|comienzo|final|beginning|start|end)\b/;
/** «mejor del segundo 5 al 8», said after that GIF: another part of the same video. */
const anotherPart = (text) => asksPart(text) && NAMES_PART_RE.test(inDigits(text));

/** A video that is delivered as a GIF: asked for as one, or the same GIF again with a change («más lento»). */
const endsAsGif = ({ originalPrompt, brief }) => wantsGif(originalPrompt) || (wantsGif(brief) && !/\b(?:videos?|mp4)\b/.test(fold(originalPrompt)));

function filesOf({ files } = {}) {
  try {
    const list = typeof files === 'string' ? JSON.parse(files) : files;
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** The video of the person behind the GIF that a chat shows last. */
const ownVideoInView = (messages) => messages.map(filesOf).findLast((files) => files.length)?.find((file) => file?.ownVideo)?.ownVideo || null;

/**
 * The finished video that a chat shows last: null when something else was sent
 * or made after it.
 * @param {object[]} messages  oldest first
 */
function videoInView(messages) {
  for (const message of messages.slice(-PICTURE_IN_VIEW).reverse()) {
    const files = filesOf(message);
    if (files.length) {
      const video = files.find((file) => file?.type === 'video' && file.operationId);
      return video?.filename && video.status === 'completed' ? video : null;
    }
    // A chart, a document or a picture of an answer without files.
    if (/```|\/api\/agent\/artifact\//.test(String(message?.content || ''))) return null;
  }
  return null;
}

module.exports = { inDigits, wantsGif, onlyAsksGif, gifOfVideo, anotherPart, endsAsGif, ownVideoInView, videoInView };
