import {
  MAX_BLOCKS, MAX_CELL_CHARS, MAX_DECK_NOTES, alignedEdits, checkSpeakerText, checkChanges, checkText, DocumentProblem, mime, requireValue,
  type EditableCopy, type TextBlock,
} from "./model"
import { slideTable } from "./slide-table"
import { checkCodeGuids } from "./codebook-guid"
import { checkDelimitedValue } from "./formula"
import { decodeText, editedTextFile, readTableText } from "./text-encoding"
export { cellValue } from "./formula"
export { decodeText } from "./text-encoding"

export function columnName(n: number): string {
  requireValue(Number.isInteger(n) && n > 0 && n <= 16384, "limit")
  let result = ""
  while (n) {
    n--
    result = String.fromCharCode(65 + n % 26) + result
    n = Math.floor(n / 26)
  }
  return result
}

function detectDelimiter(value: string) {
  let quoted = false
  const counts: Record<string, number> = { ",": 0, ";": 0, "\t": 0 }
  for (const ch of value) {
    if (ch === '"') quoted = !quoted
    if (quoted) continue
    if (ch === "\n" || ch === "\r") break
    if (ch in counts) counts[ch]++
  }
  return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0]
}

type Field = { start: number; end: number; quoted: boolean; row: number; col: number; text: string }

// Keep raw character offsets so changing a cell does not rewrite every delimiter,
// explicit quote, empty value, embedded newline or line ending in the file.
function parseFields(source: string, delimiter: string) {
  const fields: Field[] = []
  let i = 0, row = 1, col = 1
  while (true) {
    requireValue(fields.length < MAX_BLOCKS && col <= 512, "limit")
    const start = i
    const quoted = source[i] === '"'
    let text = ""
    if (quoted) {
      i++
      let closed = false
      while (i < source.length) {
        const ch = source[i++]
        if (ch !== '"') text += ch
        else if (source[i] === '"') { text += '"'; i++ }
        else { closed = true; break }
      }
      requireValue(closed, "invalidTable")
    } else {
      while (i < source.length && source[i] !== delimiter && source[i] !== "\r" && source[i] !== "\n") {
        requireValue(source[i] !== '"', "invalidTable")
        i++
      }
      text = source.slice(start, i)
    }
    requireValue(text.length <= MAX_CELL_CHARS, "limit")
    fields.push({ start, end: i, quoted, row, col, text })
    if (i >= source.length) break
    if (source[i] === delimiter) { col++; i++; continue }
    requireValue(source[i] === "\r" || source[i] === "\n", "invalidTable")
    i += source[i] === "\r" && source[i + 1] === "\n" ? 2 : 1
    if (i >= source.length) break
    row++
    col = 1
  }
  return fields
}

export function parseRows(value: string, delimiter?: "\t"): string[][] {
  checkText(value)
  const rows: string[][] = []
  for (const field of parseFields(value, delimiter ?? detectDelimiter(value))) {
    if (field.col === 1) rows.push([])
    rows[rows.length - 1].push(field.text)
  }
  return rows
}

