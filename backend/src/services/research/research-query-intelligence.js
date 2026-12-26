'use strict';

const { routeDiscipline } = require('./research-discipline-router');

/**
 * research-query-intelligence — turn a raw, natural-language research request
 * into a structured search plan: detected language, content terms, extracted
 * filters (year range / study type / language / open-access), and a small set
 * of expanded query variants (bilingual ES/EN synonyms + translations) so the
 * unified scientific search casts a wider, smarter net than the user's literal
 * phrasing.
 *
 * Fully deterministic + offline (no LLM, no network). A compact bilingual
 * research lexicon drives synonym/translation expansion; everything degrades
 * gracefully to the normalised literal query when nothing matches.
 */

function _stripDia(s) {
  return String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
}

// Diacritics are stripped on both the input (in contentTerms) and here, so a
// Spanish stopword written with an accent still matches an un-accented token.
const STOPWORDS = new Set((
  'the a an of and or in on for to with from by at as is are be was were this that these those ' +
  'about over under between into during such using based study studies research paper papers article articles ' +
  'una un el la los las de del y o en con por para a al se su sus es son lo le les como sobre entre ' +
  'segun según mas más muy entre cuales cuáles sobre acerca trabajo articulo artículo artículos estudio estudios ' +
  'busca buscame búscame encuentra dame quiero necesito hazme sobre tema temas cientifico científico cientificos científicos ' +
  'publicado publicada publicados publicadas publicacion publicación publicaciones published publication publications'
).split(/\s+/).filter(Boolean).map((w) => _stripDia(w.toLowerCase())));

