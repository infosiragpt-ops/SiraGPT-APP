'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeToolExecutors: documentTools } = require('../src/services/doc-agent/tools');
const { makeToolExecutors: agentTools } = require('../src/services/agent-runner/tools');

const path = 'tmp/nota.txt';

// Exercise the actual executors and checkpoint validators. Only storage is simulated.
function fixture(source, fault) {
  let bytes = Buffer.from(source);
  let writes = 0;
  const sandbox = {
    async readFile() {
      if (fault === 'unreadable' && writes === 1) throw new Error('cannot read back');
      return Buffer.from(bytes);
    },
    async writeFile(_path, value) {
      writes += 1;
      if (fault === 'ignored') return;
      bytes = Buffer.from(value);
      if (fault === 'permanent' || (writes === 1 && ['short', 'throws', 'timeout'].includes(fault))) {
        bytes = bytes.subarray(0, 2);
        if (fault === 'throws') throw new Error('interrupted');
        if (fault === 'timeout') throw new Error('write timed out');
      }
    },
  };
  return { sandbox, get bytes() { return bytes; }, get writes() { return writes; } };
}

for (const [name, executors] of [['str_replace', documentTools], ['edit_file', agentTools]]) {
  const edit = (file, old_str, new_str) => executors(file.sandbox)[name]({ path, old_str, new_str });

  test(`${name}: rejects overlapping and non-overlapping matches before writing`, async () => {
    for (const [source, needle] of [['aaaa', 'aaa'], ['🍐🍐🍐', '🍐🍐'], ['Norte y Norte', 'Norte']]) {
      const file = fixture(source);
      assert.match(await edit(file, needle, 'B'), /^ERROR: old_str occurs more than once/);
      assert.equal(file.writes, 0);
      assert.deepEqual(file.bytes, Buffer.from(source));
    }
  });

  test(`${name}: rejects unsafe encodings, broken Unicode, BOM removal and ambiguous line endings`, async () => {
    for (const [source, needle, replacement, message] of [
      [Buffer.from('Año Norte', 'latin1'), 'Norte', 'Sur', /UTF-8/],
      [Buffer.from('Año Norte', 'utf16le'), 'Norte', 'Sur', /BINARY/],
      ['<?xml version="1.0" encoding="windows-1252"?><n>Norte</n>', 'Norte', 'Perú', /UTF-8/],
      ['<?xml version="1.0" encoding="UTF-8"?><n>Perú</n>', 'UTF-8', 'latin1', /UTF-8/],
      ['Norte', 'Norte', '\ud800', /Unicode/],
      ['Norte', 'Norte', undefined, /strings/],
      ['Norte', 'Norte', '\0', /NUL/],
      ['\ufeffNorte', '\ufeffNorte', 'Sur', /BOM/],
      ['Norte\r\nSur', '\n', ' ', /CRLF/],
      ['Norte\r\nSur', '\r', '', /CRLF/],
      ['Norte\r\nSur\nOeste', 'Sur', 'A\nB', /mixed line endings/],
    ]) {
      const file = fixture(source);
      const result = await edit(file, needle, replacement);
      assert.match(result, /^ERROR:/);
      assert.match(result, message);
      assert.equal(file.writes, 0);
      assert.deepEqual(file.bytes, Buffer.from(source));
    }
  });

  test(`${name}: preserves BOM, non-ASCII text, literal replacements and final newline state`, async () => {
    for (const [source, replacement, expected] of [
      ['\ufeffAño 🍐\r\nNorte\r\n', 'Sur\n$&', '\ufeffAño 🍐\r\nSur\r\n$&\r\n'],
      ['Año\rNorte', 'Sur\nEste', 'Año\rSur\rEste'],
      ['Norte\n42', 'Sur', 'Sur\n42'],
      ['Norte\r\nSur\n42', 'Este', 'Este\r\nSur\n42'],
      ['<?xml version="1.0" encoding="utf-8"?><n>Norte</n>', 'Perú', '<?xml version="1.0" encoding="utf-8"?><n>Perú</n>'],
      ['Norte', '', ''],
    ]) {
      const file = fixture(source);
      assert.match(await edit(file, 'Norte', replacement), /^OK:/);
      assert.equal(file.writes, 1);
      assert.deepEqual(file.bytes, Buffer.from(expected));
    }
  });

  test(`${name}: detects ignored, short, interrupted and unreadable writes and preserves the original`, async () => {
    const original = Buffer.from('\ufeffAño\r\nNorte, 42');
    for (const fault of ['ignored', 'short', 'throws', 'timeout', 'unreadable']) {
      const file = fixture(original, fault);
      assert.match(await edit(file, 'Norte', 'Sur'), /^ERROR:/, fault);
      assert.equal(file.writes, fault === 'ignored' ? 1 : 2, fault);
      assert.deepEqual(file.bytes, original, fault);
    }
  });

  test(`${name}: a failed rollback is never reported as restored`, async () => {
    const file = fixture('Norte, 42', 'permanent');
    assert.match(await edit(file, 'Norte', 'Sur'), /^ERROR: .*could not verify restoration/i);
    assert.equal(file.writes, 2);
    assert.notDeepEqual(file.bytes, Buffer.from('Norte, 42'));
  });
}

