'use strict';

// Execute the actual canonical HTTP handler with offline boundaries. Loading
// the entire AI router would boot unrelated services; this fixture isolates
// only the registered /generate-image handler, not a rewritten implementation.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { EventEmitter } = require('node:events');
const sharp = require('sharp');
const { resolveImageOperation } = require('../src/services/media/image-input-selection');
const { prepareEditCanvas, finishEditCanvas, paintSides } = require('../src/services/media/image-edit-canvas');
const { paintedShape, mostPictures } = require('../src/services/media/image-engine');
const pictureFormats = require('../src/services/media/picture-format');
const { pictureFrame } = require('../src/services/media/picture-card');
const pictureSet = require('../src/services/media/picture-set');
const pictureSheet = require('../src/services/media/picture-sheet');
const { classifyImageGenError } = require('../src/services/image-error-classifier');
const { chatTitleAfter } = require('../src/services/chat-title');
const { checkPaidTokenCap } = require('../src/services/plan-quota');
const { streamControlKey } = require('../src/services/ai/stream-control');
const { whoSees } = require('./helpers/picture-questions');
const routeFile = path.resolve(__dirname, '../src/routes/ai.js');
const routeSource = fsSync.readFileSync(routeFile, 'utf8');
const routeStart = routeSource.indexOf("router.post(\n  '/generate-image',");
const routeEnd = routeSource.indexOf('// Add this route after the existing generate-image route', routeStart);
const saverStart = routeSource.indexOf('async function saveBase64Image(');
/** The files that the route keeps of one picture, by its own function. */
async function filesKept(picture, options) {
  const kept = [];
  const save = vm.runInNewContext(`(${routeSource.slice(saverStart, routeSource.indexOf('\n}\n', saverStart) + 2)})`, {
    Buffer, sharp, require: createRequire(routeFile), LARGEST_PICTURE_BASE64: Infinity, stripImageDataUrl: (data) => data,
    normalizeImageAspectRatio: (ratio) => ratio, IMAGE_ASPECT_RATIOS: { '1:1': { width: 1, height: 1 } },
    saveMadeFile: async (file) => { kept.push(file); return { url: '/uploads/images/kept' }; },
  }, { filename: routeFile });
  await save(picture.toString('base64'), 'owner', 'a picture', '1:1', options);
  return kept;
}
const fixtureDir = fs.mkdtemp(path.join(os.tmpdir(), 'image-handler-'));
after(async () => fs.rm(await fixtureDir, { recursive: true, force: true }));
const image = (color, width = 8, height = 4) => sharp({ create: { width, height, channels: 4, background: color } }).png().toBuffer();

async function harness({ source = true, picture = null, painted = null, catalog = [], chatOwned = true, editable = true, stateful = false, user = {}, references = [], pictures = {}, documents = {}, sourceAspect = '16:9', history = null, refuse = {}, reader = null, writer = null, before = null, remembers = true } = {}) {
  const sourceBytes = picture || await image('#de2070'); const outputBytes = await image('#1040fa');
  const dir = await fixtureDir;
  const sourcePath = path.join(dir, 'source.png'); await fs.writeFile(sourcePath, sourceBytes);
  const calls = { generate: [], edit: [], saves: [], made: [], messages: [], reads: 0 };
  const liveHistory = Array.isArray(history) ? [...history] : [];
  const records = source ? { beach: { id: 'beach', filename: 'generated-beach.png', mimeType: 'image/png', path: sourcePath } } : {};
  for (const id of references) records[id] = { id, filename: `${id}.png`, mimeType: 'image/png', path: sourcePath };
  for (const [id, buffer] of Object.entries(pictures)) {
    const own = path.join(dir, `${id}.png`); await fs.writeFile(own, buffer);
    records[id] = { id, filename: `${id}.png`, originalName: `${id}.png`, mimeType: 'image/png', path: own };
  }
  for (const [id, doc] of Object.entries(documents)) {
    records[id] = {
      id,
      originalName: doc.originalName || `${id}.pdf`,
      filename: doc.filename || `${id}.pdf`,
      mimeType: doc.mimeType || 'application/pdf',
      extractedText: doc.extractedText || '',
    };
  }
  const refusal = (spec) => (typeof refuse === 'function' ? refuse(spec) : refuse[spec.model]);
  const sizedBytesFor = async (aspectRatio, color = '#1040fa') => {
    if (!stateful) return outputBytes;
    if (aspectRatio === '16:9') return image(color, 32, 18);
    if (aspectRatio === '9:16') return image(color, 18, 32);
    if (aspectRatio === '3:4') return image(color, 18, 24);
    return image(color, 16, 16);
  };
  // Another chat of the person, where a picture was sent (picture-memory.js).
  if (before) {
    const logoPath = path.join(dir, 'logo.png'); await fs.writeFile(logoPath, await image(before.color));
    records.logo = { id: 'logo', filename: 'logo.png', originalName: 'logo.png', mimeType: 'image/png', path: logoPath };
  }
  const prisma = {
    $queryRawUnsafe: async (_sql, _userId, chats) => (before && chats.includes('shop') ? [{
      chatId: 'shop', chatTitle: 'Tienda', role: 'USER', content: 'este es mi logo', timestamp: new Date(Date.now() - 86_400_000),
      files: JSON.stringify([{ id: 'logo', name: 'logo.png', type: 'image/png', url: '/uploads/owner/logo.png' }]),
    }] : []),
    chat: { findFirst: async () => chatOwned ? { id: 'chat', title: 'Image' } : null, findMany: async () => [{ id: 'chat' }, { id: 'shop' }], update: async () => ({}) },
    file: {
      findFirst: async ({ where }) => records[where.id] || null,
      findMany: async ({ where }) => where.id.in.map((id) => records[id]).filter(Boolean),
    },
    message: {
      findFirst: async () => null,
      findMany: async () => { calls.reads++; if (stateful) return liveHistory; if (history) return history; return source ? [
        { files: [{ type: 'application/pdf', id: 'document' }] },
        { files: [{ type: 'image/png', fileId: 'beach', version: 2, ...(sourceAspect ? { aspectRatio: sourceAspect } : {}), rootFileId: 'original' }] },
      ] : []; },
      create: async ({ data }) => {
        calls.messages.push(data);
        if (stateful && data.files) liveHistory.unshift({ role: data.role, content: data.content, files: data.files });
        return { id: `message-${calls.messages.length}` };
      },
    },
    aiModel: { findMany: async () => catalog, findUnique: async ({ where } = {}) => ({ name: where?.name || 'gpt-image-2', provider: editable ? 'OpenAI' : 'Fal', isActive: true, type: 'IMAGE' }) },
  };
  let handler;
  const streamControllers = new Map();
  const chain = new Proxy(() => {}, { get: () => () => chain });
  const context = {
    router: { post: (_path, ...args) => { handler = args.at(-1); } },
    body: () => chain, authenticateToken: () => {}, requirePaidPlan: () => () => {},
    validationResult: () => ({ isEmpty: () => true }),
    chatTitleAfter, streamControllers, streamControlKey,
    require: createRequire(routeFile), sharp, pictureFormats, pictureSet, pictureSheet, pictureFrame, Buffer, AbortController, setTimeout, clearTimeout, setInterval, clearInterval,
    console: { log() {}, warn() {}, error() {} },
    honorPickerModel: (model, { provider }) => ({ model, provider }), isGrokImageModelName: (model) => /^grok-/.test(model || ''),
    normalizeImageAspectRatio: (ratio) => ratio || '1:1', normalizeImageQuality: (quality) => quality || '2K', normalizeImageCount: (count) => Math.min(pictureSet.LARGEST_SET, Number(count) || 1),
    promptWithImageAspectRatio: (prompt) => prompt,
    modelSyncService: { ensureStaticCatalogModels: async () => [], STATIC_CATALOG_MEMO_MS: 0 },
    checkPaidTokenCap, prisma, resolveImageOperation, prepareEditCanvas, finishEditCanvas, paintSides,
    ADMIN_MANAGED_IMAGE_MODEL_NAMES: new Set(), isActiveGrokImageModel: ({ name }) => /^grok-/.test(name),
    isVerifiedChatImageModelName: () => true, normalizeCatalogModelType: () => ({ type: 'IMAGE' }),
    VERIFIED_CHAT_IMAGE_MODEL_NAMES: new Set(['gpt-image-2', 'fal-ai/flux-pro/v1.1']), publicUploadUrl: (url) => url,
    toImageEngineProvider: (provider) => provider.toLowerCase(), fromImageEngineProvider: (_actual, requested) => requested,
    imageProviderAttemptTimeoutMs: () => 1000,
    pictureReader: async () => reader,
    readAutomaticMemory: async () => remembers,
    pickedModelRuntime: async () => { if (writer instanceof Error) throw writer; return writer; },
    imageEngine: {
      paintedShape,
      mostPictures,
      canEditImage: (spec) => editable && (!spec.background || spec.provider === 'openai'),
      generateImage: async (spec) => {
        calls.generate.push(spec);
        if (refusal(spec)) return { ok: false, error: refusal(spec), code: 'PROVIDER_ERROR', attempts: [{ provider: spec.provider, model: spec.model, error: refusal(spec) }] };
        const bytes = painted ? await painted(spec) : await sizedBytesFor(spec.aspectRatio, '#92400e');
        return { ok: true, images: [{ b64: bytes.toString('base64') }], model: spec.model, provider: spec.provider || 'openai' };
      },
      editImage: async (spec) => {
        calls.edit.push(spec);
        if (refusal(spec)) return { ok: false, error: refusal(spec), code: 'PROVIDER_ERROR', attempts: [{ provider: spec.provider, model: spec.model, error: refusal(spec) }] };
        const bytes = painted ? await painted(spec) : await sizedBytesFor(spec.aspectRatio, '#38bdf8');
        return { ok: true, images: Array.from({ length: spec.n }, () => ({ b64: bytes.toString('base64') })), model: spec.model, provider: spec.provider || 'openai' };
      },
    },
    saveBase64Image: async (b64, userId, prompt, aspectRatio, options) => {
      const buffer = Buffer.from(b64, 'base64'); const { width, height } = await sharp(buffer).metadata();
      calls.saves.push({ buffer, userId, prompt, aspectRatio, options });
      const fileId = `result-${calls.saves.length}`;
      if (stateful) {
        const savedPath = path.join(dir, `${fileId}.png`);
        await fs.writeFile(savedPath, buffer);
        records[fileId] = { id: fileId, filename: `generated-${fileId}.png`, mimeType: 'image/png', path: savedPath };
      }
      return { imageUrl: `/uploads/images/${fileId}.png`, fileId, width, height };
    },
    saveMadeFile: async ({ buffer, ...file }, { name }) => {
      calls.made.push({ buffer, name });
      return { url: `/uploads/images/${name}`, fileId: `made-${calls.made.length}`, name, mimeType: file.mimeType };
    },
    recordApiUsage: async () => ({}), usagePayloadFor: () => ({}), classifyImageGenError,
    isImageAuthFailure: () => false, imageAuthFallbackEnabled: () => false,
    // «Fallos de respuesta» hooks (turn-failures) — advisory, stubbed here.
    turnFailures: { recordGenerationFailure: async () => ({}), recordBlankImagesIfAny: async () => false },
    IMAGE_ASPECT_RATIOS: { '1:1': { width: 1, height: 1 }, '3:4': { width: 3, height: 4 }, '16:9': { width: 16, height: 9 }, '9:16': { width: 9, height: 16 } },
  };
  // The slice runs with these names; the file must declare each of them itself.
  const undeclared = Object.keys(context).filter((name) => !(name in globalThis) && name !== 'require'
    && !new RegExp(`\\b(?:const|let|function)\\s+${name}\\b|\\b(?:const|let)\\s*\\{[^}]*\\b${name}\\b[^}]*\\}`).test(routeSource));
  assert.deepEqual(undeclared, [], 'names that only this harness declares');
  vm.runInNewContext(routeSource.slice(routeStart, routeEnd), context, { filename: routeFile });
  async function request(body) {
    const res = new EventEmitter(); res.statusCode = 200; res.writableEnded = false;
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (payload) => { res.body = payload; res.writableEnded = true; return res; };
    res.writeHead = (code) => { res.statusCode = code; res.headersSent = true; };
    res.flushHeaders = () => {}; res.write = () => {};
    res.end = (payload) => { res.body = payload ? JSON.parse(payload) : null; res.writableEnded = true; };
    await handler({ body: { prompt: 'edit', chatId: 'chat', provider: 'OpenAI', model: 'gpt-image-2', ...body }, user: { id: 'owner', ...user } }, res);
    return res;
  }
  return { request, calls, sourceBytes, streamControllers };
}

test('canonical route uses the same beach for vertical follow-up and stores linked versions', async () => {
  const { request, calls, sourceBytes } = await harness();
  const res = await request({ operation: 'edit', prompt: 'ahora la misma imagen pero vertical porfavor', imageCount: 2, quality: '4K' });
  assert.equal(res.statusCode, 200); assert.ok(!res.body.error, res.body.error);
  // Two versions are two drawings: one that fails does not take the other away.
  assert.deepEqual([calls.generate.length, calls.edit.map(({ n }) => n), calls.saves.length], [0, [1, 1], 2]);
  const spec = calls.edit[0]; assert.equal(spec.model, 'gpt-image-2'); assert.equal(spec.aspectRatio, '3:4'); assert.equal(spec.quality, '4K'); assert.equal(spec.pinned, true, 'the request names the model');
  assert.ok(spec.maskBuffer); assert.equal(calls.saves[0].options.preservePixels, true);
  const file = res.body.files[0]; assert.equal(file.parentFileId, 'beach'); assert.equal(file.rootFileId, 'original'); assert.equal(file.version, 3); assert.equal(file.width / file.height, 3 / 4);
  assert.equal(res.body.messageId, 'message-2'); assert.equal(res.body.chatId, 'chat');
  const kept = await sharp(calls.saves[0].buffer).extract({ left: Math.floor((file.width - 8) / 2), top: Math.floor((file.height - 4) / 2), width: 8, height: 4 }).raw().toBuffer();
  assert.deepEqual(kept, await sharp(sourceBytes).raw().toBuffer());
  assert.equal(JSON.parse(calls.messages[1].files)[0].parentFileId, 'beach');
});

test('the chat keeps what the person asked for; the model also reads the marked zone', async () => {
  const { request, calls } = await harness();
  const res = await request({ operation: 'edit', fileId: 'beach', prompt: 'pon aquí un faro\n\nZona marcada por el usuario: 10 % desde la izquierda', userText: 'pon aquí un faro' });
  assert.ok(!res.body.error, res.body.error);
  assert.match(calls.edit[0].prompt, /Zona marcada por el usuario/);
  assert.equal(calls.messages[0].content, 'pon aquí un faro');
});

