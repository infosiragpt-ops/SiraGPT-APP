'use strict';

// The ID comes from saveArtifact. A URL, filename or parent upload is not
// the identity of the selected version. Access still requires an owner check.
function documentArtifactId(id) {
  return typeof id === 'string' && /^[a-f0-9]{6,40}$/i.test(id) ? id.toLowerCase() : undefined;
}

// Only internal AgentRunner artifact cards can form a set. A single legacy
// attachment can still use the independent inline/durable fallback.
function documentArtifactSet(files, primary) {
  if (!Array.isArray(files) || files.length < 2 || JSON.stringify(files[0]) !== JSON.stringify(primary)) return false;
  const seen = new Set();
  for (const file of files) {
    const id = documentArtifactId(file?.artifactId);
    const target = typeof file?.url === 'string' && /^\/api\/agent\/artifact\/([a-f0-9]{6,40})(?:\?name=[^\s#&]*)?$/i.exec(file.url);
    if (!id || seen.has(id) || file.type !== 'doc' || !target || target[1].toLowerCase() !== id
        || file.dataUrl || (file.downloadUrl && file.downloadUrl !== file.url)
        || !String(file.filename || '').trim()) return false;
    seen.add(id);
  }
  return true;
}

module.exports = { documentArtifactId, documentArtifactSet };
