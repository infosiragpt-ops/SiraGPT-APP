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

const DOC = '(?:docum[a-z]{2,6}|docu[a-z]{3,7}|word|docx|archivo|trabajo|tesis|tesina|informe|monografia|ensayo|proyecto|reporte|investigacion|articulo|paper|file|document)';
const DETERMINER = '(?:el|la|este|esta|ese|esa|mi|mismo|misma|the|this|my)';
const COURTESY = '(?:por favor|porfavor|porfa|porfis|por fa|pls|plis|please|gracias|thanks|ya|ahora|ok|vale|bien|hola|buenas|oye|mira)';
// «portada» with one slip of the finger, never «contraportada» or «aportada».
const COVER = '(?:portadas?|portda|portadda|potada|protada|portafa|poratda|caratulas?|caratla|caratual|carautla|hoja de presentacion|pagina de (?:portada|titulo|presentacion)|cover(?: page)?|title page)';
const VERB = '(?:ag+re[gj][a-z]*|anad[a-z]*|anhad[a-z]*|insert[a-z]*|incorpor[a-z]*|inclu[a-z]*|adicion[a-z]*|pon(?:er|le|me|ga|gas|gale|erle|erme)?|coloc[a-z]*|coloqu[a-z]*|cre(?:a|ar|es|e|ale|ame|arle|arme|emos)|gener[a-z]*|elabor[a-z]*|ha(?:z|zle|zme|cer|cerle|cerme|gas|gale|game)|disen[a-z]*|arm(?:a|ar|es|ale|ame)|prepar[a-z]*|add|insert|create|make|put)';
const QUALIFIER = '(?:le|me|nos|solo|solamente|unicamente|una?|la|mi|su|the|a|nueva|buena|simple|sencilla|formal|bonita|linda|elegante|minimalista|moderna|profesional|academica|completa)';
const WISH = `(?:(?:me |nos )?(?:puedes|podrias|podras|puede|quiero|quisiera|necesito|deseo|te pido|can you|could you|i want|i need)(?: que| to| you to)?(?: (?:me|le|nos|se))*(?: (?:ayud[a-z]+ (?:a|con)|help me))? )`;
const PLACE = `(?:(?:en|a|al|para|sobre) (?:${DETERMINER} )*${DOC}(?: (?:de )?word)? )`;
const ADD_COVER = new RegExp(`^(?:${COURTESY} )*(?:y )?${PLACE}?${WISH}?${PLACE}?(?:${VERB} )(?:${QUALIFIER} )*${COVER}(?: (.*))?$`);
const NEED_COVER = new RegExp(`^(?:${COURTESY} )*(?:a (?:${DETERMINER} )*${DOC} )?(?:(?:le |me |nos )?falta|quiero|quisiera|necesito|deseo|i need|i want) (?:${QUALIFIER} )*${COVER}(?: (.*))?$`);
// «reemplaza la portada», «rehazla»… only as a whole: «cambia el título de la
// portada» is an ordinary edit.
const NEW_COVER = new RegExp(`^(?:${COURTESY} )*${WISH}?(?:(?:reempla[zc]|sustitu|renuev|renov|rehaz|rehag|rehac|remake|redo|replace)[a-z]* (?:${QUALIFIER} )*${COVER}|(?:cambi[a-z]*|change) (?:${QUALIFIER} )*${COVER} (?:por|a|for) (?:(?:una?|la|a) )?(?:nueva|otra|new)(?: ${COVER})?|(?:vuelve a|vuelvas a|volver a) ${VERB} (?:${QUALIFIER} )*${COVER}|${VERB} (?:${QUALIFIER} )*${COVER} (?:de nuevo|otra vez|again|nueva))(?: (.*))?$`);
// What follows can finish the sentence (where, courtesy, «y dame el archivo»)…
const CLOSING = new RegExp(`^(?:(?:nueva|buena|simple|sencilla|formal|bonita|linda|elegante|minimalista|moderna|profesional|academica|completa|(?:a|al|en|de|del|para|sobre|to|in|for) (?:(?:${DETERMINER} )*${DOC}|(?:el |la )?(?:inicio|principio|comienzo|primera (?:hoja|pagina)))|(?:de )?word|docx|adjunt[oa]|editado|${COURTESY}|y|(?:ag+rega|anade|pon|inserta|haz|crea)(?:la|sela|mela)|(?:dame|devuelveme|entregame|pasame|mandame)(?: (?:el|la|mi|una))*(?: ${DOC}| copia)?(?: (?:de )?word)?) ?)*$`);
// …carry the data of the cover itself, or ask for a second, separate edit.
const COVER_DATUM = '(?:nombres?|titulo|subtitulo|autor(?:a|es|as)?|asesor(?:a|es)?|docente|profesor(?:a)?|integrantes?|alumn[oa]s?|universidad|facultad|escuela|carrera|curso|institucion|empresa|ciudad|lugar|fecha|ano|datos|linea|grado|codigo|seccion|logo|logotipo|escudo)';
const OTHER_EDIT = new RegExp(`(?:^| )(?:y|e|luego|despues|ademas|tambien|and|then) (?:(?:tambien|luego|despues|lo|la|le|me|que|also) )*(?:(?:corrig|correg|revis|cambi|modific|elimin|borr|quit|reempla|sustitu|traduc|resum|mejor|actualiz|numer|justific|orden|conviert|pasa(?:lo|la)?|acort|ampli|agranda|separ|subray|resalt|fix|remove|translate|delete)[a-z]* |(?:ag+reg|anad|insert|incorpor|inclu|pon|coloc|cre|gener|haz|redact|escrib|add|write)[a-z]* (?!(?:(?:le|un|una|el|la|los|las|mi|mis|su|the|my|an?) )*${COVER_DATUM}\\b)[a-z]|(?:un|una|el|la|los|las|the|an?) (?:indice|tabla|conclusi|introducci|bibliograf|referencia|resumen|numeraci|encabezado|pie de|contraportada|dedicatoria|agradecimiento|anexo|abstract|index|table of))`);
const NAMES_FILE = new RegExp(`\\b(?:este|esta|estos|estas|ese|esa|esos|esas|mis?|el|la|los|las|al|del|ambos|ambas|mismo|misma|this|these|my|the|both) ${DOC}\\b`);
// A cover for something that is not this document («portada de Facebook»).
const OTHER_COVER = /^(?:de|del|para|for|on) (?:(?:mi|un|una|el|la|my|a) )?(?:facebook|instagram|youtube|linkedin|tiktok|twitter|x|spotify|whatsapp|perfil|canal|pagina|web|sitio|libro|revista|disco|album|cancion|video|podcast|novela|cuento|otro|otra|(?:documento|archivo|word) anterior)\b/;

