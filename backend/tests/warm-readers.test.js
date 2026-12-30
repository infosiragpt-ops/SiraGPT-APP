'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readerSteps } = require('../src/services/media/warm-readers');
const { readFormat, readNewFormat, readFormats, READER } = require('../src/services/media/picture-format');

test('preparing what reads a message changes nothing that it reads', () => {
  const read = () => JSON.stringify([
    readFormats('un flyer y una historia para mi bar, 2x1 en cervezas', readFormat), readFormats('ponle mi logo y hazla vertical', readNewFormat), readFormats('una foto de mi gato', readFormat),
  ]);
  const before = read();
  for (const step of readerSteps()) step();
  assert.equal(read(), before);
  // A pattern that goes over a text again and again starts each time at its beginning.
  assert.ok(READER.COSTLY.every((re) => re instanceof RegExp && re.lastIndex === 0));
});
