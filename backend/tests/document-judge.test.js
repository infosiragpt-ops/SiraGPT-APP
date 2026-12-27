'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readDocumentTurn, readReply } = require('../src/services/document-judge');

const file = (id, filename) => ({ type: 'doc', format: filename.split('.').pop(), filename, artifactId: id, url: `/api/agent/artifact/${id}` });
const DECK = file('aaa111aaa111', 'Gestion_administrativa.pptx');
const person = (content, files = null, metadata = {}) => ({ role: 'USER', content, files, metadata });
const app = (content, files = null, metadata = {}) => ({ role: 'ASSISTANT', content, files: files && JSON.stringify(files), metadata });
const MADE = [person('hola'), app('¡Hola! ¿En qué trabajamos?'), person('dame una PPT de la gestión administrativa'), app('Listo: preparé la presentación.', [DECK])];

/** A chat with its own rows, artifacts and uploads, read by the rule and, when it has to, by `says`. */
function chat(rows, { says = null, uploads = [], artifacts = [] } = {}) {
  const asked = [];
  const prisma = {
    message: {
      findMany: async ({ where, take, cursor, skip = 0 }) => {
        if (where.chat.userId !== 'owner') return [];
        let list = rows.map((row, index) => ({ id: `m${index}`, timestamp: new Date(1e12 + index * 1000), ...row })).reverse();
        if (where.role) list = list.filter(({ role }) => role === where.role);
        if (where.timestamp) list = list.filter(({ timestamp }) => timestamp < where.timestamp.lt);
        if (cursor) list = list.slice(list.findIndex(({ id }) => id === cursor.id) + skip);
        return list.slice(0, take);
      },
    },
    file: { findMany: async ({ where }) => uploads.filter(({ id }) => where.id.in.includes(id)) },
    generatedArtifact: { findMany: async () => artifacts },
  };
  return {
    asked,
    read: (prompt, turn = {}) => readDocumentTurn({
      prisma, userId: 'owner', chatId: 'c1', prompt,
      ask: async (question) => { asked.push(question); return says; }, ...turn,
    }),
    async says(prompt, turn) {
      const read = await this.read(prompt, turn);
      return read && [read.kind, ...read.documents.map(({ name }) => name)].join(' ');
    },
  };
}

test('«cámbialo a color rosado» after a presentation is that presentation, and nobody has to be asked', async () => {
  const talk = chat(MADE);
  const read = await talk.read('cámbialo a color rosado');
  assert.deepEqual(read, {
    kind: 'change', prompt: 'cámbialo a color rosado', request: 'cámbialo a color rosado', source: 'words', engine: true,
    documents: [{ id: 'aaa111aaa111', name: 'Gestion_administrativa.pptx', format: 'pptx' }],
  });
  for (const prompt of ['hazlo rosado', 'la misma pero en rosado', 'quiero la ppt en color rosado', 'ahora en word', 'tradúcelo al inglés', 'cambia el título a Ventas 2026']) {
    assert.equal(await talk.says(prompt), 'change Gestion_administrativa.pptx', prompt);
  }
  assert.equal(await talk.says('dame una ppt de marketing digital'), 'new');
  assert.equal(await talk.says('¿de qué trata?'), 'words Gestion_administrativa.pptx');
  assert.equal(await talk.read('gracias'), null);
  assert.equal(await talk.read('ok'), null);
  assert.equal(talk.asked.length, 0);
});

test('«agrégale una gráfica» after the only file goes into it, and nobody has to be asked', async () => {
  const asks = ['agrégale una gráfica', 'add a chart to it', 'now add a chart to that', 'put a chart in it', 'add another sheet to it', 'quítale los decimales', 'agrégale una hoja con los invitados'];
  const budget = chat([person('hazme un excel con el presupuesto de mi boda'), app('Listo, aquí tienes el presupuesto.', [file('ccc333ccc333', 'Boda.xlsx')])], { says: 'ANSWER' });
  for (const prompt of asks) assert.equal(await budget.says(prompt), 'change Boda.xlsx', prompt);
  assert.equal(budget.asked.length, 0);
  // Music and the calendar are other tools, with two files it has to be said which, and after an answer it can be the answer.
  assert.equal(await budget.says('ponle música'), 'words');
  assert.equal(await budget.says('add that to my calendar'), null);
  assert.equal(budget.asked.length, 1);
  const two = chat([person('hazme el presupuesto en excel y en word'), app('Listo, aquí tienes los dos.', [file('ccc333ccc333', 'Boda.xlsx'), file('ddd444ddd444', 'Boda.docx')])], { says: 'CHANGE [1]' });
  assert.equal(await two.says('agrégale una gráfica'), 'change Boda.xlsx');
  assert.equal(two.asked.length, 1);
});

