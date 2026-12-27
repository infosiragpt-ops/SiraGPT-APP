'use strict';

/**
 * Whether a file has to come out of a message.
 *
 * The words of a file are also in what the person asks about, forbids, quotes
 * or tells: «¿cómo hago una suma en Excel?», «no quiero un Word», «le envío el
 * informe en PDF», «recuerda estos datos: … presupuesto 120». A file is made
 * when an order makes it (orders-in-text), or when the message only names it:
 * «ppt de la fotosíntesis».
 *
 * The page and the server ask the same thing here, whatever their own patterns
 * saw. Pure and linear, and without lookbehind.
 */

const { readOrders, tells } = require('./orders-in-text');
const { readDocumentRequest } = require('./document-request');
const { meantWords } = require('./meant-words');
const { withoutRefused } = require('./request-negation');

const FORMAT = '(?:word|docx?|excel|xlsx?|power ?points?|pptx?|ppts?|pdfs?|csv|tsv|svg|json|html?|markdown|md|txt|epub|odt|ods|odp|rtf|zip|sav|spss)';
const FORMAT_RE = new RegExp(`\\b${FORMAT}\\b`);
// «en Word», «como un archivo de Excel», «en un docuemnto word».
const IN_A_FORMAT_RE = new RegExp(`\\b(?:en|como|a|al|in|as|to|into)(?: (?:un|una|el|la|a|an|the|de|of|nuevo|new|archivos?|docu\\w+|formatos?|hojas?|planillas?|plantillas?|libros?|presentaci\\w+|ficheros?|tablas?|files?|sheets?)){0,6} \\.?${FORMAT}\\b`);
// What is handed over as a file even when nobody says of what kind.
const DELIVERED_RE = /^(?:(?:un|una|unos|unas|el|la|los|las|mi|mis|me|nos|a|an|the|my|\d+|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|doce|quince|veinte|two|three|four|five|six|seven|eight|nine|ten|nuev[oa]s?|breve|buen[oa]?|gran|complet[oa]|profesional) )*(?:archivos?|documentos?|informes?|reportes?|tesis|tesinas?|monografias?|presentacion(?:es)?|diapositivas|laminas|hojas? de calculo|presupuestos?|modelos? financieros?|flujos? de caja|proyecci(?:on|ones) financieras?|manual(?:es)?|documentacion|planes? (?:de (?:marketing|negocios?|trabajo|tesis|accion|proyecto|mejora|contingencia|capacitacion|gestion|comunicacion)|estrategico|operativo)|contratos?|formularios? (?:de|para|imprimibles?)|formatos? (?:de|para)|(?:hojas?|hojitas?) (?:con|de|para)|circular(?:es)?|oficios?(?= (?:dirigid|para|al? ))|memorandos?|cartas? (?:poder|notarial(?:es)?|de (?:renuncia|autorizacion|compromiso|despido))|bases y condiciones|check ?lists?|listas? de (?:chequeo|cotejo|verificacion)|certificados?|constancias?|recibos?|facturas?|cotizaci(?:on|ones)|actas? (?:de|del|para)|planillas?|tripticos?|dipticos?|folletos?|cuadernillos?|escritos? (?:para|a|al|dirigido)|plantil+as?(?! (?:de|para|del) (?:un |una |mis? |el |la )?(?:correos?|e?mails?|mensajes?|whatsapp|sms|respuestas?|posts?|prompts?|comentarios?|excusas?))|curriculums?|curriculos?|hojas? de vida|invoices?|brochures?|leaflets?|files?|documents?|reports?|thesis|slides?|slide deck|deck|pitch deck|presentations?|spreadsheets?|budget|handbook|contract|one[- ]page \w+|(?:[a-z]+ ){0,4}(?:certificates?|checklists?|templates?|forms?))\b/;
// «dame el código HTML del botón»: code to paste. Words to paste somewhere: they are given in the chat.
const TO_PASTE_RE = /^(?:(?:el|un|the|a|me) )*(?:codigos?|code|snippets?) (?:html|css|json|svg)\b|^(?:html|css|json|svg) (?:code|snippet)\b|\b(?:e?mail|message|text|sms|prompt|post|comment|reply) templates?\b|\b(?:the|in|of) forms? of\b/;
const MAKES_RE = /^(?:cre[ae]|haz|hag[ao]|hacer|hacem|gener|elabor|prepar|redact|escrib|arm[ae]|disen|constru|desarroll|produ[cz]|realiz|complet|rellen|llen|da(?:me|nos|r|le)?$|de(?:me|nos)$|entreg|dev(?:ue|o)lv|export|descarg|conv[ei]|pas[ae]|transform|guard|mand|envi|quiero|quisiera|necesito|deseo|requiero|ocupo|make|create|write|build|generate|prepare|draft|design|give|deliver|export|download|convert|turn|want|need)/;
// «dime si conviene…», «explícame cómo…», «recuerda que…»: it only tells or keeps something.
const TELLS_RE = /^(?:dim|dinos|di$|decir|digas?|cuent[ae]|explic|explique|opin|recuerd|record|respond|contest|aclar|defin|tell|explain|answer|remember|say)/;
const TOLD_RE = /^\S+ (?:(?:me|nos|a|al|brevemente|por favor) )*(?:si|que|cual(?:es)?|como|cuant[oa]s?|cuando|donde|por que|para que|quien(?:es)?|la diferencia|las diferencias|if|whether|what|which|how|why|when|where|who|the difference)\b/;
// What follows its «:» is the text to work on, not part of what is ordered.
const ON_A_TEXT_RE = /^(?:traduc|corr[ie]|correg|resum|mejor|revis|parafrase|reformul|reescrib|analiz|analic|coment|interpret|translate|correct|summari[sz]e|improve|review|rewrite|proofread|analy[sz]e)/;

