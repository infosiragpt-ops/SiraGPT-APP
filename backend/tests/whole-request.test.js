'use strict';

// Luis, 2026-12-25: «no puede perder el contexto de nuestro hilo de
// conversación». What makes a video, a song or a voice gets one text: with
// «más alegre» alone it made a song about nothing.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { wholeRequest, videoSettings, leansOnTheLast, wordsToRead, ordersVoice } = require('../src/services/media/whole-request');
const { clipOf, conversationText } = require('../src/services/chat-pieces');
const { endsAsGif } = require('../src/services/media/gif-request');

const said = (content) => ({ role: 'USER', content, piece: null, clip: null, fileIds: [] });
const answered = (content, clip = null) => ({ role: 'ASSISTANT', content, piece: null, clip, fileIds: [] });
const SONG = { kind: 'music', name: 'song', asked: 'crea una canción triste sobre el mar' };
const CLIP = { kind: 'video', name: 'video', asked: 'un video de un gato en la playa', file: { status: 'completed' } };
const VOICE = { kind: 'speech', name: 'audio', asked: 'Buenos días a todos' };
const afterSong = [answered('', SONG), said('crea una canción triste sobre el mar')];

/** `reply` is what the picked model says; null when it does not answer. */
async function read(kind, prompt, messages = [], reply = null, turn = {}) {
  const asked = [];
  const made = await wholeRequest({ kind, prompt, messages, ...turn, ask: async (question) => { asked.push(question); return reply; } });
  return { ...made, asked: asked[0] || null };
}

test('a change of a song says all that the song is', async () => {
  const made = await read('music', 'más alegre', afterSong, 'AGAIN\nUna canción sobre el mar, alegre, en español.');
  assert.deepEqual([made.text, made.again, made.read], ['Una canción sobre el mar, alegre, en español.', true, true]);
  assert.match(made.asked.user, /Chat so far, the oldest message first:[^]*crea una canción triste sobre el mar[^]*\[song: «crea una canción triste sobre el mar»\]/);
  assert.match(made.asked.user, /<request>\s*más alegre\s*<\/request>/);
  assert.match(made.asked.system, /gives you no other order/);
});

test('another song brings nothing of the last one, and one that says it all is not rewritten', async () => {
  const other = await read('music', 'ahora una cumbia para mi mamá', afterSong, 'NEW\nUna cumbia para mi mamá.');
  assert.deepEqual([other.text, other.again], ['Una cumbia para mi mamá.', false]);
  const same = await read('music', 'crea una balada sobre la lluvia', afterSong, 'SAME');
  assert.deepEqual([same.text, same.read], ['crea una balada sobre la lluvia', true]);
});

test('nothing is asked at the start of a chat, nor for a text that is already whole', async () => {
  assert.equal((await read('music', 'una balada triste')).asked, null);
  assert.equal((await read('video', 'un gato en la playa')).asked, null);
  const lyric = 'Bajo la lluvia te esperé\n'.repeat(40);
  assert.deepEqual(await read('music', lyric, [answered('Hola')]).then(({ text, asked }) => [text, asked]), [lyric, null]);
  // «ponle música a esto: …» after a song may still be a change of it.
  assert.ok((await read('music', lyric, afterSong, 'SAME')).asked);
});

test('long lyrics are sung whole, whatever is said beside them', async () => {
  const lyric = `${'Bajo la lluvia te esperé '.repeat(40)}y el último verso es este`;
  const style = 'The person keeps these notes of how they like their songs:\n<notes>\n- Con guitarra y voz de mujer.\n</notes>';
  const styled = await read('music', lyric, [], 'NEW\nBalada con guitarra y voz de mujer.', { style });
  assert.equal(styled.text, `Balada con guitarra y voz de mujer.\n\n${lyric}`);
  assert.match(styled.asked.user, /goes whole and unchanged after the text that you write\.[^\n]*from the chat or from the notes, in at most 400 characters/);
  // What goes beside them never takes their room.
  const longer = 'la '.repeat(500).trim();
  const both = await read('music', longer, afterSong, `AGAIN\n${'Una canción triste sobre el mar. '.repeat(30)}`);
  assert.ok(both.again && both.text.endsWith(`\n\n${longer}`) && both.text.length <= 1900);
  // As long as the page lets it be: nothing is added, and nobody is asked.
  const longest = `${'Otra vez la lluvia '.repeat(103)}y el último verso.`;
  assert.deepEqual(await read('music', longest, afterSong, 'NEW\nOtra', { style }).then(({ text, asked, again }) => [text, asked, again]), [longest, null, false]);
  const script = `Un video largo: ${'el gato camina, mira y sigue. '.repeat(45)}Fin.`;
  assert.equal((await read('video', script, [], 'NEW\nCon luz dorada.', { style })).text, script);
  // Nor when nobody answers: «otra vez» is part of the lyrics.
  assert.equal((await read('music', `${lyric}, otra vez`, afterSong)).text, `${lyric}, otra vez`);
});

