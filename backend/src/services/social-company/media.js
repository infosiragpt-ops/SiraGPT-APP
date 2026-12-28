'use strict';

const MAX_SOCIAL_IMAGE_BYTES = 5 * 1024 * 1024;
const PICTURE_MS = 4 * 60_000; // a post that is still being published after ten minutes is taken for lost (worker.js)

function postConfig(post) {
  return post?.config && typeof post.config === 'object' && !Array.isArray(post.config)
    ? post.config
    : {};
}

function mediaPrompt(post) {
  const config = postConfig(post);
  if (config.generateImage !== true) return '';
  return String(config.mediaBrief || '').trim().slice(0, 2_000);
}

async function defaultTransformImage(buffer) {
  // Lazy-load native sharp bindings only when a publication actually needs media.
  // eslint-disable-next-line global-require
  const sharp = require('sharp');
  const attempts = [
    { width: 2_048, quality: 88 },
    { width: 1_600, quality: 78 },
    { width: 1_200, quality: 68 },
  ];
  let output = null;
  for (const attempt of attempts) {
    // eslint-disable-next-line no-await-in-loop
    output = await sharp(buffer)
      .rotate()
      .resize({
        width: attempt.width,
        height: attempt.width,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .jpeg({ quality: attempt.quality, mozjpeg: true })
      .toBuffer();
    if (output.length <= MAX_SOCIAL_IMAGE_BYTES) break;
  }
  if (!output || output.length === 0 || output.length > MAX_SOCIAL_IMAGE_BYTES) {
    const error = new Error('Generated image exceeds the 5 MB social publishing limit');
    error.code = 'SOCIAL_IMAGE_TOO_LARGE';
    throw error;
  }
  return { buffer: output, mime: 'image/jpeg' };
}

/**
 * The picture of a post. Some are published without anybody seeing them, so this one is
 * looked at first and what is wrong in it is put right once (media/picture-harness.js).
 */
async function paintForPost(prompt, { paint, look }) {
  // eslint-disable-next-line global-require
  const engine = require('../media/image-engine');
  // eslint-disable-next-line global-require
  const { nearestRatio } = require('../media/picture-format');
  // eslint-disable-next-line global-require
  const { paintUntilRight, inItsPlace, untilThen } = require('../media/picture-harness');
  const endsAt = Date.now() + PICTURE_MS;
  const timeLeft = () => endsAt - Date.now();
  const canvas = { aspectRatio: '1:1', quality: '1K', n: 1 };
  /** A refusal ends it with its own reason. */
  const painted = async (work) => {
    const result = await work;
    if (result?.ok && result.images?.[0]?.b64) return result;
    throw Object.assign(new Error(result?.error || 'Image provider returned no image'), { code: result?.code || 'SOCIAL_IMAGE_GENERATION_FAILED' });
  };
  let route = null; // the one that painted it puts it right
  return paintUntilRight({
    instruction: prompt,
    request: prompt,
    // eslint-disable-next-line global-require
    ask: look === undefined ? require('../ai/short-answer').visionReader() : look,
    paint: async (words) => {
      const result = await painted(paint({ ...canvas, prompt: words, signal: untilThen(timeLeft()) }));
      route = { provider: result.provider, model: result.model };
      return result;
    },
    repair: (picture, part) => (engine.canEditImage(route) ? inItsPlace({
      edit: ({ canvas: view, ...spec }) => painted(engine.editImage({
        ...canvas, ...spec, ...route, ...(view ? { canvas: view, aspectRatio: nearestRatio(view) } : {}), signal: untilThen(timeLeft()),
      })),
      shapeFor: (view) => engine.paintedShape({ ...route, canvas: view }),
      mayRepeat: () => false,
    })(picture, part) : null),
    timeLeft,
  });
}

async function prepareMediaForPost({
  post,
  imageGenerator = null,
  transformImage = defaultTransformImage,
  look = undefined,
} = {}) {
  const prompt = mediaPrompt(post);
  if (!prompt) {
    return {
      media: null,
      metadata: { status: 'not_requested' },
    };
  }

  try {
    // eslint-disable-next-line global-require
    const paint = imageGenerator || require('../media/image-engine').generateImage;
    const result = await paintForPost(prompt, { paint, look });
    const raw = Buffer.from(result.images[0].b64, 'base64');
    if (!raw.length) {
      const error = new Error('Image provider returned an empty image');
      error.code = 'SOCIAL_IMAGE_EMPTY';
      throw error;
    }
    const normalized = await transformImage(raw, result?.images?.[0]?.mime || 'image/png');
    if (!Buffer.isBuffer(normalized?.buffer) || !normalized.buffer.length) {
      const error = new Error('Generated image normalization returned no data');
      error.code = 'SOCIAL_IMAGE_NORMALIZATION_FAILED';
      throw error;
    }
    // eslint-disable-next-line global-require
    const { said } = require('../media/picture-harness').whatIsLeft([result], prompt);
    return {
      media: {
        buffer: normalized.buffer,
        mime: normalized.mime || 'image/jpeg',
        altText: prompt.slice(0, 120),
        generated: true,
      },
      metadata: {
        status: 'generated',
        provider: result.provider || null,
        model: result.model || null,
        bytes: normalized.buffer.length,
        mime: normalized.mime || 'image/jpeg',
        ...(said ? { stillWrong: said } : {}),
      },
    };
  } catch (error) {
    return {
      media: null,
      metadata: {
        status: 'failed',
        code: String(error?.code || 'SOCIAL_IMAGE_GENERATION_FAILED').slice(0, 80),
        message: String(error?.message || 'Image generation failed').slice(0, 240),
      },
    };
  }
}

module.exports = {
  MAX_SOCIAL_IMAGE_BYTES,
  mediaPrompt,
  postConfig,
  prepareMediaForPost,
  _internal: {
    defaultTransformImage,
  },
};
