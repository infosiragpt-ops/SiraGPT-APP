'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const sharp = require('sharp');
const { resolveImageSource, resolveImageSources, asSent } = require('../src/services/media/image-source');
const storage = require('../src/services/object-storage');
const fixtures = fs.mkdtemp(path.join(os.tmpdir(), 'image-source-test-'));
after(async () => fs.rm(await fixtures, { recursive: true, force: true }));

async function context(messages = [], records = {}) {
  const dir = await fixtures;
  const sourcePath = path.join(dir, 'source.png'); await fs.writeFile(sourcePath, 'source-pixels');
  const prisma = {
    chat: { findFirst: async ({ where }) => where.id === 'chat' && where.userId === 'owner' && where.deletedAt === null ? { id: 'chat' } : null },
    message: { findMany: async ({ where }) => { assert.equal(where.deletedAt, null); return messages; } },
    file: { findFirst: async ({ where }) => {
      assert.equal(where.userId, 'owner'); assert.equal(where.deletedAt, null);
      const record = records[where.id || where.filename];
      return record ? { path: sourcePath, mimeType: 'image/png', id: where.id, ...record } : null;
    } },
  };
  return { prisma, userId: 'owner', chatId: 'chat', requireChatOwnership: true, artifactDir: dir };
}

test('explicit missing or unowned image never falls back to another chat image', async () => {
  const ctx = await context([{ files: [{ type: 'image', fileId: 'previous' }] }], { previous: {} });
  assert.equal(await resolveImageSource({ fileId: 'missing' }, ctx), null);
  assert.equal(await resolveImageSource({ fileId: 'previous' }, { ...ctx, chatId: 'other-chat' }), null);
});

test('history scans past non-image messages and accepts image MIME file ids', async () => {
  const ctx = await context([
    { files: 'invalid-json' },
    { files: [{ type: 'application/pdf', id: 'document' }] },
    { files: [{ type: 'image/png', fileId: 'beach', version: 3 }] },
  ], { beach: {} });
  const source = await resolveImageSource({}, ctx);
  assert.equal(source.fileId, 'beach'); assert.equal(source.metadata.version, 3);
  assert.equal(source.buffer.toString(), 'source-pixels');
});

test('a picture of any type is a source, as one that every model reads', async () => {
  const dir = await fixtures;
  const square = (background) => sharp({ create: { width: 40, height: 20, channels: 4, background } }).png().toBuffer();
  const [red, clear] = await Promise.all([square('#ff0000ff'), square('#0000ff00')]);
  const moving = () => sharp([red, clear], { join: { animated: true } });
  const files = {
    'animacion.gif': ['image/gif', await moving().gif().toBuffer()],
    'sticker.webp': ['image/webp', await moving().webp().toBuffer()],
    'logo.avif': ['image/avif', await sharp(clear).avif().toBuffer()],
    'logo.svg': ['image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><circle cx="20" cy="10" r="9"/></svg>')],
    // It says it is a PNG and it is not.
    'foto.png': ['image/png', await sharp(red).jpeg().toBuffer()],
  };
  const records = {};
  for (const [name, [mimeType, bytes]] of Object.entries(files)) {
    records[name] = { path: path.join(dir, name), mimeType };
    await fs.writeFile(records[name].path, bytes);
  }
  const ctx = await context([], records);
  const [gif, sticker, avif, svg, photo] = await resolveImageSources({ referenceFileIds: Object.keys(files) }, ctx);
  assert.deepEqual([gif, sticker, avif, svg, photo].map(({ mimeType }) => mimeType), ['image/png', 'image/png', 'image/png', 'image/png', 'image/jpeg']);
  for (const { buffer, mimeType } of [gif, sticker, avif, svg]) {
    const { format, width, height, pages } = await sharp(buffer).metadata();
    assert.deepEqual([`image/${format}`, Math.round(width / height), pages], [mimeType, 2, undefined]);
  }
  assert.deepEqual([...await sharp(gif.buffer).ensureAlpha().raw().toBuffer()].slice(0, 4), [255, 0, 0, 255]);
  assert.equal((await sharp(avif.buffer).stats()).isOpaque, false);
  assert.deepEqual(photo.buffer, files['foto.png'][1]);

  // The photo of a phone that did not arrive whole says so.
  await fs.writeFile(path.join(dir, 'rota.heic'), 'nothing');
  const broken = await context([], { 'rota.heic': { path: path.join(dir, 'rota.heic'), mimeType: 'image/heic' } });
  await assert.rejects(resolveImageSources({ fileId: 'rota.heic' }, broken), /No pude abrir una de las imágenes/);
});

