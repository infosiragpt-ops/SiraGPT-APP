'use strict';

/**
 * Resolve an agent-artifact binary to a local filesystem path.
 *
 * After R2 offload, `saveArtifact` unlinks the VM copy and leaves only
 * metadata + storageRef. Download already streams from R2; preview.pdf
 * used to 409 instead. This helper hydrates the object to a temp file so
 * LibreOffice (and native-PDF streaming) can read it.
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { storedArtifactIdentity } = require('./artifact-identity');
const objectStorage = require('../object-storage');

// Match the document sandbox's 100 MiB output ceiling. Verification fails
// explicitly above it; it never reports a truncated document as verified.
const VERIFY_ARTIFACT_MAX_BYTES = 100 * 1024 * 1024;

function artifactDirectory(env = process.env, cwd = process.cwd()) {
  return env.AGENT_ARTIFACT_DIR || path.join(cwd, 'uploads', 'agent-artifacts');
}

function readArtifactMetadata(id, artifactDir) {
  const metadataPath = path.join(artifactDir, `${id}.json`);
  try {
    if (!fs.existsSync(metadataPath)) return null;
    return JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
  } catch {
    return null;
  }
}

function safeJoinArtifact(artifactDir, storedRelPath) {
  if (!storedRelPath) return null;
  const root = path.resolve(artifactDir);
  const candidate = path.resolve(artifactDir, storedRelPath);
  if (candidate === root || candidate.startsWith(root + path.sep)) return candidate;
  return null;
}

function resolveLocalArtifactPath(metadata, artifactDir, id) {
  if (metadata?.storedRelPath) {
    const candidate = safeJoinArtifact(artifactDir, metadata.storedRelPath);
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  try {
    const entry = fs.readdirSync(artifactDir).find((f) => f.startsWith(`${id}-`));
    if (entry) {
      const full = path.join(artifactDir, entry);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
    }
  } catch { /* listing best-effort */ }
  return null;
}

function inferFilename(metadata, localPath) {
  if (metadata?.filename) return metadata.filename;
  if (localPath) return path.basename(localPath).replace(/^[a-f0-9]{6,40}-/i, '');
  return 'artifact';
}

function inferFormat(filename, metadata) {
  const fromName = path.extname(String(filename || '')).slice(1).toLowerCase();
  if (fromName) return fromName;
  return String(metadata?.format || '').toLowerCase();
}

/**
 * @param {{ id: string, artifactDir: string, ownerUserId: string, storage?: object, expectedEditHash?: string|null, signal?: AbortSignal }} opts
 * @returns {Promise<{
 *   ok: true, sourcePath: string, cleanup: function, metadata: object,
 *   filename: string, format: string, fromR2: boolean, isPdf: boolean
 * } | { ok: false, status: number, error: string, reason?: string }>}
 */
async function materializeArtifactSource({
  id,
  artifactDir,
  ownerUserId,
  storage = objectStorage,
  expectedEditHash,
  signal,
} = {}) {
  if (!id || !artifactDir) {
    return { ok: false, status: 400, error: 'bad id' };
  }
  if (!fs.existsSync(artifactDir)) {
    return { ok: false, status: 404, error: 'no artifacts yet' };
  }

  const metadata = readArtifactMetadata(id, artifactDir);
  if (!metadata?.ownerUserId) {
    return { ok: false, status: 403, error: 'artifact ownership metadata missing' };
  }
  if (String(metadata.ownerUserId) !== String(ownerUserId)) {
    return { ok: false, status: 403, error: 'artifact not found' };
  }

  const local = resolveLocalArtifactPath(metadata, artifactDir, id);
  if (expectedEditHash !== undefined &&
      (!hasDocumentEdit(metadata) || (metadata.validation.outputSha256 ?? null) !== expectedEditHash)) return invalidEdit();
  if (hasDocumentEdit(metadata)) {
    if (metadata.id !== id) return invalidEdit();
    return verifiedDocumentSource({ metadata, local, storage, signal });
  }
  if (local) {
    const filename = inferFilename(metadata, local);
    const format = inferFormat(filename, metadata);
    return {
      ok: true,
      sourcePath: local,
      cleanup: async () => {},
      metadata,
      filename,
      format,
      fromR2: false,
      isPdf: format === 'pdf' || /\.pdf$/i.test(filename),
    };
  }

  if (!metadata.storageRef) {
    return { ok: false, status: 404, error: 'artifact not found' };
  }

  try {
    const materialized = await storage.toLocalTemp(metadata.storageRef);
    const filename = inferFilename(metadata, materialized.path);
    const format = inferFormat(filename, metadata);
    return {
      ok: true,
      sourcePath: materialized.path,
      cleanup: typeof materialized.cleanup === 'function' ? materialized.cleanup : async () => {},
      metadata,
      filename,
      format,
      fromR2: true,
      isPdf: format === 'pdf' || /\.pdf$/i.test(filename),
    };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: 'artifact hydrate failed',
      reason: String(err?.message || err).slice(0, 160),
    };
  }
}

// A document-edit receipt describes the specific bytes checked by the editor.
// Preserve the legacy path for ordinary generated artifacts. Missing/incomplete
// proofs on an editor delivery must not downgrade it to an ordinary file.
function hasDocumentEdit(metadata) {
  return Object.hasOwn(metadata?.validation || {}, 'documentEdit');
}

