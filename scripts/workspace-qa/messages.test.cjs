'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parse, TYPE } = require('@formatjs/icu-messageformat-parser');

function parameters(nodes, names = new Set()) {
  for (const node of nodes) {
    if (node.type !== TYPE.literal && node.type !== TYPE.pound) names.add(node.value);
    if (node.children) parameters(node.children, names);
    for (const option of Object.values(node.options || {})) parameters(option.value, names);
  }
  return [...names].sort();
}

function readMessages(raw) {
  const result = new Map();
  function walk(value, path) {
    if (typeof value === 'string') {
      assert.ok(!result.has(path), 'duplicate path ' + path);
      try { result.set(path, parameters(parse(value))); }
      catch (err) { throw Error('Invalid ICU message at ' + path, { cause: err }); }
      return;
    }
    assert.ok(value && typeof value === 'object', 'invalid messages at ' + path);
    for (const [key, child] of Object.entries(value)) walk(child, path ? path + '.' + key : key);
  }
  walk(JSON.parse(raw), '');
  return result;
}

test('local message files parse and the two base languages accept the same arguments', t => {
  const folder = path.resolve(__dirname, '../../messages');
  const catalogs = new Map();
  for (const file of fs.readdirSync(folder).filter(file => file.endsWith('.json'))) {
    try { catalogs.set(file, readMessages(fs.readFileSync(path.join(folder, file), 'utf8'))); }
    catch (err) { throw Error('Failed to load messages/' + file, { cause: err }); }
  }
  const spanish = catalogs.get('es.json');
  const english = catalogs.get('en.json');
  assert.ok(spanish?.size && english?.size);
  // Plural branches and grammatical forms differ by locale. Compare names,
  // including any parameter used solely by a nested branch or rich-text tag.
  assert.equal(spanish.size, english.size);
  for (const [key, args] of spanish) assert.deepEqual(english.get(key), args, 'Missing or incompatible key ' + key);
  t.diagnostic(catalogs.size + ' message files, ' + spanish.size + ' base keys');
});

test('reject missing separators, incomplete plurals and a mismatch hidden in a nested branch', () => {
  assert.throws(() => readMessages('{"a":"example" "b":"other"}'), SyntaxError);
  assert.throws(() => readMessages('{"test":"{n, plural, one {# item}}"}'), /Invalid ICU/);
  const prompt = '{"test":"{n, plural, one {<em>{name}</em>} other {# items}}"}';
  assert.deepEqual(readMessages(prompt).get('test'), ['em', 'n', 'name']);
  assert.notDeepEqual(readMessages(prompt.replace('{name}', '{count}')), readMessages(prompt));
});
