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
const COVER = '(?:portadas?|portda|portadda|potada|protada|portafa|poratda|caratulas?|caratla|caratual|carautla|hoja de presentacion|pagina de (?:portada|titulo|presentacion)|cover(?: page)?(?! (?:letter|photo|picture|image|song|art|band|version)s?\\b)|title page)';
const VERB = '(?:ag+(?:re?|e)[gj][a-z]*|anad[a-z]*|anhad[a-z]*|insert[a-z]*|incorpor[a-z]*|inclu[a-z]*|adicion[a-z]*|pon(?:er|le|me|ga|gas|gale|erle|erme)?|coloc[a-z]*|coloqu[a-z]*|cre(?:a|ar|es|e|ale|ame|arle|arme|emos)|gener[a-z]*|elabor[a-z]*|ha(?:z|zle|zme|cer|cerle|cerme|ces|ceme|gas|gale|game)|disen[a-z]*|arm(?:a|ar|es|ale|ame)|prepar[a-z]*|add|insert|create|make|put)';
const QUALIFIER = '(?:le|me|nos|solo|solamente|unicamente|una?|la|mi|su|the|an?(?= (?:(?:new|simple|formal|nice|professional) )?(?:cover|title page))|nueva|buena|simple|sencilla|formal|bonita|linda|elegante|minimalista|moderna|profesional|academica|completa)';
const NEED = '(?:quiero|quisiera|ne[cs]e[cs]ito|ocupo|deseo|i want|i need)';
const WISH = `(?:(?:me |nos )?(?:puedes|podrias|podras|puede|${NEED}|te pido|can you|could you)(?: que| to| you to)?(?: (?:me|le|nos|se))*(?: (?:ayud[a-z]+ (?:a|con)|help me))?(?: ${COURTESY})* |ayud[a-z]+ a |(?:me|nos|le) )`;
const PLACE = `(?:(?:en|a|al|para|sobre) (?:${DETERMINER} )*${DOC}(?: (?:de )?word)? )`;
const ADD_COVER = new RegExp(`^(?:${COURTESY} )*(?:y )?${PLACE}?${WISH}?${PLACE}?(?:${VERB} )(?:${QUALIFIER} )*${COVER}(?: (.*))?$`);
const NEED_COVER = new RegExp(`^(?:${COURTESY} )*(?:al? (?:${DETERMINER} )*${DOC} )?(?:(?:le |me |nos )?falta|${NEED}(?: que me ayud[a-z]+ con)?|ayud[a-z]+ con|dame(?= una?)|(?:${NEED} que )?(?:${DETERMINER} )*${DOC} (?:no tiene|no lleva|no trae|tenga|lleve)|(?=${COVER} para (?:mi|este|el|la) ${DOC}\\b)|dame (?:el|mi) ${DOC} con) ?(?:${QUALIFIER} )*${COVER}(?: (.*))?$`);
// «reemplaza la portada», «rehazla»… only as a whole: «cambia el título de la
// portada» is an ordinary edit.
const NEW_COVER = new RegExp(`^(?:${COURTESY} )*${WISH}?(?:(?:reempla[zc]|sustitu|renuev|renov|rehaz|rehag|rehac|remake|redo|replace)[a-z]* (?:${QUALIFIER} )*${COVER}|(?:cambi[a-z]*|change) (?:${QUALIFIER} )*${COVER} (?:por|a|for) (?:(?:una?|la|a) )?(?:nueva|otra|new|mejor|mas [a-z]+)(?: ${COVER})?|(?:quit|elimin|borr|sac|retir|remove|delete)[a-z]* (?:(?:${QUALIFIER}|esta|esa|actual) )*${COVER} (?:(?:actual|vieja|anterior) )?(?:(?:y|e|luego|and) )?${VERB} (?:me )?(?:una|otra|a)(?: (?:nueva|mejor|new|distinta|diferente|mas [a-z]+))?(?=$| (?:con|que|para|y|por favor|porfa|please|with)\\b)|(?:vuelve a|vuelvas a|volver a) ${VERB} (?:${QUALIFIER} )*${COVER}|${VERB} (?:${QUALIFIER} )*${COVER} (?:de nuevo|otra vez|again|nueva))(?: (.*))?$`);
const NEW_ONE = new RegExp(`(?:^| )(?:nueva|new) ${COVER}(?: |$)|(?:^| )${COVER} nueva(?: |$)`);
// What follows can finish the sentence (where, courtesy, «y dame el archivo»)…
const CLOSING = new RegExp(`^(?:(?:nueva|buena|simple|sencilla|formal|bonita|linda|elegante|minimalista|moderna|profesional|academica|completa|(?:a|al|en|de|del|para|sobre|to|in|for) (?:(?:${DETERMINER} )*${DOC}|(?:el |la )?(?:inicio|principio|comienzo|primera (?:hoja|pagina)))|(?:de )?word|docx|adjunt[oa]|editado|${COURTESY}|y|(?:ag+rega|anade|pon|inserta|haz|crea)(?:la|sela|mela)|(?:dame|devuelveme|entregame|pasame|mandame)(?: (?:el|la|mi|una))*(?: ${DOC}| copia)?(?: (?:de )?word)?) ?)*$`);
// …carry the data of the cover itself, or ask for a second, separate edit.
const COVER_DATUM = '(?:nombres?|titulo|subtitulo|autor(?:a|es|as)?|asesor(?:a|es)?|docente|profesor(?:a)?|integrantes?|alumn[oa]s?|universidad|facultad|escuela|carrera|curso|institucion|empresa|ciudad|lugar|fecha|ano|datos|linea|grado|codigo|seccion|logo|logotipo|escudo)';
const OTHER_EDIT = new RegExp(`(?:^| )(?:y|e|luego|despues|ademas|tambien|and|then) (?:(?:tambien|luego|despues|lo|la|le|me|que|also) )*(?:(?:corrig|correg|revis|cambi|modific|elimin|borr|quit|reempla|sustitu|traduc|resum|mejor|actualiz|numer|justific|orden|conviert|pasa(?:lo|la)?|acort|ampli|agranda|separ|subray|resalt|complet|reescrib|arregl|aline|centr|desarroll|reduc|aplic|fix|remove|translate|delete|rewrite|complete)[a-z]* |(?:ag+reg|anad|insert|incorpor|inclu|pon|coloc|cre|gener|haz|redact|escrib|add|write)[a-z]* (?!(?:(?:le|un|una|el|la|los|las|mi|mis|su|the|my|an?) )*${COVER_DATUM}\\b)[a-z]|(?:dame |damelo |hazme )?(?:(?:un|una|el|la|los|las|the|an?) )?(?:indice|tabla|conclusi|introducci|bibliograf|referencia|resumen|numeraci|numeros? de (?:las )?(?:pagina|hoja)|paginaci|encabezado|pie de|contraportada|dedicatoria|agradecimiento|anexo|formato|normas|margen|interlineado|abstract|index|table of))`);
const NAMES_FILE = new RegExp(`\\b(?:este|esta|estos|estas|ese|esa|esos|esas|mis?|el|la|los|las|al|del|ambos|ambas|mismo|misma|this|these|my|the|both) ${DOC}\\b`);
// A cover for something that is not this document («portada de Facebook»).
const OTHER_COVER = /(?:^| )(?:de|del|para|tipo|estilo|for|on) (?:(?:mi|un|una|el|la|my|a) )?(?:facebook|instagram|youtube|linkedin|tiktok|twitter|x|spotify|whatsapp|perfil|canal|pagina|web|sitio|libro|revista|disco|album|cancion|video|podcast|novela|cuento|otro|otra|(?:documento|archivo|word) anterior)\b|(?:^| )(?:para|for) (?:mi|un|una|el|la|my|an?) (?:negocio|fanpage|tienda|blog|cuaderno|e?book|reel|playlist|band|channel)\b/;

