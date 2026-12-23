import { checkText, MAX_CHARS, requireValue, type Notebook, type NotebookDraft, type NotebookKind } from "./model"

export const NOTEBOOK_CELLS = 1000
export const notebookKinds: readonly NotebookKind[] = ["markdown", "code", "raw"]
export const validCellId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id)
export const initialNotebook = (book: Notebook): NotebookDraft => ({ cells: book.cells, clearOutputs: false })

export function notebookHasResults(book: Notebook) {
  return book.widgets || book.cells.some(cell => cell.outputCount || cell.executionCount !== null || cell.executionMetadata)
}

export function differentNotebook(book: Notebook, draft: NotebookDraft) {
  return (draft.clearOutputs && notebookHasResults(book)) || draft.cells.length !== book.cells.length ||
    draft.cells.some(({ id, kind, source }, i) => {
      const cell = book.cells[i]
      return id !== cell.id || kind !== cell.kind || source !== cell.source
    })
}

export function validateNotebook(book: Notebook, draft: NotebookDraft) {
  requireValue(Array.isArray(draft.cells) && typeof draft.clearOutputs === "boolean", "invalidNotebook")
  requireValue(draft.cells.length <= NOTEBOOK_CELLS, "limit")
  const original = new Map(book.cells.map(cell => [cell.id, cell]))
  const ids = new Set<string>()
  let length = 0
  for (const cell of draft.cells) {
    requireValue(cell && validCellId(cell.id) && !ids.has(cell.id) && notebookKinds.includes(cell.kind) &&
      typeof cell.source === "string" && !cell.source.includes("\r"), "invalidNotebook")
    const current = original.get(cell.id)
    requireValue(!current || current.kind === cell.kind, "invalidNotebook")
    checkText(cell.source)
    requireValue((length += cell.source.length) <= MAX_CHARS, "limit")
    ids.add(cell.id)
  }
}

export function insertNotebookCell(book: Notebook, draft: NotebookDraft, after: number, kind: NotebookKind) {
  requireValue(Number.isInteger(after) && after >= -1 && after < draft.cells.length && notebookKinds.includes(kind), "invalidNotebook")
  requireValue(draft.cells.length < NOTEBOOK_CELLS, "limit")
  const ids = new Set([...book.cells, ...draft.cells].map(cell => cell.id))
  let number = 1
  while (ids.has("sira-" + number)) number++
  const cell = { id: "sira-" + number, kind, source: "" }
  const cells = [...draft.cells]
  cells.splice(after + 1, 0, cell)
  return { ...draft, cells }
}