/**
 * «agrega la portada en este docuemto word porfavor», «hazle una carátula a mi
 * tesis con mi nombre Ana Torres»: the cover is what must be added. Returns
 * what the sentence adds about it, or null for anything else («agrega el logo
 * en la portada», a question, a negation, a Facebook cover).
 */
function coverAddRequest(instruction) {
  // The scope line of a batch step («Alcance del paso: …») is ours, not the user's.
  const text = String(instruction || '').replace(/\n\nAlcance del paso: [\s\S]*$/, '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/["'“”«»‘’`()¿?¡!.,;:]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 2000);
  const renewed = NEW_COVER.exec(text);
  const match = renewed || ADD_COVER.exec(text) || NEED_COVER.exec(text);
  if (!match) return null;
  const rest = (match[1] || '').trim();
  if (OTHER_COVER.test(rest)) return null;
  return {
    replace: Boolean(renewed),
    // «…para este documento», «a mi tesis»: it says which file it is for.
    named: NAMES_FILE.test(text),
    details: Boolean(rest) && !CLOSING.test(rest),
    // «…y corrige la ortografía»: the cover first, then the ordinary editor.
    otherEdits: OTHER_EDIT.test(` ${rest} `),
    wantsLogo: /\b(?:logo|logotipo|escudo|insignia)\b/.test(rest),
  };
}

// Callers pass owner-resolved metadata, never a prompt-supplied filename.
function isSingleWordCoverEdit(instruction, files) {
  if (!Array.isArray(files) || files.length !== 1) return false;
  const file = files[0];
  return /\.docx$/i.test(file?.originalName || file?.name || file?.filename || '') && Boolean(coverRequest(instruction));
}

module.exports = { coverRequest, coverAddRequest, isSingleWordCoverEdit };
