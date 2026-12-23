import { PDFArray, PDFDocument, PDFName, PDFPageLeaf, PDFStream, type PDFPage } from "pdf-lib"
import { DocumentProblem, mime, requireValue } from "./model"
import { loadStandalonePdf } from "./pdf"
import { PDF_MERGE_LIMITS } from "./pdf-limits"

export { PDF_MERGE_LIMITS }

function preflight<T>(items: readonly T[], size: (item: T) => number) {
  requireValue(items.length >= 2 && items.length <= PDF_MERGE_LIMITS.files, "limit")
  let total = 0
  for (const item of items) {
    const bytes = size(item)
    requireValue(Number.isSafeInteger(bytes) && bytes > 0, "invalidPdf")
    requireValue((total += bytes) <= PDF_MERGE_LIMITS.bytes, "limit")
  }
}

// A merged file has a new catalog. Do not discard document-level features
// (tags, portfolios, output profiles, metadata, destinations, etc.) silently.
const catalogKeys = new Set(["Type", "Pages", "Version", "PageMode", "PageLayout"])
const pageKeys = new Set([
  "Type", "Parent", "Resources", "MediaBox", "CropBox", "BleedBox", "TrimBox", "ArtBox",
  "Contents", "Rotate", "Group", "Annots", "UserUnit", "Thumb", "Trans", "Dur", "LastModified",
])

function checkStructure(doc: PDFDocument) {
  requireValue(doc.catalog.keys().every(key => catalogKeys.has(key.decodeText())), "protected")
  const version = doc.catalog.lookup(PDFName.of("Version"))
  requireValue(/^%PDF-1\.[0-7]\n/.test(doc.context.header.toString()) &&
    (!version || version instanceof PDFName && /^1\.[0-7]$/.test(version.decodeText())), "protected")
  for (const page of doc.getPages()) {
    requireValue(page.node.keys().every(key => pageKeys.has(key.decodeText())), "protected")
  }
  // An indirect reference from a resource to another page can otherwise
  // bring a second, detached copy of that page into the destination.
  const objects = doc.context.enumerateIndirectObjects()
  requireValue(objects.filter(([, obj]) => obj instanceof PDFPageLeaf).length === doc.getPageCount(), "protected")
  return objects.length
}

function geometry(page: PDFPage) {
  return JSON.stringify([page.getMediaBox(), page.getCropBox(), page.getRotation().angle])
}

// Compare the original, possibly compressed drawing instructions without
// decoding images or rasterizing selectable text. Shared streams are common.
function contents(page: PDFPage) {
  const body = page.node.Contents()
  const streams: Uint8Array[] = []
  const count = body instanceof PDFArray ? body.size() : body ? 1 : 0
  requireValue(count <= 1000, "limit")
  for (let i = 0; i < count; i++) {
    const stream = body instanceof PDFArray ? body.lookup(i) : body
    requireValue(stream instanceof PDFStream, "invalidPdf")
    streams.push(stream.getContents())
  }
  return streams
}

type Receipt = { ref: string; geometry: string; streams: Uint8Array[] }

function sameBytes(before: Uint8Array, after: Uint8Array) {
  return before.length === after.length && after.every((byte, j) => before[j] === byte)
}

async function verify(bytes: Uint8Array, copy: PDFDocument, expected: Receipt[]) {
  const doc = await loadStandalonePdf(new Uint8Array(bytes).buffer)
  checkStructure(doc)
  requireValue(doc.getPageCount() === expected.length, "verify")
  // Identical page instructions can draw different images or use different
  // embedded fonts. Check the referenced streams after serialization too.
  for (const [ref, obj] of copy.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFStream)) continue
    const stream = doc.context.lookup(ref)
    requireValue(stream instanceof PDFStream && sameBytes(obj.getContents(), stream.getContents()), "verify")
  }
  const checked = new Map<Uint8Array, Uint8Array>()
  doc.getPages().forEach((page, index) => {
    const before = expected[index]
    const streams = contents(page)
    requireValue(page.ref.toString() === before.ref && geometry(page) === before.geometry &&
      streams.length === before.streams.length, "verify")
    streams.forEach((after, i) => {
      const original = before.streams[i]
      if (checked.get(original) === after) return
      requireValue(sameBytes(original, after), "verify")
      checked.set(original, after)
    })
  })
}

async function combine(inputs: readonly ArrayBuffer[]): Promise<Blob> {
  const merged = await PDFDocument.create({ updateMetadata: false })
  const expected: Receipt[] = []
  let objects = 0
  try {
    for (const bytes of inputs) {
      const source = await loadStandalonePdf(bytes)
      requireValue(expected.length + source.getPageCount() <= PDF_MERGE_LIMITS.pages, "limit")
      requireValue((objects += checkStructure(source)) <= 100_000, "limit")
      const pages = await merged.copyPages(source, source.getPageIndices())
      pages.forEach((copy, i) => {
        const original = source.getPage(i)
        expected.push({ ref: copy.ref.toString(), geometry: geometry(original), streams: contents(original) })
        merged.addPage(copy)
      })
    }
  } catch (error) {
    throw error instanceof DocumentProblem ? error : new DocumentProblem("invalidPdf")
  }
  try {
    const bytes = await merged.save({ addDefaultPage: false, updateFieldAppearances: false })
    requireValue(bytes.length <= PDF_MERGE_LIMITS.bytes, "limit")
    await verify(bytes, merged, expected)
    return new Blob([new Uint8Array(bytes)], { type: mime("pdf") })
  } catch (error) {
    if (error instanceof DocumentProblem && error.code === "limit") throw error
    throw new DocumentProblem("verify")
  }
}

/** Snapshot every input before the first asynchronous operation. */
export async function mergePdfs(inputs: readonly ArrayBuffer[]): Promise<Blob> {
  preflight(inputs, bytes => bytes.byteLength)
  return combine(inputs.map(bytes => bytes.slice(0)))
}

/** Browser Files and the current editor's saved copy are immutable Blobs. */
export async function mergePdfFiles(files: readonly Blob[]): Promise<Blob> {
  preflight(files, file => file.size)
  const inputs: ArrayBuffer[] = []
  try {
    for (const file of [...files]) {
      const bytes = await file.arrayBuffer()
      requireValue(bytes.byteLength === file.size, "invalidPdf")
      inputs.push(bytes)
    }
  } catch {
    throw new DocumentProblem("invalidPdf")
  }
  return combine(inputs)
}
