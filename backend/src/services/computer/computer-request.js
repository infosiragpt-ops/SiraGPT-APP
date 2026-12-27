'use strict';

/**
 * Whether a message sends the cloud computer somewhere: to open a site, to
 * buy, to book, to get an appointment or to do paperwork there.
 *
 * It has to be ORDERED: «reserva un hotel en Lima» is an errand; «escribe un
 * poema sobre el agua», «ley de oferta y demanda» or «¿qué piden para sacar el
 * pasaporte?» are answered in the chat.
 *
 * Pure: the page and the server read the same file.
 */

const { readOrders } = require('../orders-in-text');
const { permittedWebInstruction } = require('./web-search-directive');

const EXAMPLE_AUTHENTICATED_TASKS = Object.freeze([
  'activa los servicios (luz, agua, internet) del departamento nuevo',
  'renueva mi licencia en el DMV',
  'agenda la cita de pasaporte y sube la foto',
  'reclama el reembolso del seguro con las facturas',
  'busca un médico in-network cerca y agenda',
  'renueva el registro del auto',
  'escribe al landlord y contrasta con la póliza de renter',
  'filtra departamentos en portales y contacta a los que calzan',
  'reordena este producto a partir de la foto',
  'coordina recoger el paquete en la sucursal',
  'cancela estos boletos y pide el reembolso',
  'agenda al veterinario y sube el historial',
  'arma el reembolso médico con los recibos',
  'avísame y compra en el drop de reventa',
  'evalúa estos candidatos y arma el informe para hiring',
  'manda las facturas a contabilidad',
  'responde las consultas de alquiler con disponibilidad',
  'tramita el permiso de pequeño negocio',
  'cierra los action items del portal de proveedores',
  'analiza la campaña de anuncios en el panel del anunciante',
]);

const plain = (text) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const EXAMPLES = EXAMPLE_AUTHENTICATED_TASKS.map(plain);

const OPENS_RE = /^(?:abr|enciend|prend|us|entr|open|start|launch)/;
const COMPUTER_RE = /\b(?:computador[ae]?|ordenador|navegador|browser|overlay|escritorio virtual)\b/;
const ON_COMPUTER_RE = /\b(?:en|desde|con|on|in) (?:tu|your) (?:computador[ae]?|ordenador|navegador|pc|browser|computer)\b|\ben el navegador\b/;
const GOES_RE = /^(?:abr|entr|ingres|met(?:e|a)(?:te|se)|visit|naveg|ve(?:te)?$|ir$|vaya|acced|logue|open|go$|browse|log$|login$)/;
// A place of the web: «la página del banco», «mi cuenta de Canva», «sii.cl», «el portal de empleos».
const ADDRESS = '(?!(?:github|gitlab|bitbucket)\\.)(?:«enlace»|www\\.\\S+|[a-z0-9][a-z0-9-]*(?:\\.[a-z0-9-]+)*\\.(?:com|net|org|edu|gob|gov|gub|cl|pe|mx|ar|co|ec|bo|uy|py|ve|br|es|cr|gt|hn|ni|pa|do|us|uk|io|app|info|store|shop|online)\\b\\S*)';
const SITE = '(?:paginas?(?! (?:\\d|web (?:de|para) (?:mi|un|una) ))|webs?|sitios?(?: web)?|portal(?:es)?|plataforma|sucursal virtual|banca (?:en linea|por internet|movil)|intranet|aula virtual|campus virtual|cuenta(?! (?:de|regresiva))|consulta|(?:mi |my )?(?:banco|bank)|site|website|web ?page|account)';
const KNOWN_SITE = '(?:mercado ?libre|amazon|facebook|instagram|youtube|netflix|linkedin|marketplace|olx|falabella|airbnb|booking|ebay|ali ?express|shein|temu|spotify|canva|whatsapp web|moodle|blackboard|trello|notion|twitter|tiktok|pinterest|computrabajo|coursera)';
const TO_A_SITE_RE = new RegExp(`^\\S+ (?:(?:por favor|a|al|en|to|into|on|ahi|the|my|la|el|las|los|mi|esta|este|esa|ese) )*(?:${ADDRESS}|${SITE}\\b|${KNOWN_SITE}\\b|cuenta de |app (?:de|del) )`);
// «abre business suite», «open Spotify»: the name of an app, without an article. GitHub, Gmail, Calendar, Drive and Figma are opened by the chat itself, and Word or Excel is what a file is made with.
const OPENS_AN_APP_RE = /^(?:abr[ea](?:me|nos)?|abri(?:me)?|open) (?!(?:el|la|los|las|un|una|unos|unas|mi|mis|tu|tus|su|sus|este|esta|estos|estas|ese|esa|otro|otra|con|en|de|sin|por|para|como|a|al|y|parentesis|debate|discusion|hilo|sesion|chat|archivos?|documentos?|the|an|my|your|this|that|with|up|source|question|parenthes\w+|pr|issue|git ?hub|git ?lab|bitbucket|g ?mail|google (?:calendar|drive|docs|sheets|slides|meet)|calendar|drive|figma|(?:microsoft )?(?:word|excel|power ?point))\b)\S+(?: \S+){0,3}$/;
const NAVIGATES_RE = /^naveg\w* (?:a|en|por|hasta) (?!.*\b(?:mar|lago|rio|oceano|barco|velero|bote|kayak|canoa)\b)/;
const SEARCHES_RE = /^(?:bus(?:c|qu)|investig|search|find|browse)/;
const LOOKS_UP_RE = /^(?:bus(?:c|qu)\w*(?: (?:informacion\b|en (?:internet|la web|google)\b))|investig\w* en (?:internet|la web|linea)\b)/;

