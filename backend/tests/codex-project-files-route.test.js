'use strict';

// POST /api/codex/projects/:id/files — workspace import (browser → Codex
// project). Contract tests with the real router + fake services injected via
// require.cache (same offline pattern as codex-route-contract.test.js /
// codex-run-route.test.js).

const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');

const { mockResolvedModule } = require('./http-test-utils');

// Auth stub: 401 without a bearer; the x-test-user header selects the persona
// (u-1 admin owner / u-2 admin non-owner / u-3 plain user without access).
const restoreAuth = mockResolvedModule(require.resolve('../src/middleware/auth'), {
  authenticateToken(req, res, next) {
    if (!req.headers.authorization) return res.status(401).json({ error: 'unauthenticated' });
    const who = String(req.headers['x-test-user'] || 'u-1');
    req.user = { id: who, isAdmin: who !== 'u-3', isSuperAdmin: false };
    return next();
  },
});

// u-1 owns p1 (idle) and p-busy (active run). Everything else → not found.
const serviceCalls = [];
const restoreProjectService = mockResolvedModule(require.resolve('../src/services/codex/project-service'), {
  createProject: async () => ({}),
  listProjects: async () => [],
  getProject: async (args) => {
    serviceCalls.push(['getProject', args]);
    if (args.userId !== 'u-1') return null;
    if (args.id === 'p1') return { id: 'p1', name: 'A', status: 'ready' };
    if (args.id === 'p-busy') return { id: 'p-busy', name: 'B', status: 'ready' };
    return null;
  },
});

class RunServiceError extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}
const restoreRunService = mockResolvedModule(require.resolve('../src/services/codex/run-service'), {
  RunServiceError,
  createRun: async () => ({}),
  cancelRun: async () => ({}),
  getRun: async () => null,
  listRuns: async () => [],
  hasActiveRun: async ({ projectId }) => {
    serviceCalls.push(['hasActiveRun', projectId]);
    return projectId === 'p-busy';
  },
});

const runnerCalls = [];
let execImpl = async () => ({ ok: true, exitCode: 0, stdout: 'src/app.ts\0', stderr: '' });
let searchImpl;
let readEditorImpl = async (_project, path) => ({ ok: true, path, content: 'full', revision: 'a'.repeat(64), sizeBytes: 4, truncated: false, readOnly: false });
let saveEditorImpl = async (_project, file) => ({ ok: true, path: file.path, revision: require('node:crypto').createHash('sha256').update(file.content).digest('hex'), sizeBytes: Buffer.byteLength(file.content), truncated: false, readOnly: false, written: 1 });
const restoreCheckpoint = mockResolvedModule(require.resolve('../src/services/codex/checkpoint-service'), {
  withProjectMutationLock: async (_db, projectId, work) => { serviceCalls.push(['mutationLock', projectId]); return work(null); },
});
let writeFilesImpl = async (project, files) => {
  runnerCalls.push(['writeFiles', project, files]);
  return { ok: true, written: files.length };
};
const restoreRunner = mockResolvedModule(require.resolve('../src/services/codex/runner-client'), {
  createRunnerClient: () => ({
    exec: (project, command) => { runnerCalls.push(['exec', project, command]); return execImpl(project, command); },
    writeFiles: (project, files) => writeFilesImpl(project, files),
    searchEditorFiles: (project, input) => { runnerCalls.push(['search', project, input]); return searchImpl(project, input); },
    readEditorFile: (project, path) => { runnerCalls.push(['readEditorFile', project, path]); return readEditorImpl(project, path); },
    readFile: async (project, path) => { runnerCalls.push(['readFile', project, path]); return { ok: true, path, content: 'legacy' }; },
    saveEditorFile: (project, file) => { runnerCalls.push(['saveEditorFile', project, file]); return saveEditorImpl(project, file); },
  }),
  runnerDevUrl: () => 'http://localhost:5173',
  codexExportHostPath: (id) => `.codex-workspaces/${id}`,
  RunnerError: class RunnerError extends Error {},
});

