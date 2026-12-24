'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { applyEdits, MAX_EDITS } = require('../src/services/codex/project-edits');

const same = 'precio: 9';
const original = '\ufeffTienda 🛒\r\n  precio: 9\r\n  precio: 9\r\n  España\r\n';
const change = { oldText: same, newText: 'precio: 10' };
const replace = (edits, text = original) => applyEdits(text, edits);

test('exact targeted edits preserve duplicate rows, BOM, CRLF, accents and literal replacement syntax', () => {
  assert.equal(replace([change]).code, 'target_ambiguous');
  assert.equal(replace([{ ...change, offset: 2, column: 1 }]).code, 'target_missing');
  const r = replace([
    { oldText: 'España', newText: '$& $1 café 🦅' },
    { ...change, offset: 2, column: 2 },
    { oldText: 'Tienda 🛒', newText: 'Tienda de España' },
  ]);
  assert.deepEqual(r, { ok: true, content: '\ufeffTienda de España\r\n  precio: 9\r\n  precio: 10\r\n  $& $1 café 🦅\r\n' });
  assert.equal(replace([{ ...change, offset: 1 }]).content, original.replace(same, change.newText));
});

test('column is a UTF-16 position on the requested line and overlapping repeats require a position', () => {
  const token = { oldText: 'aa', newText: 'b' };
  assert.equal(replace([token], 'aaa').code, 'target_ambiguous');
  assert.equal(replace([{ ...token, offset: 0 }], '🐈aaa').code, 'target_ambiguous');
  assert.equal(replace([{ ...token, offset: 0, column: 3 }], '🐈aaa').content, '🐈ab');
  assert.equal(replace([{ ...token, offset: 0, column: 1 }], '🐈aaa').code, 'target_missing');
  for (const position of [{ offset: -1 }, { column: 1 }, { offset: 0, column: 6 }, { offset: 1 }, { offset: 0.1 }]) {
    assert.equal(replace([{ ...token, ...position }], '🐈aaa').code, 'invalid_range');
  }
});

test('an invalid edit cancels the full batch, including overlapping and no-op changes', () => {
  const first = { oldText: 'Tienda', newText: 'Texto nuevo' };
  for (const second of [change, { oldText: 'Texto nuevo', newText: 'No' }, { oldText: 'nda', newText: 'XX' },
    { ...first, all: true }, { ...first, newText: '\0' }, { ...first, newText: '\udfff' },
    { ...first, oldText: '' }, { ...first, newText: 'Tienda' }, null]) {
    const result = replace([first, second]);
    assert.equal(result.ok, false);
    assert.equal(Object.hasOwn(result, 'content'), false);
  }
  assert.equal(replace([first, first]).code, 'edits_overlap');
  assert.equal(replace([], '').ok, false);
  assert.equal(replace(Array(MAX_EDITS + 1).fill(first)).code, 'invalid_edits');
  const large = 'a' + '界'.repeat(170666);
  assert.equal(replace([{ oldText: 'a', newText: 'bbb' }], large).code, 'content_too_large');
  assert.equal(replace([{ oldText: 'a', newText: 'bb' }], large).content.length, large.length + 1);
  assert.equal(replace([{ oldText: 'a', newText: 'ab' }, { oldText: 'b', newText: '' }], 'ab').ok, false);
  assert.equal(replace([{ oldText: 'a', newText: '' }, { oldText: 'b', newText: 'x' }], 'ab').content, 'x');
});