// Nobody picks an image model on screen: the browser sends the words alone.
test('a request without a model is drawn by the active one, and an edit by one that edits', async () => {
  const catalog = [
    { id: 'a', name: 'fal-ai/flux-pro/v1.1', provider: 'Fal', type: 'IMAGE', isActive: true },
    { id: 'b', name: 'gpt-image-2', provider: 'OpenAI', type: 'IMAGE', isActive: true },
  ];
  const saved = { FAL_KEY: process.env.FAL_KEY, OPENAI_API_KEY: process.env.OPENAI_API_KEY };
  Object.assign(process.env, { FAL_KEY: 'test-fal-key', OPENAI_API_KEY: 'sk-test' });
  try {
    const { request, calls } = await harness({ catalog });
    const words = { provider: undefined, model: undefined };
    const drawn = await request({ ...words, prompt: 'crea una imagen de un dragón' });
    assert.ok(!drawn.body.error, drawn.body.error);
    assert.equal(calls.generate.at(-1).model, 'fal-ai/flux-pro/v1.1');
    assert.equal(JSON.parse(calls.messages.at(-1).files)[0].model, 'fal-ai/flux-pro/v1.1');
    const edited = await request({ ...words, prompt: 'ponle un sombrero' });
    assert.ok(!edited.body.error, edited.body.error);
    assert.equal(calls.edit.at(-1).model, 'gpt-image-2');
  } finally {
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

// Luis, 2026-12-23: without a selector on screen, a provider out of credit
// must not leave the person without the picture.
test('the next active model draws when the first one has no credit; a named model never changes', async (t) => {
  const billing = require('../src/services/ai/billing-failover');
  const { _resting } = require('../src/services/media/active-image-model');
  const saved = { FAL_KEY: process.env.FAL_KEY, OPENAI_API_KEY: process.env.OPENAI_API_KEY };
  const forget = () => { billing.__resetForTests(); _resting.clear(); };
  Object.assign(process.env, { FAL_KEY: 'test-fal-key', OPENAI_API_KEY: 'sk-test' });
  t.after(() => {
    forget();
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  });
  const catalog = [
    { id: 'a', name: 'fal-ai/flux-pro/v1.1', provider: 'Fal', type: 'IMAGE', isActive: true },
    { id: 'b', name: 'gpt-image-2', provider: 'OpenAI', type: 'IMAGE', isActive: true },
  ];
  const refuse = { 'fal-ai/flux-pro/v1.1': '403 User is locked. Reason: Exhausted balance.' };
  const draw = { provider: undefined, model: undefined, prompt: 'crea una imagen de un dragón' };

  const { request, calls } = await harness({ catalog, refuse });
  const drawn = await request(draw);
  assert.ok(!drawn.body.error, drawn.body.error);
  assert.deepEqual(calls.generate.map(({ model }) => model), ['fal-ai/flux-pro/v1.1', 'gpt-image-2']);
  assert.equal(drawn.body.files[0].model, 'gpt-image-2', 'the picture names the model that drew it');
  assert.equal(JSON.parse(calls.messages.at(-1).files)[0].model, 'gpt-image-2');
  assert.equal(calls.saves.length, 1);

  forget();
  const named = await harness({ catalog, refuse });
  const failed = await named.request({ provider: 'Fal', model: 'fal-ai/flux-pro/v1.1', prompt: draw.prompt });
  assert.ok(failed.body.error);
  assert.deepEqual(named.calls.generate.map(({ model }) => model), ['fal-ai/flux-pro/v1.1']);

  // The words of the person were refused: another provider is not asked to draw them.
  forget();
  const unsafe = await harness({ catalog, refuse: { 'fal-ai/flux-pro/v1.1': '400 Your request was rejected by the safety system' } });
  assert.ok((await unsafe.request(draw)).body.error);
  assert.equal(unsafe.calls.generate.length, 1);

  // Nobody left: the message explains it without asking to pick another model.
  forget();
  const nobody = await harness({ catalog, refuse: { ...refuse, 'gpt-image-2': '429 insufficient_quota: You exceeded your current quota' } });
  const { body } = await nobody.request(draw);
  assert.ok(body.error);
  assert.doesNotMatch(body.error, /elige otro|selector/i);
  assert.equal(nobody.calls.generate.length, 2);
});

test('without an active image model the request says so and charges nothing', async () => {
  const { request, calls } = await harness();
  const res = await request({ provider: undefined, model: undefined, prompt: 'crea una imagen de un dragón' });
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, 'image_model_unavailable');
  assert.equal(calls.generate.length + calls.edit.length + calls.messages.length, 0);
});

test('a picture the chat drew inside an answer is changed by its artifact id, only by its owner', async (t) => {
  const id = 'abcdef123456'; const drawn = await image('#22aa44', 12, 12);
  const previous = process.env.AGENT_ARTIFACT_DIR;
  const dir = process.env.AGENT_ARTIFACT_DIR = path.join(await fixtureDir, 'drawn');
  t.after(() => { if (previous === undefined) delete process.env.AGENT_ARTIFACT_DIR; else process.env.AGENT_ARTIFACT_DIR = previous; });
  const ownedBy = async (ownerUserId) => {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, `${id}-image_abcdef12.png`), drawn);
    await fs.writeFile(path.join(dir, `${id}.json`), JSON.stringify({ id, ownerUserId, chatId: 'the one it was drawn in', filename: 'image_abcdef12.png', mime: 'image/png', storedRelPath: `${id}-image_abcdef12.png` }));
  };
  const change = { operation: 'edit', fileId: `artifact:${id}`, prompt: 'ahora en azul' };
  await ownedBy('owner');
  const mine = await harness({ history: [{ role: 'ASSISTANT', content: `![Un sol](/api/agent/artifact/${id}?name=image_abcdef12.png)`, files: null }] });
  const res = await mine.request(change);
  assert.equal(res.statusCode, 200); assert.ok(!res.body.error, res.body.error);
  assert.equal(mine.calls.generate.length, 0); assert.equal(mine.calls.edit.length, 1);
  assert.deepEqual(mine.calls.edit[0].imageBuffer, drawn);
  assert.equal(res.body.files[0].parentFileId, `artifact:${id}`);
  await ownedBy('somebody');
  const theirs = await harness({ history: [] });
  const refused = await theirs.request(change);
  assert.equal(refused.body.code, 'image_source_required');
  assert.equal(theirs.calls.edit.length + theirs.calls.generate.length, 0, 'nor is another picture changed in its place');
});

test('canonical new generation does not inherit an image from history', async () => {
  const { request, calls } = await harness();
  const res = await request({ prompt: 'crea otra imagen de una ciudad' });
  assert.ok(!res.body.error, res.body.error); assert.equal(calls.generate.length, 1); assert.equal(calls.edit.length, 0); assert.equal(calls.reads, 0);
  assert.equal(res.body.files[0].parentFileId, null); assert.equal(res.body.files[0].version, 1);
});

test('image route preserves paid quota and the canonical superAdmin exemption', async () => {
  for (const isSuperAdmin of [false, true]) {
    const { request, calls } = await harness({ user: { plan: 'PRO', apiUsage: 500, monthlyLimit: 500, isSuperAdmin } });
    const res = await request({ prompt: 'crea otra imagen de una ciudad' });
    assert.equal(res.statusCode, isSuperAdmin ? 200 : 429);
    assert.equal(calls.generate.length, isSuperAdmin ? 1 : 0);
    if (!isSuperAdmin) {
      assert.equal(res.body.error, 'Monthly API limit exceeded');
      assert.deepEqual(res.body.usage, { current: 500, limit: 500 });
      assert.equal(calls.messages.length, 0);
    }
  }
});

test('explicit absent source and absent history fail without generating an unrelated image', async () => {
  for (const setup of [{ source: true }, { source: false }]) {
    const { request, calls } = await harness(setup);
    const res = await request({ operation: 'edit', fileId: setup.source ? 'missing-id' : undefined });
    assert.equal(res.statusCode, 400); assert.equal(res.body.code, 'image_source_required');
    assert.equal(calls.generate.length, 0); assert.equal(calls.edit.length, 0);
  }
});

test('unowned conversation and unsupported selected editor never call a provider', async () => {
  for (const setup of [{ chatOwned: false }, { editable: false }]) {
    const { request, calls } = await harness(setup);
    const res = await request({ operation: 'edit', fileId: 'beach' });
    assert.ok(res.statusCode >= 400); assert.equal(calls.generate.length + calls.edit.length, 0);
  }
});

test('invalid masks fail before provider calls and edits never ignore an explicit source', async () => {
  const { request, calls } = await harness();
  const invalid = await request({ operation: 'edit', fileId: 'beach', maskDataUrl: 'not-a-png' });
  assert.equal(invalid.body.code, 'E_PARAMS');
  const contradictory = await request({ operation: 'generate', fileId: 'beach' });
  assert.equal(contradictory.body.code, 'E_PARAMS');
  assert.equal(calls.generate.length + calls.edit.length, 0);
});

test('remove background binds a real provider transparency parameter and rejects unsupported API before cost', async () => {
  const { request, calls } = await harness();
  const unsupported = await request({ operation: 'edit', fileId: 'beach', background: 'transparent', provider: 'OpenRouter', model: 'openai/gpt-image-2' });
  assert.equal(unsupported.body.code, 'E_PARAMS'); assert.equal(calls.edit.length, 0);
  const supported = await request({ operation: 'edit', fileId: 'beach', background: 'transparent' });
  assert.ok(!supported.body.error); assert.equal(calls.edit[0].background, 'transparent');
  assert.equal(supported.body.files[0].background, 'transparent');
});


test('canonical edit preserves every reference and records source lineage with the explicit reply first', async () => {
  const { request, calls, sourceBytes } = await harness({ references: ['palette', 'logo'] });
  const res = await request({ fileId: 'beach', referenceFileIds: ['palette', 'beach', 'logo'], prompt: 'Usa el logo de la tercera imagen y los colores de la segunda' });
  assert.equal(res.statusCode, 200);
  assert.ok(!res.body.error, res.body.error);
  assert.equal(calls.edit.length, 1);
  assert.equal(calls.generate.length, 0);
  assert.equal(calls.edit[0].referenceImages.length, 2);
  assert.ok(calls.edit[0].referenceImages.every((image) => image.buffer.equals(sourceBytes)));
  assert.equal(res.body.files[0].parentFileId, 'beach');
  assert.deepEqual(Array.from(res.body.files[0].referenceFileIds), ['beach', 'palette', 'logo']);
  assert.deepEqual(JSON.parse(calls.messages[0].files).map((file) => file.fileId), ['palette', 'logo']);
});

test('twenty pictures go in one, also when they are more than a model takes at once', async () => {
  const twenty = Array.from({ length: 20 }, (_, index) => `photo-${index}`);
  const { request, calls } = await harness({ references: twenty });
  const design = await request({ referenceFileIds: twenty, prompt: 'Diseña un anuncio profesional con estas referencias' });
  assert.ok(!design.body.error, design.body.error);
  const [{ referenceImages, prompt }] = calls.edit;
  assert.equal(referenceImages.length, 15, 'sixteen with the one that changes');
  assert.match(prompt, /Image 15: a sheet with 3 pictures, each one with its letter under it\. A, material for it; B, material for it; C, material for it\./);
  assert.match(prompt, /Image 16: a sheet with 3 pictures/);
  assert.equal(design.body.files[0].referenceFileIds.length, 20);
  const sheet = await request({ referenceFileIds: twenty, operation: 'edit', prompt: 'haz un collage con todas' });
  assert.deepEqual([sheet.body.error, sheet.body.files?.[0].processing], [undefined, 'local-sheet']);
  const eight = await harness({ references: twenty.slice(0, 8) });
  assert.ok(!(await eight.request({ referenceFileIds: twenty.slice(0, 8), prompt: 'Diseña un anuncio profesional con estas referencias' })).body.error);
  assert.equal(eight.calls.edit[0].referenceImages.length, 7);
  assert.doesNotMatch(eight.calls.edit[0].prompt, /a sheet with/);
});

/** Whoever sees the pictures says what the lines of `reply` say, and that the result is right. */
const readAs = (reply) => {
  const reader = whoSees({ write: reply, look: 'YES' });
  return { reader, of: (kind) => reader.asked.filter((one) => one.kind === kind).map(({ question }) => question) };
};
const sent = async (buffer) => {
  const { data, info } = await sharp(buffer).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return [[...data.subarray(0, 3)].map((value) => Math.round(value / 64)), info.width, info.height];
};

test('«ponle a la segunda el sombrero de la primera»: the second one changes, and of the first only the hat goes', async () => {
  const pictures = { one: await image('#ff0000', 800, 400), two: await image('#00ff00', 640, 480), three: await image('#0000ff', 100, 100) };
  const { of, reader } = readAs('BASE 2\nUSE 1 30,0,40,50: the straw hat\nThe woman of [2] now wears the straw hat of [1], and everything else of the picture stays exactly as it is.');
  const { request, calls } = await harness({ pictures, reader, source: false });
  const words = 'ponle a la segunda el sombrero de la primera';
  const res = await request({ operation: 'edit', fileId: 'one', referenceFileIds: ['one', 'two', 'three'], prompt: words, ...chatModel });
  assert.ok(!res.body.error, res.body.error);
  const [{ imageBuffer, referenceImages, prompt, canvas, isNew }, ...more] = calls.edit;
  assert.deepEqual([more.length, isNew], [0, undefined]);
  assert.deepEqual([await sent(imageBuffer), { ...canvas }], [[[0, 4, 0], 640, 480], { width: 640, height: 480 }]);
  // The hat, close up and with a little around it.
  assert.deepEqual(await Promise.all(referenceImages.map(({ buffer }) => sent(buffer))), [[[4, 0, 0], 512, 297]]);
  assert.match(prompt, /^The woman of image 1 now wears the straw hat of image 2, and everything else/);
  assert.ok(prompt.includes(`In the person's own words, which may count the pictures in another order: «${words}».`));
  assert.match(prompt, /Image 1: the picture to change\.\nImage 2: the straw hat, taken out of a larger photo: nothing else of it is used\.$/);
  const [{ parentFileId, referenceFileIds }] = res.body.files;
  assert.deepEqual([parentFileId, [...referenceFileIds]], ['two', ['two', 'one']]);
  // It read them in the order they were sent, with the name of each, and whoever looks at the result sees the hat too.
  assert.deepEqual(of('write')[0].user.filter(({ text }) => /^Picture/.test(text)).map(({ text }) => text), ['1 («one.png»), whose colours are red #FF0000', '2 («two.png»), whose colours are lime green #00FF00', '3 («three.png»), whose colours are blue #0000FF'].map((its) => `Picture ${its} (100 %):`));
  assert.ok(of('look')[0].user.some(({ text }) => text === 'the straw hat:'));
});

test('a new picture is made with what several have, and none of them is its canvas', async () => {
  const pictures = { one: await image('#ff0000', 800, 400), two: await image('#00ff00', 640, 480), three: await image('#0000ff', 100, 100) };
  const { reader } = readAs('BASE NEW\nCANVAS 1536x1024\nUSE 1: the grandmother\nUSE 2 10,10,30,80: the boy\nThe grandmother of [1] and the boy of [2] sit side by side on one bench in a park at sunset, under the same warm light.');
  const all = { operation: 'edit', fileId: 'one', referenceFileIds: ['one', 'two', 'three'], ...chatModel };
  const { request, calls } = await harness({ pictures, reader, source: false });
  const res = await request({ ...all, prompt: 'fusiónalas en una sola foto' });
  assert.ok(!res.body.error, res.body.error);
  const [{ imageBuffer, referenceImages, prompt, canvas, isNew }] = calls.edit;
  assert.deepEqual([isNew, { ...canvas }, referenceImages.length], [true, { width: 1536, height: 1024 }, 1]);
  assert.deepEqual((await sent(imageBuffer))[0], [4, 0, 0]);
  assert.match(prompt, /^The grandmother of image 1 and the boy of image 2 sit side by side/);
  assert.match(prompt, /Image 1: the grandmother\.\nImage 2: the boy, taken out of a larger photo/);
  const [{ parentFileId, referenceFileIds, version }] = res.body.files;
  assert.deepEqual([parentFileId, [...referenceFileIds], version], [null, ['one', 'two'], 1]);
  // Two of them: each one takes what it names, and all of it when it names nothing.
  const posters = await harness({ pictures, source: false, reader: readAs('BASE NEW\nOPTIONS\n1. Uno | [1] and [2] side by side over a clear blue sky.\n2. Dos | A dark street with neon signs and rain at midnight.').reader });
  const two = await posters.request({ ...all, prompt: '2 afiches con estas fotos' });
  assert.ok(!two.body.error, two.body.error);
  assert.deepEqual(posters.calls.edit.map((spec) => [spec.isNew, spec.referenceImages.length]).sort(), [[true, 1], [true, 2]]);
  // The format that the person says wins over the one that suits it.
  await request({ ...all, prompt: 'fusiónalas en una sola foto vertical 9:16' });
  assert.equal(calls.edit[1].canvas.width / calls.edit[1].canvas.height, 9 / 16);
});

test('each result of a set is made from its own picture, with what goes in all of them', async () => {
  const pictures = { one: await image('#ff0000', 800, 400), two: await image('#00ff00', 640, 480), cap: await image('#0000ff', 100, 100) };
  const { reader } = readAs('USE 3: the red cap\nSET: The light stays.\n1. Papá | [1] The same man now wears the red cap of [3].\n2. Mamá | [2] The same woman now wears the red cap of [3].');
  const { request, calls } = await harness({ pictures, reader, source: false });
  const res = await request({ operation: 'edit', fileId: 'one', referenceFileIds: ['one', 'two', 'cap'], prompt: 'ponle esta gorra a cada uno', ...chatModel });
  assert.ok(!res.body.error, res.body.error);
  const made = await Promise.all(calls.edit.map(async ({ imageBuffer, referenceImages }) => [(await sent(imageBuffer))[0], (await sent(referenceImages[0].buffer))[0], referenceImages.length]));
  assert.deepEqual(made.sort(), [[[0, 4, 0], [0, 0, 4], 1], [[4, 0, 0], [0, 0, 4], 1]]);
  assert.deepEqual(res.body.files.map(({ title, parentFileId, referenceFileIds }) => [title, parentFileId, [...referenceFileIds]]), [['Papá', 'one', ['one', 'cap']], ['Mamá', 'two', ['two', 'cap']]]);
});

test('references without an explicit fileId select the first reference, never a historical source', async () => {
  const { request, calls } = await harness({ references: ['logo', 'palette'] });
  const res = await request({ referenceFileIds: ['logo', 'palette'], prompt: 'Diseña un anuncio profesional con estas referencias' });
  assert.ok(!res.body.error, res.body.error);
  assert.equal(calls.edit.length, 1);
  assert.equal(res.body.files[0].parentFileId, 'logo');
});

test('an unavailable reference blocks generation before spending or persisting partial results', async () => {
  const { request, calls } = await harness();
  const res = await request({ fileId: 'beach', referenceFileIds: ['beach', 'missing'] });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'image_source_required');
  assert.equal(calls.generate.length + calls.edit.length + calls.saves.length + calls.messages.length, 0);
});

// ── Follow-up context (composer image mode, no fileId) ─────────────────────

