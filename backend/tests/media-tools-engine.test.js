/**
 * Tests for the engine-backed media tools in visual-media-tools.js:
 *   - generate_image → image-engine.generateImage (model pass-through,
 *     provider surfaced in the result, failure propagation)
 *   - edit_image → image-engine.editImage (source resolution from explicit
 *     URL / ctx.fileIds / last chat image, error guidance when no image)
 *   - generate_video model parameter resolved via the fal video catalog
 *
 * Fully offline: the engine and heavy deps are stubbed via require.cache.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');

const SERVICE_DIR = path.resolve(__dirname, '../src/services');
const AGENTS_DIR = path.resolve(__dirname, '../src/services/agents');

// ── Stubs (must be registered before loading visual-media-tools) ─────────

require.cache[require.resolve('openai')] = {
  exports: class FakeOpenAI {
    constructor() {
      this.chat = { completions: { create: async () => ({ choices: [{ message: { content: 'ok' } }] }) } };
    }
  },
};

require.cache[require.resolve(path.join(SERVICE_DIR, 'ai-service'))] = {
  exports: { generateImage: async () => 'unused' },
};

require.cache[require.resolve(path.join(SERVICE_DIR, 'viz-generator'))] = { exports: {} };

require.cache[require.resolve(path.join(AGENTS_DIR, 'code-sandbox'))] = {
  exports: { run: async () => ({ ok: true, stdout: 'done', stderr: '', exitCode: 0 }) },
};

require.cache[require.resolve(path.join(AGENTS_DIR, 'agent-task-persistence'))] = {
  exports: { saveSnapshot: async () => {}, loadSnapshot: async () => null },
};

// Capturing engine stub.
const engineCalls = { generate: [], edit: [] };
let engineGenerateResult = null;
let engineEditResult = null;
let engineCanEdit = () => true;
require.cache[require.resolve(path.join(SERVICE_DIR, 'media/image-engine'))] = {
  exports: {
    canEditImage: (spec) => engineCanEdit(spec),
    generateImage: async (spec) => {
      engineCalls.generate.push(spec);
      return engineGenerateResult || {
        ok: true,
        images: [{ b64: Buffer.from('generated').toString('base64'), mime: 'image/png' }],
        provider: 'openai',
        model: spec.model || 'gpt-image-2',
        attempts: [],
      };
    },
    editImage: async (spec) => {
      engineCalls.edit.push(spec);
      return engineEditResult || {
        ok: true,
        images: [{ b64: Buffer.from('edited').toString('base64'), mime: 'image/png' }],
        provider: 'gemini',
        model: 'gemini-2.5-flash-image',
        attempts: [],
      };
    },
  },
};

const ARTIFACT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'media-tools-test-'));
process.env.AGENT_ARTIFACT_DIR = ARTIFACT_DIR;

const { VISUAL_MEDIA_TOOLS } = require(path.join(AGENTS_DIR, 'visual-media-tools'));

function tool(name) { return VISUAL_MEDIA_TOOLS.find((t) => t.name === name); }

function fakeCtx(overrides = {}) {
  const events = [];
  return {
    userId: 'user-1',
    chatId: 'chat-1',
    signal: new AbortController().signal,
    onEvent: (e) => { events.push(e); },
    ...overrides,
    _events: events,
  };
}

test.beforeEach(() => {
  engineCalls.generate.length = 0;
  engineCalls.edit.length = 0;
  engineGenerateResult = null;
  engineEditResult = null;
  engineCanEdit = () => true;
});

// ── generate_image ────────────────────────────────────────────────────────

test('generate_image passes the requested model through to the engine', async () => {
  const ctx = fakeCtx();
  const r = await tool('generate_image').execute(
    { prompt: 'un perro', model: 'fal-ai/flux/schnell', aspectRatio: 'wide', quality: 'hd' },
    ctx
  );
  assert.equal(r.ok, true);
  assert.equal(engineCalls.generate.length, 1);
  assert.equal(engineCalls.generate[0].model, 'fal-ai/flux/schnell');
  assert.equal(engineCalls.generate[0].aspectRatio, '16:9');
  assert.equal(engineCalls.generate[0].quality, 'hd');
  assert.equal(r.provider, 'openai');
  assert.ok(r.filename.endsWith('.png'));
  assert.ok(ctx._events.some((e) => e.type === 'file_artifact'));
});

test('generate_image without model lets the engine pick the provider', async () => {
  const r = await tool('generate_image').execute({ prompt: 'a cat' }, fakeCtx());
  assert.equal(r.ok, true);
  assert.equal(engineCalls.generate[0].model, undefined);
});

test('generate_image surfaces the engine failure, without the raw errors of its attempts', async () => {
  engineGenerateResult = { ok: false, error: 'todo caído', attempts: [{ provider: 'openai', ok: false, error: 'x' }] };
  const ctx = fakeCtx();
  const r = await tool('generate_image').execute({ prompt: 'x' }, ctx);
  assert.equal(r.ok, false);
  assert.match(r.error, /todo caído/);
  assert.equal(r.attempts, undefined);
  const fail = ctx._events.find((e) => e.type === 'tool_output' && e.ok === false);
  assert.ok(fail, 'should emit a failing tool_output event');
});

test('generate_image does not invent a new scene for "la misma imagen pero vertical"', async () => {
  const prisma = {
    file: { findMany: async () => [], findFirst: async () => null },
    message: { findMany: async () => [] },
  };
  const r = await tool('generate_image').execute(
    { prompt: 'ahora la misma imagen pero vertical porfavor' },
    fakeCtx({ prisma })
  );
  assert.equal(engineCalls.generate.length, 0, 'must not call generateImage');
  assert.equal(r.ok, false);
  assert.match(r.error, /No encontré la imagen/);
});

// ── edit_image ────────────────────────────────────────────────────────────

test('edit_image edits from an explicit data: URL', async () => {
  const ctx = fakeCtx();
  const dataUrl = `data:image/png;base64,${Buffer.from('source-image').toString('base64')}`;
  const r = await tool('edit_image').execute(
    { instruction: 'quita el fondo', imageUrl: dataUrl },
    ctx
  );
  assert.equal(r.ok, true);
  assert.equal(engineCalls.edit.length, 1);
  // The spoken instruction is kept verbatim as the base and scoped with a
  // preservation clause so the background removal keeps the subject intact.
  assert.ok(engineCalls.edit[0].prompt.startsWith('quita el fondo'), 'provider prompt keeps the user instruction first');
  assert.match(engineCalls.edit[0].prompt, /sujeto principal sin cambios/);
  assert.equal(engineCalls.edit[0].imageBuffer.toString(), 'source-image');
  assert.equal(r.provider, 'gemini');
  assert.ok(ctx._events.some((e) => e.type === 'file_artifact'));
});

test('edit_image resolves the image attached to the message (ctx.fileIds)', async () => {
  const tmpImage = path.join(ARTIFACT_DIR, 'uploaded.png');
  fs.writeFileSync(tmpImage, 'attached-bytes');
  const record = { id: 'f-img', userId: 'user-1', mimeType: 'image/png', path: tmpImage, filename: 'uploaded.png' };
  let revalidated = 0;
  const prisma = {
    file: {
      findMany: async ({ where }) => {
        assert.deepEqual(where, { id: { in: ['f-img'] }, userId: 'user-1', deletedAt: null });
        return [record];
      },
      findFirst: async ({ where }) => {
        assert.deepEqual(where, { id: 'f-img', userId: 'user-1', deletedAt: null });
        revalidated += 1;
        return record;
      },
    },
    message: { findMany: async () => [] },
  };
  const ctx = fakeCtx({ prisma, fileIds: ['f-img'] });
  const r = await tool('edit_image').execute({ instruction: 'ponle un sombrero' }, ctx);
  assert.equal(r.ok, true);
  assert.equal(revalidated, 1, 'must revalidate the owned, visible reference before reading bytes');
  assert.equal(engineCalls.edit.length, 1);
  assert.equal(engineCalls.edit[0].imageBuffer.toString(), 'attached-bytes');
});

test('edit_image rejects an attachment that disappears after reference discovery', async () => {
  const tmpImage = path.join(ARTIFACT_DIR, 'disappeared.png');
  fs.writeFileSync(tmpImage, 'bytes-no-longer-authorized');
  let revalidated = 0;
  const prisma = {
    file: {
      findMany: async ({ where }) => {
        assert.deepEqual(where, { id: { in: ['f-img'] }, userId: 'user-1', deletedAt: null });
        return [{ id: 'f-img', userId: 'user-1', mimeType: 'image/png', path: tmpImage }];
      },
      findFirst: async ({ where }) => {
        assert.deepEqual(where, { id: 'f-img', userId: 'user-1', deletedAt: null });
        revalidated += 1;
        return null;
      },
    },
    message: { findMany: async () => [{ files: [{ type: 'image', fileId: 'unrelated-image' }] }] },
  };
  const ctx = fakeCtx({ prisma, fileIds: ['f-img'] });
  const r = await tool('edit_image').execute({ instruction: 'ponle un sombrero' }, ctx);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'image_source_required');
  assert.equal(revalidated, 1);
  assert.equal(engineCalls.edit.length, 0, 'must not edit stale bytes or an unrelated historical image');
  assert.equal(engineCalls.generate.length, 0, 'must not silently create a substitute image');
  assert.equal(ctx._events.some((event) => event.type === 'file_artifact'), false);
});

test('edit_image falls back to the most recent image in the chat', async () => {
  const tmpImage = path.join(ARTIFACT_DIR, 'generated.png');
  fs.writeFileSync(tmpImage, 'last-chat-image');
  const prisma = {
    file: {
      findMany: async () => [],
      findFirst: async ({ where }) => (
        where.id === 'file-9'
          ? { id: 'file-9', mimeType: 'image/png', path: tmpImage, filename: 'generated.png' }
          : null
      ),
    },
    message: {
      findMany: async () => [
        { files: JSON.stringify([{ type: 'image', fileId: 'file-9', url: '/uploads/images/x.png' }]) },
      ],
    },
  };
  const ctx = fakeCtx({ prisma });
  const r = await tool('edit_image').execute({ instruction: 'hazla blanco y negro' }, ctx);
  assert.equal(r.ok, true);
  assert.equal(engineCalls.edit[0].imageBuffer.toString(), 'last-chat-image');
});

test('edit_image returns clear guidance when no source image exists', async () => {
  const prisma = {
    file: { findMany: async () => [], findFirst: async () => null },
    message: { findMany: async () => [] },
  };
  const r = await tool('edit_image').execute({ instruction: 'quita el fondo' }, fakeCtx({ prisma }));
  assert.equal(r.ok, false);
  assert.match(r.error, /No encontré la imagen/);
  assert.equal(engineCalls.edit.length, 0);
});

test('edit_image requires an instruction', async () => {
  const r = await tool('edit_image').execute({ instruction: '   ' }, fakeCtx());
  assert.equal(r.ok, false);
});

test('generate_image understands spoken framing ("vertical") without explicit args', async () => {
  const ctx = fakeCtx();
  const r = await tool('generate_image').execute({ prompt: 'dame una imagen vertical de un perro' }, ctx);
  assert.equal(r.ok, true);
  assert.equal(engineCalls.generate[0].aspectRatio, '3:4');
  assert.equal(r.frame, '3:4');
  assert.match(engineCalls.generate[0].prompt, /Image framing requirement/);
});

test('generate_image keeps explicit args over spoken context', async () => {
  const r = await tool('generate_image').execute(
    { prompt: 'una imagen vertical de un perro', aspectRatio: 'square' },
    fakeCtx()
  );
  assert.equal(r.ok, true);
  assert.equal(engineCalls.generate[0].aspectRatio, '1:1');
});

test('edit_image scopes "cambia el cielo" to the target and preserves the rest', async () => {
  const dataUrl = `data:image/png;base64,${Buffer.from('source-image').toString('base64')}`;
  const r = await tool('edit_image').execute(
    { instruction: 'en la imagen cambia el cielo a un atardecer naranja', imageUrl: dataUrl },
    fakeCtx()
  );
  assert.equal(r.ok, true);
  assert.match(r.editTarget, /cielo/);
  assert.match(engineCalls.edit[0].prompt, /cielo/);
  assert.match(engineCalls.edit[0].prompt, /conserva el resto de la imagen exactamente igual/);
});

test('edit_image honours an explicit selection box', async () => {
  const png = await require('sharp')({ create: { width: 32, height: 32, channels: 4, background: 'red' } }).png().toBuffer();
  const dataUrl = `data:image/png;base64,${png.toString('base64')}`;
  engineEditResult = { ok: true, images: [{ b64: png.toString('base64') }], model: 'gpt-image-2', provider: 'openai' };
  const r = await tool('edit_image').execute(
    {
      instruction: 'cambia el color',
      imageUrl: dataUrl,
      target: 'la camiseta',
      selection: { x: 0, y: 0, width: 100, height: 50 },
    },
    fakeCtx()
  );
  assert.equal(r.ok, true);
  assert.equal(r.editTarget, 'la camiseta');
  assert.deepEqual(r.editSelection, { kind: 'box', x: 0, y: 0, width: 100, height: 50 });
  assert.match(engineCalls.edit[0].prompt, /fuera de esa región/);
});

test('generate_image passes an explicit count through to the engine', async () => {
  engineGenerateResult = {
    ok: true,
    images: [1, 2, 3].map((i) => ({ b64: Buffer.from(`generated-${i}`).toString('base64'), mime: 'image/png' })),
    provider: 'openai',
    model: 'gpt-image-2',
    attempts: [],
  };
  const ctx = fakeCtx();
  const r = await tool('generate_image').execute({ prompt: 'un perro', count: 3 }, ctx);
  assert.equal(r.ok, true);
  assert.equal(engineCalls.generate[0].n, 3);
  assert.equal(r.requestedImages, 3);
  assert.equal(r.deliveredImages, 3);
  assert.equal(r.images.length, 3);
  // Back-compat: the first artifact is also exposed at the top level.
  assert.equal(r.filename, r.images[0].filename);
  assert.equal(r.downloadUrl, r.images[0].downloadUrl);
  assert.equal(ctx._events.filter((e) => e.type === 'file_artifact').length, 3);
});

test('generate_image fills count from the spoken prompt when no explicit count', async () => {
  const r = await tool('generate_image').execute({ prompt: 'dame 3 imágenes estilo anime de gatos' }, fakeCtx());
  assert.equal(r.ok, true);
  assert.equal(engineCalls.generate[0].n, 3);
  assert.equal(r.requestedImages, 3);
});

test('generate_image clamps count to 1..5', async () => {
  await tool('generate_image').execute({ prompt: 'x', count: 99 }, fakeCtx());
  assert.equal(engineCalls.generate[0].n, 5);
  await tool('generate_image').execute({ prompt: 'x', count: 0 }, fakeCtx());
  assert.equal(engineCalls.generate[1].n, 1);
});

// ── edit_image security hardening ─────────────────────────────────────────

test('edit_image blocks path traversal through /uploads URLs', async () => {
  const prisma = {
    file: { findMany: async () => [], findFirst: async () => null },
    message: { findMany: async () => [] },
  };
  const r = await tool('edit_image').execute(
    { instruction: 'x', imageUrl: '/uploads/../../../../etc/passwd' },
    fakeCtx({ prisma })
  );
  assert.equal(r.ok, false);
  assert.equal(engineCalls.edit.length, 0, 'no edit call should happen for an escaped path');
});

test('edit_image blocks SSRF to private / metadata addresses', async () => {
  const prisma = {
    file: { findMany: async () => [], findFirst: async () => null },
    message: { findMany: async () => [] },
  };
  for (const target of ['http://169.254.169.254/latest/meta-data/', 'http://127.0.0.1:5000/admin', 'http://localhost/x.png']) {
    const r = await tool('edit_image').execute({ instruction: 'x', imageUrl: target }, fakeCtx({ prisma }));
    assert.equal(r.ok, false, `should not fetch ${target}`);
  }
  assert.equal(engineCalls.edit.length, 0);
});

test('edit_image last-chat-image lookup filters by owner (no IDOR)', async () => {
  const seenWheres = [];
  const prisma = {
    file: {
      findMany: async () => [],
      findFirst: async ({ where }) => { seenWheres.push(where); return null; },
    },
    message: {
      findMany: async () => [
        { files: JSON.stringify([{ type: 'image', fileId: 'someone-elses-file' }]) },
      ],
    },
  };
  const r = await tool('edit_image').execute({ instruction: 'x' }, fakeCtx({ prisma }));
  assert.equal(r.ok, false);
  assert.ok(seenWheres.length > 0, 'should query the file record');
  for (const where of seenWheres) {
    assert.equal(where.userId, 'user-1', 'every file lookup must be owner-scoped');
  }
});

// ── generate_video model resolution ──────────────────────────────────────

test('generate_video resolves a cataloged fal model and builds its payload', async () => {
  process.env.FAL_KEY = 'fal-test';
  const subscribed = [];
  require.cache[require.resolve('@fal-ai/client')] = {
    exports: {
      fal: {
        config: () => {},
        subscribe: async (endpoint, opts) => {
          subscribed.push({ endpoint, input: opts.input });
          return { data: { video: { url: 'https://fal.example/video.mp4' } } };
        },
      },
    },
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, arrayBuffer: async () => Buffer.from('mp4-bytes') });
  try {
    const ctx = fakeCtx();
    const r = await tool('generate_video').execute(
      { prompt: 'un dron sobre el mar', duration: 6, aspectRatio: '16:9', model: 'fal-ai/veo3/fast' },
      ctx
    );
    assert.equal(r.ok, true);
    assert.equal(subscribed.length, 1);
    assert.equal(subscribed[0].endpoint, 'fal-ai/veo3/fast');
    assert.equal(subscribed[0].input.aspect_ratio, '16:9');
    assert.equal(r.model, 'fal-ai/veo3/fast');
    assert.equal(r.generationType, 'text-to-video');
    assert.equal(r.mime, 'video/mp4');
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.FAL_KEY;
    delete require.cache[require.resolve('@fal-ai/client')];
  }
});

/** A maker of videos: what it was paid for, and the clip that it always gives. */
function videoMaker(t) {
  const clip = Buffer.from('the finished clip');
  const inputs = [];
  process.env.FAL_KEY = 'fal-test';
  require.cache[require.resolve('@fal-ai/client')] = {
    exports: { fal: { config: () => {}, subscribe: async (_endpoint, { input }) => { inputs.push(input); return { data: { video: { url: 'https://fal.example/clip.mp4' } } }; } } },
  };
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, arrayBuffer: async () => clip }));
  t.after(() => { delete process.env.FAL_KEY; delete require.cache[require.resolve('@fal-ai/client')]; });
  return { clip, inputs };
}

