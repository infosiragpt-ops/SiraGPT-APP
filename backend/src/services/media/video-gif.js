'use strict';

/**
 * A video as an animated GIF, the one format that plays by itself wherever it is
 * pasted. It is made here, so it costs nothing.
 */

const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { promisify } = require('util');
const sharp = require('sharp');
const { probeMedia, resolveOwnedMediaSource, summarizeProbe } = require('../agents/media-inspection-runtime');
const { parseTimeRange } = require('../media-transcript-format');
const { inDigits } = require('./gif-request');
const { saveMadeFile } = require('./made-file');
const { nearestRatio } = require('./picture-format');

const execFile = promisify(require('child_process').execFile);
const LONGEST_S = 15;
// The first one that is not too heavy to send.
const SIZES = [{ side: 480, fps: 12 }, { side: 360, fps: 10 }, { side: 240, fps: 8 }];
const HEAVIEST = 15 * 1024 * 1024;
// A file of a person is read as a video or not at all: never as a list of other files.
const ONLY_VIDEO = ['-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,avi,mpegts,mpeg,flv,asf,ogg'];

/**
 * @param {Buffer|string} video  an MP4, or where a video is kept
 * @param {{ start?: number, seconds?: number }} [part]
 */
async function gifOf(video, { start = 0, seconds = LONGEST_S } = {}) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'sira-gif-'));
  try {
    const output = path.join(folder, 'video.gif');
    const input = typeof video === 'string' ? video : path.join(folder, 'video.mp4');
    if (input !== video) await fs.writeFile(input, video);
    let gif;
    for (const { side, fps } of SIZES) {
      const size = `scale='if(gte(iw,ih),min(${side},iw),-2)':'if(gte(iw,ih),-2,min(${side},ih))':flags=lanczos`;
      await execFile('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...ONLY_VIDEO, '-ss', String(start), '-t', String(seconds), '-i', input,
        '-vf', `fps=${fps},${size},split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`,
        '-loop', '0', output], { timeout: 90_000 });
      gif = await fs.readFile(output);
      if (gif.length <= HEAVIEST) break;
    }
    const { width, height, pageHeight } = await sharp(gif, { animated: true }).metadata();
    return { type: 'gif', mimeType: 'image/gif', buffer: gif, width, height: pageHeight || height };
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
}

/** A GIF as a picture of the chat, kept with the person's files. */
async function asPicture(made, { userId, prompt }) {
  const saved = await saveMadeFile(made, { userId, name: 'animacion.gif', called: prompt });
  return {
    type: 'image', ...saved, prompt, aspectRatio: nearestRatio(made),
    formatLabel: `GIF · ${made.width}×${made.height}${made.cut ? ` · ${LONGEST_S} s` : ''}`,
  };
}

const gifPicture = async (video, whose) => asPicture(await gifOf(video), whose);

const A_FEW_S = 5;
/**
 * The part that a message asks for of a video of `whole` seconds. Without a
 * unit, «del 5 al 8» are seconds: a GIF is short.
 * @returns {{ start: number, seconds: number }}
 */
function partOf(text, whole) {
  const words = inDigits(text);
  const [, amount] = /(\d+(?:[.,]\d+)?) ?(?:s|segs?|segundos?|sec|seconds?)\b/.exec(words) || [];
  const seconds = Number(amount?.replace(',', '.')) || null;
  if (/\d/.test(words)) {
    const timed = /\d:\d|\d ?(?:s|m|seg|sec|min)|(?:segundos?|seconds?|minutos?|minutes?|min) \d/.test(words) ? words : words.replace(/\d/, 'segundo $&');
    const range = parseTimeRange(timed, { durationSec: whole });
    if (range) return { start: range.start || 0, seconds: (range.end ?? Infinity) - (range.start || 0) };
    const [, unit, from] = /\b(segundo|second|minuto|minute) (\d+(?:[.,]\d+)?)/.exec(timed) || [];
    if (from) return { start: Number(from.replace(',', '.')) * (unit.startsWith('m') ? 60 : 1), seconds: seconds || Infinity };
  }
  if (/\b(?:final|ultimos|end|last)\b/.test(words)) return { start: Math.max(0, (whole || 0) - (seconds || A_FEW_S)), seconds: seconds || A_FEW_S };
  if (/\b(?:inicio|principio|comienzo|primeros|beginning|start|first)\b/.test(words)) return { start: 0, seconds: seconds || A_FEW_S };
  return { start: 0, seconds: seconds || Infinity };
}

const refused = (code, message) => Object.assign(new Error(message), { code, forPerson: message });
const WHY = {
  MEDIA_ORIGINAL_NOT_UPLOADED: 'De ese video solo se subió el audio. Adjúntalo otra vez y pide el GIF: así se sube completo.',
  MEDIA_FILE_NOT_FOUND: 'No encontré ese video. Adjúntalo otra vez.',
  MEDIA_TYPE_UNSUPPORTED: 'Un GIF se hace de un video, y ese archivo no lo es.',
};

/**
 * «haz un gif del segundo 3 al 8» beside a video of the person: made from the
 * file where it is kept. `ctx`: whose it is, as resolveOwnedMediaSource takes it.
 */
async function gifOfFile({ fileId, prompt }, ctx) {
  const source = await resolveOwnedMediaSource({ fileId, allowedKinds: ['video'], maxSourceBytes: Number.MAX_SAFE_INTEGER }, ctx)
    .catch((error) => { throw WHY[error.code] ? refused(error.code, WHY[error.code]) : error; });
  try {
    const { durationSeconds: whole, video } = summarizeProbe(await probeMedia(source.localPath));
    if (!video) throw refused('gif_not_a_video', WHY.MEDIA_TYPE_UNSUPPORTED);
    const { start, seconds: asked } = partOf(prompt, whole);
    if (whole && start >= whole) throw refused('gif_part_missing', `El video dura ${Math.round(whole * 10) / 10} s. Di qué parte quieres en GIF.`);
    const made = await gifOf(source.localPath, { start, seconds: Math.min(asked, LONGEST_S) });
    return { ...made, cut: Math.min(asked, whole ? whole - start : 0) > LONGEST_S };
  } finally {
    await source.cleanup();
  }
}

module.exports = { asPicture, gifOf, gifPicture, gifOfFile, partOf };
