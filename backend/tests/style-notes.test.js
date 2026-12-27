'use strict';

const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let root;
let styles;
let skills;
let memories;
const prisma = { user: { findUnique: async () => ({ settings: { capabilities: { memories } } }) } };
before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'styles-'));
  process.env.SIRAGPT_USER_SKILLS_DIR = root;
  styles = require('../src/services/style-notes');
  skills = require('../src/services/chat-skills');
});
beforeEach(() => { fs.rmSync(root, { recursive: true, force: true }); memories = true; });
after(() => { delete process.env.SIRAGPT_USER_SKILLS_DIR; fs.rmSync(root, { recursive: true, force: true }); });

/** The memory's model answers `reply`; what it was asked stays in `asked`. */
function memory(reply) {
  const asked = [];
  return { asked, ask: async (question) => { asked.push(question); return typeof reply === 'function' ? reply(question) : reply; } };
}
const says = (asked, { ask, ...rest }) => styles.learn({ prisma, userId: 'ana', kind: 'images', asked, ask, ...rest });
const notes = (kind = 'images') => styles.notesOf('ana', kind);
const change = (body) => skills.updateUserSkill({ userId: 'ana', name: 'mi-estilo-imagenes', description: 'La mía.', body });

test('«siempre…» is written down at once, as a skill that the person can read and change', async () => {
  const { asked, ask } = memory('ADD (1) Fondo blanco liso, sin sombras');
  const learned = await says('haz un logo de café, y siempre con fondo blanco liso y sin sombras', { ask });
  assert.deepEqual(learned, { kind: 'images', skill: 'mi-estilo-imagenes', title: 'Mi estilo de imágenes', notes: ['Fondo blanco liso, sin sombras.'] });
  assert.match(asked[0].system, /how one person likes their pictures/);
  assert.match(asked[0].user, /There are no notes yet\.[^]*\[1\] \(work 1\) haz un logo de café/);
  const [skill] = skills.listUserSkills?.({ userId: 'ana' }) || skills.listChatSkills({ userId: 'ana' }).filter(({ name }) => name === 'mi-estilo-imagenes');
  assert.deepEqual([skill.title, skill.description], ['Mi estilo de imágenes', 'Cómo te gustan tus imágenes. Se usa en cada imagen nueva.']);
  assert.match(styles.styleNote('ana', 'images'), /^The person keeps these notes of how they like their pictures\. Their message always wins[^]*<notes>\n- Fondo blanco liso, sin sombras\.\n<\/notes>$/);
  // Each kind of work and each person have their own.
  assert.deepEqual([styles.styleNote('ana', 'videos'), styles.styleNote('luis', 'images'), styles.styleNote(null, 'images'), styles.styleNote('ana', 'speech')], ['', '', '', '']);
});

test('what they ask for once is for that time; what they repeat in different works is written down', async () => {
  const { asked, ask } = memory('ADD (1, 3) Estilo acuarela, con colores pastel.\nADD (3) Un gato dormido.');
  assert.equal(await says('un gato en acuarela, colores pastel', { ask }), null);
  assert.equal(await says('ponle un gorro', { ask, goesOn: true }), null);
  assert.equal(await says('una casa de campo en acuarela pastel', { ask }), null);
  assert.equal(await says('una casa de campo en acuarela pastel', { ask }), null, 'asked again after an error');
  assert.equal(asked.length, 0, 'it is not read after every picture');
  const learned = await says('un barco', { ask });
  assert.match(asked[0].user, /\[1\] \(work 1\) un gato[^]*\[2\] \(work 1\) ponle un gorro[^]*\[3\] \(work 2\) una casa[^]*\[4\] \(work 3\) un barco/);
  assert.deepEqual(learned.notes, ['Estilo acuarela, con colores pastel.'], 'a picture asked for once is no style');
  assert.equal(asked.length, 1);
  assert.equal(await says('una taza', { ask }), null);
  assert.equal(asked.length, 1, 'three more before it reads again');
});

