'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { recalledPictures } = require('../src/services/media/picture-recall');

const FRIDAY = new Date('2026-12-25T15:00:00Z');
const read = (text) => recalledPictures(text, FRIDAY);
/** What each picture is for («!»: it exists for sure), who gave it, how many days ago, and what may be said of it. */
const brief = (said) => said && [
  [said.show ? 'show' : said.finds && (said.known ? 'find' : 'may find'), said.place ? 'place' : said.onto && 'onto', said.elsewhere && 'other'].filter(Boolean).join(' '),
  ...said.pictures.map(({ role, sure, thing, logo, from, several, days, words }) => [
    `${role || 'base'}${sure ? '!' : ''}`, logo ? 'logo' : thing && 'own', { USER: 'sent', ASSISTANT: 'drawn' }[from], several && 'many',
    days && `${days.map((day) => day.toFixed(0)).join('-')}d`, words.join(','),
  ].filter(Boolean).join(' ')),
].filter(Boolean).join(' | ');

test('a message says which pictures from before it speaks of, and what each one is for', () => {
  for (const [text, expected] of Object.entries({
    // On the picture of the chat, or on one that they also name.
    'ponle mi logo': 'onto | part logo logo',
    'ponle el logo que te pasé': 'onto | part! sent logo',
    'agrega el logo de mi empresa a esta imagen': 'place | part logo logo',
    'ponle mi logo a la foto que te mandé ayer': 'onto | part logo logo | base! sent 0-2d',
    'pon la foto que te mandé en la tarjeta que hicimos': 'part! sent | base drawn tarjeta',
    'coloca este logo en la imagen que generaste': 'base! drawn',
    'ponle a esta foto el fondo de la imagen que hicimos ayer': 'place | part! drawn 0-2d',
    'ponle la ropa de la foto que te mandé': 'onto | part! sent',
    // In a new one.
    'crea una tarjeta de presentación con mi logo': 'part logo logo',
    'usa el logo que te pasé en una tarjeta': 'part! sent logo',
    'el logo que te pasé, úsalo en una tarjeta': 'part! sent logo',
    'haz un afiche con mi logo y la foto que te mandé ayer': 'part logo logo | part! sent 0-2d',
    'crea un collage con las 3 fotos que te mandé': 'part! sent many',
    'haz un afiche con el logo de Zapatelia': 'part own logo,zapatelia',
    'crea una imagen de mi mascota en la playa': 'part own masc',
    'pon a mi personaje en una playa': 'part own pers',
    'haz un flyer como la imagen que hicimos en otro chat': 'other | look! drawn',
    'haz un flyer como el que hicimos la semana pasada': 'look! drawn 1-15d flyer',
    'inspírate en la imagen que te mandé y crea una portada': 'look! sent',
    'use the logo I sent you for a business card': 'part! sent logo',
    // The one that changes.
    'mejora la foto que te mandé': 'base! sent',
    'cambia el color del logo que te pasé': 'base! sent logo',
    'cambia el color de mi logo a azul': 'base logo logo',
    'ponle a mi logo un fondo azul': 'onto | base logo logo',
    'ponle un sombrero al perro de la foto que te mandé ayer': 'onto | base! sent 0-2d',
    'quita mi logo de la foto que te mandé': 'base! sent',
    'quita el fondo de la foto que te mandé ayer y ponle mi logo': 'onto | base! sent 0-2d | part logo logo',
    'la foto con el gorro rojo que te mandé': 'base! sent gorro,rojo',
    'put my logo on the photo I sent you yesterday': 'part logo logo | base! sent 0-2d',
    // Known by what it shows.
    'cambia el color de las zapatillas moradas que hicimos ayer': 'base drawn 0-2d color,zapatillas,moradas',
    'haz un afiche con el perro que dibujaste': 'part drawn perro,dibujaste',
    // As a real 3D model.
    'haz en 3D el gato que hicimos ayer': 'base drawn 0-2d gato',
    'quiero en 3D las zapatillas que te mandé ayer': 'base sent 0-2d zapatillas',
    'mi logo en 3D': 'part logo logo',
  })) assert.equal(brief(read(text)), expected, text);
});