// «para imprimir», «lista para firmar», «para sacarle 60 copias»: on paper, whatever it is.
const PRINTED_RE = /\b(?:para (?:imprimir|firmar|laminar|plastificar|repartir)(?:l[oa]s?|sel[oa]s?)?|para sacar(?:l[aeo]s?)? (?:\d+ |unas |las )?(?:foto)?copias|(?:saco|sacar|saque) (?:las |unas |\d+ )?fotocopias|que l[oa]s? (?:pueda|podamos) imprimir|que l[oa]s? firmen?|espacio para (?:la |el |su )?(?:nombre|firma)|(?:lugar|sitio|espacio) (?:para|pa) (?:la |las )?firmas?|imprimibles?|impres[oa]s?|printables?|to (?:print|sign)|(?:can|could) (?:print|laminate|hang|sign))\b/;
// «en un archivo», «as a file»; not «basado en un archivo adjunto».
const AS_A_FILE_RE = /(?:^|[^a-z«»])(?!(?:basad|escrit|guardad|contenid|incluid|based|written|saved)\w* )[a-z«»]+ (?:en|como|in|as) (?:un |una |otro |a |an )?(?:archivo|fichero|documento aparte|file|attachment)\b(?! (?:adjunt|subid|que |existente|anterior|attached|that ))/;
// What the text to write says: «un mail diciendo que les adjunto mi media kit en PDF» is a mail.
const ITS_WORDS_RE = /\b(?:diciendo|que dig[ao]n?|donde dig[ao]|avisando|explicando|indicando|contando|agradeciendo|saying|that says|telling|explaining)\b/;
const DOWNLOADED_RE = /\b(?:para descargar|descargables?|downloadable|to download)\b/;
const PRINTS_RE = /^(?:imprim|print)/;
// «pdf is fine», «mejor en Word»: said apart, of what was ordered.
const FORMAT_CHOSEN_RE = new RegExp(`\\b${FORMAT} (?:is|would be|works|esta bien|estaria bien|me sirve|puede ser)\\b|\\b(?:acepta|aceptan|pide|piden|exige|exigen|accepts?|takes?) (?:un |en |a )?${FORMAT}\\b|\\b(?:prefiero|mejor|puede ser|de preferencia|preferiblemente|ideally|preferably) (?:en |in |un |a )?${FORMAT}\\b`);
// «aquí mismo», «acá nomás», «nada de archivos»: words, however much they look like a document. «Directo en el chat»
// says where a presentation is shown, and it is still one.
const IN_THE_CHAT_RE = /\b(?:aqui|aca) (?:mismo|nomas|no mas|en el chat|por el chat)\b|\bhere in (?:the|this) (?:chat|message)\b|\bsolo (?:en el chat|por aqui)\b/;
const NO_FILE_RE = /\b(?:sin|nada de|ningun|ni un|without|no) (?:(?:ningun|hacer|crear|generar|un|a|any) )?(?:archivos?|documentos?|files?|documents?|adjuntos?|descargas?)\b|\b(?:sin nada|nada) para (?:descargar|imprimir)\b/;
// «¿tienes una plantilla de factura?», «¿hay algún formato en Word?»
const HAS_ONE_RE = new RegExp(`^(?:(?:y|oye|hola|disculpa|perdon) )*(?:tienes|tendras|tiene|tendra|hay|habra|existe|do you have|is there) (?:algun[oa]?s? |un[oa]? |any |an? )?(?:\\w+ ){0,2}(?:plantillas?|formatos?|modelos?|templates?|archivos?)\\b`);
const LONGEST_NAME = 14; // words of a message that only names what it wants
const LONGEST_DICTATED = 80; // and with its data after it
// «hazme una tabla con mis gastos», «escribe un artículo de opinión»: the answer is the table and the text. A script and an app are not documents.
const NOT_A_DOCUMENT_RE = /^(?:(?:un|una|el|la|mi|otr[oa]|unos|unas|a|an|the|my|nuev[oa]|simple|pequen[oa]) )*(?:tablas?|cuadros?|tables?|scripts?|programas?|programs?|(?:mini ?)?apps?|aplicaci(?:on|ones)|bots?|webs?|(?:pagina|sitio) web|software|(?:articulos?|ensayos?|cuentos?|poemas?|discursos?|guion(?:es)?|historias?|textos?|parrafos?|articles?|essays?|stor(?:y|ies)|poems?|speech(?:es)?)(?!.*\b(?:paginas?|pages?|apa|vancouver)\b))\b/;
// «un botón en HTML», «el menú en HTML y CSS»: a piece of a page is code to paste, like «en Python».
const PIECE_OF_A_PAGE_RE = /^(?:(?!(?:pagina|page|sitio|site|landing|web|document|archivo|file|plantilla|template|invita|informe|report|carta|letter|correo|e?mail|newsletter|boletin|cv|curricul))\S+ ){0,4}?(?:boton(?:es)?|menus?|formularios?|secci(?:on|ones)|componentes?|encabezados?|cabeceras?|pies? de pagina|barras? de|tarjetas?|modal(?:es)?|carrusel(?:es)?|sliders?|iconos?|listas?|etiquetas?|estructuras?|ejemplos?|fragmentos?|buttons?|forms?|sections?|components?|headers?|footers?|nav ?bars?|cards?|snippets?|lists?|tags?|examples?)\b/;
// «la fórmula de Excel», «los pasos en Word», «un atajo de PowerPoint»: words about the program, not a file of it.
const ABOUT_THE_PROGRAM_RE = /^(?:(?:el|la|los|las|un|una|unos|unas|the|a|an|me|solo|solamente|algun|alguna) )*(?:mejor(?:es)? |buen[oa]?s? )?(?:formulas?|funcion(?:es)?|atajos?|comandos?|trucos?|tips?|consejos?|pasos?|instruccion(?:es)?|explicacion(?:es)?|diferencias?|alternativas?|version(?:es)?|licencias?|formulas?|functions?|shortcuts?|steps?|tricks?)\b(?!.*\b(?:archivo|documento|file)\b)(?=.*\b(?:de|del|en|para|of|in|for) (?:word|excel|power ?point|ppt|google sheets|sheets)\b|$|.*\b(?:para|que|to|that)\b)/;

