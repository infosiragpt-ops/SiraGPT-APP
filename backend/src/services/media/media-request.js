'use strict';

/**
 * Does this message ask for a NEW picture (or a video, a song, a voice)? One
 * rule for the browser, which can call the image model straight away, and the
 * server, which can force the media tool. Pure: no I/O.
 *
 * Any message that named a picture used to count as an order to create one:
 * «de la imagen que te di, ¿cuál es la respuesta correcta?» drew another
 * picture, and «hazme un chiste» drew a joke (prod 2026-12-23); «dame el
 * resumen del video» forced a video. A picture now needs words that ask for one:
 *   · a creation verb or a wish with a picture («crea una imagen de…»,
 *     «quiero un logo para…»), not «dame la respuesta de la imagen»;
 *   · a drawing verb with something to draw («dibuja un gato»);
 *   · a picture that opens the message («foto de un volcán»);
 *   · a creation verb with a being, a landscape or a vehicle («crea un burro»).
 * A video, a song or a voice needs the same verb over its own noun. Everything
 * else goes to the chat, where the model the user picked reads the conversation
 * and can still use its tools.
 */

const { meantWords, verbMeant } = require('../meant-words');
const { asksOnlyForFormat, changeIn } = require('./picture-format');
const { recalledPictures } = require('./picture-recall');
const { speaksOf3d } = require('./model-request');

const LONGEST = 4000;
// Lower case, no accents, chat shorthand spelled out, and what a picture must
// say taken out of the order («… que diga "¿Listo?"»).
const fold = (text) => meantWords(String(text == null ? '' : text).slice(0, LONGEST)).toLowerCase()
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/"[^"\n]{0,200}"|«[^»\n]{0,200}»|“[^”\n]{0,200}”/g, ' "" ')
  // «en primer plano» frames the picture; it is no floor plan.
  .replace(/\b(?:(?:primer|segundo|medio) planos?|planos? (?:general|medio|americano|cerrado|abierto|picado|contrapicado|detalle|entero|cenital))\b/g, 'encuadre')
  .replace(/\b(?:x|p)q\b/g, 'por que').replace(/\b(?:q|ke)\b/g, 'que').trim();

const all = (...parts) => `(?:${parts.join('|')})`;
// The long lists of nouns are marked once in the text («crea una <imagen> de un
// gato») and the patterns look for the mark. With a whole list inside each
// pattern, the first message read on a page took a tenth of a second.
const nouns = (...parts) => new RegExp(`\\b${all(...parts)}\\b`, 'g');
const marked = (text, list) => text.replace(/[<>]/g, ' ').replace(list, '<$&>');
const unmarked = (text) => text.replace(/[<>]/g, '');
const NOUN = '<[^>]*>';
const PRON = '(?:me|nos|le|les)?';

const CREATE = all('cre(?:a|e|es|as|ar)', 'gener(?:a|e|es|as|ar)', 'ha(?:z|s|ga|gas|gamos|ces|cer|ce(?=me|nos))', 'ase', 'disen(?:a|e|es|as|ar)', 'elabor(?:a|e|es|as|ar)',
  'realiz(?:a|as|ar)', 'realic(?:e|es)', 'prepar(?:a|e|es|as|ar)', 'produ(?:ce|ces|cir|zca|zcas)', 'arm(?:a|e|es|as|ar)', 'construye') + PRON;
const CREATE_EN = '(?:make|create|generate|design|render|produce)(?: me| us)?';
const DRAW = all('dibuj(?:a|e|es|as|ar)', 'pint(?:a|e|es|as|ar)', 'ilustr(?:a|e|es|as|ar)', 'bocet(?:a|ar)', 'caricaturiz(?:a|ar)') + PRON;
const DRAW_EN = '(?:draw|paint|sketch|illustrate)(?: me| us)?';
const WISH = all('(?:quier(?:o|e|emos)|quisiera(?:mos)?|necesit(?:o|a|amos)|dese(?:o|amos))(?: ver| tener)?', 'sorprende(?:me|nos) con', 'me gustaria(?: tener| ver)?',
  '(?:da|dar|de|des)(?:me|nos)', '(?:me|nos) (?:das|pasas|muestras|regalas|mandas|envias)', 'pon(?:me|nos)', 'm(?:ue|o)stra(?:me|nos)', 'ensena(?:me|nos)', 'pasa(?:me|nos)', 'regala(?:me|nos)', 'manda(?:me|nos)', 'envia(?:me|nos)',
  'i want', 'i need', 'i would like', 'i d like', 'give me', 'show me', 'can i (?:have|get)', 'could i (?:have|get)');

const SOCIAL = '(?:facebook|fb|instagram|youtube|twitter|x|linkedin|tiktok|twitch|spotify|discord|whatsapp)';
const TYPOED = '(?:imgaen|imagn|imgen|imajen|imangen|imagne|iamgen|aimgen|imegen)';
const TYPOED_IMAGE = `${TYPOED}(?:es)?`;
const PICTURES = nouns(
  'imagen(?:es|cita)?', TYPOED_IMAGE, 'fotos?', 'fotografias?', 'fotitos?', 'ilustracion(?:es)?', 'dibuj(?:it)?os?', 'logos?', 'logotipos?', 'isotipos?', 'posters?', 'afiches?',
  'cartel(?:es)?', 'flyers?', 'banners?', 'renders?', 'retratos?', 'caricaturas?', 'wallpapers?', 'fondos? de (?:pantalla|escritorio)', 'pinturas?', 'stickers?',
  'pegatinas?', 'avatar(?:es)?', 'iconos?', 'miniaturas?', 'thumbnails?', 'collages?', 'murales', 'mural', 'gra(?:f|ff)itis?', 'bocetos?', 'mandalas?', 'memes?',
  'tatuajes?', 'arte digital', 'pixel art', `portadas? (?:de|para) (?:mi |el |la |un |una )?(?:pagina de |perfil de |canal de )?${SOCIAL}`,
  'portadas? (?:de|para) (?:mi |el |la |un |una )?(?:disco|album|single|cancion|canal|podcast|video|revista)',
  'images?', 'photos?', 'photographs?', 'pictures?', 'drawings?', 'illustrations?', 'paintings?', 'artworks?', 'portraits?', 'sketch(?:es)?', 'cartoons?', 'icons?', 'clip ?arts?',
  `${SOCIAL} (?:covers?|banners?|posts?)`, 'album covers?', 'coloring pages?',
);
const NUMBERS = {
  dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12,
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};
const NUMBER = `(?:\\d{1,2}|${Object.keys(NUMBERS).join('|')})`;
const SOME = `(?:(?:un|una|unos|unas|otr[oa]s?|algun|algun[oa]s?|vari[oa]s|much[oa]s|mas|nuev[oa]s?|a|an|another|some|more|one|new|${NUMBER}|un[ao]? (?:par|serie|coleccion|juego|set) de|a (?:couple|series|set) of)\\s+)`;
const GLUE = 'de|del|la|el|lo|los|las|con|para|por|en|a|al|sobre|que|y|e|o|u|sin|mi|mis|tu|tus|su|sus|este|esta|estos|estas|esto|ese|esa|esos|esas|eso|como|segun|hacia|desde|entre|contra|cada|of|the|with|for|about|from|to|into|in|on|that|this|my|your|his|her|its|and|or|un|una|is|are|es|son';
// Up to three plain words between «una» and «imagen»: «una hermosa imagen».
const ADJ = `(?:(?!(?:${GLUE})\\b)[a-z0-9<>-]+\\s+){0,3}`;
const KIND_OF = '(?:(?:disenos?|propuestas?|opciones|versiones|variantes|idea|modelos?|packs?|sets?|kits?|series?|coleccion(?:es)?) de (?:un |una )?)?';

const NEW_PICTURE = `${SOME}${ADJ}${KIND_OF}${NOUN}`;
const AFTER_VERB = '\\s+(?:(?:por favor|porfa(?:vor)?|please|ahora|ya|tambien|solo)\\s+)?';
const MADE_PICTURE_RE = new RegExp(`^(?:me |nos )?(?:${CREATE}|${CREATE_EN})${AFTER_VERB}(?:${NEW_PICTURE}|${NOUN})`);
// «crea la imagen de un perro», «diseña el logo de mi empresa»; never «haz la
// imagen más grande», which works on the one that exists.
const MADE_THE_PICTURE_RE = new RegExp(`^(?:me |nos )?(?:${CREATE}|${CREATE_EN})\\s+(?:el|la|los|las|the)\\s+${ADJ}${NOUN}(?=\\s+(?:de|del|para|con|of|for|with)\\s+(?:un|una|unos|unas|mi|nuestr[oa]|a|an|my|our)\\b)`);
const WISHED_PICTURE_RE = new RegExp(`^(?:${WISH})${AFTER_VERB}(?:${NEW_PICTURE}|${NOUN}(?=\\s+(?:de|con|of|with)\\s+(?:un|una|unos|unas|a|an|[a-z]+s)\\b))`);
const STYLE = '(?:(?:hiper|foto|super|sur)?realistas?|profesional(?:es)?|minimalistas?|modern[oa]s?|elegantes?|infantil(?:es)?|vintage|retro|antigu[oa]s?|digital(?:es)?|abstract[oa]s?|cinematografic[oa]s?|vectorial(?:es)?|artistic[oa]s?|futuristas?|creativ[oa]s?|colorid[oa]s?|epic[oa]s?|animad[oa]s?|sencill[oa]s?|simples?|detallad[oa]s?|panoramic[oa]s?|vertical(?:es)?|horizontal(?:es)?|cuadrad[oa]s?|publicitari[oa]s?|3d|hd|4k|anime|kawaii|flat)';
const OPENING_PICTURE_RE = new RegExp(`^(?:${SOME}${ADJ})?${KIND_OF}${NOUN}(?:\\s+${STYLE}){0,2}(?=\\s+(?:de|del|para|con|en|estilo|tipo|donde|que|igual|similar|parecid[oa]s?|of|for|with|in|where|showing)\\b)`);
const CARRIED_PICTURE_RE = new RegExp(`^${NEW_PICTURE}`);
const ONLY_PICTURE_RE = new RegExp(`^(${SOME})?${ADJ}${KIND_OF}${NOUN}$`);
const DRAWN_RE = new RegExp(`^(?:me |nos )?(?:${DRAW}|${DRAW_EN})\\s+(.+)$`);

const MOVING = ['videos?', 'video ?clips?', 'clips?(?! ?art\\b)', 'reels?', 'cortometrajes?', 'animacion(?:es)?', 'animations?', '(?:animated )?gifs?', 'trailers?', 'teasers?'];
const VIDEOS = nouns(...MOVING);
const RECORDINGS = nouns(...MOVING, 'cancion(?:es)?', 'musica', 'melodias?', 'instrumental(?:es)?', 'banda sonora', 'pistas? (?:de musica|de audio|musical(?:es)?|instrumental(?:es)?)', 'efectos? de sonido', 'jingles?',
  'temas? musical(?:es)?', 'audios?', 'voz', 'voces', 'narracion(?:es)?', 'locucion(?:es)?', 'podcasts?', 'audiolibros?', 'doblaje', 'songs?', 'music', 'tunes?', 'beats?', 'soundtracks?', 'voice ?overs?');
const MADE_RECORDING_RE = new RegExp(`^(?:me |nos )?(?:${CREATE}|(?:compon(?:e|er|ga|gas)?|grab(?:a|ar|e|es))${PRON}|${CREATE_EN}|compose|record)${AFTER_VERB}(?:${SOME}|(?:el|la|los|las|the)\\s+)?${ADJ}${NOUN}`);
const WISHED_RECORDING_RE = new RegExp(`^(?:${WISH})${AFTER_VERB}${SOME}${ADJ}${NOUN}`);
const CARRIED_RECORDING_RE = new RegExp(`^${SOME}${ADJ}${NOUN}`);
// «quiero crear una canción»: the order is what they wish to do.
const WISH_TO_MAKE_RE = new RegExp(`^(?:(?:yo )?(?:quier(?:o|e|emos)|quisiera(?:mos)?|necesit(?:o|a|amos)|dese(?:o|amos)|me gustaria)|i (?:want|need|would like|d like) to)\\s+(?=(?:${CREATE}|(?:compon|grab)\\w+|${CREATE_EN}|compose|record)\\b)`);

