'use strict';

/**
 * Does this message ask for a NEW picture (or a video, a song, a voice)? One
 * rule for the browser, which can call the image model straight away, and the
 * server, which can force the media tool. Pure: no imports, no I/O.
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

const LONGEST = 4000;
// Lower case, no accents, chat shorthand spelled out, and what a picture must
// say taken out of the order («… que diga "¿Listo?"»).
const fold = (text) => String(text == null ? '' : text).slice(0, LONGEST).toLowerCase()
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/"[^"\n]{0,200}"|«[^»\n]{0,200}»|“[^”\n]{0,200}”/g, ' "" ')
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

const CREATE = all('cre(?:a|e|es|as|ar)', 'gener(?:a|e|es|as|ar)', 'ha(?:z|ga|gas|ces|cer)', 'disen(?:a|e|es|as|ar)', 'elabor(?:a|e|es|as|ar)',
  'realiz(?:a|as|ar)', 'realic(?:e|es)', 'prepar(?:a|e|es|as|ar)', 'produ(?:ce|ces|cir|zca|zcas)', 'arm(?:a|e|es|as|ar)', 'construye') + PRON;
const CREATE_EN = '(?:make|create|generate|design|render|produce)(?: me| us)?';
const DRAW = all('dibuj(?:a|e|es|as|ar)', 'pint(?:a|e|es|as|ar)', 'ilustr(?:a|e|es|as|ar)', 'bocet(?:a|ar)', 'caricaturiz(?:a|ar)') + PRON;
const DRAW_EN = '(?:draw|paint|sketch|illustrate)(?: me| us)?';
const WISH = all('(?:quier(?:o|e|emos)|quisiera(?:mos)?|necesit(?:o|a|amos)|dese(?:o|amos))(?: ver| tener)?', 'sorprende(?:me|nos) con', 'me gustaria(?: tener| ver)?',
  '(?:da|dar|de|des)(?:me|nos)', '(?:me|nos) (?:das|pasas|muestras|regalas|mandas|envias)', 'pon(?:me|nos)', 'muestra(?:me|nos)', 'ensena(?:me|nos)', 'pasa(?:me|nos)', 'regala(?:me|nos)', 'manda(?:me|nos)', 'envia(?:me|nos)',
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
const NUMBER = '(?:\\d{1,2}|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|two|three|four|five|six|seven|eight|nine|ten)';
const SOME = `(?:(?:un|una|unos|unas|otr[oa]s?|algun|algun[oa]s?|vari[oa]s|much[oa]s|mas|nuev[oa]s?|a|an|another|some|more|one|new|${NUMBER}|un[ao]? (?:par|serie|coleccion|juego|set) de|a (?:couple|series|set) of)\\s+)`;
const GLUE = 'de|del|la|el|lo|los|las|con|para|por|en|a|al|sobre|que|y|e|o|u|sin|mi|mis|tu|tus|su|sus|este|esta|estos|estas|esto|ese|esa|esos|esas|eso|como|segun|hacia|desde|entre|contra|cada|of|the|with|for|about|from|to|into|in|on|that|this|my|your|his|her|its|and|or|un|una|is|are|es|son';
// Up to three plain words between «una» and «imagen»: «una hermosa imagen».
const ADJ = `(?:(?!(?:${GLUE})\\b)[a-z0-9<>-]+\\s+){0,3}`;
const KIND_OF = '(?:(?:disenos?|propuestas?|idea|modelos?) de (?:un |una )?)?';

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

const RECORDINGS = nouns('videos?', 'video ?clips?', 'clips?', 'reels?', 'cortometrajes?', 'animacion(?:es)?', 'trailers?', 'teasers?', 'cancion(?:es)?', 'musica', 'melodias?', 'instrumental(?:es)?', 'banda sonora', 'pistas? (?:de musica|de audio|musical(?:es)?|instrumental(?:es)?)', 'efectos? de sonido', 'jingles?',
  'temas? musical(?:es)?', 'audios?', 'voz', 'voces', 'narracion(?:es)?', 'locucion(?:es)?', 'podcasts?', 'audiolibros?', 'doblaje', 'songs?', 'music', 'tunes?', 'beats?', 'soundtracks?', 'voice ?overs?', 'speech');
const MADE_RECORDING_RE = new RegExp(`^(?:me |nos )?(?:${CREATE}|(?:compon(?:e|er|ga|gas)?|grab(?:a|ar|e|es))${PRON}|${CREATE_EN}|compose|record)${AFTER_VERB}(?:${SOME}|(?:el|la|los|las|the)\\s+)?${ADJ}${NOUN}`);
const WISHED_RECORDING_RE = new RegExp(`^(?:${WISH})${AFTER_VERB}${SOME}${ADJ}${NOUN}`);
const CARRIED_RECORDING_RE = new RegExp(`^${SOME}${ADJ}${NOUN}`);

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
const NOT_A_PICTURE_RE = /\bimagen\s+(?:clara|completa|general|global|real)\s+(?:de|del|sobre)\b|\b(?:fotos?|imagen(?:es)?)\s+(?:tuyas?|de ti)\b|\b(?:photo|picture|image) of you(?:rself)?\b|\bimagen(?:es)?\s+(?:corporativa|mental|literaria|poetica|sensorial|publica|personal|profesional|institucional|propia|positiva|negativa|de marca|de docker|docker|iso|de disco|del sistema|de contenedor|de linux|de ubuntu)\b|\b(?:buena|mala|mejor)\s+imagen\b(?!\s+de\s+un)|\bdocker image|\bcaballo de troya\b/;
const CODE_RE = /\b(?:html|css|svg|javascript|typescript|python|java|react|codigo|code|script|canvas|p5|three ?js|ascii|latex|tikz|matplotlib|mermaid|figma|autocad|dxf|docker|scratch|unity|excalidraw|en texto|con (?:letras|caracteres|emojis))\b/;
const INTO_A_FILE_RE = /\b(?:en|al|a|dentro de|into|in|to)\s+(?:el|la|un|una|mi|este|esta|the|my|this)?\s*(?:word|docx?|excel|xlsx|power ?point|pptx?|presentacion|diapositivas?|laminas?|documento|informe|tesis|pdf|hoja de calculo)\b/;
const CRAFT_OR_TEXT_RE = /\b(?:con|de|en)\s+(?:plastilina|papel|origami|globos?|crochet|fieltro|goma eva|foami|carton|lego|tela|madera|arcilla|masa)\b|\b(?:novela|cuento|historia|poema|cancion|chiste|adivinanza|fabula|receta|juego|videojuego|rol|dnd|partida|campana|palabras|parrafos?|lineas de texto|paso a paso|app|aplicacion|web|bot|sistema|programa)\b/;
// Drawings that carry data, geometry or structure: an image model gets the
// numbers and the labels wrong; the chat has charts, diagrams and formulas.
const TECHNICAL_RE = /\b(?:grafic[oa]s?|curvas?|funcion(?:es)?|ecuacion(?:es)?|diagramas?|esquemas?|mapas? (?:conceptual(?:es)?|mental(?:es)?|de|del)|organigramas?|flujogramas?|cuadros?(?! (?:al|de una?|abstracto)\b)|tablas?|planos?|circuitos?|triangulos?|cuadrados?|rectangulos?|circulos?|poligonos?|angulos?|rectas?|vector(?:es)?|ejes?|parabolas?|moleculas?|estructuras?|atomos?|arbol(?:es)? (?:genealogico|binario|de decision|de problemas)|lineas? de tiempo|histogramas?|datos|ventas|resultados?|respuestas?|wireframes?|interfaz|proceso|ciclo|flowcharts?|charts?|graphs?|plots?|curves?|triangles?|circles?|squares?|mind ?maps?|timelines?|diagrams?|tables?|circuits?)\b/;
// The description lives in the conversation, not in the message.
const FROM_CONTEXT_RE = /\b(?:esto|eso|aquello|ello|lo (?:que|anterior|mismo|de arriba|de antes)|anterior(?:es)?|de arriba|(?:este|esta|ese|esa|estos|estas|esos|esas|el|la|del|mi|tu|su)\s+(?:texto|historia|cuento|poema|resumen|respuesta|informe|parrafo|personaje|descripcion|idea|conversacion|tema|explicacion|contenido|articulo|documento|archivo|pdf|word|guion|prompt|capitulo|tarea|ejercicio)|this|that|it|the (?:text|story|poem|summary|answer|description|character|document|above))\b/;
const LIKE_THE_LAST_RE = /^\s*(?:mas|menos|mejor|igual|parecid[oa]s?|similar(?:es)?|diferentes?|distint[oa]s?|iguales|like|similar|different|better|bigger|smaller)\b/;

// ── A text answer is wanted ───────────────────────────────────────────────
const QUESTION_RE = /^(?:(?:y|pero|entonces|and|so|but)\s+)?(?:(?:a|de|en|con|desde|hasta|sobre|segun)\s+)?(?:que\b(?!\s+(?:sea|sean|tenga|tengan|este|esten|quede|diga|muestre|salga|aparezca|parezca|lleve|incluya|contenga|se vean?|se note|haya|use)\b)|cual(?:es)?\b|cuando\b|donde\b|quien(?:es)?\b|cuant[oa]s?\b|por ?que\b|para que\b|como\s+(?:se|puedo|podria|hago|hacer|crear|creo|funciona|es|son|esta|estan|quedo|quedaria|te|lo|la|le|dibujo|dibujar|puede|debo|saber)\b|what|which|how|why|when|where|who|whose)\b/;
// «está muy oscura» is a remark; «¿está bien?» is a question.
const YES_NO_RE = /^(?:(?:y|pero|entonces|and|so|but)\s+)?(?:es|son|esta|estan|hay|tiene|sera|seria|is|are|does|do|did)\b/;
const ANSWER_VERB = '(?:resuelv|resolv|respond|respuest|contest|explic|dime|digame|decime|indic|calcul|resum|redact|escrib|describ|analiz|analic|traduc|transcrib|leer?me|lee\\b|cuent|investig|busc|averigu|compar|corrig|correg|revis|verific|comprueb|identific|extra|enumer|menciona|defin|desarroll|demuestr|justific|evalu|opin|recomiend|suger|sugier|aconsej|ayud|interpret|soluc|solve|answer|explain|tell|describe|write|summar|translat|read|find|search|calculat|check|compare|help|list (?:the|all|some))';
const ANSWER_LEAD_RE = new RegExp(`^(?:me |nos )?(?:${ANSWER_VERB})`);
const ANSWER_THING_RE = /\b(?:respuestas?|resultados?|solucion(?:es)?|explicacion|significado|alternativa correcta|opcion correcta|clave correcta|ejercicios?|preguntas?|problemas?|tareas?|deberes|examen|answers?|solution|exercises?|homework|questions?)\b/;
const TO_TEXT_RE = /\b(?:a|en|como|to|into|as)\s+(?:un |una |el |la )?(?:texto|word|docx?|excel|xlsx?|csv|pdf|tabla|lista|text|table|list|spreadsheet|html|codigo|json|markdown)\b/;
const GIVEN_PICTURE_RE = /\b(?:que|qu|q|qie|k|ke)\s+(?:yo\s+)?(?:te|les|le)?\s*(?:di|doy|envie|mande|pase|adjunte|subi|comparti|mostre|puse|enviado|adjuntado)\b|\b(?:adjunt[oa]|subid[oa]|enviad[oa])\b/;

const OTHER_THING_RE = /\b(?:videos?|videoclips?|clips?|reels?|animacion(?:es)?|audios?|podcasts?|cancion(?:es)?|musica|melodias?|word|docx?|excel|xlsx?|ppt|pptx|power ?point|presentacion(?:es)?|diapositivas?|pdf|documentos?|informes?|ensayos?|tablas?|textos?|cuentos?|poemas?|historias?|descripcion(?:es)?|resumen|guion|prompts?|captions?|web|pagina|app|codigo|songs?|documents?|reports?|slides?|presentation|spreadsheet|story|poem|essay)\b/;

const POLITE = all('por favor', 'porfa(?:vor|s|is|vorcito)?', 'please', 'pls', 'plis', 'hola+', 'hello', 'hi', 'hey', 'oye', 'buenas(?: tardes| noches)?', 'buenos dias', 'ok(?:ay|ey)?', 'vale', 'listo', 'bien', 'bueno', 'perfecto', 'genial', 'excelente', 'gracias', 'thanks', 'si', 'yes', 'ahora', 'now', 'ya', 'entonces', 'luego', 'despues', 'then',
  'primero', 'tambien', 'also', 'ademas', 'solo', 'solamente', 'just', 'mejor', 'y', 'e', 'and', 'pero', 'but', 'sino', 'a ver', 'sira(?:gpt)?', 'profe(?:sor|sora)?', 'amig[oa]', 'quier(?:o|e) que', 'necesito que', 'quisiera que', 'me gustaria que', 'i want you to', 'i need you to', 'd like you to',
  '(?:me |nos )?(?:puedes|podrias|puede|podria|podes)', 'can you', 'could you', 'would you', 'will you', '(?:me )?ayud(?:a|ame|as)(?: a| con)?', 'help me(?: to)?', 'vamos a', 'let s', 'intenta', 'trata de', 'es que');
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
  if (!first || question || ANSWER_THING_RE.test(clause) || GIVEN_PICTURE_RE.test(clause) || ASKED_INSIDE_RE.test(clause)) return null;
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
    if (found && !NOT_A_PICTURE_RE.test(found.text) && !CODE_RE.test(found.text) && !INTO_A_FILE_RE.test(found.text)) {
      picture = { ...found, index };
      carried = true;
      return;
    }
    const order = ORDER_RE.test(body);
    if (wantsWords(body, question) || INTO_A_FILE_RE.test(body)
      || ((order || carried) && OTHER_THING_RE.test(body) && !/^(?:que|con|en|para|de)\b/.test(body))) other = true;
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
      && !GIVEN_PICTURE_RE.test(described) && !(picture.named && TECHNICAL_RE.test(picture.shows)),
  };
}

/** The message asks for a new video, song, voice or other recording. */
function recordingRequest(text) {
  let carried = false;
  return clausesOf(fold(text)).some((clause) => {
    if (REFUSED_RE.test(clause)) { carried = REFUSED_ORDER_RE.test(clause); return false; }
    const body = withoutLead(clause);
    for (const text of new Set([body, body.replace(CONTEXT_FIRST_RE, '')])) {
      const order = marked(text, RECORDINGS);
      if (MADE_RECORDING_RE.test(order) || WISHED_RECORDING_RE.test(order) || (carried && CARRIED_RECORDING_RE.test(order))) return true;
    }
    if (ORDER_RE.test(body)) carried = true;
    return false;
  });
}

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