// Bilingual research-domain lexicon: each entry maps a concept to its ES + EN
// surface forms. Used both to TRANSLATE detected terms across languages and to
// add near-synonyms, broadening recall without drifting off-topic.
const LEXICON = [
  {
    es: ['aprendizaje autorregulado', 'autorregulacion del aprendizaje', 'autorregulación del aprendizaje', 'autorregulado'],
    en: ['self-regulated learning', 'self regulated learning', 'learning self-regulation'],
  },
  {
    es: ['educacion superior', 'educación superior', 'universidad', 'universitario'],
    en: ['higher education', 'university', 'tertiary education'],
  },
  {
    es: ['gestion administrativa', 'gestión administrativa', 'administracion organizacional', 'administración organizacional'],
    en: ['administrative management', 'public administration', 'organizational management'],
  },
  {
    es: ['gestion publica', 'gestión pública', 'administracion publica', 'administración pública'],
    en: ['public management', 'public administration', 'public sector management'],
  },
  {
    es: ['gestion empresarial', 'gestión empresarial', 'administracion de empresas', 'administración de empresas'],
    en: ['business management', 'business administration', 'corporate management'],
  },
  {
    es: ['gestion del talento', 'gestión del talento', 'recursos humanos', 'talento humano'],
    en: ['human resource management', 'talent management', 'human resources'],
  },
  {
    es: ['transformacion digital', 'transformación digital'],
    en: ['digital transformation', 'digitalization'],
  },
  {
    es: ['cadena de suministro', 'logistica', 'logística'],
    en: ['supply chain management', 'supply chain', 'logistics'],
  },
  {
    es: ['desempeno laboral', 'desempeño laboral', 'rendimiento laboral'],
    en: ['job performance', 'work performance', 'employee performance'],
  },
  {
    es: ['satisfaccion laboral', 'satisfacción laboral'],
    en: ['job satisfaction', 'work satisfaction'],
  },
  {
    es: ['control interno', 'auditoria interna', 'auditoría interna'],
    en: ['internal control', 'internal audit'],
  },
  {
    es: ['gobierno corporativo'],
    en: ['corporate governance'],
  },
  {
    es: ['economia circular', 'economía circular'],
    en: ['circular economy'],
  },
  {
    es: ['inteligencia emocional'],
    en: ['emotional intelligence'],
  },
  {
    es: ['rendimiento academico', 'rendimiento académico', 'desempeno academico', 'desempeño académico'],
    en: ['academic performance', 'academic achievement'],
  },
  {
    es: ['desarrollo sostenible', 'desarrollo sustentable'],
    en: ['sustainable development'],
  },
  {
    es: ['comportamiento organizacional', 'cultura organizacional'],
    en: ['organizational behavior', 'organizational culture'],
  },
  { es: ['gestion', 'gestión', 'administracion', 'administración'], en: ['management', 'administration'] },
  { es: ['empresa', 'empresas', 'empresarial'], en: ['business', 'enterprise', 'firm', 'company'] },
  { es: ['educacion', 'educación', 'educativo', 'educativa', 'educativos', 'educativas'], en: ['education', 'educational', 'learning'] },
  { es: ['salud', 'sanitario'], en: ['health', 'healthcare'] },
  { es: ['aprendizaje'], en: ['learning'] },
  { es: ['inteligencia artificial', 'ia'], en: ['artificial intelligence', 'ai', 'machine learning'] },
  { es: ['rendimiento', 'desempeño', 'desempeno'], en: ['performance'] },
  { es: ['productividad'], en: ['productivity'] },
  { es: ['liderazgo'], en: ['leadership'] },
  { es: ['motivacion', 'motivación'], en: ['motivation'] },
  { es: ['calidad'], en: ['quality'] },
  { es: ['sostenibilidad', 'sostenible'], en: ['sustainability', 'sustainable'] },
  { es: ['innovacion', 'innovación'], en: ['innovation'] },
  { es: ['estrategia', 'estrategico', 'estratégico'], en: ['strategy', 'strategic'] },
  { es: ['publico', 'público', 'publica', 'pública'], en: ['public'] },
  { es: ['mercado', 'marketing'], en: ['market', 'marketing'] },
  { es: ['clima laboral', 'clima organizacional', 'clima institucional'], en: ['organizational climate', 'work climate'] },
  { es: ['clima escolar', 'clima de aula'], en: ['school climate', 'classroom climate'] },
  { es: ['clima social familiar', 'clima familiar'], en: ['family climate', 'family environment'] },
  { es: ['organizacional'], en: ['organizational', 'organisational'] },
  { es: ['psicologia', 'psicología'], en: ['psychology', 'psychological'] },
  {
    es: ['cambio climatico', 'cambio climático', 'clima'],
    en: ['climate change', 'climate'],
    // «clima laboral», «school climate»: how people get along, not the weather.
    unless: /\bclima (?:laboral|organizacional|institucional|escolar|educativo|social|familiar|motivacional|de aula|de seguridad)\b|\b(?:organi[sz]ational|work|school|classroom|family|social|safety|motivational) climate\b/g,
  },
  { es: ['energia', 'energía'], en: ['energy'] },
  { es: ['agua'], en: ['water'] },
  { es: ['genero', 'género'], en: ['gender'] },
  { es: ['pobreza'], en: ['poverty'] },
  { es: ['economia', 'economía', 'economico', 'económico'], en: ['economy', 'economic', 'economics'] },
  { es: ['finanzas', 'financiero'], en: ['finance', 'financial'] },
  { es: ['turismo'], en: ['tourism'] },
  { es: ['agricultura'], en: ['agriculture', 'agricultural'] },
  { es: ['tecnologia', 'tecnología'], en: ['technology', 'technological'] },
  { es: ['software', 'programacion', 'programación'], en: ['software', 'programming'] },
  { es: ['datos', 'big data'], en: ['data', 'big data'] },
  { es: ['ciberseguridad', 'seguridad informatica'], en: ['cybersecurity', 'information security'] },
  { es: ['covid', 'covid-19', 'coronavirus', 'pandemia'], en: ['covid-19', 'coronavirus', 'pandemic'] },
  { es: ['vacuna', 'vacunacion', 'vacunación'], en: ['vaccine', 'vaccination'] },
  { es: ['cancer', 'cáncer'], en: ['cancer'] },
  { es: ['diabetes'], en: ['diabetes'] },
  // Health, people, technology and society topics seen in real requests: the
  // English form is what English-only indexes (arXiv, DBLP, bioRxiv) match.
  { es: ['telemedicina', 'telesalud', 'teleconsulta'], en: ['telemedicine', 'telehealth', 'teleconsultation'] },
  { es: ['salud mental'], en: ['mental health'] },
  { es: ['hipertension', 'hipertensión'], en: ['hypertension'] },
  { es: ['obesidad', 'sobrepeso'], en: ['obesity', 'overweight'] },
  { es: ['ansiedad'], en: ['anxiety'] },
  { es: ['depresion', 'depresión'], en: ['depression'] },
  { es: ['embarazo', 'gestante', 'gestantes'], en: ['pregnancy', 'pregnant women'] },
  { es: ['enfermeria', 'enfermería'], en: ['nursing'] },
  { es: ['atencion primaria', 'atención primaria'], en: ['primary care', 'primary health care'] },
  { es: ['nutricion', 'nutrición', 'alimentacion', 'alimentación'], en: ['nutrition', 'diet'] },
  { es: ['enfermedad', 'enfermedades'], en: ['disease', 'diseases'] },
  { es: ['tratamiento', 'tratamientos'], en: ['treatment', 'therapy'] },
  { es: ['paciente', 'pacientes'], en: ['patient', 'patients'] },
  { es: ['medicina'], en: ['medicine'] },
  { es: ['clinico', 'clínico', 'clinica', 'clínica'], en: ['clinical'] },
  { es: ['ciencia', 'ciencias', 'cientifico', 'científico'], en: ['science', 'scientific'] },
  { es: ['ninos', 'niños', 'infancia', 'infantil'], en: ['children', 'childhood'] },
  { es: ['adolescentes', 'adolescencia'], en: ['adolescents', 'adolescence'] },
  { es: ['adultos mayores', 'envejecimiento'], en: ['older adults', 'aging'] },
  { es: ['estudiantes', 'alumnos'], en: ['students'] },
  { es: ['docentes', 'profesores', 'maestros'], en: ['teachers'] },
  { es: ['mujeres'], en: ['women'] },
  { es: ['aprendizaje automatico', 'aprendizaje automático'], en: ['machine learning'] },
  { es: ['aprendizaje profundo'], en: ['deep learning'] },
  { es: ['redes neuronales', 'red neuronal'], en: ['neural networks', 'neural network'] },
  { es: ['vision por computadora', 'visión por computadora', 'vision artificial', 'visión artificial'], en: ['computer vision'] },
  { es: ['procesamiento de lenguaje natural'], en: ['natural language processing'] },
  { es: ['modelos de lenguaje', 'modelo de lenguaje'], en: ['language models', 'large language models'] },
  { es: ['algoritmo', 'algoritmos'], en: ['algorithm', 'algorithms'] },
  { es: ['robotica', 'robótica'], en: ['robotics'] },
  { es: ['internet de las cosas'], en: ['internet of things'] },
  { es: ['computacion en la nube', 'computación en la nube'], en: ['cloud computing'] },
  { es: ['cadena de bloques'], en: ['blockchain'] },
  { es: ['comercio electronico', 'comercio electrónico'], en: ['e-commerce', 'electronic commerce'] },
  { es: ['violencia'], en: ['violence'] },
  { es: ['migracion', 'migración', 'migrantes'], en: ['migration', 'migrants'] },
  { es: ['contaminacion', 'contaminación'], en: ['pollution', 'contamination'] },
  { es: ['mineria', 'minería'], en: ['mining'] },
  { es: ['contabilidad'], en: ['accounting'] },
  { es: ['politicas publicas', 'políticas públicas'], en: ['public policy'] },
  { es: ['seguridad alimentaria'], en: ['food security'] },
  { es: ['biodiversidad'], en: ['biodiversity'] },
  { es: ['calidad de vida'], en: ['quality of life'] },
  { es: ['impacto', 'impactos'], en: ['impact', 'impacts'] },
  { es: ['efecto', 'efectos'], en: ['effect', 'effects'] },
  { es: ['relacion', 'relación', 'relaciones'], en: ['relationship', 'relationships'] },
  { es: ['factores', 'factor'], en: ['factors', 'factor'] },
  { es: ['riesgo', 'riesgos'], en: ['risk', 'risks'] },
  { es: ['programa', 'programas'], en: ['program', 'programs'] },
  { es: ['vida'], en: ['life'] },
  { es: ['investigacion', 'investigación', 'investigaciones'], en: ['research'] },
];