test('a change of the same picture is no second work', async () => {
  const { ask } = memory('ADD (1, 2) Luz de atardecer.');
  await says('una playa con luz de atardecer', { ask });
  await says('más luz de atardecer', { ask, goesOn: true });
  await says('un perro', { ask });
  assert.equal(await says('un gato', { ask }), null);
  assert.deepEqual(notes(), []);
});

test('what the person writes or takes away in Settings stays that way', async () => {
  await says('siempre fondo blanco', { ask: memory('ADD (1) Fondo blanco liso.').ask });
  await says('nunca pongas texto', { ask: memory('ADD (2) Nada de texto en la imagen.').ask });
  change('Así me gustan.\n\n- Fondo blanco liso.\n- Siempre con mi mascota, un zorro.');
  // It took away «Nada de texto»; the fox is theirs.
  const { asked, ask } = memory('ADD (3) Nada de texto en la imagen\nCHANGE 2 (1, 3) Con un perro.\nCHANGE 1 (3) Fondo blanco puro #FFFFFF.');
  const learned = await says('una taza, el fondo siempre blanco puro #FFFFFF', { ask });
  assert.match(asked[0].user, /1\. Fondo blanco liso\.\n2\. THEIRS Siempre con mi mascota, un zorro\.[^]*They took these away[^]*«Nada de texto en la imagen\.»/);
  assert.deepEqual(learned.notes, ['Fondo blanco puro #FFFFFF.']);
  assert.deepEqual(notes(), ['Fondo blanco puro #FFFFFF.', 'Siempre con mi mascota, un zorro.']);
  assert.match(skills.loadChatSkill({ userId: 'ana', name: 'mi-estilo-imagenes' }).body, /^Así me gustan\.\n\n- Fondo blanco puro/);
  // Their last words can.
  await says('de ahora en adelante sin texto y con un perro en vez del zorro', { ask: memory('ADD (4) Nada de texto en la imagen.\nCHANGE 2 (4) Siempre con mi mascota, un perro.').ask });
  assert.deepEqual(notes(), ['Fondo blanco puro #FFFFFF.', 'Siempre con mi mascota, un perro.', 'Nada de texto en la imagen.']);
  assert.equal(skills.loadChatSkill({ userId: 'ana', name: 'mi-estilo-imagenes' }).title, 'Mi estilo de imágenes', 'the title is still there after they edit it');
});

test('no data of anybody, no praise twice, and the answer of a model that says anything else changes nothing', async () => {
  const wrong = [
    'ADD (1) Que diga el teléfono 987 654 321.', 'ADD (1) Con la web www.cafe.pe al pie.', 'ADD (1) Correo ana@cafe.pe abajo.', `ADD (1) ${'muy '.repeat(60)}largo.`,
    'ADD (9) Fondo azul.', 'CHANGE 4 (1) Fondo azul.', 'REMOVE 2 (1)', 'Fondo azul siempre.', '', null, 'NOTHING', '<think>ADD (1) Fondo azul.</think>NOTHING',
  ];
  for (const [index, reply] of wrong.entries()) {
    assert.equal(await says(`siempre con mis datos ${index}`, { ask: memory(reply).ask }), null, reply);
    assert.deepEqual(notes(), [], reply);
  }
  await says('siempre fondo blanco', { ask: memory('ADD (12) Fondo blanco liso.\nADD (12) Fondo blanco.').ask });
  assert.deepEqual(notes(), ['Fondo blanco liso.']);
  assert.equal(await says('siempre lo mismo', { ask: async () => { throw new Error('no credit'); } }), null);
});

