import {
  checkText, DocumentProblem, filename, MAX_SOURCE_BYTES, requireValue,
  WRITE_FORMATS, type EditableCopy, type WriteFormat,
} from "./model"
import { editText, makeText } from "./structured-text"

const office = ["docx", "pptx", "xlsx", "odt", "odp", "ods"]

export async function createDocument(format: WriteFormat, input: string, allowMath = false, language: "es" | "en" = "es"): Promise<Blob> {
  requireValue(WRITE_FORMATS.includes(format), "unsupported")
  checkText(input)
  requireValue(input.trim(), "noContent")
  switch (format) {
    case "docx": {
      const { markdownToDocxBlob } = await import("@/lib/chat/document-editor")
      return markdownToDocxBlob(input)
    }
    case "xlsx": {
      const { createWorkbook, singleDraft } = await import("./workbook-draft")
      return createWorkbook([singleDraft(input, "Data", allowMath)])
    }
    case "epub": return (await import("./epub-create")).createEpub(input, language)
    case "ipynb": return (await import("./notebook")).createNotebook(input)
    case "rtf": return (await import("./rtf")).createRtf(input)
    case "pptx": return (await import("./slides")).createDeck(input)
    case "odt":
    case "ods":
    case "odp": return (await import("./opendocument")).createOdf(format, input)
    case "pdf": return (await import("./pdf")).createPdf(input)
    default: return makeText(format, input)
  }
}

export async function openDocument(file: File): Promise<EditableCopy> {
  validateSource(file.name, file.size)
  return openDocumentBytes(file.name, await file.arrayBuffer())
}

function validateSource(name: string, size: number) {
  const format = name.substring(name.lastIndexOf(".") + 1).toLowerCase()
  requireValue(name.includes(".") && WRITE_FORMATS.some(ext => ext === format), "unsupported")
  requireValue(size <= MAX_SOURCE_BYTES, "limit")
  requireValue(size > 0, "noContent")
  return format
}

/** Use the same bytes that the caller verified against the delivery receipt. */
export async function openDocumentBytes(name: string, bytes: ArrayBuffer): Promise<EditableCopy> {
  const format = validateSource(name, bytes.byteLength)
  if (office.includes(format)) return (await import("./office")).editOffice(format, bytes)
  if (format === "epub") return (await import("./epub")).editEpub(bytes)
  if (format === "ipynb") return (await import("./notebook")).editNotebook(bytes)
  if (format === "json") {
    const atlas = await import("./atlassian")
    const copy = atlas.editAtlassian(bytes)
    if (copy) return copy
  }
  if (format === "rtf") return (await import("./rtf")).editRtf(bytes)
  if (format === "pdf") return (await import("./pdf")).editPdf(bytes)
  return editText(format, bytes)
}

export function resultFile(blob: Blob, name: string, format: string, copy: boolean) {
  if (!blob.size || blob.size > MAX_SOURCE_BYTES) throw new DocumentProblem(blob.size ? "limit" : "noContent")
  return new File([blob], filename(name, format, copy), { type: blob.type })
}

export function downloadCopy(file: File) {
  const url = URL.createObjectURL(file)
  const link = document.createElement("a")
  link.download = file.name
  link.rel = "noopener"
  link.href = url
  document.body.append(link)
  try { link.click() }
  finally {
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
}
