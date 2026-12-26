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
const { saveMadeFile } = require('./made-file');
const { nearestRatio } = require('./picture-format');

const execFile = promisify(require('child_process').execFile);
const LONGEST_S = 15;
// The first one that is not too heavy to send.
const SIZES = [{ side: 480, fps: 12 }, { side: 360, fps: 10 }, { side: 240, fps: 8 }];
const HEAVIEST = 15 * 1024 * 1024;

/** @param {Buffer} video  an MP4 */
async function gifOf(video) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'sira-gif-'));
  try {
    const [input, output] = ['video.mp4', 'video.gif'].map((name) => path.join(folder, name));
    await fs.writeFile(input, video);
    let gif;
    for (const { side, fps } of SIZES) {
      const size = `scale='if(gte(iw,ih),min(${side},iw),-2)':'if(gte(iw,ih),-2,min(${side},ih))':flags=lanczos`;
      await execFile('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-t', String(LONGEST_S), '-i', input,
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

/** The GIF of a video as a picture of the chat, kept with the person's files. */
async function gifPicture(video, { userId, prompt }) {
  const made = await gifOf(video);
  const saved = await saveMadeFile(made, { userId, name: 'animacion.gif', called: prompt });
  return { type: 'image', ...saved, prompt, aspectRatio: nearestRatio(made), formatLabel: `GIF · ${made.width}×${made.height}` };
}

module.exports = { gifOf, gifPicture };
