'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { chatTitleAfter } = require('../src/services/chat-title');

test('a chat that opened with a greeting takes the name of the first real request', () => {
  for (const greeting of ['Hola', 'Hola, ¿cómo estás?', 'Buenos días SiraGPT', 'hello', 'Ok, gracias', 'New Chat', 'Nuevo chat']) {
    assert.equal(chatTitleAfter(greeting, 'quiero unas zapatillas negras'), 'Quiero unas zapatillas negras', greeting);
  }
  assert.equal(chatTitleAfter('Hola', 'buenas tardes'), 'Hola', 'another greeting names nothing');
  assert.equal(chatTitleAfter('Hola', 'transcribe por favor', [{ name: 'Clase 3.mp3' }]), 'Transcribir · Clase 3');
});

test('a chat with its own name keeps it', () => {
  for (const title of ['Zapatillas', 'Hola mundo en Python', 'Buenas prácticas de cocina', 'Noche buena', 'Buenos días equipo de ventas']) {
    assert.equal(chatTitleAfter(title, 'hazme un logo'), title);
  }
});
