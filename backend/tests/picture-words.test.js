'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { wrongWords, wordsOf, linesOf, mistakes, spelled } = require('../src/services/media/picture-words');

/** «Mistura→MISTRUA»: what was wanted and what was read, for each word that is not right. */
const wrong = (wanted, ...lines) => wrongWords([].concat(wanted), lines.map((text) => ({ text, box: null })))
  .flatMap((one) => one.wrong.map(({ word, read }) => `${word}→${read}`));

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
  assert.deepEqual([wrong('S/ 30', 'CEVICHE', 'S/ 25'), wrong('30% de descuento', '15% DE DESCUENTO'), wrong('Sábado 14 de mayo', 'SÁBADO 21 DE MAYO')], [['30→25'], ['30%→15%'], ['14→21']]);
  assert.deepEqual([wrong('S/ 30', 'Ceviche S/ 25', 'Causa S/ 18'), wrong('S/ 30', 'Mesa 12'), wrong('30', '25')], [['30→null'], ['30→null'], ['30→null']]);
  // Each one writes these signs in its own way.
  for (const [wanted, read] of [
    ['Horario 9:00–18:00', 'HORARIO 9:00 - 18:00'], ['Promo 2x1', 'PROMO 2×1'], ['1° de Mayo', '1º de Mayo'], ['Nº 5', 'No. 5'], ['120 m²', '120 m2'], ['Tel. 987-654-321', 'Tel. 987 654 321'],
    ['@pasteles_lucia', '@pasteles_lucia'], ['新年快乐', '新 年 快 乐'], ['С Новым годом', 'С НОВЫМ ГОДОМ'],
  ]) assert.deepEqual(wrong(wanted, read), [], `${wanted} | ${read}`);
  for (const [wanted, read, expected] of [
    ['Horario 9:00–18:00', 'HORARIO 9:00-19:00', '9:00–18:00→9:00-19:00'], ['Promo 2x1', 'PROMO 3x1', '2x1→3x1'], ['@pasteles_lucia', '@pastles_lucia', '@pasteles_lucia→@pastles_lucia'], ['新年快乐', '新年快东', '新年快乐→新年快东'],
  ]) assert.deepEqual(wrong(wanted, read), [expected]);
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
  ]) assert.deepEqual(wrong(wanted, ...lines), [], `${wanted} / ${lines.join(' / ')}`);
});

test('a letter that nobody could tell is not a mistake', () => {
  assert.deepEqual(wrong('Mistura', 'Mist_ra'), []);
  assert.deepEqual(wrong('Mistura', 'Mistrua'), ['Mistura→Mistrua']);
});

test('the words of another text of the picture are not taken for a misspelled one', () => {
  assert.deepEqual(wrong(['Casa', 'Caza'], 'Casa', 'Caza'), []);
  assert.deepEqual(wrong(['Casa', 'Caza'], 'Casa'), ['Caza→null']);
  const [first, second] = wrongWords(['Pan dulce', 'Vino tinto'], [{ text: 'PAN DULSE', box: { x: 1, y: 2, width: 3, height: 4 } }, { text: 'VINO TINTO', box: null }]);
  assert.deepEqual([first.text, first.wrong[0].box, second], ['Pan dulce', { x: 1, y: 2, width: 3, height: 4 }, undefined]);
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
