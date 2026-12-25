'use strict';

/**
 * What the chat shows while a picture is drawn, and the request that draws it
 * again. They are saved with the task of the picture, so a page that opens the
 * chat later has both.
 */

const REQUEST = [
  'prompt', 'userText', 'fileId', 'referenceFileIds', 'documentFileIds', 'operation', 'background',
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
 * @param {object} card
 * @param {object} card.body     the request, as it arrived
 * @param {{ width: number, height: number }} card.canvas  the proportions of the result
 * @param {number} card.count
 * @param {object} [card.source] the picture being changed (image-source.js)
 * @param {{ x: number, y: number, width: number, height: number }} [card.zone]
 *        the marked zone. What was painted over it is a picture by itself: only
 *        its bounds are kept.
 */
function pictureCard({ body, canvas, count, source, zone, userId }) {
  const request = Object.fromEntries(REQUEST.filter((key) => body[key] != null).map((key) => [key, body[key]]));
  if (Number.isFinite(zone?.width)) request.selection = { x: zone.x, y: zone.y, width: zone.width, height: zone.height };
  return {
    aspectRatio: `${canvas.width}:${canvas.height}`,
    imageCount: count,
    ...(source ? { sourceUrl: shownAt(source, userId) } : {}),
    request,
  };
}

module.exports = { pictureCard };
