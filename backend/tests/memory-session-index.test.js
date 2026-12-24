'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const memory = require('../src/services/memory-search-persist');

function testPath(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-index-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'sessions.json');
}

function add(file, userId, chatId = 'chat-1') {
  return memory.persistEpisode({ userId, chatId, text: 'Una nota de ' + userId, file });
}

test('erase only the recorded owner and selected chat; a clean reload keeps peer data', t => {
  const file = testPath(t);
  assert.equal(memory.deleteUserEpisodes({ file, userId: 'A' }).deleted, 0);
  assert.equal(fs.existsSync(file), false);
  for (const id of ['A', 'B', 'constructor', '__proto__']) {
    assert.equal(add(file, id).indexed, 1);
    assert.equal(add(file, id).duplicate, true);
    assert.equal(add(file, id, 'chat-2').indexed, 1);
  }
  assert.equal(memory.deleteUserEpisodes({ file, userId: 'A', chatId: 'chat-1' }).deleted, 1);
  assert.deepEqual(memory.loadUserEpisodes('A', file).map(item => item.chatId), ['chat-2']);
  assert.equal(memory.deleteUserEpisodes({ file, userId: 'A' }).deleted, 1);
  assert.equal(Object.hasOwn(memory.loadIndex(file), 'A'), false);
  for (const id of ['B', 'constructor', '__proto__']) {
    assert.equal(memory.loadUserEpisodes(id, file).length, 2);
  }
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('corrupt or busy indexes never get replaced or reported as successfully changed', t => {
  const file = testPath(t);
  for (const raw of ['{"A":[', '[]', '{"A":"x"}']) {
    fs.writeFileSync(file, raw);
    assert.equal(add(file, 'A').persisted, false);
    assert.equal(memory.deleteUserEpisodes({ file, userId: 'A' }).ok, false);
    assert.equal(fs.readFileSync(file, 'utf8'), raw);
    assert.equal(fs.existsSync(file + '.lock'), false);
  }
  fs.writeFileSync(file, '{}');
  assert.equal(add(file, 'A').persisted, true);
  const previous = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file + '.lock', 'other writer');
  assert.equal(add(file, 'B').persisted, false);
  assert.equal(memory.deleteUserEpisodes({ file, userId: 'A' }).ok, false);
  assert.equal(fs.readFileSync(file, 'utf8'), previous);
  assert.equal(fs.readFileSync(file + '.lock', 'utf8'), 'other writer');
  fs.unlinkSync(file + '.lock');
  assert.equal(memory.deleteUserEpisodes({ file, userId: 'A' }).ok, true);
});

test('unsuccessful rename leaves the old file intact and cleans up temporary state', t => {
  const file = testPath(t);
  add(file, 'A');
  const previous = fs.readFileSync(file, 'utf8');
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (src, dst) => {
    if (dst === file) throw new Error('read-only disk');
    return rename(src, dst);
  });
  assert.equal(memory.deleteUserEpisodes({ file, userId: 'A' }).ok, false);
  assert.equal(add(file, 'B').persisted, false);
  assert.equal(fs.readFileSync(file, 'utf8'), previous);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)]);
});

test('search rejects foreign, unowned and expired entries and never mutates the file', t => {
  const file = testPath(t);
  add(file, 'A');
  const index = memory.loadIndex(file);
  index.A.push({ userId: 'B', text: 'nota ajena', at: Date.now() },
    { text: 'nota sin identidad', at: Date.now() }, { userId: 'A', text: 'nota vieja', at: 1 });
  const raw = JSON.stringify(index);
  fs.writeFileSync(file, raw);
  const hits = memory.searchUserEpisodes({ file, userId: 'A', query: 'nota' });
  assert.deepEqual(hits.map(h => h.text), ['Una nota de A']);
  assert.equal(fs.readFileSync(file, 'utf8'), raw);
});
