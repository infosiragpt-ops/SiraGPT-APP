import { assertXlsxPreviewBounds } from "@/lib/xlsx-client"
import { checkDelimitedValue } from "./formula"
import { editReview, freshReview } from "./history"
import { DocumentProblem, type EditableCopy } from "./model"
import { replaceMatches } from "./replacements"
import { parseRows } from "./structured-text"
import { all, attribute, first, openPackage, REL, WORD } from "./xml-package"

const MiB = 1024 * 1024
export const WORD_MERGE_LIMITS = Object.freeze({
  records: 20, columns: 24, occurrences: 128, sourceBytes: 2 * MiB, text: 64_000, cell: 512,
})
const limits = WORD_MERGE_LIMITS
const expandedBudget = 40 * MiB, outputBudget = 20 * MiB

type Issue = "limit" | "template" | "noFields" | "protected" | "unsafe" | "table" | "headers" | "cell" | "formula" | "verify"
export class WordMergeProblem extends Error {
  constructor(readonly code: Issue, readonly row = 0) { super(code) }
}

function check(condition: unknown, code: Issue, row = 0): asserts condition {
  if (!condition) throw new WordMergeProblem(code, row)
}

export function wordMergeProblem(cause: unknown) {
  if (cause instanceof WordMergeProblem) return cause
  if (cause instanceof DocumentProblem) {
    if (cause.code === "limit" || cause.code === "unsafe") return new WordMergeProblem(cause.code)
    if (["protected", "footnoteAnchor", "commentAnchor"].includes(cause.code)) return new WordMergeProblem("protected")
  }
  return new WordMergeProblem("verify")
}

function expansion(bytes: ArrayBuffer) {
  let parts
  try { parts = assertXlsxPreviewBounds(bytes) }
  catch (e) {
    throw new WordMergeProblem((e as { code?: string }).code === "XLSX_PREVIEW_LIMIT_EXCEEDED" ? "limit" : "template")
  }
  const size = [...parts.values()].reduce((sum, n) => sum + n, 0)
  check(size <= 8 * MiB && parts.size <= 256, "limit")
  return size
}

// Count all literal braces, including Word runs split by formatting and
// entirely skipped stories (notes, hidden text, alternate content). An
// ignored occurrence must never be mistaken for the same visible field.
async function audit(bytes: ArrayBuffer) {
  const pkg = await openPackage(bytes)
  let braces = 0
  for (const name of pkg.names) {
    if (!/\.(?:xml|rels|vml)$/i.test(name)) continue
    // Do not build large DOMs for unrelated styles, fonts and themes.
    // Numeric character references can also spell a literal brace.
    const rels = /\.rels$/i.test(name)
    if (!rels && !/[{}]|&#(?:0*12[35]|x0*7[bd]);|instrText|fldSimple|mailMerge|dataBinding/i.test(await pkg.readString(name))) continue
    const doc = await pkg.xml(name)
    if (rels) {
      for (const rel of all(doc, REL, "Relationship")) {
        check(!/^external$/i.test(rel.getAttribute("TargetMode") ?? "") &&
          !/^[a-z]+:|^[/\\]{2}/i.test(rel.getAttribute("Target") ?? ""), "unsafe")
      }
    }
    check(!first(doc, WORD, "mailMerge") && !first(doc, WORD, "dataBinding"), "unsafe")
    // A literal template does not invoke Word's own merge or formulas.
    // Accept only standalone page-number fields with ordinary formatting.
    for (const field of [...all(doc, WORD, "instrText"), ...all(doc, WORD, "fldSimple")]) {
      const code = field.localName === "instrText" ? field.textContent : attribute(field, WORD, "instr")
      check(/^\s*(PAGE|NUMPAGES|SECTIONPAGES)(?:\s+\\\*\s+(?:Arabic|Roman|MERGEFORMAT))*\s*$/i.test(code ?? ""), "unsafe")
    }
    for (const link of all(doc, WORD, "hyperlink")) check(!/[{}]/.test(link.textContent ?? ""), "protected")
    for (const value of doc.documentElement.textContent ?? "") if (value === "{" || value === "}") braces++
    const walker = doc.createTreeWalker(doc, NodeFilter.SHOW_ELEMENT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const attr of Array.from((node as Element).attributes)) check(!/\{\{|\}\}/.test(attr.value), "protected")
    }
  }
  return braces
}

type Patch = { name: string; indices: Set<number> }
const key = /^[\p{L}_][\p{L}\p{M}\p{N}_. -]{0,47}$/u