// Beings, landscapes and vehicles: with a creation verb they can only be a
// picture. Things that are also software, texts or crafts stay out («crea un
// modelo», «haz un pastel», «crea una tienda»): the chat decides those.
const THINGS = nouns(
  'gat[oa]s?', 'gatit[oa]s?', 'perr[oa]s?', 'perrit[oa]s?', 'cachorr[oa]s?', 'burr[oa]s?', 'burrit[oa]s?', 'asnos?', 'caballos?', 'yeguas?', 'ponis?', 'cebras?', 'leon(?:es|as?)?', 'tigres?', 'pumas?', 'jaguar(?:es)?', 'panteras?',
  'lob[oa]s?', 'os[oa]s?', 'ositos?', 'zorr[oa]s?', 'conej[oa]s?', 'conejit[oa]s?', 'ardillas?', 'raton(?:es)?', 'hamsters?', 'elefantes?', 'jirafas?', 'monos?', 'gorilas?', 'chimpances?', 'pandas?', 'koalas?', 'canguros?', 'ciervos?', 'venados?', 'vacas?', 'toros?', 'cerd(?:o|a|it[oa])s?', 'ovejas?', 'cabras?', 'llamas?', 'alpacas?',
  'gallinas?', 'gallos?', 'pollitos?', 'patos?', 'patitos?', 'pajar[oa]s?', 'pajarit[oa]s?', 'aves?', 'aguilas?', 'buhos?', 'lechuzas?', 'colibri(?:es)?', 'loros?', 'pinguinos?', 'flamencos?', 'condor(?:es)?', 'peces', 'pez', 'tiburon(?:es)?', 'ballenas?', 'delfin(?:es)?', 'pulpos?', 'medusas?', 'tortugas?', 'ranas?', 'sapos?', 'serpientes?', 'cocodrilos?', 'lagartos?', 'mariposas?', 'abejas?', 'aranas?', 'dinosaurios?',
  'dragon(?:es)?', 'unicornios?', 'sirenas?', 'hadas?', 'duendes?', 'elfos?', 'gnomos?', 'fantasmas?', 'zombis?', 'zombies?', 'vampir[oa]s?', 'extraterrestres?', 'aliens?', 'ogros?', 'fenix', 'pegaso', 'centauros?', 'minotauro',
  'astronautas?', 'princesas?', 'principes?', 'samurais?', 'ninjas?', 'vikingos?', 'piratas?', 'payasos?', 'superheroes?', 'superheroinas?', 'brujas?',
  'cats?', 'kittens?', 'dogs?', 'pupp(?:y|ies)', 'donkeys?', 'horses?', 'lions?', 'tigers?', 'wol(?:f|ves)', 'bears?', 'fox(?:es)?', 'rabbits?', 'bunn(?:y|ies)', 'birds?', 'eagles?', 'owls?', 'elephants?', 'giraffes?', 'monkeys?', 'cows?', 'pigs?', 'sheep', 'ducks?', 'penguins?', 'fish', 'sharks?', 'whales?', 'dolphins?', 'turtles?', 'frogs?', 'snakes?', 'butterfl(?:y|ies)', 'dinosaurs?', 'dragons?', 'unicorns?', 'mermaids?', 'fair(?:y|ies)', 'ghosts?', 'vampires?', 'astronauts?', 'princess(?:es)?', 'knights?', 'pirates?', 'clowns?', 'superhero(?:es)?', 'witch(?:es)?',

  'paisajes?', 'atardecer(?:es)?', 'amanecer(?:es)?', 'puestas? de sol', 'bosques?', 'playas?', 'montanas?', 'volcan(?:es)?', 'cascadas?', 'desiertos?', 'selvas?', 'galaxias?', 'auroras? boreal(?:es)?', 'arcoiris', 'castillos?', 'ciudad(?:es)? (?:futurista|submarina|perdida|medieval|cyberpunk|flotante)s?',
  'autos?', 'carros?', 'coches?', 'camionetas?', 'motos?', 'motocicletas?', 'bicicletas?', 'avion(?:es)?', 'helicopteros?', 'barcos?', 'veleros?', 'naves? espacial(?:es)?', 'cohetes?', 'trenes', 'tren', 'ramos? de flores', 'flor(?:es)?', 'rosas?', 'girasol(?:es)?',
  'landscapes?', 'sunsets?', 'sunrises?', 'forests?', 'beach(?:es)?', 'mountains?', 'volcano(?:es)?', 'waterfalls?', 'galax(?:y|ies)', 'castles?', 'cars?', 'motorcycles?', 'spaceships?', 'airplanes?', 'boats?', 'flowers?',
);
const BEFORE_NOUN = '(?:gran|hermos[oa]s?|bonit[oa]s?|lind[oa]s?|tiern[oa]s?|adorables?|pequen[oa]s?|enormes?|gigantes?|feroz|feroces|viej[oa]s?|misterios[oa]s?|majestuos[oa]s?|buen|super|mini)\\s+';
const MADE_THING_RE = new RegExp(`^(?:me |nos )?(?:(?:${CREATE})${AFTER_VERB}(?:un|una|unos|unas|${NUMBER})\\s+(?:${BEFORE_NOUN})?|(?:${CREATE_EN})\\s+(?:a|an|${NUMBER})\\s+(?:(?!(?:${GLUE})\\b)[a-z<>-]+\\s+){0,3})${NOUN}(.*)$`);
const EN_NOUN_FOLLOWS_RE = /^\s+(?!(?:in|on|with|at|by|near|under|over|and|that|who|wearing|riding|eating|running|flying|sitting|standing|playing|sleeping|holding|made|from|for|as)\b)[a-z]+/;

// ── What takes the request somewhere else ─────────────────────────────────
const ONLY_WRITTEN_RE = /\bbocetos? (?:de|del) (?:(?:mi|un|una|el|la) )?(?:discurso|carta|tesis|informe|ensayo|proyecto|plan|articulo)\b|\b(?:retrato|caricatura) (?:psicologic|escrit)[oa]\b|\bposters? (?:cientific|academic)o\b|\ben \d+ palabras\b|\bin words\b|\bdraw (?:an? )?(?:conclusions?|comparison|parallels?|line between|up)\b|\bsketch an outline\b/;
const NOT_A_PICTURE_RE = /\bdibujos? (?:tecnicos?|animados?)\b|\b(?:la|foto o la) (?:ilustracion|fotografia) (?:en|francesa|espanola|y sus|como|digital)\b|^(?:que es|define) la (?:ilustracion|fotografia)$|\bimagen\s+(?:clara|completa|general|global|real)\s+(?:de|del|sobre)\s+(?:(?:l[ao]s?|el|mi|tu|su|nuestr[oa]|est[ea]|una?)\s+)?(?:situacion|contexto|temas?|asunto|mercado|problemas?|proyecto|empresa|negocio|sector|pais|economia|realidad|panorama|caso|proceso|estado|curso)\b|\b(?:fotos?|imagen(?:es)?)\s+(?:tuyas?|de ti)\b|\b(?:photo|picture|image) of you(?:rself)?\b|\bimagen(?:es)?\s+(?:corporativa|mental|literaria|poetica|sensorial|publica|personal|profesional|institucional|propia|positiva|negativa|de marca|de docker|docker|iso|de disco|del sistema|de contenedor|de linux|de ubuntu)\b|\b(?:buena|mala|mejor)\s+imagen\b(?!\s+de\s+un)|\bdocker image|\bcaballo de troya\b/;
// How it has to be made, never what it shows: «un hombre escribiendo código» and
// «letras doradas» are pictures.
const CODE_RE = new RegExp(`\\b${all(
  'html', 'css', '(?:codigo|code|animated|inline|etiqueta|tag) (?:de |del |en )?svg', 'svg (?:animad[oa]|animated|code|codigo|inline)', 'javascript', 'typescript', 'react', 'p5', 'three ?js', 'ascii', 'latex', 'tikz', 'matplotlib', 'figma', 'autocad', 'dxf', 'docker', 'excalidraw', 'en texto', 'con caracteres',
  '(?:en|in|con|with|using|usando|como|as) (?:un |a |codigo )?(?:python|java|codigo|code|script|canvas|scratch|unity|mermaid)', '(?:codigo|code|script) (?:de|del|para|for|of|en|in|python|java)',
  'codigos? qr', 'qr(?: codes?)?', 'bar ?codes?', 'mermaid (?:diagrams?|charts?|graphs?|flowcharts?|code)', '(?:con|with) (?:letras|letters|emojis)$')}(?!\\w)`);
const INTO_A_FILE_RE = /\b(?:en|al|a|dentro de|into|in|to)\s+(?:el|la|un|una|mi|este|esta|the|my|this)?\s*(?:word|docx?|excel|xlsx|power ?point|pptx?|presentacion|diapositivas?|laminas?|documento|informe|tesis|pdf|hoja de calculo)\b/;
const CRAFT_OR_TEXT_RE = /\b(?:casero|casera|reciclad[oa]s?|hidraulic[oa]|bicarbonato|receta|poderes|sonoro|de compras|admisorio|directoral|de apertura|calculator|checklist|schedule|agreement|recipe|curry|al (?:horno|olivo|vapor|ajillo)|a la (?:naranja|brasa|cazadora|parrilla|plancha|olla)|en (?:su jugo|salsa|escabeche)|con arroz|para \d+ personas)\b|\b(?:con|de|en)\s+(?:plastilina|botellas?|palitos?|papel|origami|globos?|crochet|fieltro|goma eva|foami|carton|lego|tela|madera|arcilla|masa)\b|\b(?:novela|cuento|historia|poema|cancion|chiste|adivinanza|fabula|receta|juego|videojuego|rol|dnd|partida|campana|palabras|parrafos?|lineas de texto|paso a paso|app|aplicacion|web|bot|sistema|programa)\b/;
// Drawings that carry data, geometry or structure: an image model gets the
// numbers and the labels wrong; the chat has charts, diagrams and formulas.
const TECHNICAL_RE = /\b(?:grafic[oa]s?|curvas?|funcion(?:es)?|ecuacion(?:es)?|diagramas?|esquemas?|mapas? (?:conceptual(?:es)?|mental(?:es)?|de|del)(?! tesoro)|organigramas?|flujogramas?|cuadros?(?! (?:al|de una?|abstracto)\b)|tablas?(?! de (?:surf|skate|snowboard|picar))|planos?|circuitos?(?! de carreras)|triangulos?|cuadrados?|rectangulos?|circulos?|poligonos?|angulos?|rectas?|vector(?:es)?|ejes?|parabolas?|moleculas?|estructuras?|atomos?|arbol(?:es)? (?:genealogico|binario|de decision|de problemas)|lineas? de tiempo|histogramas?|datos|ventas|resultados?|respuestas?|wireframes?|interfaz|proceso|ciclo|flowcharts?|charts?|graphs?|plots?|curves?|triangles?|circles?|squares?|mind ?maps?|timelines?|diagrams?|tables?|circuits?)\b/;
// «una oficina con gráficos» shows an office, «un profesor explicando una
// ecuación», a teacher: only what comes first counts.
const SUBJECT_RE = /^(?:[a-z0-9]+ ){0,2}?(?:de|del|of) (.+?)(?= (?:con|que|en|sobre|junto|frente|with|that|on|in|[a-z]+(?:ando|iendo|yendo)|[a-z]{3,}ing) |$)/;
const mainlyShows = (shows) => SUBJECT_RE.exec(shows.trim())?.[1] || shows;
// The description lives in the conversation, not in the message.
const FROM_CONTEXT_RE = /\b(?:esto|eso|aquello|ello|lo (?:que|anterior|mismo|de arriba|de antes)|anterior(?:es)?|de arriba|(?:este|esta|ese|esa|estos|estas|esos|esas|el|la|del|mi|tu|su)\s+(?:texto|historia|cuento|poema|resumen|respuesta|informe|parrafo|personaje|descripcion|idea|conversacion|tema|explicacion|contenido|articulo|documento|archivo|pdf|word|guion|prompt|capitulo|tarea|ejercicio|informacion|info|datos)|(?:est[aeo]s?|es[aeo]s?)\s+(?:empresa|negocio|marca|producto)s?|(?:me|nos) (?:diste|dijiste|explicaste|contaste)|this|that|it|the (?:text|story|poem|summary|answer|description|character|document|above))\b/;
const LIKE_THE_LAST_RE = /^\s*(?:mas|menos|mejor|igual|parecid[oa]s?|similar(?:es)?|diferentes?|distint[oa]s?|iguales|like|similar|different|better|bigger|smaller)\b/;

// ── A text answer is wanted ───────────────────────────────────────────────
// «que sonría», «que no se vea la marca», «que todo sea azul» order; «qué
// monte es ese» and «qué dice» ask.
const ORDERED = all('(?:\\w*(?:tenga|ponga|venga|zca|haga|diga|traiga|caiga|salga|cluya)|(?:ent|enc|at|ext)ienda|ria|sea|este|vea|haya|vaya|sonria|corra|coma|beba|lea|duerma|cubra|abra|suba|una|escriba|reciba|parta|viva|pida|siga|vuelva|mueva|resuelva|sienta|divida|cierre|mire|baile|cante|hable|llore|cambie|use|resalte|brille|note|quede|lleve|muestre|coloque|toque|abrace|camine|vuele|juegue|cargue|sujete|agarre|levante|destaque|flote|cuelgue|apunte|salude|grite|combine|ocupe|falte|sobre|quite|agregue|elimine|borre|mejore|aclare|oscurezca|ilumine|pinte|dibuje|represente|refleje|transmita|proyecte|luzca|encaje|resulte|rodee|acompane|imite|simule|celebre|pese|mida|cuente|llene|complete|cruce|gire|incline|acerque|aleje|centre|alinee)n?', 'vista(?= (?:de|un|una|traje|ropa|terno|uniforme|camisa|vestido)\\b)');
const QUESTION_RE = new RegExp(`^(?:(?:y|pero|entonces|and|so|but)\\s+)?(?:(?:a|de|en|con|desde|hasta|sobre|segun)\\s+)?(?:que\\b(?!\\s+(?:(?:(?:ya|tambien|solo|solamente|tod[oa]s?|nadie|nada|siempre)\\s+)?(?:(?:no|nunca)\\s+)?(?:(?:se|me|te|le|les|lo|la|los|las)\\s+)?${ORDERED}|el|la|los|las|mi|mis|su|sus)\\b)|cual(?:es)?\\b|cuando\\b|donde\\b|quien(?:es)?\\b|cuant[oa]s?\\b|por ?que\\b|para que\\b|como\\s+(?:se|puedo|podria|hago|hacer|crear|creo|funciona|es|son|esta|estan|quedo|quedaria|te|lo|la|le|dibujo(?! animado)|dibujar|puede|debo|saber)\\b|what|which|how|why|when|where|who|whose)\\b`);
// «está muy oscura» is a remark; «¿está bien?» is a question.
const YES_NO_RE = /^(?:(?:y|pero|entonces|and|so|but)\s+)?(?:es|son|esta|estan|hay|tiene|sera|seria|is|are|does|do|did)\b/;
const ANSWER_VERB = '(?:resuelv|resolv|respond|respuest|contest|explic|dime|digame|decime|indic|calcul|resum|redact|escrib|describ|analiz|analic|traduc|transcrib|leer?me|lee\\b|cuent|investig|busc|averigu|compar|corrig|correg|revis|verific|comprueb|identific|extra|enumer|menciona|defin|desarroll|demuestr|justific|evalu|opin|recomiend|suger|sugier|aconsej|ayud|interpret|soluc|solve|answer|explain|tell|describe|write|summar|translat|read|find|search|calculat|check|compare|help|list (?:the|all|some))';
const ANSWER_LEAD_RE = new RegExp(`^(?:me |nos )?(?:${ANSWER_VERB})`);
const ANSWER_THING_RE = /\b(?:respuestas?|resultados?|solucion(?:es)?|explicacion|significado|alternativa correcta|opcion correcta|clave correcta|ejercicios?|preguntas?|problemas?|tareas?|deberes|examen|answers?|solution|exercises?|homework|questions?)\b/;
const TO_TEXT_RE = /\b(?:a|en|como|to|into|as)\s+(?:un |una |el |la )?(?:texto|word|docx?|excel|xlsx?|csv|pdf|tabla|lista|text|table|list|spreadsheet|html|codigo|json|markdown)\b/;
const GIVEN_PICTURE_RE = /\b(?:que|qu|q|qie|k|ke)\s+(?:yo\s+)?(?:te|les|le)?\s*(?:di|doy|envie|mande|pase|adjunte|subi|comparti|mostre|puse|enviado|adjuntado)\b|\b(?:adjunt[oa]|subid[oa]|enviad[oa])\b|\bi (?:sent|gave|attached|uploaded|shared)\b/;