test('write_file: the shared guard verifies the intended full text as well', async () => {
  const file = fixture('Original', 'short');
  const tools = documentTools(file.sandbox);
  assert.match(await tools.write_file({ path, content: '\ud800' }), /^ERROR: .*Unicode/);
  assert.equal(file.writes, 0);
  assert.match(await tools.write_file({ path, content: 'Actualizado' }), /^ERROR:/);
  assert.deepEqual(file.bytes, Buffer.from('Original'));
});

test('write_file: a missing new, empty file is different from an empty readback', async () => {
  const tools = documentTools({
    async readFile() { throw new Error('ENOENT'); },
    async writeFile() {},
  });
  assert.match(await tools.write_file({ path, content: '' }), /^ERROR: .*verify/);
});

test('edit_file: do not overwrite a newer version observed before saving', async () => {
  const file = fixture('Nueva versión');
  const read = file.sandbox.readFile;
  let initial = true;
  file.sandbox.readFile = async () => {
    if (!initial) return read();
    initial = false;
    return Buffer.from('Norte, 42');
  };
  const result = await agentTools(file.sandbox).edit_file({ path, old_str: 'Norte', new_str: 'Sur' });
  assert.match(result, /^ERROR: File changed/);
  assert.equal(file.writes, 0);
  assert.deepEqual(file.bytes, Buffer.from('Nueva versión'));
});

test('read_file: do not display invalid UTF-8 as editable replacement characters', async () => {
  const file = fixture(Buffer.from('Año Norte', 'latin1'));
  assert.match(await documentTools(file.sandbox).read_file({ path }), /^ERROR: .*UTF-8/);
});

test('str_replace: a syntax failure restores exactly once', async () => {
  const original = Buffer.from('const n = 10;\n');
  const file = fixture(original);
  const result = await documentTools(file.sandbox).str_replace({ path: 'tmp/nota.js', old_str: '10', new_str: '(' });
  assert.match(result, /^ERROR:/);
  assert.equal(file.writes, 2);
  assert.deepEqual(file.bytes, original);
});

test('a pending write excludes a second tool on the same sandbox path until verification', async () => {
  const file = fixture('Norte, 42');
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const write = file.sandbox.writeFile;
  let calls = 0;
  file.sandbox.writeFile = async (...args) => {
    if (++calls === 1) {
      entered.resolve();
      await release.promise;
    }
    await write(...args);
  };
  const first = documentTools(file.sandbox).str_replace({ path, old_str: 'Norte', new_str: 'Sur' });
  try {
    await entered.promise;
    const race = await agentTools(file.sandbox).edit_file({ path: './' + path, old_str: '42', new_str: '16' });
    assert.match(race, /^ERROR: Another edit/);
    assert.equal(calls, 1);
  } finally { release.resolve(); }
  assert.match(await first, /^OK:/);
  assert.equal(file.bytes.toString(), 'Sur, 42');
  assert.match(await agentTools(file.sandbox).edit_file({ path, old_str: '42', new_str: '16' }), /^OK:/);
  assert.equal(file.bytes.toString(), 'Sur, 16');
});

test('a restore after validation cannot overwrite a third version observed after readback', async () => {
  const file = fixture('Norte', 'short');
  const read = file.sandbox.readFile;
  let verified = false;
  file.sandbox.readFile = async () => {
    if (verified) return Buffer.from('Nueva versión independiente');
    if (file.writes) verified = true;
    return read();
  };
  const result = await documentTools(file.sandbox).str_replace({ path, old_str: 'Norte', new_str: 'Sur' });
  assert.match(result, /^ERROR: .*changed/i);
  assert.equal(file.writes, 1);
});

test('both text executors save a verified UTF-8 copy on the local driver with the input intact', async t => {
  const sandbox = await require('../src/services/doc-agent/sandbox').createSandbox({ driver: 'local' });
  t.after(() => sandbox.destroy());
  const source = Buffer.from('\ufeffAño\r\nNorte, 42\r\nNorte, 77\r\n');
  const input = 'uploads/original.txt';
  const target = 'outputs/copia.txt';
  await sandbox.putFile(input, source);
  const tools = documentTools(sandbox);
  assert.match(await tools.write_file({ path: target, content: source.toString() }), /^OK:/);
  assert.match(await tools.str_replace({ path: target, old_str: 'Norte', new_str: 'Sur' }), /^ERROR:/);
  assert.deepEqual(await sandbox.readFile(target), source);
  const edit = await agentTools(sandbox).edit_file({ path: target, old_str: 'Norte, 77', new_str: 'Sur, 89\nRevisado' });
  assert.match(edit, /^OK:/);
  assert.deepEqual(await sandbox.readFile(input), source);
  assert.deepEqual(await sandbox.readFile(target), Buffer.from('\ufeffAño\r\nNorte, 42\r\nSur, 89\r\nRevisado\r\n'));
});