test('generate_video delivers an animated GIF when the person asked for one', async (t) => {
  // The GIF itself is made for real in video-ends-in-chat.test.js.
  const { clip, inputs } = videoMaker(t);
  const toGif = t.mock.method(require('../src/services/media/video-gif'), 'gifOf', async () => ({ buffer: Buffer.from('GIF89a of the clip'), mimeType: 'image/gif' }));
  const made = async (userQuery) => {
    const ctx = fakeCtx({ userQuery });
    const result = await tool('generate_video').execute({ prompt: 'a cat dances' }, ctx);
    const { artifact } = ctx._events.find(({ type }) => type === 'file_artifact');
    return [result.mime, artifact.format, path.extname(artifact.filename), inputs.at(-1).generate_audio];
  };
  // A GIF has no sound, so none is paid for.
  assert.deepEqual(await made('un gif de un gato bailando'), ['image/gif', 'gif', '.gif', false]);
  assert.deepEqual(toGif.mock.calls.map((call) => String(call.arguments[0])), [String(clip)]);
  assert.deepEqual(await made('un video de un gato bailando'), ['video/mp4', 'mp4', '.mp4', true]);
});

test('generate_video makes the GIF of a video that the person sent from that video, and pays for none', async (t) => {
  const { inputs } = videoMaker(t);
  const videoGif = require('../src/services/media/video-gif');
  t.mock.method(videoGif, 'gifOf', async () => ({ buffer: Buffer.from('GIF89a of a new one'), mimeType: 'image/gif' }));
  let give = async () => ({ buffer: Buffer.from('GIF89a of theirs'), mimeType: 'image/gif' });
  const own = t.mock.method(videoGif, 'gifOfFile', (...args) => give(...args));
  const refuse = (code, forPerson) => { give = async () => { throw Object.assign(new Error('x'), { code, forPerson }); }; };
  const ctx = fakeCtx({ fileIds: ['trip'] });
  const ask = (userQuery) => tool('generate_video').execute({ prompt: 'a trip' }, Object.assign(ctx, { userQuery }));

  const theirs = await ask('haz un gif de los primeros 3 segundos');
  assert.deepEqual([theirs.ok, theirs.mime, path.extname(theirs.filename)], [true, 'image/gif', '.gif']);
  assert.deepEqual(own.mock.calls[0].arguments, [{ prompt: 'haz un gif de los primeros 3 segundos' }, ctx]);
  refuse('gif_part_missing', 'El video dura 3 s. Di qué parte quieres en GIF.');
  assert.deepEqual(await ask('un gif del segundo 30 al 35'), { ok: false, error: 'El video dura 3 s. Di qué parte quieres en GIF.' });
  assert.equal(inputs.length, 0);
  // Beside something that is no video, or when a new one is asked for, it is made as always.
  refuse('MEDIA_FILE_NOT_FOUND');
  assert.equal((await ask('haz un gif de este video')).ok, true);
  assert.equal((await ask('un gif de un gato bailando')).ok, true);
  assert.deepEqual([inputs.length, own.mock.callCount()], [2, 3]);
});

