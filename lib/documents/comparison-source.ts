import { originalSource, type OriginalSource } from "./original"

type SealedFile = OriginalSource & { digest: string }
export type ComparisonSource = {
  before: SealedFile
  after: SealedFile
  parent: boolean
}

const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object"
  && !Array.isArray(value) ? value as Record<string, unknown> : {}
const digest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
const artifact = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{6,40}$/.test(value)
const formats = new Set(["docx", "pptx", "xlsx", "odt", "ods", "odp", "rtf", "txt", "csv", "tsv", "md"])
const extension = (name: string) => name.slice(name.lastIndexOf(".") + 1).toLowerCase()

/**
 * A parent (when present) is the actual input, not the uploaded ancestor.
 * Never infer either endpoint from a URL, caption, neighbouring turn or name.
 */
export function comparisonSource(value: unknown): ComparisonSource | undefined {
  const doc = record(value)
  const proof = record(doc.validation)
  const lineage = record(proof.documentEdit)
  if (doc.type !== "doc" || proof.passed !== true || !artifact(doc.artifactId)
    || !digest(proof.inputSha256) || !digest(proof.outputSha256)
    || typeof doc.filename !== "string" || typeof lineage.sourceFilename !== "string") return
  const format = extension(doc.filename)
  if (!formats.has(format) || extension(lineage.sourceFilename) !== format || doc.format !== format) return
  const after = originalSource({ name: doc.filename, artifactId: doc.artifactId })
  const parent = lineage.parentArtifactId
  const file = lineage.sourceFileId
  if (parent != null ? !artifact(parent) || parent === doc.artifactId
    : typeof file !== "string" || !/^[\w-]{1,128}$/.test(file)) return
  const before = originalSource({ name: lineage.sourceFilename,
    ...(typeof parent === "string" ? { artifactId: parent } : { fileId: String(file) }) })
  if (!before || !after || before.reference === after.reference) return
  return { before: { ...before, digest: proof.inputSha256 }, after: { ...after, digest: proof.outputSha256 }, parent: !!parent }
}

// A file history belongs to the root upload. A parent artifact can be a
// comparison target, but it never identifies the owner of that history.
// Match the post-commit indexer's proof, including non-comparable PDFs.
export function versionHistorySource(value: unknown): string | undefined {
  const doc = record(value)
  const proof = record(doc.validation)
  const file = record(proof.documentEdit).sourceFileId
  if (doc.type !== "doc" || typeof doc.filename !== "string" || !doc.filename ||
      !artifact(doc.artifactId) || doc.artifactId.length !== 16 || proof.passed !== true ||
      !digest(proof.inputSha256) || !digest(proof.outputSha256) || proof.inputSha256 === proof.outputSha256 ||
      typeof file !== "string" || !/^[a-zA-Z0-9_-]{1,160}$/.test(file)) return
  return file
}

// Keep legacy storage bytes, URLs and artifact identities untouched. Only
// the editor's former automatically sanitised suffix is mapped for display.
export function copyDisplayName(value: unknown): string | undefined {
  const doc = record(value)
  if (doc.type !== "doc" || !record(doc.validation).documentEdit || typeof doc.filename !== "string") return
  const match = /^([A-Za-z0-9_.-]+?)_-?_editado(?:_v(\d+))?_\.(docx|pptx|xlsx|pdf|rtf|txt|csv)$/i.exec(doc.filename)
  if (match) return match[1] + "-editado" + (match[2] ? "_v" + match[2] : "") + "." + match[3]
}
