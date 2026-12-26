'use strict';

// The real /api/ai/generate: what goes to the search engines says by itself
// what the message takes from its chat, and what works on the last answer is
// not searched. Only the model, the database and the engines are fixtures.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { generateHttpApp, turn, parseStream } = require('./helpers/generate-http-app');
const { searchInChat, articlesInChat, readReply, leans, publicPart } = require('../src/services/web/search-in-chat');

let h;
let engines;
let asked; // questions put to the picked model about a search
let says; // what it answers
let searched; // what the search engines received
let sent = 0;

before(async () => {
  h = await generateHttpApp(() => {}, { completion: async ({ messages, model }) => {
    const [system, user] = messages;
    const reading = /^You write the web search|the academic indexes/.test(String(system.content));
    if (reading) asked.push({ system: system.content, user: user.content, model });
    return { choices: [{ message: { content: reading ? says : 'Respuesta.' }, finish_reason: 'stop' }] };
  } });
  h.control.reply = async ({ send }) => { send('Respuesta.'); return 'Respuesta.'; };
  engines = require('../src/services/agents/web-search');
  engines.setProviders([{ id: 'fixture', async search(query) {
    searched.push(query);
    return [{ title: `Sobre ${query}`, url: 'https://clima.example.org/lima', snippet: `Dato de ${query}.` }];
  } }]);
});
after(async () => { engines.resetProviders(); engines.clearCache(); await h.close(); });
beforeEach(() => { asked = []; searched = []; says = null; h.db.rows.length = 0; engines.clearCache(); });

const WEATHER = ['¿qué clima hace hoy en Madrid?', 'En Madrid hay 31 grados y cielo despejado.'];
function talked(...pairs) {
  const add = (role, content) => h.db.rows.push({ id: `row-${h.db.rows.length}`, chatId: 'chat-1', role, content, files: null, metadata: {},
    timestamp: new Date(Date.now() - 600_000 + h.db.rows.length * 1000) });
  for (const [said, answer] of pairs) { add('USER', said); add('ASSISTANT', answer); }
}
async function say(prompt, fields = {}) {
  const { frames } = parseStream(await (await h.generate(turn(`search-${sent += 1}`, { prompt, ...fields }))).text());
  return {
    label: frames.map(({ label }) => label).find((label) => /^Buscando en la web/.test(label)),
    source: frames.find(({ type }) => type === 'web_sources'),
  };
}

test('«¿y en Lima?» is searched as «clima en Lima hoy», which is what the person sees', async () => {
  talked(['hola', '¡Hola!'], WEATHER);
  says = 'SEARCH: clima en Lima hoy';
  const { label, source } = await say('¿y en Lima?');
  assert.deepEqual(searched, ['clima en Lima hoy']);
  assert.equal(label, 'Buscando en la web · “clima en Lima hoy”');
  assert.equal(source.query, 'clima en Lima hoy');
  const [{ user, system, model }] = asked;
  assert.equal(model, 'deepseek-v4-flash');
  assert.match(user, /Person: ¿qué clima hace hoy en Madrid\?\nAssistant: En Madrid hay 31 grados[\s\S]*<message>\n¿y en Lima\?\n<\/message>$/);
  assert.match(system, /The person turned the web search on/);
  assert.equal(asked.length, 1);
  assert.match(h.generations.at(-1).context, /Dato de clima en Lima hoy/);
});

test('thanks, and work on the last answer, are not searched with the web tool on', async () => {
  // The same when the model does not say: «más corto» is about the answer.
  for (const [reply, prompts] of [['NONE', ['muchas gracias, quedó clarísimo', 'hazlo más corto', 'tradúcelo al inglés']],
    [null, ['hazlo más corto', 'tradúcelo al inglés', 'no entendí, explícamelo mejor']]]) {
    for (const prompt of prompts) {
      h.db.rows.length = 0;
      talked(WEATHER);
      says = reply;
      require('../src/services/ai/short-answer')._resting.clear();
      const { label, source } = await say(prompt);
      assert.deepEqual([searched, label, source], [[], undefined, undefined], prompt);
    }
  }
  assert.equal(asked.length, 6);
});

test('something new for the last answer is searched, and so is an order to search', async () => {
  talked(WEATHER);
  says = 'SEARCH: temperatura en Madrid hoy';
  await say('agrega a tu respuesta la temperatura de hoy');
  says = 'NONE';
  await say('busca en internet el clima de Lima');
  assert.deepEqual(searched, ['temperatura en Madrid hoy', 'busca en internet el clima de Lima']);
});

