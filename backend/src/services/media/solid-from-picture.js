'use strict';

/**
 * A thing with a body, built from one picture of it, or from several of its
 * sides, by the 3D makers of the provider that also makes the videos.
 */

const sharp = require('sharp');
const { cutoutBackground } = require('./image-cutout');
const { readGlb } = require('./glb');

const LONGEST_SIDE = 1536; // of a picture that is sent
const MARGIN = 0.08;
const LARGEST = 150 * 1024 * 1024;
const LIMIT_MS = 6 * 60_000;

const links = ({ front, back, left, right }) => ({
  input_image_url: front, ...(back && { back_image_url: back }), ...(left && { left_image_url: left }), ...(right && { right_image_url: right }),
});
/** The one that answers first, and the one that takes over when it is down. */
const MAKERS = [
  { endpoint: 'fal-ai/trellis-2', input: ({ front }) => ({ image_url: front, resolution: 1024, decimation_target: 60_000, texture_size: 2048 }) },
  { endpoint: 'fal-ai/hunyuan-3d/v3.1/rapid/image-to-3d', input: ({ front }) => ({ input_image_url: front, enable_pbr: true }) },
];
/** Seen from several sides, nothing of it is guessed: no other one reads them all, so none takes its place. */
const MAKERS_OF_SIDES = [{ endpoint: 'fal-ai/hunyuan-3d/v3.1/pro/image-to-3d', input: (sides) => ({ ...links(sides), enable_pbr: true }) }];

const failure = (code, message, cause) => Object.assign(new Error(message, { cause }), { code });

/** The thing alone, whole and as large as it can be. A background that is not plain is taken off by the maker. */
async function framed(buffer) {
  const upright = await sharp(buffer, { limitInputPixels: 80 * 1024 * 1024 }).rotate()
    .resize({ width: LONGEST_SIDE, height: LONGEST_SIDE, fit: 'inside', withoutEnlargement: true }).toBuffer();
  const alone = await cutoutBackground(upright).catch(() => null);
  if (!alone) return { buffer: await sharp(upright).flatten({ background: '#ffffff' }).jpeg({ quality: 93, chromaSubsampling: '4:4:4' }).toBuffer(), mimeType: 'image/jpeg' };
  const { data, info } = await sharp(alone).trim({ threshold: 1 }).png().toBuffer({ resolveWithObject: true });
  const side = Math.ceil(Math.max(info.width, info.height) * (1 + 2 * MARGIN));
  const [left, top] = [Math.floor((side - info.width) / 2), Math.floor((side - info.height) / 2)];
  return {
    buffer: await sharp(data).extend({ left, top, right: side - info.width - left, bottom: side - info.height - top, background: { r: 255, g: 255, b: 255, alpha: 0 } }).png().toBuffer(),
    mimeType: 'image/png',
  };
}

async function download(url, signal) {
  if (!/^https:\/\//.test(String(url))) throw failure('E_PROVIDER', 'the provider gave no model');
  const response = await fetch(url, { signal });
  if (!response.ok || !response.body) throw failure('E_PROVIDER', `the model could not be downloaded (${response.status})`);
  const parts = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.length;
    if (size > LARGEST) throw failure('E_PROVIDER', 'the model is too large');
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/** Why it was not made, in a code: what another try or another maker cannot cure goes back at once. */
function readFailure(error) {
  const { code, statusCode } = require('../fal/fal-video-errors').classifyFalVideoError(error);
  if (code === 'fal_auth_failed') return failure('E_AUTH', 'the provider rejects its key', error);
  if (code === 'fal_quota_or_rate_limit') return failure('E_QUOTA', 'the provider has no credit or no room', error);
  if (code === 'fal_invalid_video_request' && statusCode !== 404) return failure('E_CONTENT', 'the provider did not take the picture', error);
  return null;
}

/** What the provider needs to work, or null when nobody connected it. */
async function solidMaker({ prisma, fal } = {}) {
  if (fal) return fal;
  const { apiKey } = await require('../fal/fal-auth').resolveFalApiKey({ prisma });
  return apiKey ? require('@fal-ai/client').createFalClient({ credentials: apiKey }) : null;
}

/**
 * @param {{ front: { buffer: Buffer }, back?: { buffer: Buffer }, left?: { buffer: Buffer }, right?: { buffer: Buffer } }} sides
 * @param {{ fal: object, signal?: AbortSignal, another?: () => void }} by  `another`: told when a second maker takes over
 * @returns {Promise<Buffer>}  a GLB
 */
async function buildSolid(sides, { fal, signal, another = () => {} }) {
  const sent = {};
  for (const [side, picture] of Object.entries(sides)) {
    if (!picture) continue;
    const { buffer, mimeType } = await framed(picture.buffer); // eslint-disable-line no-await-in-loop
    sent[side] = await fal.storage.upload(new Blob([buffer], { type: mimeType })).catch((error) => { throw readFailure(error) || failure('E_PROVIDER', 'the picture could not be sent', error); }); // eslint-disable-line no-await-in-loop
  }
  const several = Object.keys(sent).length > 1;
  let last = null;
  for (const { endpoint, input } of several ? MAKERS_OF_SIDES : MAKERS) {
    signal?.throwIfAborted();
    if (last) another();
    const limit = AbortSignal.any([signal, AbortSignal.timeout(LIMIT_MS)].filter(Boolean));
    let request = null;
    // Nobody waits for it any more: the provider does not go on with it.
    const leave = () => { if (request) fal.queue.cancel(endpoint, { requestId: request }).catch(() => {}); };
    limit.addEventListener('abort', leave, { once: true });
    try {
      // eslint-disable-next-line no-await-in-loop
      const { data } = await Promise.race([
        fal.subscribe(endpoint, { input: input(sent), logs: false, abortSignal: limit, onEnqueue: (id) => { request = id; if (limit.aborted) leave(); } }),
        new Promise((_, reject) => { limit.addEventListener('abort', () => reject(limit.reason), { once: true }); }),
      ]);
      const glb = await download(data?.model_glb?.url || data?.model_urls?.glb?.url, limit); // eslint-disable-line no-await-in-loop
      readGlb(glb);
      return glb;
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      const final = error?.code === 'E_PROVIDER' ? null : readFailure(error);
      if (final) throw final;
      last = error;
      console.warn(`[model-3d] ${endpoint} failed:`, String(error?.message || error).slice(0, 200));
    } finally {
      limit.removeEventListener('abort', leave);
    }
  }
  throw Object.assign(failure('E_PROVIDER', 'no maker could build it', last), { several });
}

module.exports = { solidMaker, buildSolid, framed };
