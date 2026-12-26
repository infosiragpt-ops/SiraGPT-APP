import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isMediaUnderstandingTurn, resolveMediaFollowupFiles } from '../lib/chat/composer-files';
import { collectLatestVideoReferenceUrls, ownVideoForGif, pictureAddresses, resolveVideoReferenceUrls, videoShapeOf } from '../lib/chat/video-references';
const base = { backendBaseUrl: 'https://api.example.com', getFile: async () => { throw new Error('not found'); } };
test('video references retain data images and reply artifact URLs', async () => {
  const data = 'data:image/png;base64,aGVsbG8=';
  const urls = await resolveVideoReferenceUrls({ ...base, sourceImageUrls: [data, '/api/agent/artifact/abcdef'] });
  assert.deepEqual(urls, [data, 'https://api.example.com/api/agent/artifact/abcdef']);
});
test('video uses explicit selected snapshots, excludes stale composer uploads', async () => {
  const urls = await resolveVideoReferenceUrls({ ...base, fileIds: ['chosen'], sourceImageFiles: [{ id: 'chosen', type: 'image/png', url: '/uploads/u/chosen.png' }], uploadedFiles: [{ id: 'stale', type: 'image/png', url: '/uploads/u/stale.png' }] });
  assert.deepEqual(urls, ['https://api.example.com/uploads/u/chosen.png']);
});
test('missing references stop generation instead of downgrading to text-only video', async () => {
  await assert.rejects(resolveVideoReferenceUrls({ ...base, fileIds: ['missing'] }), /recuperar/);
});
test('local browser previews resolve persisted image before cloud generation', async () => {
  const urls = await resolveVideoReferenceUrls({ ...base, fileIds: ['img'], sourceImageFiles: [{ id: 'img', type: 'image/png', url: 'blob:https://app.example.com/preview' }], getFile: async () => ({ mimeType: 'image/png', filename: 'img.png', userId: 'u' }) });
  assert.deepEqual(urls, ['https://api.example.com/uploads/u/img.png']);
});

test('video follow-up reuses the latest uploaded image turn and keeps all references', () => {
  const files = Array.from({ length: 7 }, (_, i) => ({ type: 'image/png', url: `/uploads/u/ref${i}.png` }));
  const urls = collectLatestVideoReferenceUrls([
    { role: 'ASSISTANT', files: [{ type: 'image/png', url: '/uploads/u/old.png' }] },
    { role: 'USER', files },
    { role: 'ASSISTANT', content: 'He revisado tus imágenes.' },
    { role: 'ASSISTANT', deletedAt: 'today', files: [{ type: 'image/png', url: '/uploads/u/deleted.png' }] },
  ]);
  assert.deepEqual(urls.map((url) => new URL(url, base.backendBaseUrl).pathname), files.map((file) => file.url));
});
test('a photo sent a moment ago is read where it is kept, not from its preview in the page', async () => {
  const photo = { id: 'photo', type: 'image/png', preview: 'blob:https://app.example.com/preview', url: '/uploads/u/foto.png' };
  const urls = collectLatestVideoReferenceUrls([{ role: 'USER', content: 'anímala', files: [photo] }, { role: 'ASSISTANT', files: [{ type: 'video', operationId: 'op' }] }]);
  const sent = await resolveVideoReferenceUrls({ ...base, sourceImageUrls: urls });
  assert.deepEqual(sent.map((url) => new URL(url).pathname), ['/uploads/u/foto.png']);
});