test('the model of the turn reads what the words leave open, with the conversation and the files it can be about', async () => {
  const talk = chat(MADE, { says: 'CHANGE agrega ejemplos de empresas del Perú en cada diapositiva' });
  const read = await talk.read('con ejemplos del Perú');
  assert.deepEqual([read.kind, read.request, read.source], ['change', 'agrega ejemplos de empresas del Perú en cada diapositiva', 'model']);
  assert.match(talk.asked[0].user, /Person: dame una PPT de la gestión administrativa\nAssistant: \[made the presentation «Gestion_administrativa\.pptx»\]/);
  assert.match(talk.asked[0].user, /<message>\ncon ejemplos del Perú\n<\/message>/);
});

test('when something is missing the person is asked, and the answer completes the order', async () => {
  const lacks = await chat(MADE).read('cámbiale el color');
  assert.deepEqual([lacks.kind, lacks.question, lacks.options.length > 1], ['ask', '¿De qué color lo quieres?', true]);
  const byModel = await chat(MADE, { says: 'ASK ¿A qué color la cambio? | Rosado | Azul' }).read('cámbiale el color');
  assert.deepEqual([byModel.question, byModel.options], ['¿A qué color la cambio?', ['Rosado', 'Azul']]);

  const answered = [...MADE, person('cámbiale el color'), app('¿A qué color? 1. Rosado 2. Azul', null, { kind: 'clarification', options: [{ label: 'Rosado' }, { label: 'Azul' }] })];
  for (const [prompt, request] of [['rosado', 'cámbiale el color. rosado'], ['2', 'cámbiale el color. Azul']]) {
    const read = await chat(answered).read(prompt);
    assert.deepEqual([read.kind, read.request, read.documents.length], ['change', request, 1]);
  }
  const first = await chat([]).read('dame una ppt');
  assert.deepEqual([first.kind, first.question], ['ask', '¿Sobre qué tema lo hago?']);
  const topic = await chat([person('dame una ppt'), app(first.question, null, { kind: 'clarification', options: [] })]).read('la gestión administrativa');
  assert.deepEqual([topic.kind, topic.request, topic.engine], ['new', 'dame una ppt. la gestión administrativa', true]);
});

test('«otra vez» or «en rosado» after a file that could not be made is that same order', async () => {
  const failed = chat([person('dame una PPT de la gestión administrativa'), app('No pude generar la presentación.')]);
  assert.equal((await failed.read('otra vez')).request, 'dame una PPT de la gestión administrativa');
  assert.equal((await failed.read('en rosado')).request, 'dame una PPT de la gestión administrativa. en rosado');
  assert.equal(await failed.read('no'), null);
  assert.equal(await failed.read('dale'), null);
  for (const prompt of ['no quiero la ppt', 'ya no la necesito', 'cancela la ppt', '¿por qué no se pudo hacer la ppt?', '¿qué es una ppt?']) assert.equal(await failed.read(prompt), null, prompt);
  for (const prompt of ['¿y la ppt?', 'sigo esperando la ppt', 'no me diste la presentación', '¿qué pasó con la ppt?']) assert.equal((await failed.read(prompt)).request, 'dame una PPT de la gestión administrativa', prompt);
  const invited = chat([person('dame una PPT de la gestión administrativa'), app('No pude generar la presentación. Inténtalo de nuevo.')]);
  for (const prompt of ['dale', 'hazlo', 'sí, por favor']) assert.equal((await invited.read(prompt)).request, 'dame una PPT de la gestión administrativa', prompt);
  const change = chat([...MADE, person('cámbialo a color rosado'), app('No pude cambiarla.')]);
  assert.equal(await change.says('inténtalo de nuevo'), 'change Gestion_administrativa.pptx');
});

