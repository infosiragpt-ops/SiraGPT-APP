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
// «los datos del PDF adjunto», «el resumen de este propuesta.docx», «una ppt del word que te pasé»: where it is taken from. «Un archivo de Word» is what is made.
const GIVEN = '(?:(?:adjunt|subid|cargad|anterior|attached|uploaded)\\w*|que (?:ya |te |les |me |nos ){0,2}(?:sub|adjunt|carg|pas|mand|envi|compart|di\\b|deje)\\w*|(?:that |which )?(?:i|we) (?:sent|uploaded|attached|shared|gave)\\w*)';
const TAKEN_FROM_RE = new RegExp(`\\b(?:del|(?:de|sobre|segun|desde|of|from|about) (?:el|la|los|las|un|una|este|esta|ese|esa|mi|mis|the|this|that|my|a)) (?:(?:(?!(?:en|in|as|a|al|como|para|con|y|to) )[\\w-]+ ){0,2}?(?:[\\w-]+\\.)?${FORMAT}\\b(?: ${GIVEN})?|(?:archivo|documento|informe|contrato|presentacion|planilla|file|document|report|presentation) ${GIVEN})`, 'g');
const FILE_NAME_RE = new RegExp(`(?:^|[^\\w-])[\\w-]{1,120}\\.${FORMAT}\\b`, 'g'); // one start for each word: linear
const GIVEN_FILE_RE = new RegExp(`\\b(?:est[ea]|es[ea]|mis?|this|that|my) (?:[\\w-]+\\.)?${FORMAT}\\b|\\b${FORMAT} ${GIVEN}`, 'g'); // «analiza este Word y dame un PDF»
// «basado en Excel», «lo que está en el pdf», «los datos que tengo en Word»: where it is already. «Lo quiero en PDF» is where it has to end.
const FORMATS_THERE = `(?: (?:el|la|los|las|un|una|mi|mis|este|esta|ese|esa|tu|the|a|an|this|that|my|your|archivos?|documentos?|hojas?|tablas?|files?|datos|data|de|del|of|from)){0,5} \\.?${FORMAT}\\b(?:(?: ?,| y| e| o| and| or)(?: (?:en|el|la|un|una|the|a|an|in))* ${FORMAT}\\b)*(?: ${GIVEN})?`;
const WHERE_IT_IS_RE = new RegExp('\\b(?:(?:basad[oa]s?|bas[ae]ndo(?:te|se|nos|me)?|basa(?:te|rse|rte)|basese|inspirad[oa]s?|apoyad[oa]s?|apoyandote|con base|based|inspired)(?: (?:solo|unicamente|principalmente|only|mainly))? (?:en|on|in)'
  + '|(?:a partir|en base) (?:del?|al?)|(?:que|donde|como|which|that|where)(?: (?:ya|me|te|le|nos|se|lo|la|los|las|yo|el|ella|i|we|you|he|she|is|are))* (?:esta|estan|estaba|estaban|hay|habia|tengo|tenemos|tenia|tienes?|tienen|viene|vienen|vino|aparecen?|salen?|figuran?|dicen?|mencionan?|explican?|indican?|muestran?|puse|deje|guarde|guardamos|mande|envie|subi|adjunte|hice|hicimos|escribi|arme|recibi|encontre|have|has|had|put|wrote|made|saved|sent|is|are|was)(?: (?:todo|escrito|hecho|guardad[oa]s?))? (?:en|in|on)'
  + `|(?:guardad|contenid|incluid|registrad|almacenad|recogid|mencionad|descrit|consignad|stored|contained)(?:[oa]s?)? (?:en|in|on))${FORMATS_THERE}`, 'g');
