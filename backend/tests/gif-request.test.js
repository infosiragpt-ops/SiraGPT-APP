'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { wantsGif, onlyAsksGif, videoInView } = require('../src/services/media/gif-request');
const { recordingRequest, pictureDoubt, pictureRequest } = require('../src/services/media/media-request');

test('an animated GIF is asked for in many ways, and refused in others', () => {
  for (const text of ['conviértela en gif', 'Hazme un GIF de un perro', 'anímala como un gif animado', 'quiero 2 gifs de mi logo', 'make it a gif']) assert.equal(wantsGif(text), true, text);
  for (const text of ['anímala', 'no la quiero en gif', 'en vez de un gif, un video', 'sin gif', 'un gigante bailando', '']) assert.equal(wantsGif(text), false, text);
});

test('a GIF of something is made like a video of it, without asking what was meant', () => {
  for (const text of ['crea un gif de un perro corriendo', 'hazme un gif animado de un gato bailando', 'dame un gif de navidad', 'quiero un gif de un corazón latiendo', '¿puedes hacer un gif de un gato?', 'create an animated gif of a rocket']) {
    assert.deepEqual([recordingRequest(text), pictureDoubt(text), pictureRequest(text).asks], [true, null, false], text);
  }
  // A still picture saved as GIF, and a GIF that is only talked about.
  for (const text of ['dibuja un gato en gif', 'crea un logo en formato gif']) assert.deepEqual([recordingRequest(text), pictureRequest(text).direct], [false, true], text);
  for (const text of ['qué es un gif?', 'cómo hago un gif en photoshop?', 'busca un gif de homero simpson', 'haz una app que convierta videos a gif', 'escribe un texto sobre los gifs']) assert.equal(recordingRequest(text), false, text);
});

test('only the type of the file changes, or something else is asked too', () => {
  for (const text of ['pásalo a gif', 'conviértelo en gif', 'Ahora dámelo en GIF por favor', 'ponlo en gif', '¿me lo puedes pasar a gif?', 'quiero descargarlo en gif', 'convierte este video en un gif animado',
    'y en gif?', 'gif', 'convert it to gif', 'hazlo gif', 'exporta el video como gif']) assert.equal(onlyAsksGif(text), true, text);
  for (const text of ['pásalo a gif más lento', 'hazme un gif de un perro', 'un gif de una dama', 'convierte la foto en gif', 'anímala en gif', 'pásalo a mp4', 'qué es un gif', 'cuánto pesa el gif']) assert.equal(onlyAsksGif(text), false, text);
});

test('the video that the chat shows last is the one that is there, unless something came after it', () => {
  const said = (role, content, ...files) => ({ role, content, files: JSON.stringify(files) });
  const clip = { type: 'video', operationId: 'op-1', status: 'completed', filename: 'gato.mp4' };
  const video = said('ASSISTANT', 'Video terminado: «un gato»', clip);
  assert.equal(videoInView([said('USER', 'un gato'), video]).filename, 'gato.mp4');
  assert.equal(videoInView([video, said('USER', 'gracias'), said('ASSISTANT', 'De nada')]).filename, 'gato.mp4');
  assert.equal(videoInView([video, said('ASSISTANT', '', { type: 'image', url: '/uploads/images/a.png' })]), null);
  assert.equal(videoInView([video, said('USER', 'mira', 'file-1')]), null);
  assert.equal(videoInView([video, said('ASSISTANT', '```agent-task-state\n{}\n```')]), null);
  assert.equal(videoInView([said('ASSISTANT', 'Creando video', { ...clip, status: 'processing' })]), null);
  assert.equal(videoInView([{ role: 'ASSISTANT', files: 'not json' }, { role: 'USER' }]), null);
  assert.equal(videoInView([]), null);
});
