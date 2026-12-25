'use strict';

// Luis, 2026-12-25: «muéstrame el logo que te pasé» in a new chat. The real
// /api/ai/generate runs here; the model, the account and the database are local
// fixtures.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const { generateHttpApp, turn, parseStream } = require('./helpers/generate-http-app');

test('a picture of another chat is found, shown with the answer and saved with it', async (t) => {
  const h = await generateHttpApp();
  t.after(() => h.close());
  process.env.OPENAI_API_KEY = 'sk-test'; // a text-only model is lent eyes (the client is a stub)
  h.control.reply = async ({ send }) => { send('Este es el logo que me pasaste el 13 de diciembre.'); return 'Este es el logo que me pasaste el 13 de diciembre.'; };

  const file = path.join(h.root, 'logo.png');
  fs.writeFileSync(file, await sharp({ create: { width: 48, height: 32, channels: 3, background: 'red' } }).png().toBuffer());
  const logo = await h.prisma.file.create({ data: {
    userId: 'owner', originalName: 'logo.png', filename: 'logo.png', mimeType: 'image/png', size: 150, path: file, extractedText: '', processingStage: 'ready', deletedAt: null,
  } });
  const earlier = [{
    chatId: 'shop', chatTitle: 'Zapatería', role: 'USER', content: 'este es mi logo', timestamp: new Date(Date.now() - 12 * 86_400_000),
    files: JSON.stringify([{ id: logo.id, name: 'logo.png', type: 'image/png', url: '/uploads/owner/logo.png' }]),
  }];
  h.prisma.chat.findMany = async () => [{ id: 'chat-1' }, { id: 'shop' }];
  h.prisma.$queryRawUnsafe = async (sql, userId, chats) => (/FROM "messages" m JOIN "chats"/.test(sql) && userId === 'owner' ? earlier.filter(({ chatId }) => Array.isArray(chats) && chats.includes(chatId)) : []);

  let count = 0;
  const say = async (prompt, fields = {}) => {
    const res = await h.generate(turn(`memory-${count += 1}`, { prompt, webSearchMode: 'auto', progressProtocol: 2, ...fields }));
    const text = await res.text();
    assert.equal(res.status, 200, text);
    return { ...parseStream(text), saved: h.db.rows.at(-1), question: h.db.rows.at(-2) };
  };

  const shown = await say('muéstrame el logo que te pasé');
  const [picture] = shown.frames.find(({ type }) => type === 'answer_pictures').files;
  assert.deepEqual([picture.fileId, picture.url, picture.name, picture.width], [logo.id, '/uploads/owner/logo.png', 'logo.png', 48]);
  assert.match(picture.formatLabel, /^\d{1,2} [a-z]{3} · Zapatería$/);
  assert.equal(JSON.parse(shown.saved.files)[0].fileId, logo.id, 'it is there when the chat is opened again');
  assert.equal(shown.question.files ?? null, null, 'nobody attached it to the question');
  assert.match(shown.text, /Este es el logo/);
  assert.ok(shown.frames.some(({ label }) => /Encontré la imagen/.test(label || '')));
  assert.match(h.generations.at(-1).context, /You have what the person speaks of: 1\) «logo\.png», sent by the person on/);

  // A question brings it to the model, without showing it.
  const read = await say('¿qué colores tenía el logo que te pasé?');
  assert.deepEqual([h.generations.at(-1).files, read.frames.some(({ type }) => type === 'answer_pictures')], [['logo.png'], false]);

  // Not found: it is said, and nothing is made up.
  const missing = await say('muéstrame la foto de la playa que te mandé');
  assert.ok(!missing.frames.some(({ type }) => type === 'answer_pictures'));
  assert.ok(missing.frames.some(({ label }) => /No encontré esa imagen en tus chats/.test(label || '')));
  assert.match(h.generations.at(-1).context, /did not find it and ask them to attach it/);

  // Any other message searches nothing.
  h.prisma.$queryRawUnsafe = async (sql) => { assert.doesNotMatch(sql, /JOIN "chats"/); return []; };
  assert.ok(!(await say('cuéntame un chiste')).frames.some(({ label }) => /tus imágenes/.test(label || '')));
});