// Study-type detectors (bilingual). Drives both filter extraction and the
// synthesiser's evidence-quality weighting.
const STUDY_TYPES = [
  { type: 'meta_analysis', re: /\bmeta[- ]?an[aá]lisis\b|\bmeta[- ]?analysis\b/i },
  { type: 'systematic_review', re: /\brevisi(?:[oó]n|ones) sistem[aá]ticas?\b|\bsystematic reviews?\b/i },
  { type: 'review', re: /\brevisi(?:[oó]n|ones)( de literatura| bibliogr[aá]ficas?)?\b|\bliterature reviews?\b|\bscoping reviews?\b/i },
  { type: 'rct', re: /\bensayo cl[ií]nico( aleatorizado)?\b|\brandomi[sz]ed controlled trial\b|\brct\b/i },
  { type: 'cohort', re: /\bestudio de cohorte\b|\bcohort study\b/i },
  { type: 'case_study', re: /\bestudio de caso\b|\bcase study\b/i },
  { type: 'qualitative', re: /\bcualitativ[oa]\b|\bqualitative\b/i },
  { type: 'quantitative', re: /\bcuantitativ[oa]\b|\bquantitative\b/i },
];

const stripDiacritics = _stripDia;

function detectLanguage(text) {
  const t = ` ${String(text || '').toLowerCase()} `;
  // Accentless Spanish requests («busca papers sobre telemedicina») used to
  // read as English, so no English variant was built for English-only indexes.
  const esHits = (t.match(/[áéíóúñ¿¡]| de | la | el | los | las | con | por | para | sobre | del | en | y | que | una? | como | entre | busca | buscar | dame | gestión | búscame | artículos | articulos | estudios |[a-z]cion | [a-z]+dad /g) || []).length;
  const enHits = (t.match(/ the | of | and | with | for | on | in | about | management | research | study | studies /g) || []).length;
  if (esHits > enHits) return 'es';
  if (enHits > esHits) return 'en';
  return esHits > 0 ? 'es' : 'en';
}

