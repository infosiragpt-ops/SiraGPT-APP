'use strict';

/** Code pasted without fences is what a message is about, never what it says. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { splitPastedCode } = require('../src/services/pasted-code');
const { readOrders } = require('../src/services/orders-in-text');
const { messages } = require('./fixtures/messages-by-destination.json');

const verbs = (text) => readOrders(text).orders.map(({ verb, no }) => (no ? `no ${verb}` : verb));

test('each language is told by its lines, and the words around it stay', () => {
  for (const [name, code] of Object.entries({
    python: 'def igv(monto):\n    return round(monto * 0.18, 2)\n\nassert igv(100) == 18',
    'python, one line': 'print(round(sum(ventas) / len(ventas), 2))',
    'an import': 'from itertools import product\nE24 = [10, 11, 12]\nprint(min(product(E24, E24)))',
    javascript: 'const total = precios.reduce((a, b) => a + b, 0);\nconsole.log(total);',
    arduino: 'int h = analogRead(A0);\nif (h < 30) digitalWrite(7, HIGH);\nelse digitalWrite(7, LOW);\ndelay(50);',
    sql: 'SELECT nombre, saldo FROM clientes WHERE saldo > 0\nORDER BY saldo DESC;',
    html: '<button class="wa">Escríbenos</button>',
    liquid: '{% if cart.total_price < 3500000 %}\n  <p>Te falta poco</p>\n{% endif %}',
  })) {
    const { code: found, rest } = splitPastedCode(`Mira esto que me mandaron:\n\n${code}\n\n¿qué hace?`);
    assert.equal(found, code, name);
    assert.equal(rest, 'Mira esto que me mandaron:\n\n «» \n\n¿qué hace?', name);
  }
});

test('what is not code stays whole', () => {
  for (const text of [
    'Compra:\n- pan\n- leche\n- huevos\ny dime cuánto suma',
    'For example:\nreturn the book to the library\nand bring the receipt',
    'Datos:\nx = 3\ny devuelve el área',
    'Nombre: Ana\nEdad: 34\nCurso: 3ro B',
    'import de café desde Perú\n¿qué aranceles paga?',
    '1. Pide acceso a la VPN\n2. Nunca subas la clave\n3. Avisa a tu jefa',
    'una sola línea con print("hola") adentro',
  ]) assert.deepEqual(splitPastedCode(text), { code: '', rest: text });
});

test('its lines order nothing', () => {
  assert.deepEqual(verbs('Run these and tell me which ones fail and why:\n\ndef rpm(vc, d):\n    return int(1000 * vc / (3.14 * d))\n\ndef test_drill(): assert rpm(25, 10) == 796'), ['run', 'tell']);
  assert.deepEqual(verbs('Ejecuta esto y pégame la salida tal cual:\n\nfrom itertools import product\nprint(min(product([1], [2])))'), ['ejecuta', 'pegame']);
});

test('in 493 messages it is found in the ones that bring it', () => {
  const brings = messages.filter(({ text }) => splitPastedCode(text).code);
  const looks = messages.filter(({ text }) => /^\s*(?:def|import|from \w+ import|for \w+ in|print\(|int \w+ =|const |\{%|<p)/m.test(text));
  assert.ok(brings.length >= 20);
  assert.deepEqual(looks.filter((message) => !brings.includes(message)).map(({ text }) => text.slice(0, 120)), []);
});