test('without an answer the last request goes with the new words, unless they are about another thing', async () => {
  for (const reply of [null, '', 'AGAIN', 'Una canción alegre sobre el mar', 'LAST']) {
    const made = await read('music', 'más alegre', afterSong, reply);
    assert.deepEqual([made.text, made.again, made.read], ['crea una canción triste sobre el mar\nmás alegre', true, false], String(reply));
  }
  assert.equal((await read('music', 'una cumbia para mi papá', afterSong)).text, 'una cumbia para mi papá');
  // One made before this was kept is what its question says.
  assert.equal((await read('music', 'más alegre', [answered('', { ...SONG, asked: '' }), said('una cumbia para bailar')])).text, 'una cumbia para bailar\nmás alegre');
  // One from long before is not «the last one» of these words.
  const longAgo = [...Array(12).fill(said('hola')), ...afterSong];
  assert.equal((await read('music', 'más alegre', longAgo)).text, 'más alegre');
});

test('the rule tells a change from another thing', () => {
  for (const text of ['más alegre', 'más lento', 'ahora de noche', 'que el gato sea negro', 'otra vez', 'otra', 'hazla con guitarra', 'ahora en inglés', 'haz otra más alegre', 'una más corta', 'hazme una más corta',
    'crea otro video más lento', 'el mismo video pero en vertical', 'y que después entre al mar', 'no me gustó, más romántica', 'make it slower', 'another one with guitar']) assert.equal(leansOnTheLast(text), true, text);
  for (const text of ['un perro corriendo en un parque', 'crea un video de un tren cruzando los Andes', 'una balada triste sobre el mar', 'crea una canción sobre mi abuela', 'haz una cumbia para mi mamá', 'a dog running in the park',
    'Un niño que juega con su cometa en una colina mientras cae el sol y su abuelo lo mira sonriendo']) assert.equal(leansOnTheLast(text), false, text);
});

test('a voice says what it is told to say, never the order', async () => {
  const chat = [answered('## La célula\n\nEs la **unidad** de la vida.\n- Tiene núcleo\n- Mira [esto](https://a.pe)'), said('qué es la célula')];
  const heard = {
    'crea un audio que diga buenos días': 'buenos días', 'crea un audio que diga: «Hola a todos»': 'Hola a todos', 'narra este texto: Había una vez un rey.': 'Había una vez un rey.',
    'haz un audio: Abrimos los domingos': 'Abrimos los domingos', 'make an audio that says welcome everyone': 'welcome everyone',
  };
  for (const [prompt, words] of Object.entries(heard)) assert.equal((await read('speech', prompt)).text, words, prompt);
  for (const prompt of ['léeme tu respuesta', 'dilo en voz alta', 'conviértelo en audio', 'lee esto']) {
    assert.equal(wordsToRead(prompt, chat), 'La célula\n\nEs la unidad de la vida.\nTiene núcleo\nMira esto', prompt);
  }
  assert.equal((await read('speech', 'léeme tu respuesta', chat, 'LAST')).text, 'La célula\n\nEs la unidad de la vida.\nTiene núcleo\nMira esto');
  for (const prompt of ['crea un audio de cumpleaños para Ana', 'ahora un audio de cumpleaños para Ana']) {
    assert.equal((await read('speech', prompt, chat, 'NEW\n¡Feliz cumpleaños, Ana!')).text, '¡Feliz cumpleaños, Ana!');
  }
});

test('a text given to be read is never put to a model, whatever it says', async () => {
  for (const text of ['Hola, bienvenidos a mi canal', 'Muy bien, gracias', 'Compre ahora y pague después', 'Ahora sí, empezamos el programa', 'Lectura del santo evangelio', 'En inglés se dice hello', 'Más de cien años de historia']) {
    const made = await read('speech', text, [answered('', VOICE), said('x')], 'AGAIN\notra cosa');
    assert.deepEqual([made.text, made.asked], [text, null], text);
  }
  for (const text of ['ahora en inglés', 'más corto', 'otra vez', 'que suene más alegre']) assert.equal(ordersVoice(text, VOICE), true, text);
  assert.equal(ordersVoice('más corto', null), false);
});