const withoutWhereItIs = (text) => text.replace(WHERE_IT_IS_RE, ' ');
const withoutSource = (text) => withoutWhereItIs(text).replace(/\bfavor de (?=un)/g, 'favor ').replace(TAKEN_FROM_RE, ' ').replace(/ {2,}/g, ' ').trim();
// «en Word», «como un archivo de Excel», «en un docuemnto word».
const IN_A_FORMAT_RE = new RegExp(`\\b(?:en|como|a|al|in|as|to|into)(?: (?:un|una|el|la|a|an|the|de|of|nuevo|new|archivos?|docu\\w+|formatos?|hojas?|planillas?|plantillas?|libros?|presentaci\\w+|ficheros?|tablas?|files?|sheets?)){0,6} \\.?${FORMAT}\\b`);
// «ponlo en un documento», «put them in a spreadsheet», «mándamelo en un archivito»: where it has to end, by the kind of file.
const PUT_IN_A_FILE_RE = new RegExp(`^(?:pon|pas[ae]|met|guard|junt|vuel[cq]|volc|conv[ei]|organi|orden|resum|traduc|desarroll|haz|hac|hag|entreg|da(?:me|r|nos)|mand|envi|escrib|redact|put|sav|export|turn|convert|compile|send|give|write|return)\\w* (?:.* )?(?:en|a|como|in|into|to|as) (?:un|una|unos|unas|a|an|some)?(?: (?:nuev[oa]|solo|clean|nice|single|simple|new))? ?(?:[\\w-]+-page )?(?:${FORMAT}|archivit[oa]s?|documentit[oa]s?|documento|presentacion|diapositivas|diapos?|hoja de calculo|planilla|spreadsheet|document|presentation|slides|slide deck|deck)\\b(?! (?:adjunt|subid|existente|anterior|que (?:ya|te|me)|attached))`);
// What is handed over as a file even when nobody says of what kind.
const DELIVERED_RE = /^(?:(?:un|una|unos|unas|el|la|los|las|mi|mis|me|nos|a|an|the|my|\d+|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|doce|quince|veinte|two|three|four|five|six|seven|eight|nine|ten|nuev[oa]s?|breve|buen[oa]?|gran|complet[oa]|profesional) )*(?:archivos?|documentos?|informes?|reportes?|tesis|tesinas?|monografias?|trabajos? (?:monografic[oa]s?|practicos?|escritos?|academicos?|de (?:investigacion|grado|titulacion))|presentacion(?:es)?|diapositivas|diapos?|filminas|laminas|hojas? de calculo|presupuestos?|modelos? financieros?|flujos? de caja|proyecci(?:on|ones) financieras?|manual(?:es)?|documentacion|planes? (?:de (?:marketing|negocios?|trabajo|tesis|accion|proyecto|mejora|contingencia|capacitacion|gestion|comunicacion)|estrategico|operativo)|contratos?|formularios? (?:de|para|imprimibles?)|formatos? (?:de|para)|(?:hojas?|hojitas?) (?:con|de|para)|circular(?:es)?|oficios?(?= (?:dirigid|para|al? ))|memorandos?|cartas? (?:poder|notarial(?:es)?|de (?:renuncia|autorizacion|compromiso|despido))|bases y condiciones|check ?lists?|listas? de (?:chequeo|cotejo|verificacion)|certificados?|constancias?|recibos?|facturas?|cotizaci(?:on|ones)|actas? (?:de|del|para)|planillas?|tripticos?|dipticos?|folletos?|cuadernillos?|escritos? (?:para|a|al|dirigido)|plantil+as?(?! (?:de|para|del) (?:un |una |mis? |el |la )?(?:correos?|e?mails?|mensajes?|whatsapp|sms|respuestas?|posts?|prompts?|comentarios?|excusas?))|curriculums?|curriculos?|hojas? de vida|invoices?|brochures?|leaflets?|files?|documents?|reports?|thesis|slides?|slide deck|deck|pitch deck|presentations?|spreadsheets?|budget|handbook|contract|one[- ]page \w+|(?:[a-z]+ ){0,4}(?:certificates?|checklists?|templates?|forms?))\b/;
// «dame el código HTML del botón»: code to paste. Words to paste somewhere: they are given in the chat.
const TO_PASTE_RE = /^(?:(?:el|un|the|a|me) )*(?:codigos?|code|snippets?) (?:html|css|json|svg)\b|^(?:html|css|json|svg) (?:code|snippet)\b|\b(?:e?mail|message|text|sms|prompt|post|comment|reply) templates?\b|\b(?:the|in|of) forms? of\b/;
const MAKES_RE = /^(?:cre[ae]|haz|hag[ao]|hacer|hacem|gener|elabor|prepar|redact|escrib|arm[ae]|disen|constru|desarroll|produ[cz]|realiz|complet|rellen|llen|da(?:me|nos|r|le)?$|de(?:me|nos)$|entreg|dev(?:ue|o)lv|export|descarg|baj[ae]|sa(?:c|qu)|regal|tra(?:em|en[om]|ig)|cons[ei]g|obten|ten(?:er)?$|mont|invent|facilit|compart|brind|proporcion|conv[ei]|pas[ae]|transform|guard|mand|envi|quiero|quisiera|necesito|deseo|requiero|ocupo|make|create|write|build|generate|prepare|draft|design|give|deliver|export|download|convert|turn|want|need)/;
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
// «… . En Word por favor.», «… . Formato: Word», «… . Lo quiero en PDF»: a sentence of its own.
const COURTESY = '(?:(?:por favor|porfa\\w*|plis|please|pls|gracias|thanks|ojala|y|eso si|todo|ah)[ ,]+)*';
const FORMAT_APART_RE = new RegExp(`(?:^|[.;!?\\n] ?)${COURTESY}(?:(?:(?:un|una|a|an|formato:?|format:?|archivo:?|documento|de) ){0,3}${FORMAT}(?: editable)?[ ,]*${COURTESY}(?:por favor|porfa\\w*|please|gracias|thanks)?(?=$|[.;!\\n])|(?:en|in|as)(?: (?:un|una|a|an|formato|format|archivo|documento|de)){0,3} ${FORMAT}\\b(?=$|[.,;!\\n]| (?:por favor|porfa|please|gracias|thanks|editable|para|to|so|asi)))|\\b(?:que (?:sea|este|quede|vaya)|(?:l[oa]s?|todo) (?:quiero|necesito|prefiero|quisiera)|formato:?|(?:entrega|manda|pasa|da)(?:me)?l[oa]s?) (?:(?:en|como|a|un|una|archivo|documento|hoja|formato|de) ){0,4}${FORMAT}\\b`);
const FORMAT_CHOSEN_RE = new RegExp(`\\b${FORMAT} (?:is (?:fine|ok(?:ay)?|good|enough|better|perfect|great)|would be|works|esta bien|estaria bien|me sirve|puede ser)\\b|\\b(?:acepta|aceptan|pide|piden|exige|exigen|accepts?|takes?) (?:un |en |a )?${FORMAT}\\b|\\b(?:prefiero|mejor|puede ser|de preferencia|preferiblemente|ideally|preferably) (?:en |in |un |a )?${FORMAT}\\b`);
// «aquí mismo», «acá nomás», «nada de archivos»: words, however much they look like a document. «Directo en el chat»
// says where a presentation is shown, and it is still one.
const IN_THE_CHAT_RE = /\b(?:aqui|aca) (?:mismo|nomas|no mas|en el chat|por el chat)\b|\bhere in (?:the|this) (?:chat|message)\b|\bsolo (?:en el chat|por aqui)\b/;
const NO_FILE_RE = /\b(?:sin|nada de|ningun|ni un|without|no) (?:(?:ningun|hacer|crear|generar|un|a|any) )?(?:archivos?|documentos?|files?|documents?|adjuntos?|descargas?)\b|\b(?:sin nada|nada) para (?:descargar|imprimir)\b/;
// «¿tienes una plantilla de factura?», «¿hay algún formato en Word?»
const HAS_ONE_RE = new RegExp(`^(?:(?:y|oye|hola|disculpa|perdon) )*(?:tienes|tendras|tiene|tendra|hay|habra|existe|do you have|is there) (?:algun[oa]?s? |un[oa]? |any |an? )?(?:\\w+ ){0,2}(?:plantillas?|formatos?|modelos?|templates?|archivos?)\\b`);
const LONGEST_NAME = 14; // words of a message that only names what it wants
const LONGEST_DICTATED = 80; // and with its data after it
// «un plan de entrenamiento», «una guía paso a paso», «una carta para mi novia»: advice and words, that are read in the chat.
const READ_IN_THE_CHAT_RE = /^(?:(?:me|nos|un|una|el|la|mi|a|an|the|my) )*(?:plan(?:es)?(?=$| (?:para|to|for) )|(?:plan(?:es)?|rutinas?|programas?) (?:de (?:entrenamiento|ejercicios?|desarrollo personal|alimentacion|comidas?|dieta|vida|ahorro|repaso|estudios? para)|para (?:bajar|adelgazar|correr|dormir|dejar))\b|guias? paso a paso\b|hojas? de ruta para (?:bajar|aprender|dejar|lograr|ser)\b|cartas? de (?:amor|disculpas?|perdon|cumpleanos)\b|love letters?\b|cartas? (?:a|para) (?:papa noel|santa|los reyes|mi (?:novi|mam|pap|espos|amig|herman|hij|abuel|ex\b))|letters? to (?:santa|my (?:mom|dad|girlfriend|boyfriend|wife|husband|friend|son|daughter|grand)))/;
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
const unopened = (text) => text.replace(/^[¿¡\s]+/, '');
const plain = (text) => String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\S\n]+/g, ' ').trim();

