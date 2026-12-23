import { codeTree, codebook } from "./codebook"
import { readHierarchy, sameCategory, type Category } from "./word-codebook"
import { sha256 } from "./checksum"
import { boundary } from "./marks"
import { checkText, MAX_SOURCE_BYTES, mime } from "./model"
import { createDocument, openDocumentBytes } from "./studio"
import { assertXlsxPreviewBounds, createXlsxSheets } from "@/lib/xlsx-client"

export const limits = { codes: 100, links: 300, name: 100, description: 500, quote: 1200, memo: 500, bytes: 4_000_000, book: 1_000_000 }
type Reason = "source" | "selection" | "duplicate" | "name" | "limit" | "different" | "workbook" | "invalidBook" | "conflict" | "failed"
class Problem extends Error {
  constructor(readonly reason: Reason) { super(reason) }
}
export function issue(error: unknown): Reason {
  return error instanceof Problem ? error.reason : "failed"
}
function check(ok: unknown, reason: Reason): asserts ok {
  if (!ok) throw new Problem(reason)
}

export type { Category }
export type Passage = Readonly<{ paragraph: number; start: number; end: number; quote: string }>
export type Assignment = Passage & Readonly<{ guid: string; memo: string }>
export type Analysis = Readonly<{ codes: readonly Category[]; links: readonly Assignment[] }>
export type Source = Readonly<{
  digest: string
  paragraphs: ReadonlyMap<number, string>
  snapshot: Blob
}>

/** Freeze exactly one version, including unsaved changes materialized by Studio.
 * Studio counts physical Word paragraphs, including paragraphs skipped by
 * the editor. A filtered list index or a page number cannot locate a passage. */
export async function prepare(input: ArrayBuffer): Promise<Source> {
  check(input.byteLength && input.byteLength <= MAX_SOURCE_BYTES, "source")
  const bytes = input.slice(0)
  const doc = await openDocumentBytes("source.docx", bytes)
  const paragraphs = new Map<number, string>()
  for (const block of doc.blocks) {
    if (block.kind !== "paragraph" || block.cell || block.protectedText || block.revision || block.tracking ||
        !block.text.trim() || /[\r\n]/.test(block.text)) continue
    const position = Number(block.location)
    check(Number.isSafeInteger(position) && position > 0 && !paragraphs.has(position), "source")
    paragraphs.set(position, block.text)
  }
  check(paragraphs.size, "source")
  return { digest: await sha256(bytes), paragraphs, snapshot: new Blob([bytes], { type: mime("docx") }) }
}

export function passage(source: Source, paragraph: number, start: number, end: number): Passage {
  const text = source.paragraphs.get(paragraph)
  check(text && start < end && boundary(text, start) && boundary(text, end), "selection")
  check(end - start <= limits.quote, "limit")
  const quote = text.slice(start, end)
  check(quote.trim(), "selection")
  return { paragraph, start, end, quote }
}

function validText(text: string, limit: number) {
  check(typeof text === "string" && !text.includes("\r") && text.length <= limit, "limit")
  checkText(text, limit)
}

function tree(codes: readonly Category[]) {
  check(codes.length > 0 && codes.length <= limits.codes, "limit")
  const names = new Map(codes.map(code => [code.guid, code.name]))
  const rows = codes.map(({ name, description, guid, parent, color, codable }) => {
    validText(name, limits.name)
    validText(description, limits.description)
    check(typeof guid === "string" && guid, "name")
    check(parent === undefined || (parent && names.has(parent)), "name")
    check(color === undefined || (typeof color === "string" && color.length > 0), "name")
    check(codable === undefined || codable === false, "name")
    return [name, description, guid, parent ? names.get(parent)! : "", color ?? "", String(codable !== false)]
  })
  try { return codeTree([["name", "description", "guid", "parent", "color", "isCodable"], ...rows]) }
  catch { throw new Problem("name") }
}

export function addCategory(state: Analysis, name: string, description: string): Analysis {
  const codes = [...state.codes, { name, description, guid: crypto.randomUUID() }]
  tree(codes)
  return { ...state, codes }
}