// «haz la portada más bonita», «pon la portada en negrita»: the cover the file already has.
const CHANGE_COVER = new RegExp(`(?:^| )(?:pon[a-z]*|haz[a-z]*|hacer|hagas|quiero|quisiera|necesito|make|put|want|need) (?:la|mi|su|esta|esa|the|my) ${COVER} (?:mas |menos |sin |centrad|alinead|look |better|bigger|smaller|(?:en|con|in) (?:(?:una?|el|la|letras?|color|fondo) )*(?:negrita|cursiva|mayuscula|minuscula|ingles|espanol|english|spanish|bold|azul|roj[oa]|verde|negr[oa]|blanc[oa]|gris|celeste|dorad[oa]|sola (?:pagina|hoja)|arial|times|calibri|letra|fuente|color|borde|marco))`);
// A title page for another spot of the file: the ordinary editor places it.
const OTHER_PLACE = /^(?:interior\b|(?:justo )?(?:antes|despues|detras|entre)\b(?! del? (?:la |el |todo (?:el )?)?(?:indice|introduccion|texto|contenido|documento)\b)|al final\b|(?:a|al|de|del|para|en) (?:(?:el|la|los|las|cada|un|una|todos|todas) )*(?:anexos?|apendices?|capitulos?|secciones?|seccion|final)\b)/;
// The result goes to another file or format.
const ELSEWHERE = /(?:^| )(?:(?:en|a) (?:(?:una?|el|la) )*(?:(?:otr[oa]|nuev[oa]) (?:word|documento|archivo|docx)|(?:word|documento|archivo|docx) (?:nuevo|aparte|separado|distinto|diferente)|ppt|pptx|powerpoint|pdf|excel|canva|html|png|jpg)|(?:in|as) an? (?:new|separate) (?:file|document|word))\b|^(?:aparte|por separado)\b/;
// «hazle una portada», «le falta la portada», «haz la portada»: the file already talked about; «crea una portada en word» is a new one.
const THIS_FILE = new RegExp(`(?:^| )(?:le|[a-z]+le|falta|la|su|the) (?:${QUALIFIER} )*${COVER}(?: |$)`);
const QUESTION = /[,;.¿] *(?:y |pero |o )?(?:que(?! (?:diga|tenga|lleve|sea|incluya|este))|como|cual(?:es)?|cuant[oa]s?|donde|what|how|which)\b|\b(?:que (?:datos?|informacion) (?:debe|lleva|va|pongo|necesit)|que me recomiend|como (?:la|lo|se) (?:hago|hace|pongo))/;
const ANY_COVER = new RegExp(COVER);
const SPACED_COVER = new RegExp(` ${COVER} `);
const ADDS = new RegExp(`(?:^| )(?:ag+re[gj]|anad|insert|incorpor|inclu|pon|coloc|cre|gener|elabor|ha(?:z|c|g)|disen|prepar|add|make|put)[a-z]*(?: |$)`);