test('image picker context overrides inferred tool model and survives artifact metadata', async () => {
  const ctx = fakeCtx({ imageModel: 'openai/gpt-image-2', imageProvider: 'openrouter', imageQuality: '4K', prisma: { chat: { findFirst: async () => ({ id: 'chat-1' }) }, message: { findMany: async () => [] } } });
  const generated = await tool('generate_image').execute({ prompt: 'beach', model: 'other-model', quality: 'standard' }, ctx);
  assert.equal(generated.ok, true);
  assert.equal(engineCalls.generate[0].model, ctx.imageModel);
  assert.equal(engineCalls.generate[0].provider, ctx.imageProvider);
  assert.equal(engineCalls.generate[0].quality, ctx.imageQuality);
  const meta = JSON.parse(fs.readFileSync(path.join(ARTIFACT_DIR, `${generated.id}.json`), 'utf8'));
  assert.equal(meta.model, ctx.imageModel); assert.equal(meta.version, 1);
  engineEditResult = { ok: true, images: [{ b64: Buffer.from('next-pixels').toString('base64') }], provider: 'openrouter', model: ctx.imageModel, attempts: [] };
  const edited = await tool('edit_image').execute({ instruction: 'cambia el cielo', fileId: `artifact:${generated.id}`, model: 'wrong' }, ctx);
  assert.equal(edited.ok, true, edited.error);
  assert.equal(engineCalls.edit[0].model, ctx.imageModel); assert.equal(engineCalls.edit[0].provider, ctx.imageProvider);
  const editMeta = JSON.parse(fs.readFileSync(path.join(ARTIFACT_DIR, `${edited.id}.json`), 'utf8'));
  assert.equal(editMeta.parentFileId, `artifact:${generated.id}`);
  assert.equal(editMeta.rootFileId, `artifact:${generated.id}`); assert.equal(editMeta.version, 2);
});

