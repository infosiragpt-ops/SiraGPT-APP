'use strict';

const { constants, promises: fs } = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { contentDispositionHeader, resolveConfinedFile } = require('../../middleware/file-response-safety');
const { softDeleteWhere } = require('../../utils/prisma-soft-delete');
const { isStableServerFileId } = require('./preview-object-ready');
const legacy = require('../legacy-format-converter');

// Same ceiling as the local copy editor. A PDF rendering and extracted
// text are not substitutes for the original package (notes, sheets, etc.).
const MAX_BYTES = 20 * 1024 * 1024;

async function openSource(file, upload, storage) {
  const dir = upload.resolveUserUploadDir(file.userId);
  const target = dir && resolveConfinedFile(dir, file.filename);
  if (!target || target.filename !== file.filename || !file.path) return null;
  if (storage.isRemote(file.path)) {
    // Only the server-generated uploads namespace is valid for this route.
    if (storage.keyFromRef(file.path) !== storage.uploadKey(file.userId, target.filename)) return null;
    const { stream, contentLength } = await storage.readStream(file.path);
    if (contentLength != null && contentLength !== file.size) {
      stream.destroy();
      return null;
    }
    return stream;
  }
  if (path.resolve(file.path) !== target.filePath || (await fs.lstat(dir)).isSymbolicLink()) return null;
  const fd = await fs.open(target.filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await fd.stat();
    if (stat.isFile() && stat.size === file.size) return fd.createReadStream({ autoClose: true });
  } catch (error) {
    await fd.close();
    throw error;
  }
  await fd.close();
  return null;
}

// Stream with backpressure. Withhold the last chunk until EOF so that a
// truncated or overlong response cannot be mistaken for a complete copy.
function exactLength(size) {
  return async function* validate(source) {
    let last, seen = 0;
    for await (const chunk of source) {
      if (!chunk.byteLength) continue;
      if ((seen += chunk.byteLength) > size) throw new Error('Unexpected document length');
      if (seen < size) yield chunk;
      else last = chunk;
    }
    if (seen !== size || !last) throw new Error('Incomplete document');
    yield last;
  };
}

const COPY_TYPES = {
  doc: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

function originalFileHandler({ prisma, upload, objectStorage, editableCopy = false }) {
  // This process admits one conversion per owner and three overall. Only
  // the explicit POST uses a slot. GET always streams the original bytes.
  const active = new Set();
  return async (req, res) => {
    const id = req.params?.id;
    const userId = req.user?.id;
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const fail = (code) => res.status(code).json({ error: 'Document unavailable' });
    if (!userId) return fail(401);
    if (typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id) || !isStableServerFileId(id)) return fail(400);
    if (req.headers.range) return fail(416);
    const ext = req.headers['x-sira-office-copy'];
    let controller, timer;
    if (editableCopy) {
      if (req.method !== 'POST' || !legacy.isLegacyFormat(ext) || ext !== ext.toLowerCase()) return fail(400);
      if (active.has(userId) || active.size >= 3) return fail(429);
      active.add(userId);
      controller = new AbortController();
    }
    let stream;
    // A stalled async iterator may never read another chunk to notice
    // the response closed. Interrupt the underlying file/socket directly.
    const cancel = () => {
      controller?.abort();
      if (stream && !stream.destroyed) stream.destroy();
    };
    if (controller) timer = setTimeout(cancel, 120000);
    res.once('close', cancel);
    try {
      const owned = () => prisma.file.findFirst({
        where: softDeleteWhere({ id, userId }),
        select: { id: true, userId: true, deletedAt: true, filename: true, originalName: true, size: true, path: true },
      });
      const file = await owned();
      if (!file || file.id !== id || file.userId !== userId || file.deletedAt) return fail(404);
      if (!Number.isSafeInteger(file.size) || file.size < 1) return fail(409);
      if (file.size > MAX_BYTES) return fail(413);
      if (editableCopy && path.extname(file.originalName || '').toLowerCase() !== '.' + ext) return fail(415);
      if (res.destroyed) return;
      controller?.signal.throwIfAborted();
      stream = await openSource(file, upload, objectStorage);
      if (res.destroyed) return;
      if (!stream) return fail(409);
      if (controller) {
        const { signal } = controller;
        signal.throwIfAborted();
        const bytes = Buffer.alloc(file.size);
        let offset = 0;
        for await (const chunk of exactLength(file.size)(stream)) {
          signal.throwIfAborted();
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
        signal.throwIfAborted();
        const output = await legacy.convertLegacyOffice(bytes, ext, { signal });
        signal.throwIfAborted();
        // A conversion can outlive a deletion or replacement.
        // This schema has no permanent digest. Verify the bytes too, even
        // when the path and length of a replacement would be identical.
        stream = await openSource(file, upload, objectStorage);
        signal.throwIfAborted();
        if (!stream) return fail(409);
        offset = 0;
        for await (const chunk of exactLength(file.size)(stream)) {
          signal.throwIfAborted();
          if (!bytes.subarray(offset, offset + chunk.byteLength).equals(chunk)) return fail(409);
          offset += chunk.byteLength;
        }
        const fresh = await owned();
        signal.throwIfAborted();
        if (!fresh || fresh.userId !== userId || fresh.id !== id || fresh.deletedAt) return fail(404);
        if (['path', 'size', 'filename', 'originalName'].some(key => fresh[key] !== file[key])) return fail(409);
        res.setHeader('Content-Disposition', contentDispositionHeader('attachment',
          file.originalName.slice(0, -3) + ext + 'x'));
        res.setHeader('Content-Type', COPY_TYPES[ext]);
        res.setHeader('Content-Length', output.length);
        return res.end(output);
      }
      res.setHeader('Content-Disposition', contentDispositionHeader('attachment', file.originalName));
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Length', file.size);
      await pipeline(stream, exactLength(file.size), res);
    } catch (error) {
      // Never expose a storage reference or concatenate a JSON error with
      // a partial document.
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy();
      res.removeHeader('Content-Length');
      res.removeHeader('Content-Disposition');
      res.removeHeader('Content-Type');
      if (controller?.signal.aborted) return fail(504);
      return fail(error instanceof legacy.ConversionError ? error.status : 503);
    } finally {
      if (controller) {
        clearTimeout(timer);
        active.delete(userId);
      }
      res.off('close', cancel);
      cancel();
    }
  };
}

module.exports = { originalFileHandler, MAX_BYTES };