function contentTerms(text) {
  const cleaned = stripDiacritics(String(text || '').toLowerCase())
    .replace(/[^a-z0-9áéíóúñ\s-]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const raw = stripDiacritics(cleaned).split(' ');
  const out = [];
  const seen = new Set();
  for (const w of raw) {
    const word = w.trim();
    if (!word || word.length < 3) continue;
    if (STOPWORDS.has(word)) continue;
    if (/^\d+$/.test(word)) continue;
    if (seen.has(word)) continue;
    seen.add(word);
    out.push(word);
  }
  return out;
}

// The years of a request, as people write them. They choose the articles and
// are never words to look for in one.
const YEAR = '((?:19|20)\\d{2})';
const THE_YEAR = `(?:el\\s+|the\\s+)?(?:a[nñ]o\\s+|year\\s+)?${YEAR}`;
const COUNT_WORDS = ['dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez'];
const PUBLICATIONS = '(?:art[ií]culos?|papers?|estudios?|investigaciones|publicaciones|tesis|fuentes|referencias|articles?|studies)(?:\\s+(?:cient[ií]fic[oa]s?|acad[eé]mic[oa]s?|scientific))?';
const TIMES = {
  // «de 2020 a 2025», «del 2020 al 2025», «entre 2020 y 2025», «desde el 2020 hasta el 2025», «2020-2025»
  range: new RegExp(`(?:\\b(?:entre|between)\\s+${THE_YEAR}\\s*(?:y|and|[-–—])\\s*${THE_YEAR}|(?:\\b(?:desde|del?|from)\\s+)?(?:el\\s+)?(?:a[nñ]o\\s+)?\\b${YEAR}(?:\\s*[-–—]\\s*|\\s+(?:al?|hasta|to|through)\\s+)${THE_YEAR})\\b`, 'gi'),
  since: new RegExp(`\\b(?:desde|since|after|posteriores?\\s+al?|a\\s+partir\\s+del?)\\s+${THE_YEAR}\\b`, 'gi'),
  until: new RegExp(`\\b(?:hasta|until|before|antes\\s+del?|(?:previos?|anteriores?)\\s+al?)\\s+${THE_YEAR}\\b`, 'gi'),
  // «publicados en 2023», «artículos de 2023». «la crisis de 2008» is a topic.
  only: new RegExp(`\\b(?:publicad[oa]s?|published)\\s+(?:en|in|durante)\\s+${THE_YEAR}\\b|\\b(?<=${PUBLICATIONS}\\s+)(?:del?|from)\\s+${THE_YEAR}\\b`, 'gi'),
  lastYears: new RegExp(`(?<![\\p{L}\\p{N}])(?:de\\s+)?(?:l[oa]s\\s+)?(?:[uú]ltim[oa]s?|last|past)\\s+(\\d{1,2}|${COUNT_WORDS.join('|')})\\s+(?:a[nñ]os|years)(?![\\p{L}\\p{N}])`, 'giu'),
  thisYear: /(?<![\p{L}\p{N}])(?:de\s+)?(?:este\s+a[nñ]o|this\s+year)(?![\p{L}\p{N}])/giu,
};
// «artículos de 2020 a 2025», «publicados en revistas entre 1990 y 2000», «artículos (1990-2000)»: when they came out.
const TIED_RE = new RegExp(`(?:\\b(?:publicad[oa]s?|publicaron|salieron|aparecid[oa]s?|editad[oa]s?|escrit[oa]s?|published|written)(?:\\s+(?!(?:sobre|acerca|respecto|about|on)\\s)[^\\s,.;:()]+){0,6}`
  + `|\\b${PUBLICATIONS}(?:\\s+(?:recientes?|nuev[oa]s|indexad[oa]s|recent|(?:de|en|in|from)\\s+(?:espa[nñ]ol|ingl[eé]s|spanish|english|(?:las\\s+)?revistas?|journals?|scielo|scopus|pubmed|redalyc|latindex)))*)\\s*\\(?\\s*$`, 'i');
const RANKS_RE = /\b(?:m[aá]s|most)\s+(?:recientes?|recent)\b|\b(?:priori[zc]|prefer|preferi|orden|primero|first|sort)/i;
const RECENT_RE = /\brecientes?\b|\brecent\b|\b[uú]ltimamente\b/i;
const LONG_AGO = 10; // years: nobody asks for what came out until 2000; «el conflicto de 1980 a 2000» is a topic, and so is «el plan 2025-2030»

/**
 * The text that says when the articles have to come out, and the range of
 * years in it. The years of the topic are left out: «sobre la pandemia
 * (2020-2021), publicados desde 2023» asks for what came out since 2023.
 */
function publicationTime(text) {
  const [found] = text.matchAll(TIMES.range);
  if (!found) return { said: text, range: null };
  const before = text.slice(0, found.index);
  const years = found.slice(1).filter(Boolean).map(Number);
  const rest = `${before} ${text.slice(found.index + found[0].length)}`;
  // «los más recientes», «prioriza los recientes»: which go first, and not since when.
  const saidApart = (RECENT_RE.test(rest) && !RANKS_RE.test(rest)) || ['since', 'until', 'only', 'lastYears', 'thisYear'].some((when) => rest.search(TIMES[when]) >= 0);
  const last = Math.max(...years) - new Date().getFullYear();
  const ofTheTopic = !TIED_RE.test(before.replace(/\s+/g, ' ').slice(-200)) && (saidApart || last < -LONG_AGO || last > 0);
  return ofTheTopic ? { said: rest, range: null, topicYears: found[0] } : { said: text, range: years };
}
const yearsIn = (text, re) => {
  const [found] = String(text).matchAll(re);
  return found && found.slice(1).filter(Boolean);
};

function retrievalText(text) {
  const { topicYears } = publicationTime(String(text || ''));
  const [before, ...after] = topicYears ? text.split(topicYears) : [String(text || '')];
  // «publicados desde 2023» goes whole, and so do the brackets of «(2020-2025)».
  const withoutTimes = (part) => Object.values(TIMES).reduce((rest, re) => rest.replace(re, '\n'), part.replace(/\s+/g, ' '))
    .replace(/(?:\b(?:publicad[oa]s?|published)\s*)?\n/gi, ' ').replace(/\(\s*\)/g, ' ');
  // «la crisis de 2008-2009» keeps its years.
  return [before, after.join(topicYears)].map(withoutTimes).join(topicYears || '')
    // A trailing preference clause describes how to rank the evidence, not the
    // scientific topic itself. Keeping it in the provider query made words
    // such as "sistemática", "DOI" or "pertinencia" outweigh the actual topic.
    .replace(/(?:^|[.;])\s*(?:prioriza(?:r)?|priorice|prefiere|preferir|prioriti[sz]e|prefer)\b[\s\S]*$/i, ' ')
    .replace(/\b(?:de\s+)?acceso abierto\b|\bopen access\b/gi, ' ')
    .replace(/\bdoi(?:\s+verificable)?\b|\bverifiable doi\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractFilters(text) {
  const t = String(text || '');
  const lower = t.toLowerCase();
  const filters = {};
  const nowYear = new Date().getFullYear();

  const { said, range } = publicationTime(lower);
  const [since] = yearsIn(said, TIMES.since) || [];
  if (since) filters.yearFrom = Number(since);
  const [until] = yearsIn(said, TIMES.until) || [];
  if (until) filters.yearTo = Number(until);
  const years = range || yearsIn(said, TIMES.only)?.map(Number);
  if (years) {
    filters.yearFrom = Math.min(...years);
    filters.yearTo = Math.max(...years);
  }
  const [lastN] = yearsIn(said, TIMES.lastYears) || [];
  if (lastN) filters.yearFrom = nowYear - (Number(lastN) || COUNT_WORDS.indexOf(lastN) + 2);
  if (said.search(TIMES.thisYear) >= 0) filters.yearFrom = nowYear;
  // "recientes" / "recent" → last 5 years
  if (!filters.yearFrom && RECENT_RE.test(lower)) {
    filters.yearFrom = nowYear - 5;
  }

  // Language preference
  if (/\ben espa[nñ]ol\b|\bin spanish\b|\bidioma espa[nñ]ol\b/.test(lower)) filters.language = 'es';
  else if (/\ben ingl[eé]s\b|\bin english\b/.test(lower)) filters.language = 'en';

  // Open access
  if (/\bopen access\b|\bacceso abierto\b|\bgratis\b|\bgratuit[oa]s?\b|\bdescargables?\b/.test(lower)) {
    filters.openAccessOnly = true;
  }

  // Peer review is not asserted from a DOI alone. Downstream integrity logic
  // accepts explicitly reviewed records and likely journal publications while
  // still labelling the latter as an inference in the UI.
  if (/\bpeer[- ]reviewed\b|\brevisad[oa]s? por pares\b|\barbitrad[oa]s?\b/.test(lower)) {
    filters.peerReviewedOnly = true;
    filters.excludePreprints = true;
  }

  // Retractions and withdrawals are excluded by default. They are admitted
  // only when the research request is explicitly about those records.
  if (/\bretractad[oa]s?\b|\bretracted\b|\bretractions?\b|\bretractaciones?\b|\bwithdrawn papers?\b/.test(lower)) {
    filters.includeRetracted = true;
  }

  // Study type
  for (const s of STUDY_TYPES) {
    if (s.re.test(t)) {
      filters.studyType = s.type;
      const strictPrefix = /\b(?:solo|solamente|unicamente|únicamente|exclusivamente|only)\b/i;
      filters.studyTypeRequired = strictPrefix.test(t);
      break;
    }
  }

  return filters;
}

function lexiconEntryMatches(entry, topicTerms, fullTextLower) {
  const topic = ` ${stripDiacritics(String(fullTextLower || '').toLowerCase())} `;
  const haystack = entry.unless ? topic.replace(entry.unless, ' ') : topic;
  const terms = entry.unless ? topicTerms.filter((term) => haystack.includes(term)) : topicTerms;
  return [...entry.es, ...entry.en].some((form) => {
    const normalized = stripDiacritics(form.toLowerCase());
    const formTerms = normalized.split(/\s+/).filter(Boolean);
    const termMatch = formTerms.length === 1
      ? terms.includes(formTerms[0])
      : formTerms.every((term) => terms.includes(term));
    return termMatch || haystack.includes(` ${normalized} `);
  });
}

function matchedConceptGroups(terms, fullTextLower) {
  const groups = [];
  for (const entry of LEXICON) {
    if (!lexiconEntryMatches(entry, terms, fullTextLower)) continue;
    const forms = Array.from(new Set([...entry.es, ...entry.en]
      .map((form) => stripDiacritics(form.toLowerCase()).replace(/\s+/g, ' ').trim())
      .filter(Boolean)));
    // Single-word synonym sets improve recall, but exact concept validation is
    // reserved for concepts that have at least one compound form.
    if (forms.some((form) => form.includes(' '))) groups.push(forms);
  }
  return groups;
}

// Expand the content terms across the bilingual lexicon: every matched concept
// contributes its synonyms in BOTH languages. Returns a de-duplicated list of
// expansion tokens/phrases (excluding the originals).
function expandTerms(terms, fullTextLower) {
  const expansions = new Set();
  for (const entry of LEXICON) {
    const all = [...entry.es, ...entry.en];
    const matched = lexiconEntryMatches(entry, terms, fullTextLower);
    if (matched) {
      for (const form of all) expansions.add(form.toLowerCase());
    }
  }
  // Don't echo the literal topic back as an "expansion". Normalise accents so
  // "educación superior" and "educacion superior" collapse to one concept,
  // leaving the limited query budget for actual cross-language alternatives.
  const literal = ` ${stripDiacritics(fullTextLower)} `;
  const seen = new Set();
  const useful = [];
  for (const form of expansions) {
    const key = stripDiacritics(String(form).toLowerCase()).replace(/\s+/g, ' ').trim();
    if (!key || terms.includes(key) || literal.includes(` ${key} `) || seen.has(key)) continue;
    seen.add(key);
    useful.push(form);
  }
  return useful;
}

// Productive Latin suffixes for Spanish research vocabulary without a lexicon
// entry (educación → education, universidad → university, biología → biology).
const ES_EN_SUFFIXES = [
  [/cion$/, 'tion'],
  [/ciones$/, 'tions'],
  [/(?<=[a-z]{3})dades$/, 'ties'],
  [/(?<=[a-z]{3})dad$/, 'ty'],
  [/(?<=[a-z]{3})tiv[oa]s?$/, 'tive'],
  [/logia$/, 'logy'],
  [/(?<=[a-z]{3})encia$/, 'ence'],
  [/(?<=[a-z]{3})ancia$/, 'ance'],
  [/(?<=[a-z]{3})ismo$/, 'ism'],
];

function suffixToEnglish(term) {
  for (const [re, replacement] of ES_EN_SUFFIXES) {
    // cualitativa → qualitative, cuantitativo → quantitative.
    if (re.test(term)) return term.replace(re, replacement).replace(/^cua(?=nt|lit)/, 'qua');
  }
  return term;
}

/**
 * English-only rendering of a Spanish topic: lexicon translations first, then
 * the remaining terms through the suffix rules (unchanged when none applies,
 * e.g. «rural», «covid»). English-only indexes search with this query.
 */
function buildEnglishQuery(terms, fullTextLower) {
  const words = [];
  const covered = new Set();
  for (const entry of LEXICON) {
    if (!lexiconEntryMatches(entry, terms, fullTextLower)) continue;
    words.push(entry.en[0].toLowerCase());
    for (const form of [...entry.es, ...entry.en]) {
      for (const word of stripDiacritics(form.toLowerCase()).split(/\s+/)) covered.add(word);
    }
  }
  for (const term of terms) {
    if (!covered.has(term)) words.push(suffixToEnglish(term));
  }
  // «salud mental» also matches «salud»: drop «health» once «mental health» is there.
  const unique = Array.from(new Set(words));
  return unique
    .filter((word) => !unique.some((other) => other !== word && ` ${other} `.includes(` ${word} `)))
    .join(' ')
    .trim();
}

/**
 * analyzeQuery — full structured search plan for a raw research request.
 *
 * @param {string} rawQuery
 * @param {object} [opts] { maxQueries=3 }
 * @returns {{
 *   original: string, normalized: string, language: 'es'|'en',
 *   terms: string[], filters: object, expansions: string[],
 *   searchQueries: string[]
 * }}
 */
function analyzeQuery(rawQuery, opts = {}) {
  const maxQueries = Number.isFinite(opts.maxQueries) && opts.maxQueries > 0 ? opts.maxQueries : 3;
  const original = String(rawQuery || '');
  const normalized = original.replace(/\s+/g, ' ').trim();
  const language = detectLanguage(normalized);
  const topicText = retrievalText(normalized) || normalized;
  const terms = contentTerms(topicText);
  const filters = extractFilters(normalized);
  const fullLower = stripDiacritics(topicText.toLowerCase());
  const discipline = routeDiscipline(normalized, opts.discipline);
  const lexicalExpansions = expandTerms(terms, fullLower);
  const expansionKeys = new Set();
  const expansions = [];
  for (const value of [...lexicalExpansions, ...(discipline.controlledVocabulary || [])]) {
    const key = stripDiacritics(String(value).toLowerCase()).replace(/\s+/g, ' ').trim();
    if (!key || expansionKeys.has(key) || ` ${fullLower} `.includes(` ${key} `)) continue;
    expansionKeys.add(key);
    expansions.push(value);
  }
  const conceptGroups = matchedConceptGroups(terms, fullLower);

  // Build search-query variants:
  //   1. the core content terms (literal intent, stopwords stripped)
  //   2. core terms + cross-language synonyms (broader recall)
  //   3. the English-leaning variant (most providers index English best)
  const coreQuery = terms.join(' ') || normalized;
  const searchQueries = [];
  const pushQ = (q) => {
    const v = q.replace(/\s+/g, ' ').trim();
    if (v && !searchQueries.includes(v)) searchQueries.push(v);
  };
  pushQ(coreQuery);
  const englishQuery = language === 'es' ? buildEnglishQuery(terms, fullLower) : '';
  const hasEnglishQuery = Boolean(englishQuery) && englishQuery !== coreQuery;
  if (expansions.length) {
    // Keep the expanded variant focused (top 2 concise terms/phrases, giving
    // controlled discipline vocabulary priority) so AND-based indexes still hit.
    const controlled = Array.isArray(discipline.controlledVocabulary) ? discipline.controlledVocabulary : [];
    const prioritized = Array.from(new Set([...controlled, ...expansions])).filter((item) => expansions.includes(item));
    pushQ(`${coreQuery} ${prioritized.slice(0, 2).join(' ')}`);
    if (!hasEnglishQuery) {
      // English-leaning: prefer expansions that look English (ascii-only words).
      const englishish = prioritized.filter((e) => /^[a-z0-9 -]+$/.test(e));
      if (englishish.length) pushQ(englishish.slice(0, 3).join(' '));
    }
  }
  if (hasEnglishQuery) pushQ(englishQuery);
  if (!searchQueries.length) pushQ(normalized);

  return {
    original,
    normalized,
    topicText,
    language,
    terms,
    filters,
    discipline,
    expansions,
    conceptGroups,
    englishQuery: hasEnglishQuery ? englishQuery : null,
    searchQueries: hasEnglishQuery && maxQueries > 1 && searchQueries.indexOf(englishQuery) >= maxQueries
      ? [...searchQueries.slice(0, maxQueries - 1), englishQuery]
      : searchQueries.slice(0, maxQueries),
  };
}

module.exports = {
  analyzeQuery,
  detectLanguage,
  contentTerms,
  extractFilters,
  expandTerms,
  STUDY_TYPES,
  _internal: { stripDiacritics, retrievalText, lexiconEntryMatches, matchedConceptGroups, buildEnglishQuery, suffixToEnglish, STOPWORDS, LEXICON },
};