function fieldsOf(doc: EditableCopy, braces: number) {
  const patches = new Map<string, Patch>()
  const fields = new Set<string>()
  const indices = new Set<number>()
  let count = 0, size = 0
  for (const [index, block] of doc.blocks.entries()) {
    if (!/[{}]/.test(block.text)) continue
    check(!block.protectedText && !block.tracking && !block.revision, "protected")
    check((size += block.text.length) <= 32_000, "limit")
    indices.add(index)
    const remaining = block.text.replace(/\{\{([^{}]{1,64})\}\}/gu, (literal, raw: string) => {
      const name = raw.trim().normalize("NFC")
      check(key.test(name), "template")
      fields.add(name)
      check(++count <= limits.occurrences && fields.size <= limits.columns, "limit")
      const patch = patches.get(literal) ?? { name, indices: new Set<number>() }
      patch.indices.add(index)
      patches.set(literal, patch)
      check(patches.size <= limits.columns * 2, "limit")
      return ""
    })
    check(!/[{}]/.test(remaining), "template")
  }
  check(braces === count * 4, "protected")
  check(count, "noFields")
  const names = Array.from(fields)
  check(new Set(names.map(name => name.toLowerCase())).size === fields.size, "template")
  return { names, patches, count, indices }
}

function table(source: string, names: readonly string[]) {
  check(source.length <= limits.text, "limit")
  let rows: string[][]
  try { rows = parseRows(source.replace(/^\uFEFF/, ""), "\t") }
  catch (e) { throw new WordMergeProblem(e instanceof DocumentProblem && e.code === "limit" ? "limit" : "table") }
  const [header, ...records] = rows
  check(header && records.length, "table")
  check(header.length <= limits.columns && records.length <= limits.records, "limit")
  const keys = header.map(name => name.trim().normalize("NFC"))
  check(keys.length === names.length && names.every(name => keys.includes(name)), "headers")
  return records.map((row, i) => {
    check(row.length === keys.length, "table", i + 2)
    const values = new Map<string, string>()
    row.forEach((value, j) => {
      check(value.length <= limits.cell, "limit", i + 2)
      check(value.trim() && !/[{}\r\n\t\u202a-\u202e\u2066-\u2069]/.test(value), "cell", i + 2)
      try { checkDelimitedValue(value) } catch { throw new WordMergeProblem("formula", i + 2) }
      values.set(keys[j], value)
    })
    return values
  })
}

export type WordMergeLine = { kind: string; location: string; text: string }
export type WordMergeBatch = {
  count: number
  preview: (index: number) => WordMergeLine[]
  generate: (signal?: AbortSignal, progress?: (count: number) => void) => Promise<Blob>
}
export type WordMergeTemplate = {
  fields: readonly string[]
  occurrences: number
  bind: (source: string) => WordMergeBatch
}

async function readBytes(blob: Blob) {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

/** Work from a snapshot of the reviewed copy. Every row starts at that same
 * snapshot, with no carry-over of replacements, notes or styles. */
export async function prepareWordMerge(input: ArrayBuffer): Promise<WordMergeTemplate> {
  check(input.byteLength > 0 && input.byteLength <= limits.sourceBytes, "limit")
  const bytes = input.slice(0)
  const expanded = expansion(bytes)
  const braces = await audit(bytes)
  const { editOffice } = await import("./office")
  const doc = await editOffice("docx", bytes)
  const { names, count, patches, indices } = fieldsOf(doc, braces)

  function bind(source: string): WordMergeBatch {
    const records = table(source, names)
    check(bytes.byteLength * records.length <= outputBudget && expanded * records.length <= expandedBudget, "limit")

    function review(index: number) {
      const data = records[index]
      check(Number.isInteger(index) && data, "table")
      let state = freshReview()
      for (const [token, patch] of patches) {
        const edits = replaceMatches(doc.blocks, state.value, token, data.get(patch.name)!, patch.indices)
        check(edits.size === patch.indices.size, "verify")
        state = editReview(state, doc.blocks, edits)
      }
      for (const i of indices) check(state.value.has(i) && !/[{}]/.test(state.value.get(i)!), "verify")
      return state
    }

    return {
      count: records.length,
      preview(index) {
        const state = review(index)
        return [...indices].map(i => ({ kind: doc.blocks[i].kind, location: doc.blocks[i].location, text: state.value.get(i)! }))
      },
      async generate(signal, progress) {
        signal?.throwIfAborted()
        const { default: JSZip } = await import("jszip")
        const zip = new JSZip()
        let total = 0, work = 0
        for (const index of records.keys()) {
          signal?.throwIfAborted()
          const state = review(index)
          const copy = await doc.save(state.value, state.design)
          signal?.throwIfAborted()
          check((total += copy.size) <= outputBudget, "limit")
          const file = await readBytes(copy)
          check((work += expansion(file)) <= expandedBudget, "limit")
          check(await audit(file) === 0, "verify")
          signal?.throwIfAborted()
          zip.file(String(index + 1).padStart(3, "0") + ".docx", file)
          progress?.(index + 1)
        }
        signal?.throwIfAborted()
        const archive = await zip.generateAsync({ type: "blob", compression: "STORE", mimeType: "application/zip" })
        signal?.throwIfAborted()
        check(archive.size <= outputBudget, "limit")
        return archive
      },
    }
  }
  return { fields: Object.freeze(names), occurrences: count, bind }
}