// ── Image context: fresh attachment ⇒ reference-guided edit ───────────────

function attachmentPrisma(records, { history = [] } = {}) {
  const byId = Object.fromEntries(records.map((record) => [record.id, record]));
  return {
    file: {
      findMany: async ({ where }) => {
        assert.equal(where.userId, 'user-1');
        assert.equal(where.deletedAt, null);
        return where.id.in.map((id) => byId[id]).filter(Boolean);
      },
      findFirst: async ({ where }) => {
        assert.equal(where.userId, 'user-1');
        return byId[where.id] || null;
      },
    },
    message: { findMany: async () => history },
  };
}

test('generate_image with a fresh image attachment routes to edit_image with the attachment pixels', async () => {
  const tmpImage = path.join(ARTIFACT_DIR, 'reference-upload.png');
  fs.writeFileSync(tmpImage, 'reference-pixels');
  const prisma = attachmentPrisma([{ id: 'img-1', userId: 'user-1', mimeType: 'image/png', path: tmpImage, filename: 'reference-upload.png' }]);
  const ctx = fakeCtx({ prisma, fileIds: ['img-1'], fileMetadata: [{ id: 'img-1', mimeType: 'image/png', name: 'reference-upload.png' }], hasImageAttachment: true });
  const r = await tool('generate_image').execute({ prompt: 'genera una imagen como esta pero con fondo azul' }, ctx);
  assert.equal(r.ok, true, r.error);
  assert.equal(engineCalls.generate.length, 0, 'the text-only generator must not drop the reference pixels');
  assert.equal(engineCalls.edit.length, 1);
  assert.equal(engineCalls.edit[0].imageBuffer.toString(), 'reference-pixels');
  assert.match(engineCalls.edit[0].prompt, /referencia|reference/i);
  assert.equal(engineCalls.edit[0].aspectRatio, null, 'a plain edit keeps the source frame');
  const artifactEvent = ctx._events.find((e) => e.type === 'file_artifact');
  assert.ok(artifactEvent);
  assert.equal(artifactEvent.artifact.prompt, 'genera una imagen como esta pero con fondo azul');
});