/** «convierte la imagen a texto», «pasa la foto a una tabla». */
const turnsIntoText = (text) => clausesOf(fold(text)).some((clause) => TO_TEXT_RE.test(clause));

// «la foto», «esa imagen», «mi captura» is one of the chat's; «una foto» and
// «fotos» are any.
const ONE_PICTURE = all('imagen(?:cita)?', TYPOED_IMAGE, 'foto', 'fotito', 'fotografia', 'captura', 'screenshot', 'pantallazo', 'dibujo', 'ilustracion', 'logo', 'cartel', 'afiche', 'poster', 'banner', 'image', 'photo', 'picture');
const ANY_PICTURE_RE = new RegExp(`\\b(?:una?|otr[oa]|cualquier|an?|any|some|another) ${ONE_PICTURE}\\b`, 'g');
const SEEN_PICTURE_RE = new RegExp(`\\b${ONE_PICTURE}\\b|\\b(?:l[oa]s|est[oa]s|es[oa]s|aquell[oa]s|mis|tus|dos|tres|cuatro|amb[oa]s|the|these|those|my|your|both|two|three) (?:\\w+ )?${ONE_PICTURE}e?s\\b`);
const INSIDE_A_FILE_RE = /\b(?:documentos?|archivos?|pdf|word|docx?|excel|xlsx?|ppt|pptx|presentacion(?:es)?|diapositivas?|laminas?|informe|tesis|paginas?|web|libro|document|file|slides?|page|website)\b/;
const DRAWN_HERE_RE = /\b(?:hiciste|creaste|generaste|dibujaste|disenaste|editaste|(?:me|nos) (?:diste|mostraste|enviaste|mandaste|pasaste)|you (?:made|created|generated|drew|gave|sent|showed))\b/;
// Nobody draws an exercise to be solved: it is on the picture the user sent.
const EXERCISE_RE = /\b(?:ejercicios?|problemas?|preguntas?|alternativas?|opcion(?:es)?|respuestas?|solucion(?:es)?|resuelv\w+|enunciados?|examen|tarea|exercises?|questions?|answers?|solve)\b/;
const SEVERAL_PICTURES_RE = /\b(?:imagenes|fotos|fotitos|fotografias|capturas|screenshots|pantallazos|dibujos|ilustraciones|logos|carteles|afiches|posters|banners|images|photos|pictures|amb[oa]s|both|primer[oa]?|segund[oa]|tercer[oa]?|first|second|third|compar\w*)\b/;

/**
 * A question about a picture the chat already shows («de la imagen que te di,
 * ¿cuál es la respuesta correcta?»): whose picture it is first looked for in,
 * and whether the words mean more than the latest one. Null for anything else.
 */
function askedPicture(text) {
  const raw = fold(text);
  if (!SEEN_PICTURE_RE.test(raw.replace(ANY_PICTURE_RE, ' ')) || INSIDE_A_FILE_RE.test(raw) || NOT_A_PICTURE_RE.test(raw)
    || pictureRequest(text).asks || !(asksForWords(text) || turnsIntoText(text))) return null;
  const given = GIVEN_PICTURE_RE.test(raw) || /\bmis? (?:imagen|foto|captura|dibujo)/.test(raw);
  const from = given ? 'USER' : DRAWN_HERE_RE.test(raw) ? 'ASSISTANT' : EXERCISE_RE.test(raw) ? 'USER' : null;
  return { from, several: SEVERAL_PICTURES_RE.test(raw) };
}

module.exports = { pictureRequest, recordingRequest, asksForWords, turnsIntoText, askedPicture };
