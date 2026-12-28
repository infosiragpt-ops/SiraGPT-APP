'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { wrongWords, wordsOf, linesOf, mistakes, spelled } = require('../src/services/media/picture-words');

/** «Mistura→MISTRUA»: what was wanted and what was read, for each word that is not right. */
const wrong = (wanted, ...lines) => [].concat(wanted)
  .flatMap((text, _, all) => wrongWords(text, lines.map((line) => ({ text: line })), all)).map(({ word, read }) => `${word}→${read}`);

test('a letter that is other, missing, left over or the wrong way round is told with what was painted', () => {
  assert.deepEqual(wrong('Mistura 2027', 'MISTRUA 2027'), ['Mistura→MISTRUA']);
  assert.deepEqual(wrong('Panadería Doña Rosa', 'PANADERÍA', 'DONA ROSA'), ['Doña→DONA'], 'an ñ is another letter');
  assert.deepEqual(wrong('Feliz cumpleaños', 'Feliz cumpleanos'), ['cumpleaños→cumpleanos']);
  assert.deepEqual(wrong('Del 5 al 12 de setiembre', 'Del 5 al 21 de setiembre'), ['12→21']);
  assert.deepEqual(wrong('Luces de Navidad', 'LÚCES DE NAVIDAD'), ['Luces→LÚCES'], 'an accent that is left over');
  assert.deepEqual([wrong('Feliz lunes', 'Feilz lunes'), wrong('Feliz lunes', 'FEILZ LUNES')], [['Feliz→Feilz'], ['Feliz→FEILZ']], 'an i is not an l');
  assert.deepEqual(wrong('Gran Remate Hoy', 'GRAN HOY'), ['Remate→null'], 'a word that is nowhere');
  assert.deepEqual(wrong('14 de marzo, 7 pm', '14 de marzo'), ['7→null'], 'a number, however short');
  // Another number, in the only line that has the rest of it.
  assert.deepEqual([wrong('S/ 30', 'CEVICHE', 'S/ 25'), wrong('30% de descuento', '15% DE DESCUENTO'), wrong('Sábado 14 de mayo', 'SÁBADO 21 DE MAYO')], [['S/ 30→S/ 25'], ['30%→15%'], ['14→21']]);
  assert.deepEqual([wrong('S/ 30', 'Ceviche S/ 25', 'Causa S/ 18'), wrong('S/ 30', 'Mesa 12'), wrong('30', '25')], [['S/ 30→null'], ['S/ 30→null'], ['30→null']]);
  // Each one writes these signs in its own way.
  for (const [wanted, read] of [
    ['Horario 9:00–18:00', 'HORARIO 9:00 - 18:00'], ['Promo 2x1', 'PROMO 2×1'], ['1° de Mayo', '1º de Mayo'], ['Nº 5', 'No. 5'], ['120 m²', '120 m2'], ['Tel. 987-654-321', 'Tel. 987 654 321'],
    ['@pasteles_lucia', '@pasteles_lucia'], ['新年快乐', '新 年 快 乐'], ['С Новым годом', 'С НОВЫМ ГОДОМ'],
  ]) assert.deepEqual(wrong(wanted, read), [], `${wanted} | ${read}`);
  for (const [wanted, read, expected] of [
    ['Horario 9:00–18:00', 'HORARIO 9:00-19:00', '18:00→19:00'], ['Promo 2x1', 'PROMO 3x1', '2x1→3x1'], ['@pasteles_lucia', '@pastles_lucia', '@pasteles_lucia→@pastles_lucia'], ['新年快乐', '新年快东', '新年快乐→新年快东'],
  ]) assert.deepEqual(wrong(wanted, read), [expected]);
});

