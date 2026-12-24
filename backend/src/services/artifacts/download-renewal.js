'use strict';

const { bucketName } = require('../../orchestration/r2-storage');
const { softDeleteWhere } = require('../../utils/prisma-soft-delete');
const { artifactDirectory, readArtifactMetadata } = require('../agents/artifact-local-source');

const TTL_SECONDS = 60;

function bucketPrefix(env) {
  const bucket = bucketName(env);
  const endpoint = env.R2_ENDPOINT || (env.R2_ACCOUNT_ID && 'https://' + env.R2_ACCOUNT_ID + '.r2.cloudflarestorage.com');
  if (!endpoint || !bucket || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(bucket)) return null;
  // r2-storage uses forcePathStyle. Only the configured HTTPS endpoint can
  // issue links. No part of the caller's locator is used as a network target.
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
  return url.origin + url.pathname.replace(/\/+$/, '') + '/' + bucket + '/';
}

async function ownedRef(key, userId, prisma, storage, env) {
  // Match the raw path before URL normalization or percent-decoding. Every
  // storage key emitted by these two writers uses only the alphabets below.
  if (/^uploads\/[a-zA-Z0-9_-]{1,128}\/[a-zA-Z0-9._-]{1,180}$/.test(key)) {
    const [, folder, filename] = key.split('/');
    if (folder !== userId || filename === '.' || filename === '..') return null;
    const path = storage.refFromKey(key);
    const row = await prisma.file.findFirst({
      where: softDeleteWhere({ userId, path }),
      select: { userId: true, deletedAt: true, filename: true, path: true },
    });
    if (!row || row.userId !== userId || row.deletedAt !== null || row.path !== path ||
        !row.filename || storage.uploadKey(userId, row.filename) !== key) return null;
    return row.path;
  }

  // A generated artifact may live in a document-cycle folder. Its user is
  // bound to the metadata sidecar, never inferred from a path or file name.
  const agent = /^agent-artifacts\/(?:[a-zA-Z0-9_-]{1,80}\/)?([a-f0-9]{16})-([a-zA-Z0-9._-]{1,120})$/.exec(key);
  if (!agent) return null;
  const [, id, filename] = agent;
  const meta = readArtifactMetadata(id, artifactDirectory(env));
  if (!meta || meta.id !== id || meta.ownerUserId !== userId || meta.filename !== filename ||
      'agent-artifacts/' + meta.storedRelPath !== key || meta.storageRef !== storage.refFromKey(key)) return null;
  return meta.storageRef;
}

function validIssuedLink(value, locator) {
  if (typeof value !== 'string' || !value.startsWith(locator + '?') || value.includes('#')) return false;
  const url = new URL(value);
  if (url.origin + url.pathname !== locator || url.username || url.password) return false;
  const param = name => {
    const all = url.searchParams.getAll(name);
    return all.length === 1 && all[0];
  };
  return Boolean(param('X-Amz-Signature') && param('X-Amz-Date') && param('X-Amz-Expires') === String(TTL_SECONDS));
}

function downloadRenewalHandler({ prisma, storage, env = process.env }) {
  return async function renewDownload(req, res) {
    res.set('Cache-Control', 'private, no-store');
    const fail = status => {
      if (!res.destroyed) res.status(status).json({ error: 'download_unavailable' });
    };
    const input = req.body?.url;
    if (typeof input !== 'string' || !input || input.length > 8192 || /[\x00-\x1f\x7f]/.test(input)) return fail(400);
    if (!req.user?.id) return fail(401);
    try {
      const prefix = bucketPrefix(env);
      if (!prefix || ['0', 'false'].includes(env.SIRAGPT_R2_ENABLED) || !storage.enabled(env)) return fail(503);
      // Old clients may send an expired signed query. It conveys no authority.
      const locator = input.split(/[?#]/, 1)[0];
      if (!locator.startsWith(prefix)) return fail(404);
      const ref = await ownedRef(locator.slice(prefix.length), req.user.id, prisma, storage, env);
      if (!ref) return fail(404);
      if (req.aborted || res.destroyed) return;
      const url = await storage.signedUrl(ref, TTL_SECONDS, env);
      if (!validIssuedLink(url, locator)) return fail(503);
      if (!req.aborted && !res.destroyed) res.json({ url });
    } catch {
      // Neither the locator nor the storage error (possibly signed) is public.
      return fail(503);
    }
  };
}

module.exports = { downloadRenewalHandler };