export function validateAnalysis(source: Source, state: Analysis) {
  tree(state.codes)
  check(state.links.length <= limits.links, "limit")
  const ids = new Set(state.codes.filter(code => code.codable !== false).map(code => code.guid))
  const seen = new Set<string>()
  for (const link of state.links) {
    const { paragraph, start, end, quote, guid, memo } = link
    check(ids.has(guid) && passage(source, paragraph, start, end).quote === quote, "selection")
    validText(memo, limits.memo)
    // Multiple codes per passage and partially overlapping spans are
    // intentional. Each code may be assigned to the same range only once.
    const key = [paragraph, start, end, guid].join("/")
    check(!seen.has(key), "duplicate")
    seen.add(key)
  }
}

export function assign(source: Source, state: Analysis, item: Assignment): Analysis {
  const next = { ...state, links: [...state.links, item] }
  validateAnalysis(source, next)
  return next
}

export type BookPreview = Readonly<{
  next: Analysis
  incoming: readonly Category[]
  added: ReadonlySet<string>
}>

/** Construct the full result before asking the reader to approve it.
 * A differently cased GUID still denotes the same category. Preserve the
 * spelling already referenced by citations and any descendants. */
export function previewDictionary(source: Source, state: Analysis, bytes: ArrayBuffer): BookPreview {
  check(bytes.byteLength && bytes.byteLength <= limits.book, "invalidBook")
  let incoming: Category[]
  try {
    incoming = readHierarchy(new TextDecoder("utf-8", { fatal: true }).decode(bytes), limits.codes)
    tree(incoming)
  } catch { throw new Problem("invalidBook") }
  const previous = new Map(state.codes.map(code => [code.guid.toLowerCase(), code]))
  const nameKey = (code: Category) => code.name.normalize("NFC").toUpperCase()
  const names = new Set(state.codes.map(nameKey))
  const codes = [...state.codes]
  const added = new Set<string>()
  // The XML traversal is parent-first. Rebind a parent reused by GUID
  // before adding a new child. A name match alone cannot merge two IDs.
  const entries = incoming.map(item => {
    const old = previous.get(item.guid.toLowerCase())
    if (old) {
      check(sameCategory(old, item), "conflict")
      return old
    }
    check(!names.has(nameKey(item)), "conflict")
    const parent = item.parent && previous.get(item.parent.toLowerCase())
    const entry = parent ? { ...item, parent: parent.guid } : item
    codes.push(entry)
    added.add(entry.guid)
    return entry
  })
  const byId = new Map(codes.map(code => [code.guid, code]))
  const next = added.size ? { codes: tree(codes).map(code => byId.get(code.guid)!), links: state.links } : state
  validateAnalysis(source, next)
  return { next, incoming: entries, added }
}

/** REFI-QDA exchanges categories only. The workbook carries the actual
 * assignments and the file identity. Never embed Word text in the QDC. */
export async function dictionary(state: Analysis) {
  const ordered = tree(state.codes)
  const xml = codebook(ordered)
  const byId = new Map(state.codes.map(item => [item.guid, item]))
  const items = readHierarchy(xml, limits.codes)
  check(items.length === ordered.length && items.every((item, index) =>
    sameCategory(item, byId.get(ordered[index].guid)!)), "failed")
  return createDocument("qdc", xml)
}

const layout = {
  es: {
    evidence: "Evidencias", codes: "Códigos", source: "Documento",
    passages: ["Párrafo", "Inicio UTF-16", "Fin exclusivo UTF-16", "Cita", "GUID", "Código", "Nota"],
    categories: ["GUID", "Código", "Descripción", "Asignaciones"],
    hierarchy: ["GUID del grupo superior", "Color", "Codificable"],
    summary: ["SHA-256 DOCX", "SHA-256 de las tablas", "Códigos", "Asignaciones"],
  },
  en: {
    evidence: "Evidence", codes: "Codes", source: "Document",
    passages: ["Paragraph", "UTF-16 start", "UTF-16 end (exclusive)", "Quote", "GUID", "Code", "Memo"],
    categories: ["GUID", "Code", "Description", "Assignments"],
    hierarchy: ["Parent GUID", "Color", "Codable"],
    summary: ["DOCX SHA-256", "Table SHA-256", "Codes", "Assignments"],
  },
}
type Language = keyof typeof layout
type Row = (string | number)[]

