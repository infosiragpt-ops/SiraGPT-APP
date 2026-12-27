'use strict';

/**
 * What a message orders, and about what.
 *
 * The words of an order are also in what the person tells, quotes or brings as
 * material: «Prueba de análisis» is a title, «acta firmada» a source, «la
 * función del peso» is mathematics. An order is a verb that opens its sentence,
 * or that follows «quiero que», «puedes» or another order, with the words it
 * governs. The rest of the message is what the order is about.
 *
 * Pure, bounded and without lookbehind: the page reads it too.
 */

const { splitPastedCode } = require('./pasted-code');
const { withoutRefused } = require('./request-negation');

const LONGEST = 12_000; // of a longer message, its beginning and its end
const setOf = (words) => new Set(words.split(/\s+/));

// «hacé», «poné», «decí» without their accent are other words; «asme un exel», «q», «nesesito» are how they get typed.
const TYPED = [
  [/(^|[\s¿¡(,.;:«"])hac[eé](?=\s)/g, '$1haz', /hacé/], [/(^|[\s¿¡(,.;:«"])pon[eé](?=\s)/g, '$1pon', /poné/], [/(^|[\s¿¡(,.;:«"])dec[ií](?=\s)/g, '$1di', /decí/],
  [/(^|\s)(?:h?as|h?az|hac)me(?=\s)/g, '$1hazme', null, /hazme/], [/(^|\s)(?:h?as|az)(l[aoe]s?)(?=\s)/g, '$1haz$2'], [/(^|\s)(?:k|q)(?=\s)/g, '$1que'], [/(^|[\s¿])(?:xq|xk|pq|porq)(?=[\s,])/g, '$1por que'],
  [/(^|\s)(me|nos|que) (?:ases|aces|azes)(?=\s)/g, '$1$2 haces'], [/(^|\s)(me|nos|que) agas(?=\s)/g, '$1$2 hagas'],
  [/(^|\s)(?:n[ei][csz]e[csz]it(o|amos))(?=\s)/g, '$1necesit$2'], [/(^|\s)(?:ki|qi|kui)ero(?=\s)/g, '$1quiero'], [/(^|\s)(?:can|could) (?:u|yo)(?=\s)/g, '$1can you'], [/(^|\s)(?:pls|plz|plis)(?=[\s.,!?]|$)/g, '$1please'],
  [/(podr[ií]as?|puedes?)(?: usted)? ser tan (?:amable|gentil|buen[oa]) de(?=\s)/g, '$1', / ser tan /],
];
const plain = (text) => {
  let read = String(text || '').toLowerCase().normalize('NFC');
  for (const [pattern, word, only] of TYPED) if (!only || only.test(read)) read = read.replace(pattern, word);
  return read.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
};

// ─── Verbs ───────────────────────────────────────────────────────────────

const CLITICS = '(?:me|nos|te|se|lo|la|los|las|le|les)';
// Stems of -ar verbs: analiza, analice, analicen, analices, analizar, analicemos.
const AR = 'ayud naveg analiz calcul determin demuestr demostr estim evalu consider verific comprob comprueb revis valid contrast compar clasific orden organiz agrup cont cuent enumer list mencion indic señal identific separ dibuj grafic visualiz plote diagram esquematiz mapp traz diseñ maquet program codific implement refactoriz depur compil teste prob prueb ejecut instal configur conect despleg desplieg migr arranc dockeriz publiqu public clon desarroll elabor prepar arm mont redact report edit modific cambi reemplaz arregl repar ajust actualiz agreg incorpor insert quit elimin borr orden reorden renombr acort alarg extend mejor reformul parafrase coloc destac resalt subray numer formate complet rellen rellen llen compil empaquet export import descarg carg guard envi mand entreg present muestr mostr explic aclar enseñ ilustr detall desarroll profundiz ampli resalt coment critic argument justific fundament razon interpret valor recomend plante formul planific program calendariz agend record simul model resuel deriv integr simplific factoriz optimiz minimiz maximiz normaliz estandariz tabul estratific pondera ponder suma sum rest multiplic convolucion interpol extrapol proyect pronostic concret termin finaliz cierr cerr empiez comienz comenz empez inici us utiliz emple aplic adapt trat trabaj bas investig busc averigu consult encontr encuentr explor rastre recopil recolect document cit referenci anot apunt marc etiquet nombr llam pas copi peg recort junt fusion combin mezcl separ dej conserv respet evit limit restring adjunt sub trascrib grab locut narr cant toc anim render escal gir rot coloc pint colore ilumin sombre difumin enfoc desenfoc restaur vectoriz imprim firm sell llev trae tom imagin supong sup pregunt contest respond habl convers convers jug entren practic estudi repas memoriz corrobor confirm asegur garantiz monitore vigil control audit prioriz program coordin gestion administr invent propon gener hall sintetiz contextualiz personaliz automatiz limpi aument baj alinea centr subtitul dobl recre duplic registr relacion asoci vincul enlaz perfeccion recuerd record olvid ignor sac avis notific piens pens reflexion opin juzg examin inspeccion diagnostic despej localiz ubic cuestion refut contraargument desglos dramatiz escane cotiz cuantific reflej anul descart acept rechaz aprob desaprob reescal recolore clasific puntu calific corrob ensambl orquest despach negoci redonde levant matricul afili desafili reagend reprogram posterg aplaz encarg deposit retir recarg abon postul chequ continu autoriz autentic logue ingres reconect desconect deleg checkout fork merge pushe commite tramit renov renuev cancel reserv pag compr entr contact activ desactiv reclam solicit contrat reenvi apag bloque desbloque paus reanud despiert prest regal cobr factur presupuest recomiend aprueb nieg desinstal sincroniz transform volte agrand achic film especific ejemplific improvis entrevist tach cort troce visit arrastr seleccion prototip estructur actu'.split(/\s+/);
// Stems of -er / -ir verbs: resume, resuma, resuman, resumas, resumir.
const ER = 'resum describ escrib transcrib suscrib defin divid compart añad abr cubr descubr discut debat permit admit omit emit transmit remit decid asist insist consist exist viv sub part reparte repart un reun imprim suprim comprim exprim interrump corromp romp respond lee le cre pose prove com beb aprend comprend emprend vend entiend entend atend atiend extend extiend prend met promet compromet somet recorr corr ocurr escog recog cog proteg eleg dirig exig corrig asum reproduc descompon imprim adquir cumpl venc mantien acced enciend encend defiend defend oscurec rele inscrib desuscrib adquier transfier transfer met'.split(/\s+/);
// Written whole: the irregular ones, and the forms said to «usted».
const WHOLE = `haz haga hagan hagas hacer hagamos hace pon ponga pongan pongas poner di diga digan digas decir da dame danos den des dar demos
 ve vea vean veas ver ten tenga tengan tengas tener manten mantenga mantener obten obtenga obtengan obtener conten contenga detente detener
 se sea ir vaya vayas venga ven venir propon proponga propongan propongas proponer supon supon suponga supongan suponer componga compon componer dispon expon exponga exponer
 convierte convierta conviertan conviertas convertir traduce traduzca traduzcan traduzcas traducir produce produzca produzcan produzcas producir reduce reduzca reducir introduce introduzca introducir deduce deduzca deducir conduce
 construye construya construyan construyas construir incluye incluya incluyan incluyas incluir excluye excluya excluir sustituye sustituya sustituir concluye concluya concluir distribuye distribuya distribuir contribuye atribuye atribuya atribuir reconstruye reconstruir
 sugiere sugiera sugerir infiere infiera infieras inferir prefiere elige elija elijan elegir corrige corrija corrijan corrijas corregir sigue siga sigas seguir prosigue consigue consiga conseguir distingue distinga distingan distinguir extingue
 resuelve resuelva resuelvan resuelvas resolver devuelve devuelva devolver vuelve vuelva mueve mueva mover envuelve
 extrae extraiga extraigan extraigas extraer trae traiga traer contrae lee lea lean leas leer cree crea creame crear creen crees creemos crealo creala
 establece establezca establecer reconoce reconozca reconocer ofrece ofrezca ofrecer agradece reescribe reescriba reescribir
 mide mida medir pide pida pedir repite repita repetir despide mezcla traza traducelo anade anada anadan anadas anadir reune reuna reunir predice prediga predecir
 escreva escrever rode roda rodar executa executar teste testa testar
 cita citame lista listame explica explicame ensename ayudame ayuda ayudanos muestrame enseñame cuenta cuentame dime dinos hazme haznos hazlo hazla ponme ponle ponlo ponla
 analyze analyse compute calculate determine find prove show explain describe compare build create generate make give tell write summarize summarise translate convert search look check verify review fix change add remove delete replace update edit improve rewrite draft design draw plot list name identify separate propose suggest recommend evaluate assess argue conclude finish end start begin use consider assume suppose answer reply return deliver prepare produce develop implement program code debug test refactor optimize optimise run install clone open close read extract transcribe export import classify group sort order count estimate simulate solve derive integrate simplify plan organize organise outline respond help include keep put set turn take send schedule remind deploy publish execute investigate research inspect continue rename move insert fill complete highlight format sign log connect authorize link checkout fork submit buy pay renew cancel apply subscribe unsubscribe enroll enrol visit browse navigate go upload download refund book call email contact register enter print claim`;

const ENGLISH = new Set([...WHOLE.split('\n').at(-1).trim().split(/\s+/), 'want', 'need', 'like']); // the last line
const usted = (stem) => (/z$/.test(stem) ? `${stem.slice(0, -1)}c` : /c$/.test(stem) ? `${stem.slice(0, -1)}qu` : /g$/.test(stem) ? `${stem}u` : stem);
const VERBS = new Set(plain(WHOLE).split(/\s+/).filter(Boolean));
const DONE = new Set(); // «entregué», «mandé», read without their accent
for (const said of AR) {
  const stem = plain(said);
  DONE.add(`${usted(stem)}e`);
  for (const end of ['a', 'ar', 'emos']) VERBS.add(end === 'emos' ? `${usted(stem)}emos` : `${stem}${end}`);
  for (const end of ['e', 'en', 'es']) VERBS.add(`${usted(stem)}${end}`);
}
for (const said of ER) {
  const stem = plain(said);
  for (const end of ['e', 'er', 'ir', 'a', 'an', 'as']) VERBS.add(`${stem}${end}`);
}
// The same letters as another word: never read as an order, unless «quiero que me…» comes before.
const ALSO_WORDS = new Set(['una', 'uno', 'unas', 'partes', 'parte', 'informe', 'informes', 'reporte', 'reportes', 'vive', 'viva', 'corre', 'ocurre', 'existe', 'exista', 'consiste', 'come', 'coma', 'comas', 'sube', 'cante', 'cantes', 'marcas', 'marque', 'modele', 'sume', 'reste', 'cargue', 'nombre', 'nombres', 'nombra', 'llame', 'llama', 'pase', 'pases', 'use', 'base', 'bases', 'basa', 'trate', 'trata', 'traten', 'deje', 'dejes', 'toque', 'toques', 'cree', 'creen', 'junte', 'corte', 'cortes', 'control', 'controles', 'controle', 'sea', 'se', 'ir', 've', 'de', 'des', 'den', 'da', 'crear_', 'hace', 'vea', 'sobre', 'meta', 'metas']);
const WITH_PRONOUN = new Set(VERBS); // «páseme», «déjame», «súbelo»: with its pronoun it is no other word
for (const word of ALSO_WORDS) VERBS.delete(word);
VERBS.add('use');

// Also the name of a thing: «Prueba de…», «Lista de…», «Consulta:», «Review of…».
const ALSO_NOUNS = setOf('recarga visit call claim print contact email pausa factura visita entrevista estructura corta paga presupueste prueba lista programa nota suma resta cuenta compra marca firma forma toma muestra cita copia guia junta grafica consulta pregunta critica practica entrega descarga carga reserva busca orden ordenes cambio envia recopila traza sella firma valora estudio test review report plan list name order design program code answer count end start use build draft check search update change set turn take look help sign log link fork');
const NOUN_FOLLOWED = setOf('de del of final finales parcial general sql for');
// «book a table», «call the bank», «enter my data»; not «book report on Hamlet», «call center script».
const NEEDS_A_THING = setOf('book call email contact register enter print claim visit');
const INFINITIVE = new RegExp(`^(?:[a-z]{2,}(?:ar|er|ir)|ver|dar|ir)${CLITICS}{0,2}$`);
const NOT_INFINITIVE = setOf('chofer lider auxiliar weather mother father brother sister dinner summer winter soccer flyer poster newsletter winner leader teacher manager customer career cancer danger river silver copper butter calendar seminar dollar guitar lugar hogar mujer ayer bar par familiar similar escolar taller militar popular particular regular singular celular nuclear solar lunar mar pesar azar altar collar dolar ejemplar pilar titular vulgar muscular circular vascular cualquier alquiler poder placer deber saber ser haber caracter super after over under per number paper water other never ever either whether however order power computer user server center letter chapter layer buffer filter parameter character master javier xavier esther ester oscar omar cesar edgar walter alexander jennifer vladimir roger elmer peter pilar aguilar salazar escobar bolivar villar miller wagner heber abner esquer');

// «haceme», «ponémela», «escribime»: with its pronoun, the «vos» form is no other word.
const VOSEO = new Set(['hace', 'pone', 'deci', 'veni', 'traduci', 'corregi', 'construi', 'converti', 'repeti', 'elegi', 'segui', 'agrega', ...ER.map((stem) => `${plain(stem)}i`)]);
const ONE_PRONOUN = new RegExp(`${CLITICS}$`);
/** Whether a word can be an order: «analiza», «créame», «resúmemelo», «elaborar». */
function isVerb(token) {
  if (!token || token.length < 2) return false;
  if (VERBS.has(token)) return true;
  for (let bare = token, pronouns = 0; bare.length > 4 && pronouns < 2; pronouns += 1) {
    const next = bare.replace(ONE_PRONOUN, '');
    if (next === bare) break;
    if (WITH_PRONOUN.has(next) || VOSEO.has(next)) return true;
    bare = next;
  }
  return INFINITIVE.test(token) && !NOT_INFINITIVE.has(token);
}

const SAID_TO_YOU_RE = /(?:me|nos|l[oae]s?)$/;
const WHOLE_WITH_PRONOUN = setOf('dime dinos dame danos hazme haznos hazlo hazla ponme ponle ponlo ponla explicame muestrame ensename cuentame ayudame ayudanos listame citame traducelo');
/** «hazlo», «dígame», «págueme», «súbemelo»: said to whoever reads, and never what the person tells. */
function isSaidToYou(token) {
  if (!token || !SAID_TO_YOU_RE.test(token) || INFINITIVE.test(token)) return false;
  return WHOLE_WITH_PRONOUN.has(token) || (!VERBS.has(token) && isVerb(token));
}

// ─── Sentences ───────────────────────────────────────────────────────────

// «por favor», «ahora», «primero»: before an order, and not part of it.
const BEFORE = setOf('por favor porfa porfavor hola holi oye oiga sira siragpt buenas buenos buen dia dias tardes noches ahora luego despues entonces bien ok okay vale y e tambien ademas pero primero segundo tercero cuarto finalmente ultimo ya solo solamente simplemente mejor asimismo igualmente please now then actually really and also first second third finally next just hey hi hello so continuacion a al fin seguida en joven hijo hija mijo mija mijito mijita senor senora senorita amigo amiga amigos bro wey guey parce che profe doc doctor doctora maestro maestra compadre comadre vecino vecina hermano hermana colega man dude guys sir porfis disculpa disculpe perdon perdona ay uy ey epa estimado estimada estimados');
const TITLES = setOf('senor senora senorita estimado estimada doctor doctora profe amigo amiga hermano hermana vecino vecina'); // «señor Fischer»: a name follows
const DEAR = setOf('hijo hija amor cielo rey reina vida corazon estimado estimada querido querida nino nina amigo amiga');
// «ok, …», «perfecto, …», «sí, …»: a whole clause that only answers.
const ANSWERS = setOf('perfecto perfecta listo lista genial entendido gracias muchas excelente claro si sip dale bueno buenisimo super no great thanks thank you perfect cool yes yeah sure');
const ASKING = [ // «quiero que me hagas», «can you make»
  ['me puede ayudar con', 'me puedes ayudar con', 'me podria ayudar con', 'me podrias ayudar con', 'me ayuda con', 'me ayudas con', 'me ayudan con', 'me colabora con', 'me colaboras con', 'ayudame con', 'ayudeme con', 'can i get', 'could i get', 'can i have', 'could i have', 'may i have', "i'm looking for", 'im looking for',
    'lo que necesito es', 'lo que quiero es', 'what i need is', 'what i want is', 'quiero', 'quisiera', 'necesito', 'deseo', 'requiero', 'ocupo', 'busco', 'me gustaria', 'nos gustaria', 'solo me falta', 'me falta', 'me faltan', 'me faltaria', 'nos falta', 'nos faltan', 'me hace falta', 'me hacen falta', 'nos hace falta', 'nos hacen falta', 'me urge', 'nos urge', 'me vendria bien', 'me serviria', 'i want', 'i need', 'i would like', "i'd like", 'we need', 'get me', 'grab me', 'pull together', 'whip up', 'throw together', 'spin up'],
  ['sera que', 'que tal si', 'se me ocurre que', 'sirvase', 'sirvanse', 'tenga a bien', 'tengan a bien', 'tenga la bondad de', 'tengan la bondad de', 'le agradeceria', 'les agradeceria', 'te agradeceria', 'se agradece', 'favor de', 'te pido', 'te pediria', 'le pido', 'vamos a', 'hay que', 'debes', 'debe', 'deberas', 'tienes que', 'tiene que', 'se requiere', 'se solicita', 'se pide', 'consiste en', 'ayudame a', 'ayudanos a', 'ayuda a', 'trata de', 'intenta', 'procura', 'can you', 'could you', 'would you', 'will you', 'help me', 'help me to', 'you must', 'you have to', 'try to', "let's", 'lets',
    'seria posible que', 'sera posible que', 'es posible que', 'seria posible', 'sera posible', 'seria tan amable de', 'serias tan amable de', 'sea tan amable de', 'me haria el favor de', 'me harias el favor de', 'me haces el favor de', 'hazme el favor de', 'haceme el favor de', 'hagame el favor de',
    'hazme el paro', 'hazme un paro', 'haceme el paro', 'hazme el favor', 'hazme un favor', 'haceme un favor', 'hagame el favor', 'hagame un favor', 'echame una mano con', 'echame la mano con', 'dame una mano con',
    'te importaria', 'le importaria', 'me ayudas a', 'me ayuda a', 'me ayudarias a', 'would it be possible to', 'is it possible to', 'would you mind'],
];
const CAN = setOf('puedes puede podes podrias podria podras podra pudieras pudiera pueden podrian podran pudieran quieres queres querrias');
/** «puedes», «¿me lo podrías…?», «¿nos pueden…?»: where what is asked for begins, or 0. */
function afterCan(tokens, at) {
  let next = at;
  if (/^(?:me|nos|te|le|les)$/.test(tokens[next])) next += 1;
  if (/^l[oa]s?$/.test(tokens[next])) next += 1;
  return CAN.has(tokens[next]) ? next + 1 : 0;
}
const LINKING = setOf('usted ustedes que me nos te le les lo la los las a to you us we de not poder pueda puedas puedan podamos');
const NEGATIVE = /^(?:no|nunca|jamas|tampoco|sin|evita|evitando|don't|dont|never|without|avoid|do not)$/;
const NOT_ORDERED_AFTER_NO = setOf('hay es son era esta estan estaba tengo tiene tenemos se puedo puede podemos pude sabemos se fue fueron hubo existe existen solo');
// A sentence that tells: the verbs after its commas are what it tells.
const TELLS_OF_THEM = setOf('sobre acerca respecto desde tengo tenemos soy somos estoy estamos adjunto adjunte te le les aqui aca ahi mira miren dado dada dados dadas con sin en para segun usando utilizando partiendo basandote teniendo considerando suponiendo como si cuando tras antes despues a de i we here given using with without based if when for in from after before');
// «Mi jefe me escribió: haz un Excel…», «el correo dice: envíalo hoy»: what comes next is what they said.
const REPORTS_RE = /\b(?:dij(?:o|eron)|dicen?|decia|escrib(?:io|ieron|e)|pid(?:io|ieron|e|en)|respond(?:io|ieron|e)|contest(?:o|a)|orden(?:o|a)|solicit(?:o|a)|indic(?:o|a)|pregunt(?:o|a)|mand(?:o|a)|pon(?:e|ia)|said|says|wrote|writes|asked|asks|replied|told)\b[^:]*$/;
const JOINTS = /,\s+(?:(?:asi que|por eso|por lo que|entonces|pero|y)\s+)?|\s+(?:y|e|o|u|luego|despues|entonces|ademas|tambien|pero|asi que|por eso|and|or|then|but|so)\s+|\s*\p{Extended_Pictographic}[\p{Extended_Pictographic}\u200d\ufe0f\s]*/gu;
// «…, explícamelo», «…, así que ponémela aquí»: with «me» at its end it is said to you, wherever it comes.
const TO_YOU_RE = /(?:me|nos|mel[oa]s?|nosl[oa]s?)$/;
const ENDS_A_WORD_RE = /[\p{L}\p{N}#+»]/u; // «C#», «C++», «Word»
/** A word without the signs around it, read once from each end: thousands of quotes in a row took seconds. */
function bare(token) {
  let to = token.length;
  while (to > 0) {
    const low = token.charCodeAt(to - 1);
    const size = low >= 0xdc00 && low <= 0xdfff ? 2 : 1;
    if (ENDS_A_WORD_RE.test(token.slice(to - size, to))) break;
    to -= size;
  }
  return token.slice(0, Math.max(to, 0)).replace(/^[^\p{L}\p{N}#«]+/u, '');
}

// «…, que le contesto», «como saco el percentil»: people also ask without the marks.
const ASKS_WITH = setOf('que cual cuales como cuando cuanto cuanta cuantos cuantas donde quien quienes what how why when where which who whats hows');
const NOT_ASKED_AFTER_THAT = /^(?:se|sean?|quede[ns]?|salga[ns]?|vaya[ns]?|este[ns]?|parezca[ns]?|sirva[ns]?|suene[ns]?|haya[ns]?|pueda[ns]?|quepa[ns]?|entre[ns]?|dure[ns]?|cumpla[ns]?|funcione[ns]?|buen[oa]?|mal[oa]?|bien|lind[oa]|pena|rico|genial|lastima|raro|triste|asco|ya|no|si|conste|yo|tiene[ns]?|son|es|era|fue|esta|estan|el|la|los|las|un|una)$/;
const FIRST_PERSON = new Set(['hago', 'pongo', 'tengo', 'digo', 'traigo', 'saco', 'puedo', 'debo', 'consigo', 'sigo', 'corrijo', 'elijo', 'convierto', 'resuelvo', 'vuelvo', 'muevo', 'traduzco', 'reduzco', 'construyo', 'incluyo',
  ...[...AR, ...ER].map((stem) => `${plain(stem)}o`)]);
const PREPOSITION_RE = /^(?:a|de|en|con|por|para|desde|hasta)$/;

/** Whether these words are a question that nobody marked as one. `opens`: they open the sentence. */
function isQuestion(tokens, opens) {
  let at = 0;
  while (at < tokens.length && at < 6 && BEFORE.has(tokens[at]) && !(PREPOSITION_RE.test(tokens[at]) && ASKS_WITH.has(tokens[at + 1]))) at += 1;
  if (PREPOSITION_RE.test(tokens[at]) && ASKS_WITH.has(tokens[at + 1])) at += 1;
  const word = tokens[at];
  if (!ASKS_WITH.has(word) || tokens.length - at < 2 || tokens.length - at > 24) return false;
  let next = at + 1;
  while (/^(?:me|te|le|les|lo|la|los|las|nos)$/.test(tokens[next]) && tokens[next + 1]) next += 1;
  const verb = tokens[next];
  if (word === 'que' && tokens[at + 1] === 'se') return opens && !/^(?:vea|note|lea|entienda|escuche|mantenga|parezca)[ns]?$/.test(tokens[at + 2]) && !isVerb(tokens[at + 2]);
  if (word === 'que') return opens && /^(?:es|son|significa|quiere|tal)$/.test(tokens[at + 1]) ? true : !NOT_ASKED_AFTER_THAT.test(tokens[at + 1]) && !isVerb(verb);
  if (word === 'como') return /^(?:se|puedo|podria|podemos|es|son|esta|estan|hacer|funciona)$/.test(tokens[at + 1]) || FIRST_PERSON.has(verb);
  return opens || /^(?:cual|cuant)/.test(word);
}

/** «¿…?» from where it opens; without it, from its question word, or its last part: «ya subí los planos, ¿eso es malo?» asks about «eso». */
function askingPart(text, pieces, opened) {
  if (opened) return opened;
  const open = pieces.findIndex(({ from, to }, index) => isQuestion(tokensOf(text.slice(from, to)), index === 0));
  if (open >= 0) return text.slice(pieces[open].from);
  const comma = text.lastIndexOf(', ');
  const last = comma < 0 ? '' : text.slice(comma + 2);
  return last.split(' ').length >= 3 ? last : text;
}

// «Actualmente, ¿cuánto cuesta el dólar?»: when it holds is part of what is asked; not «hoy me levanté tarde, ¿…?».
const WHEN_RE = /^(?:hoy(?: en dia| dia)?|a dia de hoy|ahora(?: mismo)?|actualmente|en la actualidad|en este momento|a esta hora|today|tonight|now|right now|currently|as of today)(?=,| ?¿)/;
function withWhen(text, part) {
  const when = WHEN_RE.exec(text)?.[0];
  return when && !part.startsWith(when) ? `${when}, ${part}` : part;
}

const ACCENTED_RE = /(?:^|\s)(?:por qué|qué|cómo|cuál(?:es)?|cuánt[oa]s?|dónde|cuándo|quién(?:es)?)\s/i;
const COURTESY_RE = /\b(?:favor|paro|mano)$/;
const tokensOf = (text) => text.split(/\s+/).map((token) => bare(token)).filter(Boolean);

const NOT_BEFORE_AN_ORDER = setOf('que no sin ni nunca jamas al de a para pa por como si cuando donde el la los las un una y o se me te le nos lo');
const REPORTED_BEFORE_RE = /^(?:dij(?:o|eron)|dicen?|decia|escribio|escribieron|pid(?:io|ieron|e|en)|respondio|contesto|ordeno|mando|puso|pone|said|says)$/;
/** Where another order begins in what was said without a stop: «…todos los meses | hazlo tú en su web», «…eso se puede recuperar | dígame paso por paso». */
function innerOrders(text, { from, to }) {
  const cuts = [];
  let reported = false; // «mi jefa me puso por WhatsApp mándame el Excel»: it is what somebody else said
  let before = '';
  let words = 0;
  for (const { 0: word, index } of text.slice(from, to).matchAll(/\S+/g)) {
    const token = bare(word);
    if (reported === before && /^(?:que|si|that|if)$/.test(token)) reported = false; // «me pidió que le revise lo suyo»: told with its own verb
    if (words > 1 && !reported && isSaidToYou(token) && !NOT_BEFORE_AN_ORDER.has(before)) cuts.push(from + index);
    if (REPORTED_BEFORE_RE.test(token)) reported ||= token;
    before = token;
    words += 1;
  }
  return cuts;
}

// «ya tengo el Excel armado», «yo tenía escrita en Word la historia…», «me llegó un PDF»: it tells, and names nothing to be made.
const TELLS_RE = /^(?:(?:hola|buenas|buenos|dias|tardes|noches|oye|mira|bueno|pues|es que|sabes que|fijate que) )*(?:ya|yo|ayer|anoche|anteayer|hoy|hace|cuando|tengo|tenia|tenemos|tuve|tuvimos|estoy|estaba|estamos|soy|somos|fui|fuimos|hice|hicimos|mande|mandamos|envie|enviamos|subi|escribi|entregue|presente|perdi|borre|recibi|guarde|trabajo(?! (?:monografic|practico|final|escrito|academico|grupal|escolar|colaborativo|integrador|aplicado|de (?:investigacion|grado|titulacion|fin de)))|vengo|acabo|(?:me|nos|le|les|se) (?:lleg|mand|envi|pas|dij|pid|pus|borr|perd|cerr|qued|sal)\w*|mi (?:\w+ ){1,2}(?:me|nos|le|les|tiene|tenia|dice|dijo|quiere|hizo|movio|borro|mando|esta|estaba)|i|we|my \w+) |\bya (?:(?:lo|la|los|las|me|se|le|les) )?(?:tengo|tenemos|esta|estan|hice|hicimos|mande|mandamos|envie|subi|entregue) /;

/** How many of these words come before the order: «hola», «a ver», «mira, lo que necesito es…», «esta vez». */
function notYet(tokens, at) {
  if (BEFORE.has(tokens[at]) && !(tokens[at] === 'a' && tokens[at + 1] === 'ver')) return 1;
  if ((tokens[at] === 'esta' && tokens[at + 1] === 'vez') || (tokens[at] === 'a' && tokens[at + 1] === 'ver')) return 2;
  if (tokens[at] === 'mi' && DEAR.has(tokens[at + 1]) && isSaidToYou(tokens[at + 2])) return 2; // «mi hijo págueme la luz»; not «mi hijo lee mucho»
  if (tokens[at] === 'este' && /^(?:necesito|quiero|quisiera|mir[ae]|ay|pues|este)$/.test(tokens[at + 1])) return 1; // «este… necesito una hojita»
  return /^(?:mir[ae]|oig[ae])$/.test(tokens[at]) && /^(?:lo|necesito|quiero|te|es|que)$/.test(tokens[at + 1]) ? 1 : 0;
}

const OWN_WISH_RE = /^(?:quedar|ser|estar|poder|sentir|dormir|descansar|ganar|perder|llegar|salir|volver|vivir|viajar|morir|crecer|adelgazar)(?:me|nos)?$/;
/** The order that opens these words: its verb, and where it is. `asking`: «me arma la hoja de vida» is asked here, not told. */
function orderAt(tokens, asking = false) {
  let at = 0;
  for (let skipped = 1; skipped && at < tokens.length && at < 10; at += skipped) skipped = notYet(tokens, at);
  // «en» and «a» open an order only as part of «a continuación», «en seguida».
  if (at && /^(?:en|a|al)$/.test(tokens[at - 1]) && !isVerb(tokens[at])) return null;
  if (at && TITLES.has(tokens[at - 1]) && !VERBS.has(tokens[at]) && !isSaidToYou(tokens[at])) return null;
  const no = false;
  if (tokens[at] === 'no' && /^(?:solo|solamente|unicamente)$/.test(tokens[at + 1])) at += 2; // «no solo crea la web»
  if (NEGATIVE.test(tokens[at] || '') || (tokens[at] === 'do' && tokens[at + 1] === 'not')) {
    at += tokens[at] === 'do' ? 2 : 1;
    while (LINKING.has(tokens[at])) at += 1;
    // «no quiero un Word, solo dime la idea»
    if (/^(?:quiero|quisiera|necesito|deseo|want|need)$/.test(tokens[at]) && ARTICLES.has(tokens[at + 1])) return { verb: tokens[at], at, no: true, wants: true };
    return isVerb(tokens[at]) && !NOT_ORDERED_AFTER_NO.has(tokens[at]) ? { verb: tokens[at], at, no: true } : null;
  }
  const can = afterCan(tokens, at);
  for (const [wants, phrases] of ASKING.map((list, index) => [index === 0, list])) {
    const said = phrases.find((phrase) => phrase.split(' ').every((word, step) => tokens[at + step] === word)) || (!wants && can && tokens[can - 1]);
    if (!said) continue;
    const start = !wants && can ? can : at + said.split(' ').length;
    // «me falta la fórmula», «necesito la lista»: what comes after an article is a thing.
    if (wants && ARTICLES.has(tokens[start])) return { verb: said.split(' ').at(-1), at: start - 1, no, wants: true };
    let next = start;
    if (wants && OWN_WISH_RE.test(tokens[start])) return null; // «y quiero quedar bien con la patrona»
    while (next < start + 4 && LINKING.has(tokens[next])) next += 1;
    if (NEGATIVE.test(tokens[next] || '')) return { verb: tokens[next + 1] || '', at: next + 1, no: true };
    // «¿me pueden despedir por faltar?» asks what others can do: only what is done for somebody is ordered so.
    if (can && !wants && /^(?:me|nos)$/.test(tokens[at]) && /[anv]$/.test(tokens[can - 1]) && !VERBS.has(tokens[next]) && !isVerb(tokens[next]?.replace(/r$/, ''))) return null;
    if (isVerb(tokens[next])) return helpedWith(tokens, { verb: tokens[next], at: next, no });
    if (orderSaidToYou(tokens[next])) return { verb: orderSaidToYou(tokens[next]), at: next, no };
    if (ALSO_WORDS.has(tokens[next]) && /^(?:que|me|nos)$/.test(tokens[next - 1])) return { verb: tokens[next], at: next, no }; // «que me pases»
    if (INFINITIVE.test(tokens[next] || '') && !NOT_INFINITIVE.has(tokens[next])) return { verb: tokens[next], at: next, no };
    if (wants && tokens[start] !== 'que') return { verb: said.split(' ').at(-1), at: start - 1, no, wants: true };
    return null;
  }
  // «¿me haces un informe?», «me explicas la mitosis», «¿me lo pasas en PDF?», «me regala el organigrama»
  if (/^(?:me|nos)$/.test(tokens[at])) {
    const next = at + (/^(?:lo|la|los|las)$/.test(tokens[at + 1]) ? 2 : 1);
    const asked = orderSaidToYou(tokens[next]) || (asking && VERBS.has(tokens[next]) && (ARTICLES.has(tokens[next + 1]) || /^\d/.test(tokens[next + 1])) ? tokens[next] : null);
    if (asked) return { verb: asked, at: next, no };
  }
  const verb = tokens[at];
  // «corre los tests», «corre main.py», «corre https://…», «sube los cambios», «llama a mi mamá»; not «el río corre», «sube mucho», «se llama Ana».
  if (/^(?:corre|sube)$/.test(verb) && (ARTICLES.has(tokens[at + 1]) || /^(?:esto|eso|todo|todos|todas|«enlace»|npm|npx|yarn|pnpm|python3?|node|pytest|bash|[\w-]+\.[a-z]{1,5})$/.test(tokens[at + 1])
    || (/^(?:en|con)$/.test(tokens[at + 1]) && /^(?:python|javascript|codigo|node|r|github)$/.test(tokens[at + 2])))) return { verb, at, no };
  if (/^llam[ae]$/.test(verb) && /^(?:a|al)$/.test(tokens[at + 1])) return { verb, at, no };
  if (verb === 'dale' && /^(?:run|play|un|una|el|la|mas|menos|formato|color|estilo)$/.test(tokens[at + 1])) return { verb, at, no }; // not «dale, gracias»
  if (!isVerb(verb)) return afterItsPlace(tokens, at);
  if (verb === 'lista' && tokens[at + 1] === 'para') return null; // «una rúbrica lista para imprimir»
  if (ALSO_NOUNS.has(verb) && (!tokens[at + 1] || NOUN_FOLLOWED.has(tokens[at + 1]))) return null;
  // «ya entregué el Word»: what was done; «ya corrige el texto» orders it.
  if (tokens[at - 1] === 'ya' && DONE.has(verb)) return null;
  if (NEEDS_A_THING.has(verb) && !ARTICLES.has(tokens[at + 1]) && !/^(?:me|us|it|them|him|her|\d+|two|three|four|five|six|ten)$/.test(tokens[at + 1])) return null;
  return helpedWith(tokens, { verb, at, no });
}

/** «ayúdame a redactar», «ayuda para hacer», «help me make»: what they need help with is what they order. «Ayuda con un Word»: they want it. */
function helpedWith(tokens, order) {
  if (order.no || !/^(?:ayud|help$)/.test(order.verb)) return order;
  let next = order.at + 1;
  while (/^(?:me|nos|us|a|para|to|por|favor)$/.test(tokens[next])) next += 1;
  if (/^(?:con|with)$/.test(tokens[next]) && ARTICLES.has(tokens[next + 1])) return { ...order, verb: tokens[next], at: next, wants: true };
  return isVerb(tokens[next]) ? { ...order, verb: tokens[next], at: next } : order;
}

const SAID_TO_YOU = {
  haces: 'hazme', das: 'dame', dices: 'dime', pones: 'ponme', regalas: 'dame', regala: 'dame', harias: 'hazme', darias: 'dame', dirias: 'dime',
  hicieras: 'hazme', hiciera: 'hazme', dieras: 'dame', diera: 'dame', dijeras: 'dime', dijera: 'dime', pusieras: 'ponme', pusiera: 'ponme', trajeras: 'trae', trajera: 'trae',
};
/** «haces», «generas», «escribes», «pasaras»: the order that is in «¿me haces…?», «¿sería posible que me pasaras…?». */
function orderSaidToYou(word) {
  if (!word) return null;
  if (Object.hasOwn(SAID_TO_YOU, word)) return SAID_TO_YOU[word];
  if (/[ae]s$/.test(word) && WITH_PRONOUN.has(word.slice(0, -1))) return word.slice(0, -1);
  const polite = /^([a-z]{2,})(?:(ar)|(ier))as?$/.exec(word); // «prepararas», «escribieras»
  const order = polite && `${polite[1]}${polite[2] ? 'a' : 'e'}`;
  return order && VERBS.has(order) ? order : null;
}

const PLACES = setOf('en con para usando segun sobre desde a in with for using from on');
const ARTICLES = setOf('el la los las un una unos unas mi mis tu tus su sus este esta estos estas ese esa esos esas cada the a an my your this these that those');
/** «En este proyecto revisa app.js», «Con estos datos calcula la media»; not «En la tabla 3 la media cambia». */
function afterItsPlace(tokens, at) {
  if (!PLACES.has(tokens[at]) || tokens[at + 1] === 'que') return null; // «para que sirve conectar…»
  const articles = ARTICLES.has(tokens[at + 1]) ? 1 : 0;
  let seen = 0;
  for (let next = at + 1; next < Math.min(tokens.length, at + 12); next += 1) {
    if (ARTICLES.has(tokens[next])) seen += 1;
    if (seen > articles) return null;
    if (next > at + 1 && VERBS.has(tokens[next]) && !ALSO_NOUNS.has(tokens[next]) && !/^(?:se|que|no|quien|donde|de|del|y|o)$/.test(tokens[next - 1])) return { verb: tokens[next], at: next, no: false };
  }
  return null;
}

/** Without what is between fences, each read once: a run of 80,000 back quotes took eighteen seconds. */
function withoutFences(text, put = ' ') {
  const fence = /`{3,}|~{3,}/g;
  let kept = '';
  let from = 0;
  for (let open = fence.exec(text); open; open = fence.exec(text)) {
    const line = text.indexOf('\n', fence.lastIndex);
    if (line < 0) break;
    const close = text.indexOf(open[0], line + 1);
    kept += text.slice(from, open.index) + put;
    from = close < 0 ? text.length : close + open[0].length;
    fence.lastIndex = from;
  }
  return kept + text.slice(from);
}

/** Without the stops and blanks it ends with. */
function withoutItsEnd(text) {
  let to = text.length;
  while (to > 0 && /[.!?;:\s]/.test(text[to - 1])) to -= 1;
  return text.slice(0, to);
}

const CAPITAL = '[A-ZÁÉÍÓÚÑÜ0-9$][A-ZÁÉÍÓÚÑÜ0-9$.,:;%¡!¿?()/-]*';
const CAPITALS_QUOTED_RE = new RegExp(`(\\b(?:dice[n]?|dec[ií]a|pone|pon[ií]a|lleg[oó]|mensaje|correo|sms|aviso|cartel|letrero|says|reads|message)\\b[^\\n]{0,120}?\\s)(?:${CAPITAL}\\s+){5,}${CAPITAL}(?=\\s|$)`, 'g');
/** Without code, links nor quotes: what they say is not an order. */
function withoutMaterial(raw) {
  const text = String(raw || '');
  let read = text.length > LONGEST ? `${text.slice(0, LONGEST * 2 / 3)}\n${text.slice(-LONGEST / 3)}` : text;
  read = splitPastedCode(withoutFences(read, '\n')).rest.replace(/[^\S\n]+/g, ' ')
    .replace(/```[^`\n]+```/g, ' «» ').replace(/"[^"\n]*"/g, ' «» ');
  if (read.includes('»')) read = read.replace(/«[^«»]*»/g, ' «» ');
  if (read.includes('”')) read = read.replace(/“[^“”]*”/g, ' «» ');
  // «me llegó un mensaje que dice ESTIMADO CLIENTE PAGUE HOY MISMO…»: what somebody else wrote.
  read = read.replace(CAPITALS_QUOTED_RE, '$1 «» ');
  // «DATA-212: Create an Excel export…» is a ticket that is shown, not an order.
  return read.replace(/\bhttps?:\/\/[^\s,;«»]+/gi, ' «enlace» ').replace(/\b[A-Z]{2,10}-\d{1,6}:[^\n]*/g, ' «» ');
}

/**
 * @param {string} raw the message
 * @returns {{ orders: Array<{ verb: string, said: string, object: string[], sentence: string, after: string[], no: boolean, wants: boolean }>, questions: string[], askings: string[], text: string, asked: string, ordered: string, asks: boolean }}
 *   `said`: from the verb to where the next order begins. `object`: the first
 *   words it governs, up to the first «de», «con», «para»… `after`: what
 *   follows its «:», the parts of what is ordered or the material it is about.
 *   `no`: it says what not to do. `wants`: «quiero una app», with no other
 *   verb. `askings`: of each question, only the part that asks. `text`: only the orders and questions, without accents, in the order
 *   they were written. `asked`: what is asked and nothing else: the words of
 *   each order that is not a «no», and the part of each question that asks.
 *   `ordered`: only the words of those orders. Neither has what is turned down.
 *   `asks`: something is asked that is no order: «¿me sacas la cita?» is one.
 */
function readOnce(raw) {
  const orders = [];
  const questions = [];
  const askings = [];
  const kept = [];
  const asked = [];
  const ordered = [];
  let onlyAsks = false;
  let open = null; // an order whose sentence goes on after «:» or «;»
  let reported = false;
  for (const [sentence] of withoutMaterial(raw).matchAll(/[^.!?;:\n]+(?:[.!?;:](?=\S)[^.!?;:\n]*)*[.!?;:\n]*/g)) {
    const goesOn = /[:;][ \t]*$/.test(sentence);
    const marked = /\?[ \t\n]*$/.test(sentence) || /¿/.test(sentence);
    const text = withoutItsEnd(plain(sentence).replace(/^[\s\-*•·–—>]+/, '').replace(/^(?:\d{1,3}|[a-z])[.)]\s+/, '')).trim();
    if (!text) { if (/\n/.test(sentence)) open = null; continue; }
    if (reported) { reported = false; continue; }
    const pieces = [];
    let from = 0;
    for (const joint of text.matchAll(JOINTS)) {
      pieces.push({ from, to: joint.index });
      from = joint.index + joint[0].length;
    }
    pieces.push({ from, to: text.length });
    for (let index = pieces.length - 1; index >= 0; index -= 1) {
      const cuts = innerOrders(text, pieces[index]);
      if (!cuts.length) continue;
      const { from: start, to } = pieces[index];
      pieces.splice(index, 1, ...[start, ...cuts].map((cut, part) => ({ from: cut, to: cuts[part] ?? to, said: part > 0 })));
    }
    const first = tokensOf(text.slice(pieces[0].from, pieces[0].to));
    let ordering = Boolean(open);
    let opening = true; // nothing yet but «ok, …»
    let courteous = false; // «hágame el favor y me arma la hoja de vida»
    const here = [];
    for (const [index, piece] of pieces.entries()) {
      const tokens = tokensOf(text.slice(piece.from, piece.to));
      const invited = courteous;
      const order = orderAt(tokens, index === 0 || invited);
      courteous = !order && COURTESY_RE.test(tokens.join(' '));
      const opens = opening;
      opening = opening && tokens.every((token) => BEFORE.has(token) || ANSWERS.has(token));
      if (!order) continue;
      const theirs = piece.said || order.wants || order.no || TELLS_OF_THEM.has(first[0]) || /^\d/.test(first[0])
        || /\b(?:por ?favor|porfa|pls|please|actually|just)\b/.test(tokens.slice(0, order.at).join(' ')) // «…, please run it»
        || (TO_YOU_RE.test(tokens[order.at]) && !/^[a-z]+[aei]r(?:me|nos)/.test(tokens[order.at]))
        || (isSaidToYou(tokens[order.at]) && !text.slice(0, piece.from).split(' ').some((word) => REPORTED_BEFORE_RE.test(word))) // «se cae con las tildes, arréglalo»
        || ['quiero', 'necesito', 'puedes', 'podrias'].some((word) => tokens.slice(0, 2).includes(word));
      if (index > 0 && !ordering && !theirs && !opens && !invited) continue;
      ordering = true;
      here.push({ ...order, from: piece.from });
    }
    for (const [index, { verb, at, no, wants = false, from: start }] of here.entries()) {
      const words = tokensOf(text.slice(start, here[index + 1]?.from ?? text.length));
      orders.push({ verb, no, wants, said: words.slice(at).join(' '), object: objectOf(words.slice(at + 1), ENGLISH.has(verb)), sentence: text, after: [] });
      if (!no) { asked.push(wanted(orders.at(-1).said)); ordered.push(asked.at(-1)); }
    }
    // «che, una consulta en el Excel cuál es la fórmula para…»: dictated, its accent tells that it asks.
    const spoken = !marked && !here.length && !open ? ACCENTED_RE.exec(sentence.normalize('NFC')) : null;
    const asks = marked || Boolean(spoken) || (!here.length && !open && pieces.some(({ from, to }, index) => isQuestion(tokensOf(text.slice(from, to)), index === 0)));
    if (asks) {
      questions.push(text);
      askings.push(withWhen(text, askingPart(text, pieces, withoutItsEnd(plain(/¿([^¿]*)$/.exec(sentence)?.[1] || (spoken && spoken.input.slice(spoken.index)))).trim())));
      if (!here.length) asked.push(askings.at(-1));
    }
    if (asks && !here.length) onlyAsks = true;
    else if (asks) { // «¿me sacas la cita?» orders it; «quiero comprar ropa, ¿qué color me queda?» also asks
      const mark = text.lastIndexOf('¿');
      onlyAsks ||= mark >= 0 ? !here.some(({ from }) => from >= mark) : pieces.some(({ from, to }) => !here.some((order) => order.from === from) && isQuestion(tokensOf(text.slice(from, to)), false));
    }
    if (here.length || asks) kept.push(text);
    else if (open) { // «Entrega tres archivos: un XLSX con…; un DOCX con…»
      open.said += `, ${text}`;
      open.after.push(text);
      kept.push(text);
    }
    reported = !here.length && /:[ \t]*$/.test(sentence) && REPORTS_RE.test(text);
    if (goesOn) open = here.length ? orders.at(-1) : open;
    else open = null;
  }
  return { orders, questions, askings, text: kept.join('. '), asked: asked.join('. '), ordered: ordered.join('. '), asks: onlyAsks };
}

// Every reader of a turn asks about the same message: it is read once.
const MOST_KEPT = 8;
const kept = new Map();
function readOrders(raw) {
  const text = String(raw || '');
  let read = kept.get(text);
  if (read) kept.delete(text);
  else {
    read = readOnce(text);
    for (const order of read.orders) for (const part of [order, order.object, order.after]) Object.freeze(part);
    for (const part of [read, read.orders, read.questions, read.askings]) Object.freeze(part);
  }
  kept.set(text, read);
  if (kept.size > MOST_KEPT) kept.delete(kept.keys().next().value);
  return read;
}

/** «ordena estas fechas, sin gráficas ni dibujos»: without what is turned down. */
const wanted = (said) => (/\b(?:no|ni|sin|nada|tampoco|not|without)\b/.test(said) ? withoutRefused(said).replace(/\s+/g, ' ').trim() : said);

const STOPS = [
  setOf('de del con sin para por sobre en entre segun que como cuando donde desde hasta a al acerca respecto y e'),
  setOf('of with without for about on in at from to that which who how as by into and'),
];
/** «una app moderna» of «crea una app moderna con login»: what the order is about. */
function objectOf(words, english) {
  const end = words.findIndex((word) => STOPS[Number(english)].has(word));
  return (end < 0 ? words : words.slice(0, end)).slice(0, 10);
}

/**
 * What a message asks, without accents: the words of its orders and questions,
 * or its name when it only names something («gráfico de barras: enero 10…»).
 * Empty when it tells something and asks for nothing that can be read.
 */
function askedIn(raw) {
  const { orders, questions, asked } = readOrders(raw);
  return asked || orders.length || questions.length ? asked : nameIn(raw);
}

/** The same without its questions: «¿cómo se lee un diagrama de Ishikawa?» asks for no diagram. */
function orderedIn(raw) {
  const { orders, questions, ordered } = readOrders(raw);
  return orders.length || questions.length ? ordered : nameIn(raw);
}

function nameIn(raw) {
  const all = plain(withoutMaterial(raw)).trim();
  const name = all.split(/\s+/).length > 14 ? all.split(/[:.;\n]/)[0].trim() : all;
  return tells(name) || name.split(/\s+/).length > 25 ? '' : name.replace(/\s+/g, ' ');
}

/** «ya le mandé el PDF al cliente»: it tells what happened. */
const tells = (text) => TELLS_RE.test(`${plain(text).trim().replace(/\s+/g, ' ')} `);

module.exports = { readOrders, askedIn, orderedIn, tells, isVerb, withoutFences };