test('asynchronous first-reference lookup keeps the requested image order', async () => {
  const urls = await resolveVideoReferenceUrls({ ...base, fileIds: ['first', 'second'], sourceImageFiles: [
    { id: 'first', type: 'image/png', url: 'blob:https://app.example.com/pending' },
    { id: 'second', type: 'image/png', url: '/uploads/u/second.png' },
  ], getFile: async () => ({ file: { mimeType: 'image/png', url: '/uploads/u/first.png' } }) });
  assert.deepEqual(urls, ['https://api.example.com/uploads/u/first.png', 'https://api.example.com/uploads/u/second.png']);
});
test('removed image cannot be resurrected from the legacy text URL', () => {
  const urls = collectLatestVideoReferenceUrls([{ role: 'ASSISTANT', content: 'https://example.com/hidden.png', files: [
    { type: 'image/png', url: 'https://example.com/hidden.png', deletedAt: 'today' },
  ] }]);
  assert.deepEqual(urls, []);
});
test('a picture that moves keeps its shape, among the ones its model takes', () => {
  const strict = ['16:9', '9:16'];
  assert.equal(videoShapeOf({ width: 1536, height: 1024 }, 'fal-ai/kling-video/v3'), '16:9');
  assert.equal(videoShapeOf({ width: 1080, height: 1350 }, 'fal-ai/kling-video/v3'), '9:16');
  assert.equal(videoShapeOf({ width: 1024, height: 1024 }, 'bytedance/seedance-2.0'), '1:1');
  assert.equal(videoShapeOf({ width: 1024, height: 1024 }, 'fal-ai/veo3.1/fast'), 'auto');
  assert.equal(videoShapeOf({ width: 1024, height: 1024 }, 'google/gemini-omni-flash/v1.1', strict), '16:9');
  assert.equal(videoShapeOf({ width: 1000, height: 1024 }, 'google/gemini-omni-flash/v1.1', strict), '9:16');
  // One that did not load leaves the shape that the person has.
  assert.equal(videoShapeOf(null, 'bytedance/seedance-2.0'), null);
  assert.equal(videoShapeOf({}, 'bytedance/seedance-2.0'), null);
});

test('the pictures that have to move are read where they are: a file, or the link of one drawn inside an answer', () => {
  const messages = [{ role: 'ASSISTANT', content: '/uploads/images/cat.png', files: [{ type: 'image', fileId: 'cat', url: '/uploads/images/cat.png' }] }];
  const [cat, story] = pictureAddresses(['cat', 'artifact:a1b2c3d4e5'], messages);
  assert.match(cat, /\/uploads\/images\/cat\.png$/);
  assert.equal(story, '/api/agent/artifact/a1b2c3d4e5');
  // One that is not here has no address: nothing else moves in its place.
  assert.deepEqual(pictureAddresses(['lost'], messages), []);
});
test('a GIF of the video that the person sent, and then of another part of it', () => {
  const clip = { id: 'v1', name: 'Mi viaje.mp4', type: 'video/mp4' };
  const sound = { id: 's1', name: 'Clase 3.audio.ogg', type: 'audio/ogg' };
  const photo = { id: 'p1', name: 'foto.png', type: 'image/png' };
  const made = { role: 'ASSISTANT', files: JSON.stringify([{ type: 'image', operationId: 'op', ownVideo: 'v1', url: '/uploads/images/a.gif' }]) };
  for (const text of ['haz un gif de este video', 'pásalo a gif', 'un gif de los primeros 3 segundos', 'quiero un gif del segundo 3 al 8']) {
    assert.deepEqual(ownVideoForGif(text, [photo, clip], []), { files: [clip] }, text);
  }
  // Of a long video only the sound may be here: the server says so.
  assert.deepEqual(ownVideoForGif('conviértelo en gif', [sound], []), { files: [sound] });
  assert.deepEqual(ownVideoForGif('mejor del segundo 5 al 8', [], [made, { role: 'USER', content: 'gracias' }]), { files: [] });
  assert.equal(ownVideoForGif('mejor del segundo 5 al 8', [], [made, { files: JSON.stringify([photo]) }]), null);
  // What else is said with a video, or after its GIF.
  for (const text of ['transcríbelo', 'haz un gif en blanco y negro', 'un gif de un gato bailando', 'del minuto 30 al 45', 'no quiero un gif']) {
    assert.equal(ownVideoForGif(text, [clip], []), null, text);
  }
  assert.equal(ownVideoForGif('haz un gif de esta foto', [photo], []), null);
  assert.equal(ownVideoForGif('más lento', [], [made]), null);

  // None of it is a transcription, although it names a video and its seconds.
  const sent = { role: 'USER', content: 'haz un gif de este video', files: JSON.stringify([clip]) };
  assert.equal(isMediaUnderstandingTurn('quiero un gif del segundo 3 al 8', [clip]), false);
  assert.deepEqual(resolveMediaFollowupFiles('mejor del segundo 5 al 8', [sent, made]), []);
  assert.equal(isMediaUnderstandingTurn('transcribe del segundo 3 al 8', [clip]), true);
  assert.equal(resolveMediaFollowupFiles('transcribe del segundo 5 al 8', [sent, made]).length, 1);
});
