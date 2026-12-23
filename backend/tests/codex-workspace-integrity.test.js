'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { collectPullRequestChanges, MAX_PR_FILE_BYTES } = require('../src/services/codex/self-hosting');

// Stub only the two wire formats returned by the runner. No repository,
// commands, credentials or network connections are involved.
function fixture(content, options = {}) {
  const path = 'examples/ficha.dat';
  const size = options.sha256 ? 64 : 40;
  const previous = 'a'.repeat(size);
  const absent = '0'.repeat(size);
  const id = createHash(options.sha256 ? 'sha256' : 'sha1')
    .update(Buffer.from('blob ' + content.length + '\0')).update(content).digest('hex');
  const add = ':000000 ' + (options.mode || '100755') + ' ' + absent + ' ' + id + ' A\0' + path + '\0';
  const remove = ':100644 000000 ' + previous + ' ' + absent + ' D\0examples/old.dat\0';
  const calls = [];
  const runner = {
    async exec(project, cmd) {
      assert.equal(project, 'p');
      assert.equal(cmd[0], 'git');
      if (cmd[1] === 'ls-files') return { exitCode: 0, stdout: '100755 ' + previous + ' 0\t' + path + '\n' };
      assert.equal(cmd[1], 'diff');
      calls.push(cmd);
      // Reproduce the old, rename-aware name lists and 200k text preview.
      if (cmd.includes('--name-only')) return { exitCode: 0, stdout: cmd.includes('--diff-filter=D') ? '' : path + '\0' };
      assert.ok(['--raw', '-z', '--no-abbrev', '--no-renames'].every(flag => cmd.includes(flag)));
      return { exitCode: 0, stdout: options.manifest?.(add, remove) ?? (remove + add) };
    },
    async readFile() { return { content: content.subarray(0, 200000).toString('utf8') }; },
    async readBinaryFile(project, file) {
      assert.equal(project, 'p');
      assert.equal(file, path);
      return { ok: true, path, contentBase64: content.toString('base64'), bytes: content.length, ...options.reply };
    },
  };
  return {
    calls,
    read: () => collectPullRequestChanges({ runner, projectId: 'p', baseBranch: 'main', runBranch: 'run/fixture' }),
  };
}

for (const [name, content, options] of [
  ['the last bytes beyond the runner text preview', Buffer.from('abcd'.repeat(50001) + 'español\r\n'), {}],
  ['non-UTF8 bytes', Buffer.from([0, 128, 255, 13, 10]), {}],
  ['empty content in a SHA-256 repository', Buffer.alloc(0), { sha256: true }],
]) {
  test('publication preserves ' + name + ', executable mode and rename deletion', async () => {
    const data = fixture(content, options);
    const { files, deleted } = await data.read();
    assert.equal(files.length, 1);
    assert.equal(Buffer.from(files[0].content).equals(content), true);
    assert.equal(files[0].mode, '100755');
    assert.deepEqual(deleted, ['examples/old.dat']);
    assert.equal(data.calls.length, 1);
  });
}

test('a stale read, omitted data, partial decoding or a different file cannot replace the committed bytes', async () => {
  for (const reply of [
    { path: 'other' }, { ok: false }, { bytes: 0 }, { bytes: null }, { contentBase64: null },
    { contentBase64: Buffer.from('bbb').toString('base64') }, { contentBase64: 'YWFh?' },
  ]) {
    await assert.rejects(fixture(Buffer.from('aaa'), { reply }).read(), { code: 'workspace_revision_changed' });
  }
});

test('unsupported modes, malformed records and incomplete runner output do not yield partial trees', async () => {
  for (const options of [
    { mode: '120000' }, { mode: '160000' },
    { manifest: add => add.slice(0, -1) },
    { manifest: add => add.replace('examples/ficha.dat', 'examples/\ufffdname') },
    { manifest: add => add.replace(/[0-9a-f]{40} A/, '0'.repeat(40) + ' A') },
    { manifest: add => add + add }, { manifest: add => add.padStart(30000, ' ') },
  ]) {
    await assert.rejects(fixture(Buffer.from('abc'), options).read(), { code: 'unsupported_git_entry' });
  }
});

test('the file cap and the content check still apply after the 200k preview boundary', async () => {
  await assert.rejects(fixture(Buffer.alloc(MAX_PR_FILE_BYTES + 1)).read(), { code: 'pull_request_file_too_large' });
  const fake = Buffer.from('a'.repeat(200001) + '\nconst token = "github_pat_' + 'b'.repeat(30) + '";');
  await assert.rejects(fixture(fake).read(), { code: 'pull_request_secret_detected' });
});