export function slideOutline(value: string) {
  checkText(value)
  const slides = value.replace(/\r\n?/g, "\n").split(/^[ \t]*---[ \t]*$/m)
  requireValue(slides.length <= 80, "limit")
  let total = 0
  return slides.map(raw => {
    const [first, ...rest] = raw.trim().split("\n")
    const title = first.replace(/^#{1,3}[ \t]*/, "").trim()
    const marker = rest.findIndex(line => line.trim() === ":::notes")
    const notes = marker < 0 ? undefined : rest.slice(marker + 1).join("\n")
    if (notes !== undefined) {
      requireValue(notes.trim() && !/^[ \t]*:::notes[ \t]*$/m.test(notes), "invalidSlides")
      checkSpeakerText(notes)
      requireValue((total += notes.length) <= MAX_DECK_NOTES, "limit")
    }
    const source = (marker < 0 ? rest : rest.slice(0, marker)).map(line => line.trim())
    const lines = source.filter(Boolean).map(line => line.replace(/^[-*•]\s+/, ""))
    requireValue(title && title !== ":::notes" && title.length <= 92 && lines.length <= 7 && lines.every(line => line.length <= 108)
      && lines.join("").length <= 470, "invalidSlides")
    const table = slideTable(source)
    return { title, lines, ...(notes && { notes }), ...(table && { table }) }
  })
}

function validateSource(format: string, text: string) {
  switch (format) {
    case "json":
    case "jsonl":
    case "ndjson":
      try {
        if (format === "json") JSON.parse(text)
        else for (const line of text.split(/\r?\n/)) if (line.trim()) JSON.parse(line)
      } catch { throw new DocumentProblem("invalidJson") }
      break
    case "qdc":
    case "xml": {
      requireValue(!/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(text), "invalidXml")
      const doc = new DOMParser().parseFromString(text, "application/xml")
      requireValue(!doc.getElementsByTagName("parsererror").length, "invalidXml")
      if (format === "qdc") {
        requireValue(doc.documentElement.localName === "CodeBook", "invalidXml")
        checkCodeGuids(doc.documentElement)
      }
      break
    }
  }
}

export function makeText(format: string, text: string) {
  checkText(text)
  requireValue(text.trim(), "noContent")
  if (format === "csv" || format === "tsv") {
    const delimiter = format === "tsv" ? "\t" : detectDelimiter(text)
    for (const { text: value } of parseFields(text, delimiter)) checkDelimitedValue(value)
  }
  validateSource(format, text)
  return new Blob([text], { type: mime(format) })
}

function normalize(value: string) { return value.replace(/\r\n?/g, "\n") }

// Textareas expose LF even when a source mixes CRLF, LF and CR. Preserve
// each unchanged separator. New lines follow the source's first convention.
function restoreNewlines(source: string, next: string, fallback: string) {
  const separators = source.match(/\r\n?|\n/g)
  if (!separators?.some(value => value !== fallback)) return next.replace(/\n/g, fallback)
  let index = 0
  const before = normalize(source)
  const restore = (value: string) => value.replace(/\n/g, () => separators[index++] ?? fallback)
  const parts = []
  let cursor = 0
  for (const edit of alignedEdits(before, next)) {
    parts.push(restore(before.slice(cursor, edit.start)))
    const end = index + (before.slice(edit.start, edit.end).match(/\n/g)?.length || 0)
    parts.push(edit.insert.replace(/\n/g, () => index < end ? separators[index++] : fallback))
    index = end
    cursor = edit.end
  }
  parts.push(restore(before.slice(cursor)))
  return parts.join("")
}

export function editText(format: string, bytes: ArrayBuffer): EditableCopy {
  const { text: decoded, utf16 } = /^(?:csv|tsv|txt)$/.test(format)
    ? readTableText(bytes) : { text: decodeText(bytes), utf16: undefined }
  const bom = decoded.startsWith("\ufeff") ? "\ufeff" : ""
  const source = decoded.slice(bom.length)
  const newline = source.match(/\r\n|\r|\n/)?.[0] || "\n"
  const delimiter = format === "csv" ? detectDelimiter(source) : format === "tsv" ? "\t" : null
  const fields = delimiter ? parseFields(source, delimiter) : []
  const blocks: TextBlock[] = fields.length ? fields.map(f => ({
    kind: "cell", text: normalize(f.text), location: columnName(f.col) + f.row, cell: { sheet: "", row: f.row, col: f.col },
  })) : [{ kind: "text", text: normalize(source), location: "." + format }]

  return {
    format, blocks, skipped: 0, ...(utf16 && { utf16 }),
    async save(input) {
      const changes = new Map(input)
      checkChanges(blocks, changes)
      if (!delimiter) {
        const text = restoreNewlines(source, normalize(changes.get(0)!), newline)
        validateSource(format, text)
        return editedTextFile([bom, text], format, utf16)
      }
      let cursor = 0
      const parts = [bom]
      for (const [i, value] of [...changes].sort(([a], [b]) => a - b)) {
        const f = fields[i]
        if (blocks[i].text === value) continue
        checkDelimitedValue(value)
        checkText(value, MAX_CELL_CHARS)
        const text = normalize(value).replace(/\n/g, newline)
        // Reopening CSV infers a delimiter from the first record. Keep any
        // competing separators inside its edited fields out of that count.
        const ambiguousHeader = format === "csv" && f.row === 1 && /[,;\t]/.test(text)
        // An empty one-field record otherwise looks like a blank line or EOF.
        const emptyRecord = text === "" && f.col === 1 && fields[i + 1]?.row !== f.row
        const quoted = f.quoted || ambiguousHeader || emptyRecord || text.includes(delimiter) || /["\r\n]/.test(text)
        parts.push(source.slice(cursor, f.start), quoted ? '"' + text.replace(/"/g, '""') + '"' : text)
        cursor = f.end
      }
      parts.push(source.slice(cursor))
      return editedTextFile(parts, format, utf16)
    },
  }
}