// Other router imports that would touch IO — inert stubs.
mockResolvedModule(require.resolve('../src/services/codex/event-store'), { createSeqGate: () => ({ shouldEmit: () => true }), listEvents: async () => [] });
mockResolvedModule(require.resolve('../src/services/codex/run-access'), { findOwnedRun: async () => null, isTerminalStatus: () => true });
mockResolvedModule(require.resolve('../src/services/codex/redis-pubsub'), { createRunSubscriber: async () => null, publishEvent: async () => false });

const codexRoutes = require('../src/routes/codex');

after(() => {
  restoreAuth();
  restoreProjectService();
  restoreRunService();
  restoreRunner();
  restoreCheckpoint();
  delete process.env.CODEX_AGENT_V2;
});
beforeEach(() => {
  process.env.CODEX_AGENT_V2 = '1';
  serviceCalls.length = 0;
  runnerCalls.length = 0;
  execImpl = async () => ({ ok: true, exitCode: 0, stdout: 'src/app.ts\0', stderr: '' });
  searchImpl = async () => ({ ok: true, scanned: 1, skipped: 0, truncated: false, hits: [] });
  readEditorImpl = async (_project, path) => ({ ok: true, path, content: 'full', revision: 'a'.repeat(64), sizeBytes: 4, truncated: false, readOnly: false });
  saveEditorImpl = async (_project, file) => ({ ok: true, path: file.path, revision: require('node:crypto').createHash('sha256').update(file.content).digest('hex'), sizeBytes: Buffer.byteLength(file.content), truncated: false, readOnly: false, written: 1 });
  writeFilesImpl = async (project, files) => {
    runnerCalls.push(['writeFiles', project, files]);
    return { ok: true, written: files.length };
  };
});

function app() {
  const a = express();
  // Higher-than-prod body limit so the per-file/total byte validators (not the
  // JSON parser) are what reject oversized payloads in these tests.
  a.use(express.json({ limit: '12mb' }));
  a.use('/api/codex', codexRoutes);
  return a;
}

const AUTH = { Authorization: 'Bearer test' };
const FILES = [
  { path: 'src/App.tsx', content: 'export default function App() { return null }' },
  { path: 'index.html', content: '<html></html>' },
];

test('flag off ⇒ 404 not_found', async () => {
  delete process.env.CODEX_AGENT_V2;
  const res = await request(app()).post('/api/codex/projects/p1/files').set(AUTH).send({ files: FILES });
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'not_found');
});

test('401 without auth', async () => {
  const res = await request(app()).post('/api/codex/projects/p1/files').send({ files: FILES });
  assert.equal(res.status, 401);
  assert.equal(runnerCalls.length, 0);
});

test('403 for a user without codex agent access', async () => {
  const res = await request(app()).post('/api/codex/projects/p1/files').set(AUTH).set('x-test-user', 'u-3').send({ files: FILES });
  assert.equal(res.status, 403);
  assert.equal(res.body.error, 'codex_forbidden');
  assert.equal(runnerCalls.length, 0);
});

test('404 for a foreign project (ownership gate)', async () => {
  const res = await request(app()).post('/api/codex/projects/p1/files').set(AUTH).set('x-test-user', 'u-2').send({ files: FILES });
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'project_not_found');
  assert.equal(runnerCalls.length, 0);
  // Ownership was checked with the CALLER's id, not blindly by project id.
  assert.deepEqual(serviceCalls.find((c) => c[0] === 'getProject')[1], { userId: 'u-2', id: 'p1' });
});