const BUYS_RE = /^(?:compr|bus(?:c|qu)|enc(?:ue|o)ntr|cons[ei]g|mir|muestr|buy|shop|find|search)/;
const GOODS_RE = /\bofertas?\b(?! (?:y|o) (?:la )?demanda)|\bprendas?\b|\bshopping\b|\bropa\b/;
const BUY_IT_RE = /^compra(?:me|nos|l[oa]s?|mel[oa]s?)$/;
const NAMES_OFFERS_RE = /^ofertas (?:de|en|para) (?!(?:trabajo|empleo)\b)/;
const BOOKED_RE = /\b(?:vuelos?|hotel(?:es)?|hostal|habitacion|mesa|cita|restaurante|turno|pasajes?|boletos?|flights?|table|room)\b/;
const APPOINTS_RE = /^(?:re)?(?:agend|program|sac|p[ei]d|solicit|coordin|reserv|cons[ei]g|schedule|book)/;
const HOUR = '(?:una |mi |la )?hora(?:s)? (?:en|con|al|para) (?:el|la|mi|los|las|un|una|el medico)\\b(?! (?:trabaj|termin|estudi))'; // «pídeme hora con el oculista»
const APPOINTMENT_RE = new RegExp(`\\b(?:citas?|turnos?|appointments?)\\b(?! (?:textual|bibliografic|del? (?:libro|texto|articulo|autor)))|\\b${HOUR}`);
const OFFICE_RE = /\b(?:dmv|pasaportes?|passports?|visa|licencia|medic\w*|doctor\w*|dentista|oculista|oftalmolog\w*|consulado|embajada|veterinari\w*|registro civil|cesfam|consultorio|clinica|hospital|municipalidad|notaria|carnet|cedula|dni)\b/;

