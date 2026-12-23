'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isUtf8 } = require('node:buffer');

const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const fail = message => { throw new Error(message); };

// The caller has already applied the sandbox path policy. Check each
// directory separately, including newly requested nested text files.
function checkParent(root, target, create) {
  const relative = path.relative(root, target);
  if (!relative || path.isAbsolute(relative) || relative.split(path.sep).includes('..')) fail('bad_path');
  let parent = root;
  for (const segment of relative.split(path.sep).slice(0, -1)) {
    parent = path.join(parent, segment);
    if (create) {
      try { fs.mkdirSync(parent, { mode: 0o700 }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    if (!fs.lstatSync(parent).isDirectory()) fail('bad_path');
  }
}

function fileState(target, maxBytes) {
  const state = fs.lstatSync(target, { bigint: true });
  if (!state.isFile() || state.nlink !== 1n) fail('not_regular_file');
  if (state.size > maxBytes) fail('file_too_large');
  return state;
}

function matches(before, current) {
  return before.dev === current.dev && before.ino === current.ino && before.size === current.size &&
    before.ctimeNs === current.ctimeNs && before.mtimeNs === current.mtimeNs;
}

function readText(root, target, maxBytes) {
  checkParent(root, target, false);
  const state = fileState(target, maxBytes);
  const fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    if (!matches(state, fs.fstatSync(fd, { bigint: true }))) fail('changed_since_read');
    const bytes = Buffer.allocUnsafe(Number(state.size));
    let pos = 0;
    while (pos < bytes.length) {
      const n = fs.readSync(fd, bytes, pos, bytes.length - pos, pos);
      if (n === 0) fail('changed_since_read');
      pos += n;
    }
    if (!matches(state, fs.fstatSync(fd, { bigint: true }))) fail('changed_since_read');
    if (!isUtf8(bytes) || bytes.includes(0) || bytes.subarray(0, 5).toString('ascii') === '%PDF-') fail('not_text');
    return { state, bytes, sha256: digest(bytes) };
  } finally {
    fs.closeSync(fd);
  }
}

// Session edits are synchronous in this process. Write a sibling first so
// a short write or an interrupted replacement cannot truncate the original.
function commitText(root, target, content, maxBytes, previous) {
  if (typeof content !== 'string' || content.includes('\0') || /[\uD800-\uDFFF]/u.test(content)) fail('not_text');
  const size = Buffer.byteLength(content);
  if (size > maxBytes) fail('file_too_large');
  checkParent(root, target, !previous);
  const temp = path.join(path.dirname(target), '.sira-edit-' + crypto.randomUUID());
  let created = false;
  try {
    const fd = fs.openSync(temp, 'wx', previous ? Number(previous.mode & 0o777n) : 0o600);
    created = true;
    try { fs.writeFileSync(fd, content, 'utf8'); }
    finally { fs.closeSync(fd); }
    if (previous) {
      if (!matches(previous, fileState(target, maxBytes))) fail('changed_since_read');
      fs.renameSync(temp, target);
      created = false;
    } else {
      // Atomic create, never overwrite a name that appeared in the meantime.
      try { fs.linkSync(temp, target); }
      catch (error) {
        if (error.code === 'EEXIST') fail('read_before_write');
        throw error;
      }
    }
  } finally {
    if (created) fs.unlinkSync(temp);
  }
  return { ok: true, bytes: size, sha256: digest(content) };
}

module.exports = { readText, commitText };
