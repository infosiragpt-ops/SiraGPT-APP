import { checkText, DocumentProblem, mime, type EditableCopy } from "./model"

function decode(bytes: ArrayBuffer, encoding: string) {
  let value: string
  try {
    // Retain the signature so we can distinguish it from actual content.
    value = new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new DocumentProblem("encoding")
  }
  checkText(value)
  return value
}

export function decodeText(bytes: ArrayBuffer) {
  return decode(bytes, "utf-8")
}

/** Only Excel's delimited files and plain text may opt into this reader.
 * A missing signature means strict UTF-8. UTF-32 and embedded NULs fail
 * checkText. Never guess an 8-bit locale or replace malformed characters. */
export function readTableText(bytes: ArrayBuffer) {
  const [a, b] = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength))
  const utf16: EditableCopy["utf16"] = a === 255 && b === 254 ? "LE" : a === 254 && b === 255 ? "BE" : undefined
  return { text: decode(bytes, utf16 ? "utf-16" + utf16.toLowerCase() : "utf-8"), utf16 } as const
}

export function editedTextFile(parts: string[], format: string, utf16?: EditableCopy["utf16"]) {
  const text = parts.join("")
  // Check the serialized result, including quotes, separators and line endings.
  // Individually valid edits could otherwise produce a file we cannot reopen.
  checkText(text)
  const type = mime(format)
  if (!utf16) return new Blob([text], { type })
  const view = new DataView(new ArrayBuffer(text.length * 2))
  for (let i = 0; i < text.length; i++) view.setUint16(i * 2, text.charCodeAt(i), utf16 === "LE")
  return new Blob([view.buffer], { type })
}
