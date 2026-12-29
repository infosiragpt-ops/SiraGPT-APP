'use strict';

/**
 * Pictures drawn from the chat (generate_image / edit_image). Nobody picks an
 * image model any more, so a provider without credit must not end the turn:
 * the next active model draws. And they follow /generate-image: the same plans
 * and the same price.
 */
process.env.NODE_ENV = 'test';
const { test, beforeEach, afterEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const artifacts = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-picture-tools-'));
process.env.AGENT_ARTIFACT_DIR = artifacts;
after(() => fs.rmSync(artifacts, { recursive: true, force: true }));

const director = require('../src/services/media/image-rag-director');
director.directImagePrompt = async ({ prompt }) => ({ prompt });
director.directImageEditPrompt = async ({ editPrompt }) => ({ prompt: editPrompt });
const engine = require('../src/services/media/image-engine');
const { _resting } = require('../src/services/media/active-image-model');
const billing = require('../src/services/ai/billing-failover');
const { VISUAL_MEDIA_TOOLS } = require('../src/services/agents/visual-media-tools');

const run = (name, args, ctx) => VISUAL_MEDIA_TOOLS.find((tool) => tool.name === name).execute(args, ctx);
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const KEYS = ['OPENAI_API_KEY', 'FAL_KEY', 'FAL_API_KEY', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'XAI_API_KEY'];
const CATALOG = [['fal-ai/flux/schnell', 'Fal'], ['gpt-image-2', 'OpenAI'], ['google/gemini-3.1-flash-image-preview', 'OpenRouter']]
  .map(([name, provider], index) => ({ id: `m${index}`, name, provider, type: 'IMAGE', isActive: true }));

const real = { generateImage: engine.generateImage, editImage: engine.editImage, mostPictures: engine.mostPictures, canEditImage: engine.canEditImage };
const saved = {};
let drawn;
let refuse;
beforeEach(() => {
  for (const key of KEYS) { saved[key] = process.env[key]; delete process.env[key]; }
  Object.assign(process.env, { FAL_KEY: 'test-fal', OPENAI_API_KEY: 'sk-test', OPENROUTER_API_KEY: 'sk-or-test' });
  _resting.clear();
  drawn = [];
  refuse = {};
  const attempt = (kind) => async ({ model, provider, pinned }) => {
    drawn.push(pinned ? [kind, model, 'only it'] : [kind, model]);
    const error = refuse[model];
    return error
      ? { ok: false, error, code: 'PROVIDER_ERROR', attempts: [{ provider, model, error }] }
      : { ok: true, images: [{ b64: PIXEL.toString('base64'), mime: 'image/png' }], provider: 'test', model, attempts: [] };
  };
  engine.generateImage = attempt('generate');
  engine.editImage = attempt('edit');
});
afterEach(() => {
  Object.assign(engine, real);
  billing.__resetForTests();
  for (const key of KEYS) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
});

const context = (rest = {}) => ({
  userId: 'u1', chatId: 'c1', signal: new AbortController().signal, onEvent() {},
  prisma: { aiModel: { findMany: async () => rest.catalog || CATALOG, findFirst: async () => null } },
  ...rest,
});
const PHOTO = `data:image/png;base64,${PIXEL.toString('base64')}`;
const NO_CREDIT = '403 User is locked. Reason: Exhausted balance.';

test('the next active model draws when the first one has no credit, and the empty account rests', async () => {
  refuse['fal-ai/flux/schnell'] = NO_CREDIT;
  const result = await run('generate_image', { prompt: 'un gato' }, context());
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(drawn, [['generate', 'fal-ai/flux/schnell'], ['generate', 'gpt-image-2']]);
  assert.equal(result.model, 'gpt-image-2');
  drawn.length = 0;
  await run('generate_image', { prompt: 'otro gato' }, context());
  assert.deepEqual(drawn, [['generate', 'gpt-image-2']], 'the next picture does not try the empty account again');
});

test('the image model that the person names is the only one that draws and edits', async () => {
  await run('generate_image', { prompt: 'un gato', model: 'gpt-image-2' }, context());
  await run('edit_image', { instruction: 'ponle un sombrero', imageUrl: PHOTO }, context({ imageModel: 'gpt-image-2' }));
  assert.deepEqual(drawn, [['generate', 'gpt-image-2', 'only it'], ['edit', 'gpt-image-2', 'only it']]);
});

test('an edit goes to the next model that edits', async () => {
  refuse['gpt-image-2'] = '401 Incorrect API key provided';
  const result = await run('edit_image', { instruction: 'ponle un sombrero', imageUrl: PHOTO }, context());
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(drawn, [['edit', 'gpt-image-2'], ['edit', 'google/gemini-3.1-flash-image-preview']]);
});

test('a refusal of the words, a slow provider or a model that was named do not change the model', async () => {
  for (const [error, rest] of [
    ['400 Your request was rejected by the safety system', {}],
    ['The operation was aborted due to timeout', {}],
    [NO_CREDIT, { imageModel: 'fal-ai/flux/schnell' }],
  ]) {
    drawn.length = 0;
    refuse = { 'fal-ai/flux/schnell': error };
    const result = await run('generate_image', { prompt: 'un gato' }, context(rest));
    assert.equal(result.ok, false);
    assert.deepEqual(drawn, [['generate', 'fal-ai/flux/schnell', ...(rest.imageModel ? ['only it'] : [])]], error);
  }
});

test('when every account is refused the turn ends with an error, and none is asked twice', async () => {
  refuse = Object.fromEntries(CATALOG.map(({ name }) => [name, NO_CREDIT]));
  const result = await run('generate_image', { prompt: 'un gato' }, context());
  assert.equal(result.ok, false);
  assert.equal(drawn.length, 3);
});

test('without an active image model nothing is drawn and the person is told', async () => {
  const result = await run('generate_image', { prompt: 'un gato' }, context({ catalog: [] }));
  assert.equal(result.code, 'image_model_unavailable');
  assert.match(result.error, /No hay un modelo de imagen activo/);
  assert.deepEqual(drawn, []);
});

test('a plan without pictures draws none, and says which plan does', async () => {
  for (const [name, args] of [['generate_image', { prompt: 'un gato' }], ['edit_image', { instruction: 'ponle un sombrero', imageUrl: PHOTO }]]) {
    const result = await run(name, args, context({ paidMedia: false }));
    assert.equal(result.code, 'UPGRADE_REQUIRED');
    assert.match(result.error, /planes de pago/);
  }
  assert.deepEqual(drawn, []);
});

// A scheduled run or a sub-agent has no composer, and brings no plan with it.
test('a run that brings no plan draws and charges as its account', async () => {
  const quota = require('../src/services/plan-quota');
  const { recordApiUsage } = quota;
  const charges = [];
  quota.recordApiUsage = async ({ userId, model, tokens }) => { charges.push([userId, model, tokens]); return {}; };
  const headless = (plan) => {
    const ctx = context();
    Object.assign(ctx.prisma, { user: { findUnique: async () => ({ plan }) }, apiUsage: { create: async () => ({}) } });
    return ctx;
  };
  try {
    assert.equal((await run('generate_image', { prompt: 'un gato' }, headless('FREE'))).code, 'UPGRADE_REQUIRED');
    assert.deepEqual([drawn, charges], [[], []]);
    assert.equal((await run('generate_image', { prompt: 'un gato' }, headless('PRO_MAX'))).ok, true);
    assert.deepEqual(charges, [['u1', 'fal-ai/flux/schnell', 1000]]);
  } finally { quota.recordApiUsage = recordApiUsage; }
});

test('the person reads the cause in plain words; the error of the provider stays in the log', async () => {
  for (const [error, reason] of [
    ['402 Payment Required. Buy credits at https://openrouter.ai/settings/credits', /no tiene saldo ahora/],
    ['403 Your prompt was flagged by moderation', /reglas de contenido no permiten esta imagen/],
    ['500 upstream sk-secret', /no está respondiendo ahora/],
  ]) {
    refuse = { 'gpt-image-2': error };
    const result = await run('generate_image', { prompt: 'un gato' }, context({ catalog: CATALOG.slice(1, 2) }));
    assert.equal(result.ok, false);
    assert.match(result.error, reason);
    assert.doesNotMatch(JSON.stringify(result), /openrouter\.ai|sk-secret|\b(?:402|403|500)\b|elegido|No cambié/i, error);
    billing.__resetForTests();
    _resting.clear();
  }
});

test('a picture has the time it takes, and stops with its call', async () => {
  for (const name of ['generate_image', 'edit_image']) {
    const tool = VISUAL_MEDIA_TOOLS.find((one) => one.name === name);
    assert.ok(tool.timeoutMs >= 200_000 && tool.abortOnTimeout, name);
  }
  const call = new AbortController();
  let signal;
  engine.generateImage = async (job) => { ({ signal } = job); return { ok: false, code: 'ABORTED', error: 'aborted', attempts: [] }; };
  await run('generate_image', { prompt: 'un gato' }, context({ callSignal: call.signal }));
  assert.equal(signal, call.signal);
});

test('each delivered picture is charged once, to the model that drew it; a failed one is not', async () => {
  const charges = [];
  const chargePictures = async (charge) => { charges.push(charge); };
  refuse['fal-ai/flux/schnell'] = NO_CREDIT;
  await run('generate_image', { prompt: 'un gato' }, context({ chargePictures }));
  await run('edit_image', { instruction: 'ponle un sombrero', imageUrl: PHOTO }, context({ chargePictures }));
  assert.deepEqual(charges, [{ model: 'gpt-image-2', count: 1 }, { model: 'gpt-image-2', count: 1 }]);
  refuse = Object.fromEntries(CATALOG.map(({ name }) => [name, NO_CREDIT]));
  await run('generate_image', { prompt: 'un gato' }, context({ chargePictures }));
  assert.equal(charges.length, 2);
  // The picture is already saved: a usage row that fails does not take it back.
  refuse = {};
  _resting.clear();
  billing.__resetForTests();
  const result = await run('generate_image', { prompt: 'un gato' }, context({ chargePictures: async () => { throw new Error('db'); } }));
  assert.equal(result.ok, true);
});

// ── As precise as a change that is asked for by itself ──────────────────────

const { photo, withHat, repainted, pixels, near, same, clouds } = require('./helpers/repainted-picture');
const urlOf = async (picture) => `data:image/png;base64,${(await picture).toString('base64')}`;
/** What was delivered, from its file. */
const delivered = (result) => {
  const [name] = fs.readdirSync(artifacts, { recursive: true }).map(String).filter((file) => file.includes(result.id) && file.endsWith('.png'));
  return pixels(fs.readFileSync(path.join(artifacts, name)));
};
/** Whoever sees the pictures: how to word the change, and then what they think of it. */
const seenBy = (words, ...verdicts) => {
  const questions = [];
  return {
    questions,
    pictureReader: async () => async (question) => { questions.push(question); return questions.length === 1 ? words : verdicts[questions.length - 2] || 'YES'; },
  };
};
const HAT_ON = 'ONLY 40,8,22,22\nThe cat now wears a blue party hat; everything else stays exactly as it is.';
/** What a model paints: the picture, or the part of it that it was shown close up. */
const paints = (...pictures) => {
  const specs = [];
  engine.editImage = async (spec) => {
    specs.push(spec);
    let picture = await pictures[Math.min(specs.length, pictures.length) - 1];
    const part = spec.prompt.match(/from (\d+) % to (\d+) % of its width and from (\d+) % to (\d+) % of its height/);
    if (part) {
      const sharp = require('sharp');
      const [{ width, height }, shown] = await Promise.all([sharp(picture).metadata(), sharp(spec.imageBuffer).metadata()]);
      const [left, right, top, bottom] = part.slice(1).map((v, i) => Math.round((v * (i < 2 ? width : height)) / 100));
      picture = await sharp(picture).extract({ left, top, width: right - left, height: bottom - top }).resize(shown.width, shown.height, { fit: 'fill' }).png().toBuffer();
    }
    return { ok: true, images: [{ b64: picture.toString('base64'), mime: 'image/png' }], provider: 'test', model: spec.model, attempts: [] };
  };
  return specs;
};

test('a change made inside an answer takes only what changed, and the rest is the photo of the person', async () => {
  const { questions, pictureReader } = seenBy(HAT_ON);
  const specs = paints(repainted(await withHat));
  const result = await run('edit_image', { instruction: 'ponle un gorro azul al gato', imageUrl: await urlOf(photo) }, context({ pictureReader, userQuery: 'escríbeme un poema de mi gato y ponle un gorro azul en la foto' }));
  assert.equal(result.ok, true, result.error);
  const [before, after] = [await pixels(await photo), await delivered(result)];
  assert.ok(near(after.at(450, 150), [31, 95, 208], 14), `the hat is there: ${after.at(450, 150)}`);
  assert.deepEqual(after.at(800, 90), before.at(800, 90), 'the ball that nobody mentioned is still red');
  assert.ok(same(before, after) > 0.93);
  assert.equal(specs.length, 1);
  assert.match(specs[0].prompt, /blue party hat/);
  assert.doesNotMatch(specs[0].prompt, /ONLY 40/);
  assert.equal(questions.length, 2, 'who words it also looks at the result');
  assert.match(JSON.stringify(questions[0].user), /escríbeme un poema/, 'with what the whole message asks for');
});

test('the words of a sign reach whoever changes the picture, once', async () => {
  const [userQuery, instruction] = ['escribe el anuncio y ponle un cartel que diga SE VENDE', 'Add a red sign to the house'];
  const OWN = 'In the person\'s own words: «ponle un cartel que diga SE VENDE».';
  // The model of the chat left them out of the instruction.
  const plain = paints(repainted(await photo));
  await run('edit_image', { instruction, imageUrl: await urlOf(photo) }, context({ userQuery }));
  assert.equal(plain[0].prompt.split(OWN).length, 2, plain[0].prompt);
  // Who sees the picture reads the whole message: it is painted as they wrote it.
  const { pictureReader } = seenBy(HAT_ON);
  const written = paints(repainted(await withHat));
  await run('edit_image', { instruction, imageUrl: await urlOf(photo) }, context({ userQuery, pictureReader }));
  assert.doesNotMatch(written[0].prompt, /own words/);
  // A model that only draws from words makes it again, with them too.
  const { canEditImage } = engine;
  const drawnAgain = [];
  engine.canEditImage = () => false;
  engine.generateImage = async (spec) => { drawnAgain.push(spec); return { ok: true, images: [{ b64: PIXEL.toString('base64'), mime: 'image/png' }], provider: 'test', model: spec.model, attempts: [] }; };
  const house = { id: 'house', filename: 'generated-house.png', mimeType: 'image/png', path: path.join(artifacts, 'generated-house.png') };
  fs.writeFileSync(house.path, await photo);
  const again = context({ userQuery, imageModel: 'fal-ai/flux/schnell' });
  Object.assign(again.prisma, {
    chat: { findFirst: async () => ({ id: 'c1' }) }, message: { findMany: async () => [{ files: [{ type: 'image/png', fileId: 'house' }] }] },
    file: { findFirst: async () => house, findMany: async () => [house] },
  });
  try {
    await run('edit_image', { instruction }, again);
  } finally { engine.canEditImage = canEditImage; }
  assert.equal(drawnAgain.length, 1);
  assert.ok(drawnAgain[0].prompt.includes(OWN), drawnAgain[0].prompt);
});

test('a colour that is given by its code is exactly that one, in a new picture and in a change', async () => {
  const sharp = require('sharp');
  const flat = (red) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect width="1024" height="1024" fill="#ffffff"/><circle cx="512" cy="512" r="260" fill="${red}"/></svg>`)).png().toBuffer();
  engine.generateImage = async (spec) => ({ ok: true, images: [{ b64: (await flat('#D6202F')).toString('base64'), mime: 'image/png' }], provider: 'test', model: spec.model, attempts: [] });
  const made = await run('generate_image', { prompt: 'un círculo plano #E4002B sobre blanco' }, context());
  assert.deepEqual((await delivered(made)).at(512, 512), [228, 0, 43]);

  const { questions, pictureReader } = seenBy('COLOURS ONLY #14234B navy blue\nThe circle is now navy blue #14234B over the same white, redrawn whole in the same flat style.');
  paints(flat('#0C2A5E'));
  const changed = await run('edit_image', { instruction: 'pásalo todo al azul de mi marca, #14234B', imageUrl: await urlOf(flat('#E4002B')) }, context({ pictureReader }));
  assert.deepEqual((await delivered(changed)).at(512, 512), [20, 35, 75]);
  assert.match(questions[1].user[0].text, /COLOURS ONLY #14234B navy blue\. These were measured in the result/);
});

test('the part that was said apart is known to who words the change, to who paints it and to who looks at it', async () => {
  const { questions, pictureReader } = seenBy('ONLY 44,26,14,8\nThe eyes are now bright blue; everything else stays exactly as it is.');
  const specs = paints(repainted(await photo));
  await run('edit_image', { instruction: 'ponlos azules', target: 'los ojos', imageUrl: await urlOf(photo) }, context({ pictureReader }));
  for (const text of [questions[0].user[0].text, specs[0].prompt, questions[1].user[0].text]) assert.match(text, /los ojos: ponlos azules/);
  const named = seenBy(HAT_ON);
  await run('edit_image', { instruction: 'pon azules los ojos', target: 'Los ojos', imageUrl: await urlOf(photo) }, context({ pictureReader: named.pictureReader }));
  assert.match(named.questions[0].user[0].text, /<request>\npon azules los ojos\n/, 'once is enough');
});

test('what is not there the first time is painted once more, and with nobody who sees them it is painted as always', async () => {
  const twice = seenBy(HAT_ON, 'NO: the hat is missing.');
  const specs = paints(repainted(await photo), repainted(await withHat));
  const result = await run('edit_image', { instruction: 'ponle un gorro', imageUrl: await urlOf(photo) }, context({ pictureReader: twice.pictureReader }));
  assert.equal(specs.length, 2);
  assert.match(specs[1].prompt, /the hat is missing/);
  assert.ok(near((await delivered(result)).at(450, 150), [31, 95, 208], 14));

  for (const pictureReader of [undefined, async () => null, async () => { throw new Error('no'); }, async () => async () => null]) {
    const alone = paints(repainted(await withHat));
    const plain = await run('edit_image', { instruction: 'ponle un gorro', imageUrl: await urlOf(photo) }, context({ pictureReader }));
    assert.equal(plain.ok, true, plain.error);
    assert.deepEqual([alone.length, alone[0].maskBuffer], [1, undefined]);
  }
});

test('a picture drawn inside an answer is painted in high quality and looked at like any other', async () => {
  const sharp = require('sharp');
  const flat = (background) => sharp({ create: { width: 1024, height: 1024, channels: 3, background } }).png().toBuffer();
  const specs = [];
  const painter = (kind, background) => async (spec) => {
    specs.push([kind, spec]);
    return { ok: true, images: [{ b64: (await flat(background)).toString('base64'), mime: 'image/png' }], provider: 'test', model: spec.model, attempts: [] };
  };
  const drawIt = async (...verdicts) => {
    specs.length = 0;
    engine.generateImage = painter('generate', '#c02020');
    engine.editImage = painter('edit', '#2040c0');
    const questions = [];
    const result = await run('generate_image', { prompt: 'una taza roja que diga "Gran Pollada"' }, context({
      catalog: [CATALOG[1]], userQuery: 'escribe un cuento y dibújalo', pictureReader: async () => async (question) => { questions.push(question); return verdicts.shift() || 'YES'; },
    }));
    assert.equal(result.ok, true, result.error);
    return { questions, at: (await delivered(result)).at(100, 100), kinds: specs.map(([kind]) => kind) };
  };
  const right = await drawIt('YES');
  assert.deepEqual([right.kinds, right.at, right.questions.length], [['generate'], [192, 32, 32], 1]);
  assert.equal(specs[0][1].quality, 'hd');

  const fixed = await drawIt('FIX: «Pollada» is misspelled.', 'YES');
  assert.deepEqual([fixed.kinds, fixed.at], [['generate', 'edit'], [32, 64, 192]]);
  assert.match(specs[1][1].prompt, /^Correct one thing of the supplied picture: «Pollada» is misspelled\.[^]*"Gran Pollada"/);
  assert.equal(specs[1][1].touchesLittle, true);

  // The one that was paid for is never lost with the second.
  engine.canEditImage = () => false;
  try {
    const worse = await drawIt('NO: no chicken.', 'NO: two titles.', '1');
    assert.deepEqual([worse.kinds, worse.questions.length], [['generate', 'generate'], 3]);
  } finally { engine.canEditImage = real.canEditImage; }
});

test('an edit that its provider refuses goes to the next model, also when only a part is taken', async () => {
  const asked = [];
  paints(repainted(await withHat));
  const paint = engine.editImage;
  engine.editImage = async (spec) => {
    asked.push(spec.model);
    return spec.model === 'gpt-image-2'
      ? { ok: false, error: '401 Incorrect API key provided', code: 'PROVIDER_ERROR', attempts: [{ provider: 'openai', model: spec.model, error: '401 Incorrect API key provided' }] }
      : paint(spec);
  };
  const { pictureReader } = seenBy(HAT_ON);
  const result = await run('edit_image', { instruction: 'ponle un gorro', imageUrl: await urlOf(photo) }, context({ pictureReader }));
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(asked, ['gpt-image-2', 'google/gemini-3.1-flash-image-preview']);
});

test('a zone that was marked meets the picture without a line, and three variants are three', async () => {
  const specs = paints(repainted(await withHat));
  const result = await run('edit_image', { instruction: 'ponle un gorro', imageUrl: await urlOf(photo), selection: { x: 36, y: 4, width: 30, height: 40 } }, context());
  assert.ok(specs[0].maskBuffer, 'the model receives the zone');
  const [before, after] = [await pixels(await photo), await delivered(result)];
  assert.ok(near(after.at(450, 150), [31, 95, 208], 14));
  for (const [x, y] of [[332, 250], [585, 300], [100, 500]]) assert.deepEqual(after.at(x, y), before.at(x, y));

  const { pictureReader } = seenBy(HAT_ON);
  const three = paints(repainted(await withHat));
  const many = await run('edit_image', { instruction: 'ponle un gorro', imageUrl: await urlOf(photo), count: 3 }, context({ pictureReader }));
  assert.equal(many.ok, true, many.error);
  assert.deepEqual([three.length, many.images.length], [3, 3]);
});

/** What was sent with the message, in its order. */
const sentWith = async (colors) => {
  const sharp = require('sharp');
  const files = await Promise.all(Object.entries(colors).map(async ([id, background], index) => {
    const file = path.join(artifacts, `${id}.png`);
    await sharp({ create: { width: 640 + 16 * index, height: 480, channels: 3, background } }).png().toFile(file);
    return { id, userId: 'u1', path: file, filename: `${id}.png`, originalName: `${id}.png`, mimeType: 'image/png', size: 1000, deletedAt: null };
  }));
  const ctx = context({ fileIds: files.map(({ id }) => id) });
  ctx.prisma.file = {
    findFirst: async ({ where }) => files.find(({ id }) => id === (where.id?.equals ?? where.id)) || null,
    findMany: async ({ where }) => files.filter(({ id }) => where.id.in.includes(id)),
  };
  return ctx;
};
const colorOf = async (buffer) => { const { dominant: { r, g, b } } = await require('sharp')(buffer).stats(); return [r, g, b].map((value) => Math.round(value / 85)); };

test('«ponle a la segunda el sombrero de la primera», also inside an answer: the second one changes, and of the first only the hat goes', async () => {
  const { pictureReader } = seenBy('BASE 2\nUSE 1 30,0,40,50: the straw hat\nThe woman of [2] now wears the straw hat of [1].');
  const specs = paints(repainted(await photo));
  const ctx = { ...await sentWith({ uno: '#ff0000', dos: '#00ff00', tres: '#0000ff' }), pictureReader };
  // The model of the chat named the first one.
  const result = await run('edit_image', { instruction: 'ponle a la segunda el sombrero de la primera', fileId: 'uno', referenceFileIds: ['uno', 'dos', 'tres'] }, ctx);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(await colorOf(specs[0].imageBuffer), [0, 3, 0]);
  assert.equal(specs[0].referenceImages.length, 1, 'the third one gives nothing');
  assert.deepEqual(await colorOf(specs[0].referenceImages[0].buffer), [3, 0, 0]);
  assert.match(specs[0].prompt, /The woman of image 1 now wears the straw hat of image 2\./);
  assert.match(specs[0].prompt, /Image 2: the straw hat, taken out of a larger photo/);
});

test('one made with several is a new picture, and more than the model takes at once share a sheet', async () => {
  const { pictureReader } = seenBy('BASE NEW\nCANVAS 1536x864\nUSE 1: the man\nUSE 2: the woman\nThe man of [1] and the woman of [2] on one bench.');
  const together = paints(repainted(await photo));
  const result = await run('edit_image', { instruction: 'júntalos en una sola foto' }, { ...await sentWith({ uno: '#ff0000', dos: '#00ff00' }), pictureReader });
  assert.equal(result.ok, true, result.error);
  assert.deepEqual([together[0].isNew, together[0].canvas, together[0].referenceImages.length], [true, { width: 1536, height: 864 }, 1]);
  const { width, height } = await delivered(result);
  assert.equal(Math.round((width / height) * 100), 178, `${width} × ${height}`);

  // Twenty, with nobody who says what each one gives.
  const colors = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`foto${index}`, index % 2 ? '#ff0000' : '#0000ff']));
  engine.mostPictures = () => 16;
  const all = paints(repainted(await photo));
  const twenty = await run('edit_image', { instruction: 'fusiónalas' }, await sentWith(colors));
  assert.equal(twenty.ok, true, twenty.error);
  assert.equal(1 + all[0].referenceImages.length, 16);
  assert.match(all[0].prompt, /a sheet with \d+ pictures/);
});

test('a photo in another format goes on at its sides', async () => {
  const sharp = require('sharp');
  const person = await sharp(await photo).extract({ left: 90, top: 0, width: 540, height: 560 }).png().toBuffer();
  let seen;
  engine.editImage = async (spec) => {
    seen = spec;
    const { width, height } = await sharp(spec.imageBuffer).metadata();
    // The same place, with what is at both sides of it.
    const scene = await sharp(await clouds(3, width, height).png().toBuffer()).composite([{ input: person, left: Math.floor((width - 540) / 2), top: Math.floor((height - 560) / 2) }]).removeAlpha().png().toBuffer();
    return { ok: true, images: [{ b64: (await repainted(scene)).toString('base64') }], provider: 'test', model: spec.model, attempts: [] };
  };
  const result = await run('edit_image', { instruction: 'ponla en horizontal', imageUrl: await urlOf(person) }, context({ userQuery: 'ponla en horizontal' }));
  assert.equal(result.ok, true, result.error);
  assert.ok(seen.maskBuffer);
  const [before, after] = [await pixels(person), await delivered(result)];
  assert.ok(after.width > after.height, `${after.width} × ${after.height}`);
  const [left, top] = [Math.floor((after.width - 540) / 2), Math.floor((after.height - 560) / 2)];
  const at = (picture, x, y) => [...picture.data.subarray(3 * (y * picture.width + x), 3 * (y * picture.width + x) + 3)];
  for (const [x, y] of [[270, 280], [120, 200], [400, 420]]) assert.deepEqual(at(after, left + x, top + y), at(before, x, y));
});