// Two older producers wrote lineage but no digests. Never infer legacy
// status from a missing output alone. Even a blank or null key is a broken
// receipt, not an invitation to use the older storage identifier.
function legacyDocumentEdit(metadata) {
  const { validation, filename, id, category } = metadata;
  const edit = validation.documentEdit;
  if (Object.hasOwn(validation, 'inputSha256') || Object.hasOwn(validation, 'outputSha256') ||
      !/^[a-f0-9]{16}$/.test(id) || typeof filename !== 'string' || !filename ||
      typeof edit.sourceFilename !== 'string' || !edit.sourceFilename ||
      (!edit.sourceFileId && !edit.parentArtifactId)) return false;
  if (!category && validation.format === metadata.format &&
      ['source_preserving_operation_edit', 'source_preserving_append'].includes(validation.details?.editMode)) {
    return validation.checks?.source_preserved === true && validation.checks?.non_empty === true &&
      validation.checks?.bytes_changed === true && validation.details.sizeBytes === metadata.sizeBytes;
  }
  return category === 'agent_artifact' && validation.ok === true && edit.parentArtifactId === null &&
    typeof edit.sourceFileId === 'string' && Object.keys(validation).length === 3;
}

function invalidEdit() {
  return { ok: false, status: 409, code: 'DOCUMENT_VERSION_INVALID', reason: 'DOCUMENT_VERSION_INVALID',
    error: 'No pude comprobar la copia editada. Vuelve al chat y selecciona otra versión o adjunta el original.' };
}

// Read once, hash incrementally and retain a private snapshot. Download uses the
// same file descriptor. Only converters need the path, never the mutable source.
// A disk snapshot also avoids buffering an entire large file or a second copy
// of an object-store download in memory.
async function verifiedDocumentSource({ metadata, local, storage, signal }) {
  const proof = metadata.validation;
  const expected = proof.outputSha256;
  const size = metadata.sizeBytes;
  if (metadata.deletedAt || !proof.documentEdit || typeof proof.documentEdit !== 'object' ||
      Array.isArray(proof.documentEdit) || proof.passed !== true ||
      !Number.isSafeInteger(size) || size < 1) return invalidEdit();
  const legacy = legacyDocumentEdit(metadata);
  const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  if (!legacy && (!validHash(expected) ||
      (Object.hasOwn(proof, 'inputSha256') && !validHash(proof.inputSha256)))) return invalidEdit();
  if (size > VERIFY_ARTIFACT_MAX_BYTES) {
    return { ok: false, status: 413, code: 'ARTIFACT_SIZE_LIMIT', reason: 'ARTIFACT_SIZE_LIMIT',
      error: 'El archivo supera el límite de verificación de 100 MiB.' };
  }
  if (!local && !metadata.storageRef) {
    return { ok: false, status: 404, code: 'DOCUMENT_VERSION_UNAVAILABLE', reason: 'DOCUMENT_VERSION_UNAVAILABLE',
      error: 'No encontré la copia editada. Selecciona otra versión o vuelve a adjuntar el archivo.' };
  }
  const filename = inferFilename(metadata, local);
  const format = inferFormat(filename, metadata);
  if (!/^[a-z0-9]{1,12}$/i.test(format)) return invalidEdit();
  let dir, handle, stream, hydrated;
  const abort = () => stream?.destroy();
  const cleanup = async () => {
    if (handle) await handle.close().catch(() => {});
    if (dir) await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  };
  let ready = false;
  try {
    signal?.throwIfAborted();
    dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'sira-edit-'));
    const sourcePath = path.join(dir, 'document.' + format);
    handle = await fs.promises.open(sourcePath, 'wx+', 0o600);
    if (local) {
      stream = fs.createReadStream(local);
    } else if (typeof storage.readStream === 'function') {
      const response = await storage.readStream(metadata.storageRef);
      stream = response.stream;
      if (response.contentLength != null && Number(response.contentLength) !== size) return invalidEdit();
    } else {
      // The verification tool supplies its own cancellable bounded adapter.
      hydrated = await storage.toLocalTemp(metadata.storageRef);
      stream = fs.createReadStream(hydrated.path);
    }
    signal?.throwIfAborted();
    signal?.addEventListener('abort', abort, { once: true });
    const digest = createHash('sha256');
    const identity = legacy ? storedArtifactIdentity(metadata) : null;
    let total = 0;
    for await (const chunk of stream) {
      signal?.throwIfAborted();
      total += chunk.length;
      if (total > size) return invalidEdit();
      digest.update(chunk);
      identity?.update(chunk);
      await handle.writeFile(chunk);
    }
    const contentHash = digest.digest('hex');
    if (total !== size || (identity ? identity.finish() !== metadata.id : contentHash !== expected)) return invalidEdit();
    // Previews use cacheKey + mtime. Give identical verified snapshots the
    // same mtime; the digest in the cache key separates them from legacy data.
    await handle.utimes(0, 0);
    signal?.throwIfAborted();
    ready = true;
    return {
      ok: true, metadata, filename, format, fromR2: !local, sourcePath, cleanup,
      isPdf: format === 'pdf', contentHash,
      openStream: (start, end) => handle.createReadStream({ start, end }),
    };
  } catch {
    return { ok: false, status: local ? 409 : 502, code: 'DOCUMENT_VERSION_UNAVAILABLE', reason: 'DOCUMENT_VERSION_UNAVAILABLE',
      error: 'No pude leer y comprobar esta copia. Vuelve a intentarlo o selecciona otra versión.' };
  } finally {
    signal?.removeEventListener('abort', abort);
    stream?.destroy();
    try { await hydrated?.cleanup?.(); } catch { /* test or bounded storage adapter */ }
    if (!ready) await cleanup();
  }
}

module.exports = {
  VERIFY_ARTIFACT_MAX_BYTES,
  hasDocumentEdit,
  artifactDirectory,
  readArtifactMetadata,
  resolveLocalArtifactPath,
  materializeArtifactSource,
};
