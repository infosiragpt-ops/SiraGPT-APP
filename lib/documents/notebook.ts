import { readJsonFields } from "./json-fields"
import { differentNotebook, notebookKinds, NOTEBOOK_CELLS, validCellId, validateNotebook } from "./notebook-draft"
import {
  checkChanges, checkText, DocumentProblem, mime, requireValue,
  type EditableCopy, type Notebook, type NotebookCell, type NotebookDraft, type NotebookKind,
} from "./model"

// Output/attachment payloads are opaque and never exposed to the renderer.
const MAX_BYTES = 8 * 1024 * 1024
const transient = { execution: null, ExecuteTime: null, trusted: null }
type Fields = Record<string, unknown>
const isString = (value: unknown): value is string => typeof value === "string"
const count = (value: unknown) => value === null || (Number.isSafeInteger(value) && Number(value) >= 0)
const isKind = (kind: unknown): kind is NotebookKind => isString(kind) && notebookKinds.includes(kind as NotebookKind)
const normalize = (s: string) => s.replace(/\r\n?/g, "\n")
function valid(value: unknown): asserts value {
  requireValue(value, "invalidNotebook")
}
function record(value: unknown, keys?: string[]): Fields {
  valid(value && typeof value === "object" && !Array.isArray(value))
  if (keys) valid(Object.keys(value).every(key => keys.includes(key)))
  return value as Fields
}
function source(value: unknown) {
  if (isString(value)) return value
  valid(Array.isArray(value) && value.every(isString))
  return value.join("")
}

function bundle(value: unknown) {
  for (const [key, payload] of Object.entries(record(value))) {
    if (!/^application\/(.*\+)?json$/.test(key)) source(payload)
  }
}

function validateOutput(value: unknown) {
  const out = record(value)
  switch (out.output_type) {
    case "stream":
      record(value, ["output_type", "name", "text"])
      valid(isString(out.name))
      source(out.text)
      return
    case "execute_result":
    case "display_data": {
      const keys = ["output_type", "data", "metadata"]
      if (out.output_type === "execute_result") {
        keys.push("execution_count")
        valid(count(out.execution_count))
      }
      record(value, keys)
      record(out.metadata)
      bundle(out.data)
      return
    }
    case "error":
      record(value, ["output_type", "ename", "evalue", "traceback"])
      valid(isString(out.ename) && isString(out.evalue) && Array.isArray(out.traceback) && out.traceback.every(isString))
      return
    default: throw new DocumentProblem("invalidNotebook")
  }
}

function notebookMeta(value: unknown) {
  const meta = record(value)
  if ("kernelspec" in meta) {
    const spec = record(meta.kernelspec)
    valid(isString(spec.name) && isString(spec.display_name))
  }
  if ("language_info" in meta) {
    const lang = record(meta.language_info)
    valid(isString(lang.name))
    for (const name of ["file_extension", "mimetype", "pygments_lexer", "nbconvert_exporter", "version"]) {
      if (name in lang) valid(isString(lang[name]))
    }
    if ("codemirror_mode" in lang && !isString(lang.codemirror_mode)) record(lang.codemirror_mode)
  }
  if ("title" in meta) valid(isString(meta.title))
  if ("orig_nbformat" in meta) valid(Number.isSafeInteger(meta.orig_nbformat))
  if ("authors" in meta) {
    valid(Array.isArray(meta.authors))
    for (const author of meta.authors) record(author)
  }
  return meta
}

function cellMeta(value: unknown, kind: NotebookKind, minor: number) {
  const meta = record(value)
  if ("name" in meta) valid(isString(meta.name) && /^.+$/.test(meta.name))
  if ("tags" in meta) {
    const tags = meta.tags
    valid(Array.isArray(tags) && tags.every(tag => isString(tag) && /^[^,]+$/.test(tag)) && new Set(tags).size === tags.length)
  }
  if (minor >= 3 && "jupyter" in meta) record(meta.jupyter)
  if (kind === "raw" && "format" in meta) valid(isString(meta.format))
  if (kind === "code") {
    if ("collapsed" in meta) valid(typeof meta.collapsed === "boolean")
    if ("scrolled" in meta) valid(typeof meta.scrolled === "boolean" || meta.scrolled === "auto")
    if (minor >= 4 && "execution" in meta) record(meta.execution)
  }
  return meta
}