test('«cambia el color del logo» without a fileId edits the chat image instead of generating an unrelated one', async () => {
  const { request, calls } = await harness();
  const res = await request({ prompt: 'cambia el color del logo' });
  assert.equal(res.statusCode, 200); assert.ok(!res.body.error, res.body.error);
  assert.equal(calls.edit.length, 1); assert.equal(calls.generate.length, 0);
  assert.ok(calls.reads >= 1);
  assert.equal(res.body.files[0].parentFileId, 'beach');
  assert.equal(JSON.parse(calls.messages[1].files)[0].parentFileId, 'beach');
});

test('«ponle un sombrero al gato» without a fileId is an edit of the chat image', async () => {
  const { request, calls } = await harness();
  const res = await request({ prompt: 'ponle un sombrero al gato' });
  assert.ok(!res.body.error, res.body.error);
  assert.equal(calls.edit.length, 1); assert.equal(calls.generate.length, 0);
  assert.equal(res.body.files[0].parentFileId, 'beach');
});

test('a previous-image cue makes the chat image the canvas and the attachment a reference', async () => {
  const { request, calls } = await harness({ references: ['logo'] });
  const res = await request({ prompt: 'ponle este logo a la imagen anterior', fileId: 'logo', referenceFileIds: ['logo'] });
  assert.equal(res.statusCode, 200); assert.ok(!res.body.error, res.body.error);
  assert.equal(calls.edit.length, 1); assert.equal(calls.generate.length, 0);
  assert.equal(calls.edit[0].referenceImages.length, 1);
  assert.equal(res.body.files[0].parentFileId, 'beach');
});

// What the composer sends once the model has read «edit»: the upload, by its
// order, with the operation. The words still say which picture is edited.
test('composer: an edit of the previous picture with a logo attached works on that picture, and one of the photo on the photo', async () => {
  for (const [prompt, canvas, references] of [
    ['integra este logo en la imagen anterior', 'beach', 1], ['coloca este logo en la imagen que generaste', 'beach', 1],
    ['la imagen anterior pero con este logo', 'beach', 1], ['cambia el logo de la imagen anterior por este', 'beach', 1],
    ['ponle a esta foto un sombrero al gato', 'logo', 0], ['ponle este logo a la camiseta', 'logo', 0],
    ['ponle a esta foto el fondo de la imagen anterior', 'logo', 0], ['hazla en blanco y negro', 'logo', 0],
  ]) {
    const { request, calls } = await harness({ references: ['logo'] });
    const res = await request({ prompt, operation: 'edit', fileId: 'logo', referenceFileIds: ['logo'] });
    assert.ok(!res.body.error, `${prompt}: ${res.body.error}`);
    assert.equal(res.body.files[0].parentFileId, canvas, prompt);
    assert.equal(calls.edit[0].referenceImages.length, references, prompt);
  }
  // A reply names its picture: nothing in the words moves it.
  const { request } = await harness({ references: ['logo'] });
  const res = await request({ prompt: 'integra el logo de la imagen anterior', operation: 'edit', fileId: 'logo', referenceFileIds: ['logo'], replyToImage: true });
  assert.equal(res.body.files[0].parentFileId, 'logo');
});

test('composer: two pictures attached with «edit» are still arranged by the words', async () => {
  const { request } = await harness({ source: false, references: ['logo', 'foto'] });
  const res = await request({ prompt: 'ponle este logo a la foto', operation: 'edit', fileId: 'logo', referenceFileIds: ['logo', 'foto'] });
  assert.equal(res.body.files[0].parentFileId, 'foto');
});

test('without an editing model the person\'s own photo is never replaced by an invented one', async () => {
  const own = await harness({ source: false, references: ['yo'], editable: false });
  const res = await own.request({ prompt: 'ponle un sombrero', operation: 'edit', fileId: 'yo', replyToImage: true });
  assert.equal(res.body.code, 'image_edit_unsupported');
  assert.equal(own.calls.generate.length + own.calls.edit.length, 0); assert.equal(own.calls.messages.filter(({ role }) => role === 'ASSISTANT').length, own.calls.saves.length);
  // What was drawn here can be drawn again from its description.
  const drawn = await harness({ editable: false });
  const again = await drawn.request({ prompt: 'ponle un sombrero', operation: 'edit', fileId: 'beach', replyToImage: true });
  assert.ok(!again.body.error, again.body.error); assert.equal(drawn.calls.generate.length, 1);
});

test('Stop ends the drawing on the server: nothing is saved, and a later Stop finds nothing to end', async () => {
  const { request, calls, streamControllers } = await harness({ catalog: [] });
  const key = streamControlKey('owner', 'drawing-1', 'chat', 'image');
  const original = Map.prototype.set;
  streamControllers.set = function set(name, controller) {
    original.call(this, name, controller);
    controller.__siraStopReason = 'user_stop';
    controller.abort();
    return this;
  };
  const res = await request({ prompt: 'dibuja un gato', operation: 'generate', streamId: 'drawing-1' });
  assert.equal(res.writableEnded, true);
  assert.equal(calls.generate.length, 0); assert.equal(calls.saves.length, 0); assert.equal(calls.messages.length, 0);
  assert.equal(streamControllers.has(key), false);
});

test('an upload without a stored aspect ratio keeps its own frame instead of the picker default', async () => {
  const { request, calls } = await harness({ sourceAspect: null });
  const res = await request({ operation: 'edit', fileId: 'beach', prompt: 'cambia el fondo a azul' });
  assert.equal(res.statusCode, 200); assert.ok(!res.body.error, res.body.error);
  assert.equal(calls.edit.length, 1);
  assert.equal(calls.edit[0].aspectRatio, '16:9');
});

test('a follow-up promoted to an edit by the history pre-check generates when nothing in the chat can be opened', async () => {
  // The chat's last row only mentions an upload URL in its text (no files
  // entry, no artifact id): the pre-check sees an image, the resolver cannot
  // open it → generate instead of a 400.
  const { request, calls } = await harness({ source: false, history: [{ files: null, content: '/uploads/images/old-result.png' }] });
  const res = await request({ prompt: 'ahora en azul' });
  assert.equal(res.statusCode, 200); assert.ok(!res.body.error, res.body.error);
  assert.equal(calls.generate.length, 1); assert.equal(calls.edit.length, 0);
});

test('a viewer-chosen canvas stays the canvas even when the prompt names the previous image', async () => {
  const { request, calls } = await harness({ references: ['older', 'logo'] });
  const res = await request({ prompt: 'ponle el logo de la última imagen', operation: 'edit', fileId: 'older', referenceFileIds: ['logo'] });
  assert.equal(res.statusCode, 200); assert.ok(!res.body.error, res.body.error);
  assert.equal(calls.edit.length, 1);
  assert.equal(res.body.files[0].parentFileId, 'older');
});

test('a framed deliverable built from an upload takes its frame from the words, not from the upload', async () => {
  const { request, calls } = await harness({ sourceAspect: null, references: ['logo'] });
  const res = await request({ prompt: 'crea un banner con este logo', fileId: 'logo', referenceFileIds: ['logo'] });
  assert.equal(res.statusCode, 200); assert.ok(!res.body.error, res.body.error);
  assert.equal(calls.edit.length, 1);
  assert.equal(calls.edit[0].aspectRatio, '16:9');
});

test('composer: two uploads in upload order → the photo is the canvas and the logo the material', async () => {
  const { request, calls } = await harness({ source: false, references: ['logo', 'foto'] });
  // The composer sends fileId = files[0] and referenceFileIds = files.
  const res = await request({ prompt: 'ponle este logo a la foto', fileId: 'logo', referenceFileIds: ['logo', 'foto'] });
  assert.equal(res.statusCode, 200); assert.ok(!res.body.error, res.body.error);
  assert.equal(calls.edit.length, 1);
  assert.equal(res.body.files[0].parentFileId, 'foto', 'the photo is edited');
  assert.equal(calls.edit[0].referenceImages.length, 1);
  assert.match(calls.edit[0].prompt, /La imagen 1 \(«foto\.png»\) es el lienzo que se edita; la imagen 2 \(«logo\.png»\) es material/);
  // Viewer «Editar» (explicit operation) keeps the chosen canvas.
  const { request: request2, calls: calls2 } = await harness({ source: false, references: ['logo', 'foto'] });
  const res2 = await request2({ prompt: 'ponle este logo a la foto', operation: 'edit', fileId: 'logo', referenceFileIds: ['foto'] });
  assert.equal(res2.statusCode, 200); assert.ok(!res2.body.error, res2.body.error);
  assert.equal(res2.body.files[0].parentFileId, 'logo');
  assert.equal(calls2.edit.length, 1);
});

test('composer: the user bubble keeps the upload order, API clients keep the first-reference contract, and a tie gets no clause', async () => {
  const { request, calls } = await harness({ source: false, references: ['logo', 'foto'] });
  const res = await request({ prompt: 'ponle este logo a la foto', fileId: 'logo', referenceFileIds: ['logo', 'foto'] });
  assert.equal(res.statusCode, 200); assert.ok(!res.body.error, res.body.error);
  assert.equal(res.body.files[0].parentFileId, 'foto');
  // The persisted user message lists the uploads as they were sent.
  assert.deepEqual(JSON.parse(calls.messages[0].files).map((file) => file.id), ['logo', 'foto']);
  // referenceFileIds alone (API clients, never the composer): first reference = canvas, as before.
  const { request: requestApi, calls: callsApi } = await harness({ source: false, references: ['logo', 'foto'] });
  const api = await requestApi({ prompt: 'ponle este logo a la foto', referenceFileIds: ['logo', 'foto'] });
  assert.equal(api.statusCode, 200); assert.ok(!api.body.error, api.body.error);
  assert.equal(api.body.files[0].parentFileId, 'logo');
  assert.doesNotMatch(callsApi.edit[0].prompt, /es el lienzo/);
  const { request: request2, calls: calls2 } = await harness({ source: false, references: ['a', 'b'] });
  const res2 = await request2({ prompt: 'cambia el fondo de esta foto por este paisaje', fileId: 'a', referenceFileIds: ['a', 'b'] });
  assert.equal(res2.statusCode, 200); assert.ok(!res2.body.error, res2.body.error);
  assert.equal(res2.body.files[0].parentFileId, 'a', 'two photos: upload order');
  assert.doesNotMatch(calls2.edit[0].prompt, /es el lienzo/);
});

test('composer: a catalog slug edits and generates through OpenRouter whatever family the chat inference gives it', async () => {
  const { request, calls } = await harness({ references: ['logo'] });
  const edit = await request({ prompt: 'ponle este logo', provider: 'Gemini', model: 'google/gemini-3.1-flash-image-preview', fileId: 'logo', referenceFileIds: ['logo'] });
  assert.equal(edit.statusCode, 200); assert.ok(!edit.body.error, edit.body.error);
  assert.equal(calls.edit[0].provider, 'openrouter');
  const gen = await request({ prompt: 'un gato astronauta', provider: 'Gemini', model: 'google/gemini-3.1-flash-image-preview' });
  assert.equal(gen.statusCode, 200); assert.ok(!gen.body.error, gen.body.error);
  assert.equal(calls.generate[0].provider, 'openrouter');
  // A bare id keeps its provider.
  await request({ prompt: 'un gato', provider: 'Gemini', model: 'gemini-2.5-flash-image' });
  assert.equal(calls.generate[1].provider, 'gemini');
});