test('400 on invalid payloads (missing/empty/non-array/bad items/too many)', async () => {
  for (const payload of [
    {},
    { files: [] },
    { files: 'nope' },
    { files: [{ path: 42, content: 'x' }] },
    { files: [{ path: 'a.txt', content: 7 }] },
    { files: [{ path: '', content: 'x' }] },
    { files: [{ path: `long/${'x'.repeat(600)}.txt`, content: 'x' }] },
    { files: Array.from({ length: 201 }, (_, i) => ({ path: `f${i}.txt`, content: 'x' })) },
  ]) {
    const res = await request(app()).post('/api/codex/projects/p1/files').set(AUTH).send(payload);
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(payload).slice(0, 60)}`);
    assert.equal(res.body.error, 'validation_failed');
  }
  assert.equal(runnerCalls.length, 0);
});

test('400 when a single file exceeds 500KB or the batch exceeds 5MB', async () => {
  const big = await request(app())
    .post('/api/codex/projects/p1/files')
    .set(AUTH)
    .send({ files: [{ path: 'big.txt', content: 'x'.repeat(500 * 1024 + 1) }] });
  assert.equal(big.status, 400);
  assert.equal(big.body.error, 'validation_failed');

  const chunk = 'x'.repeat(450 * 1024); // 12 × 450KB ≈ 5.27MB > 5MB, each under the per-file cap
  const total = await request(app())
    .post('/api/codex/projects/p1/files')
    .set(AUTH)
    .send({ files: Array.from({ length: 12 }, (_, i) => ({ path: `f${i}.txt`, content: chunk })) });
  assert.equal(total.status, 400);
  assert.equal(total.body.error, 'validation_failed');
  assert.equal(runnerCalls.length, 0);
});

test('409 run_in_progress when the project has an active run', async () => {
  const res = await request(app()).post('/api/codex/projects/p-busy/files').set(AUTH).send({ files: FILES });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'run_in_progress');
  assert.deepEqual(serviceCalls.find((c) => c[0] === 'hasActiveRun'), ['hasActiveRun', 'p-busy']);
  assert.equal(runnerCalls.length, 0);
});

test('happy path: writes the files via the runner and reports the count', async () => {
  const res = await request(app()).post('/api/codex/projects/p1/files').set(AUTH).send({ files: FILES });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true, written: 2 });
  assert.equal(runnerCalls.length, 1);
  const [, project, files] = runnerCalls[0];
  assert.equal(project, 'p1');
  assert.deepEqual(files, FILES);
});

test('502 runner_unreachable when the sidecar write fails', async () => {
  writeFilesImpl = async () => { throw new Error('runner unreachable: boom'); };
  const res = await request(app()).post('/api/codex/projects/p1/files').set(AUTH).send({ files: FILES });
  assert.equal(res.status, 502);
  assert.equal(res.body.error, 'runner_unreachable');
});

test('GET file listing preserves file_busy as 409 and does not retry or claim runner outage', async () => {
  for (const error of [{ status: 409, body: { error: 'file_busy' } }, { code: 'file_busy' }]) {
    execImpl = async () => { throw Object.assign(new Error('file_busy'), error); };
    const before = runnerCalls.length;
    const res = await request(app()).get('/api/codex/projects/p1/files').set(AUTH);
    assert.equal(res.status, 409);
    assert.equal(res.body.error, 'file_busy');
    assert.match(res.body.message, /guardado.*curso/);
    assert.equal(runnerCalls.length - before, 1);
  }
});

test('GET file listing keeps genuine transport failure as 502 and gates ownership first', async () => {
  execImpl = async () => { throw new Error('connection refused'); };
  const foreign = await request(app()).get('/api/codex/projects/p1/files').set(AUTH).set('x-test-user', 'u-2');
  assert.equal(foreign.status, 404);
  assert.equal(runnerCalls.length, 0);
  const res = await request(app()).get('/api/codex/projects/p1/files').set(AUTH);
  assert.equal(res.status, 502);
  assert.equal(res.body.error, 'runner_unreachable');
  assert.equal(runnerCalls.length, 1);
});


test('GET editor file returns complete revision metadata with no-store and preserves legacy reads', async () => {
  const editor = await request(app()).get('/api/codex/projects/p1/file').query({ path: 'src/app.ts', editor: 'true' }).set(AUTH);
  assert.equal(editor.status, 200); assert.equal(editor.body.revision, 'a'.repeat(64));
  assert.equal(editor.body.sizeBytes, 4); assert.equal(editor.body.truncated, false); assert.equal(editor.headers['cache-control'], 'no-store');
  assert.deepEqual(runnerCalls[0], ['readEditorFile', 'p1', 'src/app.ts']);
  const legacy = await request(app()).get('/api/codex/projects/p1/file').query({ path: 'src/app.ts' }).set(AUTH);
  assert.equal(legacy.body.content, 'legacy');
});

test('manual save requires access, ownership and the project mutation lock; blocks active runs', async () => {
  const body = { path: 'src/app.ts', content: 'saved', expectedRevision: 'a'.repeat(64) };
  assert.equal((await request(app()).put('/api/codex/projects/p1/file').send(body)).status, 401);
  assert.equal((await request(app()).put('/api/codex/projects/p1/file').set(AUTH).set('x-test-user', 'u-3').send(body)).status, 403);
  assert.equal((await request(app()).put('/api/codex/projects/p1/file').set(AUTH).set('x-test-user', 'u-2').send(body)).status, 404);
  const busy = await request(app()).put('/api/codex/projects/p-busy/file').set(AUTH).send(body);
  assert.equal(busy.status, 409); assert.equal(busy.body.error, 'run_in_progress'); assert.equal(runnerCalls.length, 0);
  const success = await request(app()).put('/api/codex/projects/p1/file').set(AUTH).send(body);
  assert.equal(success.status, 200); assert.equal(success.body.written, 1); assert.equal(success.body.revision, require('node:crypto').createHash('sha256').update('saved').digest('hex'));
  assert.ok(serviceCalls.some((call) => call[0] === 'mutationLock' && call[1] === 'p1'));
  assert.deepEqual(runnerCalls[0], ['saveEditorFile', 'p1', body]);
});

test('manual save rejects missing/invalid revisions, traversal, protected paths and overlarge text before runner IO', async () => {
  for (const body of [
    { path: 'app.ts', content: 'x' }, { path: 'app.ts', content: 'x', expectedRevision: 4 },
    { path: 'app.ts', content: 'x', expectedRevision: { toString: 1, valueOf: 1 } },
    { path: '../escape.ts', content: 'x', expectedRevision: null },
  ]) assert.equal((await request(app()).put('/api/codex/projects/p1/file').set(AUTH).send(body)).status, 400);
  for (const path of ['.env', 'a/.env.local', '.git/config', 'id_rsa']) {
    const protectedSave = await request(app()).put('/api/codex/projects/p1/file').set(AUTH).send({ path, content: 'x', expectedRevision: null });
    assert.equal(protectedSave.status, 403, `${path}: ${JSON.stringify(protectedSave.body)}`);
    assert.equal((await request(app()).get('/api/codex/projects/p1/file').query({ path, editor: 'true' }).set(AUTH)).status, 403);
  }
  assert.equal((await request(app()).put('/api/codex/projects/p1/file').set(AUTH).send({ path: 'large.ts', content: 'x'.repeat(500 * 1024 + 1), expectedRevision: null })).status, 413);
  assert.equal(runnerCalls.length, 0);
});

test('manual read/save map typed runner errors honestly instead of returning success', async () => {
  for (const [error, status] of [['file_conflict', 409], ['file_busy', 409], ['file_read_only', 409], ['binary_file', 415], ['protected_path', 403], ['file_too_large', 413], ['unsafe_path', 400], ['file_not_found', 404]]) {
    saveEditorImpl = async () => { throw Object.assign(new Error('typed runner failure'), { body: { error } }); };
    const res = await request(app()).put('/api/codex/projects/p1/file').set(AUTH).send({ path: 'app.ts', content: 'new', expectedRevision: 'a'.repeat(64) });
    assert.equal(res.status, status, error); assert.equal(res.body.error, error);
  }
  readEditorImpl = async () => { throw Object.assign(new Error('binary'), { body: { error: 'binary_file' } }); };
  assert.equal((await request(app()).get('/api/codex/projects/p1/file').query({ path: 'app.ts', editor: 'true' }).set(AUTH)).status, 415);
});

test('an unconfirmed manual save cannot be shown as saved', async () => {
  saveEditorImpl = async () => ({ ok: true, written: 0 });
  const result = await request(app()).put('/api/codex/projects/p1/file').set(AUTH).send({ path: 'app.ts', content: 'new', expectedRevision: null });
  assert.equal(result.status, 502); assert.equal(result.body.error, 'incomplete_write');
});

test('import never reports requested count as written after a partial runner write; traversal rejects before IO', async () => {
  writeFilesImpl = async () => ({ ok: true, written: 1 });
  const partial = await request(app()).post('/api/codex/projects/p1/files').set(AUTH).send({ files: FILES });
  assert.equal(partial.status, 409); assert.equal(partial.body.error, 'incomplete_write'); assert.equal(partial.body.written, 1); assert.equal(partial.body.requested, 2);
  const invalid = await request(app()).post('/api/codex/projects/p1/files').set(AUTH).send({ files: [{ path: '../escape.ts', content: 'x' }] });
  assert.equal(invalid.status, 400); assert.equal(invalid.body.error, 'validation_failed');
});


test('legacy import rejects the entire protected batch before writing a public code file', async () => {
  const result = await request(app()).post('/api/codex/projects/p1/files').set(AUTH).send({ files: [{ path: 'app.ts', content: 'code' }, { path: '.env', content: 'private' }] });
  assert.equal(result.status, 403); assert.equal(result.body.error, 'protected_path'); assert.equal(runnerCalls.length, 0);
});


test('a runner revision for different bytes cannot be confirmed as saved', async () => {
  saveEditorImpl = async () => ({ ok: true, written: 1, revision: 'c'.repeat(64), sizeBytes: 3 });
  const result = await request(app()).put('/api/codex/projects/p1/file').set(AUTH).send({ path: 'app.ts', content: 'new', expectedRevision: null });
  assert.equal(result.status, 502); assert.equal(result.body.error, 'incomplete_write');
});

test('GET file listing keeps independent paths, rejects substitutions and flags the unfinished last record', async () => {
  const entries = [
    'src/niño.ts', 'src/nin\u0303o.ts', 'mis notas.md', 'mis notas.md', 'src/cafe.ts ',
    'src/\nfantasma.ts', ' src/cafe.ts', 'a\\b', 'ñ\uFFFD.ts', './src/cafe.ts', '.env',
    'id_rsa', '.git/config', 'local/.sira-editor-lock', '../escape', 'docs/.ssh/config',
    'src/.env.example', 'config/server.pem',
  ];
  execImpl = async () => ({ ok: true, exitCode: 0, stdout: entries.join('\0') + '\0cortado' });
  const res = await request(app()).get('/api/codex/projects/p1/files').set(AUTH);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.files, ['mis notas.md', 'src/.env.example', 'src/nin\u0303o.ts', 'src/niño.ts']);
  assert.equal(res.body.truncated, true);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.deepEqual(runnerCalls.at(-1), ['exec', 'p1', ['git', 'ls-files', '-co', '--exclude-standard', '-z']]);
});

test('GET file listing never presents a failed, timed out or malformed runner as an empty project', async () => {
  for (const out of [
    null, { ok: false, exitCode: 1, stdout: '' }, { ok: true, timedOut: true, stdout: '' },
    { ok: true, exitCode: 1, stdout: 'bad\0' }, { ok: true, stdout: 12 },
  ]) {
    execImpl = async () => out;
    const res = await request(app()).get('/api/codex/projects/p1/files').set(AUTH);
    assert.equal(res.status, 502);
    assert.equal(res.body.error, 'list_failed');
    assert.equal(res.body.files, undefined);
  }
  execImpl = async () => ({ ok: true, exitCode: 0, stdout: '' });
  const res = await request(app()).get('/api/codex/projects/p1/files').set(AUTH);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.files, []);
})

const searchUrl = '/api/codex/projects/p1/editor/search';
const search = body => request(app()).post(searchUrl).set(AUTH).send(body);
const sample = { path: 'src/app.ts', row: 3, column: 5, revision: 'c'.repeat(64), match: 'Suma', before: 'let ', after: ' = 0' };
const output = hit => ({ ok: true, scanned: 1, skipped: 0, truncated: false, hits: [hit] });

test('search checks identity, project and entitlement before touching the runner', async () => {
  const q = { query: 'suma' };
  await request(app()).post(searchUrl).send(q).expect(401);
  await request(app()).post(searchUrl).set(AUTH).set('x-test-user', 'u-2').send(q).expect(404);
  await request(app()).post(searchUrl).set(AUTH).set('x-test-user', 'u-3').send(q).expect(403);
  assert.deepEqual(runnerCalls, []);
});

test('search accepts filters but rejects injected paths, controls and non-boolean options', async () => {
  for (const bad of [{}, { query: ' ' }, { query: 'abcdef\nz' }, { query: 'a'.repeat(129) }, { query: 'a', filter: false },
    { query: 'a', paths: ['README.md'] }, { query: 'a', wholeWord: 1 }, { query: 'a', matchCase: 'false' }]) {
    await search(bad).expect(400);
  }
  assert.deepEqual(runnerCalls, []);
});

test('search enumerates server-side, suppresses private/generated paths and projects only permitted fields', async () => {
  execImpl = async () => ({ ok: true, stdout: ['src/app.ts', '.env', 'src/credentials.json', 'src/.env.ts',
    'src/id_ed25519', 'src/node_modules/a.ts', 'src/vendor/api.js', 'README.md', 'src/icon.png', 'src/a.min.js',
    'src/app.ts', 'src/../private.ts', 'src/data.sqlite', 'unfinished'].join('\0') });
  searchImpl = async () => ({
    ...output({ ...sample, after: '\t= 0', untrusted: 'hidden' }), debug: 'hidden',
  });
  const res = await search({ query: 'suma', filter: 'SRC/', wholeWord: true }).expect(200);
  assert.match(res.headers['cache-control'], /no-store/);
  assert.deepEqual(res.body, { hits: [sample], scanned: 1, skipped: 0, truncated: true });
  assert.deepEqual(runnerCalls, [
    ['exec', 'p1', ['git', 'ls-files', '-co', '--exclude-standard', '-z']],
    ['search', 'p1', { query: 'suma', wholeWord: true, matchCase: false, paths: ['src/app.ts'] }],
  ]);
});

test('search bounds candidates before reading and marks partial reports', async () => {
  execImpl = async () => ({ ok: true, stdout: Array.from({ length: 504 }, (_, i) => 'src/a' + i + '.py\0').join('') });
  searchImpl = async (_p, input) => {
    assert.equal(input.paths.length, 500);
    return { ok: true, scanned: 491, skipped: 9, truncated: false, hits: [] };
  };
  const res = await search({ query: 'suma' }).expect(200);
  assert.deepEqual(res.body, { scanned: 491, skipped: 9, hits: [], truncated: true });
});

test('search fails closed on a missing runner, bad revision, path outside enumeration or inconsistent counts', async () => {
  const results = [
    null, { ok: false }, output({ ...sample, path: 'another.ts' }), output({ ...sample, revision: null }),
    output({ ...sample, row: 0 }), output({ ...sample, column: NaN }), output({ ...sample, match: 'otra' }),
    output({ ...sample, before: 'a'.repeat(57) }), { ...output(sample), scanned: 0 }, { ...output(sample), skipped: 2 },
    { ...output(sample), hits: [sample, sample] },
  ];
  for (const output of results) {
    searchImpl = async () => output;
    const res = await search({ query: 'suma' }).expect(502);
    assert.deepEqual(res.body, { error: 'search_unavailable' });
  }
  searchImpl = async () => { throw Error('detail that should stay local'); };
  assert.deepEqual((await search({ query: 'suma' }).expect(502)).body, { error: 'search_unavailable' });
});

test('a second search for a busy project is refused and completion unlocks it', async () => {
  const reached = Promise.withResolvers();
  const pending = Promise.withResolvers();
  searchImpl = async () => { reached.resolve(); return pending.promise; };
  const first = search({ query: 'suma' }).then(reply => reply.status);
  await reached.promise;
  try {
    await search({ query: 'otra' }).expect(409);
    assert.equal(runnerCalls.filter(([action]) => action === 'search').length, 1);
  } finally { pending.resolve(output(sample)); }
  assert.equal(await first, 200);
  await search({ query: 'suma' }).expect(200);
});