/** «una mini app en HTML», «un botón en HTML»: HTML is the language there, not the file. */
const isCodeOfAPage = (own, thing) => /\b(?:en|in) html\b/.test(own) && !AS_A_FILE_RE.test(own) && (NOT_A_DOCUMENT_RE.test(thing) || PIECE_OF_A_PAGE_RE.test(thing));

/** What was typed all in capitals, in small letters: «NESESITO UN EXEL». */
const calm = (message) => (/[a-záéíóúñ]/.test(String(message || '')) ? message : String(message || '').toLowerCase());
const plain = (text) => String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\S\n]+/g, ' ').trim();

/** «ppt de la fotosíntesis», «Cotización para imprimir», «pdf con mi lista de precios: corte 35, tinte 90…». */
function namesAFile(message) {
  const text = plain(message);
  if (tells(text)) return false; // «ya tengo el Excel armado: columna A…»
  const name = text.split(/[:\n]/)[0];
  const all = text.split(/\s+/).length;
  const said = name === text && all > LONGEST_NAME ? text.split(/[,.;]/)[0] : name;
  // «carta de renuncia voluntaria para imprimir y firmar trabajo en una panadería desde 2009…»: dictated, its data come right after.
  if (all <= LONGEST_DICTATED && /^(?!(?:el|la|los|las|mi|mis|the|my) )/.test(text) && DELIVERED_RE.test(said)) return true;
  return said.split(/\s+/).length <= LONGEST_NAME && (name !== text || all <= LONGEST_NAME + 6) && (DELIVERED_RE.test(said) || FORMAT_RE.test(said) || PRINTED_RE.test(said) || DOWNLOADED_RE.test(said));
}