test('soft deleted images are excluded from explicit and history selection', async () => {
  const ctx = await context([{ files: [{ type: 'image', fileId: 'hidden', deletedAt: '2026-09-17' }] }], { hidden: {} });
  assert.equal(await resolveImageSource({}, ctx), null);
  assert.equal(await resolveImageSource({ fileId: 'hidden' }, ctx), null);
});

test('agent artifact references reuse owned materialization and enforce chat binding', async () => {
  const dir = await fixtures; const id = '123456abcdef';
  await fs.writeFile(path.join(dir, `${id}.json`), JSON.stringify({ ownerUserId: 'owner', chatId: 'chat', mime: 'image/png', storedRelPath: `${id}-source.png` }));
  await fs.writeFile(path.join(dir, `${id}-source.png`), 'artifact-pixels');
  const ctx = await context([{ content: `![image](/api/agent/artifact/${id})` }]);
  const source = await resolveImageSource({}, ctx);
  assert.equal(source.fileId, `artifact:${id}`); assert.equal(source.buffer.toString(), 'artifact-pixels');
  await fs.writeFile(path.join(dir, `${id}.json`), JSON.stringify({ ownerUserId: 'other', mime: 'image/png', storedRelPath: `${id}-source.png` }));
  assert.equal(await resolveImageSource({ fileId: `artifact:${id}` }, ctx), null);
});

test('R2 source materialization is cleaned up after reading', async () => {
  const ctx = await context([], { remote: { path: 'r2://private/source.png' } });
  const localPath = path.join(await fixtures, 'r2-copy.png'); await fs.writeFile(localPath, 'r2-pixels');
  const previous = storage.toLocalTemp; let cleaned = false;
  storage.toLocalTemp = async (ref) => { assert.equal(ref, 'r2://private/source.png'); return { path: localPath, cleanup: async () => { cleaned = true; } }; };
  try {
    assert.equal((await resolveImageSource({ fileId: 'remote' }, ctx)).buffer.toString(), 'r2-pixels');
    assert.equal(cleaned, true);
  } finally { storage.toLocalTemp = previous; }
});

test('an image hidden in one message remains editable from another visible occurrence', async () => {
  const visible = { type: 'image', fileId: 'same-file', version: 2 };
  const ctx = await context([{ files: [{ ...visible, deletedAt: '2026-09-17' }] }, { files: [visible] }], { 'same-file': {} });
  assert.equal((await resolveImageSource({ fileId: 'same-file' }, ctx)).metadata.version, 2);
  ctx.prisma.message.findMany = async ({ where }) => {
    assert.equal(where.id, 'message-visible'); return [{ files: [visible] }];
  };
  assert.equal((await resolveImageSource({ fileId: 'same-file' }, { ...ctx, messageId: 'message-visible' })).fileId, 'same-file');
});


test('multiple reference inputs retain explicit target and supplied order, deduplicating without dropping references', async () => {
  const ctx = await context([], { target: {}, palette: {}, logo: {} });
  const sources = await resolveImageSources({ fileId: 'target', referenceFileIds: ['palette', 'target', 'logo', 'palette'] }, ctx);
  assert.deepEqual(sources.map((source) => source.fileId), ['target', 'palette', 'logo']);
  assert.equal(sources.length, 3);
  assert.ok(sources.every((source) => source.buffer.toString() === 'source-pixels'));
});

test('each picture says where it is in the conversation, from the oldest', async () => {
  const ctx = await context([
    { files: [{ type: 'image', fileId: 'third' }], content: 'ahora esta' },
    { files: [], content: 'Aquí está: [imagen](/api/agent/artifact/abcdef123456)' },
    { files: JSON.stringify([{ type: 'image/png', id: 'first' }, { type: 'image/png', id: 'second' }]), content: 'mira' },
  ], { first: {}, second: {}, third: {}, sent: {} });
  // «JOIN 2 1»: they arrive in the order of what is done with them.
  const sources = await resolveImageSources({ fileId: 'third', referenceFileIds: ['second', 'first', 'sent'] }, ctx);
  assert.deepEqual(sources.map(({ fileId, place }) => [fileId, place]), [['third', 3], ['second', 1], ['first', 0], ['sent', null]]);
});