test('without the tool, only what has to be recent is read and searched', async () => {
  talked(WEATHER);
  says = 'SEARCH: pronóstico del clima en Madrid mañana';
  await say('¿y mañana?', { webSearchMode: 'auto' });
  assert.deepEqual(searched, ['pronóstico del clima en Madrid mañana']);
  assert.match(asked[0].system, /«hazlo para mañana» is NONE/);
  await say('¿qué es la fotosíntesis?', { webSearchMode: 'auto' });
  assert.deepEqual([searched.length, asked.length], [1, 1]);
});

test('the first message, and one written for a search engine, go as they are', async () => {
  await say('noticias de Perú');
  talked(WEATHER);
  const { source } = await say('pronóstico site:clima.example.org');
  assert.equal(source.query, 'pronóstico site:clima.example.org');
  assert.deepEqual([searched, asked.length], [['noticias de Perú', 'pronóstico'], 0]); // the site is their own setting
});

test('without its answer, what leans on the last question goes together with it', async () => {
  for (const reply of [null, 'No sé.']) {
    says = reply;
    for (const [prompt, expected] of [['¿y en Lima?', '¿qué clima hace hoy en Madrid? ¿y en Lima?'], ['¿cuánto cuesta el iPhone 17?', '¿cuánto cuesta el iPhone 17?']]) {
      h.db.rows.length = 0;
      searched = [];
      talked(WEATHER);
      engines.clearCache();
      require('../src/services/ai/short-answer')._resting.clear();
      await say(prompt);
      assert.deepEqual(searched, [expected]);
    }
  }
});

test('private data of the conversation never goes out in a search', async () => {
  const chat = (said) => ({ message: { findMany: async () => [['ASSISTANT', 'Listo.'], ['USER', said]].map(([role, content], index) => ({ id: `p${index}`, role, content, files: null, metadata: {} })) } });
  const read = (said, prompt, reply = null) => searchInChat({ prisma: chat(said), userId: 'owner', chatId: 'chat-1', prompt, always: true, ask: async () => reply });
  const mine = 'soy maria.lopez@empresa.com, 987654321, ¿qué clima hace en Madrid?';
  // Whoever wrote the search: the last question, or the model.
  for (const { query } of [await read(mine, '¿y en Lima?'), await read(mine, '¿y en Lima?', 'SEARCH: clima en Lima para maria.lopez@empresa.com 987654321')]) {
    assert.match(query, /clima/);
    assert.doesNotMatch(query, /maria|empresa|\d{4}/);
  }
  const { search } = await articlesInChat({ prisma: chat(mine), userId: 'owner', chatId: 'chat-1', prompt: '10 artículos sobre eso', ask: async () => 'SEARCH: 10 artículos sobre clima, DNI 45678912' });
  assert.equal(search, '10 artículos sobre clima, DNI');
  // What was an order, and no question, does not go out at all.
  assert.deepEqual(await read('escríbele a mi paciente Juan Pérez que tiene diabetes', '¿y mañana?'), { query: '¿y mañana?', readBy: 'words' });
  // What the message itself asks to look up does, and so do years, dates and amounts.
  assert.equal((await read(mine, 'busca quién es dueño de ventas@tienda.com', 'SEARCH: dueño de ventas@tienda.com')).query, 'dueño de ventas@tienda.com');
  for (const said of ['inflación Perú 2020-2025', 'partido del 12-12-2026', 'casas de 1.500.000 soles', 'iPhone 17 Pro Max 256', 'Ley 27815 2002', 'quién cita 10.1016/j.jbusres.2020.01.001', 'mundial sub 20 2026 2027',
    'parche CVE-2024-3094', 'ISO/IEC 27001:2022', 'ISBN 978-3-16-148410-0', 'PMID 38123456', 'arXiv 2405.15793', 'Windows 10.0.19045.3803', 'Chrome 120.0.6099.109', 'DS 009-2005-TR']) assert.equal(publicPart(said, ''), said);
  for (const said of ['mi clave es Rosa2026', 'llama al +51 987 654 321', 'su celular 987 654 321', 'casa 5678-2034', 'fijo 44 55 66 77', 'DNI-45678912', 'tel.987654321', 'en 987654321', 'mi ip 45.0.12.9', 'cuenta 19123456789012', 'entra con ejemplo-a1b2c3d4e5f6g7h8']) assert.doesNotMatch(publicPart(said, ''), /\d/, said);
  // «ese correo» is asked to be looked up; the telephone that came with it is not.
  assert.equal(publicPart('dueño de ana@tienda.com 987654321', 'busca en internet de quién es ese correo'), 'dueño de ana@tienda.com');
  assert.equal(publicPart('de dónde es 987654321, ana@tienda.com', '¿de dónde es ese número?'), 'de dónde es 987654321,');
  // Nothing is left to search: what the person wrote goes.
  assert.equal((await read(mine, 'busca en internet a ver qué sale', 'SEARCH: maria.lopez@empresa.com')).query, 'busca en internet a ver qué sale');
});

