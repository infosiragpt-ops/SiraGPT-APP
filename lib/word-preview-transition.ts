import type { DocumentPreviewTarget } from "@/components/document-preview"

export interface DeliveredWordArtifact {
  type?: string
  format?: string
  filename?: string
  title?: string
  artifactId?: string
  fileId?: string
  url?: string
  downloadUrl?: string
  mime?: string
  size?: number
  validation?: {
    passed?: boolean
    documentEdit?: {
      sourceFileId?: string | null
      sourceFilename?: string | null
      parentArtifactId?: string | null
    }
  }
}

export interface PreviewVersionSnapshot {
  url: string
  downloadUrl?: string
  filename?: string
  fileId?: string
  artifactId?: string
  previewPdfUrl?: string
  versionLabel?: string
}

function asTargetRecord(target: DocumentPreviewTarget | null | undefined): PreviewVersionSnapshot | null {
  if (!target) return null
  if (typeof target === "string") {
    const clean = target.trim()
    return clean ? { url: clean, downloadUrl: clean } : null
  }
  if (!target.url) return null
  return {
    url: target.url,
    downloadUrl: target.downloadUrl || target.url,
    filename: target.filename,
    fileId: target.fileId,
    artifactId: target.artifactId,
    previewPdfUrl: target.previewPdfUrl,
    versionLabel: target.versionLabel,
  }
}

function isWordFilename(name: string | undefined | null): boolean {
  return typeof name === "string" && /\.docx$/i.test(name.trim())
}

function normalizedDocStem(name: string | undefined | null): string {
  if (typeof name !== "string") return ""
  return name
    .trim()
    .toLowerCase()
    .replace(/\.docx$/i, "")
    .replace(/(?:[-_\s]+(?:editado|actualizado|corregido|copia|v\d+))+$/i, "")
    .replace(/[^a-z0-9]+/g, "")
}

function isDeliveredWordArtifact(file: unknown): file is DeliveredWordArtifact {
  if (!file || typeof file !== "object" || Array.isArray(file)) return false
  const rec = file as DeliveredWordArtifact
  if (rec.validation && rec.validation.passed === false) return false
  const url = typeof rec.downloadUrl === "string" && rec.downloadUrl.trim()
    ? rec.downloadUrl.trim()
    : typeof rec.url === "string" && rec.url.trim()
      ? rec.url.trim()
      : ""
  if (!url) return false
  const format = String(rec.format || "").toLowerCase()
  const mime = String(rec.mime || "").toLowerCase()
  return format === "docx"
    || mime.includes("wordprocessingml.document")
    || isWordFilename(rec.filename)
    || isWordFilename(url.split("?")[0])
}

function nextVersionNumber(label: string | undefined): number {
  const match = /\bv(\d+)\b/i.exec(label || "")
  if (match) return Math.max(2, Number(match[1]) + 1)
  if (label && /actualizada|editada/i.test(label)) return 3
  return 2
}

/**
 * Resolves whether a newly delivered verified Word copy should smoothly replace
 * the currently open Word preview while retaining a one-click reference to the
 * preserved original (or prior copy). Returns null when the open preview is a
 * different file or the delivered payload is invalid.
 */
export function resolveUpdatedWordPreviewTarget(
  current: DocumentPreviewTarget | null | undefined,
  deliveredFiles: readonly unknown[],
): DocumentPreviewTarget | null {
  const open = asTargetRecord(current)
  if (!open) return null
  const openIsWord = isWordFilename(open.filename) || isWordFilename(open.downloadUrl) || isWordFilename(open.url)
  if (!openIsWord) return null

  const wordCopies = (Array.isArray(deliveredFiles) ? deliveredFiles : []).filter(isDeliveredWordArtifact)
  if (wordCopies.length === 0) return null

  const openArtifactId = (open.artifactId || "").trim().toLowerCase()
  const openFileId = (open.fileId || "").trim()
  const openStem = normalizedDocStem(open.filename || open.downloadUrl?.split("/").pop())

  const match = wordCopies.find((copy) => {
    const lineage = copy.validation?.documentEdit
    const copyArtifactId = (copy.artifactId || "").trim().toLowerCase()
    if (copyArtifactId && openArtifactId && copyArtifactId === openArtifactId) return false
    if (lineage?.parentArtifactId && openArtifactId && lineage.parentArtifactId.toLowerCase() === openArtifactId) {
      return true
    }
    if (lineage?.sourceFileId && openFileId && lineage.sourceFileId === openFileId) {
      return true
    }
    if (lineage?.sourceFilename && openStem && normalizedDocStem(lineage.sourceFilename) === openStem) {
      return true
    }
    const copyStem = normalizedDocStem(copy.filename || copy.downloadUrl?.split("/").pop())
    return Boolean(openStem && copyStem && openStem === copyStem)
  })

  if (!match) return null

  const nextUrl = (match.downloadUrl || match.url || "").trim()
  const nextFilename = (match.filename || open.filename || "documento.docx").trim()
  const existingOriginal = typeof current !== "string" && current?.originalVersion
    ? current.originalVersion
    : { ...open, versionLabel: open.versionLabel || "Original" }

  const versionNum = nextVersionNumber(open.versionLabel)
  return {
    url: nextUrl,
    downloadUrl: nextUrl,
    filename: nextFilename,
    ...(match.artifactId ? { artifactId: match.artifactId } : {}),
    ...(match.fileId ? { fileId: match.fileId } : {}),
    ready: true,
    versionLabel: `Copia actualizada (v${versionNum})`,
    originalVersion: existingOriginal,
  }
}

/**
 * Returns true when transitioning between two versions of the same logical Word
 * document (so the viewer can preserve zoom and keep the current page painted
 * behind a subtle non-blocking updating pill instead of flashing a blank skeleton).
 */
export function isSameLogicalWordDocument(
  prev: PreviewVersionSnapshot | null,
  next: PreviewVersionSnapshot | null,
): boolean {
  if (!prev || !next) return false
  const prevIsWord = isWordFilename(prev.filename) || isWordFilename(prev.downloadUrl) || isWordFilename(prev.url)
  const nextIsWord = isWordFilename(next.filename) || isWordFilename(next.downloadUrl) || isWordFilename(next.url)
  if (!prevIsWord || !nextIsWord) return false
  if (prev.fileId && next.fileId && prev.fileId === next.fileId) return true
  const prevStem = normalizedDocStem(prev.filename || prev.downloadUrl?.split("/").pop())
  const nextStem = normalizedDocStem(next.filename || next.downloadUrl?.split("/").pop())
  return Boolean(prevStem && nextStem && prevStem === nextStem)
}
