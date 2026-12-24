import { originalSource } from "./original"
import type { FileRestoreRequest, FileRestoreResult, FileVersionHistory, FileVersionRecord } from "@/lib/api"

export function fileHistoryMatches(history: FileVersionHistory, fileId: string): boolean {
  if (!history || history.fileId !== fileId || !Array.isArray(history.versions)) return false
  if (history.latestVersion !== undefined && (!Number.isSafeInteger(history.latestVersion) || history.latestVersion < 0)) return false
  let prior = Number.POSITIVE_INFINITY
  const seen = new Set<string>()
  for (const v of history.versions) {
    if (!v || typeof v.id !== "string" || !v.id || seen.has(v.id) || !Number.isSafeInteger(v.version) ||
        v.version <= 0 || v.version >= prior || v.version > (history.latestVersion ?? Infinity) ||
        typeof v.filename !== "string" || !v.filename || typeof v.createdAt !== "string" || !Number.isFinite(Date.parse(v.createdAt)) ||
        (v.summary != null && typeof v.summary !== "string")) return false
    prior = v.version
    seen.add(v.id)
  }
  return true
}

export function isBinaryVersion(version: FileVersionRecord) {
  return version?.validationPassed === true && typeof version.downloadUrl === "string" &&
    /^\/api\/agent\/artifact\/[0-9a-f]{6,40}$/.test(version.downloadUrl) &&
    (version.artifactId === undefined || (typeof version.artifactId === "string" &&
      version.downloadUrl === "/api/agent/artifact/" + version.artifactId))
}

// Older artifact IDs may still be downloaded but cannot be verified by
// the restore service, which only accepts current 16-character identifiers.
export function canRestoreVersion(version: FileVersionRecord) {
  return isBinaryVersion(version) && /^\/api\/agent\/artifact\/[0-9a-f]{16}$/.test(version.downloadUrl ?? "")
}

// Never infer an editable attachment from a history URL, or fall back to
// the uploaded original if the selected revision is unavailable.
export function historyPreview(version: FileVersionRecord) {
  const { artifactId, filename, downloadUrl } = version
  if (!artifactId || !downloadUrl || !canRestoreVersion(version)) return
  if (originalSource({ artifactId, name: filename })?.reference !== "artifact:" + artifactId) return
  return { artifactId, filename, url: downloadUrl, downloadUrl }
}

// The response, or its scoped read receipt after an interrupted response,
// must identify the exact approved source and the next immutable ordinal.
export function confirmedVersion(source: FileVersionRecord, request: FileRestoreRequest, result?: FileRestoreResult) {
  const row = result?.version
  if (!result || !row || typeof row.id !== "string" || !row.id.trim() || row.id === source.id || result.sourceVersion !== source.version ||
      row.version !== request.expectedVersion + 1 || !canRestoreVersion(row) || row.filename !== source.filename ||
      row.downloadUrl !== source.downloadUrl) return
  return row
}

export function confirmedReceipt(source: FileVersionRecord, request: FileRestoreRequest, history: FileVersionHistory) {
  const receipt = history.restoreReceipt
  const original = history.versions.find(v => v.id === source.id)
  if (!receipt || receipt.sourceVersionId !== source.id || !original || !isBinaryVersion(original) ||
      original.version !== source.version || original.downloadUrl !== source.downloadUrl) return
  const version = history.versions.find(v => v.id === receipt.versionId)
  if (version) return confirmedVersion(source, request, { sourceVersion: source.version, version })
}
