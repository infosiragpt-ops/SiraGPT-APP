import { designReview, type Review } from "./history"
import { requireValue, type CellAddress, type Changes, type EditableCopy, type FieldChoice, type TextBlock } from "./model"
import { reference, type Sheet } from "./sheet"
import type { RangeBox } from "./sheet-range"

export const LIST_LIMITS = { count: 8, rows: 1000, choices: 20, length: 255 } as const
export type ListRange = Readonly<{ sheet: string; col: number; start: number; end: number }>
export type CellList = ListRange & Readonly<{ labels: readonly string[]; allowBlank: boolean }>
export type ListSheet = { occupied: readonly ListRange[]; existing: readonly CellList[] }

export class ListProblem extends Error {
  constructor(readonly code: "blocked" | "overlap" | "labels" | "limit" | "column" | "cell" | "value", readonly cell = "") {
    super(code)
  }
}

export function listAddress(range: ListRange) {
  const cell = (row: number) => reference({ sheet: range.sheet, col: range.col, row })
  return range.start === range.end ? cell(range.start) : cell(range.start) + ":" + cell(range.end)
}

export function overlapsList(range: ListRange, other: ListRange) {
  return range.sheet === other.sheet && range.col === other.col && range.start <= other.end && range.end >= other.start
}

// A quoted SpreadsheetML list is a single string literal. Neither quotes,
// separators, escapes, executable expressions nor range references are parsed.
export function listFormula(labels: readonly string[]) {
  if (!Array.isArray(labels) || labels.length < 2 || labels.length > LIST_LIMITS.choices ||
    labels.some(label => typeof label !== "string" || label.length > 60 ||
      !/^\p{L}[\p{L}\p{M}\p{N} &'+.()_-]*$/u.test(label) || label.trim() !== label ||
      /_x[0-9a-f]{4}_|^(?:true|false|verdadero|falso)$/i.test(label))) throw new ListProblem("labels")
  const formula = '"' + labels.join(",") + '"'
  if (formula.length > LIST_LIMITS.length || new Set(labels.map(s => s.normalize("NFKC").toUpperCase())).size !== labels.length) {
    throw new ListProblem("labels")
  }
  return formula
}

function listChoice(rule: CellList): FieldChoice {
  return { kind: "menu", labels: rule.labels, multiple: false, canClear: rule.allowBlank, required: !rule.allowBlank }
}

export function withListChoice(block: TextBlock, rule: CellList): TextBlock {
  return { ...block, choice: listChoice(rule), inputRule: { type: "text", allowBlank: rule.allowBlank, choices: rule.labels } }
}

export function listContains(rule: ListRange, cell: CellAddress) {
  return rule.sheet === cell.sheet && rule.col === cell.col && cell.row >= rule.start && cell.row <= rule.end
}

export function listDocument(doc: EditableCopy, lists?: readonly CellList[]): EditableCopy {
  if (!lists?.length) return doc
  const blocks = doc.blocks.map(block => {
    const cell = block.cell
    const list = cell && lists.find(r => listContains(r, cell))
    return list ? withListChoice(block, list) : block
  })
  return { ...doc, blocks }
}

export function listRows(rule: CellList, info: ListSheet, previous: readonly CellList[], sheet: Sheet,
  blocks: readonly TextBlock[], values: Changes) {
  if (!info || !sheet || sheet.name !== rule.sheet || rule.allowBlank !== false) throw new ListProblem("blocked")
  listFormula(rule.labels)
  const { start, end, col } = rule
  if (![start, end, col].every(Number.isInteger) || start < 1 || end < start || end > 1_048_576 || col < 1 || col > 16_384 ||
    end - start + 1 > LIST_LIMITS.rows || previous.length >= LIST_LIMITS.count ||
    info.occupied.length + previous.filter(r => r.sheet === rule.sheet).length >= 64 ||
    info.existing.length + previous.filter(r => r.sheet === rule.sheet).length >= LIST_LIMITS.count) throw new ListProblem("limit")
  if (info.occupied.some(r => overlapsList(rule, r)) || previous.some(r => overlapsList(rule, r))) throw new ListProblem("overlap")
  const changes = []
  for (let row = start; row <= end; row++) {
    const index = sheet.byRow.get(row)?.get(col)
    const address = reference({ sheet: rule.sheet, row, col })
    if (index === undefined) throw new ListProblem("cell", address)
    const block = blocks[index]
    if (!block?.cell || block.cell.sheet !== rule.sheet || block.cell.row !== row || block.cell.col !== col ||
      block.kind !== "cell" || block.choice || block.inputRule || block.addedCell || block.nativeRuns || block.protectedText) {
      throw new ListProblem("cell", address)
    }
    const text = values.get(index) ?? block.text
    if (!rule.labels.includes(block.text) || !rule.labels.includes(text)) throw new ListProblem("value", address)
    changes.push({ index, address, text })
  }
  return changes
}

export function planList(doc: EditableCopy, sheet: Sheet, state: Review, box: RangeBox, input: string) {
  const info = doc.listSheets?.get(sheet.name)
  if (!info || doc.format !== "xlsx" || box.first.sheet !== sheet.name || box.last.sheet !== sheet.name) throw new ListProblem("blocked")
  if (box.first.col !== box.last.col) throw new ListProblem("column")
  if (input.length > LIST_LIMITS.length + LIST_LIMITS.choices) throw new ListProblem("labels")
  const labels = input.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n")
  const list: CellList = { sheet: sheet.name, col: box.first.col, start: box.first.row, end: box.last.row, labels, allowBlank: false }
  const pending = state.design.lists ?? []
  const changes = listRows(list, info, pending, sheet, doc.blocks, state.value)
  const review = designReview(state, { ...state.design, lists: [...pending, list] })
  return { box, changes, list, review }
}

export function snapshotLists(format: string, lists?: readonly CellList[]) {
  if (lists === undefined) return []
  requireValue(format === "xlsx" && Array.isArray(lists) && lists.length <= LIST_LIMITS.count, "protected")
  return lists.map(list => {
    requireValue(Array.isArray(list?.labels) && list.labels.length <= LIST_LIMITS.choices, "protected")
    return { ...list, labels: [...list.labels] } as CellList
  })
}
