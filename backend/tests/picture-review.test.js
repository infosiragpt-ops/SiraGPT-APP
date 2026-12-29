'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { lookAtPicture, readLook, languageOf, usuallyNext } = require('../src/services/media/picture-review');
const { readChecks } = require('../src/services/media/picture-checks');
const { whoSees, wordsIn, picturesIn } = require('./helpers/picture-questions');

const picture = (width = 1600, height = 800, background = '#335577') => sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
const dotted = (words) => words.split(' ').map((word) => [...word].join('·')).join('  ');
/** What was seen of a picture by somebody who answers `says`, and what they were asked. */
async function look(says, { request = 'una tarjeta de Navidad de una niña en bicicleta', list = '', ...more } = {}) {
  const ask = whoSees(typeof says === 'string' || !says ? { look: says } : says);
  const seen = await lookAtPicture({ ask, request, result: await picture(500, 500), checks: readChecks(list), ...more });
  return { ...seen, asked: ask.asked, kinds: ask.asked.map(({ kind }) => kind).join(' '), told: seen.faults.map(({ kind, wrong }) => `${kind}: ${wrong}`) };
}
const sizes = (question) => Promise.all(picturesIn(question).map(async (buffer) => { const { width, height } = await sharp(buffer).metadata(); return [width, height]; }));

test('without a list, a picture is looked at as a whole: what is wrong in it, and what will be asked of it', async () => {
  const { seen, told, next, asked } = await look('NO: the word «Mañana» is cut off at the left.\n- «Quita el texto».\n- hazla para estado de WhatsApp\n- que la niña salude con la mano\n- y otra más');
  assert.deepEqual([seen, told], [true, ['whole: the word «Mañana» is cut off at the left.']]);
  assert.deepEqual(next, ['Quita el texto', 'Hazla para estado de WhatsApp', 'Que la niña salude con la mano']);
  assert.match(asked[0].words, /<request>\nuna tarjeta de Navidad/);
  assert.deepEqual(await sizes(asked[0].question), [[500, 500]]);
  assert.ok(asked.every(({ question }) => question.rests === 'review'));
});

test('a change is compared with the picture that it changes', async () => {
  const { told, asked } = await look('NO: the sneakers still look like the same photograph.', { request: 'en 3d', original: await picture() });
  assert.deepEqual(told, ['whole: the sneakers still look like the same photograph.']);
  assert.match(asked[0].question.system, /^The first image is a picture and the second/);
  assert.deepEqual(await sizes(asked[0].question), [[1024, 512], [500, 500]]);
  assert.match(asked[1].question.system, /the second is the one that it was made from/);
  assert.deepEqual(await sizes(asked[1].question), [[500, 500], [1024, 512]]);
});

const FAIR = 'MUST a poster of a food fair\nMUST a brown dog\nCOUNT 3 llamas «llamas»';

test('each point of the list is looked at by itself, and how many there are is told by who does not know it', async () => {
  const says = {
    look: '1: a poster with food stalls. YES\n2: a cat and no dog. NO: a brown dog runs beside the cat [55,60,25,30] «falta el perro»\n3: three llamas. YES\n- quita el texto',
    copy: 'NONE\nCOUNT 1: 4',
    closer: '1: there is only a cat. NO\n2: one at the left, two at the centre, one behind. TOTAL 4',
  };
  const { faults, next, asked, kinds } = await look(says, { list: FAIR });
  assert.equal(kinds, 'look copy closer');
  assert.deepEqual(faults, [
    { check: 1, kind: 'must', wrong: 'a cat and no dog; a brown dog runs beside the cat', said: 'falta el perro', box: { x: 55, y: 60, width: 25, height: 30 }, sure: true, weight: 2 },
    { check: 2, kind: 'count', wrong: 'llamas: there are 4 and there have to be exactly 3, no more and no fewer', said: 'hay 4 llamas y pediste 3', box: null, sure: true, off: 1, weight: 2 + 1 / 3 },
  ]);
  assert.deepEqual(next, ['Quita el texto']);
  assert.match(asked[0].words, /The list:\n1\. a poster of a food fair\n2\. a brown dog\n3\. llamas: 3, no more and no fewer/);
  assert.doesNotMatch(asked[1].words, /3/);
  assert.match(asked[2].words, /1\. SO\? «a brown dog»\nA detail of the first image, seen close up:\n2\. COUNT llamas$/);
});

test('what turns out to be right when it is looked at again is not told, nor what one more or one less would change', async () => {
  const says = { look: '1: YES\n2: NO: a brown dog «falta el perro»\n3: YES', copy: 'COUNT 1: 4' };
  assert.deepEqual((await look({ ...says, closer: '1: it is behind the stall. YES\n2: TOTAL 3' }, { list: FAIR })).told, []);
  // Nobody answers it: one that somebody saw wrong is still wrong, and it was seen once.
  const { faults } = await look(says, { list: FAIR });
  assert.deepEqual(faults.map(({ kind, sure }) => [kind, sure]), [['must', false], ['count', false]]);
  const crowd = 'MUST a party\nCOUNT 9 balloons «globos»';
  assert.deepEqual((await look({ look: '1: YES\n2: YES', copy: 'COUNT 1: 10' }, { list: crowd })).told, []);
  assert.deepEqual((await look({ look: '1: YES\n2: YES', copy: 'COUNT 1: 5', closer: '1: TOTAL 5' }, { list: crowd })).faults.map(({ off }) => off), [-4]);
});

test('a point that nobody could tell is looked at again: it is neither right nor wrong until then', async () => {
  // It did not say the second one, and it was not sure of the first.
  const says = { look: '1: it is too dark. UNSURE\n3: YES', copy: 'COUNT 1: 3' };
  const { asked, told } = await look({ ...says, closer: '1: a poster. YES\n2: there is no dog. NO' }, { list: FAIR });
  assert.match(asked.find(({ kind }) => kind === 'closer').words, /1\. SO\? «a poster of a food fair»\n2\. SO\? «a brown dog»/);
  assert.deepEqual(told, ['must: this has to be so and it is not: a brown dog']);
  assert.deepEqual((await look(says, { list: FAIR })).told, [], 'nobody said anything against it');
  // Whoever refuses to look has not looked.
  const refused = await look({ look: "I'm sorry, I can't help with that." }, { list: 'MUST a cat' });
  assert.deepEqual([refused.seen, refused.told], [false, []]);
  assert.equal((await look(null)).seen, false);
});

test('a text is right when it is read right, whatever who knew it says of it', async () => {
  const list = 'MUST a poster\nWORDS "Mistura 2027"';
  const box = '10,10,60,12';
  const right = { look: '1: YES\n2: the title says Mistrua. NO: «dice Mistrua»', copy: `READ ${box}: MISTURA 2027`, spell: `1: ${dotted('MISTURA 2027')}` };
  assert.deepEqual((await look(right, { list })).told, []);
  const wrong = { look: '1: YES\n2: YES', copy: `READ ${box}: MISTRUA 2027`, spell: `1: ${dotted('MISTRUA 2027')}` };
  const { faults } = await look(wrong, { list });
  assert.deepEqual(faults, [{
    check: 1, kind: 'words', wrong: 'the words "Mistura 2027" are misspelled: "MISTRUA" has to be exactly "Mistura" (M-i-s-t-u-r-a)',
    said: 'dice «MISTRUA» en vez de «Mistura»', box: { x: 10, y: 10, width: 60, height: 12 }, sure: true, weight: 2 + 1 / 12,
  }]);
  assert.equal((await look(wrong, { list, request: 'a poster that says "Mistura 2027"' })).faults[0].said, 'it says «MISTRUA» instead of «Mistura»');
  assert.match((await look({ look: '1: YES\n2: NO: the title', copy: 'NONE' }, { list })).told[0], /^words: the words "Mistura 2027" are missing or cannot be read/);
});