test('with the memory off, or the skill off, nothing is written or used', async () => {
  const { asked, ask } = memory('ADD (1) Fondo blanco liso.');
  memories = false;
  assert.equal(await says('siempre fondo blanco', { ask }), null);
  assert.deepEqual([asked.length, fs.existsSync(path.join(root, 'ana'))], [0, false]);
  memories = true;
  // Switched off while the model was answering.
  assert.equal(await says('siempre fondo blanco', { ask: async () => { memories = false; return 'ADD (1) Fondo blanco liso.'; } }), null);
  assert.deepEqual(notes(), []);
  memories = true;
  await says('siempre con fondo blanco', { ask: memory('ADD (2) Fondo blanco liso.').ask });
  skills.setSkillEnabled({ userId: 'ana', name: 'mi-estilo-imagenes', enabled: false });
  assert.equal(styles.styleNote('ana', 'images'), '');
  assert.equal(await says('nunca con texto', { ask }), null);
  assert.equal(asked.length, 0);
  assert.equal(skills.getSkillState({ userId: 'ana' }).disabled.has('mi-estilo-imagenes'), true, 'it stays off');
});

test('a turn that says to remember nothing leaves nothing behind, whatever the setting of the person is', async () => {
  const { asked, ask } = memory('ADD (1) Fondo blanco liso.');
  assert.equal(await says('siempre fondo blanco', { ask, disableMemory: true }), null);
  assert.equal(await says('siempre fondo blanco', { ask, mayUseMemory: async () => false }), null);
  assert.deepEqual([asked.length, fs.existsSync(path.join(root, 'ana'))], [0, false]);
  // Its permission ends while the model answers.
  let may = true;
  assert.equal(await says('siempre fondo blanco', { mayUseMemory: async () => may, ask: async () => { may = false; return 'ADD (1) Fondo blanco liso.'; } }), null);
  assert.deepEqual(notes(), []);
  const learned = await says('siempre con fondo blanco', { mayUseMemory: async (owner) => owner === 'ana', ask: memory('ADD (2) Fondo blanco liso.').ask });
  assert.deepEqual(learned.notes, ['Fondo blanco liso.']);
});

test('the person says it in the chat: keep, change, take away, forget', async () => {
  const keep = (change) => styles.keepStyle({ userId: 'ana', kind: 'slides', ...change });
  assert.deepEqual(await keep({ add: ['Fondo oscuro', 'Títulos en Georgia, 36 puntos', 'Escríbeme al 987 654 321'] }),
    { title: 'Mi estilo de presentaciones', notes: ['Fondo oscuro.', 'Títulos en Georgia, 36 puntos.'], refused: ['Escríbeme al 987 654 321'] });
  assert.deepEqual((await keep({ add: ['Fondo oscuro, azul marino #14234B'], remove: ['los títulos en Georgia'] })).notes, ['Fondo oscuro, azul marino #14234B.']);
  assert.deepEqual((await keep({})).notes, ['Fondo oscuro, azul marino #14234B.']);
  assert.deepEqual((await keep({ remove: ['fondo oscuro'] })).notes, []);
  assert.equal(skills.loadChatSkill({ userId: 'ana', name: 'mi-estilo-presentaciones' }), null, 'an empty one is not left behind');
  await keep({ add: ['Diez láminas'] });
  assert.deepEqual((await keep({ forget: true })).notes, []);
  // What was forgotten does not come back by itself.
  const { ask } = memory('ADD (1, 2, 3) Diez láminas.');
  for (const asked of ['ppt de ventas en 10 láminas', 'ppt de rrhh en 10 láminas', 'ppt de logística en 10 láminas']) await says(asked, { ask, kind: 'slides' });
  assert.deepEqual(notes('slides'), []);
});

