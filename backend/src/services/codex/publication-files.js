'use strict';

const { createHash } = require('node:crypto');

const MAX_PR_FILES = 240;
const MAX_PR_FILE_BYTES = 1_500_000;
// collectOutput in scripts/code-runner.js clips stdout without a marker.
const OUTPUT_LIMIT = 30_000;
const RAW_DIFF = ['diff', '--raw', '-z', '--no-abbrev', '--no-renames', '--no-ext-diff'];

class SelfHostingError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'SelfHostingError';
    this.code = code;
    this.details = details;
  }
}

function unsupported() {
  throw new SelfHostingError('unsupported_git_entry', 'incomplete or unsupported Git changes');
}

function assertFileCount(count) {
  if (count > MAX_PR_FILES) {
    throw new SelfHostingError('pull_request_too_large', 'pull request exceeds ' + MAX_PR_FILES + ' files');
  }
}

// --no-renames represents a move as a deletion and an addition, both of
// which are needed when applying a tree update over the original base.
function parseRawDiff(raw, { working = false } = {}) {
  if (typeof raw !== 'string' || raw.length >= OUTPUT_LIMIT) unsupported();
  const parts = raw.split('\0');
  if (parts.pop() !== '' || parts.length % 2) unsupported();
  assertFileCount(parts.length / 2);
  const entries = [];
  const paths = new Set();
  let hashLength;
  for (let i = 0; i < parts.length; i += 2) {
    const match = /^:(100644|100755|000000) (100644|100755|000000) ([a-f0-9]{40}|[a-f0-9]{64}) ([a-f0-9]{40}|[a-f0-9]{64}) ([AMD])$/.exec(parts[i]);
    const path = parts[i + 1];
    if (!match || paths.has(path) || !path || /[\u0000-\u001f\u007f\\\ufffd]/.test(path)
        || path.split('/').some(piece => !piece || piece === '..' || piece === '.')) unsupported();
    const [, before, mode, oldId, oid, status] = match;
    hashLength ??= oldId.length;
    if (oldId.length !== hashLength || oid.length !== hashLength
        || (status === 'A') !== (before === '000000') || (status === 'D') !== (mode === '000000')
        || (status === 'A') !== /^0+$/.test(oldId)
        || ((!working || status === 'D') && (status === 'D') !== /^0+$/.test(oid))) unsupported();
    paths.add(path);
    entries.push({ path, mode, oid, deleted: status === 'D' });
  }
  return entries;
}

function changed() {
  throw new SelfHostingError('workspace_revision_changed', 'file no longer matches its Git revision');
}

async function readPublicationBytes(runner, projectId, { path, oid }) {
  // readFile is a clipped text preview, not a source for publishing blobs.
  const read = await runner.readBinaryFile(projectId, path);
  if (read?.ok !== true || read.path !== path || !Number.isSafeInteger(read.bytes) || read.bytes < 0) changed();
  if (read.bytes > MAX_PR_FILE_BYTES) {
    throw new SelfHostingError('pull_request_file_too_large', path + ' exceeds ' + MAX_PR_FILE_BYTES + ' bytes');
  }
  if (typeof read.contentBase64 !== 'string' || read.contentBase64.length !== 4 * Math.ceil(read.bytes / 3)) changed();
  const content = Buffer.from(read.contentBase64, 'base64');
  if (content.length !== read.bytes || content.toString('base64') !== read.contentBase64) changed();
  if (oid && !/^0+$/.test(oid)) {
    // Compare the canonical Git blob, including its type/size header.
    const actual = createHash(oid.length === 64 ? 'sha256' : 'sha1')
      .update('blob ' + content.length + '\0').update(content).digest('hex');
    if (actual !== oid) changed();
  }
  return content;
}

function fileRevision(path, mode, content) {
  return [path, mode, content == null ? null : createHash('sha256').update(content).digest('hex')];
}

function treeRevision(rows) {
  const ordered = [...rows].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash('sha256').update(JSON.stringify(ordered)).digest('hex');
}

module.exports = {
  MAX_PR_FILES, MAX_PR_FILE_BYTES, OUTPUT_LIMIT, RAW_DIFF, SelfHostingError,
  assertFileCount, parseRawDiff, readPublicationBytes, fileRevision, treeRevision,
};