test('«sí» after an offer does what was offered, and «no» does nothing', async () => {
  const offered = (text) => [...MADE.slice(0, 3), app(text, [DECK])];
  const talk = chat(offered('Listo. ¿La hago en color rosado?'), { says: 'CHANGE cambia la presentación a color rosado' });
  assert.equal((await talk.read('sí')).request, 'cambia la presentación a color rosado');
  assert.equal((await talk.read('dale, porfa')).kind, 'change');
  assert.equal(await talk.read('no, gracias'), null);
  const word = chat([person('explícame la célula'), app('La célula es… ¿Quieres que te lo pase a un Word?')], { says: 'NEW un documento Word sobre la célula' });
  assert.deepEqual([(await word.read('sí')).kind, (await word.read('sí')).engine], ['new', true]);
  assert.equal(await chat([person('explícame la célula'), app('La célula es… ¿Busco más?')], { says: 'NEW x' }).read('sí'), null);
});

test('with several documents it is the one that is named, and otherwise the person says which', async () => {
  const two = [...MADE, person('ahora una ppt de marketing digital'), app('Listo.', [file('bbb222bbb222', 'Marketing_digital.pptx')])];
  const talk = chat(two);
  assert.equal(await talk.says('cámbiala a rosado'), 'change Marketing_digital.pptx');
  assert.equal(await talk.says('la de gestión en azul'), 'change Gestion_administrativa.pptx');
  assert.equal(await talk.says('la primera ppt en azul'), 'change Gestion_administrativa.pptx');
  assert.equal(await talk.says('la otra presentación en azul'), 'change Gestion_administrativa.pptx');
  // By its place, by its name in the middle of a sentence, or all of them.
  for (const prompt of ['la primera ponla en rosado', 'pon la primera en rosado', 'a la primera cámbiale el color a rosado', 'en la primera agrega una lámina de costos', 'quiero que la primera tenga más imágenes', 'la segunda no, la primera en rosado',
    'la otra en azul', 'la anterior en rosado', 'la presentación de gestión hazla más corta']) assert.equal(await talk.says(prompt), 'change Gestion_administrativa.pptx', prompt);
  // Whoever makes it would read the first slide.
  assert.equal((await talk.read('la primera ponla en rosado')).request, 'la presentación ponla en rosado');
  assert.equal((await talk.read('cambia las dos a rosado')).request, 'cambia las presentaciones a rosado');
  assert.equal(await talk.says('¿de qué trata la primera?'), 'words Gestion_administrativa.pptx');
  for (const prompt of ['las dos en rosado', 'las 2 en rosado', 'traduce las dos al inglés', 'todas las presentaciones en rosado', 'ambas a color rosado', 'junta las dos presentaciones en una sola']) assert.equal(await talk.says(prompt), 'change Marketing_digital.pptx Gestion_administrativa.pptx', prompt);
  for (const prompt of ['todas las diapositivas en rosado', 'pon todas las diapositivas en rosado', 'las dos diapositivas en azul', 'ambas diapositivas en verde', 'las dos primeras diapositivas en rosado', 'la primera diapositiva en rosado', 'todas las letras en rosado']) assert.equal(await talk.says(prompt), 'change Marketing_digital.pptx', prompt);
  assert.equal(await chat(two, { says: 'CHANGE [2] agrega conclusiones' }).says('a la de administración le faltan conclusiones'), 'change Gestion_administrativa.pptx');

  const both = chat([person('dame la gestión en word y en ppt'), app('Listo.', [file('ccc333ccc333', 'Gestion.docx'), file('ddd444ddd444', 'Gestion.pptx')])]);
  const which = await both.read('cámbialo a color rosado');
  assert.deepEqual([which.kind, which.options], ['ask', ['Gestion.docx', 'Gestion.pptx', 'Los dos']]);
  assert.equal(await both.says('la ppt en rosado'), 'change Gestion.pptx');
  assert.equal(await both.says('ponlos en rosado'), 'change Gestion.docx Gestion.pptx');
  // A slide is of the presentation, also when the Word came last.
  const later = chat([...MADE, person('ahora en word'), app('Listo.', [file('ccc333ccc333', 'Gestion_administrativa.docx')])]);
  assert.equal(await later.says('agrega una diapositiva de costos'), 'change Gestion_administrativa.pptx');
  assert.equal(await later.says('ponle un índice'), 'change Gestion_administrativa.docx');
  const withPdf = chat([person('dame la gestión en word y pdf'), app('Listo.', [file('ccc333ccc333', 'Gestion.docx'), file('eee555eee555', 'Gestion.pdf')])]);
  assert.equal(await withPdf.says('cámbialo a color rosado'), 'change Gestion.docx');
});

