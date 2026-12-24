'use strict';

// Both chat extraction and an explicit, editable conversion use a one-shot
// worker. The API never runs Office on a user's binary or shares a named
// output directory between requests. The local development driver is not
// isolated, even if the machine happens to have LibreOffice installed.
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { composeAbortSignals, throwIfAborted } = require('../utils/abort-signals');

const TYPES = Object.freeze({
  doc: 'application/msword',
  xls: 'application/vnd.ms-excel',
  ppt: 'application/vnd.ms-powerpoint',
});
const LEGACY_EXTENSIONS = new Set(Object.keys(TYPES));
const OLE = Buffer.from('d0cf11e0a1b11ae1', 'hex');
const SCRIPT = path.join(__dirname, 'document-pipeline', 'legacy-office.py');
const TIMEOUT_MS = Math.max(1000, Math.min(120000, parseInt(process.env.LEGACY_CONVERT_TIMEOUT_MS, 10) || 90000));
const MAX_BYTES = 20 * 1024 * 1024;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function isLegacyFormat(extension) {
  return typeof extension === 'string' && Object.hasOwn(TYPES, extension.toLowerCase());
}

function legacyMimeForExtension(ext) {
  return isLegacyFormat(ext) ? TYPES[ext.toLowerCase()] : null;
}

class ConversionError extends Error {
  constructor(status = 503) {
    super('Office conversion unavailable');
    this.status = status;
    this.code = 'legacy_conversion_unavailable';
  }
}

const openWorker = options => require('./doc-agent/sandbox').createSandbox(options);

async function withWorker(open, parent, timeoutMs, job) {
  const { signal, cleanup } = composeAbortSignals([parent], { timeoutMs });
  let worker, cancel;
  const dispose = async handle => {
    try { await handle?.destroy(); } catch { /* the document service also expires sessions */ }
  };
  try {
    throwIfAborted(signal);
    const stopped = new Promise((_, reject) => {
      cancel = () => reject(new ConversionError(signal.reason?.name === 'TimeoutError' ? 504 : 499));
      signal.addEventListener('abort', cancel, { once: true });
    });
    const run = async () => {
      const handle = await open({ signal, persistKey: null });
      if (signal.aborted) {
        await dispose(handle);
        throw new ConversionError();
      }
      worker = handle;
      if (!['docker', 'remote'].includes(worker?.driver) || worker.persistent !== false || worker.persistKey) {
        throw new ConversionError();
      }
      const result = await job(worker, signal);
      throwIfAborted(signal);
      return result;
    };
    return await Promise.race([stopped, run()]);
  } catch (e) {
    if (e instanceof ConversionError) throw e;
    throw new ConversionError(signal.aborted ? 499 : 503);
  } finally {
    if (cancel) signal.removeEventListener('abort', cancel);
    cleanup();
    await dispose(worker);
  }
}

function createLegacyConverter({ open = openWorker, timeoutMs = TIMEOUT_MS } = {}) {
  return async function convert(buffer, extension, { signal, purpose = 'copy' } = {}) {
    if (!isLegacyFormat(extension) || !['copy', 'text', 'preview'].includes(purpose)) throw new ConversionError(415);
    if (!Buffer.isBuffer(buffer) || buffer.length < 512 || !buffer.subarray(0, 8).equals(OLE)) throw new ConversionError(422);
    if (buffer.length > MAX_BYTES) throw new ConversionError(413);
    const ext = extension.toLowerCase();
    return withWorker(open, signal, timeoutMs, async (worker, live) => {
      const check = () => throwIfAborted(live);
      const script = await fs.readFile(SCRIPT);
      check();
      await worker.putFile('convert.py', script);
      check();
      await worker.putFile('source.' + ext, buffer);
      check();
      // Both substitutions are fixed enumerations checked above. No file
      // name, path, options or commands from the client enter the command.
      const result = await worker.exec('python3 -I -B convert.py ' + ext + ' ' + purpose, { timeoutMs, signal: live });
      check();
      if (result.exitCode !== 0 || result.timedOut || result.overflowed) {
        throw new ConversionError(result.timedOut ? 504 : result.exitCode === 65 ? 422 : 503);
      }
      const name = { copy: 'source.' + ext + 'x', text: 'result.txt', preview: 'source.pdf' }[purpose];
      const body = await worker.readFile(name);
      check();
      if (!Buffer.isBuffer(body) || !body.length) throw new ConversionError(422);
      if (body.length > (purpose === 'text' ? 2_000_000 : MAX_BYTES)) throw new ConversionError(413);
      // Bind both transfers to the same command. A successful exit and a
      // ZIP or PDF header alone would accept stale or truncated file data.
      const receipt = ['office-v1', ext, purpose, digest(buffer), body.length, digest(body)].join(' ');
      if (typeof result.stdout !== 'string' || receipt !== result.stdout.trim()) throw new ConversionError();
      if (purpose === 'preview') {
        if (body.subarray(0, 5).toString() !== '%PDF-' || !/%%EOF\s*$/.test(body.subarray(-1024).toString('latin1'))) {
          throw new ConversionError(422);
        }
        return body;
      }
      if (purpose === 'text') {
        if (body.includes(0) || body[0] === 80 && body[1] === 75 && body[2] === 3) throw new ConversionError(422);
        return new TextDecoder('utf-8', { fatal: true }).decode(body).trim();
      }
      if (body.length < 22 || body.readUInt32LE(0) !== 0x04034b50) throw new ConversionError(422);
      return body;
    });
  };
}

const convertLegacyOffice = createLegacyConverter();

async function convertFile(filePath, extension, purpose, options) {
  if (!isLegacyFormat(extension)) throw new ConversionError(415);
  const fd = await fs.open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let buffer;
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.size < 512) throw new ConversionError(422);
    if (stat.size > MAX_BYTES) throw new ConversionError(413);
    buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < stat.size) {
      const { bytesRead } = await fd.read(buffer, offset, stat.size - offset, offset);
      if (!bytesRead) throw new ConversionError(422);
      offset += bytesRead;
    }
    if ((await fd.stat()).size !== stat.size) throw new ConversionError(422);
  } finally {
    await fd.close();
  }
  return convertLegacyOffice(buffer, extension, { signal: options?.signal, purpose });
}

const extractLegacyText = (file, ext, options) => convertFile(file, ext, 'text', options);
const renderLegacyPreview = (file, ext, options) => convertFile(file, ext, 'preview', options);

async function checkAvailable() {
  try {
    return await withWorker(openWorker, undefined, 30_000, async worker => {
      const result = await worker.exec('command -v soffice && python3 -I -B -c "import openpyxl, pptx"', { timeoutMs: 10000 });
      return result.exitCode === 0;
    });
  } catch { return false; }
}

module.exports = {
  extractLegacyText, isLegacyFormat, legacyMimeForExtension, checkAvailable, LEGACY_EXTENSIONS,
  convertLegacyOffice, createLegacyConverter, renderLegacyPreview, ConversionError,
};
