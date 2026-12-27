'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  createRunnerClient,
  RunnerError,
  runnerControlToken,
  runnerDevUrl,
  codexExportHostDir,
  codexExportHostPath,
} = require('../src/services/codex/runner-client');

function fakeFetch(handler) {
  const calls = [];
  const impl = async (url, init = {}) => {
    calls.push({
      url: String(url),
      method: init.method || 'GET',
      headers: init.headers || undefined,
      body: init.body ? JSON.parse(init.body) : null,
    });
    return handler(calls[calls.length - 1]);
  };
  return { impl, calls };
}

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

test('initWorkspace POSTs { project } to /workspace/init', async () => {
  const { impl, calls } = fakeFetch(() => jsonResponse({ ok: true, dir: 'projects/p1' }));
  const client = createRunnerClient({ fetchImpl: impl, baseUrl: 'http://runner:4097' });
  const out = await client.initWorkspace('p1');
  assert.equal(out.dir, 'projects/p1');
  assert.equal(calls[0].url, 'http://runner:4097/workspace/init');
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(calls[0].body, { project: 'p1' });
});

test('every control call sends the configured bearer token, including GETs', async () => {
  const { impl, calls } = fakeFetch(() => jsonResponse({ ok: true }));
  const client = createRunnerClient({
    fetchImpl: impl,
    baseUrl: 'http://runner:4097',
    controlToken: 'control-secret',
  });
  await client.initWorkspace('p1');
  await client.readFile('p1', 'package.json');
  await client.devStatus('p1');

  assert.equal(calls.length, 3);
  for (const call of calls) assert.equal(call.headers.Authorization, 'Bearer control-secret');
  assert.equal(calls[0].headers['Content-Type'], 'application/json');
  assert.equal(calls[1].headers['Content-Type'], undefined);
});

test('tokenless development remains compatible and token lookup trims the env value', async () => {
  const { impl, calls } = fakeFetch(() => jsonResponse({ ok: true }));
  const client = createRunnerClient({ fetchImpl: impl, baseUrl: 'http://runner:4097', controlToken: '' });
  await client.devStatus();
  assert.equal(calls[0].headers, undefined);
  assert.equal(runnerControlToken({ CODE_RUNNER_CONTROL_TOKEN: '  abc  ' }), 'abc');
  assert.equal(runnerControlToken({}), '');
});

test('exec POSTs { project, cmd, timeoutMs } and returns the runner payload verbatim', async () => {
  const payload = { ok: false, exitCode: 1, stdout: '', stderr: 'boom', durationMs: 12 };
  const { impl, calls } = fakeFetch(() => jsonResponse(payload));
  const client = createRunnerClient({ fetchImpl: impl, baseUrl: 'http://runner:4097' });
  const out = await client.exec('p1', ['git', 'status'], { timeoutMs: 5000 });
  assert.deepEqual(out, payload); // exit≠0 viaja como dato, no como excepción
  assert.deepEqual(calls[0].body, { project: 'p1', cmd: ['git', 'status'], timeoutMs: 5000 });
});

test('exec sends the credential of a repository apart from the command', async () => {
  const { impl, calls } = fakeFetch(() => jsonResponse({ ok: true, exitCode: 0 }));
  const client = createRunnerClient({ fetchImpl: impl, baseUrl: 'http://runner:4097' });
  await client.exec('p1', ['git', 'fetch', 'origin'], { gitAuth: 'AUTHORIZATION: basic eA==' });
  assert.deepEqual(calls[0].body, { project: 'p1', cmd: ['git', 'fetch', 'origin'], gitAuth: 'AUTHORIZATION: basic eA==' });
});

test('readFile URL-encodes project and path', async () => {
  const { impl, calls } = fakeFetch(() => jsonResponse({ ok: true, path: 'a b.txt', content: 'x' }));
  const client = createRunnerClient({ fetchImpl: impl, baseUrl: 'http://runner:4097' });
  await client.readFile('p1', 'src/a b.txt');
  assert.equal(calls[0].url, 'http://runner:4097/workspace/file?project=p1&path=src%2Fa%20b.txt');
});

test('non-2xx responses throw RunnerError with status and body', async () => {
  const { impl } = fakeFetch(() => jsonResponse({ error: 'invalid_project' }, 400));
  const client = createRunnerClient({ fetchImpl: impl, baseUrl: 'http://runner:4097' });
  await assert.rejects(() => client.initWorkspace('!!'), (err) => {
    assert.ok(err instanceof RunnerError);
    assert.equal(err.status, 400);
    assert.deepEqual(err.body, { error: 'invalid_project' });
    return true;
  });
});