const TOPIC_RE = /\b(?:resumen|historia|precios?|tips|consejos|medidas|analisis|ensayo|siglo|edad media|renacimiento|en francia|que es|quien es|no (?:se|me|aparece|carga|sale|funciona|abre)|se (?:borr|perd)\w+|summary|history|meaning|principles|release form|frame size|designer|brief)\b/;
const OTHER_THING_RE = /\b(?:videos?|videoclips?|clips?|reels?|animacion(?:es)?|audios?|podcasts?|cancion(?:es)?|musica|melodias?|word|docx?|excel|xlsx?|ppt|pptx|power ?point|presentacion(?:es)?|diapositivas?|pdf|documentos?|informes?|ensayos?|tablas?|textos?|cuentos?|poemas?|historias?|descripcion(?:es)?|resumen|guion|prompts?|captions?|web|pagina|app|codigo|songs?|documents?|reports?|slides?|presentation|spreadsheet|story|poem|essay)\b/;

const POLITE = all('por favor', 'porfa(?:vor|s|is|vorcito)?', 'please', 'pls', 'plis', 'hola+', 'hello', 'hi', 'hey', 'oye', 'buenas(?: tardes| noches)?', 'buenos dias', 'ok(?:ay|ey)?', 'vale', 'listo', 'bien', 'bueno', 'perfecto', 'genial', 'excelente', 'gracias', 'thanks', 'si', 'yes', 'ahora', 'now', 'ya', 'entonces', 'luego', 'despues', 'then',
  'primero', 'tambien', 'also', 'ademas', 'solo', 'solamente', 'just', 'mejor', 'y', 'e', 'and', 'pero', 'but', 'sino', 'a ver', 'sira(?:gpt)?', 'profe(?:sor|sora)?', 'amig[oa]', 'quier(?:o|e) que', 'necesito que', 'quisiera que', 'me gustaria que', 'i want you to', 'i need you to', 'd like you to',
  '(?:me |nos )?(?:puedes|podrias|puede|podria|podes)', 'can you', 'could you', 'would you', 'will you', '(?:me )?ayud(?:a|ame|as)(?: a| con)?', 'help me(?: to)?', 'ayudar(?:me|nos)?(?: a| con)?', 'vamos a', 'let s', 'intenta', 'trata de', 'es que');
const LEAD_RE = new RegExp(`^(?:${POLITE})\\s+`);
const ASKED_INSIDE_RE = /\b(?:que dice|cual|cuant[oa]|por que|para que|como se|what|which|how)\b/;
const DOES_SOMETHING_RE = /^\s+(?:que|para que)\s+(?:me|te|haga|venda|responda|automatice|funcione|sirva)\b/;
const REFUSED_RE = /^(?:(?:pero|y|ya|por favor|yo|and|but|please)\s+)*(?:no|nunca|jamas|tampoco|ni|deja de|dejes de|evita|sin|don t|dont|do not|never|stop|without)\b/;
// «para mi cafetería necesito un logo», «en estilo anime dibuja un gato»,
// «que un perro esté volando crea un video».
const CONTEXT_FIRST_RE = new RegExp(`^(?:(?:que|de) un[oa]?s?|que (?:haya|aparezcan?|salgan?)|para|con|en|sobre|a|segun|usando|bas(?:ad[oa]|andote)|a partir|de acuerdo|tomando|soy|tengo|somos|estoy|vendo|abri|in|for|with|using|based|i am|i m|i have)\\b(?:\\s+(?!(?:${CREATE}|${CREATE_EN}|${DRAW}|${DRAW_EN}|${WISH})\\b)[a-z0-9"]+){1,14}\\s+(?=(?:${CREATE}|${CREATE_EN}|${DRAW}|${DRAW_EN}|${WISH})\\b)`);

const EMPTY_WORD_RE = new RegExp(`^(?:${GLUE}|por|favor|porfa\\w*|please|pls|gracias|thanks|ahora|ya|now|bonit[oa]s?|lind[oa]s?|hermos[oa]s?|buen[oa]s?|profesional(?:es)?|increibles?|nice|beautiful|cool|me|se|muy|mas|very|calidad|alta|hd|4k|\\d+)$`);