test('the file is given again as it is, or as it was before the last change', async () => {
  const talk = chat([...MADE, person('en rosado'), app('Listo.', [file('fff666fff666', 'Gestion_administrativa-v2.pptx')])]);
  assert.equal(await talk.says('dame la ppt otra vez'), 'same Gestion_administrativa-v2.pptx');
  assert.equal(await talk.says('vuelve a la versión anterior'), 'same Gestion_administrativa.pptx');
  assert.equal(await talk.says('vuelve a la anterior pero en azul'), 'change Gestion_administrativa.pptx');
  assert.equal(await chat(MADE).says('pásamela en word'), 'change Gestion_administrativa.pptx');
});

test('something else in between is what a short message is about, unless the document is named', async () => {
  const picture = [...MADE, person('dibuja un gato'), app('/uploads/images/gato.png', [{ type: 'image', url: '/uploads/images/gato.png', fileId: 'f1' }])];
  assert.equal(await chat(picture).read('ponla en azul'), null);
  assert.equal(await chat(picture).says('la ppt en azul'), 'change Gestion_administrativa.pptx');
  // «la segunda», after two pictures or three ideas, is one of those.
  const twoDecks = [...MADE, person('ahora una de marketing'), app('Listo.', [file('bbb222bbb222', 'Marketing.pptx')])];
  const image = (id) => ({ type: 'image', url: `/uploads/images/${id}.png`, fileId: id });
  assert.equal(await chat([...twoDecks, person('dibuja dos gatos'), app('Aquí están.', [image('g1'), image('g2')])]).read('la segunda en azul'), null);
  assert.equal(await chat([...twoDecks, person('dame tres títulos'), app('1. Crecer. 2. Vender. 3. Innovar.')]).read('la segunda hazla más corta'), null);
  const talked = [...MADE, person('¿qué es un organigrama?'), app('Es la representación gráfica de una organización.')];
  assert.equal(await chat(talked).read('hazlo más corto'), null);
  assert.equal(await chat(talked, { says: 'ANSWER' }).says('hazlo más corto'), 'words');
  assert.equal(await chat(talked).read('explícame más'), null);
  assert.equal(await chat(talked).says('agrégale una lámina sobre organigramas'), 'change Gestion_administrativa.pptx');
  // Only something that is seen can be pink.
  assert.equal(await chat(talked).says('cámbialo a color rosado'), 'change Gestion_administrativa.pptx');
});

test('what was just said becomes a file when it is asked for as one', async () => {
  const EXPLAINED = [person('¿qué es la gestión administrativa?'), app('Es planificar, organizar, dirigir y controlar los recursos de una organización.'), person('gracias'), app('¡De nada!')];
  const talk = chat(EXPLAINED);
  for (const prompt of ['pásalo a word', 'en word por favor', 'haz un resumen en word', 'crea el word', 'expórtalo a word', 'ponlo en un word']) {
    const read = await talk.read(prompt);
    assert.deepEqual([read.kind, read.from, read.answerId, read.documents, read.engine], ['new', true, 'm1', [], true], prompt);
  }
  assert.equal(talk.asked.length, 0);
  // Nothing was said that can be a file, or something came with the message.
  assert.equal(await chat([person('hola'), app('¡Hola!')]).read('pásalo a word'), null);
  assert.equal(await chat(EXPLAINED, { uploads: [{ id: 'photo', originalName: 'foto.png', mimeType: 'image/png' }] }).read('pásala a word', { attachedIds: ['photo'] }), null);

  // After a presentation it is made of the presentation; after something else, of that.
  assert.deepEqual(await chat(MADE).says('haz un resumen en word'), 'new Gestion_administrativa.pptx');
  assert.deepEqual(await chat(MADE).says('dame un word'), 'new Gestion_administrativa.pptx');
  const later = await chat([...MADE, person('¿qué es un organigrama?'), app('La representación gráfica de una estructura.')]).read('crea un word con esta información');
  assert.deepEqual([later.kind, later.from, later.answerId, later.documents], ['new', true, 'm5', []]);
});