test('network failures throw RunnerError with status 0', async () => {
  const impl = async () => { throw new Error('ECONNREFUSED'); };
  const client = createRunnerClient({ fetchImpl: impl, baseUrl: 'http://runner:4097' });
  await assert.rejects(() => client.devStatus(), (err) => {
    assert.ok(err instanceof RunnerError);
    assert.equal(err.status, 0);
    assert.match(err.message, /ECONNREFUSED/);
    return true;
  });
});

test('startDev posts { project, basePath } to /run; runnerDevUrl honours env override', async () => {
  const { impl, calls } = fakeFetch(() => jsonResponse({ ok: true, port: 5173, project: 'p1' }));
  const client = createRunnerClient({ fetchImpl: impl, baseUrl: 'http://runner:4097' });
  await client.startDev('p1');
  assert.equal(calls[0].url, 'http://runner:4097/run');
  assert.deepEqual(calls[0].body, { project: 'p1', basePath: null });
  await client.startDev('p1', { basePath: '/api/codex/projects/p1/preview/t/app/' });
  assert.deepEqual(calls[1].body, { project: 'p1', basePath: '/api/codex/projects/p1/preview/t/app/' });
  assert.equal(runnerDevUrl({ CODE_RUNNER_DEV_URL: 'https://preview.example' }), 'https://preview.example');
  assert.equal(runnerDevUrl({}), 'http://localhost:5173');
});

test('devStatus/stopDev propagate the project (multi-project runner) and keep the legacy no-arg shape', async () => {
  const { impl, calls } = fakeFetch(() => jsonResponse({ ok: true, running: false }));
  const client = createRunnerClient({ fetchImpl: impl, baseUrl: 'http://runner:4097' });
  await client.devStatus('p 1');
  assert.equal(calls[0].url, 'http://runner:4097/status?project=p%201');
  await client.devStatus();
  assert.equal(calls[1].url, 'http://runner:4097/status');
  await client.stopDev('p1');
  assert.deepEqual(calls[2].body, { project: 'p1' });
  await client.stopDev();
  assert.deepEqual(calls[3].body, {}); // legacy: stop ALL servers
});

test('runnerDevUrl swaps in a per-project pool port when given one', () => {
  assert.equal(runnerDevUrl({ CODE_RUNNER_DEV_URL: 'http://runner:5173' }, 5177), 'http://runner:5177');
  assert.equal(runnerDevUrl({}, 5180), 'http://localhost:5180');
  assert.equal(runnerDevUrl({ CODE_RUNNER_DEV_URL: 'http://runner:5173' }), 'http://runner:5173');
});

test('exportWorkspace POSTs { project } to /workspace/export', async () => {
  const { impl, calls } = fakeFetch(() => jsonResponse({ ok: true, project: 'p1', files: 7 }));
  const client = createRunnerClient({ fetchImpl: impl, baseUrl: 'http://runner:4097' });
  const out = await client.exportWorkspace('p1');
  assert.equal(out.files, 7);
  assert.equal(calls[0].url, 'http://runner:4097/workspace/export');
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(calls[0].body, { project: 'p1' });
});

test('exportBuild POSTs a bounded output directory to /workspace/export-build', async () => {
  const { impl, calls } = fakeFetch(() => jsonResponse({ ok: true, project: 'p1', files: 3 }));
  const client = createRunnerClient({ fetchImpl: impl, baseUrl: 'http://runner:4097' });
  const out = await client.exportBuild('p1', 'dist');
  assert.equal(out.files, 3);
  assert.equal(calls[0].url, 'http://runner:4097/workspace/export-build');
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(calls[0].body, { project: 'p1', outDir: 'dist' });
});

test('run-scoped clients route filesystem, exec, preview and cleanup to one worktree', async () => {
  const { impl, calls } = fakeFetch(() => jsonResponse({ ok: true, removed: true }));
  const base = createRunnerClient({ fetchImpl: impl, baseUrl: 'http://runner:4097' });
  await base.createWorktree('p1', 'run-7', 'production-main');
  const run = base.forRun('run-7', 'p1');
  await run.writeFiles('p1', [{ path: 'app.ts', content: 'x' }]);
  await run.readFile('p1', 'app.ts');
  await run.exec('p1', ['git', 'status']);
  await run.startDev('p1');
  await run.devStatus();
  await run.stopDev();
  await run.removeWorktree('p1', 'run-7');

  assert.deepEqual(calls[0].body, {
    project: 'p1',
    run: 'run-7',
    baseBranch: 'production-main',
  });
  assert.deepEqual(calls[1].body, {
    project: 'p1',
    files: [{ path: 'app.ts', content: 'x' }],
    run: 'run-7',
  });
  assert.equal(calls[2].url, 'http://runner:4097/workspace/file?project=p1&run=run-7&path=app.ts');
  assert.deepEqual(calls[3].body, {
    project: 'p1',
    cmd: ['git', 'status'],
    run: 'run-7',
  });
  assert.deepEqual(calls[4].body, { project: 'p1', basePath: null, run: 'run-7' });
  assert.equal(calls[5].url, 'http://runner:4097/status?project=p1&run=run-7');
  assert.deepEqual(calls[6].body, { project: 'p1', run: 'run-7' });
  assert.deepEqual(calls[7].body, { project: 'p1', run: 'run-7' });
  assert.equal(run.unscoped(), base);
});

