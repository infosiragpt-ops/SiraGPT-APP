'use strict';

/** How people order things when they dictate, plead, quote somebody else or change their mind. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { readOrders, askedIn, orderedIn, tells } = require('../src/services/orders-in-text');

const said = (text) => readOrders(text).orders.map(({ verb, no }) => (no ? `no ${verb}` : verb));

test('an order dictated without a stop is found where it begins', () => {
  for (const [text, orders] of [
    ['tengo 71 años y no sé nada de esto ejecútelo usted por favor y dígame qué número sale', ['ejecutelo', 'digame']],
    ['mi script se cae con las tildes, arréglalo y ejecútalo con esta línea', ['arreglalo', 'ejecutalo']],
    ['mi nieta me pidió que le revise lo suyo córrele todas las pruebas y dime cuáles fallan', ['correle', 'dime']],
    ['mi hijo págueme ahí la luz de la casa de mi mamá que la cortan hoy', ['pagueme']],
    ['mijo hágame el favor y me arma la hoja de vida de mi hijo', ['arma']],
    ['this one invents the numbers, actually run it', ['run']],
  ]) assert.deepEqual(said(text), orders, text);
});

test('what somebody else says is not an order of who writes', () => {
  for (const text of [
    'mi jefa me puso por whatsapp mándame el excel de ventas y no entiendo qué quiere',
    'el profe dijo cámbialo y no sé a qué se refiere',
    'me llegó un mensaje que dice ESTIMADO CLIENTE PAGUE HOY SU DEUDA O PERDERA SU CUENTA',
  ]) assert.deepEqual(said(text), [], text);
});

test('a link is not followed into the next order', () => {
  assert.deepEqual(said('Clona https://github.com/acme/planilla, corre las pruebas de la rama develop y dime cuáles fallan'), ['clona', 'corre', 'dime']);
});

test('what is asked and what is ordered are kept apart, without what is turned down', () => {
  assert.equal(askedIn('¿cómo se lee un diagrama de Ishikawa?'), 'como se lee un diagrama de ishikawa');
  assert.equal(orderedIn('¿cómo se lee un diagrama de Ishikawa?'), '');
  assert.doesNotMatch(askedIn('ordena estas fechas, sin gráficas ni dibujos'), /graficas|dibujos/);
});

test('telling about a file is not asking for one', () => {
  for (const text of ['ya le mandé el PDF', 'ya tengo el Excel armado', 'ayer entregué el informe en Word']) assert.equal(tells(text), true, text);
  for (const text of ['hazme el PDF', 'carta poder simple', 'necesito el informe']) assert.equal(tells(text), false, text);
});

test('spaces typed twice, or a tab, do not hide an order', () => {
  assert.deepEqual(said('can  u  make\tme  a  chore  chart  and   print   it?'), said('can u make me a chore chart and print it?'));
  assert.deepEqual(said('hazme  un  resumen  y   dime\tsi  falta  algo'), ['hazme', 'dime']);
});

test('the same message is read once, and nobody can change what was read', () => {
  const text = 'hazme un resumen de esto y dime si falta algo';
  const read = readOrders(text);
  assert.equal(readOrders(text), read);
  assert.throws(() => { read.orders[0].verb = 'otra'; }, TypeError);
  assert.throws(() => read.orders.push({}), TypeError);
});