async function sheets(source: Source, state: Analysis, language: Language) {
  validateAnalysis(source, state)
  const labels = layout[language]
  const codes = new Map(state.codes.map(code => [code.guid, code.name]))
  const counts = new Map<string, number>()
  const rows = state.links.map(({ paragraph, start, end, quote, guid, memo }) => {
    counts.set(guid, (counts.get(guid) ?? 0) + 1)
    return [paragraph, start, end, quote, guid, codes.get(guid)!, memo]
  })
  // Preserve the original four-column layout for existing flat analyses.
  const hierarchy = state.codes.some(code => code.parent || code.color || code.codable === false)
  const header = hierarchy ? labels.categories.concat(labels.hierarchy) : labels.categories
  const categories = state.codes.map(code => [
    code.guid, code.name, code.description, counts.get(code.guid) ?? 0,
    ...(hierarchy ? [code.parent ?? "", code.color ?? "", String(code.codable !== false)] : []),
  ])
  // A visible consistency check for accidental spreadsheet edits, not a signature.
  const checkData = JSON.stringify([source.digest, categories, rows])
  const checksum = await sha256(new TextEncoder().encode(checkData).buffer)
  return [
    { name: labels.evidence, rows: [labels.passages, ...rows] },
    { name: labels.codes, rows: [header, ...categories] },
    { name: labels.source, rows: [labels.summary, [source.digest, checksum, categories.length, rows.length]] },
  ]
}

export async function restore(source: Source, bytes: ArrayBuffer): Promise<Analysis> {
  try {
    check(bytes.byteLength <= limits.bytes, "workbook")
    const parts = assertXlsxPreviewBounds(bytes)
    check(parts.size <= 64 && Array.from(parts.values()).reduce((a, b) => a + b, 0) <= 8_000_000, "workbook")
    const doc = await openDocumentBytes("evidence.xlsx", bytes)
    check(doc.worksheetCount === 3 && doc.blocks.length && !doc.skipped, "workbook")
    const language = doc.blocks[0].cell?.sheet === layout.es.evidence ? "es" : "en"
    const labels = layout[language]
    const tables = [labels.evidence, labels.codes, labels.source].map(name => ({ name, rows: [] as Row[] }))
    for (const { cell, kind, text, protectedText } of doc.blocks) {
      check(cell && !protectedText && (kind === "cell" || kind === "number"), "workbook")
      const table = tables.findIndex(item => item.name === cell.sheet)
      check(table >= 0 && cell.row <= [limits.links + 1, limits.codes + 1, 2][table], "workbook")
      const rows = tables[table].rows
      if (cell.row === rows.length + 1) rows.push([])
      const row = rows[cell.row - 1]
      check(row && cell.col === row.length + 1 && cell.col <= (table === 2 ? 4 : 7), "workbook")
      row.push(kind === "number" ? Number(text) : text)
    }
    check(tables[2].rows[1]?.[0] === source.digest, "different")
    const state: Analysis = {
      codes: tables[1].rows.slice(1).map(([id, name, description, , parent, color, codable]) => ({
        guid: String(id), name: String(name), description: String(description),
        ...(parent ? { parent: String(parent) } : {}),
        ...(color ? { color: String(color) } : {}),
        ...(codable === "false" ? { codable: false as const } : {}),
      })),
      links: tables[0].rows.slice(1).map(([paragraph, start, end, quote, guid, , memo]) => ({
        paragraph: Number(paragraph), start: Number(start), end: Number(end),
        quote: String(quote), guid: String(guid), memo: String(memo),
      })),
    }
    // Require the exact schema, literal cell types, digest, excerpts, codes
    // and counts before the caller may replace a previous working copy.
    const expected = await sheets(source, state, language)
    check(JSON.stringify(tables) === JSON.stringify(expected), "workbook")
    return state
  } catch (error) {
    if (issue(error) === "different") throw error
    throw new Problem("workbook")
  }
}

export async function evidence(source: Source, state: Analysis, language: Language) {
  const blob = await createXlsxSheets(await sheets(source, state, language), { filterHeader: true, wrapText: true })
  await restore(source, await blob.arrayBuffer())
  return blob
}