test('composer Image RAG: PDF attached with Imágenes chip grounds generation instead of failing source validation', async () => {
  const { request, calls } = await harness({
    source: false,
    documents: {
      'brand-pdf': {
        originalName: 'manual-marca.pdf',
        mimeType: 'application/pdf',
        extractedText: 'Perfume Solaris: frasco octogonal en vidrio esmerilado con tapa de latón cepillado y paleta corporativa #0F172A y #38BDF8.',
      },
    },
  });
  const res = await request({
    prompt: 'genera una foto de estudio del perfume descrito en el documento',
    fileId: 'brand-pdf',
    referenceFileIds: ['brand-pdf'],
  });
  assert.equal(res.statusCode, 200);
  assert.ok(!res.body.error, res.body.error);
  assert.equal(calls.generate.length, 1);
  assert.equal(calls.edit.length, 0);
  assert.match(calls.generate[0].prompt, /#0F172A, #38BDF8/);
  assert.match(calls.generate[0].prompt, /vidrio esmerilado/i);
  assert.equal(res.body.files[0].ragGrounded, true);
  assert.equal(res.body.files[0].ragArchetype, 'commercial_product_studio');
  assert.deepEqual(JSON.parse(calls.messages[0].files).map((f) => f.id), ['brand-pdf']);
});

test('a new picture about a document is drawn from it, also when the model of the turn already said «draw»', async () => {
  const documents = { 'brand-pdf': { originalName: 'manual-marca.pdf', extractedText: 'Perfume Solaris: frasco octogonal en vidrio esmerilado, paleta corporativa #0F172A y #38BDF8.' } };
  for (const operation of ['generate', undefined]) {
    // The chat has an earlier picture: with a document sent, it is not the one to change.
    const { request, calls } = await harness({ documents });
    const res = await request({ operation, prompt: 'haz una imagen de portada con los colores del documento', fileId: 'brand-pdf', referenceFileIds: ['brand-pdf'] });
    assert.ok(!res.body.error, res.body.error);
    assert.deepEqual([calls.generate.length, calls.edit.length], [1, 0], String(operation));
    assert.match(calls.generate[0].prompt, /#0F172A, #38BDF8/);
  }
  // Unless the words name the earlier picture.
  const { request, calls } = await harness({ documents });
  const res = await request({ prompt: 'ponle a la imagen anterior los colores del documento', fileId: 'brand-pdf', referenceFileIds: ['brand-pdf'] });
  assert.ok(!res.body.error, res.body.error);
  assert.deepEqual([calls.generate.length, calls.edit.length], [0, 1]);
  assert.equal(res.body.files[0].parentFileId, 'beach');
});

test('composer Image RAG: PDF + photo attached together edits the photo grounded with the PDF brand palette', async () => {
  const { request, calls } = await harness({
    source: false,
    references: ['foto'],
    documents: {
      'brand-pdf': {
        originalName: 'brand-book.pdf',
        mimeType: 'application/pdf',
        extractedText: 'Guía de marca: fondos limpios con colores corporativos #1E293B y #F59E0B.',
      },
    },
  });
  const res = await request({
    prompt: 'cambia el fondo aplicando los colores corporativos del manual de marca',
    fileId: 'brand-pdf',
    referenceFileIds: ['brand-pdf', 'foto'],
  });
  assert.equal(res.statusCode, 200);
  assert.ok(!res.body.error, res.body.error);
  assert.equal(calls.edit.length, 1);
  assert.equal(calls.generate.length, 0);
  assert.equal(res.body.files[0].parentFileId, 'foto');
  assert.match(calls.edit[0].prompt, /#1E293B, #F59E0B/);
  assert.deepEqual(JSON.parse(calls.messages[0].files).map((f) => f.id), ['brand-pdf', 'foto']);
});

test('composer Image RAG: cross-turn strict continuity carries prior character visual bible', async () => {
  const { request, calls } = await harness({
    history: [
      {
        files: JSON.stringify([
          {
            type: 'image',
            prompt: 'Capitán espacial con traje blanco mate, casco dorado y parche azul cobalto',
            aspectRatio: '16:9',
          },
        ]),
      },
    ],
  });
  const res = await request({
    prompt: 'crea una escena nueva con el mismo personaje explorando un cañón marciano al atardecer',
  });
  assert.equal(res.statusCode, 200);
  assert.ok(!res.body.error, res.body.error);
  assert.equal(calls.generate.length, 1);
  assert.ok(calls.reads >= 1);
  assert.match(calls.generate[0].prompt, /Series visual continuity:[\s\S]*Capitán espacial con traje blanco mate/);
  assert.equal(res.body.files[0].continuityMode, 'strict');
  assert.match(res.body.files[0].visualAnchor, /Capitán espacial con traje blanco mate/);
});

test('composer Image RAG: 3-turn storyboard preserves Turn 1 visualAnchor in Turn 3 without anchor decay', async () => {
  // Simulate Turn 1 having established protagonist, Turn 2 having stored visualAnchor, and now Turn 3 continuing.
  const { request, calls } = await harness({
    history: [
      {
        files: JSON.stringify([
          {
            type: 'image',
            prompt: 'el mismo personaje reparando el motor de la nave',
            visualAnchor: 'Elena, ingeniera orbital con chaqueta naranja reflectante y casco blanco',
            aspectRatio: '16:9',
          },
        ]),
      },
    ],
  });
  const turn3 = await request({
    prompt: 'el mismo personaje observando la Tierra desde la cúpula espacial',
  });
  assert.equal(turn3.statusCode, 200);
  assert.ok(!turn3.body.error, turn3.body.error);
  assert.equal(turn3.body.files[0].continuityMode, 'strict');
  assert.equal(
    turn3.body.files[0].visualAnchor,
    'Elena, ingeniera orbital con chaqueta naranja reflectante y casco blanco'
  );
  assert.match(
    calls.generate[0].prompt,
    /Elena, ingeniera orbital con chaqueta naranja reflectante y casco blanco/
  );
  assert.match(
    calls.generate[0].prompt,
    /reparando el motor de la nave/
  );
});

test('composer Image RAG: Spanish prompt grounds against an English brand guidelines PDF via cross-lingual expansion', async () => {
  const { request, calls } = await harness({
    source: false,
    documents: {
      'en-brand-pdf': {
        originalName: 'brand-guidelines-en.pdf',
        mimeType: 'application/pdf',
        extractedText: 'Vesper Watch Co. Brand Guidelines: Octagonal bottle and brushed titanium watch case with primary palette #0F172A and Pantone 429 C.',
      },
    },
  });
  const res = await request({
    prompt: 'genera una fotografía comercial del reloj siguiendo los colores del manual de marca',
    fileId: 'en-brand-pdf',
    referenceFileIds: ['en-brand-pdf'],
  });
  assert.equal(res.statusCode, 200);
  assert.ok(!res.body.error, res.body.error);
  assert.equal(res.body.files[0].ragGrounded, true);
  assert.match(calls.generate[0].prompt, /#0F172A, Pantone 429 C/);
  assert.match(calls.generate[0].prompt, /brushed titanium/i);
});

test('universal context continuity (FLUX 1.1 Pro / generation-only): 3-turn cat flow locks identity + sky-blue (#7DD3FC) + 16:9 Facebook cover on the exact selected model', async () => {
  const { request, calls } = await harness({ source: false, editable: false, stateful: true });

  // Turn 1: "crea una imagen de un gato" -> standalone creation, zero history DB reads.
  const turn1 = await request({
    prompt: 'crea una imagen de un gato',
    provider: 'Fal',
    model: 'fal-ai/flux-pro/v1.1',
    aspectRatio: '1:1',
  });
  assert.equal(turn1.statusCode, 200);
  assert.ok(!turn1.body.error, turn1.body.error);
  assert.equal(calls.reads, 0, 'standalone creation never scans chat history');
  assert.equal(calls.generate.length, 1);
  assert.equal(calls.edit.length, 0);
  assert.equal(calls.generate[0].model, 'fal-ai/flux-pro/v1.1');
  assert.equal(turn1.body.files[0].fileId, 'result-1');
  assert.equal(turn1.body.files[0].version, 1);

  // Turn 2: "el gato de color celeste" -> pivots cleanly from implicit edit to Visual-DNA locked generation on FLUX 1.1 Pro!
  const turn2 = await request({
    prompt: 'el gato de color celeste',
    provider: 'Fal',
    model: 'fal-ai/flux-pro/v1.1',
    aspectRatio: '1:1',
  });
  assert.equal(turn2.statusCode, 200, 'must NOT fail with 400 image_edit_unsupported');
  assert.ok(!turn2.body.error, turn2.body.error);
  assert.equal(calls.edit.length, 0);
  assert.equal(calls.generate.length, 2);
  assert.equal(calls.generate[1].model, 'fal-ai/flux-pro/v1.1', 'never switches user selected model');
  assert.match(calls.generate[1].prompt, /^Reference continuity lock:/);
  assert.match(calls.generate[1].prompt, /#7DD3FC/, 'locks vivid sky-blue hex');
  assert.match(calls.generate[1].prompt, /vivid sky-blue \/ light cerulean/);
  assert.match(calls.generate[1].prompt, /Subject visual DNA/);
  assert.doesNotMatch(calls.generate[1].prompt, /honest uncontrived color/i, 'neutralizes conflicting natural-color realism');
  assert.equal(turn2.body.files[0].parentFileId, 'result-1');
  assert.equal(turn2.body.files[0].rootFileId, 'result-1');
  assert.equal(turn2.body.files[0].version, 2);
  assert.ok(Array.isArray(turn2.body.files[0].activeOverrides) && turn2.body.files[0].activeOverrides.some((o) => o.id === 'sky_blue'));

  // Turn 3: "quiero el gato como portada de Facebook" -> resolves 16:9 AND retains BOTH Turn 1 cat identity AND Turn 2 sky-blue (#7DD3FC)!
  const turn3 = await request({
    prompt: 'quiero el gato como portada de Facebook',
    provider: 'Fal',
    model: 'fal-ai/flux-pro/v1.1',
    aspectRatio: '1:1',
  });
  assert.equal(turn3.statusCode, 200);
  assert.ok(!turn3.body.error, turn3.body.error);
  assert.equal(calls.edit.length, 0);
  assert.equal(calls.generate.length, 3);
  assert.equal(calls.generate[2].model, 'fal-ai/flux-pro/v1.1');
  assert.equal(calls.generate[2].aspectRatio, '16:9');
  assert.equal(turn3.body.aspectRatio, '16:9');
  assert.match(calls.generate[2].prompt, /#7DD3FC/, 'Turn 3 retains Turn 2 sky-blue cumulative state');
  assert.match(calls.generate[2].prompt, /gato/i, 'Turn 3 retains Turn 1 cat subject');
  assert.deepEqual([calls.generate[2].canvas.width, calls.generate[2].canvas.height], [1640, 624]);
  assert.equal(turn3.body.files[0].parentFileId, 'result-2');
  assert.equal(turn3.body.files[0].rootFileId, 'result-1');
  assert.equal(turn3.body.files[0].version, 3);

  // Explicit viewer/fileId edit on FLUX 1.1 Pro STILL rejects cleanly with 400 image_edit_unsupported!
  const explicitEdit = await request({
    operation: 'edit',
    fileId: 'result-1',
    prompt: 'cambia el fondo',
    provider: 'Fal',
    model: 'fal-ai/flux-pro/v1.1',
  });
  assert.equal(explicitEdit.statusCode, 400);
  assert.equal(explicitEdit.body.code, 'image_edit_unsupported');
});

test('universal context continuity (GPT Image / edit-capable): 3-turn cat flow edits prior pixels, locks #7DD3FC, and preserves 16:9 Facebook cover without squashing to 1:1', async () => {
  const { request, calls } = await harness({ source: false, editable: true, stateful: true });

  const turn1 = await request({
    prompt: 'crea una imagen de un gato',
    provider: 'OpenAI',
    model: 'gpt-image-2',
    aspectRatio: '1:1',
  });
  assert.equal(turn1.statusCode, 200);
  assert.equal(calls.generate.length, 1);

  const turn2 = await request({
    prompt: 'el gato de color celeste',
    provider: 'OpenAI',
    model: 'gpt-image-2',
    aspectRatio: '1:1',
  });
  assert.equal(turn2.statusCode, 200);
  assert.equal(calls.edit.length, 1);
  assert.match(calls.edit[0].prompt, /#7DD3FC/);
  assert.equal(turn2.body.files[0].parentFileId, 'result-1');
  assert.equal(turn2.body.files[0].version, 2);

  const turn3 = await request({
    prompt: 'quiero el gato como portada de Facebook',
    provider: 'OpenAI',
    model: 'gpt-image-2',
    aspectRatio: '1:1',
  });
  assert.equal(turn3.statusCode, 200);
  assert.equal(calls.edit.length, 2);
  assert.equal(calls.edit[1].aspectRatio, '16:9');
  assert.match(calls.edit[1].prompt, /#7DD3FC/, 'Turn 3 edit prompt keeps cumulative sky-blue state');
  assert.equal(turn3.body.aspectRatio, '16:9');
  assert.equal(
    turn3.body.files[0].width / turn3.body.files[0].height,
    16 / 9,
    'finishEditCanvas skipped on deliverable frame change so 16:9 is not squashed back to 1:1'
  );
  assert.equal(turn3.body.files[0].parentFileId, 'result-2');
  assert.equal(turn3.body.files[0].rootFileId, 'result-1');
  assert.equal(turn3.body.files[0].version, 3);
});

test('composer prompt obedience (FLUX 1.1 Pro): "crea una imagen de un perro celeste" compiles positive English sky-blue fur coat lock (#7DD3FC) before framing with zero brown/gray/merle poisoning', async () => {
  const { request, calls } = await harness({ source: false, editable: false });

  const res = await request({
    prompt: 'crea una imagen de un perro celeste',
    provider: 'Fal',
    model: 'fal-ai/flux-pro/v1.1',
    aspectRatio: '1:1',
    quality: '2K',
  });
  assert.equal(res.statusCode, 200);
  assert.ok(!res.body.error, res.body.error);
  assert.equal(calls.reads, 0, 'standalone prompt performs zero history DB reads');
  assert.equal(calls.generate.length, 1);
  assert.equal(calls.generate[0].model, 'fal-ai/flux-pro/v1.1');

  const sentPrompt = calls.generate[0].prompt;
  assert.match(sentPrompt, /^un perro celeste Exact scene specification: A vivid sky-blue dog \(#7DD3FC\) with a bright light-cerulean sky-blue fur coat covering its entire head, ears, body, legs, and tail/);
  assert.ok(
    sentPrompt.indexOf('Exact scene specification:') < sentPrompt.indexOf('Visual direction:'),
    'sky-blue dog coat lock sits inside prime CLIP tokens ahead of visual direction'
  );
  assert.doesNotMatch(sentPrompt, /\bbrown\b|\borange\b|\btan\b|\bgray\b|\bgrey\b|\bmerle\b|chiaroscuro|warm tungsten/i);
  assert.equal(res.body.files[0].ragArchetype, 'faithful_subject_focus');
});

// «quiero que sea rectángulo par aportada de Facebook» came back as an
// unrelated car advert, then twice as the same square.
const REPORTED_COVER = 'quiero que sea rectángulo par aportada de Facebook';
for (const [via, body] of [
  ['the composer', { aspectRatio: '1:1' }],
  ['a reply to the image', { aspectRatio: '1:1', operation: 'edit', fileId: 'beach', replyToImage: true }],
  ['the viewer', { aspectRatio: '1:1', operation: 'edit', fileId: 'beach' }],
]) {
  test(`the reported Facebook cover request from ${via} edits the same image into a wide canvas`, async () => {
    const { request, calls } = await harness({ sourceAspect: '1:1' });
    const res = await request({ prompt: REPORTED_COVER, ...body });
    assert.ok(!res.body.error, res.body.error);
    assert.equal(calls.generate.length, 0); assert.equal(calls.edit.length, 1);
    const spec = calls.edit[0];
    assert.equal(spec.aspectRatio, '16:9');
    assert.deepEqual([spec.canvas.width, spec.canvas.height], [1640, 624]);
    assert.ok(!spec.maskBuffer);
    assert.match(spec.prompt, /THIS SAME design/); assert.match(spec.prompt, /every text word for word/);
    assert.equal(calls.saves[0].options.preservePixels, false); // not squeezed back into the source square
    assert.equal(calls.saves[0].options.format.width, 1640);
    assert.equal(res.body.files[0].parentFileId, 'beach');
  });
}

test('a wording-only change keeps the source frame whatever the format picker says', async () => {
  const { request, calls } = await harness();
  const res = await request({ prompt: 'cambia el texto a HOLA', aspectRatio: '1:1' });
  assert.ok(!res.body.error, res.body.error);
  assert.equal(calls.generate.length, 0); assert.equal(calls.edit[0].aspectRatio, '16:9');
});

// «quiero que estas zapatillas estén en 3d» came back as the same photo: the
// image model got those words alone.
const chatModel = { chatProvider: 'OpenAI', chatModel: 'gpt-6-luna' };
const RENDER = 'Rebuild the same black sneakers as a polished 3D render, a solid digital model in three-quarter view with studio light.';
/** The model that looks at the pictures: it words the change, then says whether it is there. */
function sees(verdict = 'YES', instruction = RENDER) {
  const reader = whoSees({ write: instruction, look: verdict });
  const of = (kind) => reader.asked.filter((one) => one.kind === kind).map(({ question }) => question);
  return { reader, asked: { get writes() { return of('write'); }, get checks() { return of('look'); } } };
}

test('a model that sees the picture words the change for the one that draws, and checks it', async () => {
  const { reader, asked } = sees();
  const { request, calls } = await harness({ reader });
  const res = await request({ operation: 'edit', prompt: 'quiero que estas zapatillas estén en 3d', ...chatModel });
  assert.ok(!res.body.error, res.body.error);
  assert.equal(calls.edit.length, 1);
  assert.ok(calls.edit[0].prompt.startsWith(RENDER), calls.edit[0].prompt);
  assert.match(calls.edit[0].prompt, /«quiero que estas zapatillas estén en 3d»/);
  assert.doesNotMatch(calls.edit[0].prompt, /identical|exactamente igual|Surgical/i);
  assert.deepEqual([asked.writes.length, asked.checks.length], [1, 1]);
  assert.equal(calls.messages[0].content, 'quiero que estas zapatillas estén en 3d');
});

test('a change that is not in the picture is drawn once more, saying what is missing', async () => {
  const { reader, asked } = sees('NO: the sneakers still look like the same photograph.');
  const { request, calls } = await harness({ reader });
  const res = await request({ operation: 'edit', prompt: 'quiero que estas zapatillas estén en 3d', ...chatModel });
  assert.ok(!res.body.error, res.body.error);
  assert.equal(calls.edit.length, 2);
  assert.match(calls.edit[1].prompt, /the sneakers still look like the same photograph\./);
  assert.equal(calls.edit[1].imageBuffer, calls.edit[0].imageBuffer, 'it starts again from the original');
  assert.equal(asked.checks.length, 2, 'the second one is looked at too');
  assert.equal(calls.saves.length, 1);

  // When the second one fails, the first is still delivered.
  const refuse = {};
  const failing = sees(() => { refuse['gpt-image-2'] = 'busy'; return 'NO: the sneakers still look like the same photograph.'; });
  const other = await harness({ reader: failing.reader, refuse });
  const kept = await other.request({ operation: 'edit', prompt: 'en 3d', ...chatModel });
  assert.ok(!kept.body.error, kept.body.error);
  assert.deepEqual([other.calls.edit.length, other.calls.saves.length], [2, 1]);
});

test('in the picture that is delivered, only what was asked for is new', async () => {
  const { photo, withHat, repainted, pixels, near, same, HAT } = require('./helpers/repainted-picture');
  const { closeUp } = require('../src/services/media/exact-edit');
  const picture = await photo;
  const before = await pixels(picture);
  const delivered = async (said, verdict, body = {}) => {
    const { reader, asked } = sees(verdict, `${said}\nPut a blue party hat on the cat, standing on its head, in the same drawing style.`);
    // It paints what it is given: the picture, or the part where the hat goes.
    const painted = async ({ prompt }) => repainted(/seen close up/.test(prompt) ? await sharp(await withHat).extract(closeUp(HAT, before)).png().toBuffer() : await withHat);
    const { request, calls } = await harness({ picture, painted, reader });
    const res = await request({ operation: 'edit', prompt: 'ponle un gorro azul al gato', ...chatModel, ...body });
    assert.ok(!res.body.error, res.body.error);
    assert.equal(calls.saves.length, 1);
    return { calls, asked, after: await pixels(calls.saves[0].buffer), options: calls.saves[0].options };
  };

  const { calls, asked, after, options } = await delivered('ONLY 40,8,22,22 THING', 'YES');
  assert.equal(calls.edit.length, 1);
  assert.match(calls.edit[0].prompt, /^The first image is a part of a larger picture, seen close up/);
  assert.match(calls.edit[0].prompt, /\n\nPut a blue party hat on the cat/);
  assert.doesNotMatch(calls.edit[0].prompt, /ONLY 40|THING/, 'the place is for the engine, not for the model that paints');
  assert.deepEqual(calls.edit[0].canvas, { width: closeUp(HAT, before).width, height: closeUp(HAT, before).height });
  assert.equal((await sharp(calls.edit[0].imageBuffer).metadata()).width, 1024, 'it sees it large');
  assert.deepEqual([after.width, after.height, options.preservePixels], [before.width, before.height, true]);
  assert.ok(near(after.at(450, 150), [31, 95, 208], 14), `the hat: ${after.at(450, 150)}`);
  assert.deepEqual(after.at(800, 90), before.at(800, 90), 'the ball that the model painted green is red');
  assert.ok(same(before, after) > 0.93);
  assert.equal(asked.checks.length, 1, 'it is looked at as it is delivered');

  // What is not right is painted again, and it is still the picture of the person.
  const twice = await delivered('ONLY 40,8,22,22', 'NO: the hat is too small.');
  assert.equal(twice.calls.edit.length, 2);
  assert.match(twice.calls.edit[1].prompt, /^Put a blue party hat[^]*the hat is too small\./, 'this time, the whole picture');
  assert.deepEqual(twice.after.at(380, 340), before.at(380, 340));
  assert.ok(same(before, twice.after) > 0.85);

  // Without a place, or with another format, it is delivered as it was painted.
  const whole = await delivered('', 'YES');
  assert.ok(same(before, whole.after) < 0.1);
  assert.ok(near(whole.after.at(800, 90), [38, 161, 55], 12));
});

test('a zone that the person marks changes alone, and meets the rest without a line', async () => {
  const { photo, withHat, repainted, pixels, near, same } = require('./helpers/repainted-picture');
  const before = await pixels(await photo);
  const { request, calls } = await harness({ picture: await photo, painted: async () => repainted(await withHat) });
  const res = await request({ operation: 'edit', prompt: 'ponle un gorro azul aquí', selection: { kind: 'box', x: 36, y: 4, width: 30, height: 40 } });
  assert.ok(!res.body.error, res.body.error);
  assert.equal(calls.edit.length, 1);
  assert.ok(calls.edit[0].maskBuffer, 'the model receives the zone');
  const after = await pixels(calls.saves[0].buffer);
  assert.ok(near(after.at(450, 150), [31, 95, 208], 14), `the hat: ${after.at(450, 150)}`);
  // Outside of the zone, every pixel is the one of the person.
  for (const [x, y] of [[332, 250], [585, 300], [800, 90], [100, 500]]) assert.deepEqual(after.at(x, y), before.at(x, y));
  assert.ok(same(before, after) > 0.9);
});

test('a photo in another format keeps the photo, and what is new goes on from it', async () => {
  const { photo, repainted, pixels, clouds } = require('./helpers/repainted-picture');
  const person = await sharp(await photo).extract({ left: 90, top: 0, width: 540, height: 560 }).png().toBuffer();
  const before = await pixels(person);
  const { request, calls } = await harness({
    picture: person,
    painted: async ({ imageBuffer }) => {
      const { width, height } = await sharp(imageBuffer).metadata();
      const scene = await sharp(await clouds(3, width, height).png().toBuffer()).composite([{ input: person, left: Math.floor((width - 540) / 2), top: Math.floor((height - 560) / 2) }]).removeAlpha().png().toBuffer();
      return repainted(scene);
    },
  });
  const res = await request({ operation: 'edit', prompt: 'ponla en horizontal' });
  assert.ok(!res.body.error, res.body.error);
  assert.equal(calls.edit.length, 1);
  assert.ok(calls.edit[0].maskBuffer, 'it is told what to fill in');
  const after = await pixels(calls.saves[0].buffer);
  assert.ok(after.width > after.height, `${after.width} × ${after.height}`);
  const at = ({ data, width }, x, y) => [...data.subarray(3 * (y * width + x), 3 * (y * width + x) + 3)];
  const [left, top] = [Math.floor((after.width - 540) / 2), Math.floor((after.height - 560) / 2)];
  for (const [x, y] of [[270, 280], [120, 200], [400, 420]]) assert.deepEqual(at(after, left + x, top + y), at(before, x, y));
});

test('a picture arrives with what will be asked of it next', async () => {
  const { reader, asked } = sees('YES\n- «quítale la sombra»\n- hazlas para historia de Instagram');
  const seen = await (await harness({ reader })).request({ operation: 'edit', prompt: 'en 3d', ...chatModel });
  assert.deepEqual(seen.body.files[0].next, ['Quítale la sombra', 'Hazlas para historia de Instagram']);
  assert.equal(asked.checks.length, 1, 'in the same reply');

  // Nobody looked at it: what is usually asked of its kind. Several at once get none.
  const unseen = await (await harness()).request({ operation: 'generate', prompt: 'crea un logo para mi cafetería' });
  assert.deepEqual(unseen.body.files[0].next, ['Dámelo sin fondo', 'Muéstralo en una tarjeta de presentación', 'Prueba con otros colores']);
  const several = await (await harness()).request({ prompt: 'dámela en historia, post y portada de Facebook' });
  assert.deepEqual(several.body.files.map(({ next }) => next), [undefined, undefined, undefined]);
});

test('the marked zone reaches the model that writes and closes the instruction', async () => {
  const { reader, asked } = sees();
  const { request, calls } = await harness({ reader });
  await request({ operation: 'edit', prompt: 'ponle cordones blancos', selection: { kind: 'box', x: 10, y: 20, width: 30, height: 40 }, ...chatModel });
  assert.match(asked.writes[0].user[0].text, /starts at 10 % from the left and 20 % from the top/);
  assert.match(calls.edit[0].prompt, /ONLY inside the selected region at x=10, y=20, width=30, height=40/);
  await request({ operation: 'edit', prompt: 'que sean blancos', target: 'los cordones', ...chatModel });
  for (const text of [asked.writes[1].user[0].text, calls.edit[1].prompt]) assert.match(text, /los cordones: que sean blancos/, 'and so does the part that is said apart');
});

test('without an answer the rules say what a look is made of', async () => {
  for (const reader of [null, async () => null, async () => { throw new Error('down'); }]) {
    const { request, calls } = await harness({ reader });
    const res = await request({ operation: 'edit', prompt: 'quiero que estas zapatillas estén en 3d', ...chatModel });
    assert.ok(!res.body.error, res.body.error);
    assert.equal(calls.edit.length, 1);
    assert.match(calls.edit[0].prompt, /Redraw the whole picture as a polished 3D render/);
  }
});

test('a request with several parts is drawn whole: a new format, a look and another background', async () => {
  const ask = async (prompt, instruction = RENDER) => {
    const { reader, asked } = sees('YES', instruction);
    const { request, calls } = await harness({ reader });
    const res = await request({ operation: 'edit', prompt, ...chatModel });
    assert.ok(!res.body.error, res.body.error);
    assert.equal(calls.edit.length, 1, prompt);
    return { spec: calls.edit[0], wrote: asked.writes.map(({ user }) => user[0].text), checks: asked.checks.length };
  };

  // Every pixel used to be protected, so only the frame could change.
  const both = await ask('hazla vertical y en 3d');
  assert.equal(both.spec.maskBuffer, null);
  assert.equal(both.spec.aspectRatio, '3:4');
  assert.match(both.wrote[0], /drawn on a new canvas: vertical 3:4\./);
  assert.ok(both.spec.prompt.startsWith(RENDER));
  assert.match(both.spec.prompt, /Draw it on a vertical 3:4 canvas\./);

  // The new format alone keeps its own instruction, and every pixel when it can.
  const cover = await ask('adáptala para portada de Facebook', 'FORMAT');
  assert.match(cover.spec.prompt, /THIS SAME design to a new canvas[\s\S]*horizontal 2\.63:1 \(portada de Facebook\)/);
  assert.equal(cover.checks, 1, 'and it is looked at like any other');
  const upright = await ask('hazla vertical');
  assert.deepEqual([Boolean(upright.spec.maskBuffer), upright.wrote.length, upright.checks], [true, 0, 0], 'their picture keeps every pixel, and nobody else sees it');

  // «ponlas en una playa» is another background, not none.
  assert.equal((await ask('quita el fondo y ponlas en una playa')).spec.background, undefined);
  const cut = await ask('hazlas en 3d con fondo transparente');
  assert.equal(cut.spec.background, 'transparent');
  assert.match(cut.wrote[0], /delivered without a background/);
  assert.match(cut.spec.prompt, /background fully transparent/);
});

test('a new picture without a background is painted on a colour that is taken off here, and is delivered transparent', async () => {
  const on = (colour) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="${colour}"/><circle cx="128" cy="128" r="70" fill="#103070"/></svg>`)).png().toBuffer();
  const ask = async (prompt, colour, body = {}) => {
    const { reader, asked } = sees('YES');
    const { request, calls } = await harness({ reader, painted: () => on(colour) });
    const res = await request({ operation: 'generate', prompt, ...chatModel, ...body });
    assert.ok(!res.body.error, res.body.error);
    const [corner] = await sharp(calls.saves[0].buffer).ensureAlpha().extract({ left: 2, top: 2, width: 1, height: 1 }).toColourspace('srgb').raw().toBuffer().then((data) => [data[3]]);
    return { prompts: calls.generate.map(({ prompt: words }) => words), file: res.body.files[0], corner, look: asked.checks[0] };
  };
  const logo = await ask('crea un logo sin fondo para mi cafetería', '#ff00ff');
  assert.deepEqual([logo.prompts.length, logo.corner, logo.file.background], [1, 0, 'transparent']);
  assert.match(logo.prompts[0], /flat, uniform magenta background \(#FF00FF\)/);
  assert.match(logo.look.user[0].text, /They asked for it without a background\. It has none/);
  // With a background, nothing of it.
  const poster = await ask('crea un afiche con fondo magenta para mi cafetería', '#ff00ff');
  assert.deepEqual([poster.corner, poster.file.background], [255, undefined]);
  assert.doesNotMatch(poster.prompts[0], /taken off|delivered with nothing behind it/);
});

/** Paints a mark on the colour that it is told, or on its own one. */
const obeys = (mark = '<circle cx="256" cy="220" r="115" fill="#b45309"/><rect x="110" y="380" width="292" height="30" fill="#111"/>') => async ({ prompt, canvas }) => {
  const behind = /\((#[0-9A-F]{6})\) that (?:fills every|is taken off)/.exec(prompt)?.[1] || '#fff7ed';
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" fill="${behind}"/>${mark}</svg>`))
    .resize(512, Math.round((512 * canvas.height) / canvas.width), { fit: 'contain', background: behind }).png().toBuffer();
};
/** How much of a picture there is nothing in, in percent. */
const emptyShare = async (buffer) => {
  const alpha = await sharp(buffer).ensureAlpha().extractChannel('alpha').raw().toBuffer();
  return Math.round((100 * alpha.filter((v) => v < 8).length) / alpha.length);
};

test('of «un logo sin fondo y una tarjeta», the logo is the one with nothing behind it', async () => {
  const { reader } = sees('YES');
  const { request, calls } = await harness({ reader, painted: obeys() });
  const res = await request({ operation: 'generate', prompt: 'crea un logo sin fondo y una tarjeta de presentación para Café Luna', ...chatModel });
  assert.ok(!res.body.error, res.body.error);
  assert.deepEqual(res.body.files.map(({ formatLabel, background }) => [formatLabel.split(' · ')[0], background]), [['logo', 'transparent'], ['tarjeta de presentación', undefined]]);
  const [logo, card] = await Promise.all(calls.saves.map(({ buffer }) => emptyShare(buffer)));
  assert.ok(logo > 70 && card === 0, `${logo} % and ${card} %`);
  // Also when that logo is the photo of a profile.
  const profile = await harness({ reader, painted: obeys() });
  await profile.request({ operation: 'generate', prompt: 'un logo sin fondo para mi Instagram y un menú', ...chatModel });
  const [its, menu] = await Promise.all(profile.calls.saves.map(({ buffer }) => emptyShare(buffer)));
  assert.ok(its > 70 && menu === 0, `${its} % and ${menu} %`);
});

test('what has nothing behind it stays so when it changes, and not when it goes on or in something', async () => {
  const after = async (change, { painted = obeys(), reply, ...body } = {}) => {
    const { reader, asked } = sees('YES', reply);
    const { request, calls } = await harness({ stateful: true, reader, painted });
    const first = await request({ operation: 'generate', prompt: 'crea un logo para mi cafetería, sin fondo', ...chatModel });
    assert.ok(!first.body.error, first.body.error);
    asked.checks.length = 0;
    const res = await request({ prompt: change, ...chatModel, ...body });
    assert.ok(!res.body.error, res.body.error);
    return { empty: await emptyShare(calls.saves.at(-1).buffer), file: res.body.files[0], spec: calls.edit.at(-1), painted: calls.edit.length, look: asked.checks[0] };
  };
  const blue = await after('ahora en azul');
  assert.deepEqual([blue.painted, blue.empty > 70, blue.file.background], [1, true, 'transparent']);
  assert.deepEqual([...(await sharp(blue.spec.imageBuffer).extract({ left: 2, top: 2, width: 1, height: 1 }).raw().toBuffer())], [255, 0, 255], 'it is given on a colour, with no transparency that its painter could fill');
  assert.match(blue.spec.prompt, /flat, uniform magenta \(#FF00FF\) that is taken off later/);
  assert.match(blue.look.user[0].text, /It has none: the plain colour behind it/);

  const mug = await after('ponlo en una taza', { reply: 'BACKGROUND\nA white ceramic mug on a wooden table with the round brown mark printed on its front, soft morning light from the left.' });
  assert.deepEqual([mug.empty, mug.file.background], [0, undefined]);
  assert.doesNotMatch(mug.spec.prompt, /taken off later|BACKGROUND/);
  assert.equal((await after('ponle un fondo azul')).empty, 0, 'nor when they say it and whoever words it forgets it');

  // On another canvas nothing is painted around it.
  const wide = await after('hazlo horizontal', { operation: 'reframe', aspectRatio: '16:9' });
  assert.deepEqual([wide.painted, wide.file.processing, wide.empty > 70, wide.file.background], [0, 'local-format', true, 'transparent']);
  assert.ok(Math.abs(wide.file.width / wide.file.height - 16 / 9) < 0.01);

  // A painter that fills the background is asked again, and then it is told.
  const filled = await after('ahora en azul', { painted: async (spec) => (/taken off later/.test(spec.prompt) ? sharp({ create: { width: 512, height: 512, channels: 3, background: '#2f6f4f', noise: { type: 'gaussian', mean: 90, sigma: 40 } } }).png().toBuffer() : obeys()(spec)) });
  assert.deepEqual([filled.painted, filled.file.background, filled.file.next[0]], [2, undefined, 'Quítale el fondo']);
});

// Luis, 2026-12-24: «le pedí en miniatura y no me dio, debería darme en todos
// los formatos que le pido». A square came back.
const canvasesOf = (specs) => specs.map(({ canvas }) => `${canvas.width}x${canvas.height}`);
const BRIEF = `Photorealistic wide shot of a red sports car on a coastal road, ${Array.from({ length: 50 }, (_, index) => `detail${index}`).join(' ')}.`;
/** The model the person chose, writing the art direction of the picture. */
function writes(reply = BRIEF) {
  const questions = [];
  const create = async ({ messages }) => { questions.push(messages); return { choices: [{ message: { content: reply } }] }; };
  return { questions, writer: { provider: 'OpenAI', model: 'gpt-6-luna', client: { chat: { completions: { create } } } } };
}

test('the reported thumbnail is the same design in 1280 × 720', async () => {
  for (const reader of [null, sees().reader]) {
    const { request, calls } = await harness({ sourceAspect: '1:1', reader });
    const res = await request({ prompt: 'Está perfecto esta última ahora quiero que sea una miniatura para youtube', aspectRatio: '1:1', ...chatModel });
    assert.ok(!res.body.error, res.body.error);
    assert.deepEqual([calls.generate.length, canvasesOf(calls.edit)], [0, ['1280x720']]);
    assert.match(calls.edit[0].prompt, /miniatura de YouTube/);
    assert.match(calls.edit[0].prompt, /bottom-right corner has no words/);
    const [{ options }] = calls.saves;
    assert.deepEqual([options.format.width, options.format.height, options.preservePixels], [1280, 720, false]);
    assert.equal(res.body.files[0].formatLabel, 'miniatura de YouTube · 1280 × 720');
    assert.equal(res.body.files[0].aspectRatio, '16:9');
  }
});

test('every format of the message is delivered, from the picture of the chat', async () => {
  const { request, calls } = await harness();
  const res = await request({ prompt: 'dámela en historia, post y portada de Facebook' });
  assert.ok(!res.body.error, res.body.error);
  assert.deepEqual(canvasesOf(calls.edit), ['1080x1920', '1080x1350', '1640x624']);
  assert.ok(calls.edit.every(({ n, imageBuffer }) => n === 1 && imageBuffer === calls.edit[0].imageBuffer));
  assert.deepEqual(res.body.files.map(({ formatLabel }) => formatLabel), ['historia · 1080 × 1920', 'publicación · 1080 × 1350', 'portada de Facebook · 1640 × 624']);
  assert.deepEqual([res.body.imageUrls.length, res.body.tokens], [3, 3000]);
  assert.equal(JSON.parse(calls.messages.at(-1).files).length, 3);
});

/** The model the person chose, saying which formats they want (null: it does not say) before it words the picture. */
function knowsFormats(said, reply = BRIEF) {
  const asked = [];
  const create = async ({ messages: [{ content: system }, { content: user }] }) => {
    const isAboutFormats = /is a canvas that their words may be about/.test(system);
    if (isAboutFormats) asked.push({ system, user });
    return { choices: [{ message: { content: isAboutFormats ? (typeof said === 'function' ? said(system) : said) : reply } }] };
  };
  return { asked, writer: { provider: 'OpenAI', model: 'gpt-6-luna', client: { chat: { completions: { create } } } } };
}

test('in doubt, the model that they chose says which formats they want before any is painted', async () => {
  const made = async (prompt, said, fields = {}) => {
    const { asked, writer } = knowsFormats(said);
    const { request, calls } = await harness({ source: false, writer });
    const res = await request({ prompt, ...chatModel, ...fields });
    assert.ok(!res.body.error, res.body.error);
    const painted = [...calls.generate, ...calls.edit];
    return { canvases: painted.flatMap(({ n = 1 }, index) => Array(n).fill(canvasesOf(painted)[index])).sort(), asked };
  };
  // It painted three pictures, and the three were paid for.
  const FLYER = 'crea un flyer para mi pollería, WhatsApp y Facebook Pollería Don Pepe';
  const flyer = await made(FLYER, '1');
  assert.deepEqual(flyer.canvases, ['1748x2480']);
  assert.equal(flyer.asked.length, 1);
  assert.match(flyer.asked[0].system, /\n1\. [^\n]*volante[^\n]*\n2\. [^\n]*WhatsApp[^\n]*\n3\. [^\n]*Facebook[^\n]*\n0\. None of them: the message says no canvas\./);
  assert.match(flyer.asked[0].user, /Pollería Don Pepe/);
  for (const [prompt, said, canvases] of [
    ['crea una historia de Instagram para mi bar: cervezas 2x1', '2', ['1080x1920']],
    ['crea un flyer y un post para mi bar, letras grandes', '1 2', ['1080x1350', '1748x2480']],
    ['Crea un flyer para mi bar. También quiero un post', '1 2', ['1080x1350', '1748x2480']],
    // As many as were asked for, on that canvas.
    ['crea 3 flyers para mi bar, cervezas 2x1', '2', ['1748x2480', '1748x2480', '1748x2480']],
    ['Volante para mi inmobiliaria con 6 fotos de departamentos, Facebook Inmobiliaria Vive', '1', ['1748x2480']],
    // What is seen in the picture is no canvas.
    ['una mujer con un sombrero y un cartel', '0', ['1x1']],
  ]) assert.deepEqual((await made(prompt, said)).canvases, canvases, prompt);

  // Without its answer they are the ones that the words name.
  for (const [prompt, canvases] of [[FLYER, ['1080x1350', '1080x1920', '1748x2480']], ['crea una historia de Instagram para mi bar: cervezas 2x1', ['2x1']], ['Crea un flyer para mi bar. También quiero un post', ['1080x1350', '1748x2480']], ['crea un flyer y un estado para mi bar, WhatsApp 987654321', ['1080x1920', '1748x2480']]]) {
    for (const said of [null, 'The flyer, because the numbers 2 and 3 are how to call them']) assert.deepEqual((await made(prompt, said)).canvases, canvases, prompt);
  }
  // A clear request does not wait for an answer.
  for (const [prompt, canvases] of [['crea un flyer para mi bar', ['1748x2480']], ['Hola, soy Ana. Necesito un flyer para mi bar', ['1748x2480']], ['crea un flyer para mi bar, WhatsApp 987654321', ['1748x2480']], ['crea una portada de Facebook para mi tienda, con fondo azul', ['1640x624']], ['crea una imagen de la costa en formato 2x1', ['2x1']], ['crea una historia de Instagram para mi bar: happy hour 2x1', ['1080x1920']], ['crea un flyer para mi bar, horizontal', ['2480x1748']], ['crea un flyer para mi bar, en 4K', ['1748x2480']], ['crea una historia para mi bar, en full HD', ['1080x1920']]]) {
    const clear = await made(prompt, '0');
    assert.deepEqual([clear.canvases, clear.asked.length], [canvases, 0], prompt);
  }
});

test('which formats they want is asked of the model that they chose, and of nobody else', async () => {
  const FLYER = 'crea un flyer para mi pollería, WhatsApp y Facebook Pollería Don Pepe';
  const made = async (prompt, { asked = [], writer }, fields = {}, setup = {}) => {
    const { request, calls, streamControllers } = await harness({ source: false, writer, ...setup });
    const res = await request({ prompt, ...fields });
    return { res, calls, streamControllers, asked, canvases: canvasesOf([...calls.generate, ...calls.edit]).sort() };
  };
  const read = ['1080x1350', '1080x1920', '1748x2480'];
  // Nobody was chosen, or the one that was has no connection: the ones that the words name.
  const nobody = await made(FLYER, knowsFormats('1'));
  assert.deepEqual([nobody.canvases, nobody.asked.length], [read, 0]);
  const unplugged = await made(FLYER, { writer: Object.assign(new Error('Luna no tiene conexión'), { status: 503 }) }, chatModel);
  assert.deepEqual([unplugged.res.body.error, unplugged.canvases], [undefined, read]);
  // As many as were asked for are never fewer: three pictures on two canvases, and not one on each.
  const three = await made('crea 3 imágenes para mi bar, 2 verticales y 1 horizontal', knowsFormats('1 2'), chatModel);
  assert.equal(three.asked.length, 1);
  assert.equal([...three.calls.generate, ...three.calls.edit].reduce((sum, { n = 1 }) => sum + n, 0), 3);
  // «con 4 fotos» may be what the post shows: the post and the story are two.
  const two = await made('un post con 4 fotos de peinados. También quiero una historia', knowsFormats('1 2'), chatModel);
  assert.deepEqual([two.asked.length, two.canvases], [1, ['1080x1350', '1080x1920']]);
  // Stop cuts the question too: nothing is painted.
  const cut = [];
  const { request, calls, streamControllers } = await harness({
    source: false,
    writer: { provider: 'OpenAI', model: 'gpt-6-luna', client: { chat: { completions: { create: async (_question, { signal }) => {
      const controller = streamControllers.get(streamControlKey('owner', 'asking-1', 'chat', 'image'));
      controller.__siraStopReason = 'user_stop'; controller.abort();
      cut.push(signal.aborted);
      return { choices: [{ message: { content: '1' } }] };
    } } } } },
  });
  await request({ prompt: FLYER, streamId: 'asking-1', operation: 'generate', ...chatModel });
  assert.deepEqual([cut, calls.generate.length + calls.edit.length, calls.saves.length], [[true], 0, 0]);
});

test('what is put on a picture leaves its canvas alone', async () => {
  const change = async (prompt, said, fields = {}) => {
    const { asked, writer } = knowsFormats(said);
    const { request, calls } = await harness({ writer, reader: sees().reader, picture: await image('#336699', 12, 8) });
    const res = await request({ operation: 'edit', prompt, ...chatModel, ...fields });
    assert.ok(!res.body.error, res.body.error);
    return { canvases: canvasesOf(calls.edit), asked };
  };
  // «ponle un sombrero y un cartel» repainted the photograph as a poster, and a telephone made a phone wallpaper of the flyer.
  for (const prompt of ['ponle un sombrero y un cartel que diga hola', 'agrega globos, el precio y mi logo', 'quita el 2x1 de la esquina']) {
    const { canvases, asked } = await change(prompt, '1');
    assert.deepEqual([canvases, asked.length], [['12x8'], 0], prompt);
  }
  // The network of what is put on it may be where the picture goes.
  const { canvases: kept, asked: [{ system }] } = await change('ponle un QR para el WhatsApp', '0');
  assert.deepEqual(kept, ['12x8']);
  assert.match(system, /\n0\. None of them: the picture keeps the canvas that it has\./);
  // A format alone is not asked about, and a marked zone keeps its canvas without reading any.
  assert.deepEqual((await change('cambia el número de teléfono a 999888777', null)).canvases, ['12x8']);
  const shaped = await change('hazla 2x1', '0');
  assert.deepEqual([shaped.canvases, shaped.asked.length], [['2x1'], 0]);
  assert.equal((await change('ponle un sombrero y un cartel', '1', { selection: { x: 0.1, y: 0.1, width: 0.4, height: 0.4 } })).asked.length, 0);
  // Photos of other shapes have other lists, and those of the same one share the answer.
  const { asked, writer } = knowsFormats((system) => /^(\d+)\..*\(4K\)/m.exec(system)[1]);
  const pictures = { wide: await image('#336699', 12, 8), tall: await image('#663399', 8, 12), wider: await image('#993366', 12, 8) };
  const { request, calls } = await harness({ writer, reader: sees().reader, pictures });
  const res = await request({ prompt: 'ponles un QR para el WhatsApp, en 4K', eachFileIds: Object.keys(pictures), ...chatModel });
  assert.ok(!res.body.error, res.body.error);
  assert.deepEqual([canvasesOf(calls.edit).sort(), asked.length], [['2560x3840', '3840x2560', '3840x2560'], 2]);
});

test('«4K» says how fine the picture is, and whoever words it says that a portrait stands', async () => {
  const made = async (prompt, reply) => {
    const asked = [];
    const create = async ({ messages }) => { asked.push(messages.map(({ content }) => content).join('\n')); return { choices: [{ message: { content: reply } }] }; };
    const { request, calls } = await harness({ source: false, ...(reply && { writer: { provider: 'OpenAI', model: 'gpt-6-luna', client: { chat: { completions: { create } } } } }) });
    const res = await request({ prompt, ...(reply && chatModel) });
    assert.ok(!res.body.error, res.body.error);
    return { canvases: canvasesOf(calls.generate), asked: asked.join('\n') };
  };
  const standing = await made('un retrato de mi abuela en 4K', `CANVAS 3:4\n${BRIEF}`);
  assert.deepEqual(standing.canvases, ['2880x3840']);
  assert.match(standing.asked, /Start with a line that says the canvas/);
  // Nobody words it, or they say the shape: the one of a screen, and theirs.
  assert.deepEqual((await made('un retrato de mi abuela en 4K')).canvases, ['3840x2160']);
  const said = await made('un paisaje 4K, 9:16', `CANVAS 3:2\n${BRIEF}`);
  assert.deepEqual(said.canvases, ['2160x3840']);
  assert.doesNotMatch(said.asked, /Start with a line that says the canvas/);
});

test('a message whose format cannot be read gets its picture all the same', async (t) => {
  t.mock.method(require('../src/services/media/format-doubts'), 'formatReadings', () => { throw new TypeError('unreadable'); });
  for (const [source, how] of [[false, 'generate'], [true, 'edit']]) {
    const { request, calls } = await harness({ source });
    const res = await request(source ? { operation: 'edit', prompt: 'ponle un sombrero' } : { prompt: 'un gato con sombrero' });
    assert.ok(!res.body.error, res.body.error);
    assert.equal(calls[how].length, 1);
  }
});

test('what is counted in the picture is not how many are painted, and in doubt whoever words it decides', async () => {
  const made = async (prompt, reply, fields = {}) => {
    const asked = [];
    const create = async ({ messages }) => { asked.push(messages.map(({ content }) => content).join('\n')); return { choices: [{ message: { content: reply } }] }; };
    const { request, calls } = await harness({ source: false, ...(reply && { writer: { provider: 'OpenAI', model: 'gpt-6-luna', client: { chat: { completions: { create } } } } }) });
    const res = await request({ prompt, ...(reply && chatModel), ...fields });
    assert.ok(!res.body.error, res.body.error);
    return { painted: [...calls.generate, ...calls.edit].reduce((sum, { n = 1 }) => sum + n, 0), asked: asked.join('\n'), answer: calls.messages?.[1]?.content };
  };
  for (const [prompt, painted] of [['mi hija cumple 15 años, foto de ella con un vestido rosado', 1], ['un menú de 15 soles, foto de un ceviche', 1], ['crea una hoja con 20 stickers de gatos', 1], ['un volante con 6 fotos de casas', 1], ['crea 3 imágenes de gatos', 3], ['para un cumpleaños 4 fotos de globos', 4], ['un post con 4 fotos de mis tortas', 4], ['4 postres, foto de cada uno', 4]]) {
    assert.equal((await made(prompt)).painted, painted, prompt);
  }
  // One post with the four photos in it, or a carousel of four.
  const POST = 'un post con 4 fotos de peinados';
  const FOUR = `SET: Photographs of a bright hair salon with soft daylight, beige walls and a round mirror.\n${['a braided bun seen from behind', 'loose copper waves over one shoulder', 'a short bob with a straight fringe', 'a high ponytail with a satin ribbon'].map((shows, index) => `${index + 1}. Peinado ${index + 1} | A woman with ${shows}, close up, in front of the mirror`).join('\n')}`;
  const note = /The number 4 in the request may be how many pictures they want, each one of its own, or say something of a single picture: how many things it shows/;
  for (const [reply, painted] of [[BRIEF, 1], [FOUR, 4]]) {
    const its = await made(POST, reply);
    assert.equal(its.painted, painted);
    assert.match(its.asked, note);
    assert.doesNotMatch(its.asked, /They want 4 pictures/);
  }
  // The two pages are all that they asked for: no picture is missing.
  const pages = await made('hazme un catálogo de 2 páginas con 6 fotos de carteras', FOUR.split('\n').slice(0, 3).join('\n'));
  assert.equal(pages.painted, 2);
  assert.doesNotMatch(pages.answer, /Van las primeras/);
  // A clear amount is told as it is, and so is the one that another program says.
  const clear = await made('crea 4 fotos de peinados', BRIEF);
  assert.equal(clear.painted, 4);
  assert.match(clear.asked, /They want 4 pictures/);
  const said = await made(POST, BRIEF, { imageCount: 2 });
  assert.deepEqual([said.painted, note.test(said.asked)], [2, false]);
  // More than are made at once: the number that they said, and how to go on.
  const animals = await made('necesito 30 imagen de animales para colorear', `SET: Line drawings with thick clean outlines on a white page.\n${Array.from({ length: 20 }, (_, index) => `${index + 1}. Animal ${index + 1} | Animal number ${index + 1} standing alone in the middle of the page, drawn with simple shapes`).join('\n')}`);
  assert.deepEqual([animals.painted, animals.answer], [20, 'Van las primeras 20 de 30. Pídeme las que faltan y sigo.']);
  assert.match(animals.asked, /The number 30 in the request may be how many pictures they want/);
  // In several formats it is one design.
  assert.doesNotMatch((await made('un post y una historia con 4 fotos de mis tortas', BRIEF)).asked, /may be how many pictures they want/);
  // In a change, what goes in the picture is no other one. What may be another one is as many as the words say when nobody says it.
  for (const [prompt, instruction, edits, isOpen] of [['quiero que tenga 4 fotos de peinados', RENDER, 1, false], ['quiero que tenga 4 fotos de peinados', null, 1, false], ['4 fotos de peinados con este estilo', RENDER, 1, true], ['4 fotos de peinados con este estilo', null, 4, true]]) {
    const { reader, asked } = sees('YES', instruction);
    const { request, calls } = await harness({ reader });
    const res = await request({ operation: 'edit', prompt, ...chatModel });
    assert.ok(!res.body.error, res.body.error);
    assert.equal(calls.edit.reduce((sum, { n = 1 }) => sum + n, 0), edits, prompt);
    assert.equal(note.test(asked.writes[0].user[0].text), isOpen, prompt);
  }
});

test('a new design in several formats is one design', async () => {
  const { request, calls } = await harness({ source: false, stateful: true });
  const res = await request({ prompt: 'crea un afiche para mi cafetería en historia y portada de Facebook' });
  assert.ok(!res.body.error, res.body.error);
  assert.equal(calls.generate.length, 1);
  const { data } = await sharp(calls.edit[0].imageBuffer).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([...data.subarray(0, 3)], [0x92, 0x40, 0x0e], 'the others start from the first');
  assert.equal(calls.generate.length + calls.edit.length, res.body.files.length);
  assert.ok(calls.edit.every(({ prompt }) => /THIS SAME design/.test(prompt)));

  // A logo and a card share the identity, not the layout.
  const pieces = await harness({ source: false });
  await pieces.request({ prompt: 'crea un logo y una tarjeta de presentación para mi cafetería' });
  assert.deepEqual([pieces.calls.generate.length, pieces.calls.edit.length], [1, 1]);
  assert.doesNotMatch(pieces.calls.edit[0].prompt, /THIS SAME design/);
  assert.match(pieces.calls.edit[0].prompt, /tarjeta de presentación/);
});

test('each one of several is looked at for what it has to show, and not for what the others do', async () => {
  const ask = async (prompt, more) => {
    const reader = whoSees({ list: 'MUST a cup of coffee', look: '1: YES\n2: YES' });
    const { request, calls } = await harness({ source: false, reader });
    const res = await request({ prompt, ...chatModel, ...more });
    assert.ok(!res.body.error, res.body.error);
    assert.equal(calls.generate.length + calls.edit.length, res.body.files.length, 'each one is painted once');
    const of = (kind) => reader.asked.filter((one) => one.kind === kind).map(({ words }) => words);
    return { lists: of('list'), looks: of('look') };
  };
  // The same design in two formats: the list is of what both of them show.
  for (const [request, first] of [['crea una foto de una taza de café para historia de Instagram y para portada de Facebook', 'historia'], ['crea un afiche para mi cafetería y su portada de Facebook', 'afiche']]) {
    const formats = await ask(request);
    assert.equal(formats.lists.length, 1, request);
    assert.match(formats.lists[0], /The list is only for one of the things that they asked for: what they show in every one of its formats/);
    assert.match(formats.looks[0], new RegExp(`This picture is only for one of the things that they asked for: the one for this canvas, [^\\n]*${first}`));
    assert.match(formats.looks[1], /2\. it is the design that is shown under «The same design on another canvas», arranged for this one/);
  }
  // A logo and a card are two pieces of the same brand.
  const brand = await ask('crea un logo y una tarjeta de presentación para mi cafetería');
  assert.equal(brand.lists.length, 2);
  assert.doesNotMatch(brand.lists[0], /every one of its formats/);
  assert.match(brand.lists[1], /only for one of the things that they asked for: the one for this canvas, [^\n]*tarjeta de presentación/);
  assert.match(brand.looks[1], /2\. it is a finished tarjeta de presentación of the same brand as the picture under «Another piece of the same brand»/);
  assert.doesNotMatch(brand.looks[1], /same design/);
  // «3 imágenes de un gato»: none of them can be three.
  const three = await ask('dame 3 imágenes de una taza de café', { imageCount: 3 });
  assert.deepEqual([three.lists.length, three.looks.length], [1, 3]);
  for (const words of [...three.lists, ...three.looks]) assert.match(words, /only for one of the things that they asked for: a single picture; the other 2 are made apart/);
});

test('a format that cannot be made does not take away the others', async () => {
  // This model draws and does not edit: each format is drawn from the words.
  const { request, calls } = await harness({ source: false, editable: false });
  const res = await request({ prompt: 'crea un banner en 16:9 y en 1:1 para mi tienda', provider: 'Fal', model: 'fal-ai/flux-pro/v1.1' });
  assert.ok(!res.body.error, res.body.error);
  assert.deepEqual([calls.generate.length, res.body.files.length], [2, 2]);

  const refuse = {};
  const half = await harness({ source: false, refuse });
  half.calls.generate.push = function push(spec) { refuse['gpt-image-2'] = 'busy'; return Array.prototype.push.call(this, spec); };
  const failed = await half.request({ prompt: 'crea un banner en 16:9 y en 1:1 para mi tienda' });
  assert.ok(failed.body.error, 'nothing could be drawn');
});

test('another file or size of the same picture is made here: no model, no charge, no pixel changed', async () => {
  for (const [prompt, types] of [['pásala a jpg', ['jpg']], ['dámela en pdf', ['pdf']], ['¿me la das en png y pdf?', ['png', 'pdf']], ['vectorízalo', ['svg']], ['en 2:1', []]]) {
    const { request, calls, sourceBytes } = await harness({ editable: false });
    const res = await request({ prompt, provider: 'Fal', model: 'fal-ai/flux-pro/v1.1' });
    assert.ok(!res.body.error, `${prompt}: ${res.body.error}`);
    assert.deepEqual([calls.generate.length, calls.edit.length, res.body.tokens], [0, 0, 0], prompt);
    assert.deepEqual(calls.saves[0].options.types, types, prompt);
    assert.deepEqual(await sharp(calls.saves[0].buffer).raw().toBuffer(), await sharp(sourceBytes).raw().toBuffer(), prompt);
    assert.equal(res.body.files[0].model, undefined);
  }
});

test('a few words reach the image model as the art direction of a studio', async () => {
  const { questions, writer } = writes();
  const { request, calls } = await harness({ source: false, writer });
  const res = await request({ prompt: 'crea una imagen de un carro para mi banner', ...chatModel });
  assert.ok(!res.body.error, res.body.error);
  assert.equal(questions.length, 1);
  assert.ok(calls.generate[0].prompt.startsWith(BRIEF), calls.generate[0].prompt.slice(0, 200));
  assert.match(calls.generate[0].prompt, /«crea una imagen de un carro para mi banner»/);
  assert.match(calls.generate[0].prompt, /Canvas: /);

  // Three logos are three ideas, each drawn by itself.
  const ideas = ['Taza | Flat vector mark, a cup in one line', 'Monograma | Monogram, a serif C', 'Insignia | Badge, a round seal with beans'];
  const several = await harness({ source: false, writer: writes(`OPTIONS:\n${ideas.map((idea, index) => `${index + 1}. ${idea}`).join('\n')}`).writer });
  const logos = await several.request({ prompt: 'crea 3 logos para mi cafetería', imageCount: 3, ...chatModel });
  assert.deepEqual(several.calls.generate.map(({ prompt, n }) => [prompt.split(',')[0], n]), [['Flat vector mark', 1], ['Monogram', 1], ['Badge', 1]]);
  assert.deepEqual(logos.body.files.map(({ title, formatLabel }) => [title, formatLabel]), [['Taza', 'Taza'], ['Monograma', 'Monograma'], ['Insignia', 'Insignia']]);
  assert.equal(several.calls.edit.length, 0, 'options do not look alike');
});

test('without an answer, a message with words to write reaches the image model whole', async () => {
  const { request, calls } = await harness({ source: false, writer: async () => null });
  // Its head was cut, and «diga Dulce Hogar con flores» is no logo.
  await request({ prompt: 'hazme un logo que diga Dulce Hogar con flores', ...chatModel });
  assert.match(calls.generate[0].prompt, /^hazme un logo que diga Dulce Hogar con flores About the person's message: words to write/);
  await request({ prompt: 'hazme un logo de un gato', ...chatModel });
  assert.match(calls.generate[1].prompt, /^un gato Exact scene specification: A logo of a cat\./);
});

test('without an answer, each of several pictures knows that it is one of them', async () => {
  const sent = async (prompt) => { const { request, calls } = await harness({ source: false, writer: async () => null }); await request({ prompt, ...chatModel }); return calls.generate; };
  // Each of the three was told to show three logos.
  const logos = await sent('crea 3 logos de un perro');
  assert.equal(logos.length, 3);
  for (const { prompt } of logos) assert.match(prompt, /They want 3 pictures, each one painted by itself: this is one of them\./);
  // Four, or one that shows them: nobody said which.
  for (const words of ['un post con 4 fotos', 'crea un logo de 3 perros']) for (const { prompt } of await sent(words)) assert.doesNotMatch(prompt, /this is one of them/, words);
});

test('a new picture follows the notes of how they like them, and a change keeps what the picture is', async (t) => {
  const fs = require('node:fs');
  process.env.SIRAGPT_USER_SKILLS_DIR = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'styles-'));
  t.after(() => {
    fs.rmSync(process.env.SIRAGPT_USER_SKILLS_DIR, { recursive: true, force: true });
    delete process.env.SIRAGPT_USER_SKILLS_DIR;
  });
  await require('../src/services/style-notes').keepStyle({ userId: 'owner', kind: 'images', add: ['Fondo blanco liso'] });
  const { questions, writer } = writes();
  const { request } = await harness({ source: false, writer });
  assert.ok(!(await request({ prompt: 'crea una imagen de una taza', ...chatModel })).body.error);
  const asked = JSON.stringify(questions[0]);
  assert.match(asked, /how they like their pictures\. Their message always wins/);
  assert.match(asked, /- Fondo blanco liso\./);
  assert.doesNotMatch(asked, /BASE NEW/);

  const { reader, asked: seen } = sees();
  const change = await harness({ reader });
  assert.ok(!(await change.request({ operation: 'edit', prompt: 'quiero que estas zapatillas estén en 3d', ...chatModel })).body.error);
  assert.match(JSON.stringify(seen.writes[0].user), /- Fondo blanco liso\.[^]*They are for a new picture \(BASE NEW\)\. A change keeps what the picture already is\./);
});

test('the model picks the canvas when nobody named one, and the person when they did', async () => {
  const picks = () => writes(`CANVAS 1500x600\n${BRIEF}`).writer;
  const { request, calls } = await harness({ source: false, writer: picks() });
  await request({ prompt: 'crea una imagen de un carro en la costa', ...chatModel });
  assert.deepEqual(canvasesOf(calls.generate), ['1500x600']);
  const named = await harness({ source: false, writer: picks() });
  await named.request({ prompt: 'crea una historia de Instagram de un carro en la costa', ...chatModel });
  assert.deepEqual(canvasesOf(named.calls.generate), ['1080x1920']);
});

test('when the model of the chat does not answer, the one that sees writes the picture; with nobody, the rules do and it is still what was asked for', async (t) => {
  const { _resting } = require('../src/services/ai/short-answer');
  t.after(() => _resting.clear());
  const silent = (provider, model) => ({ provider, model, client: { chat: { completions: { create: async () => { throw new Error('503'); } } } } });
  const drawn = async (writer, reader) => {
    const { request, calls } = await harness({ source: false, writer, reader });
    const res = await request({ prompt: '3 gatos negros sobre un sofá rojo', imageCount: 1, ...chatModel });
    assert.ok(!res.body.error, res.body.error);
    assert.equal(calls.generate.length, 1);
    return { prompt: calls.generate[0].prompt, asked: reader.asked.map(({ kind }) => kind) };
  };
  const seen = await drawn(silent('DeepSeek', 'deepseek-v4-flash'), whoSees({ write: BRIEF, list: 'COUNT 3 black cats', look: '1: 3', copy: 'NONE\n1: 3' }));
  assert.ok(seen.prompt.startsWith(BRIEF), seen.prompt.slice(0, 200));
  assert.deepEqual([seen.asked[0], seen.asked.includes('list'), seen.asked.includes('look')], ['write', true, true]);

  // Theirs sees: it is that same one, which has just not answered.
  for (const writer of [silent('OpenAI', 'gpt-6-luna'), null]) {
    const rules = await drawn(writer, whoSees({ write: writer ? BRIEF : null, look: 'YES' }));
    assert.match(rules.prompt, /gatos negros/);
    assert.doesNotMatch(rules.prompt, /detail1|isometric|diorama|clay/i);
    assert.deepEqual([rules.asked.includes('write'), rules.asked.includes('look')], [!writer, true]);
  }
});

// The guard against imitating artists changed the words of a menu, and whoever checked it got them changed too.
test('the words of a menu reach who paints and who looks letter by letter, in a new one and in one that changes', async () => {
  const words = 'Ceviche al estilo de Doña Rosa';
  const reader = () => whoSees({ write: `${BRIEF} Above it hangs a wooden sign that reads "${words}" in cream letters.`, list: `WORDS "${words}"`, look: '1: YES', copy: `READ 10,10,60,12: ${words}`, spell: `1: ${words.split(' ').map((word) => [...word].join('·')).join('  ')}` });
  for (const [options, body] of [[{ source: false }, { operation: 'generate' }], [{}, { operation: 'edit' }]]) {
    const eyes = reader();
    const { request, calls } = await harness({ ...options, reader: eyes }); // eslint-disable-line no-await-in-loop
    const res = await request({ prompt: `ponle un letrero que diga ${words}, al estilo de Frida Kahlo`, ...body, ...chatModel }); // eslint-disable-line no-await-in-loop
    assert.ok(!res.body.error, res.body.error);
    const painted = [...calls.generate, ...calls.edit];
    assert.equal(painted.length, 1);
    for (const text of [painted[0].prompt, ...eyes.asked.filter(({ kind }) => ['list', 'look'].includes(kind)).map((one) => one.words)]) {
      assert.ok(text.includes(words), text.slice(0, 300));
      assert.doesNotMatch(text, /Kahlo/);
    }
  }
});

test('a new picture is looked at before it is delivered, and drawn again when a word is wrong', async () => {
  const { reader, asked } = sees('NO: the word «Cafetería» is misspelled.');
  const { request, calls } = await harness({ source: false, writer: writes().writer, reader });
  const res = await request({ prompt: 'crea un afiche que diga Cafetería', ...chatModel });
  assert.ok(!res.body.error, res.body.error);
  assert.deepEqual([asked.checks.length, calls.generate.length, calls.saves.length], [2, 2, 1]);
  assert.match(calls.generate[1].prompt, /the word «Cafetería» is misspelled\./);
});

test('«solo azul marino y blanco»: the colours are measured, what has another is drawn again, and each one is its exact code', async () => {
  const svg = (bar) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect width="1024" height="1024" fill="#FBF9F6"/><rect x="200" y="300" width="624" height="300" fill="#0C2A5E"/>${bar}</svg>`)).png().toBuffer();
  const words = `COLOURS ONLY #14234B navy blue, #FFFFFF white\nFlat poster with a navy blue #14234B block over pure white #FFFFFF, ${Array.from({ length: 30 }, (_, index) => `detail${index}`).join(' ')}.`;
  const at = async (buffer, x, y) => [...(await sharp(buffer).removeAlpha().extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer())];
  const made = async (reader, prompt = 'un afiche solo azul marino #14234B y blanco') => {
    let times = 0;
    const { request, calls } = await harness({ source: false, writer: writes(words).writer, reader, painted: () => svg((times += 1) === 1 ? '<rect y="900" width="1024" height="124" fill="#E4002B"/>' : '') });
    const res = await request({ prompt, ...chatModel });
    assert.ok(!res.body.error, res.body.error);
    return calls;
  };
  const { reader, asked } = sees((question, before) => (before ? 'YES' : 'NO: the band at the bottom is red; it has to be navy blue.'));
  const calls = await made(reader);
  // Of the poster as it is delivered, without what is cut off at its sides.
  assert.match(asked.checks[0].user[0].text, /They said which colours it may have: COLOURS ONLY #14234B navy blue, #FFFFFF white\. These were measured in the result: white \(6\d %\), blue \(2\d %\), red \(1\d %\)\. It has red \(1\d %\), which should not be there/);
  assert.doesNotMatch(calls.generate[0].prompt, /COLOURS ONLY/);
  assert.deepEqual([calls.generate.length, calls.saves.length], [2, 1]);
  assert.match(calls.generate[1].prompt, /the band at the bottom is red/);
  assert.deepEqual([await at(calls.saves[0].buffer, 500, 450), await at(calls.saves[0].buffer, 20, 20)], [[20, 35, 75], [255, 255, 255]]);
  // Nobody sees it: only a colour that must not be there is enough.
  assert.equal((await made(null)).generate.length, 1);
});

test('the document they sent is the subject of the picture', async () => {
  const { questions, writer } = writes();
  const { request } = await harness({ source: false, writer, documents: { informe: { originalName: 'informe.docx', extractedText: 'Ventas de café en Cusco durante 2026.' } } });
  await request({ prompt: 'crea una portada para este informe', fileId: 'informe', referenceFileIds: ['informe'], ...chatModel });
  assert.match(questions[0][1].content, /«informe\.docx» that they sent says:\nVentas de café en Cusco/);
});

// Luis, 2026-12-25: the chat has to remember the pictures of a person and use them.
test('a logo of another chat is what the new picture is made with', async () => {
  const seen = [];
  const reader = async (question) => {
    seen.push(question);
    if (/Say which ones the words you are given mean/.test(question.system)) return '1';
    return seen.length === 2 ? BRIEF : 'YES';
  };
  const { request, calls } = await harness({ source: false, before: { color: '#c0392b' }, reader, writer: writes('the model that writes without seeing').writer });
  const res = await request({ prompt: 'crea una tarjeta de presentación con mi logo', operation: 'generate', ...chatModel });
  assert.ok(!res.body.error, res.body.error);
  assert.deepEqual([calls.generate.length, calls.edit.length], [0, 1], 'the image model gets the logo itself');
  const [spec] = calls.edit;
  assert.deepEqual(await sharp(spec.imageBuffer).raw().toBuffer(), await sharp(await image('#c0392b')).raw().toBuffer());
  assert.ok(spec.prompt.startsWith(BRIEF), spec.prompt.slice(0, 120));
  assert.match(spec.prompt, /The supplied picture\. The picture «logo\.png» comes from an earlier chat of the person and is material: its shapes, colours and lettering stay exactly as they are/);
  assert.equal(spec.maskBuffer ?? null, null);
  // Whoever writes the art direction sees it too.
  assert.ok(JSON.stringify(seen[1].user).includes('data:image/'), 'the art director sees the logo');

  const [file] = res.body.files;
  assert.match(file.formatLabel, /con tu imagen del \d{1,2} [a-z]{3}$/);
  assert.equal(file.parentFileId ?? null, null, 'it is a new picture, not a version of the logo');
  assert.equal(calls.messages[0].files ?? null, null, 'nobody attached the logo to this message');
});

test('a logo that is in view is material of the card, and not what changes', async () => {
  const seen = async (question) => (/Say which ones the words you are given mean/.test(question.system) ? '1' : 'YES');
  const { request, calls } = await harness({ source: false, before: { color: '#c0392b' }, reader: seen });
  const res = await request({ prompt: 'crea una tarjeta con el logo que te pasé', fileId: 'logo', referenceFileIds: [], ...chatModel });
  assert.ok(!res.body.error, res.body.error);
  assert.deepEqual([calls.generate.length, calls.edit.length, res.body.files[0].parentFileId ?? null], [0, 1, null]);
  assert.deepEqual(await sharp(calls.edit[0].imageBuffer).raw().toBuffer(), await sharp(await image('#c0392b')).raw().toBuffer());
});

test('it goes on the picture of the chat, or is the one that changes', async () => {
  const seen = async (question) => (/Say which ones the words you are given mean/.test(question.system) ? '1' : 'YES');
  const onto = await harness({ before: { color: '#c0392b' }, reader: seen });
  const placed = await onto.request({ prompt: 'ponle el logo que te pasé ayer', ...chatModel });
  assert.ok(!placed.body.error, placed.body.error);
  const [spec] = onto.calls.edit;
  assert.deepEqual(await sharp(spec.imageBuffer).raw().toBuffer(), await sharp(onto.sourceBytes).raw().toBuffer(), 'the beach is the canvas');
  assert.equal(spec.referenceImages.length, 1);
  assert.match(spec.prompt, /The picture «logo\.png» comes from an earlier chat/);
  assert.equal(placed.body.files[0].parentFileId, 'beach');
  assert.equal(onto.calls.messages[0].files ?? null, null);

  const alone = await harness({ source: false, before: { color: '#c0392b' }, reader: seen });
  const changed = await alone.request({ prompt: 'mejora el logo que te mandé ayer', operation: 'edit', ...chatModel });
  assert.ok(!changed.body.error, changed.body.error);
  assert.deepEqual([alone.calls.edit.length, changed.body.files[0].parentFileId], [1, 'logo']);

  // Nothing in this chat to put it on.
  const nowhere = await harness({ source: false, before: { color: '#c0392b' }, reader: seen });
  const refused = await nowhere.request({ prompt: 'ponle el logo que te pasé ayer', ...chatModel });
  assert.match(refused.body.error, /No encontré la imagen/);
  assert.deepEqual([nowhere.calls.edit.length, nowhere.calls.generate.length], [0, 0]);
});

test('finding one and changing it works on that one, and one that has to be made is made', async () => {
  const seen = async (question) => (/Say which ones the words you are given mean/.test(question.system) ? '1' : 'YES');
  // The beach is in view, and the page says so.
  const other = await harness({ before: { color: '#c0392b' }, reader: seen });
  const turned = await other.request({ prompt: 'muéstrame el logo que te pasé y ponlo en azul', fileId: 'beach', operation: 'edit', replyToImage: true, ...chatModel });
  assert.ok(!turned.body.error, turned.body.error);
  assert.deepEqual(await sharp(other.calls.edit[0].imageBuffer).raw().toBuffer(), await sharp(await image('#c0392b')).raw().toBuffer());
  assert.equal(turned.body.files[0].parentFileId, 'logo');
  // Nowhere to be found: it is not drawn anew.
  const none = await harness({ source: false });
  const refused = await none.request({ prompt: 'abre la imagen del gato y quítale el sombrero', operation: 'edit', ...chatModel });
  assert.deepEqual([refused.statusCode, refused.body.code, none.calls.generate.length], [400, 'image_source_required', 0]);
  // «dame el logo» after talking about the one that they want.
  const made = await harness({ source: false, before: { color: '#c0392b' }, reader: seen });
  const fresh = await made.request({ prompt: 'dame el logo', operation: 'generate', ...chatModel });
  assert.ok(!fresh.body.error, fresh.body.error);
  assert.deepEqual([made.calls.generate.length, made.calls.edit.length], [1, 0]);
});

test('a picture from before that is not found is said, never replaced by another', async () => {
  const none = await harness({ source: false });
  const res = await none.request({ prompt: 'usa el logo que te pasé en una tarjeta', operation: 'generate', ...chatModel });
  assert.deepEqual([res.statusCode, res.body.code, res.body.error], [400, 'image_source_required', 'No encontré esa imagen en tus chats. Adjúntala aquí y la uso.']);
  assert.deepEqual([none.calls.edit.length, none.calls.generate.length], [0, 0]);
  // «mi logo» may never have been sent: the card is made, and it is said.
  const card = await none.request({ prompt: 'crea una tarjeta con mi logo', operation: 'generate', ...chatModel });
  assert.ok(!card.body.error, card.body.error);
  assert.match(card.body.files[0].formatLabel, / · no encontré tu logo: adjúntalo y lo pongo tal cual$/);
  // With their memory off, no other chat is opened.
  const forgetful = await harness({ source: false, before: { color: '#c0392b' }, remembers: false });
  assert.equal((await forgetful.request({ prompt: 'usa el logo que te pasé en una tarjeta', operation: 'generate', ...chatModel })).statusCode, 400);
});

test('a model that only draws from words does not pretend to use the logo', async () => {
  const { request, calls } = await harness({ source: false, before: { color: '#c0392b' }, editable: false });
  const res = await request({ prompt: 'crea una tarjeta con mi logo', operation: 'generate', provider: 'Fal', model: 'fal-ai/flux-pro/v1.1' });
  assert.deepEqual([res.statusCode, res.body.code, calls.generate.length], [400, 'image_edit_unsupported', 0]);
});

// ── Several pictures from one message ───────────────────────────────────────

const SIGNS = ['Aries', 'Tauro', 'Géminis'];
const zodiac = (signs = SIGNS, word = 'SET: Gold line art on deep navy, the sign centred.') => writes(
  `${word}\n${signs.map((sign, index) => `${index + 1}. ${sign} | The symbol of ${sign} and its constellation, with the word "${sign}".`).join('\n')}`,
).writer;

test('the pictures of a set look alike: the others are made from the first, each with its name', async () => {
  const { request, calls } = await harness({ source: false, writer: zodiac() });
  const res = await request({ prompt: 'crea los signos del zodiaco', ...chatModel });
  assert.ok(!res.body.error, res.body.error);
  assert.deepEqual([calls.generate.length, calls.edit.length], [1, 2]);
  assert.match(calls.generate[0].prompt, /^Gold line art on deep navy[\s\S]*The symbol of Aries/);
  assert.ok(!calls.generate[0].prompt.includes('Tauro'), 'each one is told only its own');
  assert.match(calls.generate[0].prompt, /one of 3 results of the same request/);
  for (const { prompt, imageBuffer } of calls.edit) {
    assert.match(prompt, /another piece of the same set/);
    assert.deepEqual(imageBuffer, calls.saves[0].buffer, 'the first one goes with it');
  }
  assert.deepEqual(res.body.files.map(({ title, index, count }) => [title, index, count]), SIGNS.map((sign, index) => [sign, index + 1, 3]));
  assert.equal(calls.messages[1].content, res.body.files[0].url, 'nothing is missing, so nothing is said');
});

test('what could not be drawn is said by its name, and the rest arrives', async () => {
  const { request, calls } = await harness({
    source: false, writer: zodiac(SIGNS, 'OPTIONS:'), refuse: ({ prompt }) => prompt.includes('The symbol of Tauro') && 'the picture is not allowed',
  });
  const res = await request({ prompt: 'crea los signos del zodiaco', ...chatModel });
  assert.deepEqual(res.body.files.map(({ title }) => title), ['Aries', 'Géminis']);
  assert.equal(calls.messages[1].content, 'Salieron 2 de 3: falta Tauro. Pídeme la que falta y la dibujo.');
});

test('more than twenty are begun, and the answer says how many there are', async () => {
  const { request, calls } = await harness({ source: false });
  const res = await request({ prompt: 'crea 25 stickers de gatos' });
  assert.deepEqual([calls.generate.length, res.body.files.length], [20, 20]);
  assert.equal(calls.messages[1].content, 'Van las primeras 20 de 25. Pídeme las que faltan y sigo.');
});

test('a set in PDF is one document with every picture, not one file each', async () => {
  const { request, calls } = await harness({ source: false, writer: zodiac() });
  const res = await request({ prompt: 'crea los signos del zodiaco en pdf', ...chatModel });
  assert.deepEqual(res.body.files.map(({ type }) => type), ['image', 'image', 'image', 'document']);
  assert.ok(calls.saves.every(({ options }) => !options.types.includes('pdf')));
  const { PDFDocument } = require('pdf-lib');
  assert.equal((await PDFDocument.load(calls.made[0].buffer)).getPageCount(), 3);
});

test('the same change to all of them: one instruction, each picture on its own canvas', async () => {
  const reader = async (question) => (JSON.stringify(question.user).includes('made to each of 2') ? RENDER : 'YES');
  const { request, calls } = await harness({ references: ['one', 'two'], reader });
  const res = await request({ prompt: 'ponlas todas en 3d', eachFileIds: ['one', 'two'], ...chatModel });
  assert.ok(!res.body.error, res.body.error);
  assert.equal(calls.edit.length, 2);
  assert.ok(calls.edit.every(({ prompt, referenceImages }) => prompt.startsWith(RENDER) && !referenceImages.length));
  assert.deepEqual(res.body.files.map(({ parentFileId, referenceFileIds }) => [parentFileId, referenceFileIds]), [['one', ['one']], ['two', ['two']]]);
  const lost = await request({ prompt: 'ponlas todas en 3d', eachFileIds: ['one', 'nobody'], ...chatModel });
  assert.deepEqual([lost.statusCode, lost.body.code], [400, 'image_source_required']);
});

test('what goes into each of them travels with every one, and beyond twenty the answer says so', async () => {
  const asked = [];
  const reader = async (question) => { asked.push(JSON.stringify(question.user)); return asked.length === 1 ? RENDER : 'YES'; };
  const { request, calls } = await harness({ references: ['one', 'two', 'logo'], reader });
  const res = await request({ prompt: 'ponle este logo a las dos', eachFileIds: ['one', 'two'], referenceFileIds: ['logo'], ...chatModel });
  assert.ok(!res.body.error, res.body.error);
  assert.match(asked[0], /made to each of 2 pictures.*The last picture is what goes into each of the others/);
  assert.deepEqual(calls.edit.map(({ referenceImages }) => referenceImages.length), [1, 1]);
  assert.deepEqual(res.body.files.map(({ parentFileId, referenceFileIds }) => [parentFileId, referenceFileIds]), [['one', ['one', 'logo']], ['two', ['two', 'logo']]]);

  const ids = Array.from({ length: 22 }, (_, index) => `photo-${index}`);
  const many = await harness({ references: ids });
  await many.request({ prompt: 'ponlas todas en blanco y negro', eachFileIds: ids });
  assert.equal(many.calls.edit.length, 20);
  assert.equal(many.calls.messages[1].content, 'Van las primeras 20 de 22. Pídeme las que faltan y sigo.');
});

test('one photo in three styles is three changes of that photo', async () => {
  const reader = async (question) => (question.system.startsWith('You write') ? 'SET: The windows stay.\n1. Nórdico | The same room with light wood and white walls.\n2. Industrial | The same room with bricks and black metal.' : 'YES');
  const { request, calls } = await harness({ reader });
  const res = await request({ prompt: 'muéstrame esta sala en 2 estilos', operation: 'edit', fileId: 'beach', ...chatModel });
  assert.ok(!res.body.error, res.body.error);
  assert.deepEqual(calls.edit.map(({ prompt }) => /light wood/.test(prompt)), [true, false]);
  assert.deepEqual(res.body.files.map(({ title, parentFileId }) => [title, parentFileId]), [['Nórdico', 'beach'], ['Industrial', 'beach']]);
});

test('a collage, the parts of a picture and a document of several are made here, without a model and at no cost', async () => {
  const made = async (prompt, body, reader) => {
    const { request, calls } = await harness({ references: ['one', 'two', 'three'], reader });
    const res = await request({ prompt, operation: 'edit', ...body });
    assert.ok(!res.body.error, res.body.error);
    assert.deepEqual([calls.edit.length, calls.generate.length, res.body.tokens], [0, 0, 0], prompt);
    return { files: res.body.files, said: calls.messages[1].content, calls };
  };
  const three = { fileId: 'one', referenceFileIds: ['one', 'two', 'three'] };
  // By the model that reads them, or by the words when there is none.
  for (const [body, reader] of [[{ ...three, ...chatModel }, async () => 'PLACE GRID\nTITLE: Mi viaje'], [three]]) {
    const { files: [sheet, ...others] } = await made('haz un collage con las tres', body, reader);
    assert.deepEqual([sheet.processing, others.length], ['local-sheet', 0]);
    assert.equal(sheet.width, 2400);
  }
  const parts = await made('divídela en 3 para un carrusel', { fileId: 'one', ...chatModel }, async () => 'SPLIT 3x1');
  assert.deepEqual(parts.files.map(({ title, processing }) => [title, processing]), [['1 de 3', 'local-split'], ['2 de 3', 'local-split'], ['3 de 3', 'local-split']]);
  for (const [body, reader] of [[{ ...three, ...chatModel }, async () => 'PLACE SLIDES'], [three]]) {
    const { files: [gif, ...others], calls: { saves: [{ buffer, options }] } } = await made('haz un gif con estas fotos', body, reader);
    assert.deepEqual([gif.processing, gif.next, others.length], ['local-slides', undefined, 0]);
    const [saved, ...copies] = await filesKept(buffer, options);
    assert.deepEqual([saved.type, saved.mimeType, saved.buffer.equals(buffer), copies.length], ['gif', 'image/gif', true, 0]);
  }
  // Its file still moves: every photo is there.
  const photos = await Promise.all(['red', 'green', 'blue'].map((background) => sharp({ create: { width: 40, height: 30, channels: 3, background } }).png().toBuffer()));
  const [moving] = await filesKept(await pictureSheet.slideShow(photos), { preservePixels: true, types: ['gif'] });
  assert.equal((await sharp(moving.buffer).metadata()).pages, 3);
  const pages = await made('ponlas todas en un pdf', three);
  assert.deepEqual([pages.files.map(({ type, name }) => [type, name]), pages.said], [[['document', 'imagenes.pdf']], 'Listo: 3 imágenes en un PDF, una en cada página.']);
});

test('what is made here needs no image model: without one, or with one that only creates, it is made the same', async () => {
  const three = { fileId: 'one', referenceFileIds: ['one', 'two', 'three'] };
  const none = { provider: undefined, model: undefined };
  for (const model of [none, { provider: 'Fal', model: 'fal-ai/flux-pro/v1.1' }, { provider: 'xAI', model: 'grok-2-image' }]) {
    for (const [prompt, body, processing, count] of [
      ['haz un collage con estas fotos', three, 'local-sheet', 1],
      ['haz un gif con estas fotos', three, 'local-slides', 1],
      ['ponlas todas en un pdf', three, undefined, 1],
      ['divídela en 3 para un carrusel', { fileId: 'one' }, 'local-split', 3],
      ['pásala a jpg', { fileId: 'one' }, 'local-format', 1],
      // Drawn here: it is cut, not drawn again from its description.
      ['córtala en 9 cuadros', { fileId: 'beach', replyToImage: true }, 'local-split', 9],
    ]) {
      const { request, calls } = await harness({ references: ['one', 'two', 'three'], editable: false });
      const res = await request({ prompt, operation: 'edit', ...model, ...body });
      assert.deepEqual([res.body.error, res.body.tokens], [undefined, 0], prompt);
      assert.deepEqual(res.body.files.map((file) => file.processing), Array(count).fill(processing), prompt);
      assert.equal(calls.edit.length + calls.generate.length, 0, prompt);
    }
    // What has to be painted still says why it cannot be, before anything is saved.
    const { request, calls } = await harness({ references: ['one', 'two', 'three'], editable: false });
    const code = model === none ? 'image_model_unavailable' : 'image_edit_unsupported';
    for (const body of [{ prompt: 'ponle un sombrero', fileId: 'one' }, { prompt: 'usa las tres para un afiche', ...three }]) {
      assert.equal((await request({ operation: 'edit', ...model, ...body })).body.code, code, body.prompt);
    }
    assert.equal(calls.messages.length + calls.edit.length + calls.generate.length, 0);
    // And so does a collage that the model of the conversation understands as a design to paint.
    const design = await harness({ references: ['one', 'two', 'three'], editable: false, reader: async (question) => (question.system.startsWith('You write') ? RENDER : 'YES') });
    const painted = await design.request({ prompt: 'haz un collage con las tres, como una acuarela', operation: 'edit', ...model, ...three, ...chatModel });
    assert.equal(painted.body.code, code);
    assert.equal(design.calls.edit.length + design.calls.generate.length, 0);
  }
});

test('a design made with several photos is still painted', async () => {
  const reader = async (question) => (question.system.startsWith('You write') ? RENDER : 'YES');
  const { request, calls } = await harness({ references: ['one', 'two'], reader });
  await request({ prompt: 'une estas dos personas en una sola foto', operation: 'edit', fileId: 'one', referenceFileIds: ['one', 'two'], ...chatModel });
  assert.deepEqual([calls.edit.length, calls.edit[0].referenceImages.length], [1, 1]);
});

test('without credit in the middle of a set, the next model draws only what is left', async () => {
  const catalog = [
    { id: 'a', name: 'fal-ai/flux-pro/v1.1', provider: 'Fal', type: 'IMAGE', isActive: true },
    { id: 'b', name: 'gpt-image-2', provider: 'OpenAI', type: 'IMAGE', isActive: true },
  ];
  const refuse = {};
  const { request, calls } = await harness({ source: false, writer: zodiac(SIGNS, 'OPTIONS:'), catalog, refuse });
  const push = Array.prototype.push;
  calls.saves.push = function save(row) { refuse['fal-ai/flux-pro/v1.1'] = '402 Payment Required: exhausted balance'; return push.call(this, row); };
  const res = await request({ prompt: 'crea los signos del zodiaco', model: undefined, provider: undefined, ...chatModel });
  assert.ok(!res.body.error, res.body.error);
  assert.equal(res.body.files.length, 3);
  assert.ok(new Set(res.body.files.map(({ fileId }) => fileId)).size === 3 && calls.saves.length === 3, 'none is drawn twice');
});