test('an answer made again is read with what came before its question', async () => {
  const rows = [['ASSISTANT', 'En Lima hay 19 grados.'], ['USER', '¿y en Lima?'], ['ASSISTANT', WEATHER[1]], ['USER', WEATHER[0]]].map(([role, content], index) => ({ id: `r${index}`, role, content, files: null, metadata: {} }));
  const questions = [];
  const read = await searchInChat({ prisma: { message: { findMany: async () => rows } }, userId: 'owner', chatId: 'chat-1', prompt: '¿y en Lima?', again: true, timeZone: 'nowhere',
    ask: async ({ user }) => { questions.push(user); return 'SEARCH: clima en Lima hoy'; } });
  assert.deepEqual(read, { query: 'clima en Lima hoy', readBy: 'model' });
  assert.doesNotMatch(questions[0], /19 grados/);
  // A chat that cannot be read is no reason to lose the search.
  const broken = { message: { findMany: async () => { throw new Error('down'); } } };
  assert.deepEqual(await searchInChat({ prisma: broken, userId: 'owner', chatId: 'chat-1', prompt: 'clima en Lima' }), { query: 'clima en Lima', readBy: 'words' });
});

test('a message that speaks of articles is read before anything is searched in the academic indexes', async () => {
  const read = async (prompt, fields = {}) => (await h.api('/api/ai/intent/articles', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt, provider: 'DeepSeek', model: 'deepseek-v4-flash', chatId: 'chat-1', ...fields }) })).json();
  talked(['¿qué es la gestión administrativa?', 'Es planificar, organizar, dirigir y controlar.']);
  says = 'SEARCH: 10 artículos científicos sobre gestión administrativa en scielo desde 2022';
  assert.deepEqual(await read('busca 10 artículos científicos sobre eso en scielo desde 2022'), { search: '10 artículos científicos sobre gestión administrativa en scielo desde 2022' });
  assert.match(asked[0].user, /Person: ¿qué es la gestión administrativa\?\nAssistant: Es planificar/);
  says = 'MORE: 5 artículos sobre gestión administrativa';
  assert.deepEqual(await read('necesito 5 artículos más'), { search: '5 artículos sobre gestión administrativa', others: true });
  says = 'NONE';
  assert.deepEqual(await read('dame los artículos en formato APA'), { search: '' });
  // It did not say, or the chat is of somebody else: the page decides without the chat.
  says = 'No sé.';
  assert.deepEqual(await read('quiero hacer una tesis'), { search: null });
  says = 'NONE';
  await read('busca artículos sobre eso', { chatId: 'chat-of-another' });
  assert.doesNotMatch(asked.at(-1).user, /planificar/);
  assert.equal((await h.api('/api/ai/intent/articles', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 400);
});

test('what the model says is taken only when it says one of its words', () => {
  assert.deepEqual(readReply('**SEARCH:** «clima en Lima hoy»'), { search: 'clima en Lima hoy' });
  assert.deepEqual(readReply('<think>SEARCH: x</think>\nSEARCH: precio del Galaxy S26\nPorque…'), { search: 'precio del Galaxy S26' });
  assert.deepEqual(readReply('MORE: 5 artículos sobre clima laboral'), { search: '5 artículos sobre clima laboral', others: true });
  assert.deepEqual(readReply('NONE: gracias'), { search: '' });
  assert.equal(readReply(`SEARCH: ${'a'.repeat(900)}`).search.length, 200);
  for (const reply of [null, '', 'SEARCH:', 'No hace falta', 'SEARCHED x']) assert.equal(readReply(reply), null);
  for (const prompt of ['¿y en Lima?', '¿y mañana?', '¿cuál es su población?', '¿cuánto cuesta ese?']) assert.ok(leans(prompt), prompt);
  for (const prompt of ['¿cuánto cuesta el iPhone 17?', 'noticias de esta semana', 'recetas con yogur']) assert.ok(!leans(prompt), prompt);
});