// Paperwork, and the bills and tickets that are paid, activated or cancelled on their site.
const REQUESTS_RE = /^(?:ren(?:o|ue)v|tramit|reclam|agend|solicit|sac|p[ei]d|llen|complet|gestion|obt(?:en|ien)|cons[ei]g|renew|claim|apply|fill)/;
const PAPERS_RE = /\b(?:dmv|licencia de (?:conducir|manejo|funcionamiento)|licencia en|brevete|pasaportes?|passports?|visa|permisos? de|matricula|registro del (?:auto|carro|vehiculo)|reembolsos?|refund|veterinari\w*)\b/;
const SETTLES_RE = /^(?:activ|desactiv|cancel|anul|pag|contrat|reclam|quit|posterg|aplaz|reprogram|reagend|cambi|pay|activate)/;
const BILLS_RE = /\b(?:seguro|insurance|luz|agua|internet|gas|utilities|boletos?|tickets?|pasajes?|reembolsos?|recibos?|multas?)\b/;
// «cambia internet por red», «quita el gas de la lista», «cambia el recibo de luz a 150»: what is there gets edited. «¿Paga la luz el inquilino o el dueño?» asks.
const EDITS_IT_RE = /^(?:cambi|quit|reprogram|cancel|anul|activ|desactiv)\w* (?:\S+ ){1,5}?(?:por (?!(?:internet|telefono|la (?:web|pagina|app)|favor|mi|adelantado)\b)|a (?:\$|s\/)?\d|de(?:l| la| los| las| el| mi)? (?:lista|tabla|cuadro|texto|excel|word|documento|informe|presupuesto|parrafo|titulo|columna|fila|resumen)\b|(?:con|en) (?:negrita|mayusculas?|rojo|azul|verde))/;
const WHICH_OF_THEM_RE = /\b(?:o|or) (?:el|la|los|las|yo|mi|tu|su|the|my|me|i)\b/;
// «paga el F29», «cancela mi suscripción de Canva», «quítame la renovación automática», «anula mi hora del martes».
const PAYS_RE = /^(?:pag|abon|deposit|pay)\w* (?:(?:ahi|me|ya|por favor) )*(?:el|la|los|las|mi|mis|the|my) (?:(?:recibo|cuota|boleta|factura|deuda|cuenta|bill) (?:de|del|of|for) )?(?:f\d+|iva|igv|renta|impuestos?|predial|arbitrios?|patente|contribuciones|tenencia|refrendo|soat|vtv|colegiatura|matricula|pension|mensualidad|alquiler|arriendo|hipoteca|tarjeta|telefono|celular|cable|luz|agua|gas|recibos?|cuotas?|factura|boleta|deuda|prestamo|gimnasio|colegio|universidad|bill|rent|taxes|tuition|(?:electricity|water|phone|credit card)\b)/;
const ENDS_IT_RE = /^(?:cancel|anul|quit|desactiv|posterg|aplaz|reprogram|reagend|cambi(?=\w* mis? )|chang(?=\w* my ))\w* (?:(?:ahi|me|ya|por favor) )*(?:el|la|los|las|mi|mis|the|my) (?:(?:\S+ ){1,3}(?=subscription|membership|appointment|booking|password))?(?:contrasena|clave|password|hora|citas?|turno|reserva|suscripcion(?:es)?|membresia|renovacion automatica|cobro automatico|debito automatico|vuelos?|pasajes?|boletos?|pedido de|orden de|subscription|membership|appointment|booking|flights?|auto-?renew\w*|order (?:on|from))\b/;
// «inscríbeme a la maratón», «matricúlame en el curso», «sign me up for the race»
const SIGNS_UP_RE = /^(?:(?:matricul|inscrib|registr|afili|postul|suscrib)\w*(?:me|nos)|(?:enroll?|register|sign) (?:me|us)(?: up)?) (?:en|al?|para|in|for|to|at|on)\b/;
const LEAVES_RE = /^(?:dame|denme|dar|deme) de baja (?:del?|en|a|mi|la|el|al)\b|^(?:desuscrib|desafili|unsubscribe)/;
// «necesito renovar la licencia, me operaron de la vista» asks how, and is answered in the chat.
const RENEWS_RE = /^(?:renuev\w*|renov[ae](?:me|nos)?|renew) (?:(?:ahi|me|ya|por favor) )*(?:el|la|los|las|mi|mis|the|my) (?:soat|dni|carnet|cedula|licencia|brevete|pasaporte|visa|seguro|poliza|matricula|permiso|dominio|membresia|suscripcion|registro|certificado digital|firma electronica|driver|license|passport|registration|insurance|domain|membership|subscription)\b/;
// «llena la postulación en el portal», «submit this abstract on the portal», «inscríbeme en el curso de la web».
const FILLS_RE = /^(?:llen|rellen|complet|postul|inscrib|registr|matricul|afili|sub|envi|mand|present|carg|public|submit|fill|apply|complete|register|enroll?|upload|post|send|sign)/;
const DOES_THERE_RE = /^(?:sac|obt|descarg|ha[zcg]|revis|cheq|consult|cambi|actualiz|check|get|download|update|change|do$)/;
const ON_A_SITE_RE = new RegExp(`\\b(?:en|al?|on|to|at|through|por) (?:(?:the|la|el|las|los|su|mi|tu|its|their|un|una|esta|este) )*(?:[a-z0-9]+ ){0,3}(?:${ADDRESS}|portal|sitio web|pagina web|paginas? del? (?!(?:inicio|login|contacto|ventas|portada|titulo|creditos|referencias|indice|resumen|introduccion|texto|word|libro|mi|tu|su|\\d)\\b)|web (?:de|del)|website|web ?site|plataforma (?:de|del))|\\b(?:en|on) (?:su|its|their) (?:web|pagina|portal|sitio|site|app)\\b`);
const ON_THE_SITE_RE = /\b(?:en|on) (?:la|el|the) (?:web|pagina|portal|sitio|site)\b/;
const SOCIAL_RE = /\b(?:en|a|on|to) (?:(?:mi|la|el|my|the) )?(?:(?:cuenta|pagina|perfil|muro|account|page|profile) (?:de|on) )?(?:instagram|facebook|linkedin|twitter|tiktok|pinterest|marketplace|mercado ?libre|olx|airbnb)\b/;
const POSTS_RE = /^(?:public|sub|poste|compart|post|upload|share)/;
// «cómprame un cargador», «order ten bearings from whatever store gets them here»
const ORDERS_GOODS_RE = /^(?:compr[ae]n?(?:me|nos|l[oa]s?|mel[oa]s?)?|encarga(?:me|nos)|encargue(?:me|nos)|buy|purchase) (?!venta\b)\S+/;
const ORDERS_FROM_RE = /^(?:order|pid[ea](?:me|nos)?|orden[ae](?:me|nos)?) (?=.*(?:\bfrom (?:the|a|any|whatever|amazon|ebay|walmart)\b|\b(?:store|shipping|delivery|amazon|ebay|mercado ?libre|rappi|pedidos ?ya|uber(?: eats)?|cabify|didi|taxi|pizzas?|hamburguesas?|sushi|a domicilio)\b))/;
const WRITES_TO_RE = /^(?:escrib|contact|avis|respond|mand)\w* (?:(?:a|con) (?:el|la|los|las|mi) |al |con )?(?:landlord|arrendador\w*|veterinari\w*|vendor|contabilidad)\b/;
const ON_PORTAL_RE = /\b(?:in-network|ads manager|portal(?:es)? (?:de|del|inmobiliarios?)|panel del anunciante)\b/;
const WORKS_RE = /^(?:evalu|analiz|filtr|bus(?:c|qu)|revis|cierr|cerr|compar|contact|respond)/;
const DOES_IT_RE = /^(?:agend|reserv|contact|compr)\w*$/;
const PHOTO_RE = /\bfotos?\b|\bfotografia|\bimagen/;
const NOTHING = Object.freeze({ live: false, interactive: false, errand: false, opens: false });