test('generate_image with only a PDF attached still generates a new image', async () => {
  const ctx = fakeCtx({ fileIds: ['doc-1'], fileMetadata: [{ id: 'doc-1', mimeType: 'application/pdf', name: 'brief.pdf' }] });
  const r = await tool('generate_image').execute({ prompt: 'un gato astronauta' }, ctx);
  assert.equal(r.ok, true);
  assert.equal(engineCalls.generate.length, 1);
  assert.equal(engineCalls.edit.length, 0);
});

test('generate_image with an image attachment and a non-editing model reports image_edit_unsupported without switching models', async () => {
  engineCanEdit = () => false;
  const ctx = fakeCtx({ imageModel: 'fal-ai/flux/schnell', imageProvider: 'fal', fileIds: ['img-1'], fileMetadata: [{ id: 'img-1', mimeType: 'image/png' }] });
  const r = await tool('generate_image').execute({ prompt: 'hazme un logo con este logo' }, ctx);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'image_edit_unsupported');
  // Display-name policy: never a raw id, a provider slug or OpenRouter in copy.
  assert.doesNotMatch(r.error, /fal-ai|\/|openrouter|gpt-image-1|gemini-2\.5/i);
  assert.match(r.error, /El modelo de imagen seleccionado no permite editar imágenes/);
  assert.match(r.error, /GPT Image o Gemini Flash Image/);
  assert.match(r.error, /sin adjuntar imágenes/);
  assert.equal(engineCalls.generate.length, 0);
  assert.equal(engineCalls.edit.length, 0);
  // With a catalog row the picker's display name is used.
  const prisma = { aiModel: { findFirst: async ({ where }) => (where.name === 'fal-ai/flux/schnell' ? { name: 'fal-ai/flux/schnell', displayName: 'Flux Schnell', provider: 'fal' } : null) }, file: { findMany: async () => [] } };
  const named = await tool('generate_image').execute({ prompt: 'hazme un logo con este logo' }, fakeCtx({ ...ctx, prisma }));
  assert.match(named.error, /^Flux Schnell no permite editar imágenes/);
  assert.doesNotMatch(named.error, /fal-ai/);
});

test('generate_image → edit_image redirect marks the tool that ran, so the finalize gate credits edit_image', async () => {
  const ctx = fakeCtx({ fileIds: ['img-1'], fileMetadata: [{ id: 'img-1', mimeType: 'image/png' }], prisma: attachmentPrisma([
    { id: 'img-1', userId: 'user-1', mimeType: 'image/png', path: (() => { const p = path.join(ARTIFACT_DIR, 'redirect-src.png'); fs.writeFileSync(p, 'src'); return p; })(), filename: 'redirect-src.png' },
  ]) });
  const r = await tool('generate_image').execute({ prompt: 'genera un banner con este logo' }, ctx);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.executedTool, 'edit_image');
  assert.equal(engineCalls.edit.length, 1);
  assert.equal(engineCalls.generate.length, 0);
  // «banner» frames the deliverable: 16:9 travels to the editor.
  assert.equal(engineCalls.edit[0].aspectRatio, '16:9');
  const { successfulToolCalls } = require(path.join(AGENTS_DIR, 'agentic-execution-profile'));
  const counts = successfulToolCalls([{ actions: [{ tool: 'generate_image', observation: r }] }]);
  assert.equal(counts.get('edit_image'), 1);
  assert.equal(counts.get('generate_image'), undefined);
});

test('generate_image ignores ids the loop recovered from history (no redirect)', async () => {
  const ctx = fakeCtx({ fileIds: ['old'], recoveredFileIds: ['old'], hasImageAttachment: true });
  const r = await tool('generate_image').execute({ prompt: 'una playa al atardecer' }, ctx);
  assert.equal(r.ok, true);
  assert.equal(engineCalls.generate.length, 1);
  assert.equal(engineCalls.edit.length, 0);
});

test('edit_image failure envelope carries the engine code and names the selected model', async () => {
  engineEditResult = { ok: false, code: 'image_edit_unsupported', error: 'El modelo seleccionado no permite esta edición.', attempts: [] };
  const dataUrl = `data:image/png;base64,${Buffer.from('source-image').toString('base64')}`;
  const ctx = fakeCtx({ imageModel: 'grok-2-image' });
  const r = await tool('edit_image').execute({ instruction: 'quita el fondo', imageUrl: dataUrl }, ctx);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'image_edit_unsupported');
  assert.doesNotMatch(r.error, /grok-2-image|gpt-image-1|gemini-2\.5|\//);
  assert.match(r.error, /El modelo de imagen seleccionado no permite editar imágenes/);
  assert.match(r.error, /Hace falta un modelo de edición de imágenes activo, como GPT Image o Gemini Flash Image/);
  engineEditResult = { ok: false, code: 'E_PROVIDER', error: 'fallo del proveedor', attempts: [{ ok: false }] };
  const r2 = await tool('edit_image').execute({ instruction: 'quita el fondo', imageUrl: dataUrl }, fakeCtx());
  assert.equal(r2.code, 'E_PROVIDER');
  assert.equal(r2.error, 'fallo del proveedor');
  // NO_PROVIDER (credentials missing for a model that CAN edit) keeps the
  // engine's own copy instead of telling the user to pick the model they picked.
  engineEditResult = { ok: false, code: 'NO_PROVIDER', error: 'El modelo seleccionado no está disponible.', attempts: [] };
  const r3 = await tool('edit_image').execute({ instruction: 'quita el fondo', imageUrl: dataUrl }, fakeCtx({ imageModel: 'gpt-image-1' }));
  assert.equal(r3.code, 'NO_PROVIDER');
  assert.equal(r3.error, 'El modelo seleccionado no está disponible.');
});

