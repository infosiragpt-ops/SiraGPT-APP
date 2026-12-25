'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const pipelines = require('../src/services/voice-studio/pipelines');
const translate = require('../src/services/voice-studio/translate');
const chatPersistence = require('../src/services/voice-studio/chat-persistence');
const { createJobQueue, JOB_STATUS } = require('../src/services/voice-studio/jobs');

test('buildDubSegments clones each original speaker unless the user picked a voice', () => {
  const segments = [
    { id: 's1', start: 0, end: 1.2, text: 'Hello', speaker_id: 'speaker_0' },
    { id: 's2', start: 1.2, end: 2.0, text: 'Bye', speaker_id: 'speaker_1' },
    { id: 's3', start: 2.0, end: 2.1, text: 'Solo' },
    { id: 's4', start: 2.1, end: 2.5, text: '   ' },
  ];
  const translated = [{ id: 's1', text: 'Hola' }, { id: 's2', text: 'Adiós' }, { id: 's3', text: 'Solo' }, { id: 's4', text: '' }];
  const auto = pipelines.buildDubSegments(segments, translated);
  assert.equal(auto.length, 3);
  assert.deepEqual(auto.map((s) => s.profile_id), ['auto:speaker_0', 'auto:speaker_1', 'auto-seg:s3']);
  assert.equal(auto[0].text, 'Hola');
  assert.ok(auto[2].end - auto[2].start >= 0.2, 'tiny slots get a minimum duration');
  const pinned = pipelines.buildDubSegments(segments, translated, { voiceProfileId: 'p9' });
  assert.ok(pinned.every((s) => s.profile_id === 'p9'));
});

test('segmentsToSrt formats timestamps and skips empty lines', () => {
  const srt = pipelines.segmentsToSrt([{ start: 0, end: 1.5, text: 'Hola' }, { start: 61.25, end: 3661.001, text: 'Fin' }, { start: 2, end: 3, text: ' ' }]);
  assert.match(srt, /^1\n00:00:00,000 --> 00:00:01,500\nHola\n/);
  assert.match(srt, /2\n00:01:01,250 --> 01:01:01,001\nFin/);
  assert.doesNotMatch(srt, /\n3\n/);
});

test('prepStageLabel maps VoiceStudio prep events to Spanish stages with increasing progress', () => {
  const order = ['download_start', 'extract_start', 'extract_done', 'demucs_start', 'demucs_done', 'scene_start', 'scene_done'];
  let last = -1;
  for (const type of order) {
    const mapped = pipelines.prepStageLabel({ type });
    assert.ok(mapped && mapped.stage && mapped.progress > last, type);
    last = mapped.progress;
  }
  assert.equal(pipelines.prepStageLabel({ type: 'ping' }), null);
});

test('translate.parseLines accepts JSON object, fenced JSON and numbered fallback', () => {
  const asJson = translate.parseLines('{"lines":[{"n":1,"text":"Hola"},{"n":2,"text":"Adiós"}]}', 2);
  assert.equal(asJson.get(1), 'Hola');
  assert.equal(asJson.get(2), 'Adiós');
  const fenced = translate.parseLines('Claro:\n```json\n{"lines":[{"n":1,"text":"Hola"}]}\n```', 1);
  assert.equal(fenced.get(1), 'Hola');
  const numbered = translate.parseLines('1. Hola\n2) Adiós', 2);
  assert.equal(numbered.get(2), 'Adiós');
  assert.equal(translate.parseLines('{"lines":[{"n":9,"text":"x"}]}', 2).size, 0);
});

test('translation defaults to the local NLLB engine only (zero cost) and the provider list is env-configurable', () => {
  assert.deepEqual(translate.DEFAULT_PROVIDERS, ['nllb']);
  assert.deepEqual(translate.translateProviders({ env: {} }), ['nllb']);
  assert.deepEqual(translate.translateProviders({ env: { VOICESTUDIO_TRANSLATE_PROVIDERS: 'nllb,llm' } }), ['nllb', 'llm']);
  assert.deepEqual(translate.translateProviders({ env: { VOICESTUDIO_TRANSLATE_PROVIDERS: 'llm, NLLB, bogus' } }), ['llm', 'nllb']);
  assert.deepEqual(translate.translateProviders({ env: { VOICESTUDIO_TRANSLATE_PROVIDERS: 'bogus' } }), ['nllb']);
});