test('an hour, a price and a date are the same however they are written', () => {
  for (const [wanted, ...lines] of [
    ['7 pm', 'HORA: 7:00 PM'], ['7pm', '7:00 p. m.'], ['7:30 pm', '07:30 PM'], ['7.30 p.m.', '7:30PM'], ['9 am - 6 pm', '9:00 AM – 6:00 PM'], ['de 9 a 5', 'DE 9:00 A 5:00'], ['9:00–18:00', '9 - 18'],
    ['17:00', '5:00 PM'], ['5 pm', '17:00 H'], ['A las 8 de la noche', 'A LAS 8:00 PM'], ['Desde las 17 horas', 'DESDE LAS 5 DE LA TARDE'],
    ['S/ 25', 'S/ 25.00'], ['S/25', 's/. 25'], ['25 soles', 'S/ 25.00'], ['$1200', '$ 1,200.00'], ['S/ 1,200.50', 'S/ 1.200,50'], ['5 de marzo', '05 DE MARZO'], ['05/03/2027', '5/3/2027'],
  ]) assert.deepEqual(wrong(wanted, 'GRAN PARRILLADA', ...lines), [], `${wanted} / ${lines.join(' / ')}`);
  for (const [wanted, line, ...expected] of [
    ['7 pm', '7:30 PM', '7→7:30'], ['7 pm', '7 AM', 'pm→AM'], ['S/ 25', 'S/ 28.00', 'S/ 25→S/ 28.00'], ['S/ 25', 'S/ 250', 'S/ 25→S/ 250'], ['S/ 25.50', 'S/ 25', 'S/ 25.50→S/ 25'], ['$1,200', '$ 1,300', '$1,200→$ 1,300'],
    ['17:00', '6:00 PM', '17:00→6:00'], ['S/ 17', 'S/ 5', 'S/ 17→S/ 5'], ['25 soles', '25 SLOES', 'soles→SLOES'], ['Noche de talentos, 14 de mayo', 'DE TALENTOS 14 DE MAYO', 'Noche→null'],
  ]) assert.deepEqual(wrong(wanted, line), expected, `${wanted} / ${line}`);
});

test('a word is the one that is in the place of another only where its text is, or by itself', () => {
  const flyer = ['PARRILLA EL TORO', 'SÁBADO 14 DE FEBRERO', 'ENTRADA: S/ 20'];
  const menu = ['MENÚ DEL DÍA', 'AJÍ DE GALLINA S/ 28', 'CEVICHE S/ 33', 'LOMO SALTADO S/ 32'];
  for (const [wanted, lines, ...expected] of [
    // «Cambia la hora a 7 pm»: neither the «S/» of the price, nor the day.
    ['7 pm', [...flyer, 'HORA: 8:00 PM'], '7→8:00'], ['10 pm', [...flyer, 'HORA: 11:00 PM'], '10→11:00'], ['7 pm', flyer, '7→null'], ['Sábado 21, 7 pm', [...flyer, '8 PM'], '21→14', '7→8'],
    // The price of one dish is not the one of another.
    ['S/ 38', menu, 'S/ 38→null'], ['Ceviche S/ 38', menu, 'S/ 38→S/ 33'], ['S/ 38', menu.slice(1, 2), 'S/ 38→S/ 28'], [['S/ 25', 'S/ 50'], ['GENERAL S/ 35', 'VIP S/ 50'], 'S/ 25→S/ 35'],
    ['Reservas 999 888 777', ['Reservas: 987 654 321', 'S/ 25'], '999 888 777→987 654 321'],
    // The title is not the name of the shop.
    ['Gran parrillada', flyer, 'Gran→null', 'parrillada→null'], ['Gran parrillada', ['GRAN PARILLADA', ...flyer], 'parrillada→PARILLADA'], ['Casa Luna', ['CADA DÍA', 'LUNA'], 'Casa→null'], ['Casa', ['CAZA', ...flyer], 'Casa→CAZA'],
    ['Bienvenidos', ['BIENVENDIOS A LA FERIA'], 'Bienvenidos→BIENVENDIOS'], ['30%', ['HOY 50% DE DESCUENTO', 'S/ 20'], '30%→50%'], ['Desde 1985', ['CAFÉ', 'DESDE 1986'], '1985→1986'],
    ['Mesa 5', ['MESA 6', 'MESA 7'], '5→null'], ['S/ 38', ['AJÍ S/ 28', 'CEVICHE S/ 3_']],
  ]) assert.deepEqual(wrong(wanted, ...lines), expected, `${wanted} / ${lines.join(' / ')}`);
});

