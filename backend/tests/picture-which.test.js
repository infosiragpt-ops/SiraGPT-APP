'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { pictureAct, placesOf } = require('../src/services/media/picture-which');

const all = (act, texts) => { for (const text of texts) assert.equal(pictureAct(text), act, text); };

test('the words alone say when several pictures become one', () => {
  all('join', [
    'júntalas', 'junta las dos', 'une todas', 'combina la primera con la segunda', 'une la primera y la tercera', 'haz un collage con todas', 'hazme un collage', 'un collage de estas fotos',
    'ponlas lado a lado', 'haz un antes y después', 'ponlas todas en un PDF', 'Júntalas en una sola imagen', 'merge them', 'put them side by side',
    'haz un gif con estas fotos', 'ponlas en un gif', 'conviértelas en gif', 'crea un gif con las 3 imágenes', 'un gif de 10 segundos con mis fotos', 'make a gif with these photos', 'turn them into a gif',
  ]);
  all(null, ['un collage de gatos', 'junta las manos', 'une los puntos', 'mezcla los colores', 'dibuja un gato y un perro lado a lado', 'un antes y después de una sonrisa']);
});

test('the words alone say when an earlier one is wanted as it was', () => {
  all('again', [
    'vuelve a la anterior', 'volvamos a la primera', 'regresa a la original', 'deshaz el cambio', 'quita el último cambio', 'me gustaba más la primera',
    'me quedo con la segunda', 'prefiero la anterior', 'como estaba antes', 'déjala como estaba', 'go back to the previous one',
  ]);
  // Going back to change it is a change.
  all(null, ['vuelve a la primera y ponla en azul', 'me quedo con la duda', 'prefiero un gato', 'vuelve a intentarlo', 'ponla en azul', '']);
});

test('the words alone say when a picture has to move', () => {
  all('move', [
    'anímala', 'anima la imagen', 'anima la segunda', 'anima esta foto con un zoom lento', 'conviértela en video', 'convierte las fotos en un video', 'hazla en video',
    'conviértela en un gif animado', 'anímala como gif', 'anímalas en un gif', 'haz un gif de esta imagen', 'dale movimiento', 'haz que se mueva', 'haz un video de ella', 'haz un video de esta imagen', 'haz un video con estas fotos',
    'genera un video a partir de la segunda', 'quiero un video de 10 segundos con esta foto', '¿puedes hacer un video de la foto del perro?', 'animate it', 'turn this picture into a video',
  ]);
  all(null, [
    'haz un video de un perro', 'haz un video de la ciudad de noche', 'haz un video con las fotos de mi viaje a Cusco', 'haz un video de la primera guerra mundial',
    'anima a mi amigo con un mensaje', 'que camine', 'resume este video', 'transcribe el video de esta clase',
  ]);
});

test('takes the ones that the words name, in view first and then the older ones', () => {
  // [0] is in view; [1] is the one before it and [3] the first of the chat.
  assert.deepEqual(placesOf('again', [], 'vuelve a la anterior', { inView: 1, total: 4 }), [1]);
  assert.deepEqual(placesOf('again', [], 'vuelve a la original', { inView: 1, total: 4 }), [3]);
  assert.deepEqual(placesOf('again', [], 'me quedo con la segunda', { inView: 3, total: 4 }), [1]);
  assert.deepEqual(placesOf('join', [], 'júntalas', { inView: 1, total: 3 }), [0, 1]);
  assert.deepEqual(placesOf('join', [1], 'únela con la otra', { inView: 2, total: 2 }), [1, 0]);
  assert.deepEqual(placesOf('move', [], 'anímala', { inView: 1, total: 3 }), [0]);
});

test('the words complete a model that named none, and correct one that named another', () => {
  assert.deepEqual(placesOf('edit', [], 'todas en blanco y negro', { inView: 3, total: 5 }), [0, 1, 2]);
  assert.deepEqual(placesOf('edit', [0], 'la segunda en azul', { inView: 3, total: 3 }), [1]);
  assert.deepEqual(placesOf('edit', [2, 4], 'la segunda en azul', { inView: 3, total: 5 }), [2, 4]);
});