function parse(text: string) {
  const { value, raw, replace } = readJsonFields(text)
  const root = record(value, ["nbformat", "nbformat_minor", "metadata", "cells"])
  const minor = root.nbformat_minor
  valid(root.nbformat === 4 && typeof minor === "number" && Number.isInteger(minor) && minor >= 0 && minor <= 5)
  const metadata = notebookMeta(root.metadata)
  valid(Array.isArray(root.cells))
  requireValue(root.cells.length <= NOTEBOOK_CELLS, "limit")
  const originals = new Map<string, { cell: Fields; meta: Fields; text: string }>()
  const cells: Notebook["cells"] = root.cells.map((item, i) => {
    const cell = record(item)
    const kind = cell.cell_type
    valid(isKind(kind))
    const meta = cellMeta(cell.metadata, kind, minor)
    const id = minor === 5 ? cell.id : "original-" + (i + 1)
    valid(validCellId(id) && !originals.has(id))
    const keys = ["metadata", "source", "cell_type"]
    if (minor === 5) keys.push("id")
    let attachments = 0, outputCount = 0, executionCount = null
    if (kind === "code") {
      keys.push("execution_count", "outputs")
      valid(count(cell.execution_count) && Array.isArray(cell.outputs))
      cell.outputs.forEach(validateOutput)
      executionCount = cell.execution_count as number | null
      outputCount = cell.outputs.length
    } else {
      keys.push("attachments")
      if ("attachments" in cell) {
        const values = Object.values(record(cell.attachments))
        values.forEach(bundle)
        attachments = values.length
      }
    }
    record(cell, keys)
    const text = source(cell.source)
    originals.set(id, { cell, meta, text })
    const executionMetadata = kind === "code" && Object.keys(transient).some(key => key in meta)
    return Object.freeze({ kind, id, source: normalize(text), outputCount, executionCount, attachments, executionMetadata })
  })
  const book = Object.freeze({ minor, cells: Object.freeze(cells), widgets: "widgets" in metadata })
  validateNotebook(book, { cells, clearOutputs: false })
  return { book, originals, root, metadata, raw, replace }
}

function newCell({ id, kind, source }: NotebookCell, minor: number) {
  return {
    cell_type: kind,
    ...(minor === 5 ? { id } : {}),
    metadata: {},
    ...(kind === "code" ? { execution_count: null, outputs: [] } : {}),
    source,
  }
}

function exportBook(text: string) {
  const blob = new Blob([text], { type: mime("ipynb") })
  requireValue(blob.size <= MAX_BYTES, "limit")
  return { blob, verified: parse(text) }
}

/** Source fragments keep their order. Only marker lines at column zero
 * reserve a boundary. Markdown and raw input are literal, including '#'. */