test('codexExportHostDir/Path default and honour env, picking the right separator', () => {
  assert.equal(codexExportHostDir({}), '.codex-workspaces');
  assert.equal(codexExportHostPath('p1', {}), '.codex-workspaces/p1');
  // POSIX override (trailing slash trimmed).
  assert.equal(codexExportHostPath('p1', { CODEX_EXPORT_HOST_DIR: '/srv/codex/' }), '/srv/codex/p1');
  // Windows override → backslash separator.
  assert.equal(codexExportHostPath('p1', { CODEX_EXPORT_HOST_DIR: 'D:\\git\\siraGPT\\.codex-workspaces' }), 'D:\\git\\siraGPT\\.codex-workspaces\\p1');
});


test('editor client preserves scope and revision on read/save without changing legacy imports', async () => {
  const { impl, calls } = fakeFetch(() => jsonResponse({ ok: true }));
  const client = createRunnerClient({ fetchImpl: impl, baseUrl: 'http://runner:4097' });
  await client.readEditorFile('p1', 'src/a b.ts');
  assert.equal(calls[0].url, 'http://runner:4097/workspace/file?project=p1&path=src%2Fa%20b.ts&editor=true');
  const file = { path: 'src/app.ts', content: 'new', expectedRevision: 'a'.repeat(64) };
  await client.saveEditorFile('p1', file);
  assert.equal(calls[1].url, 'http://runner:4097/workspace/editor/save');
  assert.deepEqual(calls[1].body, { project: 'p1', editor: true, files: [file] });
  await client.writeFiles('p1', [{ path: 'legacy.ts', content: 'imported' }]);
  assert.deepEqual(calls[2].body, { project: 'p1', files: [{ path: 'legacy.ts', content: 'imported' }] });
});

test('editor writes cannot fall back to an unconditional batch save on an older runner', async () => {
  const { impl, calls } = fakeFetch(() => jsonResponse({ ok: false, error: 'not_found' }, 404));
  const client = createRunnerClient({ fetchImpl: impl, baseUrl: 'http://runner:4097' });
  await assert.rejects(client.saveEditorFile('p1', { path: 'app.js', expectedRevision: null, content: 'new' }));
  assert.deepEqual(calls.map(c => c.url), ['http://runner:4097/workspace/editor/save']);
});

test('search sends only whitelisted options in the POST body and keeps the selected project', async () => {
  const { impl, calls } = fakeFetch(() => jsonResponse({ ok: true, hits: [] }));
  const client = createRunnerClient({ fetchImpl: impl, baseUrl: 'http://runner:4097' });
  const options = { query: 'nota.final', paths: ['src/nota.ts'], matchCase: true, wholeWord: false };
  await client.searchEditorFiles('p1', { ...options, project: 'other', run: 'other' });
  assert.equal(calls[0].url, 'http://runner:4097/workspace/editor/search');
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(calls[0].body, { ...options, project: 'p1' });
});

test('search plan fixes the helper action, supplies paths on stdin and validates the precise workspace', () => {
  const { editorSearchPlan } = require('../../scripts/code-runner-utils');
  const query = { paths: ['src/índice.js'], query: 'cargo', matchCase: false, wholeWord: true };
  const input = { ...query, project: 'p1', run: 'turn-1', args: ['unknown'] };
  const plan = editorSearchPlan(input);
  assert.equal(plan.id, 'p1');
  assert.equal(plan.runId, 'turn-1');
  assert.deepEqual(plan.args, ['search-editor']);
  assert.deepEqual(JSON.parse(plan.input), query);
  for (const bad of [{ project: ['p1'] }, { run: '' }, { project: ' p1' }, { run: '../../' }, { paths: [{}] },
    { paths: ['/etc/file'] }, { paths: ['a/../b'] }, { paths: ['same', 'same'] }, { paths: ['a'.repeat(501)] },
    { query: {} }, { query: 'a'.repeat(129) }, { matchCase: 'no' }]) {
    assert.equal(editorSearchPlan({ ...input, ...bad }), null);
  }
});