test('a text that is nearly right loses less than one with more letters wrong, and so does a number that is near', async () => {
  const lost = async (there, wanted) => {
    const { faults: [{ weight } = { weight: 0 }] } = await look({ look: '1: YES\n2: NO', copy: `READ 10,10,60,12: ${there}`, spell: `1: ${dotted(there)}` }, { list: `MUST a poster\nWORDS "${wanted}"` });
    return weight;
  };
  const inOrder = async (wanted, ways) => {
    const all = await Promise.all(ways.map((there) => lost(there, wanted)));
    assert.ok(all.every((one, index) => !index || one > all[index - 1]), `${ways}: ${all}`);
  };
  await inOrder('Sofía', ['SOFÍA', 'Sofia', 'SOFLA', 'SOLFEO']);
  await inOrder('Gran inauguración de mi tienda', ['GRAN INAUGURACIÓN DE MI TIENDA', 'GRAN INAUGURACIÓN DE MI TEINDA', 'GRAN INAGURACIÓN DE MI TEINDA', 'GRAN DE MI TEINDA', 'NONE OF IT']);
  const llamas = async (count) => (await look({ look: '1: NO: three', copy: `NONE\nCOUNT 1: ${count}`, closer: `1: TOTAL ${count}` }, { list: 'COUNT 3 llamas «llamas»' })).faults[0].weight;
  assert.ok(await llamas(4) < await llamas(5) && await llamas(5) < await llamas(6));
});

test('a text where there had to be none, and a telephone that nobody gave', async () => {
  const none = (closer, more = {}) => look({ look: '1: YES\n2: YES', copy: 'READ 10,80,30,6: SAMPLE', closer, ...more.says }, { list: 'MUST a beach\nNEVER any text', ...more });
  const sample = await none('1: it is written over the sand. YES');
  assert.deepEqual(sample.faults.map(({ wrong, said, sure }) => [wrong, said, sure]), [['it has the words «SAMPLE» painted in it and it must not have them', 'aparece el texto «SAMPLE»', true]]);
  assert.match(sample.asked.find(({ kind }) => kind === 'closer').words, /«SAMPLE» is lettering that was added over the picture, .*not what is on a product, a sign/);
  // The label of a bottle is not a text of the picture; and nobody answers it.
  for (const closer of ['1: it is the label of the bottle. NO', null]) assert.deepEqual((await none(closer)).told, []);
  // «Que diga «Feliz día» y ningún otro texto»: that one is not another one.
  const title = { list: 'WORDS "Feliz día"\nNEVER any other text', says: { copy: `READ 10,10,60,12: FELIZ DÍA`, spell: `1: ${dotted('FELIZ DÍA')}` } };
  assert.deepEqual([(await none('1: YES', title)).told, (await none('1: YES', title)).kinds], [[], 'look copy spell']);
  title.says.copy += '\nREAD 10,80,30,6: Lorem ipsum';
  assert.deepEqual((await none('1: YES', title)).faults.map(({ said }) => said), ['aparece el texto «Lorem ipsum»']);

  const list = 'MUST a flyer\nWORDS "Gran pollada"';
  const says = { look: '1: YES\n2: YES', copy: 'READ 10,10,60,12: GRAN POLLADA\nREAD 10,80,40,6: Tel. 455-7788', spell: `1: ${dotted('GRAN POLLADA')}` };
  const flyer = (closer, more) => look({ ...says, closer }, { list, instruction: 'afiche de mi pollada del 14 de febrero', ...more });
  const { faults, asked } = await flyer('1: a telephone at the bottom. YES');
  assert.deepEqual(faults.map(({ kind, said, sure }) => [kind, said, sure]), [['invented', 'tiene un dato que no me diste, «Tel. 455-7788»', true]]);
  assert.match(asked.find(({ kind }) => kind === 'closer').words, /«Tel\. 455-7788» is written there as a fact/);
  assert.deepEqual((await flyer('1: it is the plate of a car. NO')).told, []);
  assert.deepEqual((await flyer(null)).told, [], 'what the numbers say alone is not enough');
  assert.deepEqual((await flyer('1: YES', { instruction: 'mi pollada, al 455 7788' })).told, []);
  assert.deepEqual((await flyer('1: YES', { original: await picture() })).told, [], 'it was already in the one that they sent');
});

test('a number that came out wrong has one order: to be written right, not to be taken off as made up', async () => {
  const pollada = async (line) => (await look({
    look: '1: YES\n2: YES\n3: NO', copy: `READ 10,10,60,12: GRAN POLLADA\nREAD 10,80,40,6: ${line}`, spell: `1: ${dotted('GRAN POLLADA')}\n2: ${dotted(line)}`, closer: '1: at the foot of it. YES',
  }, { list: 'MUST a flyer\nWORDS "Gran pollada"\nWORDS "Entrada S/ 15"', request: 'afiche de mi pollada, entrada 15 soles', instruction: '' })).faults.map(({ said }) => said);
  assert.deepEqual(await pollada('ENTRADA S/ 18'), ['dice «S/ 18» en vez de «S/ 15»']);
  assert.deepEqual(await pollada('ENTRADA S/ 18 - Tel. 455-7788'), ['dice «S/ 18» en vez de «S/ 15»', 'tiene un dato que no me diste, «ENTRADA S/ 18 - Tel. 455-7788»']);
});