// «¿Puedes crear presentaciones?» asks what can be done here; «¿puedes hacer diapositivas sobre la célula?» orders them.
const FILES_IN_GENERAL = '(?:archivos|documentos|presentaciones|diapositivas|informes|reportes|planillas|plantillas|hojas de calculo|contratos|excels?|pdfs?|words?|ppts?|pptx|docx|xlsx|power ?points?|documents|presentations|slides|spreadsheets|reports|files)';
const CAPABILITY_RE = new RegExp(`^[^a-z]*(?:(?:hola|oye|sira|y|tambien|hi|hey)\\W+)*(?:puedes?|podrias?|podras|sabes|haces|eres capaz de|se pueden?|can you|could you|are you able to|do you) (?:(?:hacer|crear|generar|elaborar|exportar|preparar|editar|make|create|generate|do|export|edit) )?${FILES_IN_GENERAL}(?:(?:,| y| o| en| de| and| or| in) ${FILES_IN_GENERAL}){0,6}[^a-z]*$`);

const CONVERTS_RE = /^(?:conv(?:ie|er)|pas[ae]|transform|export|turn)/; // «convierte el texto anterior en una presentación»: the text is where it comes from

/**
 * @param {string} message
 * @returns {boolean} true when it orders a file to be made, converted or handed over
 */
function asksForAFile(message) {
  const read = meantWords(calm(message));
  if (CAPABILITY_RE.test(plain(read))) return false;
  const { orders, questions, text } = readOrders(read);
  const given = orders.filter(({ no }) => !no)
    .map((order) => ({ ...order, own: (ON_A_TEXT_RE.test(order.verb) && order.after.length ? order.said.slice(0, -order.after.join(', ').length) : order.said).split(ITS_WORDS_RE)[0].trim() }))
    .map((order) => ({ ...order, thing: order.own.replace(/^\S+\s*(?:(?:con|como|juntos?|together) )*/, ''), makes: order.wants || MAKES_RE.test(order.verb) || /^put together\b/.test(order.own) }))
    .filter(({ verb, own, thing }) => (!TELLS_RE.test(verb) || (!TOLD_RE.test(own) && IN_A_FORMAT_RE.test(own))) && !ABOUT_THE_PROGRAM_RE.test(thing) && !TO_PASTE_RE.test(thing) && !isCodeOfAPage(own, thing));
  if (orders.length && !given.length) return false;
  if (!orders.length && questions.length) return questions.some((said) => HAS_ONE_RE.test(said));
  // «crea un SVG de una casa, directo en el chat»: a format is a file wherever it is shown.
  if (given.some(({ makes, own, object }) => IN_A_FORMAT_RE.test(own) || AS_A_FILE_RE.test(own) || (makes && (FORMAT_RE.test(object.join(' ')) || CODE_FILE_RE.test(plain(object.join(' '))))))) return true;
  if (IN_THE_CHAT_RE.test(text) || NO_FILE_RE.test(text)) return false;
  const all = withoutRefused(plain(read));
  const handedOver = PRINTED_RE.test(all) || DOWNLOADED_RE.test(all) || FORMAT_CHOSEN_RE.test(all);
  if (given.some(({ verb, makes, thing }) => PRINTS_RE.test(verb) || (makes && !(/^(?:llen|rellen|complet|fill)/.test(verb) && /^(?:(?:el|la|un|una|the|a) )*(?:formularios?|forms?)\b/.test(thing))
    && (handedOver || DELIVERED_RE.test(thing))))) return true;
  if (!orders.length) {
    if (IN_THE_CHAT_RE.test(plain(read)) || NO_FILE_RE.test(plain(read))) return false;
    if (namesAFile(read)) return true;
    if (tells(read)) return false;
  }
  const making = given.filter(({ verb, makes, thing }) => makes && (CONVERTS_RE.test(verb) || !NOT_A_DOCUMENT_RE.test(thing)));
  if (orders.length && !making.length) return false;
  const request = readDocumentRequest(making.length ? making.map(({ own }) => own).join('. ') : read);
  return request.want === 'new' || (request.want === 'change' && request.formats.length > 0);
}