test('a number is the one of a text only when it is the same thing: an hour, a day, a price', () => {
  for (const [wanted, lines, ...expected] of [
    // The 7 of the day, and the 20 of the years, are not the ones of the hour and of the price.
    [['Sábado 7 de marzo', '7:00 pm'], ['SÁBADO 7 DE MARZO', '1:00 PM'], '7:00→1:00'], [['Más de 20 años contigo', 'Ceviche S/ 20.00'], ['MÁS DE 20 AÑOS CONTIGO', 'CEVICHE S/ 26.00'], 'S/ 20.00→S/ 26.00'],
    ['S/ 3', ['VIERNES 03 DE MAYO | S/ 5'], 'S/ 3→S/ 5'], [['S/. 51', '55% de descuento'], ['S/. 51', '51%', 'DE DESCUENTO'], '55%→51%'], ['7 pm', ['SÁBADO 7 DE MARZO'], '7→null'],
    // Twelve more is the same hour, not the same day nor as long.
    [['Sábado 20 de febrero', '8:00 pm'], ['SÁBADO 26 DE FEBRERO - 8:00 PM'], '20→26'], ['Atención 24 horas', ['ATENCIÓN 12 HORAS'], '24→12'], ['12:30 am', ['12:30 PM'], 'am→PM'],
    ['8 am - 7 pm', ['8 AM - 8 PM'], '7→8'], ['11 am - 11 pm', ['11 AM - 91 PM'], '11→91'], ['7 am - 7 pm', ['7AM-1PM'], '7→1'], ['6:00 pm', ['A LAS 5 DE LA TARDE'], '6:00→5'],
  ]) assert.deepEqual(wrong(wanted, ...lines), expected, `${wanted} / ${lines.join(' / ')}`);
  for (const [wanted, ...lines] of [
    ['8:00 - 20:00', '8 AM - 8 PM'], ['8 am - 7 pm', '8:00 A.M. A 7:00 P.M.'], ['de 5 a 7 pm', 'DE 17:00 A 19:00'], ['0:30', '12:30 AM'], ['Sábado 14 de marzo, 7 pm', 'SÁBADO', '14', 'MARZO', '7:00', 'P. M.'],
    ['Entrada S/ 20', 'ENTRADA', 'S/', '20'], ['S/ 1200', 'S/ 1 200.00'], ['20 % de descuento', '20', '%', 'DE DESCUENTO'], ['14/03/2027', '14.03.27'],
    ['Pedidos 987654321', 'PEDIDOS: 987-654-321'], ['Pedidos 987 654 321', 'PEDIDOS 2027 987 654 321'], [['Mesa 4', '4 pm'], 'MESA 4', 'PUERTAS: 4:00 PM'],
    ['a las 6 de la tarde', '6:00 PM'], ['Sábado 14, 7 pm', 'SÁBADO 14 A LAS 19:00'],
  ]) assert.deepEqual(wrong(wanted, ...lines), [], `${wanted} / ${lines.join(' / ')}`);
  // A telephone is told whole, whichever its groups are.
  assert.deepEqual(wrong('Pedidos: 987 654 321', 'PEDIDOS: 987-654-327'), ['987 654 321→987-654-327']);
});

test('of two texts that are nearly the same, the one that is right is not taken for the other', () => {
  for (const [wanted, lines, ...expected] of [
    [['Sábado 14 de marzo', 'Sábado 21 de marzo'], ['SÁBADO 14 DE MARZO', 'SÁBADO 24 DE MARZO'], '21→24'], [['Talla S S/ 45', 'Talla M S/ 48'], ['TALLA S S/ 45 - TALLA M S/ 43'], 'S/ 48→S/ 43'],
    [['Ceviche S/ 20', 'Lomo S/ 26'], ['CEVICHE', 'S/ 26', 'LOMO', 'S/ 26'], 'S/ 20→S/ 26'], [['Pollo S/ 14', 'S/ 14'], ['POLLO S/ 14', 'S/ 11'], 'S/ 14→S/ 11'], [['8:30 am', '4:30 am'], ['4:30 AM', '4:30 AM'], '8:30→4:30'],
    [['Calle Lima 12', 'Calle Cusco 15'], ['CALLE LIMA 12', 'CAALE CUSCO 15'], 'Calle→CAALE'], [['Sábado 14 de marzo', '14 de marzo'], ['SÁBADO 14 DE MARZO']],
  ]) assert.deepEqual(wrong(wanted, ...lines), expected, `${wanted} / ${lines.join(' / ')}`);
  const poster = ['TALLER', 'SÁBADO 14 DE MARZO', 'SÁBADO 24 DE MARZO'].map((text) => ({ text }));
  const placed = (text, others) => linesOf(text, poster, others).map((line) => line.text);
  assert.deepEqual(placed('Sábado 21 de marzo', ['Sábado 14 de marzo', 'Sábado 21 de marzo']), ['SÁBADO 24 DE MARZO']);
  assert.deepEqual(placed('Sábado 14 de marzo', ['Sábado 14 de marzo', 'Sábado 21 de marzo']), ['SÁBADO 14 DE MARZO']);
});

test('the title is not right because of a handle with the same letters', () => {
  for (const [wanted, lines, ...expected] of [
    ['Bodega Yolita', ['BODEGA YOLTA', '@bodegayolita'], 'Yolita→YOLTA'], ['Mistura', ['FERIA MISTRUA 2027', '#Mistura'], 'Mistura→MISTRUA'],
    [['Bodega Yolita', '@bodegayolita'], ['BODEGA YOLITA', '@bodegayolta'], '@bodegayolita→@bodegayolta'],
    // Nothing else is where it had to be: whoever wrote it down left the sign out.
    ['bodegayolita', ['SÍGUENOS: @bodegayolita']], ['Black Friday', ['#BLACKFRIDAY']], [['Bodega Yolita', 'Síguenos en @bodegayolita'], ['BODEGA YOLITA', 'SÍGUENOS EN @BODEGAYOLITA']],
  ]) assert.deepEqual(wrong(wanted, ...lines), expected, `${wanted} / ${lines.join(' / ')}`);
});