test('of a text that had to go, only that one: the name of the shop stays in their flyer', async () => {
  const flyer = (list, copy, closer = '1: YES') => look({ look: '1: YES\n2: YES', copy, closer }, { request: 'quita el texto «OFERTA»', original: null, list });
  const rest = 'READ 10,10,60,12: Pollería Lucho\nREAD 10,30,60,8: 1/4 de pollo S/ 18';
  for (const never of ['NEVER the text "OFERTA"', 'NEVER the word OFERTA', 'NEVER the texts "HOY" and "OFERTA"']) {
    assert.deepEqual((await flyer(`MUST a flyer\n${never}`, rest)).told, [], never); // eslint-disable-line no-await-in-loop
    const { faults, asked } = await flyer(`MUST a flyer\n${never}`, `${rest}\nREAD 60,70,30,10: ¡OFERTA!`); // eslint-disable-line no-await-in-loop
    assert.deepEqual(faults.map(({ said, box }) => [said, box.x]), [['aparece el texto «¡OFERTA!»', 60]]);
    assert.match(asked.at(-1).words, /it is what had to be left out: the (?:texts?|word) "?(?:OFERTA|HOY" and "OFERTA)/);
  }
  // «Que solo diga «Mistura»»: the one that is named is the one that stays.
  const only = (never) => look({ look: '1: YES\n2: YES', copy: 'READ 10,10,60,12: MISTURA\nREAD 10,80,30,6: Lorem ipsum', closer: '1: YES' }, { list: `MUST a poster with the word Mistura\n${never}` });
  for (const never of ['NEVER any text other than "Mistura"', 'NEVER text besides "Mistura"', 'NEVER any other text ("Mistura" only)', 'NEVER any text except the word MISTURA']) {
    assert.deepEqual((await only(never)).faults.map(({ said }) => said), ['aparece el texto «Lorem ipsum»'], never); // eslint-disable-line no-await-in-loop
  }
});

test('what their own logo says was given, and so was what the list has', async () => {
  const says = { look: '1: YES\n2: YES\n3: YES', copy: 'READ 10,10,60,12: GRAN INAUGURACIÓN\nREAD 40,30,20,6: DESDE 1985', spell: `1: ${dotted('GRAN INAUGURACIÓN')}` };
  const logo = await picture(300, 300, '#aa8833');
  // `logo`: what somebody who knows nothing reads in the logo, that is the small one.
  const poster = (closer, { inLogo = 'DESDE 1985', ...more } = {}) => look({ ...says, closer, copy: async (question) => ((await sizes(question))[0][0] === 300 ? `READ 10,40,80,20: ${inLogo}` : says.copy) }, { list: 'MUST a poster\nWORDS "Gran inauguración"', instruction: 'crea un afiche con mi logo que diga gran inauguración', given: [{ buffer: logo, what: 'the logo' }], ...more });
  const { told, asked } = await poster('1: it is in their logo. NO');
  assert.deepEqual(told, []);
  const { words, question } = asked.find(({ kind }) => kind === 'closer');
  assert.match(words, /This came with the request, the logo:\n[\s\S]*«DESDE 1985» is written there as a fact[^\n]*, and it is in none of the images that came with the request»/);
  assert.equal(picturesIn(question).length, 3, 'the poster, the logo and the detail');
  assert.deepEqual((await poster('1: a year at the top. YES', { inLogo: 'LUNA' })).faults.map(({ said }) => said), ['tiene un dato que no me diste, «DESDE 1985»']);
  assert.deepEqual((await poster('1: a year at the top. YES')).told, [], 'it is in their logo, whatever whoever looked again says');
  // A price of the chat, that only the list says.
  const priced = await poster('1: YES', { list: 'MUST a poster\nWORDS "Gran inauguración"\nWORDS "Desde 1985"', given: [] });
  assert.ok(!priced.told.some((one) => one.startsWith('invented')));
});

/** Whether the detail that is shown was cut out of the red one. */
const reds = async (question) => { const [r, g] = await sharp(picturesIn(question)[0]).resize(1, 1).removeAlpha().raw().toBuffer(); return r > 150 && g < 110; };
test('the words of their flyer stay as it has them, whatever whoever wrote the list copied', async () => {
  const original = await picture(1600, 800, '#cc3333');
  /** `there`: what the result says; `was`, what the flyer that they sent does, and `copied`, what whoever copies it says that it does. */
  const retro = ({ there, was = 'BODEGA YOLYTA', copied = was, wanted = 'Bodega Yolita', request = 'hazlo en estilo retro', instruction = null, checks = readChecks(`MUST a retro flyer\nWORDS "${wanted}"`) }) => look({
    look: '1: YES\n2: NO', copy: async (question) => `READ 10,10,60,12: ${(await sizes(question))[0][0] > 1000 ? copied : there}`, spell: async (question) => `1: ${dotted((await reds(question)) ? was : there)}`,
  }, { request, instruction, original, checks });
  const said = async (more) => (await retro(more)).faults.map((fault) => fault.said);
  assert.deepEqual(await said({ there: 'BODEGA YOLYTA' }), []);
  for (const request of ['hazlo en estilo retro pero mantén los textos', 'hazlo retro, con acentos dorados', 'corrige los colores, que se vean retro']) assert.deepEqual(await said({ there: 'BODEGA YOLYTA', request }), [], request); // eslint-disable-line no-await-in-loop
  // Whoever copies it slips like whoever wrote the list: its letters, one by one, are the ones that count.
  assert.deepEqual(await said({ there: 'BODEGA YOLYTA', copied: 'BODEGA YOLITA' }), []);
  // One that whoever painted got wrong is, and it is told as their flyer has it.
  const checks = readChecks('MUST a retro flyer\nWORDS "Bodega Yolita"');
  assert.deepEqual(await said({ there: 'BODEGA YOLTA', checks }), ['dice «YOLTA» en vez de «YOLYTA»']);
  assert.equal(checks[1].text, 'Bodega YOLYTA', 'also for the attempts that come');
  // What they said is what they said, and what the change writes is what it writes.
  assert.deepEqual(await said({ there: 'BODEGA YOLYTA', request: 'en estilo retro, y es Yolita' }), ['dice «YOLYTA» en vez de «Yolita»']);
  assert.deepEqual(await said({ there: 'BODEGA YOLYTA', request: 'corrige la ortografía' }), ['dice «YOLYTA» en vez de «Yolita»']);
  assert.deepEqual(await said({ there: 'STOCK LIMITADO', was: 'STOCK LIMITADO', wanted: 'Limited stock', request: 'pásalo al inglés' }), ['dice «LIMITADO» en vez de «Limited»']);
  assert.deepEqual(await said({ there: 'GRAN REMTE', was: 'BODEGA YOLYTA', wanted: 'Gran remate', request: 'ponle un título llamativo', instruction: 'It reads "Gran remate".' }), ['dice «REMTE» en vez de «remate»']);
  assert.deepEqual(await said({ there: 'BODEGA YOLYTA', wanted: 'Abierto todos los días' }), [], 'nobody has it: whoever wrote the list made it up');
  // A name, or a price, that nobody said is a slip, however short.
  assert.deepEqual(await said({ there: 'BARBERÍA JHN', was: 'BARBERÍA JHON', wanted: 'Barbería John' }), ['dice «JHN» en vez de «JHON»']);
  assert.deepEqual(await said({ there: 'CEVICHE S/ 30', was: 'CEVICHE S/ 36', wanted: 'Ceviche S/ 38' }), ['dice «S/ 30» en vez de «S/ 36»']);
  assert.deepEqual(await said({ there: 'CEVICHE S/ 39.50', was: 'CEVICHE S/ 36', wanted: 'Ceviche S/ 39.60', request: 'sube los precios 10 %', instruction: 'Raise each price by 10 %.' }), ['dice «S/ 39.50» en vez de «S/ 39.60»'], 'worked out from what they said');
});

test('an accent that their sign does not have is put on it only when they ask for it', async () => {
  const [was, original] = ['Panaderia El Sol', await picture(1600, 800, '#cc3333')];
  // As the images route sends it: what somebody wrote, and then the request itself.
  const sign = async (request, instruction) => (await look({ look: '1: YES\n2: YES', copy: `READ 10,10,60,12: ${was}`, spell: `1: ${dotted(was)}` }, { request, instruction: `${instruction}\n\nIn the person's own words: «${request}».`, original, list: 'MUST a wooden background\nWORDS "Panadería El Sol"' })).faults.map(({ said }) => said);
  const wood = 'Put a wooden background behind the sign. "Panadería El Sol" stays as it is.';
  for (const request of ['ponle un fondo de madera al letrero de mi panaderia', 'ponle un fondo de madera']) assert.deepEqual(await sign(request, wood), [], request); // eslint-disable-line no-await-in-loop
  for (const [request, instruction] of [['que diga Panadería, con fondo de madera', wood], ['ponle la tilde', wood], ['arregla el letrero de mi panaderia', 'Replace "Panaderia" with "Panadería".']]) {
    assert.deepEqual(await sign(request, instruction), ['dice «Panaderia» en vez de «Panadería»'], request); // eslint-disable-line no-await-in-loop
  }
  // Two texts with the same word, and whoever copied them left the accent out of one.
  const [here, there] = ['Av. Túpac Amaru 210', 'Av. Túpac Amaru 1103'];
  const both = await look({ look: '1: YES\n2: YES', copy: `READ 10,10,60,12: ${here}\nREAD 10,40,60,12: ${there}`, spell: `1: ${dotted(here)}\n2: ${dotted(there)}` }, {
    request: 'hazlo retro', instruction: `Redraw it in a retro style. Its words stay: "${here}", "Av. Tupac Amaru 1103".`, original, list: `WORDS "${here}"\nWORDS "Av. Tupac Amaru 1103"`,
  });
  assert.deepEqual(both.told, []);
  // Nor when another letter of it is put right: capitals go without their accents, and theirs does.
  const checks = readChecks('MUST a retro sign\nWORDS "Panadería El Sol"');
  const spell = async (question) => `1: ${dotted((await reds(question)) ? 'PANADERIA EL SOL' : 'PANADREIA EL SOL')}`;
  const copy = async (question) => `READ 10,10,60,12: ${(await sizes(question))[0][0] > 1000 ? 'PANADERIA EL SOL' : 'PANADREIA EL SOL'}`;
  const { faults } = await look({ look: '1: YES\n2: NO', copy, spell }, { request: 'hazlo retro', instruction: 'Redraw it in a retro style.', original, checks });
  assert.deepEqual([faults.map(({ said }) => said), checks[1].text], [['dice «PANADREIA» en vez de «PANADERIA»'], 'PANADERIA El Sol']);
});

test('a change that was asked for is never put back as it was in their flyer', async () => {
  const original = await picture(1600, 800, '#cc3333');
  /** `was`, in their flyer; `wanted`, in the list; `described`, what the image model is told; and what `there` is in the first attempt and in the second. */
  const change = async ({ was, wanted, request, described = `Replace "${was}" with "${wanted}".`, there }) => {
    const checks = readChecks(`MUST the change\nWORDS "${wanted}"`);
    const said = [];
    for (const painted of there) {
      // eslint-disable-next-line no-await-in-loop
      const { faults } = await look({
        look: '1: YES\n2: NO', copy: async (question) => `READ 10,10,60,12: ${(await sizes(question))[0][0] > 1000 ? was : painted}`, spell: async (question) => `1: ${dotted((await reds(question)) ? was : painted)}`,
      }, { request, instruction: described, original, checks });
      said.push(faults.map((fault) => fault.said).join());
    }
    return [checks[1].text, ...said];
  };
  const hour = { was: 'HORA: 8:00 PM', wanted: '7:00 PM' };
  // First the change was not made, or its number came out wrong; and then it is right.
  for (const request of ['cambia la hora a 7 pm', 'cambia la hora a las siete de la noche']) {
    assert.deepEqual(await change({ ...hour, request, there: ['HORA: 8:00 PM', 'HORA: 1:00 PM', 'HORA: 7:00 PM'] }), ['7:00 PM', 'dice «8:00» en vez de «7:00»', 'dice «1:00» en vez de «7:00»', ''], request); // eslint-disable-line no-await-in-loop
  }
  assert.deepEqual(await change({ was: 'PRECIO: S/ 20.00', wanted: 'S/ 25.00', request: 'cambia el precio a 25 soles', there: ['PRECIO: S/ 28.00', 'PRECIO: S/ 25.00'] }), ['S/ 25.00', 'dice «S/ 28.00» en vez de «S/ 25.00»', '']);
  assert.deepEqual(await change({ was: 'SONIA', wanted: 'Sofía', request: 'cambia el nombre por Sofia', there: ['SONIA', 'SOFLA', 'SOFÍA'] }), ['Sofía', 'dice «SONIA» en vez de «Sofía»', 'dice «SOFLA» en vez de «Sofía»', '']);
  // All of it in words.
  assert.deepEqual(await change({ ...hour, request: 'que sea a las siete de la noche', described: 'Change the hour to seven in the evening.', there: ['HORA: 1:00 PM', 'HORA: 7:00 PM'] }), ['7:00 PM', 'dice «1:00» en vez de «7:00»', '']);
  // Nobody said which one was there: then nobody knows whose it is, and the list stays as it is.
  assert.deepEqual(await change({ ...hour, request: 'que sea a las siete de la noche', described: 'The hour is now "7:00 PM".', there: ['HORA: 8:00 PM', 'HORA: 1:00 PM', 'HORA: 7:00 PM'] }), ['7:00 PM', '', 'dice «1:00» en vez de «7:00»', '']);
});

/**
 * What is told of a flyer with several lines after a change: `theirs` and `there` are the lines that it had and that it has; `list`, only the ones that
 * somebody looks for; `spelt`, how the one that is cut out is read.
 */
async function changed({ theirs, there, list, request, instruction = '', closer = '1: YES\n2: YES', spelt = null }) {
  const lines = async (question) => ((await reds(question)) ? theirs : there);
  const copied = (all) => all.map((text, index) => `READ 10,${10 + index * 15},60,10: ${text}`).join('\n');
  const checks = readChecks(`MUST the change\n${list}`);
  const { faults } = await look({
    // Whoever looks for them sees all of them right.
    look: checks.map((_, index) => `${index + 1}: YES`).join('\n'), copy: async (question) => copied(await lines(question)), closer, spell: spelt && `1: ${dotted(spelt)}`,
  }, { request, instruction, original: await picture(1600, 800, '#cc3333'), checks });
  return { told: faults.map(({ said }) => said), boxes: faults.map(({ box }) => box && box.y), orders: faults.map(({ wrong }) => wrong), checks };
}

test('a change that nobody made is told, however it was asked for', async () => {
  const party = ['CUMPLEAÑOS DE LUCÍA', 'SÁBADO 14 DE MARZO', 'HORA: 8:00 PM'];
  const hour = { theirs: party, list: 'WORDS "7:00 PM" instead of "8:00 PM"', instruction: 'The hour is now "7:00 PM".' };
  for (const request of ['cambia la hora a las siete', 'que sea una hora antes', 'corrige la hora, es a las siete', 'Corrige esto: la hora']) {
    const { told, boxes } = await changed({ ...hour, request, there: party }); // eslint-disable-line no-await-in-loop
    assert.deepEqual([told, boxes], [['dice «8:00» en vez de «7:00»'], [40]], request);
    assert.deepEqual((await changed({ ...hour, request, there: [...party.slice(0, 2), 'HORA: 7:00 PM'] })).told, [], request); // eslint-disable-line no-await-in-loop
  }
  assert.deepEqual((await changed({ ...hour, request: 'cambia la hora a las siete', there: [...party.slice(0, 2), 'HORA: 1:00 PM'] })).told, ['dice «1:00» en vez de «7:00»']);
  // Another name, that has nothing of the old one, and a price that nobody said.
  const shop = await changed({ theirs: ['BODEGA YOLYTA', 'JR. CUSCO 145'], there: ['BODEGA YOLYTA', 'JR. CUSCO 145'], list: 'WORDS "Doña Rosita" instead of "Yolyta"', request: 'cámbiale el nombre, ahora es de mi mamá', instruction: 'The name is now "Doña Rosita".' });
  assert.deepEqual([shop.told, shop.boxes], [['dice «YOLYTA» en vez de «Doña Rosita»'], [10]]);
  // One that only loses a part: the old one has it whole.
  const only = async (there) => (await changed({ theirs: ['BODEGA YOLITA', 'JR. CUSCO 145'], there: [there, 'JR. CUSCO 145'], list: 'WORDS "Yolita" instead of "Bodega Yolita"', request: 'quita la palabra bodega', instruction: 'Take the first word of the name off.' })).told;
  assert.deepEqual([await only('BODEGA YOLITA'), await only('YOLITA')], [['dice «BODEGA YOLITA» en vez de «Yolita»'], []]);
  assert.deepEqual((await changed({ theirs: ['CEVICHE S/ 25'], there: ['CEVICHE S/ 25'], list: 'WORDS "Ceviche S/ 50" instead of "Ceviche S/ 25"', request: 'ponlo al doble', instruction: 'It costs "S/ 50".' })).told, ['dice «S/ 25» en vez de «S/ 50»']);
});

test('what had to be added and nobody painted is told, though whoever looks for it sees all of it', async () => {
  const party = {
    theirs: ['CUMPLEAÑOS DE SOFÍA', '14 DE MARZO'], list: 'WORDS "Cumpleaños de Sofía y Mateo" instead of "Cumpleaños de Sofía"', request: 'ponle también a Mateo', instruction: 'The title now says "Cumpleaños de Sofía y Mateo".',
  };
  const unmade = await changed({ ...party, there: party.theirs, spelt: 'CUMPLEAÑOS DE SOFÍA' });
  assert.deepEqual([unmade.told, unmade.boxes], [['dice «CUMPLEAÑOS DE SOFÍA» en vez de «Cumpleaños de Sofía y Mateo»'], [10]], 'and not the «marzo» of the date for «Mateo»');
  // Whoever copied it left that out: cut out and spelt, it is there.
  assert.deepEqual((await changed({ ...party, there: party.theirs, spelt: 'CUMPLEAÑOS DE SOFÍA Y MATEO' })).told, []);
  assert.deepEqual((await changed({ ...party, there: ['CUMPLEAÑOS DE SOFÍA Y MATEO', '14 DE MARZO'] })).told, []);
  // The word that had to come is in another dish.
  const menu = ['PIZZA S/ 25', 'LASAÑA FAMILIAR S/ 40'];
  const pizza = await changed({ theirs: menu, there: menu, list: 'WORDS "Pizza familiar S/ 25" instead of "Pizza S/ 25"', request: 'es la pizza familiar', instruction: 'It says "Pizza familiar S/ 25".', spelt: menu[0] });
  assert.deepEqual([pizza.told, pizza.boxes], [['dice «PIZZA S/ 25» en vez de «Pizza familiar S/ 25»'], [10]]);
});

test('the old text takes the lettering of their flyer with the new one, for the attempts that come', async () => {
  const { told, checks } = await changed({
    theirs: ['Aji de gallina S/ 53'], there: ['Aji de gallina S/ 53'], list: 'WORDS "Ají de gallina S/ 55" instead of "Ají de gallina S/ 53"', request: 'sube el aji de gallina a 55', instruction: 'It costs "S/ 55".',
  });
  assert.deepEqual([told, checks[1].text, checks[1].was], [['dice «S/ 53» en vez de «S/ 55»'], 'Aji de gallina S/ 55', 'Aji de gallina S/ 53']);
});

test('the price that changes is the one of its dish, and the others stay as they were', async () => {
  const menu = ['CEVICHE S/ 25', 'JALEA S/ 32', 'CHAUFA S/ 25', 'LOMO S/ 36'];
  const price = (there, list = 'WORDS "Ceviche S/ 35" instead of "Ceviche S/ 25"', more = {}) => changed({ ...more, theirs: menu, there, list, request: 'el ceviche ahora cuesta 35', instruction: 'The ceviche now says "S/ 35".' });
  assert.deepEqual((await price(['CEVICHE S/ 35', ...menu.slice(1)])).told, []);
  assert.deepEqual([(await price(menu)).told, (await price(menu)).boxes], [['dice «S/ 25» en vez de «S/ 35»'], [10]]);
  const slip = await price(['CEVICHE S/ 38', ...menu.slice(1)]);
  assert.deepEqual([slip.told, slip.boxes], [['dice «S/ 38» en vez de «S/ 35»'], [10]], 'and not the 36 of the lomo, that is more like it');
  // The list says only the price.
  const bare = 'WORDS "S/ 35" instead of "S/ 25"';
  assert.deepEqual((await price(['CEVICHE S/ 35', ...menu.slice(1)], bare)).told, []);
  const unmade = await price(menu, bare, { closer: '1: there is no 35. NO' });
  assert.deepEqual([unmade.told, unmade.boxes], [['dice «S/ 25» en vez de «S/ 35»'], [null]], 'nobody can tell which of the two had to change');
  assert.deepEqual((await price(['CEVICHE S/ 38', ...menu.slice(1)], bare, { closer: '1: it says 38. NO' })).told, ['dice «S/ 38» en vez de «S/ 35»']);
  // One that nobody asked to be changed is as it was, also when whoever wrote the list slipped.
  assert.deepEqual((await price(['CEVICHE S/ 35', ...menu.slice(1)], 'WORDS "Ceviche S/ 35" instead of "Ceviche S/ 25"\nWORDS "Lomo S/ 38"')).told, []);
  // It is below the slogan, in a line of its own, and whoever looks for it lets it pass.
  const alone = (there) => changed({ theirs: ['CEVICHE', 'EL MEJOR DE LIMA', 'S/ 25'], there: ['CEVICHE', 'EL MEJOR DE LIMA', there], list: 'WORDS "Ceviche S/ 35" instead of "Ceviche S/ 25"', request: 'súbelo a 35', instruction: 'It costs "S/ 35".' });
  assert.deepEqual([await alone('S/ 25'), await alone('S/ 38'), await alone('S/ 35')].map(({ told }) => told), [['dice «S/ 25» en vez de «S/ 35»'], ['dice «S/ 38» en vez de «S/ 35»'], []]);
  // In soles and not in dollars, the number is the same.
  const soles = (there) => changed({
    theirs: ['CEVICHE $ 25', 'JALEA $ 32'], there, list: 'WORDS "Ceviche S/ 25" instead of "Ceviche $ 25"\nWORDS "Jalea mixta S/ 32" instead of "Jalea $ 32"', request: 'los precios son en soles', instruction: 'Write the prices in soles.',
  });
  assert.deepEqual([(await soles(['CEVICHE S/ 25', 'JALEA MIXTA $ 32'])).told, (await soles(['CEVICHE S/ 25', 'JALEA MIXTA S/ 32'])).told], [['dice «$ 32» en vez de «S/ 32»'], []]);
});

test('what had to go and is still in another line is told when it had to change there too', async () => {
  let asked;
  const left = async (answer, { theirs, there, ...more }) => {
    asked = null;
    const { told, boxes } = await changed({ theirs, there, ...more, closer: (question) => { asked = wordsIn(question); return `1: ${answer}`; } });
    return [told, boxes];
  };
  const night = ['NOCHE CRIOLLA', 'SÁBADO 14 DE MARZO, 8:00 PM', 'LAS PUERTAS SE ABREN A LAS 8:00 PM'];
  const hour = { theirs: night, there: [night[0], 'SÁBADO 14 DE MARZO, 7:00 PM', night[2]], list: 'WORDS "7:00 PM" instead of "8:00 PM"', request: 'cambia la hora, ahora es a las 7', instruction: 'The hour is now "7:00 PM".' };
  assert.deepEqual(await left('the doors open at that hour. YES', hour), [['todavía dice «8:00 PM» en «LAS PUERTAS SE ABREN A LAS 8:00 PM»'], [40]]);
  // The words of the person tell it, and whoever looks has them there.
  assert.match(asked, /What the person asked for[\s\S]*cambia la hora, ahora es a las 7[\s\S]*1\. SO\? «what is asked for in <request> changes «8:00 PM» too where it says «LAS PUERTAS SE ABREN A LAS 8:00 PM»»/);
  assert.deepEqual(await left('that one is of another day. NO', hour), [[], []]);
  const name = { theirs: ['MIS 15 AÑOS', 'VALENTINA', 'VALENTINA TORRES Y FAMILIA'], there: ['MIS 15 AÑOS', 'CAMILA', 'VALENTINA TORRES Y FAMILIA'], list: 'WORDS "Camila" instead of "Valentina"', request: 'cambia el nombre de Valentina por Camila', instruction: 'The name is now "CAMILA".' };
  assert.deepEqual(await left('it is her name. YES', name), [['todavía dice «VALENTINA» en «VALENTINA TORRES Y FAMILIA»'], [40]]);
  // Each number becomes the one in its place, and not the first one that comes.
  const order = async (its) => (await changed({ ...its, request: 'cambia el horario', instruction: 'Change it.', closer: '1: it is the same one. YES' })).orders;
  assert.deepEqual(await order({ theirs: ['ATENCIÓN DE 9 AM A 6 PM', 'CERRAMOS A LAS 6 PM'], there: ['ATENCIÓN DE 8 AM A 7 PM', 'CERRAMOS A LAS 6 PM'], list: 'WORDS "Atención de 8 am a 7 pm" instead of "Atención de 9 am a 6 pm"' }),
    ['"CERRAMOS A LAS 6 PM" still says "6 PM", and there it has to be exactly "7 pm" too']);
  assert.deepEqual(await order({ theirs: ['TURNO DE 3 A 5 PM', 'INICIO PUNTUAL: 3 PM'], there: ['TURNO DE 5 A 7 PM', 'INICIO PUNTUAL: 3 PM'], list: 'WORDS "Turno de 5 pm a 7 pm" instead of "Turno de 3 pm a 5 pm"' }),
    ['"INICIO PUNTUAL: 3 PM" still says "3 PM", and there it has to be exactly "5 pm" too']);
  assert.deepEqual(await order({ theirs: ['14 Y 15 DE MARZO', 'LOS ESPERAMOS EL 14 Y 15 DE MARZO'], there: ['21 Y 22 DE MARZO', 'LOS ESPERAMOS EL 14 Y 15 DE MARZO'], list: 'WORDS "21 y 22 de marzo" instead of "14 y 15 de marzo"' }),
    ['"LOS ESPERAMOS EL 14 Y 15 DE MARZO" still says "14" and "15", and there it has to be exactly "21" and "22" too']);
  // The price of another dish is its own: nobody is asked.
  const menu = { theirs: ['CEVICHE S/ 25', 'CHAUFA S/ 25'], there: ['CEVICHE S/ 35', 'CHAUFA S/ 25'], list: 'WORDS "Ceviche S/ 35" instead of "Ceviche S/ 25"', request: 'el ceviche ahora cuesta 35', instruction: 'It costs "S/ 35".' };
  assert.deepEqual([await left('YES', menu), asked], [[[], []], null]);
});

test('what they say in passing asks for no other letters, and what they correct does', async () => {
  const sign = (more) => changed({ theirs: ['CEBICHERIA EL MUELLE', 'HORA: 8:00 PM'], there: ['CEBICHERIA EL MUELLE', 'HORA: 7:00 PM'], list: 'WORDS "Cevichería El Muelle"\nWORDS "7:00 PM" instead of "8:00 PM"', ...more });
  const kept = await sign({ request: 'cambia la hora de mi cevicheria a las 7', instruction: 'Replace "8:00 PM" with "7:00 PM".' });
  assert.deepEqual(kept.told, []);
  assert.deepEqual((await sign({ request: 'ponle Cevichería con v y la hora a las 7', instruction: 'It reads "Cevichería El Muelle" and "7:00 PM".' })).told, ['dice «CEBICHERIA» en vez de «Cevichería»']);
  // They say both, the one that it is and the one that it was.
  const card = { theirs: ['JUAN QUIPSE', 'ABOGADO'], list: 'WORDS "Juan Quispe" instead of "Juan Quipse"', request: 'el apellido es Quispe, no Quipse', instruction: 'Put the surname right.' };
  assert.deepEqual((await changed({ ...card, there: ['JUAN QUIPSE', 'ABOGADO'] })).told, ['dice «QUIPSE» en vez de «Quispe»']);
  assert.deepEqual((await changed({ ...card, there: ['JUAN QUISPE', 'ABOGADO'] })).told, []);
  // Only the texts that take the place of another one are the ones whose spelling is put right.
  const spelling = { theirs: ['GRAN INAGURACION', 'BARBERÍA JHON'], request: 'corrige la ortografía', instruction: 'Put the spelling right.', list: 'WORDS "Gran inauguración" instead of "Gran inaguracion"\nWORDS "Barbería John"' };
  assert.deepEqual((await changed({ ...spelling, there: ['GRAN INAUGURACIÓN', 'BARBERÍA JHON'] })).told, []);
  assert.deepEqual((await changed({ ...spelling, there: spelling.theirs })).told, ['dice «INAGURACION» en vez de «inauguración»']);
});

test('an accent is as whoever described the picture wrote it, when they typed without them', async () => {
  const poster = async (there, request) => (await look({ look: '1: YES\n2: YES', copy: `READ 10,10,60,12: ${there}`, spell: `1: ${dotted(there)}` }, { list: 'MUST a poster\nWORDS "gran inauguracion"', request, instruction: `${request}\n\nThe title reads "Gran inauguración".` })).told.length;
  assert.equal(await poster('Gran inauguración', 'un afiche que diga gran inauguracion'), 0);
  assert.equal(await poster('Gran inaugúración', 'un afiche que diga gran inauguracion'), 1);
});

test('a text that only who looked for it sees is looked at again, and a price that was never changed is told', async () => {
  const menu = (closer, { list = 'MUST a menu\nWORDS "Delivery gratis"', request = 'ponle que hay delivery gratis', spell, ...more } = {}) => look({
    look: '1: YES\n2: it says so. YES', copy: 'READ 10,10,60,12: CEVICHE\nREAD 10,40,30,8: S/ 25', closer, spell,
  }, { list, request, ...more });
  const lost = await menu('1: there is only the name and the price. NO');
  assert.deepEqual(lost.faults.map(({ kind, check, said, sure, absent }) => [kind, check, said, sure, absent]), [['words', 1, 'falta el texto «Delivery gratis»', true, true]]);
  assert.match(lost.asked.find(({ kind }) => kind === 'closer').words, /SO\? «the words «Delivery gratis» can be read in it, all of them\. Somebody who did not know what it had to say read «CEVICHE», «S\/ 25», and not that»/);
  for (const closer of ['1: in small print at the foot. YES', null]) assert.deepEqual((await menu(closer)).told, []); // eslint-disable-line no-await-in-loop
  // Nobody asked for it, and their picture did not have it: whoever wrote the list made it up.
  const made = await menu('1: it is nowhere. NO', { list: 'MUST a menu\nWORDS "Abierto todos los días"', request: 'hazlo más elegante', original: await picture() });
  assert.deepEqual(made.told, []);

  const price = await menu(null, { list: 'MUST a menu\nWORDS "S/ 30"', request: 'cambia el precio a S/ 30', spell: `1: ${dotted('S/ 25')}`, original: await picture() });
  assert.deepEqual(price.faults.map(({ said, sure, box }) => [said, sure, box.y]), [['dice «S/ 25» en vez de «S/ 30»', true, 40]]);
});

test('what is wrong in a text beside its letters is looked at again: another sign, a word twice, another order', async () => {
  const read = (words, closer, told = 'NO: the sign is of dollars and it has to be S/ «dice $ y no S/»') => look({
    look: `1: YES\n2: ${told}`, copy: `READ 10,10,60,12: ${words}`, spell: `1: ${dotted(words)}`, closer,
  }, { list: 'MUST a menu\nWORDS "Menú S/ 25"' });
  const twice = await read('Menú Menú S/ 25', '1: Menú is there twice. NO', 'NO: the word is there twice and it has to be once «dice «Menú» dos veces»');
  assert.deepEqual(twice.faults.map(({ kind, check, said, sure }) => [kind, check, said, sure]), [['words', 1, 'dice «Menú» dos veces', true]]);
  assert.match(twice.asked.find(({ kind }) => kind === 'closer').words, /SO\? ««Menú S\/ 25» is written in it exactly like that, with the same signs/);
  // Dollars are not soles, whatever the number: nobody has to look again.
  assert.deepEqual((await read('Menú $ 25', null, 'YES')).faults.map(({ said, sure }) => [said, sure]), [['dice «$ 25» en vez de «S/ 25»', true]]);
  assert.deepEqual((await read('Menú S/ 25', '1: it is there. YES')).told, [], 'who read it right twice is right');
  assert.deepEqual((await read('Menú S/ 25', null)).told, []);
  // One that is misspelled is told once, whatever else was seen in it.
  assert.deepEqual((await read('Mneú S/ 25', '1: NO')).faults.map(({ said }) => said), ['dice «Mneú» en vez de «Menú»']);
  // Only what is missing of it.
  assert.deepEqual((await read('Menú', null, 'NO')).faults.map(({ said }) => said), ['falta «S/ 25» en «Menú S/ 25»']);
});

test('a large picture is also seen in four parts, where its hands and faces are not blurred; a change is compared whole', async () => {
  const [large, small] = [await picture(2000, 1000), await picture(1200, 600)];
  const list = 'MUST eleven players';
  const { asked: [{ question, words }] } = await look('1: YES', { result: large, list });
  assert.deepEqual(await sizes(question), Array.from({ length: 5 }, () => [1024, 512]));
  assert.match(words, /in four parts, seen close up[^\n]+in percent of the whole image/);
  for (const [options, count] of [[{ result: large, original: large }, 2], [{ result: small }, 1]]) {
    const { asked: [seen] } = await look('1: YES', { ...options, list });
    assert.equal(picturesIn(seen.question).length, count);
    assert.doesNotMatch(seen.words, /in four parts/);
  }
});

test('what came with the request is looked for beside the picture, and what spoils it close up', async () => {
  const logo = { buffer: await picture(300, 100, '#E4002B'), what: 'the logo' };
  const says = {
    look: '1: YES\n2: there is another logo. NO: the red one [70,5,20,10] «el logo no es el tuyo»\nBROKEN: a hand with six fingers [40,50,10,10] «una mano con seis dedos»\nBROKEN: none\n- quita el texto',
    closer: '1: it is a blue one. NO\n2: five fingers. NO',
  };
  const { faults, asked } = await look(says, { list: 'MUST a mug', given: [logo] });
  assert.deepEqual(faults.map(({ kind, said, sure, given }) => [kind, said, sure, given]), [['given', 'el logo no es el tuyo', true, logo]]);
  assert.match(asked[0].words, /2\. what is shown under «the logo» is in it and is recognisably the same/);
  assert.match(asked[0].words, /the logo:$/);
  assert.match(asked[1].words, /1\. SO\? «what is shown under «the logo»[^\n]*»\nthe logo:\nA detail of the first image, seen close up:\n2\. SO\? «a hand with six fingers»/);
  assert.equal(picturesIn(asked[1].question).length, 4);
  assert.deepEqual((await look({ look: 'YES' }, { given: [logo] })).told, []);
});

test('its colours are measured: who sees it has the last word, and with nobody only what cannot be anything else', async () => {
  const half = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="400" height="400" fill="#1F62D6"/><rect width="60" height="400" fill="#DC1F26"/><rect x="60" width="60" height="400" fill="#E3B48F"/></svg>')).png().toBuffer();
  const { takeColours } = require('../src/services/media/picture-colors');
  const { colours } = takeColours('COLOURS ONLY blue, white\nCOLOURS NOT red');
  const seen = await look('NO: the band is red and it has to be blue.', { result: half, colours });
  assert.deepEqual(seen.told, ['whole: the band is red and it has to be blue.']);
  assert.match(seen.asked[0].words, /They said which colours it may have: COLOURS ONLY blue, white; COLOURS NOT red\. These were measured in the result: blue \(70 %\), .*It has .*red \(15 %\).*, which should not be there/);
  assert.deepEqual((await look('YES', { result: half, colours })).told, [], 'a red apple may be there');
  assert.doesNotMatch((await look('YES', { colours })).asked[0].words, /should not be there/);
  // With a list, it is one more point of it, and what was measured is the second look.
  const listed = await look('1: YES\n2: a red band. NO: it has to be blue [0,0,15,100]', { result: half, colours, list: 'MUST a flag' });
  assert.deepEqual([listed.told, listed.faults[0].sure, listed.kinds], [['colours: a red band; it has to be blue'], true, 'look']);

  const alone = async (its) => (await lookAtPicture({ ask: null, request: 'x', result: half, colours: its })).faults.map(({ wrong }) => wrong);
  assert.deepEqual(await alone(colours), ['it has red (15 %), which must not be in it']);
  assert.deepEqual(await alone(takeColours('COLOURS NOT brown, orange').colours), [], 'it may be skin');
  assert.deepEqual(await alone(null), []);
});

test('an artist that is named is not looked for in it: whoever paints does not get the name either', async () => {
  const { asked } = await look('YES', { request: 'un retrato al estilo de Frida Kahlo', piece: 'a portrait in the style of Frida Kahlo' });
  assert.match(asked[0].words, /<request>/);
  assert.doesNotMatch(asked[0].words, /Kahlo/);
});

test('one of several is looked at for what it shows, and what its pixels say goes with the question', async () => {
  const { asked } = await look({ look: '1: YES' }, { request: 'los 12 signos', piece: 'Aries: a golden ram', list: 'MUST a ram', measured: ['there are plain bands at the top'] });
  assert.match(asked[0].words, /<request>\nlos 12 signos\n<\/request>\n\nThis picture is only for one of the things that they asked for: Aries: a golden ram/);
  assert.match(asked[0].words, /Measured in the image: there are plain bands at the top\. Unless that is what they asked for, it is BROKEN\./);
});

test('only a plain «no, this is wrong» asks for another picture', async () => {
  for (const reply of ['YES', 'Yes, the render is there.', 'NO', null, 'Not sure', 'Not bad at all.', 'Nothing is missing: it is a render.', 'No issues found: everything is there.', '<think>NO: the hand is wrong</think>YES']) {
    assert.deepEqual((await look(reply)).told, [], String(reply));
  }
  assert.equal(readLook('NO\nThe dog is missing.').whole, 'The dog is missing.');
});

test('the answer of each point is read in the ways in which a model writes it', () => {
  const brief = (reply, count = 3) => {
    const { points, broken, whole, next, answered } = readLook(reply, count);
    const of = ([index, { yes, text, box, said }]) => [index + 1, yes ? 'YES' : 'NO', text, box && `[${Object.values(box)}]`, said && `«${said}»`].filter(Boolean).join(' ');
    return [[...points].map(of), broken.map(({ text }) => text), whole, next, answered];
  };
  for (const [reply, expected, count] of [
    ['1 YES\n2 NO: a brown dog runs beside the cat\n3 YES\n- quita el texto', [['1 YES', '2 NO a brown dog runs beside the cat', '3 YES'], [], null, ['Quita el texto'], true]],
    ['Point 1: YES\n**Point 2:** NO: four llamas\nPoint 3: YES', [['1 YES', '2 NO four llamas', '3 YES'], [], null, [], true]],
    // Without a verdict it is not said, nor is it something to ask for.
    ['1. There are three llamas\n2. Two children play\n3. YES\n- quita el texto', [['3 YES'], [], null, ['Quita el texto'], true]],
    ['1: YES, the sign reads «NO FUMAR»\n2: the sign reads "NO FUMAR". YES\n3: NO text is visible. YES', [['1 YES the sign reads «NO FUMAR»', '2 YES the sign reads "NO FUMAR"', '3 YES NO text is visible'], [], null, [], true]],
    ['1: NO: the title has to read «¡NO TE LO PIERDAS!» [10,5,80,12] «dice NO TE LO PIERDAZ»\n2: YES\n3: YES', [['1 NO the title has to read «¡NO TE LO PIERDAS!» [10,5,80,12] «dice NO TE LO PIERDAZ»', '2 YES', '3 YES'], [], null, [], true]],
    ['1: YES, but there are four llamas\n2: YES\n3: NO [10,5,80,12]: the hand', [['1 NO but there are four llamas', '2 YES', '3 NO the hand [10,5,80,12]'], [], null, [], true]],
    ['1: YES\n2: YES\n3: YES\nBROKEN: a hand with six fingers [40,50,10,10]\n1. quita el texto\n2. que NO tenga marco', [['1 YES', '2 YES', '3 YES'], ['a hand with six fingers'], null, ['Quita el texto', 'Que NO tenga marco'], true]],
    ['NO: the dog is missing.\n- quita el texto', [[], [], 'the dog is missing.', ['Quita el texto'], true]],
    ['1: YES there are NO people in it\n2: YES the dog is there but NO hat\n3: YES', [['1 YES there are NO people in it', '2 NO the dog is there but NO hat', '3 YES'], [], null, [], true]],
    // Nothing is broken, in other words; a hand that is not there is.
    ['1: YES\nBROKEN: None visible.\nBROKEN: Nothing spoils it at first sight.\nBROKEN: There is nothing broken\nBROKEN: ninguno', [['1 YES'], [], null, [], true], 1],
    ['1: YES\nBROKEN: no left hand at the end of the arm [40,50,10,10]', [['1 YES'], ['no left hand at the end of the arm'], null, [], true], 1],
    ['1: YES\nBROKEN: no face on the second man «no se le ve la cara»', [['1 YES'], ['no face on the second man'], null, [], true], 1],
    // Nobody is told that a detail is not right: «ninguno».
    ['1: YES\nBROKEN: none «ninguno»\nBROKEN: none [0,0,0,0] «nada»\nBROKEN: no visible defects «ningún defecto visible»\nBROKEN: —', [['1 YES'], [], null, [], true], 1],
    ['1: YES\nBROKEN: The image has no visible flaws.\nBROKEN: Everything looks clean and complete.\nBROKEN: hands, faces and letters are fine', [['1 YES'], [], null, [], true], 1],
    ['1: YES\n**BROKEN:**\n- the hand has six fingers [40,50,10,10] «una mano con seis dedos»\n- none\n- quita el texto', [['1 YES'], ['the hand has six fingers'], null, ['Quita el texto'], true], 1],
    // A YES at the end is of all that was said before it; «but NO» after a YES takes it back.
    ['1: there are cars but NO people. YES\n2: SÍ\n3: "NO": a brown dog', [['1 YES there are cars but NO people', '2 YES', '3 NO a brown dog'], [], null, [], true]],
    ['### 1. Poster\nYES\n### 2. Dog\nNO: a brown dog\n3. ❌ there are four «hay cuatro»', [['1 YES Poster', '2 NO Dog; a brown dog', '3 NO there are four «hay cuatro»'], [], null, [], true]],
    ['1: too dark. UNSURE\nNo, thanks.\n2: YES', [['2 YES'], [], null, [], true]],
    // What is quoted in the order is of the picture, not said to the person.
    ['1: the sign is blank. NO: the sign has to say «Abierto»', [['1 NO the sign is blank; the sign has to say «Abierto»'], [], null, [], true], 1],
    ['1: the sign is blank. NO: the sign has to say «Abierto» «el letrero está vacío»', [['1 NO the sign is blank; the sign has to say «Abierto» «el letrero está vacío»'], [], null, [], true], 1],
    ['', [[], [], null, [], false]],
  ]) assert.deepEqual(brief(reply, count), expected, reply);
});

test('what is foreseen is an order that fits in a button', async () => {
  const long = '- hazla en un formato que se pueda imprimir en una hoja de tamaño grande para la pared';
  assert.deepEqual((await look(`YES\n\n1. **Ponle nieve**\n${long}\n• ponle nieve.\n• Ponle nieve\n- hazla de noche`)).next, ['Ponle nieve', 'Hazla de noche']);
  assert.deepEqual((await look('YES')).next, []);
});

test('a picture that nobody looked at gets what is usually asked of its kind', () => {
  assert.deepEqual(usuallyNext('un logo para mi cafetería'), ['Dámelo sin fondo', 'Muéstralo en una tarjeta de presentación', 'Prueba con otros colores']);
  assert.deepEqual(usuallyNext('a logo for my bakery')[0], 'Remove the background');
  // Not what the request already has.
  assert.deepEqual(usuallyNext('afiche de la pollada para historia de Instagram, en PDF'), ['Prueba con otros colores', 'Hazlo más llamativo']);
  // A change goes by what is changed.
  assert.deepEqual(usuallyNext('ahora en azul', { of: 'un logo para mi cafetería' })[0], 'Dámelo sin fondo');
  assert.deepEqual(usuallyNext('quítale el fondo', { cutOut: true })[0], 'Ponle un fondo blanco');
  for (const english of [
    'a poster with my dog', 'A red car', 'Create a poster of a dog and a cat for my shop El Sabor', 'a birthday invitation for María, 5 years old', 'Create a logo for Café Luna', 'CREATE A POSTER FOR MY SHOP EL SABOR',
    'Make a flyer that says «Gran Remate de la Casa»', 'remove background', 'Change the title to "Feliz Año"', 'Make it red. The shop is La Casa del Pan',
  ]) assert.equal(languageOf(english), 'en', english);
  for (const spanish of [
    'un afiche', 'logo', 'cambia a azul', 'haz un afiche que diga "Welcome to the party"', 'Crea un afiche para mi tienda The Coffee Shop', 'El perro en la playa', 'ponlo en rojo', 'un póster de Black Friday', '¿Puedes hacer un flyer?',
    'quiero un logo para mi marca Of The Sea', '',
  ]) assert.equal(languageOf(spanish), 'es', spanish);
});