// ─── A message that only names the file ──────────────────────────────────

// What is looked up, done at an office or bought: «cotización del dólar», «acta de nacimiento», «plantillas ortopédicas».
const LOOKED_UP_RE = /\b(?:cotizaci(?:on|ones) (?:(?:del?|de la|de los) )?(?:dolar|euro|real|peso|yen|libra|oro|plata|cobre|petroleo|bitcoin|ethereum|cripto\w*|divisas?|monedas?|acciones|bolsa)|(?:informes?|reportes?) (?:del? |de la )?(?:estado del )?(?:clima|tiempo|trafico|transito)|(?:actas?|partidas?) de (?:nacimiento|matrimonio|defuncion|bautismo)|certificados? de (?:antecedentes|nacimiento|vacunacion|defuncion)|constancia de situacion fiscal|documentos? (?:para|de) (?:viajar|sacar|tramitar|renovar|entrar|salir|identidad)|documento nacional|(?:recibos?|facturas?) de (?:la )?(?:luz|agua|gas|telefono|internet)|hojas? de (?:coca|reclamaciones|laurel|eucalipto|parra)|cartas? (?:astral|natal)|plantillas? (?:ortopedicas?|ideal)|plan(?:illa|tilla)s? de la seleccion|presupuesto (?:participativo|publico)|(?:birth|death|marriage) certificates?|tax forms?|(?:weather|traffic) reports?|decks? for (?:my |the |a )?(?:pool|house|yard|backyard)|(?:card|pool|fire|water|wood|magic|pokemon) decks?)\b/;
// «ppt sobre qué es la fotosíntesis», «excel para saber cuánto gasto»: the question is its subject. «…cuánto cuesta», «…requisitos»: it is what is asked.
const SUBJECT_RE = /(?:\b(?:de|del|sobre|acerca de|expli(?:que|quen|ca|can|cando)|explain(?:s|ing)?|showing|teaching|diga[ns]?|muestren?|saber|ver|about|on)|:) (?:como|que|por que|cual(?:es)?|quien(?:es)?|cuant[oa]s?|cuando|donde|how|what|why|when|who|which)\b/;
const ASKS_ITS_FACTS_RE = /\b(?:como (?:l[oa]s?|se|puedo|hago|hacer|saco|(?!chofer|lider|auxiliar|taller|mujer|militar|titular|ejemplar)\w+[aei]r)\b|cuant[oa]s? |cual(?:es)? |donde (?!pued|est[eo]n|dig[ao]|vay|haya|pong|apare[zc]|conste|expli)|que (?:es|son|debe|debo|significa|me recomiendas|\w+s (?:no )?(?:debo|necesito|llevan?))\b|en que se |es (?:obligatori[oa]|lo mismo|legal|necesari[oa])\b|l[oa]s? puedo |puedo viajar|requisitos|beneficios|retencion|diferencias?|diferencian|gratis|en linea|o sin |vs\b|versus\b|what is\b|how (?:do|to)\b|replacement|difference)/;
const asksItsFacts = (text) => { const at = text.search(SUBJECT_RE); return ASKS_ITS_FACTS_RE.test(at < 0 ? text : text.slice(0, at)); };
// «word se cierra solo», «no sé usar excel», «cursos de excel»: what happens with the program, or how it is learnt.
const OF_THE_PROGRAM_RE = /\b(?:no|nunca|won't|can't|cannot|isn't|doesn't) \w|\b(?:es|son|esta|estan|sale|salio|da|dio|deja|abre|cierra|cuelga|colgo|borro|perdi|puedo|puede|pueden|suma|cambia|reconoce|funciona|pesa|encuentro|acepta|uso|odio|encanta|gusta|tengo|llevo|tomar|aprendi|dice|vencio|is|are|was|keeps|says|i'm|frozen)\b|^(?:(?:los|las|un|una|the|a) )?(?:cursos?|clases?|examen(?:es)?|tutorial(?:es)?|atajos?|formulas?|funcion(?:es)?|macros?|tablas? dinamicas?|buscar[vx]|[vx]lookup|shortcuts?|tips?|trucos?|learning|aprender|licencias?|alternativas?|diferencias?)\b/;
const STARTS_WITH_A_FORMAT_RE = new RegExp(`^(?:(?:un|una|unos|unas|el|la|mi|a|an|the|my|en|in|porfa|ahora|mejor|solo|nuev[oa]|buen[oa]?|simple|short|quick|archivo|documento|hoja|plantilla|planilla|file|document)[ ,]+)*${FORMAT}\\b`);
// «word o canva», «excel me da error», «excel shortcuts», «pdf gratis»: after its name comes what happens with it, not what it is about.
const TALKED_OF_RE = /^ (?:(?:ya )?(?:list[oa]s?|terminad[oa]s?|hech[oa]s?|entregad[oa]s?|aprobad[oa]s?|enviad[oa]s?|recibid[oa]s?|ready|finished)\b(?! (?:para|pa|to) (?:imprimir|firmar|llenar|print|sign|fill))|(?:y|e|o|u|or|and|vs|versus|no|not|ni|is|are|was|has|keeps?|says?|said|gives?|shows?|crash\w*|opens?|closes?|won't|can't|cannot|doesn't|isn't|se|me|te|le|lo|ya|nunca|siempre|esta|estan|es|son|era|sale|salen|tiene|pesa|abre|falla|dice|que (?:es|son|debe|debo|tan|me recomiendas|\w+ (?:es|son|hay|uso|conviene|me recomiendas))|donde (?:l[oa]s?|se)|gratis|gratuit[oa]s?|free|online|versiones|version|error|errores|problemas?|danad[oa]s?|corrupt[oa]s?|lent[oa]s?|pesad[oa]s?|bloquead[oa]s?|congelad[oa]s?|frozen|protegid[oa]s?|vencid[oa]s?|password|contrasena|viewer|reader|converter|editor|tips?|trucos?|atajos?|shortcuts?|formulas?|funcion(?:es)?|functions?|macros?|training|courses?|cursos?|classes|licencias?|license|download|install|help|ayuda|app|movil|mobile|mac|windows|365|20[0-2]\d|skills?|jobs?|exam|certification|tutorial(?:es)?|avanzado(?! de )|basico para|desde cero|vs\.?)(?![a-z]))/;
// What a name goes on with: its qualities, and then its subject, its data or nothing.
const THANKS = '(?:[ ,]+(?:por favor|porfa\\w*|plis|please|pls|gracias|thanks))*[^a-z0-9]*$';
const GOES_ON = "(?:$|[^a-z0-9' ]| (?:de|del|sobre|acerca|con|para|pa|en|que|donde|tipo|por|dirigid[oa]|a|al|y|about|on|for|of|with|to|from|and|like|explaining|showing|listing|comparing|describing|\\d+)\\b)";
const GOES_ON_RE = new RegExp(`^(?: [a-z][\\w'-]*){0,3}${GOES_ON}`);
// «word o pdf con una carta de renuncia»: either will do. Not «pdf o epub para leer en kindle».
const OR_ANOTHER_RE = new RegExp(`^(?:,? (?:o|u|y|e|or|and) (?:en |in )?${FORMAT})+(?= (?:de|del|sobre|con|of|about|with|on)\\b)`);
// «la presentación final para mi tesis» is still to be made. «la presentación dura veinte minutos», «el Excel suma mal» are there, and this is what they do.
const THE_ONE_THERE_RE = /(?:^|[ ,])(?:el|la|los|las|mi|mis|the|my) (?!.*\b(?:un|una|a|an) )/;
const THERE_GOES_ON_RE = new RegExp(`^(?:${THANKS}|(?: (?:\\w+(?:al|ales|iv[oa]s?|ic[oa]s?|bles?|[ai]d[oa]s?|ari[oa]s?|os[oa]s?|er[oa]s?)|nuev[oa]s?|cort[oa]s?|larg[oa]s?|breves?|simples?|completa|completo|bonit[oa]s?|clar[oa]s?|grandes?|new|short|full|simple|big|nice|clean|printable)){0,3}${GOES_ON})`);
/** The file it opens with, if that one is there already, and how it goes on. */
function openingFile(text) {
  const named = STARTS_WITH_A_FORMAT_RE.exec(text) || DELIVERED_RE.exec(text);
  return named && { there: THE_ONE_THERE_RE.test(named[0]), rest: text.slice(named[0].length).replace(OR_ANOTHER_RE, '') };
}
/** «ppt de la fotosíntesis», «carta poder simple»: it opens with the file, and goes on as a name does. */
function opensWithAFile(text) {
  const file = openingFile(text);
  return Boolean(file) && !TALKED_OF_RE.test(file.rest) && (file.there ? THERE_GOES_ON_RE : GOES_ON_RE).test(file.rest);
}
/** «la presentación dura veinte minutos». Not «la presentación tiene que hablar del agua». */
function tellsOfOneThere(text) {
  const file = openingFile(text);
  return Boolean(file?.there) && !THERE_GOES_ON_RE.test(file.rest) && !/^ (?:(?:tiene|tienen) que|deben?|deberian?|must|should|needs?|has to)\b/.test(file.rest);
}
// «Carta base.docx», «el archivo se llama ventas.xlsx»: the name of one that is there. Not «una carta en .docx».
const A_FILE_NAME_RE = /[\w)\]-]\.(?:docx?|dotx|xls[xm]?|csv|pptx?|potx|pdf|od[tsp]|rtf|txt)[^a-z0-9]*$/;
/** «un Excel», «hoja de cálculo, por favor», «documento»: a file, and nothing of what goes in it. */
const ONLY_A_FILE_RE = new RegExp(`^(?:(?:un|una|a|an|nuev[oa]|new|archivo|documento|file|hoja|de) )*(?:${FORMAT}|documento|presentacion|diapositivas|laminas|hojas? de calculo|planilla|document|presentation|slides|spreadsheet)${THANKS}`);
const onlyNamesAFile = (message) => ONLY_A_FILE_RE.test(unopened(plain(message)));
// «gantt tesis excel», «letrero en PDF», «can you also give me the pdf version». Not «este Excel viene de contabilidad».
const FORMAT_WANTED_RE = new RegExp(`\\b(?:en|in|as|como|un|una|a|an) (?:(?:formato|archivo|documento|hoja|un|una|a|an|de) ){0,3}\\.?${FORMAT}\\b|\\b${FORMAT}(?: (?:version|file|copy|document|doc|format))?(?: (?:of|for|with|about|de|del|con|sobre) |${THANKS})`);
// «un Excel que me mandaron», «con un Word que no abre»: there is one already.
const THERE_IS_ONE_RE = new RegExp(`\\b(?:${FORMAT}|archivo|documento|informe|contrato) que (?:no |ya |tengo|tenia|hice|hicimos|te (?:pas|mand|envi)|se (?:me )?(?:da|bor|cerr|abr|cuel)|(?:me|nos) (?:mand|envi|pas|dio|dieron|dej|lleg|compart|sali|sale)|esta |da |sale |pesa )`);

