'use strict';

/**
 * One engine for every way users ask for a deck, and deck-aware follow-ups:
 *   - «haz / genérame / elabora / prepara / necesito / quiero una presentación»
 *     claim the AgentRunner like «crea / hazme» always did (the same request
 *     used to land on two different generators with two different designs);
 *   - definite-article wishes («quiero la presentación en azul») and chat
 *     stay out of the create claim;
 *   - whole-deck color follow-ups on a SiraGPT deck are classified apart from
 *     element / single-slide recolors;
 *   - the runner prompt carries the deck design rules and the add_slide tool;
 *   - (python-pptx + LibreOffice) «ahora en azul» on a deck this platform
 *     created restyles the whole design deterministically, and «agrega una
 *     lámina de gracias» appends the themed closing slide.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const PizZip = require('pizzip');

const agentRunner = require('../src/services/agent-runner');
const { buildAgentRunnerPrompt } = require('../src/services/agent-runner/prompt');
const tools = require('../src/services/agent-runner/tools');

const CREATE_PHRASES = [
  'haz una presentación sobre ventas',
  'genérame una ppt de marketing digital',
  'generame una presentacion de la empresa',
  'elabora una presentación sobre el cambio climático',
  'prepara una presentación ejecutiva para el directorio',
  'hazme 10 diapositivas sobre nutrición',
  'quiero 10 diapositivas sobre nutrición',
  'necesito una presentación sobre ventas para mañana',
  'quiero que me hagas una ppt del embarazo',
  'quiero una nueva presentación para el directorio',
  'crea una ppt del embarazo de color rosado',
  'hazme una presentación en powerpoint sobre ventas',
  'build a deck about our 2027 roadmap',
  // Prod 2026-12-23, literally: «crear» was not «crea», so the deck went to the
  // general task loop.
  'crear una ppt de la gestión administrativa con gráficos que explique bien y una pirámide tmabein donde estan los 4 niveles',
  'Crear una presentación sobre ventas',
  'hacer una ppt de marketing',
  'elaborar un ppt de la célula',
  'preparar una presentación ejecutiva para el directorio',
  'quiero crear una ppt de la célula',
  '¿Puedes crear una ppt sobre la célula?',
  'ayúdame a hacer unas diapositivas sobre nutrición',
  'me haces una ppt de la segunda guerra mundial',
  'hola, crear una ppt de ventas',
  'ppt de la gestión administrativa',
  'una ppt sobre la célula',
  'presentación sobre el cambio climático',
  'crear una precentación sobre el agua',
  'can you create a presentation about sales?',
];

const CREATE_FILES = [
  ['crear un word con el informe de ventas', 'docx'],
  ['me haces un word con las conclusiones', 'docx'],
  ['crear un informe en word', 'docx'],
  ['un word sobre la célula', 'docx'],
  ['crear un excel de gastos', 'xlsx'],
  ['me creas un excel con mis gastos', 'xlsx'],
  ['generar un pdf con el resumen', null],
  ['crear una ppt de ventas', 'pptx'],
];

// Word / Excel / PDF keep the original claim («crea / genera / hazme + noun»);
// «prepara» alone never claims them: the multi-artifact SAV+Excel and Word+PDF
// turns belong to the agentic loop (agentic-chat-stream tests pin it).
const NOT_CREATE = [
  'quiero la presentación en azul',
  'necesito el word corregido para hoy',
  'prepara un word con el plan de trabajo',
  'Prepara el informe en Word y PDF',
  'Prepara un documento SPSS y un Excel con datos sintéticos',
  'prepara un documento de SPSS con una muestra de 20 de 20 preguntas y un Excel',
  'redacta un documento con las conclusiones',
  'para ya, no quiero el archivo',
  'dame un resumen del documento de SPSS y el Excel',
  'hola',
  'escríbeme un poema sobre el mar',
  '¿cuál es la capital de Francia?',
  'realiza un análisis del tema',
  'desarrolla el tema de la fotosíntesis',
  // Questions about how to do it, edits of the file that exists, and talk
  // about a document are not requests for a new one.
  '¿cómo crear una ppt?',
  'cómo hacer una presentación efectiva',
  '¿puedes hacer presentaciones?',
  'no sé crear un word',
  'no quiero crear una ppt',
  'hacer la ppt más corta',
  'hacer el word en azul',
  'hacer una consulta sobre mi excel',
  'hacer un cambio en la ppt',
  'preparar un word con el plan',
  'ppt de la clase: corrige la ortografía',
  'la presentación de ventas tiene errores',
  '¿crees que el word está bien?',
  'voy a hacer una presentación sobre ventas, dame ideas',
  'dame un resumen com si fuera un antecedente de tesis',
  'de la imagen qie te di cual es la respuesta correcta?',
];

test('create-deck phrasings claim the runner and are runner-only; chat and definite-article wishes are not creations', () => {
  for (const phrase of CREATE_PHRASES) {
    assert.equal(agentRunner.isCreateDocumentRequest(phrase), true, `create: "${phrase}"`);
    assert.equal(agentRunner.shouldRunAgentRunner({ text: phrase }), true, `claims: "${phrase}"`);
    assert.equal(agentRunner.isRunnerOnlyDocumentTurn(phrase), true, `runner-only: "${phrase}"`);
  }
  for (const phrase of NOT_CREATE) {
    assert.equal(agentRunner.isCreateDocumentRequest(phrase), false, `not a creation: "${phrase}"`);
  }
  for (const phrase of ['hola', 'escríbeme un poema sobre el mar', '¿cuál es la capital de Francia?', 'para ya, no quiero el archivo']) {
    assert.equal(agentRunner.shouldRunAgentRunner({ text: phrase, hasPriorArtifacts: true }), false, `never claims: "${phrase}"`);
  }
  assert.equal(agentRunner.shouldRunAgentRunner({ text: 'dame un resumen del documento de SPSS y el Excel' }), false);
  assert.equal(agentRunner.shouldRunAgentRunner({ text: 'investiga y prepara un paquete con un SAV y un Excel de una muestra de 20 con 20 preguntas' }), false);
  assert.equal(agentRunner.shouldRunAgentRunner({ text: 'Prepara un documento SPSS y un Excel con datos sintéticos' }), false);
});

test('everyday wordings of Word / Excel / PDF requests claim the runner with their format', () => {
  const { requestedOfficeFormat } = require('../src/services/agent-runner/format-intent');
  for (const [phrase, format] of CREATE_FILES) {
    assert.equal(agentRunner.isCreateDocumentRequest(phrase), true, phrase);
    assert.equal(agentRunner.shouldRunAgentRunner({ text: phrase }), true, phrase);
    assert.equal(requestedOfficeFormat(phrase), format, phrase);
  }
});

test('the deck or the Word the chat already has is restyled; without one, the same words ask for a new one', () => {
  for (const [phrase, format] of [
    ['hacer las diapositivas con fondo azul', 'pptx'], ['puedes hacer la presentacion con fondo blanco', 'pptx'], ['hacer la ppt de la celula con fondo azul', 'pptx'], ['ppt de la celula ponle fondo azul', 'pptx'], ['ppt de la celula ponle imagenes', 'pptx'],
    ['hacer la ppt con menos texto', 'pptx'], ['hacer el word con letra arial 12', 'docx'], ['hacer el word con normas apa 7', 'docx'],
  ]) {
    assert.equal(agentRunner.isCreateDocumentRequest(phrase, [format]), false, phrase);
    assert.equal(agentRunner.isCreateDocumentRequest(phrase), true, `a new one: ${phrase}`);
    assert.equal(agentRunner.isCreateDocumentRequest(phrase, [format === 'pptx' ? 'docx' : 'pptx']), true, `from the other file: ${phrase}`);
  }
});

test('advice, code and a complaint are not requests for a new document', () => {
  for (const phrase of [
    'ppt de la celula no abre', 'ppt de la celula salio vacia', 'ppt de la celula donde esta',
    // an answer first
    'quiero hacer una ppt de la celula, dame ideas', 'necesito hacer una ppt sobre bullying, que temas pongo', 'quiero hacer una ppt pero antes dime que temas incluir', 'quiero hacer una ppt y no se por donde empezar',
    'hacer una presentacion oral de 5 minutos', 'i need to create a presentation, what topics should i choose',
    // a program that uses the file
    'crear un programa en python que lea datos en excel', 'crear un script que lea datos en excel', 'necesito hacer un codigo en r para analizar datos en excel',
  ]) assert.equal(agentRunner.isCreateDocumentRequest(phrase), false, phrase);
  for (const phrase of ['hacer una ppt de la celula con fondo azul', 'crear una ppt de la celula sin crear graficos', 'me haces una ppt de la celula, por favor no me hagas preguntas', 'nesecito una ppt de la celula', 'hasme una ppt de la celula',
    'quiero q me hagas una ppt de la celula', 'hacer un programa de actividades en word', 'hacer un codigo de etica en word', 'crear un sistema de inventario en excel', 'crear una ppt que explique paso a paso la fotosintesis']) {
    assert.equal(agentRunner.isCreateDocumentRequest(phrase), true, phrase);
  }
});

test('the format expected is that of the document asked for, not of another one the message mentions', () => {
  const { requestedOfficeFormat } = require('../src/services/agent-runner/format-intent');
  const expected = {
    docx: ['hacer una carta en word para solicitar fecha de presentacion de tesis', 'hacer una carta de presentacion en word', 'crea una carta de presentacion en word', 'hazme un word con el discurso para mi presentacion',
      'crea un informe en word sobre como usar excel', 'crear una presentación en Word de mi empresa', 'necesito hacer un word con las preguntas que me pueden hacer en mi presentacion'],
    xlsx: ['hacer un excel con el cronograma de mi presentacion', 'crea una tabla en excel para mi ppt'],
    pptx: ['hazme una ppt con los datos del excel', 'crea una ppt a partir de este word', 'crear una ppt de la célula'],
    null: ['hacer un pdf con el guion de mi presentacion', 'crea una presentacion en pdf'],
  };
  for (const [format, phrases] of Object.entries(expected)) for (const phrase of phrases) assert.equal(String(requestedOfficeFormat(phrase)), format, phrase);
});

test('the wording rules stay linear on very long messages', () => {
  const { isNaturalCreateRequest, requestedCreateFormat, asksForDocumentPart } = require('../src/services/agent-runner/create-intent');
  const started = process.hrtime.bigint();
  for (const text of ['hola '.repeat(30000), 'quiero '.repeat(30000), `crear un informe ${'en '.repeat(30000)}`, `ppt de ${'la mejora '.repeat(20000)}`, `crear una ${'nuevo '.repeat(20000)}`, `hacer la ${'ppt con '.repeat(20000)}`]) {
    isNaturalCreateRequest(text);
    requestedCreateFormat(text);
    asksForDocumentPart(text);
  }
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  assert.ok(ms < 2000, `${ms} ms`);
});

test('isDeckColorRestyleRequest: whole-deck colors yes; elements, single slides and questions no', () => {
  for (const phrase of ['ahora en azul', 'ponla verde', 'cámbiala a #1E3A8A', 'ponlas todas rosadas', 'cambia las diapositivas a azul', 'hazla de color morado']) {
    assert.equal(agentRunner.isDeckColorRestyleRequest(phrase), true, phrase);
  }
  for (const phrase of ['pon el título en rojo', 'la gráfica en verde', 'la portada en azul', 'pinta la lámina 3 de azul', '¿qué color le queda mejor a la ppt?', 'hola', 'mueve la nota 2 mm a la derecha y ponla verde', 'cambia el color de tu respuesta']) {
    assert.equal(agentRunner.isDeckColorRestyleRequest(phrase), false, phrase);
  }
});

test('runner prompt and tool list carry the deck design rules and add_slide', () => {
  const prompt = buildAgentRunnerPrompt({ creatingNewFile: true });
  assert.match(prompt, /DECK DESIGN RULES/);
  assert.match(prompt, /never more than 2 consecutive bullet slides/);
  assert.match(prompt, /`notes` on EVERY slide/);
  assert.match(prompt, /designWarnings/);
  assert.match(prompt, /With an attached template/);
  // Other tests detect the redesign / template sections by these literals:
  // the always-on rules must never carry them.
  assert.equal(prompt.includes('DESIGN WORKFLOW'), false);
  assert.equal(prompt.includes('TEMPLATE WORKFLOW'), false);
  assert.match(prompt, /add_slide: add ONE designed slide/);
  const followup = buildAgentRunnerPrompt({ fileNames: ['plan.pptx'], priorArtifactNames: ['plan.pptx'] });
  assert.match(followup, /add_slide \(keeps the theme, renumbers the footer/);
  const names = tools.buildToolDefinitions({}).map((d) => d.function.name);
  assert.ok(names.includes('add_slide'), names.join(','));
  assert.ok(names.includes('create_presentation'));
  const create = tools.buildToolDefinitions({}).find((d) => d.function.name === 'create_presentation');
  assert.ok(create.function.parameters.properties.outline.items.properties.steps, 'outline schema exposes steps');
  assert.ok(create.function.parameters.properties.outline.items.properties.notes, 'outline schema exposes notes');
  assert.match(create.function.description, /designWarnings/);
});

// ── Runner wiring (real local sandbox) ───────────────────────────────────

const has = (bin) => spawnSync('sh', ['-c', `command -v ${bin}`]).status === 0;
const HAS_OFFICE_PY = spawnSync('python3', ['-c', 'import pptx, lxml, PIL'], { stdio: 'ignore' }).status === 0;
const CAN_VERIFY = HAS_OFFICE_PY && has('soffice') && has('pdftoppm');
const SKIP_WIRING = !CAN_VERIFY && 'LibreOffice + poppler + python-pptx/lxml/Pillow requeridos';

async function siraDeck() {
  const files = new Map();
  const sandbox = {
    async exec() { return { stdout: '', stderr: '', exitCode: 0 }; },
    async readFile(p) { return files.get(p); },
    async writeFile(p, c) { files.set(p, Buffer.isBuffer(c) ? c : Buffer.from(String(c))); },
    async listFiles() { return []; },
  };
  const raw = await tools.makeToolExecutors(sandbox, { office: { enabled: false } }).create_presentation({
    topic: 'gestión administrativa', title: 'Gestión administrativa y sostenibilidad', filename: 'gestion.pptx',
    outline: [
      { title: 'Gestión administrativa', bullets: ['Planificación con metas medibles', 'Organización de procesos', 'Control con indicadores'] },
      { title: 'Indicadores clave', bullets: ['35% reducción de consumo', '98% cumplimiento normativo'] },
      { title: 'Gracias', bullets: [] },
    ],
  });
  assert.ok(!String(raw).startsWith('ERROR:'), raw);
  return files.get('outputs/gestion.pptx');
}

function capturingClient(script = []) {
  const calls = [];
  let i = 0;
  return {
    calls,
    chat: {
      completions: {
        create: async (req) => {
          calls.push(JSON.parse(JSON.stringify(req.messages || [])));
          const turn = i < script.length ? script[i] : { content: 'No produje archivo.' };
          i += 1;
          return { choices: [{ message: { content: turn.content } }] };
        },
      },
    },
  };
}

function slideXmls(buffer) {
  const zip = new PizZip(buffer);
  return Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/)[1]) - Number(b.match(/(\d+)\.xml$/)[1]))
    .map((n) => zip.file(n).asText());
}

test('runAgentRunner: «ahora en azul» on a SiraGPT deck restyles the whole design with the color locked (no LLM call)', { skip: SKIP_WIRING, timeout: 600_000 }, async () => {
  const buffer = await siraDeck();
  const client = capturingClient([]);
  const result = await agentRunner.runAgentRunner({
    files: [{ name: 'gestion.pptx', buffer, isPriorArtifact: true }],
    instruction: 'ahora en azul',
    client,
    model: 'test',
    driver: 'local',
    maxIterations: 2,
  });
  assert.equal(result.stoppedReason, 'fast_path', `stopped: ${result.stoppedReason} — ${result.finalText}`);
  assert.equal(client.calls.length, 0, 'deterministic: the LLM is never called');
  const out = (result.outputs || []).find((o) => o.valid !== false && o.name === 'gestion-v2.pptx');
  assert.ok(out, `delivered gestion-v2.pptx (outputs: ${(result.outputs || []).map((o) => o.name)})`);
  const slides = slideXmls(out.buffer);
  assert.equal(slides.length, 4, 'same slide count');
  for (const xml of slides) assert.ok(xml.includes('1E3A8A'), 'every slide carries the requested blue');
  assert.ok(slides.join('\n').includes('Planificación con metas medibles'), 'content preserved');
  assert.ok(/SiraDeco\[user-color:1E3A8A\]/.test(slides.join('\n')), 'the deck now records the color-locked theme');
});

test('runAgentRunner: «agrega una lámina de gracias» on a SiraGPT deck appends the themed closing slide', { skip: SKIP_WIRING, timeout: 600_000 }, async () => {
  const buffer = await siraDeck();
  const client = capturingClient([]);
  const result = await agentRunner.runAgentRunner({
    files: [{ name: 'gestion.pptx', buffer, isPriorArtifact: true }],
    instruction: 'agrega una lámina de gracias al final',
    client,
    model: 'test',
    driver: 'local',
    maxIterations: 2,
  });
  assert.equal(result.stoppedReason, 'fast_path', `stopped: ${result.stoppedReason} — ${result.finalText}`);
  const out = (result.outputs || []).find((o) => o.valid !== false && o.name === 'gestion-v2.pptx');
  assert.ok(out, `delivered gestion-v2.pptx (outputs: ${(result.outputs || []).map((o) => o.name)})`);
  const slides = slideXmls(out.buffer);
  assert.equal(slides.length, 5);
  const last = slides[slides.length - 1];
  assert.ok(last.includes('Gracias') && last.includes('SiraDeco[aurora]'), 'closing slide in the deck theme');
  assert.ok(last.includes('05 / 05'), 'footer renumbered');
});
