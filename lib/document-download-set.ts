type Row = Record<string, unknown>
type Artifact = Row & { url: string; filename: string; artifactId: string; type: "doc" }
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const target = /^\/api\/agent\/artifact\/([a-f0-9]{6,40})(?:\?name=[^\s#&]*)?$/i
const record = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v)

function artifact(value: unknown): value is Artifact {
  if (!record(value) || value.type !== "doc" || typeof value.url !== "string" ||
    typeof value.artifactId !== "string" || typeof value.filename !== "string" || !value.filename.trim() ||
    value.dataUrl || (value.downloadUrl && value.downloadUrl !== value.url)) return false
  const match = target.exec(value.url)
  return !!match && match[1].toLowerCase() === value.artifactId.toLowerCase()
}

// null leaves the single legacy inline/durable path alone. An empty array
// is an invalid set and must never degrade into a plausible first download.
export function documentDownloadSet(event: Row, saved: Row, metadata: Row): Artifact[] | null {
  if (saved.id && (metadata.partial === true) !== (event.partial === true)) return []
  const files = event.files
  if (files === undefined) return Array.isArray(saved.files) && saved.files.length > 1 ? [] : null
  if (!Array.isArray(files) || files.length < 2 || !files.every(artifact) ||
    !same(files[0], event.file) || (saved.id && !same(files, saved.files))) return []
  if (new Set(files.map(file => file.artifactId.toLowerCase())).size !== files.length) return []
  return files
}