function clausesOf(text) {
  return text
    .replace(/(\d)[.,](\d)/g, '$1 $2')
    .split(/[\n.;:!?¿¡()]+|,|\s+(?:sino|luego|despues|then|ademas)\s+|\s+(?:y|e|and|pero|but|o|or)\s+(?=\S)/)
    .map((clause) => clause.replace(/[^a-z0-9" -]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\s(?:por favor|porfa\w*|please|gracias|thanks)$/, ''))
    .filter(Boolean);
}

function withoutLead(clause) {
  let text = clause;
  for (let i = 0; i < 6; i += 1) {
    const next = text.replace(LEAD_RE, '');
    if (next === text) break;
    text = next;
  }
  return text;
}

const ORDER_RE = new RegExp(`^(?:me |nos )?(?:${CREATE}|${CREATE_EN}|${WISH})\\b`);
const REFUSED_ORDER_RE = new RegExp(`^(?:no|don t|do not)\\b.*\\b(?:${CREATE}|${CREATE_EN}|${WISH})\\b`);
const ORDERED_THING_RE = new RegExp(`^(?:me |nos )?(?:${CREATE}|${CREATE_EN}|${WISH})\\s+(?:${SOME}|(?:el|la|los|las|the)\\s+)[a-z]{3,}`);
const ANSWER_ORDER_RE = new RegExp(`^(?:me |nos )?(?:${CREATE}|${WISH}|pon|saca|obten|completa|termina)\\b`);
const LOOSE_DRAW_RE = /^(?:me |nos )?(?:pint|paint|ilustr|illustrat)/;
const SOMETHING_RE = new RegExp(`^(?:a )?${SOME}`);
const ENGLISH_ORDER_RE = new RegExp(`^(?:me )?(?:${CREATE_EN})\\b`);

/** What a drawing verb or a creation verb with a being asks to see, or null. */
function subjectIn(text) {
  const drawn = DRAWN_RE.exec(text);
  if (drawn) {
    const object = drawn[1];
    if (/^(?:esto|eso|this|that|it)\b/.test(object)) return '';
    // «pinta la celda», «ilustra el concepto»: only «pinta un…» is a picture.
    if (LOOSE_DRAW_RE.test(text) && !SOMETHING_RE.test(object)) return null;
    return TECHNICAL_RE.test(object) || /\b(?:ejemplos?|cuentos?|conceptos?)\b/.test(object) ? null : object;
  }
  const made = MADE_THING_RE.exec(marked(text, THINGS));
  const rest = made && unmarked(made[1]);
  if (!made || CRAFT_OR_TEXT_RE.test(rest) || DOES_SOMETHING_RE.test(rest)) return null;
  return ENGLISH_ORDER_RE.test(text) && EN_NOUN_FOLLOWS_RE.test(rest) ? null : text;
}

/** The order for a picture inside one clause: what it must show, or null. */
function pictureIn(clause, { first, carried, question }) {
  for (const text of new Set([clause, clause.replace(CONTEXT_FIRST_RE, '')])) {
    const read = marked(text, PICTURES);
    const named = MADE_PICTURE_RE.exec(read) || MADE_THE_PICTURE_RE.exec(read) || WISHED_PICTURE_RE.exec(read) || (carried && CARRIED_PICTURE_RE.exec(read));
    if (named) return { shows: unmarked(read.slice(named[0].length)), named: true, text };
    const subject = subjectIn(text);
    if (subject !== null) return { shows: subject, text };
  }
  // «foto de un volcán»: the picture opens the message and nothing asks about it.
  if (!first || question || TOPIC_RE.test(clause) || ANSWER_THING_RE.test(clause) || GIVEN_PICTURE_RE.test(clause) || ASKED_INSIDE_RE.test(clause)) return null;
  const read = marked(clause, PICTURES);
  const opened = OPENING_PICTURE_RE.exec(read);
  return opened && { shows: unmarked(read.slice(opened[0].length)), named: true, opened: true, text: clause };
}

// «de la imagen que te di, cuál es…», written without a pause.
const ABOUT_PICTURE_RE = new RegExp(`^(?:de|en|con|segun|sobre|viendo|mirando|from|in|on|about|with)\\s+(?:l[ao]s?|el|est[ae]s?|es[ae]s?|mi|the|this|that|my)\\s+(?:[a-z]+\\s+)?(?:${NOUN}|(?:captura|screenshot|pantallazo)\\b)(.*)$`);
const ASKED_ABOUT_IT_RE = new RegExp(`\\b(?:cual(?:es)?|cuant[oa]s?|quien(?:es)?|donde|por ?que|como (?:se|es|puedo|hago)|que (?:dice|es|son|significa|hay|ves|se ve|respuesta|alternativa|opcion|valor|numero)|what|which|how|why|who|where|${ANSWER_VERB})`);

/** This clause wants an answer in words. */
function wantsWords(clause, question) {
  return QUESTION_RE.test(clause) || (question && YES_NO_RE.test(clause)) || ANSWER_LEAD_RE.test(clause) || TO_TEXT_RE.test(clause)
    || (ANSWER_ORDER_RE.test(clause) && ANSWER_THING_RE.test(clause)) || ASKED_ABOUT_IT_RE.test(ABOUT_PICTURE_RE.exec(marked(clause, PICTURES))?.[1] || '');
}

const NONE = Object.freeze({ asks: false, direct: false, bare: false });

/**
 * @returns {{asks: boolean, direct: boolean, bare: boolean}}
 *   asks    the message asks for a new picture, perhaps among other things.
 *   direct  it asks for nothing else and describes the picture by itself: no
 *           model has to read the conversation before drawing it.
 *   bare    the whole message is «una imagen»: worth asking, not drawing.
 */
function pictureRequest(text) {
  const raw = fold(text);
  const question = /[?¿]/.test(raw);
  const clauses = clausesOf(raw);
  let picture = null;
  let other = false;
  let carried = false;
  clauses.forEach((clause, index) => {
    if (REFUSED_RE.test(clause)) { carried = REFUSED_ORDER_RE.test(clause); return; }
    const body = withoutLead(clause);
    const found = !picture && pictureIn(body, { first: index === 0, carried, question });
    if (found && !NOT_A_PICTURE_RE.test(found.text) && !ONLY_WRITTEN_RE.test(found.text) && !CODE_RE.test(found.text) && !INTO_A_FILE_RE.test(found.text)) {
      picture = { ...found, index };
      carried = true;
      return;
    }
    const order = ORDER_RE.test(body);
    if (wantsWords(body, question) || INTO_A_FILE_RE.test(body)
      || ((order || carried) && OTHER_THING_RE.test(body) && !/^(?:que|con|en|para|de)\b/.test(body))
      // «dame la receta del ceviche y una imagen del plato»: the recipe too.
      || (!picture && ORDERED_THING_RE.test(body))) other = true;
    if (order) carried = true;
  });
  if (!picture && clauses.length === 1) {
    const only = ONLY_PICTURE_RE.exec(marked(withoutLead(clauses[0]), PICTURES));
    if (only) return /^(?:otr[oa]s?|another|mas|more)\b/.test(only[1] || '') ? { asks: true, direct: false, bare: false } : { asks: false, direct: false, bare: true };
  }
  // «foto de mi cuaderno, resuelve el 3» describes what the user attached.
  if (!picture || (picture.opened && other)) return NONE;
  const described = [picture.shows, ...clauses.slice(picture.index + 1)].join(' ');
  const says = described.split(' ').some((word) => word && word !== '""' && !EMPTY_WORD_RE.test(word)) || /""/.test(described);
  // «¿puedes crear imágenes?» asks what the chat can do.
  if (question && !says) return NONE;
  return {
    asks: true,
    bare: false,
    direct: says && !other && String(text).length <= LONGEST && !LIKE_THE_LAST_RE.test(picture.shows) && !FROM_CONTEXT_RE.test(picture.shows)
      && !GIVEN_PICTURE_RE.test(described) && !(picture.named && TECHNICAL_RE.test(mainlyShows(picture.shows))),
  };
}

const COUNTS = {
  'un par de': 2, 'a couple of': 2, ...NUMBERS,
  varias: 3, varios: 3, algunas: 3, algunos: 3, multiples: 3, diferentes: 3, distintas: 3, distintos: 3, several: 3, multiple: 3, different: 3,
};
const COUNT = `\\d{1,2}|${Object.keys(COUNTS).join('|')}`;
// «tres hermosas imágenes», «5 diferentes versiones», but in «9:16 y tres imágenes» the count is three.
const COUNTED = `(?:(l[ao]s|est[ao]s|es[ao]s|mis|tus|sus|the|these|those|my|your) )?(${COUNT}) (?:(?:diferentes|distint[oa]s|different) |(?!(?:${COUNT}) )[a-z]+ )?`;
const VERSIONS_RE = new RegExp(`\\b${COUNTED}(?:versiones|variaciones|variantes|opciones|propuestas|versions|variations|options)\\b`);
const FIRST_PICTURE_RE = new RegExp(`(?:\\b${COUNTED}(?:de )?)?${NOUN}`);
// Each slide of a carousel and each page of a comic is a picture.
const ASKS_FOR = `(?:${CREATE}|${CREATE_EN}|${WISH}|${DRAW}|${DRAW_EN}|pid(?:o|amos)|pedir(?:te|le|les)?|ocup(?:o|amos)|busc(?:o|amos)|requier(?:o|e|emos)|solicit(?:o|amos)|queria(?:mos)?|necesitaria(?:mos)?|(?:ayud[a-z]*|help(?: me| us)?) (?:con|with))`;
const SOME_MORE = '(?:(?:me|nos|otr[oa]s|un[oa]s|sol[oa]s?|solamente|como|al menos|minimo|maximo|hasta|tambien|ademas|ahora|urgente|por favor|porfa(?:vor)?|please|only|just|about|at least|also) )*';
const ORDERED_SET_RE = new RegExp(`\\b${ASKS_FOR} ${SOME_MORE}(?:${COUNT}) (?:(?!(?:${COUNT}) )[a-z]+ )?(?:de )?${NOUN}`);
const THE_ONES_THERE_RE = /\b((?:con|with|using|usando|us[ae]|teng[oa]|tenemos|have|partir de|basad[oa]s? en|inspirad[oa]s? en|segun|from|aqui (?:esta|va|tienes|te dejo)|te (?:mando|envio|paso|dejo|adjunto|comparto)|adjunto|subi) (?:est[ae]|es[ae]|mi|el|la|tu|su|this|that|my|the)|(?:de|of) (?:est[ae]|es[ae]|this|that)) <([^>]*)>/g;
const HELPS_RE = /\b(?:ayud[a-z]*|help(?: me| us)?) $/;
/** «con esta foto hazme 5 imágenes», «ya tengo el logo, hazme 3 flyers»: what is there is not what they count. In «hazme el flyer, quiero 2 fotos», «en la imagen quiero 2 iconos» they go in it. */
function withoutTheOnesThere(read) {
  const order = read.search(ORDERED_SET_RE);
  const there = read.slice(0, Math.max(order, 0));
  return there.replace(THE_ONES_THERE_RE, (said, of, piece, at) => (HELPS_RE.test(there.slice(0, at)) ? said : `${of} ${piece}`)) + read.slice(there.length);
}
const PIECE_BY_PIECE_RE = new RegExp(`\\b(?:carrusel|carousel|comic|historieta)\\b.{0,40}? (?:de|en|con|of|with) ()(${COUNT}) (?:laminas|slides|imagenes|fotos|publicaciones|posts|paginas|images|photos|pages)\\b`);

/** «una tele de 32", quiero 3 fotos, y otra de 50"»: inches, and nothing is said between them. */
function withoutInches(text) {
  let isOpen = false;
  return text.replace(/\d?["“”«»]/g, (mark) => {
    if (/\d"/.test(mark) && !isOpen) return `${mark[0]} `;
    isOpen = /["“«]$/.test(mark) && !isOpen;
    return mark;
  });
}

// «24 x 36 poster», «12 inch poster», «8 ft banner»: its size. «3 color logo», «2 sided flyer»: how that one is, and in «3 color posters» there may be three.
const ITS_SIZE_RE = /\b\d{1,3}(?:[.,]\d{1,2})?\s?(?:x|×|by)\s?\d{1,3}(?:[.,]\d{1,2})?\b/g;
const ITS_LENGTH_RE = new RegExp(`\\b(?:${COUNT})(?: \\d{1,2})?[ -]?(?:inch(?:es)?|ft|feet|foot|cm|mm|px|pixels?) (?=[a-z<])`, 'g');
const HOW_IT_IS_RE = new RegExp(`\\b(?:${COUNT})[ -](?:sided?|colou?rs?|tones?|toned|folds?|panels?|pages?|ply|layers?|stars?|parts?|steps?|days?|hours?|weeks?|months?|years?|minutes?|lines?|words?|letters?|persons?) (?=(?:[a-z]+ )?<[^>]*[^s>]>)`, 'g');
// «a 2.5 flyer», «1/4 pollo flyer», «gaseosa 1,5 lt afiche», «$14.99 flyer», «pedidos 300 123 45 67 imagen»: that last figure is part of another one.
const PART_OF_A_FIGURE_RE = /\b\d[\d.,]*[$€]|(?:[$€]|\bs\/\.?) ?\d[\d.,]*|(?:\+ ?)?\b\d{2,4}(?:[ -]\d{2,4}){2,}\b|\b\d+[./]\d+\b|\b\d+,\d+(?= ?(?:lt?s?|litros?|ml|kg|kilos?|km|m|mts?|metros?|cm|mil|k|soles|pesos|dolares|euros)\b)/g;
const withoutItsMeasures = (words) => unmarked(marked(words.replace(ITS_SIZE_RE, ' ').replace(ITS_LENGTH_RE, ' '), PICTURES).replace(HOW_IT_IS_RE, ''));

/**
 * How many pictures the message asks for («tres imágenes», «un par de logos»),
 * or null. «Una foto de varias personas» and «ponle dos pájaros» count what is
 * in the picture, and «une las tres fotos» the ones there are.
 */
const OFFER = '\\b(?:2 ?x ?1|3 ?x ?[12]|4 ?x ?[1-3]|5 ?x ?[1-4]|6 ?x ?[1-5])\\b';
const PIECE_OF_OFFERS_RE = /\b(?:flyer|flayer|volante|afiche|poster|cartel|letrero|post|publicacion|historia|estado|story|anuncio|imagen)/;
/** «un flyer 2x1 en pizzas y otro 3x2 en alitas», «2 posts: martes 2x1, jueves 3x2»: one for each offer. */
function eachItsOffer(words) {
  const [piece] = words.match(PIECE_OF_OFFERS_RE) || [];
  const offers = new Set(words.match(new RegExp(OFFER, 'g'))).size;
  if (!piece || offers < 2) return 0;
  if (offers === 2 && new RegExp(`\\b(?:2|dos) ${piece}`).test(words)) return 2;
  const told = words.split(new RegExp(`\\b${piece}\\w*|\\b(?=otr[oa]\\b)`)).slice(1);
  if (told.filter((part) => new RegExp(OFFER).test(part)).length !== offers) return 0;
  return offers + told.filter((part) => /^otr[oa] \S/.test(part) && !new RegExp(OFFER).test(part)).length; // «… y otro 50% off»
}
// «cambia el color en 4 versiones», «ponle otro fondo, 3 opciones», «ponme un terno 4 fotos diferentes»: so many results,
// and not «ponle 3 opciones de pago» nor «agrega 4 fotos de mis platos», which go in the picture.
const VERSIONS_OF_IT_RE = new RegExp(`(?<put>\\b(?:pon|agreg|anad|inclu|coloc|escrib|add|put|write)[a-z]* (?:otr[oa]s? )?)?\\b(?<count>${COUNT}) (?:(?:diferentes|distint[oa]s|nuevas|different|new) )?(?<of>versiones|variaciones|variantes|opciones|propuestas|alternativas|versions|variations|options|fotos|imagenes|photos|pictures|images)(?<other> (?:diferentes|distint[oa]s|different))?(?: (?:por favor|porfa(?:vor)?|please|para (?:elegir|escoger)|to choose))*(?= ?(?:$|[,.;:!)]| (?:y|and|una|uno|con cada|one)\\b))`, 'g');
const PUTS_ME_RE = /(?:^|[,.;] ?| )(?:pon(?:me|nos|er(?:me|nos))|cambia(?:me|nos)|viste(?:me|nos)|put (?:me|us)) (?=\S+ )/;
const CHANGES_IT_RE = /^(?:(?:ahora|por favor|porfa|please|y|ok) )*(?:cambi|quit|borr|elimin|corrig|reemplaz|change|remove|replace)/; // «cambia el fondo, 4 imágenes»
function versionsOfIt(message) {
  const line = fold(String(message ?? '').split('\n').map((one) => one.trim()).filter(Boolean).join(', ')).replace(/\s+/g, ' ');
  const putsMe = line.search(PUTS_ME_RE);
  const onlyChanges = CHANGES_IT_RE.test(line);
  for (const { groups: { put, count, of, other }, index } of line.matchAll(VERSIONS_OF_IT_RE)) {
    const isOfPhotos = /^(?:foto|imagen|photo|picture|image)/.test(of);
    if (put || (isOfPhotos && !other && !(putsMe >= 0 && putsMe < index) && !(onlyChanges && /, $/.test(line.slice(0, index))))) continue;
    return COUNTS[count] || Number(count);
  }
  return 0;
}
function pictureCount(message, { editing = false } = {}) {
  const several = editing ? versionsOfIt(message) : 0;
  if (several > 1) return several;
  const text = editing ? changeIn(message) : message; // «ponle 3 opciones de sopa»
  // On one line: what a flyer says may take several, and none of it is an order.
  const line = withoutTheSold(fold(withoutInches(String(text ?? '')).replace(/\s+/g, ' ')));
  const offers = eachItsOffer(clausesOf(line).join(' '));
  if (offers) return offers;
  const words = withoutItsMeasures(clausesOf(line.replace(ITS_SIZE_RE, ' ').replace(PART_OF_A_FIGURE_RE, ' - ')).join(' '));
  const [, given, count] = PIECE_BY_PIECE_RE.exec(words) || VERSIONS_RE.exec(words) || FIRST_PICTURE_RE.exec(withoutTheOnesThere(marked(words, PICTURES))) || [];
  const pictures = given ? 0 : COUNTS[count] || Number(count);
  return pictures > 1 && whatIsCounted(text) !== 'shown' ? pictures : null;
}

/** Whether that number may be of what one picture shows: «un post con 4 fotos», «3 rosas foto realista». Whoever words the picture says it. */
const mayBeOne = (text, { editing = false } = {}) => pictureCount(text, { editing }) !== null && whatIsCounted(editing ? changeIn(text) : text, editing) === 'either';

// How old, how much, how far, when.
const MEASURE_RE = /^(?:anos?|horas?|hrs?|am|pm|minutos?|segundos?|soles|dolares|pesos|euros|kilos?|kg|gramos?|litros?|metros?|cm|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre|years?|hours?|minutes?|dollars?)$/;
const DAYS_RE = /^(?:dias?|semanas?|mes(?:es)?|days?|weeks?|months?)$/; // «7 días, imágenes con frases» may be one a day
const HOW_OLD_RE = /\b(?:(?:bebes?|hij[oa]s?|nin[oa]s?|niet[oa]s?|sobrin[oa]s?|cachorr[oa]s?|perrit[oa]s?|gatit[oa]s?|embarazo|aniversario|baby|puppy|kitten) (?:de|con|(?:[a-z]+ )?tienen?)|is|turns) $/; // «mi bebé de 8 meses, foto», and not «mi reto tiene 7 días, imágenes»
// «10:30», «4:5», «S/ 20.50», «12€», «50%», and not «día 1: 3 imágenes», «10,15 imágenes» nor the next line of «cuesta 12$⏎4 imágenes»
const FIGURE_RE = /\b24 ?\/ ?7\b|\b\d+(?:[.,]\d+)?(?:[$€]|\s[$€](?!\d))|(?:[$€]|\bs\/\.?)\s?\d+(?:[.,]\d+)?|\b\d{1,3}(?:[:.]\d\d|:\d|\s?x\s?\d{1,2})\b|\b\d{1,3}\s?%/g;
const DESIGNS = '(?:disenos?|modelos?|ideas?|conceptos?|bocetos?|ejemplos?|muestras?|designs?|concepts?|samples?)';
const DESIGNS_RE = new RegExp(`^${DESIGNS}$`);
// «foto», and not «fotos»: people also write «3 foto de gatos». «5 photo cards» and «3 portrait photos» are not one photo.
const ONE_RE = new RegExp(`^<(?:${TYPOED}|imagen|foto|fotografia|ilustracion|dibujo|pintura|retrato|caricatura|(?:image|photo|picture|drawing|illustration|painting|portrait)(?!> (?!(?:is|was|as|has|his|its|this|shows|features|across|plus)\\b)<?[a-z]+s\\b))>(?! ${DESIGNS}\\b)`);
const BEINGS_RE = /^(?:(?:nin|alumn|amig|herman|hij|chic|perr|perrit|gat|gatit|pat|patit|poll|pollit)[oa]s|hombres|mujeres|bebes|estudiantes|personas|kids|children|boys|girls|men|women|people|dogs|cats)$/;
const OF_ONE_BEING_RE = /<(?:retrato|portrait|avatar)|\b(?:perfil|carnet?|carne|pasaporte|rostro|cara|testimonios?|profile|passport|face|headshot|testimonials?|diferentes?|distint[oa]s?|different|pack|set)\b/; // «5 mujeres, foto carnet»
const COUNT_BEFORE_RE = new RegExp(`\\b(${COUNT}) (?:(?!(?:${COUNT}) |de )([a-z]+) )?(de )?(, (?:(?!(?:${COUNT}) )[a-z]+ )?)?$`);
// One of each: «4 postres, foto de cada uno», «3 niños, imagen de c/u», «7 días, una por día».
const OF_EACH_RE = /\b(?:cada|c u|cu|un[oa] por (?!favor)[a-z]+|por (?:dia|semana|mes|persona|separado|nin[oa]|alumn[oa]|chic[oa]|perr[oa]|gat[oa])|separad[ao]s?|aparte|individual(?:es)?|diari[ao]s?|each|apiece|separate(?:ly|d)?|daily|per (?:day|week|month|person)|one by one)\b/;
// «una portada con 3 imágenes para elejir», «una tarjeta con 2 imágenes, frente y vuelta», «un menú de 5 páginas con 10 fotos», «y otra con 6 de perros»
const MAY_BE_MORE_RE = new RegExp(`\\b(?:ele[gj]i\\w*|eli[gj]\\w*|esco[gj]\\w*|decidir|votar|comparar?|compare|cual(?:es)?|which|choose|pick|alternativ[ao]s?|como opcion(?:es)?|as options`
  + '|frente|frontal|adelante|delante(?:ra)?|atras|detras|trasera|dorso|vuelta|doble cara|contraportada|reverso|anverso|front|back'
  + `|paginas|caras|lados|pages|sides|otr[oa]s?|another|(?:${COUNT}) ${DESIGNS})\\b`);
// What has a number of its own: «iPad 10 foto», «capítulo 3 imagen»; before a comma, also «semana 3, imagen», which without it may be three for the week.
const NUMBERED = ['iphone', 'ipad', 'galaxy(?: [a-z]+)?', 'redmi(?: note)?', 'pixel', 'moto(?: g)?', 'ps', 'play(?: ?station)?', 'xbox', 'windows', 'mazda', 'air (?:max|force|jordan)', 'formula', 'toy story', 'fifa', 'gta',
  'covid', 'area', 'apolo', 'apollo', 'ruta', 'route', 'sub', 'talla', 'size', 'numero', 'number', 'nro', 'nivel', 'level', 'version', 'edicion', 'capitulo', 'chapter', 'parte', 'part', 'unidad', 'unit', 'leccion', 'lesson', 'ejercicio', 'exercise',
  'opcion', 'option', 'figura', 'figure', 'paso', 'step', 'etapa', 'fase', 'phase', 'episodio', 'episode', 'temporada', 'season', 'tomo', 'volumen', 'volume', 'articulo', 'tiene', 'tienen', 'tengo', 'somos', 'eramos', 'cuesta', 'vale', 'turns',
  'la', 'el', 'est[ae]', 'es[ae]']; // «la 2.ª foto»
const NUMBERED_RE = new RegExp(`\\b(?:${NUMBERED.join('|')}) $`);
const HOW_MANY_WE_ARE_RE = /\b(?:somos|eramos|tengo) $/; // «somos 3, fotos de perfil a juego» may be one for each, and «somos 5, foto familiar» is one
const NUMBERED_APART_RE = /\b(?:dia|day|semana|week|mes|month|tema|clase|class|sesion|grado|grade|pregunta|question|actividad|tarea|post|pagina|page|piso|sala|room|mesa|lote|aula|salon|grupo|equipo|calle|menor(?:es)? de|mayor(?:es)? de) $/;
// «iPhone 15 fotos», «salmo 91 imágenes»: that number is always its own. In «iPhone 12 fondos de pantalla» and «del salmo 3 imágenes» it may not be.
const NAMED_RE = /\b(?:(?:salmo|psalm) (?:[2-9]\d|1\d\d)|iphone 1[1-9]|air max (?:9\d|\d{3})|windows 1[01]) (?:, )?<(?!fondo|wallpaper)/;
const TURNS_RE = /(?:^|[^a-z])((?:el|un|del|al|mi|tu|su|este|por|para|de|feliz|fiesta|decoracion) )?cumpl(?:e|o|es|en|io|ira|i|iendo|ir) $/; // «cumple 15», and not «por mi cumple 4 fotos»
const IN_THE_FEED_RE = /\b(?:mosaico|cuadricula)\b.*\b(?:feed|instagram|perfil)\b/; // each one is a post

const HAS = '(?:con|with|que (?:lleve|tenga|incluya|muestre)|incluye|lleva|incluyendo|usando|using|showing|including)';
const THEIRS = '(?: (?:l[ao]s|mis|un[ao]s|est[ao]s|my|these))?';
const HAS_RE = new RegExp(`\\b${HAS}${THEIRS} $`);
// What they order, where a sentence starts: «hola, me haces un volante con 4 fotos». In «quiero hacer una lámina con 6 dibujos», «no quiero una hoja con
// 6 stickers» and «mi menú con 5 fotos», it may be the pictures that they want.
const ORDER = `(?:${CREATE}|${CREATE_EN}|${WISH})`;
const FROM_AN_ORDER = '(?:^|, )(?!(?:[a-z]+ ){0,3}?(?:(?:quier|quisier|necesit|dese|gustari|v)[a-z]* (?:a )?(?:me )?[a-z]+[aei]r(?:me)?|(?:want|need|like|love|going) to) )'
  + `(?:(?:hola|buen[oa]s|dias|tardes|noches|por favor|porfa(?:vor)?|please|hi|hello|hey|oye|ok|ahora|me|puedes|podrias|puede|podria|can|could|you|help) )*(?:${ORDER} (?:que )?(?:me )?){0,2}`;
const A_SET_OF = '(?:(?:una?|an?|the) (?:set|serie|series|coleccion|collection|juego|pack|kit|secuencia|sequence) (?:de|of|con|with) )?';
const HAS_AN_ORDER_RE = new RegExp(`\\b${ASKS_FOR} ${SOME_MORE}${A_SET_OF}$`);
const BEGINS_RE = new RegExp(`(?:^|, )(?:(?:hola|buen[oa]s|dias|tardes|noches|hi|hello|hey|oye|ok|y|entonces|luego|then|gracias) )*${SOME_MORE}${A_SET_OF}$`);
// «sábado 15 un flyer», «talla 38 quiero fotos»: another sentence starts after that number.
const STARTS_ANOTHER_RE = new RegExp(`^(?:una?|an?|the|el|la|mi|my|${ASKS_FOR})$`);
// «ponle 3 fotos de mis tortas», «agrega 3 fotos al flyer», «une estas dos fotos», «te mando 3 fotos, …», «promo 6 fotos por 10 soles hazme un afiche»: one picture. «agrega 3 fotos de Cusco» may be three.
const PUT_IN_RE = /\b(?:pon(?:le|les|er|erle|erles|ga|gan|gas|gale)?|agreg[a-z]*|anad[a-z]*|insert[a-z]*|incorpor[a-z]*|coloc[a-z]*|met(?:e|er|ele|erle|a)|add|put|insert) (?:un[oa]s |some )?$/;
const PUT_IN_IT_RE = /les? (?:un[oa]s |some )?$|\bles? (?:[a-z]+ )?(?:pon|agreg|anad|insert|incorpor|coloc|met)[a-z]* (?:un[oa]s |some )?$/;
const TO_THE_ONE_THERE_RE = /^<[^>]*>(?: [a-z]+){0,6}? (?:al?|en|to|on|in) (?:(?:el|la|mi|este|esta|ese|esa|the|my|this|that) )?(?:<|<?(?:disen|fond|esquin|lad|cost|centr|arrib|abaj|corner|design|background))/;
// «ponme 2 fotos mías a los lados», «una tarjeta con espacio para 2 fotos»
const AT_ITS_SIDE_RE = /^<[^>]*>(?: (?!(?:con|with|que|de un[ao]?)\b)[a-z]+){0,4}? (?:a (?:l[oa]s? |cada )?(?:lados?|costados?|izquierda|derecha|esquinas?)|al (?:lado|costado)|en las? esquinas?)\b(?! (?:del?|of)\b)/;
const ROOM_FOR_RE = /\b(?:espacios?|lugar|marcos?|huecos?|plantilla|portarretratos?|room|space|frame|template)(?: [a-z]+){0,3} (?:para|for) $/;
// «quiero que unas 2 fotos», and not «unas 3 fotos de mi perro».
const JOINED_RE = /\b(?:un(?:e|ir)|que unas?|junt(?:a|ar|es|e)|fusion(?:a|ar|es|e)|combin(?:a|ar|es|e)|mezcl(?:a|ar|es|e)|merge|join|combine|blend)(?:me|nos)? $/;
const GIVEN_RE = /\b(?:te (?:mando|mande|envio|envie|paso|pase|dejo|deje|adjunto|adjunte|comparto|comparti|subi)|adjunto|adjunte|subi|aqui (?:van|estan|tienes)|here are) $/;
const ORDERS_SOME_RE = new RegExp(`\\b(?:${ASKS_FOR}|(?:conviert|convert|transform|pas|cambi|adapt)[a-z]* (?:en|a|into|to)) ${SOME_MORE}(?:${COUNT}) `); // «te mando 3 fotos, hazme 3 flyers», «…, conviértelas en 3 posts»
const MORE_OF_THEM_RE = /\b(?:mas(?! una? )|more|otr[oa]s?|another|adicional(?:es)?|additional|extra)\b/;
// «un post de oferta 20 stickers por 10 soles», «vendo 5 fotos a S/ 30, dame 2 imágenes»: what they sell, and not «hazme 20 stickers por 10 soles».
const ASKS_FOR_ONE_RE = new RegExp(`(?:^|\\b${ASKS_FOR} (?:me |nos )?)(?:una?|an?) [a-z]`);
const SOLD_FOR_RE = new RegExp(`\\b(?:${COUNT})\\s+((?:[a-z]+\\s+){0,5}?)(?:por|a|x|for|at)\\s+(?:(?:solo|apenas|only|just)\\s+)?(?:(?:s\\/\\.?|[$€])\\s?\\d[\\d.,]*|\\d+(?:[.,]\\d+)?\\s?(?:soles|pesos|dolares|dollars?|euros?|lucas|bolivianos|bs|usd|mxn|[$€]))`, 'g');
// «agrega abajo: 5 fotos por 20 soles», «que diga: 20 stickers…»: the colon starts no other sentence.
const AND_A_COLON_RE = /\b((?:pon|agreg|anad|coloc|inclu|insert|escrib|add|put|write)[a-z]*|dig[ao]n?|dice|says?|textos?|titulo|frase|mensaje|promo(?:cion)?|oferta)(?: [a-z]+){0,3} ?: ?(?=\d)/g;
// What they sell, or what the picture says.
const SELLS_RE = /\b(?:vend|alquil|ofrec|sesion|promo|ofert|combo|descuento|rebaj|remat|rifa|sorteo|precios?|paquetes?|servicios?|sell|sale|deal|price|dig[ao]|dice|says?|text|titul|frase|mensaje|pon(?:le|er|erle)?\b|agreg|anad|coloc|inclu|insert|escrib|add\b|put\b|write)/;
const THEN_ONE_RE = new RegExp(`^[^\\n]{0,80}?\\b(?:${ASKS_FOR}) (?:me |nos )?(?:una?|el|la|an?|the) [a-z]`);
function withoutTheSold(message) {
  const folded = message.replace(AND_A_COLON_RE, '$1 ');
  return folded.replace(SOLD_FOR_RE, (said, what, at) => {
    const before = `${folded.slice(Math.max(0, at - 200), at).split(/[,;.:\n]+/).map((part) => clausesOf(part).join(' ')).join(' , ')} `.replace(/ +$/, ' ');
    const isOneOfThem = ASKS_FOR_ONE_RE.test(before);
    // «necesito para mi tienda 3 imágenes de tortas a 50 soles»: that is what the cakes cost.
    const isOrdered = !isOneOfThem && !SELLS_RE.test(before) && !marked(before, PICTURES).includes('<') && marked(said, PICTURES).includes('<');
    // «6 fotos carnet por 10 soles, hazme un letrero»: they order that sign.
    const isOfTheirs = !HAS_AN_ORDER_RE.test(before) && THEN_ONE_RE.test(folded.slice(at + said.length));
    return what && !isOfTheirs && (!before.trim() || HAS_AN_ORDER_RE.test(before) || (BEGINS_RE.test(before) && !isOneOfThem) || isOrdered) ? said : ', '; // «3 por $10 flyer» is an offer
  });
}
const LATER_FOR_ONE_RE = new RegExp(`\\b${ASKS_FOR} (?:me |nos )?(?:una?|el|la|an?|the|one) (?:(?!(?:de|del|con|para|que|of|with|for)\\b)[a-z]+ ){0,2}<([a-z]+)`);
const GOES_IN_ONE_RE = /^<(?:foto|imagen|fotografia|dibujo|ilustracion|icono|sticker|producto|logo|image|photo|picture|drawing|illustration|icon)/;
const HOLDS_THEM_RE = /^(?:flyer|volante|afiche|poster|cartel|banner|collage|post|publicacion|portada|miniatura|invitacion|tarjeta|menu|folleto|catalogo|infografia|carrusel|anuncio|diploma|calendario|cover|card|ad)/;
const THEIRS_RE = /^<(?:foto|imagen|fotografia|image|photo|picture)[^>]*> (?:de|del|of) (?:mis?|nuestr[oa]s?|l[ao]s?|el|my|our|the)\b|\b(?:con|with) (?:ell[ao]s|est[ao]s|es[ao]s|them|these|those)\b/;
const PRICED_RE = /(?:s\/\.?|[$€]) ?\d|\d ?(?:soles|pesos|dolares|dollars?|euros?|lucas|bolivianos|bs|usd|mxn|[$€])/;
const AND_ALSO_RE = new RegExp(`\\b(?:y|and) (?:tambien |ademas |also )?${ASKS_FOR}\\b`);
/** «3 fotos de mis tortas, hazme un flyer»: they go in it. «3 imágenes para mi tienda, hazme un flyer» may be four pictures, and «3 logos, quiero que el logo sea azul» are three. */
function goInTheNext(its, before, message) {
  const [, piece] = LATER_FOR_ONE_RE.exec(its) || [];
  const isSold = SELLS_RE.test(before) || PRICED_RE.test(message); // «10 fotos + 1 cuadro, S/ 80. Hazme un flyer»
  if (!piece || !GOES_IN_ONE_RE.test(its) || !(HOLDS_THEM_RE.test(piece) || isSold)) return null;
  return (isSold || THEIRS_RE.test(its)) && !AND_ALSO_RE.test(message) ? 'shown' : 'either';
}
const HOW_THEY_ARE_RE = /^(?:nuev[oa]s|diferentes|distint[oa]s|bonit[oa]s|lind[oa]s|buen[oa]s|hermos[oa]s|mejores|sencill[oa]s|elegantes|grandes|pequen[oa]s|simples|modern[oa]s|creativ[oa]s|mas)$/;
// Nobody wants fifty different flyers: that many are printed of one.
const PRINTED_RE = /^<(?:flyers?|afiches?|posters?|cartel(?:es)?|banners?)>/;
const PRINT_RUN = 20;
const SURELY_PRINTED = 50;
const NOT_THE_SAME_RE = /\b(?:diferentes?|distint[oa]s?|varia\w*|unic[oa]s?|letras|abecedario|alfabeto|numeros|nombres|del 1 al|different|unique|letters|alphabet|numbers|names)\b/;
const NOT_THIS = '(?:no|y|e|and|o|or|mas|pero|una?|an|the|mis?|tus?|sus?|el|l[ao]s?|my|your|est[aeo]s?|es[aeo]s?|this|otr[oa]s?|another|other|ahora|luego|tambien|ademas|junto|now|then|also|along|together|con|with|sets?|packs?|decks?|games?|series?|collections?|coleccion|kits?|suite|juegos?|paquetes?'
  + `|ayud[a-z]*|help|complet[a-z]*|llen[a-z]*|${ORDER}|${DRAW}|${DRAW_EN})\\b`;
const ITS_WORD = `(?!${NOT_THIS})[a-z0-9]+`;
/** One of `pieces`, with how it is and what it is for: «volante para mi inmobiliaria», «birthday card», «infografía moderna sobre el agua». */
const aPiece = (pieces, has) => new RegExp(`${FROM_AN_ORDER}(?:(?:una?|an?|1) )?(?:${ITS_WORD} )?(?:${pieces})(?: ${ITS_WORD})?(?: (?:de|del|para|sobre|por|en|al|tamano|about|for|of|on|in)(?: un[ao]?| el| la| mis?| my| the)?(?: ${ITS_WORD}){1,4}){0,2}(?: ,)? ${has}${THEIRS} $`);
const ON_A_SHEET_RE = aPiece('hoja|lamina|plancha|pliego|mosaico|cuadricula|sheet|pagina(?= con| with| para colorear| de \\w+ <?dibujos)', `(?:${HAS}|de|of)`);
const IN_A_PIECE_RE = aPiece('volante|tarjeta|invitacion|postal|menu|carta|folleto|triptico|diptico|portada|miniatura|diploma|certificado|infografia|moodboard|mapa|cuadro|card|postcard|invitation|leaflet|brochure|cover|infographic|board|map', HAS);
const MORE_PICTURES_RE = new RegExp(`<[a-z]*s\\b|\\b(?:${COUNT}) (?:[a-z]+ )?<`);
// «6 stickers de perritos en una sola imagen», and not «hazme 3 fotos: … y los dos juntos en una sola foto».
const IN_ONE = '(?:(?:en|in) (?:una?|one|a) (?:solo|sola|unica?|misma|single) <?(?:imagen|foto|hoja|pagina|lamina|plancha|collage|flyer|volante|afiche|post|publicacion|historia|banner|cartel|image|picture|photo|sheet|page)\\b|en (?:una? )?<?(?:hoja|pagina|lamina|plancha|collage)\\b|en una <?(?:imagen|foto)\\b|(?:on|in) (?:one|a) (?:[a-z]+ |, )?<?(?:sheet|page|collage)\\b|in one <?(?:image|picture|photo)\\b)';
const IN_ONE_RE = new RegExp(`\\b${IN_ONE}`);
const THEY_GO_IN_ONE_RE = new RegExp(`${FROM_AN_ORDER}(?:${COUNT}) (?:[a-z]+ )?(?:de )?(?:${NOUN}|versiones|variaciones|variantes|opciones|propuestas|versions|variations|options)(?: (?!(?:y|e|and|con|with|que|cada|each|junt[oa]s|together|both|amb[oa]s|tod[oa]s|all|because|porque|no|not|won|don|doesn|didn|can)\\b)<?[a-z\\d]+>?){0,9}? ${IN_ONE}`); // «4 fotos de mi esposo y yo juntos en una misma foto» may be four of the two

/**
 * What that number counts: 'pictures', what one picture has ('shown': «cumple 15 años, foto de ella», «iPhone 15, fotos de producto»,
 * «un volante con 6 fotos»), or 'either' of the two («mi menú con 10 fotos», «3 rosas foto realista»). Every picture is paid for, and
 * one that they asked for has to come: 'shown' is only for what is certain, and nothing is when they speak of each one, or of choosing.
 */
function whatIsCounted(text, editing = false) {
  const folded = withoutTheSold(fold(text));
  const words = clausesOf(folded).join(' ');
  const isOfEach = OF_EACH_RE.test(words);
  const shown = isOfEach || MAY_BE_MORE_RE.test(words) ? 'either' : 'shown';
  const plain = folded.replace(FIGURE_RE, ',');
  const apartWords = plain.split(/[,;.:\n()[\]!?¡¿/|–—]/).map((part) => clausesOf(part).join(' ')).filter(Boolean).join(' , ');
  const read = withoutTheOnesThere(marked(apartWords, PICTURES));
  const inOne = THEY_GO_IN_ONE_RE.exec(read);
  if (inOne && !read.slice(0, inOne.index).includes('<')) return shown; // and not the 3 of «3 flyers, 10 stickers en una sola hoja»
  const mayGoInOne = IN_ONE_RE.test(words);
  const ofOne = PIECE_BY_PIECE_RE.exec(words) || VERSIONS_RE.exec(words);
  // «dame 3 opciones», and not «un menú con 3 opciones de almuerzo», «cartel menú del día 3 opciones».
  const toChoose = ofOne && words.slice(0, ofOne.index);
  if (ofOne) return !mayGoInOne && !HAS_RE.test(toChoose) && (HAS_AN_ORDER_RE.test(toChoose) || BEGINS_RE.test(toChoose) || PIECE_BY_PIECE_RE.test(words)) ? 'pictures' : 'either';
  const at = read.indexOf('<');
  const until = read.slice(0, Math.max(at, 0));
  const [said, , what = '', , apart] = COUNT_BEFORE_RE.exec(until) || [];
  if (!said) return plain !== folded && !COUNT_BEFORE_RE.test(until.replace(/ ,(?= )/g, '')) ? shown : 'either'; // «a las 10:30, fotos»
  if (DESIGNS_RE.test(what) || IN_THE_FEED_RE.test(apartWords)) return 'pictures';
  const its = read.slice(at);
  const before = until.slice(0, -said.length);
  const isOne = ONE_RE.test(its);
  const isOrdered = HAS_AN_ORDER_RE.test(before);
  if (/\bpon(?:me|nos|le|les|erle)? $/.test(before) && (AT_ITS_SIDE_RE.test(its) || /le ?$/.test(before.trim()))) return 'shown';
  if (STARTS_ANOTHER_RE.test(what)) return isOrdered && /^(?:una?|an?|the|el|la|mi|my)$/.test(what) ? 'pictures' : shown; // «quiero 3 una foto por color»
  // «torneo de fútbol 7 flyer», «talla 40 imagen», «12 empanadas flyer»: with one piece, only the number of an order counts it.
  // «necesito 4 costureras flyer»: the people that they look for.
  const isAlone = !/^<[^>]*(?:s>|> <[^>]*s>|> (?:ideas|cards|sets?|packs?|designs?|frames|covers|templates|posts|stories|prints|ads|characters|scenes|pages|portraits|backgrounds|icons|samples|mockups|concepts|animals)\b)/.test(its) && !apart && !OF_ONE_BEING_RE.test(read);
  const begins = BEGINS_RE.test(before);
  // «tírame 3 foto»: whatever the verb, it asks for them.
  if (isAlone && !isOrdered && !/\b[a-z]{3,}(?:me|nos) $/.test(before) && (isOne ? !begins && /^<[^>]*>(?:$| (?:,|para|for)\b)/.test(its) : what ? /s$/.test(what) && !HOW_THEY_ARE_RE.test(what) : !begins)) return shown;
  if (PRINTED_RE.test(its) && Number(said.match(/\d+/)) >= PRINT_RUN && !NOT_THE_SAME_RE.test(read)) return Number(said.match(/\d+/)) >= SURELY_PRINTED ? shown : 'either';
  if (!isOrdered && !MORE_OF_THEM_RE.test(its)) {
    if (PUT_IN_RE.test(before)) return PUT_IN_IT_RE.test(before) || TO_THE_ONE_THERE_RE.test(its) ? shown : 'either';
    if (ROOM_FOR_RE.test(before) || JOINED_RE.test(before) || (GIVEN_RE.test(before) && !ORDERS_SOME_RE.test(its))) return shown;
    const next = goInTheNext(its, before, folded);
    if (next) return shown === 'shown' ? next : shown;
  }
  const turns = TURNS_RE.exec(before);
  if (turns && !turns[1]) return isOne || apart || MEASURE_RE.test(what) ? shown : 'either';
  if (NAMED_RE.test(read.slice(0, read.indexOf('>'))) || MEASURE_RE.test(what) || (DAYS_RE.test(what) && HOW_OLD_RE.test(before))
    || (isOne && BEINGS_RE.test(what) && !OF_ONE_BEING_RE.test(read))
    || ((isOne || (apart && !what && !HOW_MANY_WE_ARE_RE.test(before))) && (NUMBERED_RE.test(before) || (apart && NUMBERED_APART_RE.test(before))))
    || ((ON_A_SHEET_RE.test(before) || IN_A_PIECE_RE.test(before)) && !MORE_PICTURES_RE.test(its.slice(its.indexOf('>'))))) return shown;
  if (isOfEach && !HAS_RE.test(before)) return 'pictures';
  return isOne || apart || (isAlone && /s$/.test(what) && !HOW_THEY_ARE_RE.test(what)) || DAYS_RE.test(what) || BEINGS_RE.test(what) || HAS_RE.test(before) || mayGoInOne || !(isOrdered || (BEGINS_RE.test(before) && !editing)) || Number(said.match(/\d+/)) > PRINT_RUN ? 'either' : 'pictures';
}

/** The message asks for a new video, song, voice or other recording. */
function recordingRequest(text, kinds = RECORDINGS) {
  let carried = false;
  return clausesOf(fold(text)).some((clause) => {
    if (REFUSED_RE.test(clause)) { carried = REFUSED_ORDER_RE.test(clause); return false; }
    const body = withoutLead(clause).replace(WISH_TO_MAKE_RE, '');
    // «quiero ver un video de cómo sumar» looks for one; «una animación en css» is code.
    if (/^(?:quier|quisiera|me gustaria)\w* ver\b/.test(body) || CODE_RE.test(body)) return false;
    for (const text of new Set([body, body.replace(CONTEXT_FIRST_RE, '')])) {
      const order = marked(text, kinds);
      if (MADE_RECORDING_RE.test(order) || WISHED_RECORDING_RE.test(order) || (carried && CARRIED_RECORDING_RE.test(order))) return true;
    }
    if (ORDER_RE.test(body)) carried = true;
    return false;
  });
}
/** The message asks for a new video, animation or GIF: not for «una canción para mi video». */
const videoRequest = (text) => recordingRequest(text, VIDEOS);

/**
 * The message wants words back (an answer, a solution, a text, a file), so a
 * picture it names is only what the answer is about.
 */
function asksForWords(text) {
  const raw = fold(text);
  const question = /[?¿]/.test(raw);
  return clausesOf(raw).some((clause) => {
    if (REFUSED_RE.test(clause)) return false;
    const body = withoutLead(clause);
    // «corrige el título» after a picture works on the picture.
    return (wantsWords(body, question) && !/^corr[ie]g/.test(body)) || INTO_A_FILE_RE.test(clause);
  });
}

const HOW_IT_SHOULD_BE_RE = new RegExp(`^que\\s+(?:(?:ya|tambien|solo|solamente|tod[oa]s?|nadie|nada|siempre)\\s+)?(?:(?:no|nunca)\\s+)?(?:(?:se|me|te|le|les|lo|la|los|las)\\s+)?${ORDERED}\\b`);
/** «que sonría», «que no se vea la marca de agua». */
const saysHowItShouldBe = (text) => HOW_IT_SHOULD_BE_RE.test(withoutLead(clausesOf(fold(text))[0] || ''));

/** «convierte la imagen a texto», «pasa la foto a una tabla». */
const turnsIntoText = (text) => clausesOf(fold(text)).some((clause) => TO_TEXT_RE.test(clause));

// «la foto», «esa imagen», «mi captura» is one of the chat's; «una foto» and
// «fotos» are any.
const ONE_PICTURE = all('imagen(?:cita)?', TYPOED_IMAGE, 'foto', 'fotito', 'fotografia', 'captura', 'screenshot', 'pantallazo', 'dibujo', 'ilustracion', 'logo', 'cartel', 'afiche', 'poster', 'banner', 'image', 'photo', 'picture');
const ANY_PICTURE_RE = new RegExp(`\\b(?:una?|otr[oa]|cualquier|an?|any|some|another) ${ONE_PICTURE}\\b`, 'g');
const SEEN_PICTURE_RE = new RegExp(`\\b${ONE_PICTURE}\\b|\\b(?:l[oa]s|est[oa]s|es[oa]s|aquell[oa]s|mis|tus|dos|tres|cuatro|amb[oa]s|the|these|those|my|your|both|two|three) (?:\\w+ )?${ONE_PICTURE}e?s\\b`);
const INSIDE_A_FILE_RE = /\b(?:documentos?|archivos?|pdf|word|docx?|excel|xlsx?|ppt|pptx|presentacion(?:es)?|diapositivas?|laminas?|informe|tesis|paginas?|web|libro|document|file|slides?|page|website)\b/;
const DRAWN_HERE_RE = /\b(?:hiciste|creaste|generaste|dibujaste|disenaste|editaste|(?:me|nos) (?:diste|mostraste|enviaste|mandaste|pasaste)|you (?:made|created|generated|drew|gave|sent|showed))\b/;
// Nobody draws an exercise to be solved or a receipt to be added up: it is on
// the picture the user sent.
const EXERCISE_RE = /\b(?:ejercicios?|problemas?|preguntas?|alternativas?|opcion(?:es)?|respuestas?|rptas?|rtas?|resp|solucion\w*|resuelv\w+|resolv\w+|enunciados?|examen|tarea|boletas?|facturas?|recibos?|exercises?|questions?|answers?|solve|receipts?)\b/;
const SEVERAL_PICTURES_RE = /\b(?:imagenes|fotos|fotitos|fotografias|capturas|screenshots|pantallazos|dibujos|ilustraciones|logos|carteles|afiches|posters|banners|images|photos|pictures|amb[oa]s|both|primer[oa]?|segund[oa]|tercer[oa]?|first|second|third|compar\w*)\b/;
// «mira bien la foto»: naming a picture of the chat is about it, unless the
// words change it, send it somewhere or thank for it.
const THE_PICTURE_RE = new RegExp(`\\b(?:l[ao]s?|el|est[ae]s?|es[ae]s?|mis?|tus?|the|this|that|these|those|my|your) (?:[a-z]+ )?${ONE_PICTURE}(?:e?s)?\\b`);
const HANDLES_PICTURE_RE = /(?:^|[,.;:]\s*|\b(?:y|ahora|por favor)\s+)(?:cambi|quit|pon(?:le|l[oa]|er|ga)?\b|agreg|anad|edit|modifi|retoc|recort|borr|elimin|mejor|aclar|oscur|color|restaur|hazl[oa]|vuelvel[oa]|adapt|ampli|gir|rot|envi|mand|compart|guard|descarg|sub[ei]|gracias|me gust|change|remove|add|make|crop|send|save|share|thanks)/;
// «el logo de adidas», «the apple logo»: what the picture is said to show.
const SHOWN_IN_RE = new RegExp(`\\b${ONE_PICTURE} (?:de|del|of)(?: (?:l[ao]s?|el|the|un|una|mi|tu|su|esa?|este?))? ([a-z0-9 ]{3,60})|\\bthe ([a-z0-9]{3,30}) ${ONE_PICTURE}\\b`);
const NO_SUBJECT_RE = /^(?:arriba|abajo|antes|hace|ayer|hoy|ahora|recien|aqui|chat|conversacion|mensaje|anterior|ultim[oa]|primer[oa]?|segund[oa]|tercer[oa]?|above|before|last|first|second|previous|same)\b/;

/**
 * A message about a picture the chat already shows («de la imagen que te di,
 * ¿cuál es la respuesta correcta?», «mira bien la foto»), or null.
 *
 * @returns {{from: 'USER'|'ASSISTANT'|null, several: boolean, shows: string}|null}
 *   from     whose picture it is looked for in first.
 *   several  the words mean more than the latest one.
 *   shows    what they say is in it: «qué significa el logo de adidas» is not
 *            about the cat that the chat drew.
 */
function askedPicture(text) {
  const raw = fold(text);
  if (!SEEN_PICTURE_RE.test(raw.replace(ANY_PICTURE_RE, ' ')) || INSIDE_A_FILE_RE.test(raw) || NOT_A_PICTURE_RE.test(raw)
    || pictureRequest(text).asks) return null;
  if (!asksForWords(text) && !turnsIntoText(text) && (HANDLES_PICTURE_RE.test(raw) || !THE_PICTURE_RE.test(raw))) return null;
  const given = GIVEN_PICTURE_RE.test(raw) || /\bmis? (?:imagen|foto|captura|dibujo)/.test(raw);
  const from = given ? 'USER' : DRAWN_HERE_RE.test(raw) ? 'ASSISTANT' : EXERCISE_RE.test(raw) ? 'USER' : null;
  const shown = SHOWN_IN_RE.exec(raw);
  const shows = (shown && (shown[1] || shown[2])) || '';
  return { from, several: SEVERAL_PICTURES_RE.test(raw), shows: from || NO_SUBJECT_RE.test(shows) ? '' : shows.trim() };
}

/** «¿y la pregunta 3 de la foto?»: words about it, and nothing in it changes. */
const onlyAsksPicture = (text) => Boolean(askedPicture(text)) && !HANDLES_PICTURE_RE.test(fold(text))
  && (asksForWords(text) || turnsIntoText(text) || /[?¿]/.test(text) || namesExercise(text));

/** «¿cuál es la respuesta correcta?», «resuélvelo»: about an exercise, wherever it is. */
const namesExercise = (text) => EXERCISE_RE.test(fold(text));

// «explícame qué es un volcán con una imagen»: the words and a picture.
const WITH_A_PICTURE_RE = new RegExp(`\\b(?:con|y|mas|with|and|plus) (?:(?:su|sus|una?|unas|unos|algun[oa]s?|an?|some|its|${NUMBER}) )?${ONE_PICTURE}(?:e?s)?\\b`);
// «cómo plantar un árbol, en 5 imágenes»
const IN_PICTURES_RE = new RegExp(`\\b(?:en|in) (?:${NUMBER}|vari[oa]s|several) (?:[a-z]+ )?${ONE_PICTURE}e?s\\b`);
// «ponlas todas en un PDF», «haz un PDF con estas fotos»: one page for each, nothing to write.
const BOUND_RE = new RegExp(`\\b(?:[a-z]{2,}l[ao]s|tod[ao]s|amb[ao]s|(?:l[ao]s|est[ao]s|mis|the|these) (?:${NUMBER} )?${ONE_PICTURE}e?s)(?: (?:tod[ao]s|amb[ao]s|junt[ao]s))? (?:en|a|into|in) (?:un |una |el |a |one )?(?:solo |mismo |single )?pdf$|\\bpdf (?:con|de|with|of) (?:tod[ao]s|amb[ao]s|(?:tod[ao]s )?(?:l[ao]s|est[ao]s|mis|the|these) (?:${NUMBER} )?(?:${ONE_PICTURE}e?s)?)$`);
/** A picture is wanted, by itself or next to a text. */
const wantsPicture = (text) => pictureRequest(text).asks || WITH_A_PICTURE_RE.test(fold(text));

// ── Is it worth asking the model of the turn? ─────────────────────────────
// Things that are drawn as often as they are written or programmed.
const PIECES = nouns(
  'invitacion(?:es)?', 'tarjet(?:it)?as?', 'letreros?', 'pancartas?', 'gigantografias?', 'lonas?', 'pendon(?:es)?', 'rotulos?', 'roll ?ups?', 'flayers?', 'etiquetas?', 'comics?', 'historietas?', 'vinetas?', 'caratulas?', 'portadas?', 'personajes?', 'mascotas?', 'uniformes?', 'camisetas?', 'camisas?', 'poleras?', 'polos?',
  'empaques?', 'envases?', 'escudos?', 'emblemas?', 'banderas?', 'banderines', 'sellos?', 'volantes?', 'volantitos?', 'folletos?', 'tripticos?', 'dipticos?', 'infografias?', 'anuncios?', 'publicidad(?:es)?', 'publicacion(?:es)?', 'posts?', 'historias? (?:de|para) \\w+', 'estados? (?:de|para) \\w+', 'menus?', 'calendarios?', 'almanaques?', 'diplomas?', 'certificados?',
  'fondos?', 'disenos?', 'arte', 'escenas?', 'carrusel(?:es)?', 'carousels?', 'laminas?', 'story ?boards?', 'barajas?', 'flash ?cards?', 'mockups?', 'fachadas?', 'mapas?', 'postal(?:es)?', 'cuadros?', 'moodboards?', 'colorear', 'silueta', 'robots?', 'monstruos?', 'heroes?', 'casas?',
  'invitations?', 'cards?', 't ?shirts?', 'signs?', 'labels?', 'covers?', 'characters?', 'comic strips?', 'scenes?', 'designs?', 'brochures?', 'trifolds?', 'leaflets?', 'certificates?', 'badges?', 'patterns?', 'mascots?', 'postcards?', 'infographics?',
);
const HOW_IT_LOOKS_RE = /\bcomo (?:se (?:veria|verian|vera|veran)|quedaria|quedarian|seria|serian|luciria|lucirian)\b|\bwhat would .* look like\b/;
const SUGGESTED_RE = /\bque tal (?:si|con|en|sin|una?|otr[oa]|mas|menos|de|algo)\b|\bwhat (?:if|about)\b|\bpor que no\b|\bque te parece si\b|(?:^|[?¿,.] ?)y si\b|\bhow about\b|\bwhy don t you\b/;
// What a creation verb asks for in words, in a file or in code.
const WRITTEN_RE = new RegExp(`^(?:${SOME})?(?:${BEFORE_NOUN}|(?:brev\\w+|corto|corta|larg[oa]|complet[oa]|simple|sencill[oa]|rapid[oa]|nuev[oa]|buen[oa]?|excelente)\\s+)?${all(
  'resum\\w+', 'ensayos?', 'textos?', 'cartas?', 'correos?', 'e ?mails?', 'mensajes?', 'poemas?', 'poesias?', 'cuentos?', 'historias?', 'chistes?', 'listas?', 'listado', 'tablas?', 'plan(?:es)?', 'planificacion', 'programas?', 'apps?', 'aplicacion(?:es)?', 'paginas?', 'webs?', 'sitios?', 'codigos?', 'scripts?', 'funcion(?:es)?', 'apis?', 'bots?', 'sistemas?', 'juegos?', 'videojuegos?',
  'presentacion(?:es)?', 'ppts?', 'diapositivas?', 'words?', 'excels?', 'documentos?', 'informes?', 'reportes?', 'pdfs?', 'cuestionarios?', 'examen(?:es)?', 'preguntas?', 'ejercicios?', 'ejemplos?', 'ideas?', 'nombres?', 'esloganes', 'eslogan', 'slogans?', 'titulos?', 'recetas?', 'rutinas?', 'dietas?', 'horarios?', 'cronogramas?', 'presupuestos?', 'contratos?', 'solicitud(?:es)?', 'curriculum', 'cvs?', 'guion(?:es)?',
  'videos?', 'cancion(?:es)?', 'audios?', 'musica', 'analisis', 'comparacion(?:es)?', 'esquemas?', 'diagramas?', 'grafic[oa]s?', 'organigramas?', 'calculos?', 'sumas?', 'restas?', 'operacion(?:es)?', 'contrasenas?', 'claves?', 'consultas?', 'busquedas?', 'traduccion(?:es)?', 'parrafos?', 'oracion(?:es)?', 'frases?', 'discursos?', 'introduccion', 'conclusion(?:es)?', 'monografias?', 'tesis', 'proyectos?', 'actividad(?:es)?', 'sesion(?:es)?', 'preguntas?', 'pregunta', 'favor', 'recordatorios?', 'evento', 'cita', 'reunion', 'tarea', 'prompts?', 'descripcion(?:es)?', 'captions?', 'copy', 'biografia', 'bio',
  'summary', 'essays?', 'letters?', 'poems?', 'story', 'stories', 'jokes?', 'lists?', 'tables?', 'plans?', 'code', 'website', 'recipes?', 'reports?', 'documents?', 'quiz(?:zes)?', 'questions?', 'names?', 'passwords?', 'songs?', 'music', 'games?')}\\b`);
const ORDERED_RE = new RegExp(`^(?:me |nos )?(?:${CREATE}|${CREATE_EN}|${WISH}|visualiza|imagina(?:te)?|piensa(?: en)?)${AFTER_VERB}(.+)$`);
const ANYTHING_RE = new RegExp(`^(?:${SOME}|algo\\b)`);
const SHOWN_RE = new RegExp(`^(?:(?:quier(?:o|e)|quisiera|me gustaria) ver|(?:muestra|ensena)(?:me|nos)|visualiza|show me|i want to see)\\s+${SOME}`);
const DRAWS_RE = new RegExp(`\\b(?:${DRAW}(?:l[oa]s?)?|${DRAW_EN})\\b`);
// «escribe Feliz Día arriba», «traduce el cartel» and «corrige el título» may work on the picture.
const ANSWERS_RE = /^(?:me |nos )?(?:resuelv|respond|contest|explic|dime|digame|calcul|resum|describ|analiz|transcrib|leer?me|lee\b|cuentame|identific|compar|solve|answer|explain|tell|describe|read|summar)/;
const A_FILE_RE = /\b(?:word|docx?|excel|xlsx?|csv|pdf|power ?point|pptx?|presentacion(?:es)?|diapositivas?|documentos?|archivos?|informes?|tesis|monografias?|cv|curriculum|hojas? de (?:vida|calculo)|trabajo (?:universitario|escolar|de la universidad|del colegio))\b/;
const withoutCards = (raw) => raw.replace(/\btarjetas? de presentacion\b/g, ' ');
const namesAFile = (raw) => A_FILE_RE.test(withoutCards(raw));
const FILES = nouns(A_FILE_RE.source.slice(2, -2));
const MADE_FILE_RE = new RegExp(`^(?:me |nos )?(?:${CREATE}|${CREATE_EN}|${WISH})${AFTER_VERB}(?:${SOME}|(?:el|la|los|las|mi|the|my)\\s+)?${ADJ}${NOUN}`);
/** «crea un word con un cuento y una ilustración», «pon la foto en mi presentación»: never «un logo para mi presentación». */
const worksOnAFile = (raw) => INTO_A_FILE_RE.test(raw.replace(/\bpara (?:poner|usar|meter|pegar|insertar|colocar|agregar|incluir)\w* .*$/, ' '))
  || clausesOf(raw).some((clause) => !REFUSED_RE.test(clause) && MADE_FILE_RE.test(marked(withoutCards(withoutLead(clause)), FILES)));
// «gracias, me encanta», «ok, perfecto»: nothing to draw, to change or to look at.
// Read word by word: as one repeated pattern, a long «jajajaja» never ends.
const SMALL_TALK = new Set(('hello hey buen buena buenas bueno buenos dias tardes noches muchas mil muchisimas gracias thanks thank you de nada chau adios bye '
  + 'sira siragpt profe amigo amiga ok okay okey okis vale listo si ya bien perfect perfecto perfecta genial excelente super wow bravo increible '
  + 'buenisimo buenisima hermoso hermosa hermosos hermosas lindo linda lindos lindas bonito bonita bonitos bonitas feo fea feos feas horrible horribles mal '
  + 'muy mucho que esta asi no me encanta encanto gusta gusto te le quedo nice great cool i love it').split(' '));
const isSmallTalk = (words) => words.split(' ').every((word) => SMALL_TALK.has(word) || /^(?:hola+|[jh][jhaei]*)$/.test(word));

// «donde está el perro pon un gato» opens like a question.
const THEN_ORDER_RE = /\s(?:pon(?:le|lo|la|me)?|coloca|agrega|anade|quita|cambia|borra|escribe|que (?:diga|ponga|vaya|este|sea|salga)|put|add|remove|write)\s|\s(?:arregla|agranda|achica|aclara|oscurece|corrige|cambia|quita|borra|mejora|mueve|centra|recorta|pinta|haz|pon|vuelve)l[oae]s?(?:\s|$)/;

const OPENS_RE = new RegExp(`^(?:${SOME})?${ADJ}${KIND_OF}${NOUN}`);
// Without a pause before the order: «mi negocio se llama Don Pepe quiero un logo».
const ORDERS_PICTURE_RE = new RegExp(`\\b(?:${CREATE}|${CREATE_EN}|${WISH})${AFTER_VERB}${NEW_PICTURE}`);
const isVisual = (words) => [PICTURES, PIECES].some((list) => marked(words, list).includes('<'));
const opensVisual = (words) => [PICTURES, PIECES].some((list) => OPENS_RE.test(marked(words, list)));

/** Words that may be asking to see something: a wrong guess only costs a question to the model. */
function mayBeVisual(raw) {
  if (HOW_IT_LOOKS_RE.test(raw)) return true;
  if (QUESTION_RE.test(raw)) return false;
  if (ORDERS_PICTURE_RE.test(marked(raw, PICTURES))) return true;
  let ordered = false;
  return clausesOf(raw).some((clause, index) => {
    if (REFUSED_RE.test(clause)) return false;
    const body = withoutLead(clause);
    if (DRAWS_RE.test(body)) return true;
    const order = ORDERED_RE.exec(body);
    if (!order) return (index === 0 || ordered) && opensVisual(body);
    ordered = true;
    if (WRITTEN_RE.test(order[1])) return false;
    return isVisual(order[1]) || (ANYTHING_RE.test(order[1]) && (SHOWN_RE.test(body) || !new RegExp(`^${WISH}`).test(body)));
  });
}

// «piña 3 soles», «tinta 5 litros» are lists, and «as a logo designer» is English.
const ORDERED_NEXT_RE = new RegExp(`^(?:(?:un|una|unos|unas|el|la|los|las|mi|otr[oa]s?)\\s|(?!(?:a|an|the)\\s)(?:${SOME})?${ADJ}${NOUN})`);
const LONG_AGO_RE = new RegExp(`^hace (?:(?:ya|como|casi|mas|menos|un(?:[oa]s?)?|much[oa]s?|poc[oa]s?|de|${COUNT}) )*(?:anos?|mes(?:es)?|semanas?|dias?|horas?|minutos?|segundos?|decadas?|rato|tiempo|poco|mucho)\\b`);
/** «geenra una imagen», «divuja un gato», «ocupo un logo»: an order for a picture, if its first word is the verb it looks like. */
const mayOrderPicture = (raw) => !/[?¿]/.test(raw) && clausesOf(raw).some((clause) => {
  const said = withoutLead(clause);
  const [first, ...rest] = said.split(' ');
  const verb = !LONG_AGO_RE.test(said) && verbMeant(first); // «hace un mes vendo stickers» is no «haz»
  return Boolean(verb && ORDERED_NEXT_RE.test(marked(rest.join(' '), PICTURES)) && pictureIn([verb, ...rest].join(' '), {}));
});

/** «ponlas todas en un PDF». */
const bindsPictures = (text) => clausesOf(fold(text)).some((clause) => BOUND_RE.test(clause));
/** What a message orders, one by one and without its courtesy. */
const ordersIn = (text) => clausesOf(fold(text)).map(withoutLead);
/** «hazme un chiste», «dame la letra», «escribe un correo»: what is ordered is written. */
const ordersWriting = (text) => ordersIn(text).some((body) => {
  const thing = ORDERED_RE.exec(body)?.[1];
  return /^(?:escrib|redact|writ)/.test(body) || Boolean(thing && (WRITTEN_RE.test(thing) || /^(?:la |las )?(?:letras?|lyrics)\b/.test(thing)));
});

/**
 * Do these words leave open whether the person wants a picture? Then the model
 * of the turn is asked (picture-judge.js); plain text never waits for it.
 *
 * @param {string} text
 * @param {{ inView?: 'picture'|boolean }} [chat] inView: the message answers, attaches or follows
 *   a picture, or (true) a chart, a plan or an app
 * @returns {'any'|'answer'|null} answer: a question with a picture in view, about it or about
 *   something else, and never an order to draw.
 */
function pictureDoubt(text, { inView = false } = {}) {
  // «dámela en PDF», «en A4»: the picture itself in another format.
  if (inView === 'picture' && asksOnlyForFormat(text)) return 'any';
  const raw = fold(text);
  if (inView === 'picture' && bindsPictures(text)) return 'any';
  const onlyAsks = () => clausesOf(raw).map(withoutLead).every((clause) => (QUESTION_RE.test(clause) || ANSWERS_RE.test(clause)) && !THEN_ORDER_RE.test(clause));
  // «hazlo en 3D», «dámelo en STL»: a picture that looks so, a real model or words.
  if (raw && String(text).length <= LONGEST && speaksOf3d(text)) return !onlyAsks() ? 'any' : inView ? 'answer' : null;
  // A Word or a presentation, with or without the picture in it, goes to the
  // tools that make files. «cambia el título por Asesoría de Tesis» over a
  // poster only names one.
  if (!raw || String(text).length > LONGEST || worksOnAFile(raw)) return null;
  const recalled = recalledPictures(text);
  // «muéstrame otra vez el logo»: the chat finds it and shows it.
  if (recalled?.show) return null;
  const { asks, bare } = pictureRequest(text);
  if (asks || (!inView && mayOrderPicture(raw))) return 'any';
  if (!inView && namesAFile(raw)) return null;
  if (WITH_A_PICTURE_RE.test(raw) || IN_PICTURES_RE.test(raw)) return 'any';
  // «crea un gif de un perro corriendo» moves, like a video of it.
  if (!inView && !recalled) return !bare && mayBeVisual(raw) && !recordingRequest(text) ? 'any' : null;
  const clauses = clausesOf(raw);
  if (!clauses.length || isSmallTalk(clauses.join(' '))) return null;
  if (HOW_IT_LOOKS_RE.test(raw) || SUGGESTED_RE.test(raw)) return 'any';
  return onlyAsks() ? (inView ? 'answer' : null) : 'any';
}

const ORDINALS = { primer: 0, segund: 1, tercer: 2, cuart: 3, quint: 4, sext: 5, septim: 6, octav: 7, noven: 8, decim: 9, undecim: 10, duodecim: 11,
  first: 0, second: 1, third: 2, fourth: 3, fifth: 4, sixth: 5, seventh: 6, eighth: 7, ninth: 8, tenth: 9, eleventh: 10, twelfth: 11, '1ra': 0, '1era': 0, '2da': 1, '3ra': 2, '3era': 2, '4ta': 3, '5ta': 4 };
const NOTHING_ELSE = `(?=$| (?:${GLUE}|pero|mas|menos|que|one|opcion|version|propuesta|option|me|pon(?:le)?|quita(?:le)?|cambia(?:le)?|agrega(?:le)?|escribe)\\b| ${NOUN})`;
const ORDINAL_RE = new RegExp(`(?:^|\\s)(?:(primer|segund|tercer|cuart|quint|sext|septim|octav|noven|decim|undecim|duodecim)[oa]?|(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|1ra|1era|2da|3ra|3era|4ta|5ta)|(ultim[oa]|last)|(del medio|de en medio|middle)|(?:${NOUN}|la|el|opcion|numero|nro|version|propuesta|option|number) (?:numero )?(${NUMBER}))${NOTHING_ELSE}`, 'g');
// «la 3, 5 y 8», «las 3 y 10»: more places after the first one.
const ONE_MORE_RE = new RegExp(`^(\\d{1,2})(?=$| (?:${GLUE}|juntas|juntos|together)\\b| (?:mas|menos) [a-z])`);
const FIRST_OF_SOME_RE = /(?:^|\s)l[ao]s (\d{1,2})$/;
const A_DATE_RE = new RegExp(`\\b(?:la|el) ${NUMBER} (?:de|del) (?:la |el )?(?:manana|tarde|noche|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)\\b`, 'g');
// «las dos primeras», «los 3 últimos», «the last two»
const ENDS_RE = new RegExp(`\\b(?:(${NUMBER}) (primer|ultim)[ao]s|(primer|ultim)[ao]s (${NUMBER})|(first|last) (${NUMBER}))${NOTHING_ELSE}`);
// «todas», «ambas», «cada una», «las tres»; «quita todas las letras» and «a las 3» are something else.
const ALONE = `(?=$| (?!(?:l[ao]s|mis?|tus?|sus?|est[ao]s|the|of|of the) (?!<))(?:${GLUE}|juntas|juntos|menos|excepto|salvo|except|but|pero|mas|side|together|se|me|le|les|(?:pon|haz|cambi|quit|agreg)\\w*|black|white|blue|red|green|bigger|smaller)\\b| (?:(?:l[ao]s|est[ao]s|mis|tus|the|these|of the|of) )?${NOUN})`;
const EVERY_ONE_RE = new RegExp(`\\b(?:tod[ao]s(?: ell[ao]s)?|amb[ao]s|cada un[ao]|all(?: of them)?|both(?: of them)?|each(?: one)?|every one|(?<!\\ba )l[ao]s (${NUMBER}))${ALONE}`);
const BUT_RE = /\b(?:menos|excepto|salvo|except|but)\b/;

/**
 * Which of the `count` pictures in view the message means, by their places:
 * «ponle un sombrero a la segunda», «el logo 3», «la primera y la última»,
 * «las dos últimas», «todas menos la primera»; null when it does not say.
 * «La segunda línea», «todas las letras» and «el 2 de mayo» are something else.
 */
function picturesMeant(text, count) {
  if (!(count > 1)) return null;
  const clauses = clausesOf(fold(text).replace(/(\d),(?=\d)/g, '$1, ')).map((clause) => marked(clause.replace(A_DATE_RE, ' '), PICTURES));
  const places = [...Array(count).keys()];
  const numbered = (list) => {
    let named = false;
    return list.flatMap((clause, at) => {
      const more = (named && ONE_MORE_RE.exec(clause)) || (ONE_MORE_RE.test(list[at + 1] || '') && FIRST_OF_SOME_RE.exec(clause));
      const said = more ? [more[1] - 1] : [...clause.matchAll(ORDINAL_RE)].map(([, word, short, last, middle, number]) => (
        last ? count - 1 : middle ? (count === 3 ? 1 : -1) : number ? (NUMBERS[number] || Number(number)) - 1 : ORDINALS[word || short]
      ));
      named = said.length > 0;
      return said;
    }).filter((place) => place >= 0 && place < count);
  };
  const every = clauses.findIndex((clause) => {
    const said = EVERY_ONE_RE.exec(clause);
    return said && (!said[1] || (COUNTS[said[1]] || Number(said[1])) === count);
  });
  if (every >= 0) {
    const rest = [clauses[every].split(BUT_RE).slice(1).join(' '), ...clauses.slice(every + 1)];
    const without = BUT_RE.test(clauses[every]) ? numbered(rest) : [];
    return places.filter((place) => !without.includes(place));
  }
  for (const clause of clauses) {
    const [, before, end, endFirst, after, english, englishCount] = ENDS_RE.exec(clause) || [];
    const many = COUNTS[before || after || englishCount] || Number(before || after || englishCount);
    if (many > 0) return /^(?:primer|first)/.test(end || endFirst || english) ? places.slice(0, many) : places.slice(-many);
  }
  const named = [...new Set(numbered(clauses))];
  return named.length ? named : null;
}

/** The one of `count` pictures that is changed. */
const pictureOrdinal = (text, count) => picturesMeant(text, count)?.[0] ?? null;

// ── The pictures an answer links ──────────────────────────────────────────
/** Three exchanges: what a person can still mean without naming it. */
const PICTURE_IN_VIEW = 6;
const PICTURE_LINK_RE = /\/api\/agent\/artifact\/([a-f0-9]{6,64})\?name=([^"\s)\\]+\.(?:png|jpe?g|webp|gif|avif))\b/gi;
const DRAWN_NAME_RE = /^(?:image|imagen_editada)_[0-9a-f]{8}(?:_\d+)?\.(?:png|jpe?g|webp|gif|avif)$/i;

/**
 * The tools of the chat leave their pictures as links in the text. `figure` is
 * a chart or a drawing made with code: it can be asked about, and a change to
 * it («las barras en rojo») is made with the code, never redrawn.
 *
 * @returns {Array<{ id: string, name: string, figure: boolean }>}
 */
const linkedPictures = (content) => [...String(content || '').matchAll(PICTURE_LINK_RE)]
  .map(([, id, name]) => ({ id: `artifact:${id}`, name, figure: !DRAWN_NAME_RE.test(name) }));

module.exports = { PICTURE_IN_VIEW, linkedPictures, pictureCount, mayBeOne, pictureRequest, recordingRequest, videoRequest, asksForWords, turnsIntoText, askedPicture, onlyAsksPicture, namesExercise, wantsPicture, namesAFile: (text) => namesAFile(fold(text)), pictureDoubt, ordersWriting, picturesMeant, pictureOrdinal, bindsPictures, ordersIn, saysHowItShouldBe };