test('«una de marketing» is one more of what is there, and «una ppt» after a presentation needs a topic', async () => {
  const talk = chat(MADE);
  const more = await talk.read('ahora hazme una de marketing digital');
  assert.deepEqual([more.kind, more.request, more.engine], ['new', 'otra presentación: ahora hazme una de marketing digital', true]);
  assert.equal((await talk.read('dame una ppt')).question, '¿Sobre qué tema lo hago?');
  assert.equal(await talk.says('dame una ppt de producción'), 'new');
  assert.equal(await talk.says('dame una ppt de la gestión administrativa en rosado'), 'change Gestion_administrativa.pptx');
  // In a new chat, an order that says enough is never answered with a question.
  for (const prompt of ['dame una ppt de inclusión', 'haz un contrato en word', 'escribe una carta en word', 'haz un presupuesto en excel', 'genera un word en blanco']) assert.equal(await chat([]).says(prompt), 'new', prompt);
  for (const prompt of ['dame una ppt', 'quiero hacer una presentación', 'hazme una ppt de 10 diapositivas', 'haz un informe en word']) assert.equal((await chat([]).read(prompt)).kind, 'ask', prompt);
  assert.equal(await talk.says('dame una ppt en blanco'), 'change Gestion_administrativa.pptx');
  // What was said before gives the topic, however short it was.
  const short = chat([person('me interesa la fotosíntesis'), app('¡Buen tema! ¿Qué quieres saber?')], { says: 'NEW una presentación sobre la fotosíntesis' });
  const [about, asked] = [await short.read('dame una ppt'), short.asked];
  assert.deepEqual([about.kind, about.request, asked.length], ['new', 'una presentación sobre la fotosíntesis', 1]);
});

test('a document of the person is not one of the chat, and what comes with a message can go into it', async () => {
  const xlsx = { id: 'u1', originalName: 'costos.xlsx', mimeType: 'application/vnd.ms-excel' };
  const logo = { id: 'u2', originalName: 'logo.png', mimeType: 'image/png' };
  const talk = chat(MADE, { uploads: [xlsx, logo] });
  assert.equal(await talk.read('tradúcelo al inglés', { attachedIds: ['u1'] }), null);
  assert.equal(await talk.says('agrégale estos datos a la ppt', { attachedIds: ['u1'] }), 'change Gestion_administrativa.pptx');
  assert.equal(await talk.says('hazla de color rosado', { attachedIds: ['u2'] }), 'change Gestion_administrativa.pptx');
  // The page sends again the documents of earlier messages.
  const sent = chat([person('resume esto', [xlsx]), app('Resumen.'), ...MADE.slice(2)], { uploads: [xlsx] });
  assert.equal(await sent.says('cámbialo a color rosado', { attachedIds: ['u1'] }), 'change Gestion_administrativa.pptx');
});

test('in a long chat the document of the beginning is still there', async () => {
  const xlsx = { id: 'u1', originalName: 'costos.xlsx', mimeType: 'application/vnd.ms-excel' };
  const talk = Array.from({ length: 30 }, (_, n) => (n % 2 ? app(`Respuesta ${n}.`) : person(`pregunta ${n}`)));
  const long = chat([person('mira', [xlsx]), app('Visto.'), ...MADE, ...talk], { uploads: [xlsx], artifacts: [{ id: 'aaa111aaa111', filename: 'Gestion_administrativa.pptx' }] });
  assert.equal(await long.says('la ppt en rosado', { attachedIds: ['u1'] }), 'change Gestion_administrativa.pptx');
});

test('an answer made again, or a message that was edited, is read with what came before it', async () => {
  const rows = [...MADE, person('cámbialo a color rosado'), app('Listo.', [file('fff666fff666', 'Gestion_administrativa-v2.pptx')])];
  assert.equal(await chat(rows).says('cámbialo a color rosado', { again: true }), 'change Gestion_administrativa.pptx');
  assert.equal(await chat(rows).says('cámbialo a color verde', { questionId: 'm4' }), 'change Gestion_administrativa.pptx');
});

test('nobody reads the chat of another person', async () => {
  assert.equal(await chat(MADE).read('cámbialo a color rosado', { userId: 'someone' }), null);
});

test('a question about files is no order, in a new chat or after a talk', async () => {
  const talked = [person('explícame la fotosíntesis'), app(`La fotosíntesis es el proceso por el que las plantas convierten la luz en energía química. ${'Usan agua y dióxido de carbono. '.repeat(5)}`)];
  for (const rows of [[], talked]) {
    for (const prompt of ['¿qué es un pdf?', 'qué es una ppt', '¿cómo hago una ppt?', 'para qué sirve un excel', 'cuántas diapositivas debe tener una ppt', 'dame consejos para una ppt', '¿cómo convierto un word a pdf?',
      'no puedo abrir un pdf', 'te voy a mandar un pdf', 'sirve un pdf para el trámite']) {
      const talk = chat(rows);
      assert.equal(await talk.read(prompt), null, prompt);
      assert.equal(talk.asked.length, 0, prompt);
    }
  }
  const [topic] = [await chat([]).read('dame una ppt')];
  assert.deepEqual([topic.kind, topic.question], ['ask', '¿Sobre qué tema lo hago?']);
});

