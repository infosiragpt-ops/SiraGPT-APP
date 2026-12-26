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

/** «pásalo a gif», «dámelo en gif»: the same video, nothing new about it. */
const onlyAsksGif = (text) => wantsGif(text) && fold(text).match(/[a-z0-9]+/g).every((word) => PLAIN.has(word) || VERB_RE.test(word));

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

module.exports = { wantsGif, onlyAsksGif, endsAsGif, videoInView };