/**
 * «agrega la portada en este docuemto word porfavor», «hazle una carátula a mi
 * tesis con mi nombre Ana Torres»: the cover is what must be added. Returns
 * what the sentence adds about it, or null for anything else («agrega el logo
 * en la portada», a question, a negation, a Facebook cover).
 */
function coverAddRequest(instruction) {
  const clean = (value) => value.replace(/["'“”«»‘’`()¿?¡!.,;:]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 2000);
  // The scope line of a batch step («Alcance del paso: …») is ours, not the user's.
  const folded = String(instruction || '').replace(/\n\nAlcance del paso: [\s\S]*$/, '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const text = clean(folded);
  const renewed = NEW_COVER.exec(text);
  const match = renewed || ADD_COVER.exec(text) || NEED_COVER.exec(text);
  if (!match) return null;
  const rest = (match[1] || '').trim();
  if (!renewed && CHANGE_COVER.test(text)) return null;
  // What is said of the cover itself, before «y…» or its title.
  const own = ` ${rest} `.split(/ (?:y|e|luego|despues(?! del? )|and|then|sobre|con|que diga) /)[0].trim();
  if (OTHER_COVER.test(own) || OTHER_PLACE.test(own) || ELSEWHERE.test(own)) return null;
  // «necesito una portada, ¿qué datos lleva?», «¿falta la portada?» ask; «¿puedes agregar la portada?» orders.
  if (/\?/.test(instruction) && (QUESTION.test(folded.slice(folded.search(ANY_COVER))) || !ADDS.test(text) || /\b(?:portadas|caratulas)\b/.test(text))) return null;
  return {
    replace: Boolean(renewed) || NEW_ONE.test(text),
    // «…para este documento», «a mi tesis»: it says which file it is for.
    named: NAMES_FILE.test(text),
    thisFile: THIS_FILE.test(text),
    details: Boolean(rest) && !CLOSING.test(rest),
    // «…y corrige la ortografía»: the cover first, then the ordinary editor.
    // A comma, a semicolon or a full stop separates edits as «y» does.
    otherEdits: OTHER_EDIT.test(renewed ? ` ${rest} ` : ` ${clean(folded.replace(/[,;.\n]+(?=\s|$)/g, ' y ')).split(SPACED_COVER).slice(1).join(' ')} `),
    wantsLogo: /\b(?:logo|logotipo|escudo|insignia)\b/.test(rest),
  };
}

const MENTIONS_COVER = new RegExp(`\\b(?:${COVER}|tapa|apa|(?:primera|nueva) (?:hoja|pagina)|hoja inicial|front page)\\b`);
// «no le pongas portada», «la portada no la toques»; never «mi word no tiene portada, agrégala».
const LEAVE = '(?:pong|agreg|anad|insert|hag|cree|quier|necesit|inclu|cambi|toqu|coloqu|modifi|gener|rehag)[a-z]*';
const REFUSES_COVER = new RegExp(`\\bno (?:(?:le|me|nos|la|lo|se) )*${LEAVE} (?:[a-z]+ ){0,3}?${COVER}\\b|\\b${COVER} no (?:(?:la|le|se) )?${LEAVE}`);
/** The request, or the earlier messages when it names none («sí, agrégala»), speaks of a cover and does not refuse it. */
function wantsCover(instruction, earlier = '') {
  const text = String(instruction || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
  if (!MENTIONS_COVER.test(text)) return Boolean(earlier) && wantsCover(earlier);
  return !REFUSES_COVER.test(text);
}

// Callers pass owner-resolved metadata, never a prompt-supplied filename.
function isSingleWordCoverEdit(instruction, files) {
  if (!Array.isArray(files) || files.length !== 1) return false;
  const file = files[0];
  return /\.docx$/i.test(file?.originalName || file?.name || file?.filename || '') && Boolean(coverRequest(instruction));
}

module.exports = { coverRequest, coverAddRequest, wantsCover, isSingleWordCoverEdit };
