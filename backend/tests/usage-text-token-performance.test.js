'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const tiktoken = require('tiktoken');

// Isolate each encoder cache and never initialize a database connection.
function service(tokenizer) {
  const db = require.resolve('../src/config/database');
  const path = require.resolve('../src/services/usage-service');
  const tokens = require.resolve('tiktoken');
  const previous = [db, path, tokens].map(id => [id, require.cache[id]]);
  try {
    require.cache[db] = { id: db, filename: db, loaded: true, exports: {} };
    require.cache[tokens] = { id: tokens, filename: tokens, loaded: true, exports: tokenizer };
    delete require.cache[path];
    return require(path);
  } finally {
    for (const [id, entry] of previous) {
      if (entry) require.cache[id] = entry;
      else delete require.cache[id];
    }
  }
}

test('real counts match a fresh tokenizer across aliases, vocabularies and Unicode', () => {
  const usage = service(tiktoken);
  const texts = ['', '¡Hola!', '2026 • Año de prueba', '🦜 你好', 'a b\n'.repeat(180)];
  for (const [model, resolved] of [
    ['deepseek-v4-flash', 'gpt-4'], ['vendor/fiction', 'gpt-4'], ['gpt-4o', 'gpt-4'],
    [undefined, 'gpt-3.5-turbo'], ['text-davinci-003', 'text-davinci-003'], ['gpt2', 'gpt2'],
  ]) {
    const fresh = tiktoken.encoding_for_model(resolved);
    try {
      for (const text of texts) {
        assert.equal(usage.calculateTextTokens(text, model), fresh.encode(text).length, model);
      }
    } finally {
      fresh.free();
    }
  }
  const text = 'Año 🦜 abcde';
  assert.equal(usage.calculateTextTokens(text, 'future-unknown-9876'), Math.ceil(text.length / 4));
});

test('the direct chat path initializes one real encoder, still encoding each message', () => {
  let opens = 0;
  let encodes = 0;
  const usage = service({
    ...tiktoken,
    encoding_for_model(model) {
      opens++;
      const enc = tiktoken.encoding_for_model(model);
      return {
        encode(text) { encodes++; return enc.encode(text); },
        free() { enc.free(); },
      };
    },
  });
  for (let i = 0; i < 24; i++) {
    const model = [undefined, 'gpt-4', 'vendor/fiction', 'deepseek-v4-flash'][i % 4];
    assert.equal(usage.calculateTextTokens('¡Hola!', model), 3);
  }
  assert.equal(encodes, 24);
  assert.equal(opens, 1);
});

test('distinct model names cannot grow the cache beyond two live vocabularies', () => {
  let live = 0;
  let peak = 0;
  let freed = 0;
  let invalid = 0;
  const usage = service({
    get_encoding_name_for_model: model => model,
    encoding_for_model(model) {
      peak = Math.max(peak, ++live);
      let closed = false;
      return {
        encode() {
          if (closed) invalid++;
          return { length: Number(model.slice(6)) + 1 };
        },
        free() {
          if (closed) invalid++;
          closed = true;
          live--;
          freed++;
        },
      };
    },
  });
  for (let i = 0; i < 100; i++) {
    assert.equal(usage.calculateTextTokens('abc', 'model-' + i), i + 1);
  }
  assert.ok(peak <= 2);
  assert.equal(live, 2);
  assert.equal(freed, 98);
  assert.equal(invalid, 0);
});

test('construction and encoding failures fall back, free once and never reuse a failed encoder', () => {
  let opens = 0;
  let calls = 0;
  let frees = 0;
  const usage = service({
    get_encoding_name_for_model: () => 'test',
    encoding_for_model() {
      if (++opens === 1) throw new Error('synthetic construction error');
      return {
        encode() {
          if (++calls === 2) throw new Error('synthetic encoding error');
          return { length: 17 };
        },
        free() {
          frees++;
          throw new Error('synthetic cleanup error');
        },
      };
    },
  });
  const count = () => usage.calculateTextTokens('123456789');
  assert.deepEqual([count(), count(), count(), count()], [3, 17, 3, 17]);
  assert.equal(opens, 3);
  assert.equal(frees, 1);
});