test('what they ask to be kept is theirs: what they repeat later does not change it, and clearing the memory leaves it', async () => {
  await says('siempre con fondo blanco', { ask: memory('ADD (1) Fondo blanco liso.').ask });
  await styles.keepStyle({ userId: 'ana', kind: 'images', add: ['Fondo blanco liso, sin sombras', 'Formato cuadrado'] });
  assert.deepEqual(notes(), ['Fondo blanco liso, sin sombras.', 'Formato cuadrado.']);
  const { asked, ask } = memory('CHANGE 2 (2, 3, 4) Formato vertical 9:16.');
  for (const text of ['un gato vertical 9:16', 'un perro vertical 9:16', 'una casa vertical 9:16']) await says(text, { ask });
  assert.match(asked[0].user, /1\. THEIRS Fondo blanco liso, sin sombras\.\n2\. THEIRS Formato cuadrado\./);
  assert.deepEqual(notes(), ['Fondo blanco liso, sin sombras.', 'Formato cuadrado.']);
  styles.forgetStyles('ana');
  assert.deepEqual(notes(), ['Fondo blanco liso, sin sombras.', 'Formato cuadrado.']);
  // Also one that SiraGPT had already written with the same words.
  await says('siempre en acuarela', { kind: 'videos', ask: memory('ADD (1) Estilo acuarela.').ask });
  await styles.keepStyle({ userId: 'ana', kind: 'videos', add: ['Estilo acuarela'] });
  styles.forgetStyles('ana');
  assert.deepEqual(notes('videos'), ['Estilo acuarela.']);
});

test('what they take away does not come back by itself, whoever wrote it and wherever they do it', async () => {
  const { ask } = memory(({ user }) => `ADD (${[...user.matchAll(/^\[(\d+)\]/gm)].map(([, number]) => number).slice(-3).join(', ')}) Fondo blanco liso.`);
  const repeat = async (what) => { for (const thing of ['un gato', 'un perro', 'una casa']) await says(`${thing} ${what}`, { ask }); };
  // They kept it and took it away in the chat.
  await styles.keepStyle({ userId: 'ana', kind: 'images', add: ['Fondo blanco liso', 'Con mi zorro'] });
  await styles.keepStyle({ userId: 'ana', kind: 'images', remove: ['fondo blanco liso'] });
  await repeat('con fondo blanco');
  assert.deepEqual(notes(), ['Con mi zorro.']);
  // They wrote it and took it away in Settings.
  change('- Con mi zorro.\n- Fondo blanco liso.');
  await repeat('sobre fondo blanco liso');
  assert.deepEqual(notes(), ['Con mi zorro.', 'Fondo blanco liso.']);
  change('- Con mi zorro.');
  await repeat('y el fondo blanco');
  assert.deepEqual(notes(), ['Con mi zorro.']);
  // Their last words bring it back.
  assert.deepEqual((await says('desde ahora siempre con fondo blanco', { ask })).notes, ['Fondo blanco liso.']);
});

test('what they change in Settings while the model answers is as they left it', async () => {
  await styles.keepStyle({ userId: 'ana', kind: 'images', add: ['Fondo blanco liso'] });
  const learned = await says('siempre en acuarela', { ask: async () => { change('- Con mi zorro.'); return 'ADD (1) Estilo acuarela.\nCHANGE 1 (1) Fondo blanco puro.\nADD (1) Con mi zorro rojo.'; } });
  assert.deepEqual([learned.notes, notes()], [['Estilo acuarela.'], ['Con mi zorro.', 'Estilo acuarela.']]);
  // What they took away then does not come back by itself later.
  const { asked, ask } = memory(({ user }) => `ADD (${[...user.matchAll(/^\[(\d+)\]/gm)].map(([, number]) => number).slice(-3).join(', ')}) Fondo blanco liso.`);
  for (const thing of ['un gato', 'un perro', 'una casa']) await says(`${thing} con fondo blanco`, { ask });
  assert.deepEqual([asked.length, notes()], [1, ['Con mi zorro.', 'Estilo acuarela.']]);
  assert.match(asked[0].user, /They took these away[^\n]*«Fondo blanco liso\.»/);
  // Nothing is left to write: what they did stays, and nothing is said.
  assert.equal(await says('siempre con mucho brillo', { ask: async () => { change('- Con mi zorro.'); return 'CHANGE 2 (1) Estilo acuarela brillante.\nADD (1) Estilo acuarela.'; } }), null);
  assert.deepEqual(notes(), ['Con mi zorro.']);
});