const NAMED = [ // the words of each kind of file, by the name it is asked with
  ['pdf', /\bpdfs?\b/], ['xlsx', /\b(?:excel|xlsx?)\b/], ['pptx', /\b(?:power ?points?|pptx?|ppts?)\b/], ['docx', /\b(?:word|docx?)\b/],
  ['csv', /\bcsv\b/], ['svg', /\bsvg\b/], ['json', /\bjson\b/], ['txt', /\btxt\b/], ['md', /\b(?:markdown|md)\b/],
];
const KINDS = [
  ['pptx', /\b(?:presentacion(?:es)?|presentations?|diapositivas?|laminas|slides?|decks?)\b/],
  ['xlsx', /\b(?:planillas?|hojas? de calculo|spreadsheets?|presupuestos?|budget|flujos? de caja|modelos? financieros?)\b/],
  ['docx', /\b(?:actas? (?:de|del|para)|cotizaci(?:on|ones)|facturas?|invoices?|recibos?|tripticos?|dipticos?|folletos?|brochures?|leaflets?|cuadernillos?|escritos? (?:para|a|al|dirigido)|constancias?|certificados?|curriculums?|curriculos?|hojas? de vida)\b/],
  // What is filled in, signed or handed out: a contract, a form, a notice, a template.
  ['docx', /\b(?:contratos?|contracts?|formularios?|forms?|formatos? (?:de|para)|plantil+as?|templates?|check ?lists?|circular(?:es)?|oficios?|memorandos?|cartas? (?:poder|notarial|de (?:renuncia|autorizacion|compromiso|despido))|bases y condiciones|(?:hojas?|hojitas?) (?:con|de|para)|certificates?|handbook|manual(?:es)?|sop|documentos?|documents?)\b/],
  ['docx', AS_A_FILE_RE], ['docx', PRINTED_RE], ['docx', /\b(?:imprim\w+|print|laminate|firm\w+)\b/],
];

// «main.py», «el archivo .sql», «un script bash backup.sh»: what is made is that file. Not «un Word que explique main.py».
const CODE_FILE_RE = /^(?:(?:un|una|el|la|los|las|mi|a|an|the|my|me|nuev[oa]|new|archivos?|ficheros?|files?|scripts?|programas?|programs?|llamad[oa]|named|called|de|bash|python|sql|css|html) )*(?:[\w-]{0,60}(?:\.[\w-]{1,20})?\.(py|ipynb|[cm]?js|jsx|tsx?|sh|bat|ps1|sql|s?css|html?|java|kt|swift|c|cpp|cs|go|rs|rb|php|r|ya?ml|toml|ini|json|xml)\b|(py|ipynb|js|jsx|tsx?|sh|sql|css|ya?ml|xml)$)/;
const PROGRAM_RE = /^(?:(?:un|una|el|la|mi|otr[oa]|a|an|the|my|me|nuev[oa]|simple|pequen[oa]|breve) )*(?:(?:archivos?|ficheros?|files?) (?:con|with|de|of) (?:(?:un|una|el|la|a|the) )?)?(?:scripts?|programas?|programs?|funcion(?:es)?|functions?|clases?|class(?:es)?|algoritmos?|algorithms?|codigos?|code|snippets?)\b/;
const LANGUAGES = [['py', /\bpython\b/], ['ts', /\btypescript\b/], ['js', /\b(?:javascript|js|node(?:\.?js)?)\b/], ['sh', /\b(?:bash|shell)\b/], ['sql', /\bsql\b/], ['php', /\bphp\b/], ['java', /\bjava\b/], ['html', /\bhtml\b/], ['css', /\bcss\b/]];

/** «crea main.py», «una función en JS, en un archivo»: the kind of file of a program, whatever the program prints or reads. Null for any other file. */
function codeFileAsked(message) {
  const made = readOrders(meantWords(calm(message))).orders.filter(({ no, verb }) => !no && MAKES_RE.test(verb))
    .map(({ said, object }) => ({ said: plain(said), thing: plain(object.join(' ')) }));
  const file = made.map(({ thing }) => CODE_FILE_RE.exec(thing)).find(Boolean)?.slice(1).find(Boolean);
  const program = made.find(({ said }) => PROGRAM_RE.test(said.replace(/^\S+ /, '')));
  return file || (program && LANGUAGES.find(([, re]) => re.test(program.said))?.[0]) || null;
}

/** The format of the file that is asked for: the one it names, or the one its kind of document has. Null when it says neither. */
function formatAsked(message) {
  const read = meantWords(calm(message));
  const { asked } = readOrders(read);
  const words = plain(asked || read);
  const into = words.match(new RegExp(IN_A_FORMAT_RE, 'g'))?.at(-1); // «de Word a PDF»
  const named = (text) => NAMED.map(([format, re]) => [format, text.search(re)]).filter(([, at]) => at >= 0).sort((a, b) => a[1] - b[1])[0]?.[0];
  return (into && named(into)) || codeFileAsked(message) || named(words) || named(plain(read)) || KINDS.find(([, re]) => re.test(words))?.[0] || null;
}

module.exports = { asksForAFile, formatAsked, codeFileAsked };