export function createNotebook(input: string) {
  checkText(input)
  requireValue(input.trim(), "noContent")
  const cells: NotebookCell[] = []
  let kind: NotebookKind = "code"
  const body = normalize(input)
  let from = 0
  function add(source: string) {
    requireValue(cells.length < NOTEBOOK_CELLS, "limit")
    cells.push({ id: "sira-" + (cells.length + 1), kind, source })
  }
  for (const match of body.matchAll(/^# %%(?: \[(markdown|raw|code)\])?[ \t]*(?:\n|$)/gm)) {
    const index = match.index!
    if (from || index) add(body.slice(from, index))
    kind = isKind(match[1]) ? match[1] : "code"
    from = index + match[0].length
  }
  add(body.slice(from))
  requireValue(cells.some(cell => cell.source.trim()), "noContent")
  const { blob, verified } = exportBook(JSON.stringify({
    nbformat: 4, nbformat_minor: 5,
    metadata: { kernelspec: { name: "python3", language: "python", display_name: "Python 3" } },
    cells: cells.map(cell => newCell(cell, 5)),
  }, null, 1) + "\n")
  requireValue(!differentNotebook(verified.book, { cells, clearOutputs: false }), "verify")
  return blob
}

function rewrite(parsed: ReturnType<typeof parse>, draft: NotebookDraft, bom: boolean) {
  const { originals, raw, replace, book, root, metadata } = parsed
  validateNotebook(book, draft)
  requireValue(differentNotebook(book, draft), "noContent")
  const keep = new Set(draft.cells.map(cell => cell.id))
  let clearWidgets = draft.clearOutputs || book.cells.some(cell => cell.kind === "code" && !keep.has(cell.id))
  const rewritten = draft.cells.map(cell => {
    const origin = originals.get(cell.id)
    if (!origin) return JSON.stringify(newCell(cell, book.minor))
    const changed = cell.source !== normalize(origin.text)
    const clear = cell.kind === "code" && (changed || draft.clearOutputs)
    if (!changed && !clear) return raw(origin.cell)
    const update: Record<string, string> = {}
    if (changed) {
      const newline = origin.text.match(/\r\n?|\n/)?.[0] ?? "\n"
      const next = cell.source.replace(/\n/g, newline)
      update.source = JSON.stringify(Array.isArray(origin.cell.source) ? [next] : next)
    }
    if (clear) {
      update.outputs = "[]"
      update.execution_count = "null"
      clearWidgets = true
    }
    update.metadata = replace(origin.meta, clear ? transient : { trusted: null })
    return replace(origin.cell, update)
  })
  const next = replace(root, {
    cells: "[\n" + rewritten.join(",\n") + "\n]",
    metadata: clearWidgets ? replace(metadata, { widgets: null }) : raw(metadata),
  }) + "\n"
  const { blob, verified } = exportBook(next)
  requireValue(verified.book.minor === book.minor && verified.book.cells.length === draft.cells.length, "verify")
  for (const [i, cell] of verified.book.cells.entries()) {
    const target = draft.cells[i]
    requireValue(cell.kind === target.kind && cell.source === target.source &&
      (book.minor < 5 || cell.id === target.id), "verify")
    const origin = originals.get(target.id)
    if (cell.kind === "code" && (draft.clearOutputs || !origin || cell.source !== normalize(origin.text))) {
      requireValue(!cell.outputCount && cell.executionCount === null && !cell.executionMetadata, "verify")
    } else if (origin && cell.source === normalize(origin.text)) {
      requireValue(verified.raw(verified.originals.get(cell.id)!.cell) === raw(origin.cell), "verify")
    }
  }
  requireValue(!clearWidgets || !verified.book.widgets, "verify")
  if (!bom) return blob
  requireValue(blob.size + 3 <= MAX_BYTES, "limit")
  return new Blob(["\ufeff", blob], { type: blob.type })
}

export function editNotebook(bytes: ArrayBuffer): EditableCopy {
  requireValue(bytes.byteLength <= MAX_BYTES, "limit")
  let text: string
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) }
  catch { throw new DocumentProblem("encoding") }
  const bom = text.startsWith("\ufeff")
  const parsed = parse(bom ? text.slice(1) : text)
  const notebook = parsed.book
  const blocks = notebook.cells.map((cell, i) => ({
    kind: "text" as const, location: String(i + 1), text: cell.source,
  }))
  return {
    format: "ipynb", notebook, blocks, skipped: 0,
    async save(changes, design) {
      if (design?.notebook) {
        requireValue(!changes.size, "invalidNotebook")
        return rewrite(parsed, design.notebook, bom)
      }
      checkChanges(blocks, changes)
      const cells = notebook.cells.map((cell, i) => ({ ...cell, source: changes.get(i) ?? cell.source }))
      return rewrite(parsed, { cells, clearOutputs: false }, bom)
    },
  }
}
