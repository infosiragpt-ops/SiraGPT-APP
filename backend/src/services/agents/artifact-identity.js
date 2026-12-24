'use strict';

const { createHash } = require('node:crypto');

// Preserve the existing short storage identifier. It is not a replacement
// for an editor's full SHA-256 receipt or an authorization decision.
function startId(scope) {
  const hash = createHash('sha1').update(scope);
  return {
    update(bytes) { hash.update(bytes); },
    finish() { return hash.digest('hex').slice(0, 16); },
  };
}

function artifactIdFor(buffer, scope = '') {
  const id = startId(scope);
  id.update(buffer);
  return id.finish();
}

function storedArtifactIdentity({ ownerUserId, chatId, filename, validation }) {
  // Homonymous edits can converge to identical bytes. Their metadata still
  // belongs to different uploads or different points in the same history.
  // Leave unedited files and pre-receipt downloads on their original key.
  const edit = validation?.documentEdit;
  if (edit && (Object.hasOwn(validation, 'inputSha256') || Object.hasOwn(validation, 'outputSha256'))) {
    const lineage = [ownerUserId, chatId, filename, edit.sourceFileId, edit.parentArtifactId, validation.inputSha256];
    return startId('document-edit:v1:' + JSON.stringify(lineage));
  }
  const id = startId((ownerUserId || 'anonymous') + ':' + (chatId || 'no-chat') + ':');
  id.update(Buffer.from(filename));
  return id;
}

module.exports = { artifactIdFor, storedArtifactIdentity };
