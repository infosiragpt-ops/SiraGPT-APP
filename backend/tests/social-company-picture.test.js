'use strict';

process.env.NODE_ENV = 'test';
const { test, beforeEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const engine = require('../src/services/media/image-engine');
const harness = require('../src/services/media/picture-harness');
const { prepareMediaForPost } = require('../src/services/social-company/media');
const { whoSees } = require('./helpers/picture-questions');

mock.method(console, 'log', () => {});
mock.method(console, 'warn', () => {});
beforeEach(() => { mock.restoreAll(); mock.method(console, 'log', () => {}); mock.method(console, 'warn', () => {}); Object.assign(harness._inARow, { inVain: 0, restUntil: 0 }); });

const poster = async (title) => (await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640"><rect width="640" height="640" fill="#fff"/><rect x="60" y="60" width="520" height="140" fill="#14234B"/><text x="80" y="150" font-size="60" fill="#fff">${title}</text></svg>`)).png().toBuffer()).toString('base64');
const answer = (b64) => ({ ok: true, images: [{ b64 }], provider: 'openai', model: 'gpt-image-2' });
const post = { config: { generateImage: true, mediaBrief: 'Afiche que diga "Feliz lunes" sobre un fondo blanco.' } };
const transformImage = async (buffer) => ({ buffer, mime: 'image/png' });

// It may be published with nobody looking at it.
test('the picture of a post is looked at, and a wrong word is put right by the one that painted it', async () => {
  const [wrong, right] = [await poster('Feilz lunes'), await poster('Feliz lunes')];
  const painted = [];
  const edited = mock.method(engine, 'editImage', async (spec) => { painted.push(spec); return answer(right); });
  mock.method(engine, 'canEditImage', () => true);
  const second = (then, first) => (_question, before) => (before ? then : first);
  const look = whoSees({
    list: 'WORDS "Feliz lunes"',
    look: second('1: YES', '1: «Feilz lunes». NO: «Feliz lunes» [10,10,80,20] «dice Feilz»'),
    copy: second('READ 10,10,80,20: Feliz lunes', 'READ 10,10,80,20: Feilz lunes'),
    spell: second('1: F·e·l·i·z  l·u·n·e·s', '1: F·e·i·l·z  l·u·n·e·s'),
  });
  const { media, metadata } = await prepareMediaForPost({ post, look, transformImage, imageGenerator: async (spec) => { painted.push(spec); return answer(wrong); } });
  assert.equal(metadata.status, 'generated');
  assert.equal(metadata.stillWrong, undefined);
  assert.equal(edited.mock.callCount(), 1, 'once, over the picture');
  assert.deepEqual([painted[1].provider, painted[1].model, painted[1].quality], ['openai', 'gpt-image-2', '1K']);
  assert.match(painted[1].prompt, /"Feilz" has to be exactly "Feliz" \(F-e-l-i-z\)/);
  assert.ok(painted.every(({ signal }) => signal instanceof AbortSignal));
  assert.ok(media.buffer.length > 0);
  assert.equal(media.altText, post.config.mediaBrief);
});

test('what is still wrong in the picture of a post is noted with it', async () => {
  const wrong = await poster('Feilz lunes');
  mock.method(engine, 'editImage', async () => answer(wrong));
  mock.method(engine, 'canEditImage', () => true);
  const look = whoSees({ list: 'WORDS "Feliz lunes"', look: '1: «Feilz lunes». NO: «Feliz lunes» [10,10,80,20]', copy: 'READ 10,10,80,20: Feilz lunes', spell: '1: F·e·i·l·z  l·u·n·e·s' });
  const { media, metadata } = await prepareMediaForPost({ post, look, transformImage, imageGenerator: async () => answer(wrong) });
  assert.ok(media.buffer.length > 0, 'a letter does not keep it from going out');
  assert.equal(metadata.stillWrong, 'Un detalle no quedó como pediste: dice «Feilz» en vez de «Feliz». Pídemelo y lo corrijo.');
});

test('without anybody who sees, or when it is right, it is painted once', async () => {
  for (const look of [null, whoSees({ list: 'WORDS "Feliz lunes"', look: '1: YES', copy: 'READ 10,10,80,20: Feliz lunes', spell: '1: F·e·l·i·z  l·u·n·e·s' })]) {
    const paint = mock.fn(async () => answer(await poster('Feliz lunes')));
    const { metadata } = await prepareMediaForPost({ post, look, transformImage, imageGenerator: paint });
    assert.deepEqual([metadata.status, paint.mock.callCount()], ['generated', 1]);
  }
});

test('a refusal keeps its own reason', async () => {
  const { media, metadata } = await prepareMediaForPost({ post, look: null, imageGenerator: async () => ({ ok: false, code: 'E_QUOTA', error: 'no credit' }) });
  assert.deepEqual([media, metadata.code, metadata.message], [null, 'E_QUOTA', 'no credit']);
});