test('translateSegments uses VoiceStudio NLLB by default, never touching an LLM, and short-circuits same language', async () => {
  const segments = [{ id: 'a', text: 'Hello' }];
  let llmCalls = 0;
  const fetchImpl = async (url, init) => {
    assert.match(url, /\/dub\/translate$/);
    const payload = JSON.parse(init.body);
    assert.equal(payload.provider, 'nllb');
    assert.equal(payload.target_lang, 'es');
    // Real VoiceStudio 0.5.1 response shape (verified in prod 2026-09-05).
    return new Response(JSON.stringify({ translated: [{ id: 'a', text: 'Hola' }], target_lang: 'es', source_lang: 'en', quality_used: 'fast' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const out = await translate.translateSegments(segments, { targetLanguage: 'Spanish', env: {}, clientFactory: () => { llmCalls += 1; return null; } }, { env: { VOICESTUDIO_URL: 'http://vs.test' }, fetchImpl });
  assert.equal(out.engine, 'nllb');
  assert.equal(out.segments[0].text, 'Hola');
  assert.equal(llmCalls, 0, 'the paid LLM ladder must not be consulted by default');
  // An empty/unknown body must surface as a failure, never as a silent "untranslated" dub.
  const emptyFetch = async () => new Response(JSON.stringify({ target_lang: 'es' }), { status: 200, headers: { 'content-type': 'application/json' } });
  await assert.rejects(
    () => translate.translateSegments(segments, { targetLanguage: 'Spanish', env: {}, clientFactory: () => null }, { env: { VOICESTUDIO_URL: 'http://vs.test' }, fetchImpl: emptyFetch }),
    (err) => err.code === 'TRANSLATE_FAILED' && /no devolvió líneas/.test(err.message),
  );
  const same = await translate.translateSegments(segments, { targetLanguage: 'en', sourceLanguage: 'English', env: {}, clientFactory: () => null });
  assert.equal(same.engine, 'same-language');
});

test('translateSegments can opt into the LLM ladder as a fallback and keeps original text for lines the model dropped', async () => {
  const segments = [{ id: 'a', text: 'Hello' }, { id: 'b', text: 'World' }, { id: 'c', text: '' }];
  const fakeClient = { chat: { completions: { create: async () => ({ choices: [{ message: { content: '{"lines":[{"n":1,"text":"Hola"}]}' } }] }) } } };
  const failingFetch = async () => new Response(JSON.stringify({ detail: 'nllb down' }), { status: 503, headers: { 'content-type': 'application/json' } });
  const out = await translate.translateSegments(segments, { targetLanguage: 'Spanish', sourceLanguage: 'en', env: { VOICESTUDIO_TRANSLATE_PROVIDERS: 'nllb,llm' }, clientFactory: () => fakeClient }, { env: { VOICESTUDIO_URL: 'http://vs.test' }, fetchImpl: failingFetch });
  assert.equal(out.engine, 'sira-llm');
  assert.match(out.warning, /nllb/);
  assert.deepEqual(out.segments, [{ id: 'a', text: 'Hola' }, { id: 'b', text: 'World' }, { id: 'c', text: '' }]);
  await assert.rejects(
    () => translate.translateSegments(segments, { targetLanguage: 'Spanish', env: {}, clientFactory: () => fakeClient }, { env: { VOICESTUDIO_URL: 'http://vs.test' }, fetchImpl: failingFetch }),
    (err) => err.code === 'TRANSLATE_FAILED' && /nllb down/.test(err.message),
  );
});

test('chat persistence builders produce renderable artifacts and video snapshots', () => {
  const artifact = chatPersistence.buildAudioArtifact({ id: 'x', filename: 'libro.m4b', mime: 'audio/mp4', format: 'm4b', sizeBytes: 10, downloadUrl: '/api/elevenlabs/audio/x.m4b', prompt: 'p', kind: 'audiobook' });
  assert.equal(artifact.category, 'audio');
  assert.equal(artifact.model, 'Sira Voz');
  const state = chatPersistence.buildAudioArtifactState({ goal: 'g', label: 'Audiolibro generado', artifact, tool: 'generate_audiobook', finalText: 'ok' });
  assert.equal(state.done, true);
  assert.equal(state.artifacts[0], artifact);
  assert.equal(state.steps[0].toolCalls[0].tool, 'generate_audiobook');
  const block = chatPersistence.agentTaskStateBlock(state);
  assert.match(block, /^```agent-task-state\n/);
  const snapshot = chatPersistence.buildVideoFileSnapshot({ filename: 'd.mp4', originalName: 'clip-es.mp4', sizeBytes: 5, url: '/api/video/watch/d.mp4', durationSeconds: 12 });
  assert.equal(snapshot.mimeType, 'video/mp4');
  assert.equal(snapshot.url, '/api/video/watch/d.mp4');
  assert.equal(snapshot.mediaMeta.durationSeconds, 12);
});

/** The jobs of a studio, and what their chats (one per person: «chat-u1») were told. */
function studio(saved = []) {
  const rows = new Map(saved.map((row) => [row.id, { ...row }]));
  const said = [];
  const matching = ({ id, userId, status }) => [...rows.values()].filter((row) => (!id || row.id === id) &&
    (!userId || row.userId === userId) && (!status || status.in.includes(row.status)));
  const client = {
    voiceStudioJob: {
      async create({ data }) { const row = { id: `j${rows.size + 1}`, ...data, createdAt: new Date(), updatedAt: new Date() }; rows.set(row.id, row); return { ...row }; },
      async findFirst({ where }) { const [row] = matching(where); return row ? { ...row } : null; },
      async findMany({ where }) { return matching(where).map((row) => ({ ...row })); },
      async count({ where }) { return matching(where).length; },
      async updateMany({ where, data }) { const found = matching(where); for (const row of found) Object.assign(row, data); return { count: found.length }; },
    },
    chat: {
      async findFirst({ where }) { return where.id === `chat-${where.userId}` ? { id: where.id } : null; },
      async update() {},
    },
    message: { async create({ data }) { said.push(data); return { id: `m${said.length}` }; } },
  };
  return { client, said, queue: createJobQueue({ client, env: { VOICESTUDIO_JOB_CONCURRENCY: '1' }, logger: { warn() {}, error() {} } }) };
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

test('job queue runs one job at a time, persists progress and hides private paths', async () => {
  const { queue, said } = studio();
  const order = [];
  let releaseFirst;
  const first = queue.enqueue({
    userId: 'u1', chatId: 'chat-u1', kind: 'dub', title: 'a',
    runner: async (ctx) => {
      order.push('first-start');
      await ctx.progress({ stage: 'transcribiendo', progress: 30 });
      await new Promise((resolve) => { releaseFirst = resolve; });
      return { kind: 'dub', filename: 'a.mp4', __private: { outputPath: '/srv/a.mp4' } };
    },
  });
  const second = queue.enqueue({ userId: 'u1', kind: 'audiobook', runner: async () => { order.push('second-start'); return { kind: 'audiobook' }; } });
  const [j1, j2] = await Promise.all([first, second]);
  assert.equal(j1.status, JOB_STATUS.QUEUED);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(order, ['first-start']);
  const running = await queue.get('u1', j1.id);
  assert.equal(running.status, JOB_STATUS.RUNNING);
  assert.equal(running.stage, 'transcribiendo');
  assert.equal(running.progress, 30);
  assert.equal(await queue.activeCount('u1'), 2);
  releaseFirst();
  await new Promise((r) => setTimeout(r, 20));
  const done = await queue.get('u1', j1.id);
  assert.equal(done.status, JOB_STATUS.DONE);
  assert.equal(done.progress, 100);
  assert.equal(done.result.filename, 'a.mp4');
  assert.equal(done.result.__private, undefined, 'server paths never reach the browser');
  const raw = await queue.getRow('u1', j1.id);
  assert.equal(raw.result.__private.outputPath, '/srv/a.mp4');
  assert.deepEqual(order, ['first-start', 'second-start']);
  assert.equal((await queue.get('u1', j2.id)).status, JOB_STATUS.DONE);
  assert.equal(await queue.get('u2', j1.id), null, 'other users cannot read the job');
  assert.deepEqual(said, [], 'the work itself delivers its file to the chat');
});

test('job queue marks a failing runner as failed and cancels queued jobs', async () => {
  const { queue, said } = studio();
  let release;
  const blocker = await queue.enqueue({ userId: 'u', kind: 'dub', runner: () => new Promise((resolve) => { release = resolve; }) });
  const failing = await queue.enqueue({ userId: 'u', chatId: 'chat-u', kind: 'dub', runner: async () => { throw new Error('boom'); } });
  const cancelled = await queue.enqueue({ userId: 'u', chatId: 'chat-u', kind: 'audiobook', runner: async () => assert.fail('it never starts') });
  const c = await queue.cancel('u', cancelled.id);
  assert.equal(c.status, JOB_STATUS.CANCELLED);
  release({});
  await settled();
  assert.equal((await queue.get('u', blocker.id)).status, JOB_STATUS.DONE);
  const f = await queue.get('u', failing.id);
  assert.equal(f.status, JOB_STATUS.FAILED);
  assert.equal(f.error, 'boom');
  assert.equal((await queue.get('u', cancelled.id)).status, JOB_STATUS.CANCELLED);
  assert.deepEqual(said.map(({ chatId, role, content }) => [chatId, role, content]), [
    ['chat-u', 'ASSISTANT', 'El audiolibro se detuvo. No se entregó ningún archivo.'],
    ['chat-u', 'ASSISTANT', 'El doblaje no se pudo terminar. Vuelve a pedirlo desde Voz.'],
  ], 'the cause of a failure is not for the chat');
});

test('Stop ends a running job at once, and what it still does changes nothing', async () => {
  const { queue, said } = studio();
  let job;
  const { id } = await queue.enqueue({ userId: 'u', chatId: 'chat-u', kind: 'dub', runner: (ctx) => new Promise((resolve) => { job = { ...ctx, resolve }; }) });
  await settled();
  assert.equal((await queue.cancel('u', id)).status, JOB_STATUS.CANCELLED);
  assert.equal(job.signal.aborted, true);
  assert.equal(await queue.activeCount('u'), 0, 'another one can be asked for');
  await job.progress({ stage: 'exportando', progress: 92 });
  job.resolve({ filename: 'late.mp4' });
  await settled();
  const { status, stage, result } = await queue.get('u', id);
  assert.deepEqual([status, stage, result], [JOB_STATUS.CANCELLED, 'cancelado', null]);
  assert.equal(said.length, 1);
  assert.equal((await queue.cancel('u', id)).status, JOB_STATUS.CANCELLED);
  assert.equal(said.length, 1, 'a second Stop says nothing new');
});

test('a job cut by a restart ends, tells its chat and lets its person ask again', async () => {
  const left = (id, userId, kind, status) => ({ id, userId, chatId: `chat-${userId}`, kind, status });
  const { queue, said } = studio([left('a', 'ana', 'dub', 'running'), left('b', 'leo', 'audiobook', 'queued'), left('c', 'ana', 'dub', 'done')]);
  const mine = await queue.enqueue({ userId: 'eva', chatId: 'chat-eva', kind: 'dub', runner: () => new Promise(() => {}) });
  assert.equal(await queue.recoverInterruptedJobs(), 2);
  assert.equal(await queue.activeCount('ana'), 0);
  const job = await queue.get('leo', 'b');
  assert.deepEqual([job.status, job.stage], [JOB_STATUS.FAILED, 'interrumpido']);
  assert.equal((await queue.get('ana', 'c')).status, JOB_STATUS.DONE);
  assert.equal(await queue.activeCount('eva'), 1, 'one of this process goes on');
  assert.deepEqual(said.map(({ chatId, content, metadata }) => [chatId, content, metadata.voiceStudioJobId]), [
    ['chat-ana', 'El doblaje se cortó porque el servidor se reinició. Vuelve a pedirlo desde Voz.', 'a'],
    ['chat-leo', 'El audiolibro se cortó porque el servidor se reinició. Vuelve a pedirlo desde Voz.', 'b'],
  ]);
  assert.equal(await queue.recoverInterruptedJobs(), 0);
  // One left by a process that nobody closed can still be stopped.
  const orphan = studio([left('d', 'ana', 'dub', 'running')]);
  assert.equal((await orphan.queue.cancel('ana', 'd')).status, JOB_STATUS.CANCELLED);
  assert.equal(orphan.said.length, 1);
  assert.ok(mine.id);
});
