'use strict';

/**
 * What the chat shows while a picture is drawn, and the request that draws it
 * again. They are saved with the task of the picture, so a page that opens the
 * chat later has both.
 */

const { formatLabel, nearestRatio } = require('./picture-format');

const REQUEST = [
  'prompt', 'userText', 'fileId', 'referenceFileIds', 'eachFileIds', 'documentFileIds', 'operation', 'background',
  'aspectRatio', 'quality', 'imageCount', 'target', 'replyToImage',
];

/** Where the person already sees the picture that is being changed. */
function shownAt({ fileId, record, metadata }, userId) {
  const link = metadata?.url || metadata?.downloadUrl;
  if (link) return link;
  if (!record) return `/api/agent/artifact/${String(fileId).replace(/^artifact:/, '')}`;
  return `/uploads/${/^generated-/.test(record.filename) ? 'images' : userId}/${record.filename}`;
}

/**
 * A picture that is being drawn, or ready.
 * @param {{ size: { width: number, height: number }, format?: object|null, title?: string, source?: object|null, url?: string }} picture
 *        `title`: what it is called in its set. `source`: the picture being changed (image-source.js)
 */
function pictureFrame({ size, format, title, source, url }, userId) {
  const label = [title, formatLabel(format)].filter(Boolean).join(' · ');
  return {
    aspectRatio: `${size.width}:${size.height}`,
    ...(label ? { label } : {}),
    ...(source ? { sourceUrl: shownAt(source, userId) } : {}),
    ...(url ? { url } : {}),
  };
}

/**
 * @param {object} card
 * @param {object} card.body     the request, as it arrived
 * @param {object[]} card.pictures  what `pictureFrame` takes: one for each format, or for each picture that changes
 * @param {number} card.count    how many of the first one, when it is the only one
 * @param {{ x: number, y: number, width: number, height: number }} [card.zone]
 *        the marked zone. What was painted over it is a picture by itself: only
 *        its bounds are kept.
 */
function pictureCard({ body, pictures, count, zone, userId }) {
  const request = Object.fromEntries(REQUEST.filter((key) => body[key] != null).map((key) => [key, body[key]]));
  if (Number.isFinite(zone?.width)) request.selection = { x: zone.x, y: zone.y, width: zone.width, height: zone.height };
  const formats = pictures.map((picture) => pictureFrame(picture, userId));
  return {
    ...formats[0],
    imageCount: formats.length > 1 ? formats.length : count,
    ...(formats.length > 1 ? { formats } : {}),
    request,
  };
}

// What a picture keeps when it is shown again in another answer.
const SAME = [
  'name', 'mimeType', 'aspectRatio', 'formatLabel', 'title', 'prompt', 'parentFileId', 'referenceFileIds', 'rootFileId', 'version', 'operation', 'processing',
  'model', 'provider', 'quality', 'visualAnchor', 'visualDna', 'activeOverrides',
];

/** An earlier picture, as the file of a new answer: the next request works on it. */
function pictureAgain(source, { size, prompt, userId }) {
  const { record, metadata = {}, mimeType } = source;
  const kept = Object.fromEntries(SAME.filter((key) => metadata?.[key] != null).map((key) => [key, metadata[key]]));
  return {
    name: record?.originalName || metadata?.filename || 'imagen', mimeType, prompt, aspectRatio: nearestRatio(size),
    ...kept,
    type: 'image', url: shownAt(source, userId), fileId: source.fileId, width: size.width, height: size.height,
    next: require('./picture-review').usuallyNext(kept.prompt || prompt),
  };
}

/**
 * The pictures that the person goes back to («vuelve a la anterior»), each with its size and its file.
 * @param {string[]} ids
 * @param {{ access: object, prompt: string }} request  `access`: what resolveImageSources needs
 */
async function picturesAgain(ids, { access, prompt }) {
  const { resolveImageSources } = require('./image-source');
  const { shapeOf } = require('./picture-file');
  const { usuallyNextOfSeveral } = require('./picture-review');
  const shown = [];
  for (const id of ids) {
    const [source] = await resolveImageSources({ fileId: id }, access);
    if (!source) continue;
    const size = await shapeOf(source.buffer);
    shown.push({ source, size, file: pictureAgain(source, { size, prompt, userId: access.userId }) });
  }
  const ofAll = shown.length > 1 ? { next: usuallyNextOfSeveral(prompt) } : {};
  return shown.map((picture, index) => ({ ...picture, file: { ...picture.file, index: index + 1, count: shown.length, ...ofAll } }));
}

module.exports = { pictureCard, pictureFrame, picturesAgain, shownAt };
