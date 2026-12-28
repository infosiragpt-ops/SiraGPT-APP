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

const { meantWords } = require('../meant-words');
const { asksOnlyForFormat } = require('./picture-format');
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
const TYPOED_IMAGE = '(?:imgaen|imagn|imgen|imajen|imangen|imagne|iamgen|aimgen|imegen)(?:es)?';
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
// «tres hermosas imágenes», but in «9:16 y tres imágenes» the count is three.
const COUNTED = `(?:(l[ao]s|est[ao]s|es[ao]s|mis|tus|sus|the|these|those|my|your) )?(${COUNT}) (?:(?!(?:${COUNT}) )[a-z]+ )?`;
const VERSIONS_RE = new RegExp(`\\b${COUNTED}(?:versiones|variaciones|variantes|opciones|propuestas|versions|variations|options)\\b`);
const FIRST_PICTURE_RE = new RegExp(`(?:\\b${COUNTED}(?:de )?)?${NOUN}`);
// Each slide of a carousel and each page of a comic is a picture.
const PIECE_BY_PIECE_RE = new RegExp(`\\b(?:carrusel|carousel|comic|historieta)\\b.{0,40}? (?:de|en|con|of|with) ()(${COUNT}) (?:laminas|slides|imagenes|fotos|publicaciones|posts|paginas|images|photos|pages)\\b`);

// One picture, and how many there are of something in it: «una infografía con 8 iconos», «a sheet with 9 stickers».
const HAS_THEM_RE = new RegExp(`\\b(?:una?|an?|el|la|the|mi|my) (?:[a-z]+ ){0,2}?(?:${[
  'infografia', 'infographic', 'lamina', 'hoja', 'sheet', 'menu', 'portada', 'cover', 'tarjeta', 'card', 'postal', 'postcard', 'invitacion', 'invitation', 'folleto', 'brochure', 'calendario', 'calendar',
  'cartilla', 'plantilla', 'template', 'tablero', 'board', 'moodboard', 'diagrama', 'diagram', 'mapa', 'map', 'etiqueta', 'label', 'pizarra', 'cuadro',
].join('|')})\\b.{0,60}? (?:con|with) $`);

/**
 * How many pictures the message asks for («tres imágenes», «un par de logos»),
 * or null. «Una foto de varias personas» and «ponle dos pájaros» count what is
 * in the picture, and «une las tres fotos» the ones there are.
 */
function pictureCount(text) {
  const words = clausesOf(fold(text)).join(' ');
  const shown = marked(words, PICTURES);
  const first = FIRST_PICTURE_RE.exec(shown);
  const [, given, count] = PIECE_BY_PIECE_RE.exec(words) || VERSIONS_RE.exec(words) || (first && !HAS_THEM_RE.test(shown.slice(0, first.index)) && first) || [];
  const pictures = given ? 0 : COUNTS[count] || Number(count);
  return pictures > 1 ? pictures : null;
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
  'invitacion(?:es)?', 'tarjet(?:it)?as?', 'letreros?', 'pancartas?', 'gigantografias?', 'etiquetas?', 'comics?', 'historietas?', 'vinetas?', 'caratulas?', 'portadas?', 'personajes?', 'mascotas?', 'uniformes?', 'camisetas?', 'camisas?', 'poleras?', 'polos?',
  'empaques?', 'envases?', 'escudos?', 'emblemas?', 'banderas?', 'banderines', 'sellos?', 'volantes?', 'folletos?', 'infografias?', 'anuncios?', 'publicidad(?:es)?', 'publicacion(?:es)?', 'posts?', 'historias? (?:de|para) \\w+', 'estados? (?:de|para) \\w+', 'menus?', 'calendarios?', 'almanaques?', 'diplomas?', 'certificados?',
  'fondos?', 'disenos?', 'arte', 'escenas?', 'carrusel(?:es)?', 'carousels?', 'laminas?', 'story ?boards?', 'barajas?', 'flash ?cards?', 'mockups?', 'fachadas?', 'mapas?', 'postal(?:es)?', 'cuadros?', 'moodboards?', 'colorear', 'silueta', 'robots?', 'monstruos?', 'heroes?', 'casas?',
  'invitations?', 'cards?', 't ?shirts?', 'signs?', 'labels?', 'covers?', 'characters?', 'comic strips?', 'scenes?', 'designs?', 'brochures?', 'badges?', 'patterns?', 'mascots?', 'postcards?', 'infographics?',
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
  if (asks) return 'any';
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

module.exports = { PICTURE_IN_VIEW, linkedPictures, pictureCount, pictureRequest, recordingRequest, videoRequest, asksForWords, turnsIntoText, askedPicture, onlyAsksPicture, namesExercise, wantsPicture, namesAFile: (text) => namesAFile(fold(text)), pictureDoubt, ordersWriting, picturesMeant, pictureOrdinal, bindsPictures, ordersIn, saysHowItShouldBe };