/**
 * @param {string} prompt
 * @returns {{ live: boolean, interactive: boolean, errand: boolean, opens: boolean }}
 *   `live`: the cloud computer does it. `interactive`: without counting a
 *   lookup of public information, that a web search answers as well.
 *   `errand`: where the person may have to sign in. `opens`: it names it.
 */
function readComputerRequest(prompt) {
  const allowed = permittedWebInstruction(prompt);
  if (!allowed.trim()) return NOTHING;
  if (EXAMPLES.some((example) => allowed.includes(example))) return { live: true, interactive: true, errand: true, opens: false };

  const { orders, questions, asks } = readOrders(prompt);
  const given = orders.filter(({ no }) => !no);
  const opens = given.some(({ verb, said }) => (OPENS_RE.test(verb) && COMPUTER_RE.test(said)) || ON_COMPUTER_RE.test(said));
  const visits = given.some(({ verb, said }) => (GOES_RE.test(verb) && (said.includes('«enlace»') || TO_A_SITE_RE.test(said))) || OPENS_AN_APP_RE.test(said) || NAVIGATES_RE.test(said)
    || (SEARCHES_RE.test(verb) && /\ben vivo\b|\blive\b/.test(said)) || ((FILLS_RE.test(verb) || DOES_THERE_RE.test(verb)) && ON_A_SITE_RE.test(said)) || (FILLS_RE.test(verb) && ON_THE_SITE_RE.test(said)) || (POSTS_RE.test(verb) && SOCIAL_RE.test(said)));
  // «quiero comprar ropa para mi boda, ¿qué color me queda?» wants advice, not a purchase.
  const errand = !asks && given.some(({ verb, said, wants }, index) => (REQUESTS_RE.test(verb) && PAPERS_RE.test(said) && !PHOTO_RE.test(said))
    || (!(questions.length && WHICH_OF_THEM_RE.test(said)) && ((SETTLES_RE.test(verb) && BILLS_RE.test(said) && !EDITS_IT_RE.test(said)) || PAYS_RE.test(said))) || ENDS_IT_RE.test(said) || LEAVES_RE.test(said) || RENEWS_RE.test(said) || SIGNS_UP_RE.test(said)
    || (wants && APPOINTMENT_RE.test(said) && OFFICE_RE.test(said))
    || WRITES_TO_RE.test(said) || (WORKS_RE.test(verb) && ON_PORTAL_RE.test(said))
    || (DOES_IT_RE.test(said) && given.slice(0, index).some((before) => SEARCHES_RE.test(before.verb))));
  const buys = !asks && (given.some(({ verb, said }) => (BUYS_RE.test(verb) && GOODS_RE.test(said)) || BUY_IT_RE.test(verb) || ORDERS_GOODS_RE.test(said) || ORDERS_FROM_RE.test(said)
    || (/^(?:reserv|book)/.test(verb) && BOOKED_RE.test(said)) || /^(?:ha[zcg]|realiz|make)\w* (?:un|una|la|mi|a|my) (?:reserva|booking|reservation)\b/.test(said)
    || (APPOINTS_RE.test(verb) && APPOINTMENT_RE.test(said) && !/\bcalendar/.test(said)))
    || (!orders.length && !questions.length && NAMES_OFFERS_RE.test(allowed)));
  const interactive = opens || visits || errand || buys;
  return { live: interactive || given.some(({ said }) => LOOKS_UP_RE.test(said)), interactive, errand, opens };
}

module.exports = { readComputerRequest, EXAMPLE_AUTHENTICATED_TASKS };