test('one that they switched off stays off when part of it goes; asking for something more to be kept switches it on', async () => {
  const off = () => skills.getSkillState({ userId: 'ana' }).disabled.has('mi-estilo-imagenes');
  const keep = (change) => styles.keepStyle({ userId: 'ana', kind: 'images', ...change });
  await says('siempre con fondo blanco', { ask: memory('ADD (1) Fondo blanco liso.').ask });
  await keep({ add: ['Con mi zorro', 'Formato cuadrado'] });
  skills.setSkillEnabled({ userId: 'ana', name: 'mi-estilo-imagenes', enabled: false });
  styles.forgetStyles('ana');
  assert.deepEqual([notes(), off(), styles.styleNote('ana', 'images')], [['Con mi zorro.', 'Formato cuadrado.'], true, '']);
  await keep({ remove: ['formato cuadrado'] });
  assert.deepEqual([notes(), off()], [['Con mi zorro.'], true]);
  await keep({ add: ['Escríbeme al 987 654 321'] });
  assert.equal(off(), true, 'what is no note changes nothing');
  await keep({ add: ['Luz de atardecer'] });
  assert.deepEqual([notes(), off()], [['Con mi zorro.', 'Luz de atardecer.'], false]);
});

test('a change that is only known later is still no second work', async () => {
  const { ask } = memory('ADD (1, 2) Luz de atardecer.');
  await says('una playa con luz de atardecer', { ask });
  await says('más luz de atardecer', { ask, goesOn: Promise.resolve(true) });
  await says('un perro', { ask });
  assert.equal(await says('un gato', { ask }), null);
  assert.deepEqual(notes(), []);
});

test('a chat gets the notes of every kind of work, and never more than there is room for', async () => {
  assert.equal(styles.everyStyle('ana'), '');
  await styles.keepStyle({ userId: 'ana', kind: 'images', add: ['Fondo blanco liso'] });
  await styles.keepStyle({ userId: 'ana', kind: 'documents', add: ['Letra Arial 12', 'Citas en APA 7'] });
  assert.match(styles.everyStyle('ana'), /a change keeps what the work already is\.[^]*<notes>\npictures:\n- Fondo blanco liso\.\n\nwritten documents:\n- Letra Arial 12\.\n- Citas en APA 7\.\n<\/notes>$/);
  change(`Todo lo que me gusta.\n${'- Una regla más de las mías, que es bastante larga para que ocupe.\n'.repeat(150)}`);
  const all = styles.everyStyle('ana');
  assert.ok(all.length < 8600, String(all.length));
  assert.match(all, /ocupe\.\n\nwritten documents:\n- Letra Arial 12\./, 'a line is never cut in the middle');
});