test('a short word badly written is told from another one', () => {
  for (const [wanted, line, ...expected] of [
    ['Luis', 'BODEGA LIUS', 'Luis→LIUS'], ['Ana', 'FELIZ DÍA ANNA', 'Ana→ANNA'], ['Casa', 'CADA DÍA MEJOR', 'Casa→null'], ['Café Aurora', 'COFE AURORA', 'Café→COFE'],
  ]) assert.deepEqual(wrong(wanted, line), expected, `${wanted} / ${line}`);
});

test('what is only lettering is right: capitals without their accents, lines, spaces, signs, an o that is a zero', () => {
  for (const [wanted, ...lines] of [
    ['Mistura 2027', 'MISTURA', '2027'],
    ['Panadería Doña Rosa', 'PANADERIA DOÑA ROSA'],
    ['Café Aurora', '“Café', 'Aurora”'],
    ['S/ 25.00', 's/25.00'],
    ['Logo 100', 'L0G0 1OO'],
    ['Feliz Solo 1 día', 'FeIiz S0LO l día'],
    ['ILUMINA', 'lLUMlNA'],
    ['¡No te lo pierdas!', 'NO TE LO PIERDAS'],
    ['Black Friday', 'BLACKFRIDAY'],
    ['pan y vino', 'pan vino'], // «y» is lost in a copy more often than in a picture
    // «QUE» is «qué» and «que», in one text or in two.
    ['¿Qué esperas? Que no te lo cuenten', '¿QUE ESPERAS? QUE NO TE LO CUENTEN'],
    [['Aquí está', 'Esta semana'], 'AQUI ESTA', 'ESTA SEMANA'],
    [['Té helado', 'Te esperamos'], 'TE HELADO', 'TE ESPERAMOS'],
  ]) assert.deepEqual(wrong(wanted, ...lines), [], `${wanted} / ${lines.join(' / ')}`);
  // In small letters it is another word, and an ñ is always another letter.
  assert.deepEqual(wrong(['Té helado', 'Te esperamos'], 'Te helado', 'Te esperamos'), ['Té→Te']);
  assert.deepEqual(wrong('Feliz año nuevo', 'FELIZ ANO NUEVO'), ['año→ANO']);
});

test('a letter that nobody could tell is not a mistake', () => {
  assert.deepEqual(wrong('Mistura', 'Mist_ra'), []);
  assert.deepEqual(wrong('Mistura', 'Mistrua'), ['Mistura→Mistrua']);
});

test('the words of another text of the picture are not taken for a misspelled one', () => {
  assert.deepEqual(wrong(['Casa', 'Caza'], 'Casa', 'Caza'), []);
  assert.deepEqual(wrong(['Casa', 'Caza'], 'Casa'), ['Caza→null']);
  const box = { x: 1, y: 2, width: 3, height: 4 };
  assert.deepEqual(wrongWords('Pan dulce', [{ text: 'PAN DULSE', box }, { text: 'VINO TINTO' }], ['Vino tinto']), [{ word: 'dulce', read: 'DULSE', box }]);
});

test('the lines where a text is written are found also when it is misspelled', () => {
  const copied = ['MISTRUA', 'del 5 al 12', '2027'].map((text) => ({ text }));
  assert.deepEqual(linesOf('Mistura 2027', copied).map(({ text }) => text), ['MISTRUA', '2027']);
  assert.deepEqual(linesOf('Panadería', copied), []);

  // Every poster has a «de». With the lines of others, the place of a title was half of the poster: too large to be read close up or put right.
  const poster = ['FERIA GASTRONÓMICA', 'DE AREQUIPA', 'DEL 5 AL 8 DE AGOSTO', 'PLAZA DE ARMAS', 'ENTRADA DE 9 A 5', 'SÍ'].map((text) => ({ text }));
  const placed = (text) => linesOf(text, poster).map((line) => line.text);
  assert.deepEqual(placed('Feria Gastronómica de Arequipa'), ['FERIA GASTRONÓMICA', 'DE AREQUIPA']);
  for (const text of ['Plaza de Armas', 'Del 5 al 8 de agosto', 'Entrada de 9 a 5', 'Sí']) assert.deepEqual(placed(text), [text.toUpperCase()]);
  assert.deepEqual([mistakes('mistura', 'mistrua'), mistakes('', 'ab'), spelled('Año')], [1, 2, 'A-ñ-o']);
  assert.deepEqual(wordsOf('  «Año» — nuevo… ').map(({ word }) => word), ['año', 'nuevo']);
});