test('edit_image with no resolvable source returns the image_source_required code', async () => {
  const prisma = { file: { findMany: async () => [], findFirst: async () => null }, message: { findMany: async () => [] } };
  const r = await tool('edit_image').execute({ instruction: 'quita el fondo' }, fakeCtx({ prisma }));
  assert.equal(r.ok, false);
  assert.equal(r.code, 'image_source_required');
  assert.match(r.error, /No encontré la imagen/);
});

test('edit_image: a pinned non-attachment fileId stays the canvas even with a previous-image cue', async () => {
  const chosen = path.join(ARTIFACT_DIR, 'chosen-older.png'); fs.writeFileSync(chosen, 'chosen-pixels');
  const newest = path.join(ARTIFACT_DIR, 'newest-generated.png'); fs.writeFileSync(newest, 'newest-pixels');
  const logo = path.join(ARTIFACT_DIR, 'logo-2.png'); fs.writeFileSync(logo, 'logo-pixels');
  const prisma = attachmentPrisma([
    { id: 'chosen', userId: 'user-1', mimeType: 'image/png', path: chosen, filename: 'chosen-older.png' },
    { id: 'newest', userId: 'user-1', mimeType: 'image/png', path: newest, filename: 'newest-generated.png' },
    { id: 'logo', userId: 'user-1', mimeType: 'image/png', path: logo, filename: 'logo-2.png' },
  ], { history: [{ files: JSON.stringify([{ type: 'image', fileId: 'newest' }]) }, { files: JSON.stringify([{ type: 'image', fileId: 'chosen' }]) }] });
  const ctx = fakeCtx({ prisma, fileIds: ['logo'], userQuery: 'ponle este logo a la primera imagen' });
  const r = await tool('edit_image').execute({ instruction: 'ponle el logo', fileId: 'chosen', referenceFileIds: ['logo'] }, ctx);
  assert.equal(r.ok, true, r.error);
  assert.equal(engineCalls.edit[0].imageBuffer.toString(), 'chosen-pixels', 'the pinned image is the canvas');
  assert.deepEqual(engineCalls.edit[0].referenceImages.map((image) => image.buffer.toString()), ['logo-pixels']);
});

test('edit_image on a plain edit keeps the source frame and records the real ratio in the lineage', async () => {
  const png = await require('sharp')({ create: { width: 160, height: 90, channels: 4, background: 'blue' } }).png().toBuffer();
  const dataUrl = `data:image/png;base64,${png.toString('base64')}`;
  const ctx = fakeCtx();
  const r = await tool('edit_image').execute({ instruction: 'cambia el cielo a rosa', imageUrl: dataUrl }, ctx);
  assert.equal(r.ok, true, r.error);
  assert.equal(engineCalls.edit[0].aspectRatio, '16:9', 'the editor is asked for the canvas of the picture');
  const meta = JSON.parse(fs.readFileSync(path.join(ARTIFACT_DIR, `${r.id}.json`), 'utf8'));
  assert.equal(meta.aspectRatio, '16:9');
  assert.equal(ctx._events.find((e) => e.type === 'file_artifact').artifact.aspectRatio, '16:9');
  assert.equal(ctx._events.find((e) => e.type === 'file_artifact').artifact.prompt, 'cambia el cielo a rosa');
  const ignored = await tool('edit_image').execute({ instruction: 'cambia el cielo a rosa', imageUrl: dataUrl, aspectRatio: 'portrait' }, fakeCtx());
  assert.equal(ignored.ok, true);
  assert.equal(engineCalls.edit[1].aspectRatio, '16:9', 'an LLM aspectRatio on a plain edit is ignored');
  engineEditResult = { ok: true, images: [{ b64: png.toString('base64') }], provider: 'gemini', model: 'gemini-2.5-flash-image', attempts: [] };
  const spoken = await tool('edit_image').execute({ instruction: 'hazla vertical', imageUrl: dataUrl }, fakeCtx());
  assert.equal(spoken.ok, true, spoken.error);
  assert.equal(engineCalls.edit[2].aspectRatio, '3:4', 'a spoken frame still reframes');
});

test('edit_image "ponle este logo a la imagen anterior" keeps the chat image as canvas and the upload as reference', async () => {
  const previous = path.join(ARTIFACT_DIR, 'previous-generated.png');
  fs.writeFileSync(previous, 'previous-chat-image');
  const logo = path.join(ARTIFACT_DIR, 'logo-upload.png');
  fs.writeFileSync(logo, 'logo-pixels');
  const prisma = attachmentPrisma([
    { id: 'file-9', userId: 'user-1', mimeType: 'image/png', path: previous, filename: 'previous-generated.png' },
    { id: 'logo', userId: 'user-1', mimeType: 'image/png', path: logo, filename: 'logo-upload.png' },
  ], { history: [{ files: JSON.stringify([{ type: 'image', fileId: 'file-9', url: '/uploads/images/x.png' }]) }] });
  const ctx = fakeCtx({ prisma, fileIds: ['logo'], userQuery: 'ponle este logo a la imagen anterior' });
  const r = await tool('edit_image').execute({ instruction: 'ponle el logo', fileId: 'logo' }, ctx);
  assert.equal(r.ok, true, r.error);
  assert.equal(engineCalls.edit.length, 1);
  assert.equal(engineCalls.edit[0].imageBuffer.toString(), 'previous-chat-image');
  assert.deepEqual(engineCalls.edit[0].referenceImages.map((image) => image.buffer.toString()), ['logo-pixels']);
  assert.equal(engineCalls.edit[0].aspectRatio, null, '«logo» is a visual type, not a spoken frame');
  assert.deepEqual(r.referenceFileIds, ['file-9', 'logo']);
});