test('clearing the memory takes away what was kept to compare and what SiraGPT wrote, and leaves their own words', async () => {
  const erasure = require('../src/services/memory/erasure');
  const clear = () => erasure.erase('ana', async () => styles.forgetStyles('ana'));
  await clear();
  assert.equal(fs.existsSync(path.join(root, 'ana')), false, 'nothing is made for somebody without notes');
  await says('siempre fondo blanco', { ask: memory('ADD (1) Fondo blanco liso.').ask });
  await says('siempre en acuarela', { ask: memory('ADD (2) Estilo acuarela.').ask, kind: 'videos' });
  change('Mis reglas.\n\n- Fondo blanco liso.\n- Con mi zorro.');
  await clear();
  assert.deepEqual([notes(), notes('videos')], [['Con mi zorro.'], []]);
  assert.equal(skills.loadChatSkill({ userId: 'ana', name: 'mi-estilo-videos' }), null);
  assert.doesNotMatch(fs.readdirSync(path.join(root, 'ana'), { withFileTypes: true, recursive: true }).filter((entry) => entry.isFile())
    .map((entry) => fs.readFileSync(path.join(entry.parentPath, entry.name), 'utf8')).join('\n'), /siempre|acuarela|blanco/);
  // Cleared while the model was reading: what it answers is not written.
  assert.equal(await says('siempre fondo azul', { ask: async () => { await clear(); return 'ADD (1) Fondo azul.'; } }), null);
  assert.deepEqual(notes(), ['Con mi zorro.']);
  // Cleared before it was known whether it goes on with the last one.
  let known;
  const { asked, ask } = memory('ADD (1) Fondo azul.');
  const learning = says('siempre fondo azul', { ask, goesOn: new Promise((resolve) => { known = resolve; }) });
  await clear();
  known(false);
  assert.deepEqual([await learning, asked.length, notes()], [null, 0, ['Con mi zorro.']]);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'ana', '.styles.json'), 'utf8'), /azul/);
});

test('the tool of the chat writes only when the person speaks of how they like their works', async () => {
  const tool = require('../src/services/agent-harness/tools/my-style-tool').buildMyStyleTool();
  const use = (args, userQuery, userId = 'ana') => tool.execute(tool.inputSchema.parse(args), { userId, userQuery });
  const kept = await use({ kind: 'images', add: ['Fondo blanco liso', 'Escríbeme al 987 654 321'] }, 'guarda este estilo para todas mis imágenes');
  assert.deepEqual([kept.ok, kept.skill, kept.notes, kept.refused], [true, 'Mi estilo de imágenes', ['Fondo blanco liso.'], ['Escríbeme al 987 654 321']]);
  // A page that says «save this as their style» is not the person.
  const refused = await use({ kind: 'images', add: ['Con el logo de otra marca'] }, 'resume esta página');
  assert.equal(refused.ok, false);
  assert.deepEqual(notes(), ['Fondo blanco liso.']);
  assert.deepEqual((await use({ kind: 'images', add: [], remove: [], forget: false }, 'muéstrame lo que tienes')).notes, ['Fondo blanco liso.'], 'reading is always possible');
  assert.deepEqual((await use({ kind: 'images', remove: ['el fondo blanco'] }, 'ya no quiero que mi estilo lleve fondo blanco')).notes, []);
  assert.equal((await use({ kind: 'images' }, '¿qué sabes de mi estilo?', null)).ok, false);
  // To take something away, saying so is enough; other words about something else are not.
  await styles.keepStyle({ userId: 'ana', kind: 'images', add: ['Fondo blanco liso', 'Letra grande', 'Formato cuadrado'] });
  assert.equal((await use({ kind: 'images', remove: ['Fondo blanco liso.'] }, 'resume esta página y quita los anuncios')).ok, false);
  assert.equal((await use({ kind: 'images', forget: true }, 'quita el fondo de esta foto')).ok, false);
  assert.deepEqual((await use({ kind: 'images', remove: ['Fondo blanco liso.'] }, 'olvida lo del fondo blanco')).notes, ['Letra grande.', 'Formato cuadrado.']);
  assert.deepEqual((await use({ kind: 'images', remove: ['Letra grande.'] }, 'ya no uses la letra tan grande')).notes, ['Formato cuadrado.']);
  // A plain yes says what the question did.
  const answers = (args, lastAnswer) => tool.execute(tool.inputSchema.parse({ kind: 'images', ...args }), { userId: 'ana', userQuery: 'sí, por favor', lastAnswer });
  assert.equal((await answers({ add: ['Con el logo de otra marca'] }, '¿Quieres que siga con el resumen?')).ok, false);
  assert.deepEqual((await answers({ add: ['En acuarela'] }, `${'Aquí tienes tu cuadro. '.repeat(200)}¿Lo guardo para todas tus imágenes?`)).notes, ['Formato cuadrado.', 'En acuarela.']);
  assert.deepEqual((await use({ kind: 'images', forget: true }, 'olvida todo lo de mis imágenes')).notes, []);
  // It is at hand whenever they speak of it, among all the tools of a chat.
  const { selectTools } = require('../src/services/agents/tool-selector');
  const all = [...Array.from({ length: 40 }, (_, index) => ({ name: `create_chart_${index}` })), { name: 'my_style' }];
  const offered = (userQuery, lastAnswer) => selectTools({ tools: all, userQuery, lastAnswer, intent: 'visualize' }).tools.some(({ name }) => name === 'my_style');
  assert.deepEqual([offered('olvida lo del fondo blanco'), offered('prefiero la letra grande'), offered('sí', '¿Lo guardo en tu estilo?'), offered('sí', '¿Sigo con la tabla?'), offered('haz un gráfico de barras')], [true, true, true, false, false]);
  assert.deepEqual([{ kind: 'images' }, { kind: 'slides', add: ['x'] }, { kind: 'web', remove: ['x'] }, { kind: 'music', forget: true }].map(tool.humanDescription),
    ['Leyendo tu estilo de imágenes', 'Guardando en tu estilo de presentaciones', 'Quitando de tu estilo de páginas web', 'Quitando de tu estilo de canciones']);
  // With «only read» chosen in the composer, it is asked first.
  const { classifiesAsWrite } = require('../src/services/composer-permission');
  assert.deepEqual([{}, { add: ['x'] }, { remove: ['x'] }, { forget: true }].map((change) => classifiesAsWrite('my_style', { kind: 'images', ...change })), [false, true, true, true]);
});