test('many heavy photos are made lighter, and the one that changes keeps all of its pixels', async () => {
  const [width, height] = [3000, 2000];
  const photo = await sharp(require('node:crypto').randomBytes(width * height * 3), { raw: { width, height, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer();
  const heavy = path.join(await fixtures, 'heavy.png'); await fs.writeFile(heavy, photo);
  const ctx = await context([], { one: { path: heavy, originalName: 'logo.png' }, two: { path: heavy, originalName: 'icono.png' }, three: { path: heavy, originalName: 'foto.jpg' } });
  const [canvas, ...others] = await resolveImageSources({ fileId: 'one', referenceFileIds: ['one', 'two', 'three'], arrangeByIntent: 'ponle este logo a la foto' }, ctx);
  assert.equal(canvas.fileId, 'three');
  assert.ok(canvas.buffer.equals(photo));
  const light = others.find(({ whole }) => whole);
  assert.equal((await sharp(light.buffer).metadata()).width, 2048);
  assert.ok((await asSent(light)).buffer.equals(photo), 'a part is taken from all there is');
  assert.equal(await asSent(canvas), canvas);
});

test('a missing, deleted or unowned reference stops the whole edit, without history substitution', async () => {
  for (const references of [['target', 'missing'], ['target', 'hidden']]) {
    const ctx = await context([{ files: [{ type: 'image', fileId: 'hidden', deletedAt: '2026-10-09' }] }], { target: {}, hidden: {} });
    await assert.rejects(resolveImageSources({ referenceFileIds: references }, ctx), { code: 'image_source_required', status: 400 });
    await assert.rejects(resolveImageSources({ referenceFileIds: ['target'] }, { ...ctx, chatId: 'foreign' }), { code: 'image_source_required' });
  }
});

test('reference count and invalid IDs are rejected without materializing files', async () => {
  const ctx = await context();
  ctx.prisma.file.findFirst = async () => { throw new Error('must validate before reading'); };
  for (const references of [Array.from({ length: 9 }, (_, i) => `file-${i}`), [''], [null], 'file']) {
    await assert.rejects(resolveImageSources({ referenceFileIds: references }, ctx), { code: 'E_PARAMS' });
  }
});

test('reference-free follow-up keeps historical source resolution and explicit references never add history', async () => {
  const ctx = await context([{ files: [{ type: 'image', fileId: 'previous' }] }], { previous: {}, uploaded: {} });
  assert.deepEqual((await resolveImageSources({}, ctx)).map((source) => source.fileId), ['previous']);
  assert.deepEqual((await resolveImageSources({ referenceFileIds: ['uploaded'] }, ctx)).map((source) => source.fileId), ['uploaded']);
});

test('context attachments keep the user-selected image order even if the database returns a different order', async () => {
  const ctx = await context([], { first: {}, second: {} });
  const sourcePath = path.join(await fixtures, 'source.png');
  ctx.prisma.file.findMany = async () => ['second', 'first'].map((id) => ({ id, path: sourcePath, mimeType: 'image/png' }));
  const source = await resolveImageSource({}, { ...ctx, fileIds: ['first', 'second'] });
  assert.equal(source.fileId, 'first');
});


test('an explicit URL remains the primary target when file references are also supplied', async () => {
  const ctx = await context([], { palette: {} });
  const sources = await resolveImageSources({ imageUrl: 'data:image/png;base64,cHJpbWFyeQ==', referenceFileIds: ['palette'] }, ctx);
  assert.equal(sources[0].buffer.toString(), 'primary');
  assert.equal(sources[1].fileId, 'palette');
  await assert.rejects(resolveImageSources({ imageUrl: '/uploads/images/missing.png', referenceFileIds: ['palette'] }, ctx), { code: 'image_source_required' });
});


test('agent context automatically includes all image attachments while leaving documents out', async () => {
  const ctx = await context([], { subject: {}, style: {} });
  ctx.fileIds = ['document', 'subject', 'style'];
  ctx.prisma.file.findMany = async () => [
    { id: 'style', mimeType: 'image/png' }, { id: 'subject', mimeType: 'image/png' }, { id: 'document', mimeType: 'application/pdf' },
  ];
  assert.deepEqual((await resolveImageSources({}, ctx)).map((source) => source.fileId), ['subject', 'style']);
  assert.deepEqual((await resolveImageSources({ fileId: 'style' }, ctx)).map((source) => source.fileId), ['style', 'subject']);
  ctx.fileIds.push('missing-image');
  await assert.rejects(resolveImageSources({}, ctx), { code: 'image_source_required' });
});

test('remote image references reject hostnames resolving to private networks before any request', async () => {
  let requests = 0;
  const originalFetch = global.fetch;
  const rejectRequest = async () => { requests++; throw new Error('private address must not be reached'); };
  global.fetch = rejectRequest;
  try {
    for (const addresses of [[{ address: '127.0.0.1', family: 4 }], [{ address: '93.184.216.34', family: 4 }, { address: '169.254.169.254', family: 4 }]]) {
      const source = await resolveImageSource({ imageUrl: 'https://references.example.com/picture.png' }, {
        userId: 'owner', lookup: async () => addresses, fetch: rejectRequest,
      });
      assert.equal(source, null);
    }
    assert.equal(requests, 0);
  } finally { global.fetch = originalFetch; }
});

test('remote image references use the pinned public transport and reject redirects', async () => {
  let lookups = 0; let requests = 0;
  const ctx = {
    userId: 'owner',
    lookup: async (host, options) => {
      lookups++;
      assert.equal(host, 'references.example.com');
      assert.equal(options.all, true);
      return [{ address: '93.184.216.34', family: 4 }];
    },
    fetch: async (_url, options) => {
      requests++;
      assert.equal(options.redirect, 'error');
      assert.equal(typeof options.dispatcher.dispatch, 'function');
      assert.ok(options.signal);
      return new Response('image-pixels', { headers: { 'content-type': 'image/png' } });
    },
  };
  const source = await resolveImageSource({ imageUrl: 'https://references.example.com/picture.png' }, ctx);
  assert.equal(source.buffer.toString(), 'image-pixels');
  assert.equal(lookups, 1); assert.equal(requests, 1);
  ctx.fetch = async () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest' } });
  assert.equal(await resolveImageSource({ imageUrl: 'https://references.example.com/picture.png' }, ctx), null);
});

test('rejected remote image responses cancel unread bodies instead of holding the connection open', async () => {
  let cancelled = false;
  const body = new ReadableStream({ cancel() { cancelled = true; } });
  const source = await resolveImageSource({ imageUrl: 'https://references.example.com/picture.png' }, {
    userId: 'owner', lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    fetch: async () => new Response(body, { headers: { 'content-type': 'text/html' } }),
  });
  assert.equal(source, null); assert.equal(cancelled, true);
});

// ── Image context: multi-artifact turns, previous-image cue, recovered ids ──

test('a turn that produced a chart and an image still yields the image, not an older one', async () => {
  const dir = await fixtures;
  const chart = 'aaaa11112222'; const fresh = 'bbbb33334444'; const old = 'cccc55556666';
  await fs.writeFile(path.join(dir, `${chart}.json`), JSON.stringify({ ownerUserId: 'owner', chatId: 'chat', mime: 'image/svg+xml', storedRelPath: `${chart}.svg` }));
  await fs.writeFile(path.join(dir, `${chart}.svg`), '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300"/></svg>');
  for (const [id, pixels] of [[fresh, 'fresh-pixels'], [old, 'old-pixels']]) {
    await fs.writeFile(path.join(dir, `${id}.json`), JSON.stringify({ ownerUserId: 'owner', chatId: 'chat', mime: 'image/png', storedRelPath: `${id}.png` }));
    await fs.writeFile(path.join(dir, `${id}.png`), pixels);
  }
  const ctx = await context([
    { content: `chart /api/agent/artifact/${chart}?name=chart.svg and /api/agent/artifact/${fresh}?name=image.png` },
    { content: `![image](/api/agent/artifact/${old})` },
  ]);
  const source = await resolveImageSource({}, ctx);
  assert.equal(source.fileId, `artifact:${fresh}`);
  assert.equal(source.buffer.toString(), 'fresh-pixels');
});

test('primaryFromHistory: the previous image is the canvas and the upload a reference', async () => {
  const ctx = await context([{ files: [{ type: 'image', fileId: 'previous', version: 2 }] }], { previous: {}, logo: {} });
  ctx.prisma.file.findMany = async ({ where }) => where.id.in.map((id) => ({ id, mimeType: 'image/png' }));
  const cued = await resolveImageSources({ fileId: 'logo', referenceFileIds: ['logo'], primaryFromHistory: true }, ctx);
  assert.deepEqual(cued.map((source) => source.fileId), ['previous', 'logo']);
  assert.equal(cued[0].metadata.version, 2);
  // The agent path: attachments arrive through ctx.fileIds.
  const agent = await resolveImageSources({ primaryFromHistory: true }, { ...ctx, fileIds: ['logo'] });
  assert.deepEqual(agent.map((source) => source.fileId), ['previous', 'logo']);
  // Re-attaching the previous image never duplicates it.
  const reused = await resolveImageSources({ referenceFileIds: ['previous', 'logo'], primaryFromHistory: true }, ctx);
  assert.deepEqual(reused.map((source) => source.fileId), ['previous', 'logo']);
  // Without the cue the behaviour is unchanged; without history the upload stays the canvas.
  assert.deepEqual((await resolveImageSources({ fileId: 'logo', referenceFileIds: ['logo'] }, ctx)).map((source) => source.fileId), ['logo']);
  const empty = await context([], { logo: {} });
  assert.deepEqual((await resolveImageSources({ fileId: 'logo', primaryFromHistory: true }, empty)).map((source) => source.fileId), ['logo']);
});

test('an empty referenceFileIds array keeps every attachment, and recovered ids never displace the newest chat image', async () => {
  const ctx = await context([{ files: [{ type: 'image', fileId: 'generated' }] }], { generated: {}, subject: {}, style: {}, upload: {} });
  ctx.fileIds = ['subject', 'style'];
  ctx.prisma.file.findMany = async ({ where }) => where.id.in.map((id) => ({ id, mimeType: 'image/png' }));
  assert.deepEqual((await resolveImageSources({ referenceFileIds: [] }, ctx)).map((source) => source.fileId), ['subject', 'style']);
  // History recovery re-surfaced an OLDER upload: it is not this turn's attachment.
  const recovered = { ...ctx, fileIds: ['upload'], recoveredFileIds: ['upload'] };
  assert.deepEqual((await resolveImageSources({}, recovered)).map((source) => source.fileId), ['generated']);
  // A fresh attachment alongside a recovered id is still included.
  const mixed = { ...ctx, fileIds: ['upload', 'subject'], recoveredFileIds: ['upload'] };
  assert.deepEqual((await resolveImageSources({}, mixed)).map((source) => source.fileId), ['subject']);
});

test('primaryFromHistory never demotes a canvas the user chose; references are excluded from the history pick', async () => {
  // Viewer «Editar» on an older image + «ponle el logo de la última imagen»:
  // the chosen image stays the canvas, the upload is the reference.
  const chosen = await context([{ files: [{ type: 'image', fileId: 'newest' }] }, { files: [{ type: 'image', fileId: 'older' }] }], { newest: {}, older: {}, logo: {} });
  const pinned = await resolveImageSources({ fileId: 'older', referenceFileIds: ['logo'], primaryFromHistory: true }, chosen);
  assert.deepEqual(pinned.map((source) => source.fileId), ['older', 'logo']);
  // Regenerar: the user row (with the logo) is already the newest message —
  // the previous image is still the canvas, never the logo itself.
  const regen = await context([
    { files: [{ type: 'image', fileId: 'logo' }] },
    { files: [{ type: 'image', fileId: 'previous' }] },
  ], { previous: {}, logo: {} });
  regen.prisma.file.findMany = async ({ where }) => where.id.in.map((id) => ({ id, mimeType: 'image/png' }));
  const composer = await resolveImageSources({ fileId: 'logo', referenceFileIds: ['logo'], primaryFromHistory: true }, regen);
  assert.deepEqual(composer.map((source) => source.fileId), ['previous', 'logo']);
  const agent = await resolveImageSources({ primaryFromHistory: true }, { ...regen, fileIds: ['logo'] });
  assert.deepEqual(agent.map((source) => source.fileId), ['previous', 'logo']);
  // After a clarification the logo is a RECOVERED id: still the reference the cue names.
  const recovered = await resolveImageSources({ primaryFromHistory: true }, { ...regen, fileIds: ['logo'], recoveredFileIds: ['logo'] });
  assert.deepEqual(recovered.map((source) => source.fileId), ['previous', 'logo']);
  // Without the cue a recovered id never displaces the newest image (unchanged).
  assert.deepEqual((await resolveImageSources({}, { ...regen, fileIds: ['logo'], recoveredFileIds: ['logo'] })).map((source) => source.fileId), ['logo']);
});

test('the reference cap counts the previous image before any reference is read', async () => {
  const records = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`r${i}`, {}]));
  const ctx = await context([{ files: [{ type: 'image', fileId: 'r8' }] }], records);
  let reads = 0;
  const findFirst = ctx.prisma.file.findFirst;
  ctx.prisma.file.findFirst = async (args) => { reads += 1; return findFirst(args); };
  await assert.rejects(
    () => resolveImageSources({ referenceFileIds: ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7'], primaryFromHistory: true }, ctx),
    (error) => error.code === 'E_PARAMS' && /imagen anterior/.test(error.message),
  );
  assert.ok(reads <= 1, `only the history canvas was read (${reads})`);
});

test('arrangeByIntent: with several upload-ordered attachments the photo is the canvas and the logo the material', async () => {
  const ctx = await context([], { logo: { originalName: 'logo.png' }, foto: { originalName: 'foto.jpg' } });
  ctx.prisma.file.findMany = async ({ where }) => where.id.in.map((id) => ({ id, mimeType: 'image/png' }));
  // Chat attachments arrive through ctx.fileIds in upload order.
  const arranged = await resolveImageSources({ arrangeByIntent: 'ponle este logo a la foto' }, { ...ctx, fileIds: ['logo', 'foto'] });
  assert.deepEqual(arranged.map((source) => source.fileId), ['foto', 'logo']);
  assert.deepEqual(arranged.map((source) => source.role), ['canvas', 'material']);
  assert.equal(arranged.arrangement.changed, true);
  assert.equal(arranged.arrangement.canvasId, 'foto');
  // Composer default order: fileId = files[0] and referenceFileIds = files.
  const composer = await resolveImageSources({ fileId: 'logo', referenceFileIds: ['logo', 'foto'], arrangeByIntent: 'ponle este logo a la foto' }, ctx);
  assert.deepEqual(composer.map((source) => source.fileId), ['foto', 'logo']);
  // Without the option the caller's order is law (explicit LLM / API order).
  assert.deepEqual((await resolveImageSources({}, { ...ctx, fileIds: ['logo', 'foto'] })).map((source) => source.fileId), ['logo', 'foto']);
  assert.equal((await resolveImageSources({}, { ...ctx, fileIds: ['logo', 'foto'] })).arrangement, undefined);
  // A canvas the user chose (not one of the uploads) is never rearranged.
  const chosen = await context([], { chosen: { originalName: 'logo-viejo.png' }, logo: { originalName: 'logo.png' }, foto: { originalName: 'foto.jpg' } });
  const pinned = await resolveImageSources({ fileId: 'chosen', referenceFileIds: ['logo', 'foto'], arrangeByIntent: 'ponle este logo a la foto' }, chosen);
  assert.deepEqual(pinned.map((source) => source.fileId), ['chosen', 'logo', 'foto']);
  // A history canvas («la imagen anterior») is the canvas; the uploads stay material.
  const history = await context([{ files: [{ type: 'image', fileId: 'previous' }] }], { previous: {}, logo: { originalName: 'logo.png' }, foto: { originalName: 'foto.jpg' } });
  history.prisma.file.findMany = async ({ where }) => where.id.in.map((id) => ({ id, mimeType: 'image/png' }));
  const cued = await resolveImageSources({ primaryFromHistory: true, arrangeByIntent: 'ponle este logo a la imagen anterior' }, { ...history, fileIds: ['logo', 'foto'] });
  assert.deepEqual(cued.map((source) => source.fileId), ['previous', 'logo', 'foto']);
});

test('arrangeByIntent: real pixels decide when the file names say nothing', async () => {
  const sharp = require('sharp');
  const dir = await fixtures;
  const logoPath = path.join(dir, 'a-small-transparent.png');
  const photoPath = path.join(dir, 'b-large-opaque.jpg');
  await fs.writeFile(logoPath, await sharp({ create: { width: 120, height: 120, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer());
  await fs.writeFile(photoPath, await sharp({ create: { width: 1200, height: 900, channels: 3, background: '#808080' } }).jpeg().toBuffer());
  const ctx = await context([], { a1: { originalName: 'a1.png', path: logoPath }, a2: { originalName: 'a2.jpg', path: photoPath, mimeType: 'image/jpeg' } });
  ctx.prisma.file.findMany = async ({ where }) => where.id.in.map((id) => ({ id, mimeType: id === 'a2' ? 'image/jpeg' : 'image/png' }));
  const arranged = await resolveImageSources({ arrangeByIntent: 'ponle este logo' }, { ...ctx, fileIds: ['a1', 'a2'] });
  assert.deepEqual(arranged.map((source) => source.fileId), ['a2', 'a1']);
  assert.match(arranged.arrangement.reason, /alpha/);
});

test('arrangeByIntent: compositions, explicit order, two photos and a history canvas keep the caller\'s order and say why', async () => {
  const ctx = await context([], { logo: { originalName: 'logo.png' }, foto: { originalName: 'foto.jpg' }, a: { originalName: 'a.jpg' }, b: { originalName: 'b.jpg' } });
  ctx.prisma.file.findMany = async ({ where }) => where.id.in.map((id) => ({ id, mimeType: 'image/png' }));
  const collage = await resolveImageSources({ arrangeByIntent: 'haz un collage con estas dos imágenes' }, { ...ctx, fileIds: ['logo', 'foto'] });
  assert.deepEqual(collage.map((source) => source.fileId), ['logo', 'foto']);
  assert.equal(collage.arrangement.reason, 'composition');
  assert.equal(collage.canvasOrigin, 'explicit');
  const ordinal = await resolveImageSources({ arrangeByIntent: 'quita el fondo de la primera imagen' }, { ...ctx, fileIds: ['logo', 'foto'] });
  assert.deepEqual([ordinal.map((source) => source.fileId), ordinal.arrangement.reason, ordinal.canvasOrigin], [['logo', 'foto'], 'explicit-order', 'explicit']);
  const photos = await resolveImageSources({ arrangeByIntent: 'cambia el fondo de esta foto por este paisaje' }, { ...ctx, fileIds: ['a', 'b'] });
  assert.deepEqual([photos.map((source) => source.fileId), photos.arrangement.reason, photos.canvasOrigin], [['a', 'b'], 'upload-order', 'upload-order']);
  // The words edit the logo: the logo stays the canvas even if the photo were first.
  const recolour = await resolveImageSources({ arrangeByIntent: 'cambia el color del logo' }, { ...ctx, fileIds: ['foto', 'logo'] });
  assert.deepEqual([recolour.map((source) => source.fileId), recolour.canvasOrigin], [['logo', 'foto'], 'ranked']);
  // Pinned and history canvases are certain.
  const pinned = await resolveImageSources({ fileId: 'a', referenceFileIds: ['logo'] }, ctx);
  assert.equal(pinned.canvasOrigin, 'pinned');
  const history = await context([{ files: [{ type: 'image', fileId: 'previous' }] }], { previous: {}, logo: { originalName: 'logo.png' } });
  history.prisma.file.findMany = async ({ where }) => where.id.in.map((id) => ({ id, mimeType: 'image/png' }));
  const cued = await resolveImageSources({ primaryFromHistory: true, arrangeByIntent: 'ponle este logo a la imagen anterior' }, { ...history, fileIds: ['logo'] });
  assert.deepEqual([cued.map((source) => source.fileId), cued.canvasOrigin], [['previous', 'logo'], 'history']);
  // A single source carries no origin.
  assert.equal((await resolveImageSources({ fileId: 'a' }, ctx)).canvasOrigin, undefined);
});