test('edit_image with two attachments: the photo is the canvas, the logo the material, and the editor is told so', async () => {
  const logo = path.join(ARTIFACT_DIR, 'two-logo.png'); fs.writeFileSync(logo, 'logo-pixels');
  const foto = path.join(ARTIFACT_DIR, 'two-foto.jpg'); fs.writeFileSync(foto, 'foto-pixels');
  const prisma = attachmentPrisma([
    { id: 'logo', userId: 'user-1', mimeType: 'image/png', path: logo, filename: 'two-logo.png', originalName: 'logo.png' },
    { id: 'foto', userId: 'user-1', mimeType: 'image/jpeg', path: foto, filename: 'two-foto.jpg', originalName: 'foto.jpg' },
  ]);
  // Upload order puts the logo first; nobody pinned a canvas.
  const ctx = fakeCtx({ prisma, fileIds: ['logo', 'foto'], userQuery: 'ponle este logo a la foto, arriba a la derecha' });
  const r = await tool('edit_image').execute({ instruction: 'ponle este logo a la foto, arriba a la derecha' }, ctx);
  assert.equal(r.ok, true, r.error);
  assert.equal(engineCalls.edit.length, 1);
  assert.equal(engineCalls.edit[0].imageBuffer.toString(), 'foto-pixels', 'the photo is the canvas');
  assert.deepEqual(engineCalls.edit[0].referenceImages.map((image) => image.buffer.toString()), ['logo-pixels']);
  assert.match(engineCalls.edit[0].prompt, /La imagen 1 \(«foto\.jpg»\) es el lienzo que se edita; la imagen 2 \(«logo\.png»\) es material/);
  assert.deepEqual(r.referenceFileIds, ['foto', 'logo']);
  assert.ok(ctx._events.some((e) => e.type === 'tool_output' && /Lienzo: foto\.jpg; material: logo\.png/.test(e.preview || '')), 'the timeline shows the roles');
  // A pinned fileId is the canvas whatever the pictures look like.
  engineCalls.edit.length = 0;
  const pinned = await tool('edit_image').execute({ instruction: 'ponle este logo a la foto', fileId: 'logo', referenceFileIds: ['foto'] }, fakeCtx({ prisma, fileIds: ['logo', 'foto'] }));
  assert.equal(pinned.ok, true, pinned.error);
  assert.equal(engineCalls.edit[0].imageBuffer.toString(), 'logo-pixels');
  assert.match(engineCalls.edit[0].prompt, /La imagen 1 \(«logo\.png»\) es el lienzo/);
});

test('edit_image: a document + a logo with the clitic cue keeps the chat\'s previous image as canvas (task-runner ctx without metadata)', async () => {
  const previous = path.join(ARTIFACT_DIR, 'prev-shirt.png'); fs.writeFileSync(previous, 'shirt-pixels');
  const logo = path.join(ARTIFACT_DIR, 'cl2-logo.png'); fs.writeFileSync(logo, 'logo-pixels');
  const brief = path.join(ARTIFACT_DIR, 'brief.pdf'); fs.writeFileSync(brief, 'pdf-bytes');
  const prisma = attachmentPrisma([
    { id: 'shirt', userId: 'user-1', mimeType: 'image/png', path: previous, filename: 'prev-shirt.png', originalName: 'camiseta.png' },
    { id: 'logo', userId: 'user-1', mimeType: 'image/png', path: logo, filename: 'cl2-logo.png', originalName: 'logo.png' },
    { id: 'brief', userId: 'user-1', mimeType: 'application/pdf', path: brief, filename: 'brief.pdf', originalName: 'brief.pdf' },
  ], { history: [{ files: JSON.stringify([{ type: 'image', fileId: 'shirt' }]) }] });
  // The agent-task runner's tool ctx carries ids only: one picture + one PDF is ONE picture.
  const r = await tool('edit_image').execute({ instruction: 'ponle este logo a la camiseta' }, fakeCtx({ prisma, fileIds: ['brief', 'logo'] }));
  assert.equal(r.ok, true, r.error);
  assert.equal(engineCalls.edit[0].imageBuffer.toString(), 'shirt-pixels', 'the previous image is the canvas');
  assert.deepEqual(engineCalls.edit[0].referenceImages.map((image) => image.buffer.toString()), ['logo-pixels']);
  assert.match(engineCalls.edit[0].prompt, /La imagen 1 \(«camiseta\.png»\) es el lienzo que se edita; la imagen 2 \(«logo\.png»\) es material/, 'the history canvas is certain: roles clause with the user\'s own file names');
});