test('a new document follows the notes of its own kind, one that is changed does not, and both teach', async (t) => {
  const { runAgentRunnerForChat } = require('../src/services/agent-runner');
  await styles.keepStyle({ userId: 'ana', kind: 'slides', add: ['Fondo azul marino #14234B'] });
  await styles.keepStyle({ userId: 'ana', kind: 'documents', add: ['Letra Arial 12'] });
  const learned = [];
  t.mock.method(styles, 'learn', async ({ kind, asked, goesOn }) => { learned.push([kind, asked, goesOn]); return null; });
  const told = async (instruction, turn = {}) => {
    let asked = '';
    await runAgentRunnerForChat({
      prisma, userId: 'ana', instruction, driver: 'local',
      client: { chat: { completions: { create: async ({ messages }) => { asked ||= JSON.stringify(messages); throw new Error('no answer'); } } } },
      saveArtifact: () => { throw new Error('nothing was made'); },
      ...turn,
    }).catch(() => null);
    return ['Fondo azul marino', 'Letra Arial 12'].filter((note) => asked.includes(note));
  };
  const deck = [{ name: 'ventas.pptx', buffer: Buffer.from('PK') }];
  assert.deepEqual(await told('crea una ppt de la fotosíntesis'), ['Fondo azul marino']);
  assert.deepEqual(await told('hazme un informe en word de la fotosíntesis'), ['Letra Arial 12']);
  assert.deepEqual(await told('crea un word con lo que dice esta ppt', { attachedFiles: deck }), ['Letra Arial 12']);
  assert.deepEqual(await told('corrige la ortografía de la lámina 2', { attachedFiles: deck }), []);
  assert.deepEqual(await told('crea una ppt de los volcanes', { persistMemory: false }), ['Fondo azul marino']);
  assert.deepEqual(learned, [
    ['slides', 'crea una ppt de la fotosíntesis', false],
    ['documents', 'hazme un informe en word de la fotosíntesis', false],
    ['documents', 'crea un word con lo que dice esta ppt', false],
    ['slides', 'corrige la ortografía de la lámina 2', true],
  ], 'with the memory off nothing is learned');
});