const THE_GIVEN_ONE_RE = new RegExp(`^(?:(?:el|la|los|las|the|me|un|una) )*(?:${FORMAT}|archivo|documento|file|document) ${GIVEN}`); // «dame el PDF que te envié»

// «me pidieron un Excel con…», «mi jefa quiere una ppt de…», «tengo que presentar un informe en Word»: who tells who needs it asks for it.
const NEEDED_RE = /\b(?:(?:me|nos|le) (?:pid(?:e|en|io|ieron)|exig(?:e|en|io|ieron)|solicit(?:a|an|o|aron)|encarg(?:a|o|aron)|dej(?:o|aron)|mand(?:o|aron)(?: a)?)|quieren?|necesitan?|pid(?:e|en|io|ieron)|teng[oa] que|tenemos que|tiene que|hay que|deb(?:o|emos|e)|(?:me|nos) toca|(?:estoy|ando|estamos) buscando|wants?|needs?|asked (?:me |us )?for|(?:is|are) asking for|(?:have|has|got) to|(?:would|'d) (?:love|like)|looking for)(?: (?:hacer|presentar|entregar|preparar|elaborar|armar|llevar|exponer|mandar|enviar|redactar|escribir|tener|turn in|hand in|submit|present|make|write|do|prepare|give|create|deliver|bring))?(?: con)? /;
const FEELS_RE = /\b(?:nervios[oa]s?|miedo|panico|asustad[oa]|estresad[oa]|ansios[oa]|preocupad[oa]|agobiad[oa]|nervous|scared|worried|stressed)\b/; // «tengo que presentar una ppt mañana y estoy nervioso»
const HAS_IT_RE = /\bya (?:l[oa]s? )?(?:teng|hic|entreg|mand|envi|sub|termin|esta)/;
function someoneNeedsAFile(text) {
  const needed = NEEDED_RE.exec(text);
  if (!needed || HAS_IT_RE.test(text) || FEELS_RE.test(text) || /[?¿]/.test(text)) return false;
  const thing = text.slice(needed.index + needed[0].length).split(/[.;\n]/)[0];
  return (opensWithAFile(thing) || IN_A_FORMAT_RE.test(thing)) && !LOOKED_UP_RE.test(thing) && !asksItsFacts(thing) && !NOT_FOR_IT_RE.test(thing);
}
const NOT_FOR_IT_RE = /^(?:(?:un|una|el|la|a|an|the) )?(?:curso|clase|examen|test|licencia|computadora|laptop|course|class|exam|license)\b/; // «necesita un curso de Excel»
// «no veo el Excel», «¿y el archivo?», «te pedí un Word», «¿y en PDF?»: the file that was to come, or the same as another file.
const AS_ANOTHER_RE = new RegExp(`^(?:(?:y|e|oye|pero|tambien)[ ,]+)*(?:si me l[oa]s? (?:das?|pasas?|mandas?|haces?|pones?|conviertes?|envias?|entregas?)|me l[oa]s? (?:das?|pasas?|mandas?|haces?|pones?|conviertes?|envias?|entregas?|puedes? \\w+)|(?:se )?puede(?: ser)?|podria ser|can (?:i|you) \\w+ (?:it|this|that)) (?:en|a|como|in|to|as) (?:(?:un|una|a|an|archivo|formato|documento|de) ){0,3}(?:${FORMAT}|archivito|archivo|documento|file)\\b`);
const IS_MISSING_RE = new RegExp(`^(?:(?:y|pero|oye|hola|no)[ ,]+)*(?:(?:no (?:veo|encuentro|aparece|me (?:llego|salio|diste|enviaste|mandaste))|falt(?:a|o)|donde (?:esta|quedo)) )?(?:(?:el|la|mi) )(?:${FORMAT}|archivo|documento)[^a-z0-9]*$|^(?:no[, ]+)?te (?:pedi|dije|habia pedido) (?:que )?(?:en |un |una |el )?${FORMAT}\\b|^(?:(?:y|o|ahora|mejor|tambien)[ ,]+)*(?:se puede |puede ser )?(?:en|como|a) (?:un )?${FORMAT}(?: tambien| porfa\\w*| por favor)?[^a-z0-9]*$|\\b(?:l[oa]s?) (?:puedo|podria|podemos) (?:tener|recibir|descargar|obtener|ver) (?:en|como) (?:un )?${FORMAT}\\b`);

/** «ppt de la fotosíntesis», «Cotización para imprimir», «pdf con mi lista de precios: corte 35, tinte 90…». */
function namesAFile(message) {
  const text = unopened(plain(message));
  if (IS_MISSING_RE.test(text) || AS_ANOTHER_RE.test(text) || someoneNeedsAFile(text)) return true;
  if (tells(text) || A_FILE_NAME_RE.test(text)) return false; // «ya tengo el Excel armado: columna A…»
  const name = text.split(/[:\n]/)[0];
  const all = text.split(/\s+/).length;
  const said = name === text && all > LONGEST_NAME ? text.split(/[,.;]/)[0] : name;
  if (FORMAT_CHOSEN_RE.test(said)) return true;
  if (LOOKED_UP_RE.test(said) || asksItsFacts(text)) return false;
  // «carta de renuncia voluntaria para imprimir y firmar trabajo en una panadería desde 2009…»: dictated, its data come right after.
  if (all <= LONGEST_DICTATED && /^(?!(?:el|la|los|las|mi|mis|the|my) )/.test(text) && DELIVERED_RE.test(said) && opensWithAFile(said)) return true;
  if (said.split(/\s+/).length > LONGEST_NAME || (name === text && all > LONGEST_NAME + 6)) return false;
  if (opensWithAFile(said) || PRINTED_RE.test(said) || DOWNLOADED_RE.test(said)) return true;
  return FORMAT_WANTED_RE.test(said) && !HAS_IT_RE.test(said) && !STARTS_WITH_A_FORMAT_RE.test(said) && !OF_THE_PROGRAM_RE.test(said);
}

// «another word for happy», «a 500 word essay», «to excel in my interview», «to form an LLC»: in English they are also other words.
const SPANISH_RE = /[áéíóúñ¿¡]|\b(?:un|una|unos|unas|el|la|los|las|de|del|que|con|para|por|mi|mis|en|y|es|esto|eso|lo)\b/i;
const ENGLISH_RE = /\b(?:the|an|another|for|is|are|my|your|his|her|what|how|with|of|and|want|need|write|give|make|it|this|that|about|please|i|i'm|to|in|on)\b/i;
function inEnglish(message) {
  if (SPANISH_RE.test(String(message || '')) || !ENGLISH_RE.test(String(message || ''))) return message;
  return String(message || '')
    .replace(/\b((?:in|to|as|into|from|using|microsoft|ms) )?words?\b(?! (?:docs?|documents?|files?|format|guides?|manuals?|reports?|templates?|versions?)\b)/gi, (whole, before) => (before ? whole : 'term'))
    .replace(/\b(?:want|wants|need|needs|how|learn|able|trying|helps?) to excel\b|\b(?:me|you|him|her|us|them) excel\b/gi, 'do well').replace(/\bto form an?\b/gi, 'to found a');
}

// «¿Puedes crear presentaciones?» asks what can be done here; «¿puedes hacer diapositivas sobre la célula?» orders them.
const FILES_IN_GENERAL = '(?:archivos|documentos|presentaciones|diapositivas|informes|reportes|planillas|plantillas|hojas de calculo|contratos|excels?|pdfs?|words?|ppts?|pptx|docx|xlsx|power ?points?|documents|presentations|slides|spreadsheets|reports|files)';
const CAPABILITY_RE = new RegExp(`^[^a-z]*(?:(?:hola|oye|sira|y|tambien|hi|hey)\\W+)*(?:puedes?|podrias?|podras|sabes|haces|eres capaz de|se pueden?|can you|could you|are you able to|do you) (?:(?:hacer|crear|generar|elaborar|exportar|preparar|editar|make|create|generate|do|export|edit) )?${FILES_IN_GENERAL}(?:(?:,| y| o| en| de| and| or| in) ${FILES_IN_GENERAL}){0,6}[^a-z]*$`);

// «déjame listo un Excel», «hacerme el favor de un Excel», «sube un PDF con el reglamento».
const MADE_READY_RE = new RegExp(`^(?:put together|dej\\w+ (?:ya )?list[oa]s?|hac\\w+ el favor de|sub[ae](?:me|nos)? (?:un|una) ${FORMAT} (?:con|de|sobre))\\b`);
const KIND_OF_FILE_RE = /\b(?:presentacion|diapositivas|diapos?|filminas|slides?|deck|presentation|planilla|hoja de calculo|spreadsheet)\b/;
/** What a message opens with, before its first stop, when it is the name of a file with something of its own. */
function opensWithNamed(words) {
  const opening = words.split(/[,.;:\n?!¿]/)[0].trim();
  return opening.split(' ').length > 1 && (FORMAT_RE.test(opening) || KIND_OF_FILE_RE.test(opening)) && opensWithAFile(opening)
    && !tells(words) && !LOOKED_UP_RE.test(opening) && !asksItsFacts(words) && !OF_THE_PROGRAM_RE.test(opening);
}

// «no puedo hacer mi informe en Word, házmelo tú sobre el dengue»: the one just told. Not «tengo el informe en Word, hazlo más corto».
const DO_IT_RE = /\b(?:haz|hace)(?:me|nos)?l[oa]s?\b(?! (?:mas|menos|bien|rapido|otra vez|de nuevo)\b)( (?:tu|vos|usted|por mi|sobre|acerca de|del?|con|about)\b)?/;
// «odio Excel pero necesito uno con mis gastos»; not «dame uno de sus párrafos».
const ONE_OF_THEM_RE = /\b(?:haz|hace|hag|cre|gener|arm|da|necesit|quier|prepar)\w*(?: (?:tu|vos|usted|me))? un[oa] (?:(?:con|sobre|para|que|donde|del)\b|de (?!(?:l[oa]s|sus|mis|es[oa]s|est[oa]s|ell[oa]s)\b))/;
const THE_FILE_HAS_TO_RE = new RegExp(`^(?:el|la|un|una) ${FORMAT} (?:tiene que|debe|deberia|lleva)\\b`); // «el Excel tiene que sumar los gastos, hazlo»
const THEY_HAVE_IT_RE = /\b(?:teng[oa]|tenia|adjunt\w*|ya (?:l[oa]s? )?(?:hice|escribi|termine)|te l[oa]s? (?:pas|mand|envi)\w*)\b/;
function leavesItToYou(words) {
  if (THEY_HAVE_IT_RE.test(words.replace(/\bno tengo\b/g, ' '))) return false;
  const named = (text) => FORMAT_RE.test(text) || KIND_OF_FILE_RE.test(text);
  const left = DO_IT_RE.exec(words);
  if (left) return IN_A_FORMAT_RE.test(words) || THE_FILE_HAS_TO_RE.test(words) || (Boolean(left[1]) && named(words));
  const one = ONE_OF_THEM_RE.exec(words);
  return Boolean(one) && named(words.slice(0, one.index));
}

/** «la novena a san Judas en PDF con letra bien grande…»: a thing in a format, said without any order. */
function describesAFile(words) {
  const opening = words.split(/[,.;:\n]/)[0].split(' ').slice(0, LONGEST_NAME).join(' ');
  return IN_A_FORMAT_RE.test(opening) && !STARTS_WITH_A_FORMAT_RE.test(opening) && !OF_THE_PROGRAM_RE.test(opening);
}

// «una app que exporte a PDF», «un juego en HTML»: the format is of what the program does or is written in.
// Not «un sistema de inventario en Excel» nor «un programa para la graduación en Word».
const SOFTWARE_RE = /^(?:(?:un|una|el|la|mi|otr[oa]|nuev[oa]|a|an|the|my|me|simple|pequen[oa]|small) )*(?:(apps?|aplicacion(?:es)?|web ?apps?|(?:sistema|pagina|sitio|aplicacion) web|webs?|websites?|landing|chat ?bots?|bots?|scripts?|macros?|plugins?|apis?|juegos?|games?|software|codigo|code)|programas?|programs?|sistemas?|herramientas?|tools?|funcion(?:es)?)\b/;
const DEVELOPS_RE = /^(?:desarroll|program|implement|codific|build|develop|code)/;
const WHAT_IT_DOES_RE = / (?:que|q|donde|which|that|where) | (?:para|to) [a-z]{2,20}(?:ar|er|ir)(?:l[oa]s?)? | to [a-z]/;
const WHAT_IT_HAS_RE = / (?:que|q|donde|con|para|which|that|where|with|to|for) | (?:en|in) (?:html|python|javascript|js|java|php|react)\b/;
// «… y un manual en Word»: that one is for the person, and not «una app que genere un PDF y un Excel».
// In Spanish «a» is no article: «un botón para exportar a PDF y a Word».
const A_DOCUMENT = '(?:manual|informe|reporte|documento|guia|presentacion|folleto|propuesta|word|pdf|excel|pptx?|power ?point|report|guide|document|presentation|brochure|spreadsheet|(?:pdf|word) \\w+)\\b';
const [UN_DOCUMENTO, AN_ENGLISH_ONE] = ['un|una|el|la|su', 'a|an|the'].map((articles) => `(?:${articles}) ${A_DOCUMENT}`);
const WRITES_ONE_RE = /\b(?:word|docx|pdfs?|excel|xlsx|pptx?|power ?point|csv|informes?|reportes?|documentos?|reports?|documents?)\b/;
const AND_A_DOCUMENT_RE = new RegExp(`(?:(?:,| y)(?: (?:tambien|ademas))? ${UN_DOCUMENTO}| and(?: also)? ${AN_ENGLISH_ONE}).{0,200}$`);
function withoutWhatItDoes(own, thing, verb = '') {
  const software = SOFTWARE_RE.exec(thing);
  const at = software ? own.search(software[1] || DEVELOPS_RE.test(verb) ? WHAT_IT_HAS_RE : WHAT_IT_DOES_RE) : -1;
  if (at < 0) return own;
  const apart = AND_A_DOCUMENT_RE.exec(own.slice(at));
  return `${own.slice(0, at)}${apart && !WRITES_ONE_RE.test(own.slice(at, at + apart.index)) ? apart[0] : ''}`;
}
const BESIDE_RE = new RegExp(`(?:^|[.,;] ?| y | e )(?:(?:tambien|ademas) )?(?:(?:haz|has|hac|hag|cre|gener|dam|da|prepar|escrib|redact|quier|necesit)\\w* (?:(?:me|tambien) )?)?${UN_DOCUMENTO}`
  + `|(?: and (?:also )?|(?:^|[.,;] ?| and )(?:also )?(?:make|create|prepare|give|write|need|want) (?:me |also )?)${AN_ENGLISH_ONE}`);

const CONVERTS_RE = /^(?:conv(?:ie|er)|pas[ae]|transform|export|turn)/; // «convierte el texto anterior en una presentación»: the text is where it comes from

/**
 * @param {string} message
 * @returns {boolean} true when it orders a file to be made, converted or handed over
 */
function asksForAFile(message) {
  const read = inEnglish(meantWords(calm(message)));
  if (CAPABILITY_RE.test(plain(read))) return false;
  const { orders, questions, text } = readOrders(read);
  const given = orders.filter(({ no }) => !no)
    .map((order) => ({ ...order, own: (ON_A_TEXT_RE.test(order.verb) && order.after.length ? order.said.slice(0, -order.after.join(', ').length) : order.said).split(ITS_WORDS_RE)[0].trim() }))
    .map((order) => ({ ...order, own: withoutRefused(withoutSource(order.own)).replace(/ {2,}/g, ' ').trim() }))
    .map((order) => ({ ...order, thing: order.own.replace(/^\S+\s*(?:(?:con|como|juntos?|together|list[oa]s?|el favor de|(?:tu|vos|usted)(?= (?:el|la|los|las|un|una|unos|unas|mis?) )) )*/, '') }))
    .map((order) => ({ ...order, all: order.own, own: withoutWhatItDoes(order.own, order.thing, order.verb), thing: withoutWhatItDoes(order.thing, order.thing, order.verb) }))
    .map((order) => ({ ...order, makes: (order.wants || MAKES_RE.test(order.verb) || MADE_READY_RE.test(order.own)) && !THERE_IS_ONE_RE.test(order.own) && !THE_GIVEN_ONE_RE.test(order.thing) }))
    .filter(({ verb, own, thing }) => (!TELLS_RE.test(verb) || (!TOLD_RE.test(own) && IN_A_FORMAT_RE.test(own))) && !ABOUT_THE_PROGRAM_RE.test(thing) && !TO_PASTE_RE.test(thing) && !isCodeOfAPage(own, thing)
      && (IN_A_FORMAT_RE.test(own) || !(LOOKED_UP_RE.test(thing) || READ_IN_THE_CHAT_RE.test(thing))));
  if (orders.length && !given.length) return false;
  const words = unopened(plain(read));
  const named = orders.length ? words : withoutWhatItDoes(words, words);
  if (named !== words && !IN_A_FORMAT_RE.test(named)) return false;
  if (!orders.length && questions.length) {
    if (questions.some((said) => HAS_ONE_RE.test(unopened(said))) || IS_MISSING_RE.test(words) || AS_ANOTHER_RE.test(words)) return true;
    // «ppt sobre qué es la fotosíntesis»: the file is named, and the question is in it.
    return !/[?¿]/.test(String(read)) && (opensWithAFile(words) || IN_A_FORMAT_RE.test(words.slice(0, Math.max(0, words.search(SUBJECT_RE))))) && !LOOKED_UP_RE.test(words) && !asksItsFacts(words);
  }
  // «ppt de la célula, ponle imágenes», «excel con macro? no, simple»: named first, and told more after.
  if (orders.length && opensWithNamed(words)) return true;
  if (leavesItToYou(words)) return true;
  // «crea un SVG de una casa, directo en el chat»: a format is a file wherever it is shown.
  if (given.some(({ makes, own, thing, object }) => IN_A_FORMAT_RE.test(own) || AS_A_FILE_RE.test(own) || PUT_IN_A_FILE_RE.test(own) || (makes && (FORMAT_RE.test(object.join(' ')) || STARTS_WITH_A_FORMAT_RE.test(thing) || CODE_FILE_RE.test(plain(object.join(' '))))))) return true;
  if (IN_THE_CHAT_RE.test(text) || NO_FILE_RE.test(text)) return false;
  // «una web con un botón para descargar el catálogo»: who uses it downloads it.
  const all = given.length && given.every(({ all: said, own }) => said !== own) ? given.map(({ own }) => own).join('. ')
    : withoutRefused(withoutSource(plain(read)).replace(FILE_NAME_RE, ' '));
  const handedOver = PRINTED_RE.test(all) || DOWNLOADED_RE.test(all) || FORMAT_CHOSEN_RE.test(all) || FORMAT_APART_RE.test(all);
  if (given.some(({ verb, makes, thing }) => PRINTS_RE.test(verb) || (makes && !(/^(?:llen|rellen|complet|fill)/.test(verb) && /^(?:(?:el|la|un|una|the|a) )*(?:formularios?|forms?)\b/.test(thing))
    && (handedOver || DELIVERED_RE.test(thing))))) return true;
  if (!orders.length) {
    if (IN_THE_CHAT_RE.test(words) || NO_FILE_RE.test(words)) return false;
    if (namesAFile(read)) return true;
    if (tells(read) || LOOKED_UP_RE.test(words) || asksItsFacts(words) || tellsOfOneThere(words)) return false;
    // «calendario de posts de enero en CSV para subirlo, 3 por semana…» describes the file; any other format is what is spoken of.
    if (FORMAT_RE.test(words)) return describesAFile(words);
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
  ['pptx', /\b(?:presentacion(?:es)?|presentations?|diapositivas?|diapos?|filminas|laminas|slides?|decks?)\b/],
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
  const read = inEnglish(meantWords(calm(message)));
  const { asked, orders } = readOrders(read);
  const [words, whole] = [asked || read, read].map((text) => withoutWhereItIs(plain(text).replace(THAN_ANOTHER_RE, '')));
  const into = words.match(new RegExp(IN_A_FORMAT_RE, 'g'))?.at(-1); // «de Word a PDF»
  const named = (text) => NAMED.map(([format, re]) => [format, text.search(re)]).filter(([, at]) => at >= 0).sort((a, b) => a[1] - b[1])[0]?.[0];
  const kind = (text) => KINDS.find(([, re]) => re.test(text))?.[0];
  const own = withoutRefused(withoutSource(words).replace(GIVEN_FILE_RE, ' '));
  return (into && named(into)) || codeFileAsked(message) || named(own) || kind(own) || named(words) || named(whole) || kind(words) || (!orders.length && kind(whole)) || null;
}
const THAN_ANOTHER_RE = new RegExp(` (?:que|y no|instead of|rather than|than) (?:en |un |una |in |as |a )?${FORMAT}\\b`, 'g'); // «mejor en Word que en PDF»

// «en Word y en PDF», «un Word, un Excel y una presentación»: each of them.
const KINDS_LISTED = [['docx', 'word|docx'], ['pdf', 'pdf'], ['xlsx', 'excel|xlsx'], ['pptx', 'pptx?|power ?point'], ['csv', 'csv']];
const ONE_KIND = `(?:(?:documento|archivo|hoja|presentacion|formato) (?:de )?|(?=presentacion))?(?:${KINDS_LISTED.map(([, words]) => words).join('|')}|presentacion)`;
const LISTED_RE = new RegExp(`\\b(?:en|a|como|un|una|formatos?|in|as|to|into|an?|both|make|dame|hazme) ${ONE_KIND}(?: ?(?:,|y|e|and|\\+|&|mas|tambien) ?(?:(?:otro|otra|en|a|un|una|el|la|mismo|tambien|an|the|in|as) ){0,3}${ONE_KIND}){1,4}\\b`);

// «un Word que explique la diferencia entre un PDF y un Excel»: the formats it is about, not the ones to deliver.
const ABOUT_THE_LIST_RE = /\b(?:entre|sobre|acerca de|respecto a|versus|vs|explicando|que expli(?:que|quen|ca|can)|comparando|que compar[ae]n?|between|about|on|explaining|comparing|that (?:explains?|compares?))(?: (?:que es|what is))? $/;
// «convierte un PDF y un Word a Excel»: what is converted.
const CONVERTS_THE_LIST_RE = /(?:^|[ ¿¡(])(?:convi?[ei]r\w*|transform\w*|pas(?:a|ar|e|es|ame|arme)|convert|turn) $/;
const INTO_ANOTHER_RE = /^[^.;:!?\n]{0,60}? (?:a|en|to|into) /;
// «… con este texto: "Necesito un Excel y un PDF"»: its words, not the request.
const QUOTED_RE = /"[^"]*"|«[^»]*»|“[^”]*”/g;

/** The formats of a request that lists several, or none: a file of each one is asked for. */
function formatsAsked(message) {
  const said = withoutRefused(withoutWhereItIs(plain(message).replace(QUOTED_RE, ' ')));
  const list = [...said.matchAll(new RegExp(LISTED_RE, 'g'))].find(({ 0: found, index }) => {
    const before = said.slice(Math.max(0, index - 40), index);
    return !ABOUT_THE_LIST_RE.test(before) && !(CONVERTS_THE_LIST_RE.test(before) && INTO_ANOTHER_RE.test(said.slice(index + found.length, index + found.length + 80)));
  })?.[0];
  if (!list || !asksForAFile(message)) return [];
  const formats = KINDS_LISTED.filter(([format, words]) => new RegExp(`\\b(?:${words}${format === 'pptx' ? '|presentacion' : ''})\\b`).test(list)).map(([format]) => format);
  return formats.length > 1 ? formats : [];
}

/** The formats of the documents asked for besides a program: «crea una app de notas y un manual en Word». */
function documentsBeside(message) {
  const words = plain(inEnglish(meantWords(calm(message))));
  const at = words.search(BESIDE_RE);
  if (at < 0) return [];
  const [program, rest] = [words.slice(0, at), words.slice(at).replace(/^[ .,;]+(?:(?:y|e|and) )?/, '')];
  // «hazme una app de tareas y un PDF con las instrucciones»; not «… que genere un PDF y un Word».
  const isApart = () => MAKES_RE.test(unopened(program)) && !WRITES_ONE_RE.test(program.slice(program.search(WHAT_IT_HAS_RE))) && asksForAFile(rest);
  if (!asksForAFile(message) && !isApart()) return [];
  const [several, own] = [formatsAsked(rest), formatAsked(rest)];
  return (several.length ? several : [own]).filter((format) => ['docx', 'xlsx', 'pptx', 'pdf'].includes(format));
}

/** «el word no me deja guardar», «me sale #DIV/0! en excel», «excel shortcuts»: the program is talked of, and no file is asked for. */
const onlyTalksOfTheProgram = (message) => !asksForAFile(message) && !readOrders(message).orders.some(({ no }) => !no)
  && (OF_THE_PROGRAM_RE.test(plain(message)) || STARTS_WITH_A_FORMAT_RE.test(plain(message)));

module.exports = { asksForAFile, formatAsked, formatsAsked, documentsBeside, codeFileAsked, onlyTalksOfTheProgram, onlyNamesAFile, withoutWhereItIs };