test('a table of what was said is shown in the answer: nobody is asked about it, not even the topic', async () => {
  const talk = chat([person('¿qué clima hace hoy en Madrid?'), app('En Madrid hay 31 grados y cielo despejado.')]);
  for (const prompt of ['ponlo en una tabla', 'hazme una tabla con eso', 'pásalo a un cuadro', 'ponlo en una tabla para mañana']) assert.equal(await talk.read(prompt), null, prompt);
  assert.equal(talk.asked.length, 0);
  // As a file, or when nothing was said yet, it is what it was.
  assert.deepEqual([(await talk.read('ponlo en una tabla de excel')).kind, (await chat([]).read('hazme una tabla')).question], ['new', '¿Sobre qué tema lo hago?']);
  // «con eso» gives the topic, however short that was.
  const read = await talk.read('hazme un informe con eso');
  assert.deepEqual([read.kind, read.from], ['new', true]);
});

test('a version that was given again is not an earlier one', async () => {
  const [ORIGINAL, PINK, BLUE] = [DECK, file('bbb222bbb222', 'Gestion_administrativa-v2.pptx'), file('ccc333ccc333', 'Gestion_administrativa-v3.pptx')];
  const rows = [...MADE, person('cámbiala a rosado'), app('Listo.', [PINK]), person('pásame la ppt otra vez'), app('Aquí está.', [PINK])];
  const back = async (talk, prompt) => { const { kind, documents } = await talk.read(prompt); return [kind, documents[0].id]; };
  assert.deepEqual(await back(chat(rows), 'vuelve a la versión anterior'), ['same', ORIGINAL.artifactId]);
  // The first one is the oldest, although it was given again after the others.
  const longer = [...rows, person('ahora en azul'), app('Listo.', [BLUE]), person('pásame la primera versión'), app('Aquí está.', [ORIGINAL]), person('mejor la azul'), app('Aquí está.', [BLUE])];
  assert.deepEqual(await back(chat(longer), 'vuelve a la primera versión'), ['same', ORIGINAL.artifactId]);
  assert.deepEqual(await back(chat([...rows, person('ahora en azul'), app('Listo.', [BLUE])]), 'vuelve a la versión anterior'), ['same', PINK.artifactId]);
});

test('reading the presentation and changing it is a change of it, whoever answers', async () => {
  for (const says of [null, 'ANSWER']) {
    const talk = chat(MADE, { says });
    for (const prompt of ['lee la presentación y cambia el fondo a rosado', 'analiza la ppt y corrige los errores', 'cambia el fondo a rosado y dime cómo quedó']) {
      const { kind, engine } = await talk.read(prompt);
      assert.deepEqual([kind, engine, talk.asked.length], ['change', true, 0], prompt);
    }
  }
  for (const prompt of ['hazme un resumen y agrega ejemplos', '¿está bien?', 'revisa si hay errores', 'dime si el fondo cambia a rosado']) assert.equal(await chat(MADE).says(prompt), 'words Gestion_administrativa.pptx', prompt);
  assert.equal(await chat(MADE).read('está bien'), null);
});

test('what the model says is taken only when it says one of the words', () => {
  const offered = ['CHANGE', 'NEW', 'ANSWER', 'ASK'];
  assert.deepEqual(readReply('CHANGE [2] cambia el color', offered), { word: 'CHANGE', said: 'cambia el color', number: 2 });
  assert.deepEqual(readReply('<think>hm</think>\n**NEW**: «una ppt de ventas»', offered), { word: 'NEW', said: 'una ppt de ventas', number: null });
  assert.deepEqual(readReply('ASK ¿Cuál? | La primera | La segunda', offered), { word: 'ASK', asked: '¿Cuál?', options: ['La primera', 'La segunda'] });
  for (const reply of ['', null, 'No sé', 'ASK', 'CHANGED']) assert.equal(readReply(reply, offered), null);
  assert.equal(readReply('CHANGE x', ['NEW', 'ANSWER', 'ASK']), null);
});
