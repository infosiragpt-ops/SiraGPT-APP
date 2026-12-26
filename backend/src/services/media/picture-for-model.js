'use strict';

/**
 * A picture as every model reads it: PNG, JPEG or WebP. A GIF, an AVIF, the HEIC
 * of a phone, a BMP or an SVG go as a copy; an animation, as its first frame.
 */

const { normalizeImageInput, sniffImageFormat } = require('../ocr-input');

/** The types that can be opened here. */
const isPictureType = (mimeType) => /^image\/(?:png|jpe?g|webp|gif|avif|hei[cf]|(?:x-ms-)?bmp|tiff|svg\+xml)$/i.test(String(mimeType || ''));

const isAnimatedWebp = (buffer) => buffer.toString('latin1', 12, 16) === 'VP8X' && Boolean(buffer[20] & 2);

/**
 * @param {Buffer} buffer
 * @param {string} [mimeType]  what its file says it is
 * @returns {Promise<{ buffer: Buffer, mimeType: string }|null>} its own bytes when every model reads them; null when it cannot be opened
 */
async function pictureForModel(buffer, mimeType) {
  const type = sniffImageFormat(buffer, { mime: mimeType });
  if (type === 'png' || type === 'jpeg' || (type === 'webp' && !isAnimatedWebp(buffer))) return { buffer, mimeType: `image/${type}` };
  const { pages: [page] } = await normalizeImageInput(buffer, { mime: mimeType, maxPages: 1, osd: false });
  return page ? { buffer: page.buffer, mimeType: page.mime } : null;
}

module.exports = { isPictureType, pictureForModel };
