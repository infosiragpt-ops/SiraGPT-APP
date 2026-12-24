'use strict';

// PDF.js reports the origin and width of a text run but not each glyph.
// Get actual word boxes from Poppler. Never interpolate characters or assume
// a monospace font. Send bytes on stdin, with a fixed command and no shell.
const { execFile } = require('node:child_process');
const { XMLParser } = require('fast-xml-parser');

function extract(buffer) {
  return new Promise((resolve, reject) => {
    const child = execFile('pdftotext', ['-bbox-layout', '-cropbox', '-enc', 'UTF-8', '-', '-'], {
      timeout: 10000, killSignal: 'SIGKILL', maxBuffer: 6 * 1024 * 1024, windowsHide: true,
      encoding: 'utf8', env: { PATH: process.env.PATH, LANG: 'C.UTF-8' },
    }, (error, output) => error ? reject(new Error('pdf_positions_unavailable')) : resolve(output));
    child.stdin.on('error', () => {}); // process exit and EPIPE are reported by the callback
    child.stdin.end(buffer);
  });
}

async function wordPages(buffer) {
  const xml = await extract(buffer);
  const body = xml.slice(xml.indexOf('<body>'), xml.indexOf('</body>') + 7);
  if (!body.startsWith('<body>') || !body.endsWith('</body>') || body.includes('<!')) throw new Error('pdf_positions_invalid');
  const parser = new XMLParser({ ignoreAttributes: false, parseTagValue: false, trimValues: false,
    isArray: name => ['page', 'flow', 'block', 'line', 'word'].includes(name) });
  const pages = parser.parse(body).body?.doc?.page;
  if (!Array.isArray(pages) || !pages.length || pages.length > 150) throw new Error('pdf_positions_invalid');
  return pages.map(page => ({
    width: Number(page['@_width']), height: Number(page['@_height']),
    lines: (page.flow || []).flatMap(flow => flow.block || []).flatMap(block => block.line || []).map(line => {
      let text = '';
      const words = (line.word || []).map(word => {
        const value = String(word['#text'] || '').normalize('NFC');
        const left = Number(word['@_xMin']), right = Number(word['@_xMax']);
        const top = Number(word['@_yMin']), bottom = Number(word['@_yMax']);
        if (!value || ![left, right, top, bottom].every(Number.isFinite) || left >= right || top >= bottom) {
          throw new Error('pdf_positions_invalid');
        }
        if (text) text += ' ';
        const start = text.length;
        text += value;
        return { start, end: text.length, left, right, top, bottom };
      });
      return { text, words };
    }),
  }));
}

function wordRect(data, geometry, { item, start, end }) {
  const [left, bottom, right, top] = geometry.box;
  if (geometry.unit !== 1 || Math.abs(data.width - (right - left)) > .05 ||
      Math.abs(data.height - (top - bottom)) > .05 || item.dir !== 'ltr' ||
      item.matrix[0] <= 0 || item.matrix[3] <= 0 || Math.abs(item.matrix[1]) > .001 ||
      Math.abs(item.matrix[2]) > .001) return null;
  const candidates = [];
  for (const { words, text } of data.lines) {
    if (text !== item.text || !words.length) continue;
    if (Math.abs(left + words[0].left - item.x) > 1 ||
        Math.abs(words.at(-1).right - words[0].left - item.width) > 1) continue;
    const from = words.findIndex(word => word.start === start), to = words.findIndex(word => word.end === end);
    if (from < 0 || to < from) continue;
    const box = [right, top, left, bottom];
    let aligned = true;
    for (let i = from; i <= to; i++) {
      const word = words[i];
      if (top - word.top < item.y || top - word.bottom > item.y ||
          (i > from && word.left < words[i - 1].right - .2)) aligned = false;
      box[0] = Math.min(box[0], left + word.left);
      box[1] = Math.min(box[1], top - word.bottom);
      box[2] = Math.max(box[2], left + word.right);
      box[3] = Math.max(box[3], top - word.top);
    }
    if (aligned && box[0] >= left && box[1] >= bottom && box[2] <= right && box[3] <= top &&
        box[2] - box[0] > 1 && box[3] - box[1] > 1) candidates.push(box);
  }
  return candidates.length === 1 ? candidates[0] : null;
}

module.exports = { wordPages, wordRect };