test('seeing one again is not making another', () => {
  for (const text of [
    'muéstrame las imágenes de zapatillas que hicimos', 'muéstrame las zapatillas que hicimos', 'pásame otra vez el logo', 'búscame la foto de la pizarra', '¿dónde están los dibujos que hicimos?',
    'quiero ver la foto de mi perro de la otra vez', 'pásame el logo de nuevo', '¿me puedes mandar otra vez la foto de la pizarra?', 'vuelve a enviar el afiche', 'show me the drawings we made last week',
    'te acuerdas de la foto de mi perro?', '¿recuerdas el logo que hicimos?', '¿tienes el logo que te pasé?', '¿cuál fue el dibujo que hicimos primero?', 'vuelve a mostrarme la imagen',
    '¿qué imágenes hicimos la semana pasada?', '¿qué logo hicimos?', '¿qué fotos tengo guardadas?', 'what photos did I send you yesterday?', 'muéstrame el logo que te pasé y dime qué colores tiene',
  ]) assert.equal(read(text)?.show, true, text);
  assert.equal(brief(read('muéstrame mi logo y la foto que te mandé ayer')), 'show | base! logo | base! sent 0-2d');
  assert.equal(brief(read('¿te acuerdas de la imagen del afiche de pollada que hicimos hoy?')), 'show | base! drawn 0-1d afiche,pollada');
  // It may be one that they are still talking about: the conversation says.
  for (const text of ['dame el afiche', 'muéstrame el logo', 'dame la imagen', 'pásame la portada', 'muéstrame la foto de la pizarra con los ejercicios', 'show me the poster']) {
    const { finds, known, more, show, pictures } = read(text);
    assert.deepEqual([finds, known, more, show, pictures.map(({ sure }) => sure)], [true, false, false, false, [false]], text);
  }
  // Something else has to be done with it.
  for (const [text, expected] of Object.entries({
    'busca la foto que te mandé ayer y ponle un marco': 'find onto | base! sent 0-2d',
    'muéstrame el logo que te pasé y ponlo en azul': 'find | base! sent logo',
    'muéstrame mi logo y ponlo en azul': 'may find | base logo',
    'recuerdas la foto que te mandé ayer? ponla en azul': 'find | base! sent 0-2d',
    'abre la imagen del gato y quítale el fondo': 'may find | base gato',
    'dame el afiche en azul': 'may find | base afiche',
    'pásame el logo que te mandé a vectores': 'find | base! sent logo',
    'me pasas la foto que te mandé a dibujo': 'find | base! sent',
    'dame la foto que te mandé sin fondo': 'find | base! sent',
    'dame el afiche que hicimos con otro título': 'find | base! drawn afiche',
    'mándame el logo que hicimos en vertical': 'find | base! drawn logo,vertical',
    'quiero ver la foto que te mandé en una taza': 'find | base! sent',
    'busca la foto de mi perro que te mandé y ponla en la playa': 'find | base! sent perro',
    'encuentra el logo que te mandé y úsalo en una tarjeta': 'find | part! sent logo',
    'busca la foto que te mandé ayer y ponla en el word': 'find | part! sent 0-2d',
    'busca el logo que te pasé y ponlo en la tarjeta que hicimos': 'find | part! sent logo | base drawn tarjeta',
  })) assert.equal(brief(read(text)), expected, text);
  // It says how a new one has to look.
  assert.equal(brief(read('muéstrame mi logo en una taza')), 'part logo logo');
});

test('a dated picture is looked for around that day', () => {
  for (const [text, from, to] of [
    ['la imagen de hace 3 días', 1.5, 4.5], ['el dibujo del viernes', 5.5, 8.5], ['la foto que te mandé la semana pasada', 1, 15], ['¿qué decía la pizarra que te mandé el lunes?', 2.5, 5.5],
    ['la foto que te pasé el 12 de diciembre', 11.1, 15.1], ['the picture you made two weeks ago', 9.1, 18.9],
  ]) assert.deepEqual(read(text).pictures[0].days.map((day) => Number(day.toFixed(1))), [from, to], text);
  // The date of something else.
  for (const text of ['usa el logo que te pasé para el anuncio del viernes', 'pon el logo que te pasé en un anuncio para ayer']) assert.equal(read(text).pictures[0].days, null, text);
});

test('a story has characters and a Word has a cover: those are not sure to be pictures', () => {
  for (const text of ['explica el diseño que hicimos de la base de datos', 'cambia la portada que hiciste', 'usa el personaje que creamos en un cuento nuevo', 'dame la invitación']) {
    assert.deepEqual(read(text)?.pictures.map(({ sure }) => sure), [false], text);
  }
});

test('any other message is left alone', () => {
  for (const text of [
    'crea un logo para mi empresa', 'diseña mi logo', 'haz un logo con la descripción que te pasé', 'dame ideas para mi logo nuevo', 'qué significa el logo de adidas',
    'muéstrame una imagen de un gato', 'muéstrame la imagen de un gato', 'búscame imágenes de gatos', 'quiero ver la imagen más grande', 'dame la imagen en PNG', 'quiero la imagen en vertical',
    'crea la portada del informe de ayer', '¿qué hicimos ayer?', 'resume el documento que te pasé', 'ahora en azul', 'explica la foto', 'necesito el afiche para el viernes',
    'mándame la imagen por correo', 'dame la invitación en Word', '¿cuál es la imagen correcta?', '¿tienes el logo de adidas?', '¿qué dibujo me recomiendas?', '¿qué fotos tengo que llevar para el pasaporte?', 'dame la imagen sin fondo', 'pasa esta caricatura a foto real', 'pasa la foto a blanco y negro', 'manda la imagen a mi correo', 'pásame esta foto a dibujo', 'mi mascota está enferma', 'mi personaje favorito es Batman', 'cuéntame un chiste del lunes', '', 'el que te mandé ayer',
    'explica el algoritmo que hicimos', 'muéstrame el informe de zapatillas que hicimos', 'mejora el ensayo que hicimos', 'cambia el título del informe que te pasé', 'dame el resumen que hiciste',
    'la imagen quedó bien, la hicimos ayer',
  ]) assert.equal(read(text), null, text);
});

test('no message keeps the page waiting', () => {
  for (const part of ['puedes me ', 'la foto de a a a a a que ya antes ', 'ya ', 'el logo de mi ', 'imagen a ', 'hola por favor ', 'muestrame la foto con un ', 'ponle a esta foto el logo de ', 'usa en ', 'que imagen de a ', 'te acuerdas de ', 'vuelve a ']) {
    const startedAt = performance.now();
    recalledPictures(`muéstrame la foto que ${part.repeat(4000 / part.length)}`);
    assert.ok(performance.now() - startedAt < 500, part);
  }
});