test('«pásalo a gif» is the last video: there is nothing to ask', async () => {
  const made = await read('video', 'pásalo a gif', [answered('Video terminado', CLIP)], 'NEW\nun GIF de un perro');
  assert.deepEqual([made.text, made.again, made.asked], ['un video de un gato en la playa\npásalo a gif', true, null]);
});

test('a photo sent with the message is what moves, and it is not the last video', async () => {
  const [after, withPicture] = [[answered('Video terminado', CLIP)], { withPicture: true }];
  for (const prompt of ['conviértela en gif', 'anímala', 'que se mueva despacio']) {
    for (const reply of ['SAME', null]) {
      const made = await read('video', prompt, after, reply, withPicture);
      assert.deepEqual([made.text, made.again], [prompt, false], `${prompt} ${reply}`);
      assert.match(made.asked.user, /A picture goes with this message/);
    }
  }
  // «lo mismo con esta foto» is of both.
  for (const prompt of ['haz lo mismo con esta foto', 'hazlo igual con esta']) {
    assert.equal((await read('video', prompt, after, null, withPicture)).text, `${CLIP.asked}\n${prompt}`);
  }
  assert.doesNotMatch((await read('video', 'más lento', after)).asked.user, /A picture goes/);
});

test('a GIF that is changed stays a GIF, and one asked for as a video does not', () => {
  assert.equal(endsAsGif({ originalPrompt: 'más lento', brief: 'Un GIF de un gato que baila despacio.' }), true);
  assert.equal(endsAsGif({ originalPrompt: 'ahora en video', brief: 'Un video del gato del GIF.' }), false);
  assert.equal(endsAsGif({ originalPrompt: 'más lento', brief: 'Un video de un gato.' }), false);
  assert.equal(endsAsGif({ originalPrompt: 'hazme un gif de un perro' }), true);
});

test('a change of a video keeps how it was made, except what was chosen now', () => {
  const asked = { aspect_ratio: '9:16', resolution: '720p', duration: 8, target_duration: null, audio: true };
  const file = { requestedModel: 'veo', settings: { aspect_ratio: '16:9', resolution: '1080p', duration: 15, target_duration: 30, audio: false } };
  const again = { again: true, last: { file } };
  assert.deepEqual(videoSettings(asked, again, { model: 'veo', chosen: [] }), file.settings);
  assert.deepEqual(videoSettings(asked, again, { model: 'veo', chosen: ['duration', 'aspect_ratio'] }), { ...asked, resolution: '1080p', audio: false });
  // Another model has other limits; an older page does not say what was chosen; another video starts over.
  assert.equal(videoSettings(asked, again, { model: 'seedance', chosen: [] }), asked);
  assert.equal(videoSettings(asked, again, { model: 'veo' }), asked);
  assert.equal(videoSettings(asked, { again: false, last: { file } }, { model: 'veo', chosen: [] }), asked);
  // A video from before this was kept has its shape.
  assert.deepEqual(videoSettings(asked, { again: true, last: { file: { requestedModel: 'veo', aspect_ratio: '1:1' } } }, { model: 'veo', chosen: [] }), { ...asked, aspect_ratio: '1:1' });
});

test('the chat knows the videos, songs and voices it gave, with all they were asked to be', () => {
  const card = (artifact) => `\`\`\`agent-task-state\n${JSON.stringify({ steps: [], artifacts: [artifact], done: true })}\n\`\`\``;
  assert.deepEqual(clipOf({ content: card({ kind: 'music', brief: 'Una canción alegre sobre el mar' }) }), { kind: 'music', name: 'song', asked: 'Una canción alegre sobre el mar' });
  assert.deepEqual(clipOf({ content: card({ kind: 'speech' }) }), { kind: 'speech', name: 'audio', asked: '' });
  const video = { type: 'video', operationId: 'op', originalPrompt: 'más lento', brief: 'Un gato que camina despacio', prompt: 'directed' };
  assert.deepEqual(clipOf({ files: JSON.stringify([video]) }), { kind: 'video', name: 'video', asked: 'Un gato que camina despacio', file: video });
  assert.equal(clipOf({ files: JSON.stringify([{ ...video, type: 'image' }]) }).name, 'animated GIF');
  for (const content of ['hola', card({ kind: 'document', prompt: 'x' }), '```agent-task-state\n{"kind":"music"\n```']) assert.equal(clipOf({ content }), null);
  assert.match(conversationText([answered('Video terminado', CLIP), said('un gato')]), /un gato[^]*\[video: «un video de un gato en la playa»\]/);
  assert.match(conversationText([answered('', { ...SONG, asked: '' }), said('una cumbia')]), /una cumbia[^]*\[song\]$/);
});