test('edit_image: ties and compositions get no placement clause and no «Lienzo» row; English requests get the English clause', async () => {
  const a = path.join(ARTIFACT_DIR, 'tie-a.jpg'); fs.writeFileSync(a, 'a-pixels');
  const b = path.join(ARTIFACT_DIR, 'tie-b.jpg'); fs.writeFileSync(b, 'b-pixels');
  const prisma = attachmentPrisma([
    { id: 'a', userId: 'user-1', mimeType: 'image/jpeg', path: a, filename: 'tie-a.jpg', originalName: 'a.jpg' },
    { id: 'b', userId: 'user-1', mimeType: 'image/jpeg', path: b, filename: 'tie-b.jpg', originalName: 'b.jpg' },
  ]);
  const meta = [{ id: 'a', mimeType: 'image/jpeg', name: 'a.jpg' }, { id: 'b', mimeType: 'image/jpeg', name: 'b.jpg' }];
  const tie = fakeCtx({ prisma, fileIds: ['a', 'b'], fileMetadata: meta, userQuery: 'cambia el fondo de esta foto por este paisaje' });
  const r1 = await tool('edit_image').execute({ instruction: 'cambia el fondo de esta foto por este paisaje' }, tie);
  assert.equal(r1.ok, true, r1.error);
  assert.equal(engineCalls.edit[0].imageBuffer.toString(), 'a-pixels', 'no evidence: upload order');
  assert.doesNotMatch(engineCalls.edit[0].prompt, /es el lienzo/);
  assert.ok(!tie._events.some((e) => /Lienzo:/.test(e.preview || '')), 'no roles row on a coin toss');
  engineCalls.edit.length = 0;
  const collage = fakeCtx({ prisma, fileIds: ['a', 'b'], fileMetadata: meta, userQuery: 'haz un collage con estas dos fotos' });
  await tool('edit_image').execute({ instruction: 'haz un collage con estas dos fotos' }, collage);
  assert.doesNotMatch(engineCalls.edit[0].prompt, /es el lienzo|is the canvas/);
  engineCalls.edit.length = 0;
  const logo = path.join(ARTIFACT_DIR, 'en-logo.png'); fs.writeFileSync(logo, 'logo-pixels');
  const prismaEn = attachmentPrisma([
    { id: 'logo', userId: 'user-1', mimeType: 'image/png', path: logo, filename: 'en-logo.png', originalName: 'logo.png' },
    { id: 'a', userId: 'user-1', mimeType: 'image/jpeg', path: a, filename: 'tie-a.jpg', originalName: 'photo.jpg' },
  ]);
  const en = fakeCtx({ prisma: prismaEn, fileIds: ['logo', 'a'], fileMetadata: [{ id: 'logo', mimeType: 'image/png' }, { id: 'a', mimeType: 'image/jpeg' }], userQuery: 'put this logo on the photo' });
  const r3 = await tool('edit_image').execute({ instruction: 'put this logo on the photo' }, en);
  assert.equal(r3.ok, true, r3.error);
  assert.equal(engineCalls.edit[0].imageBuffer.toString(), 'a-pixels');
  assert.match(engineCalls.edit[0].prompt, /Input image 1 \(«photo\.jpg»\) is the canvas to edit; input image 2 \(«logo\.png»\) is material/);
});

test('edit_image pivots implicit chat-history follow-ups on generation-only models (FLUX 1.1 Pro) to Visual-DNA locked generateImage while still rejecting explicit fileId edits', async () => {
  engineCanEdit = () => false;
  const catPng = await require('sharp')({ create: { width: 64, height: 64, channels: 4, background: '#92400e' } }).png().toBuffer();
  const catPath = path.join(ARTIFACT_DIR, 'flux-cat-turn1.png');
  fs.writeFileSync(catPath, catPng);

  const history = [
    {
      files: JSON.stringify([{
        type: 'image',
        fileId: 'flux-cat-1',
        prompt: 'crea una imagen de un gato',
        aspectRatio: '1:1',
        version: 1,
      }]),
    },
  ];
  const filesById = {
    'flux-cat-1': { id: 'flux-cat-1', userId: 'user-1', mimeType: 'image/png', path: catPath, filename: 'generated-cat.png' },
  };
  const prisma = {
    chat: { findFirst: async () => ({ id: 'chat-1', userId: 'user-1', deletedAt: null }) },
    file: {
      findMany: async () => [],
      findFirst: async ({ where }) => filesById[where.id] || null,
    },
    message: { findMany: async () => history },
  };

  // Turn 2: implicit chat-history continuation ("el gato de color celeste") on FLUX 1.1 Pro.
  const ctx2 = fakeCtx({
    prisma,
    imageModel: 'fal-ai/flux-pro/v1.1',
    imageProvider: 'fal',
    userQuery: 'el gato de color celeste',
  });
  const r2 = await tool('edit_image').execute({ instruction: 'el gato de color celeste' }, ctx2);
  assert.equal(r2.ok, true, r2.error);
  assert.equal(engineCalls.edit.length, 0, 'generation-only model never calls pixel editImage');
  assert.equal(engineCalls.generate.length, 1, 'pivots cleanly to generateImage');
  assert.equal(engineCalls.generate[0].model, 'fal-ai/flux-pro/v1.1', 'keeps user selected model');
  assert.equal(engineCalls.generate[0].provider, 'fal');
  assert.equal(engineCalls.generate[0].pinned, true, 'no other version answers for the model that was named');
  assert.match(engineCalls.generate[0].prompt, /#7DD3FC/);
  assert.equal(r2.parentFileId, 'flux-cat-1');

  const meta2 = JSON.parse(fs.readFileSync(path.join(ARTIFACT_DIR, `${r2.id}.json`), 'utf8'));
  assert.ok(Array.isArray(meta2.activeOverrides) && meta2.activeOverrides.some((o) => o.id === 'sky_blue'));

  // Turn 3: "quiero el gato como portada de Facebook" -> 16:9 + cumulative sky-blue state!
  history.unshift({
    files: JSON.stringify([{
      type: 'image',
      fileId: `artifact:${r2.id}`,
      prompt: 'el gato de color celeste',
      aspectRatio: '1:1',
      version: 2,
      rootFileId: 'flux-cat-1',
      visualDna: meta2.visualDna,
      activeOverrides: meta2.activeOverrides,
    }]),
  });
  const ctx3 = fakeCtx({
    prisma,
    imageModel: 'fal-ai/flux-pro/v1.1',
    imageProvider: 'fal',
    userQuery: 'quiero el gato como portada de Facebook',
  });
  const r3 = await tool('edit_image').execute({ instruction: 'quiero el gato como portada de Facebook' }, ctx3);
  assert.equal(r3.ok, true, r3.error);
  assert.equal(engineCalls.generate.length, 2);
  assert.equal(engineCalls.generate[1].aspectRatio, '16:9');
  assert.match(engineCalls.generate[1].prompt, /#7DD3FC/, 'retains Turn 2 sky-blue override');

  // Explicit fileId edit on FLUX 1.1 Pro STILL returns image_edit_unsupported!
  engineEditResult = { ok: false, code: 'image_edit_unsupported', error: 'El modelo seleccionado no permite esta edición.' };
  const explicit = await tool('edit_image').execute(
    { instruction: 'quita el fondo', fileId: 'flux-cat-1' },
    fakeCtx({ prisma, imageModel: 'fal-ai/flux-pro/v1.1', imageProvider: 'fal' })
  );
  assert.equal(explicit.ok, false);
  assert.equal(explicit.code, 'image_edit_unsupported');
});
