import { designReview, type Review } from "./history"
import type { Changes, EditableCopy, TextBlock } from "./model"
import type { Sheet } from "./sheet"
import { locateRange, type RangeBox } from "./sheet-range"
import { columnName } from "./structured-text"

export const VIEW_LIMITS = { sheets: 8, cells: 10_000, width: 64, rows: 20, columns: 8 } as const
export type SheetView = Readonly<{ filter: string; rows: number; columns: number }>
export type ViewEdit = Readonly<{ sheet: string; range: string; filter: boolean; rows: number; columns: number }>
export type ViewDraft = { filter: boolean; rows: string; columns: string }
type Problem = "blocked" | "rowsFirst" | "range" | "partial" | "header" | "duplicate" | "panes" | "existing" | "same" | "limit"

export class ViewProblem extends Error {
  constructor(readonly code: Problem, readonly cell = "") { super(code) }
}

export const viewSplit = (rows: number, columns: number) => columnName(columns + 1) + (rows + 1)
export const asView = (edit: ViewEdit): SheetView => ({
  filter: edit.filter ? edit.range : "", rows: edit.rows, columns: edit.columns,
})
export const sameView = (a: SheetView, b: SheetView) =>
  a.filter === b.filter && a.rows === b.rows && a.columns === b.columns

export function currentView(doc: EditableCopy, sheet: string, review: Review) {
  const edit = review.design.viewEdits?.find(e => e.sheet === sheet)
  if (edit) return asView(edit)
  const saved = doc.sheetViews?.get(sheet)
  const area = doc.sheetAreas?.get(sheet)
  const added = review.design.sheetRows?.filter(row => row.sheet === sheet).length
  // Dense full-sheet filters grow with appended rows in extendRegion.
  if (saved?.filter && area?.filter && added) {
    return { ...saved, filter: "A1:" + columnName(area.width) + (area.height + added) }
  }
  return saved
}

export function viewSuggestion(sheet: Sheet, doc: EditableCopy, review: Review) {
  const pending = review.design.viewEdits?.find(e => e.sheet === sheet.name)
  const range = pending?.range ?? doc.sheetViews?.get(sheet.name)?.filter
  if (range) return range
  const top = sheet.rows[0], left = sheet.columns[0], last = sheet.rows.at(-1), right = sheet.columns.at(-1)
  if (!top || !left || !last || !right || top === last || right - left + 1 > VIEW_LIMITS.width ||
    (last - top + 1) * (right - left + 1) > VIEW_LIMITS.cells ||
    !sheet.byRow.get(top)?.has(left) || !sheet.byRow.get(last)?.has(right)) return
  return columnName(left) + top + ":" + columnName(right) + last
}

export function checkView(
  source: SheetView | undefined, sheet: Sheet | undefined, blocks: readonly TextBlock[],
  changes: Changes, formulas: ReadonlySet<number> | undefined, edit: ViewEdit,
) {
  if (!source || !sheet || sheet.name !== edit.sheet) throw new ViewProblem("blocked")
  if (source.filter && source.filter !== edit.range) throw new ViewProblem("existing")
  if (typeof edit.range !== "string" || edit.range.length > 21 || typeof edit.filter !== "boolean") throw new ViewProblem("range")
  const [a, b] = edit.range.split(":")
  if (!a || !b) throw new ViewProblem("range")
  const box = locateRange(sheet, blocks, a, b)
  if (box.label !== edit.range || box.height < 2 || box.width > VIEW_LIMITS.width || box.count > VIEW_LIMITS.cells) {
    throw new ViewProblem("range")
  }
  const { rows, columns } = edit
  if (!Number.isInteger(rows) || rows < 0 || rows > VIEW_LIMITS.rows || rows >= box.last.row ||
    !Number.isInteger(columns) || columns < 0 || columns > VIEW_LIMITS.columns || columns >= box.last.col) {
    throw new ViewProblem("panes")
  }
  const headers = new Set<string>()
  const fields: Array<{ index: number; address: string; text: string }> = []
  for (let row = box.first.row; row <= box.last.row; row++) {
    const cells = sheet.byRow.get(row)
    // Excel filters entire worksheet rows. Do not imply that adjacent data
    // outside the requested rectangle would remain unaffected.
    if (!cells || cells.size !== box.width) throw new ViewProblem("partial")
    for (let col = box.first.col; col <= box.last.col; col++) {
      const i = cells.get(col)
      const block = i === undefined ? undefined : blocks[i]
      if (i === undefined || !block?.cell || block.cell.sheet !== sheet.name || block.cell.row !== row ||
        block.cell.col !== col || block.addedCell || block.protectedText) throw new ViewProblem("partial")
      if (row !== box.first.row) continue
      const text = changes.get(i) ?? block.text
      const address = columnName(col) + row
      if (block.kind !== "cell" || formulas?.has(i) || typeof text !== "string" || !text.trim() || text.length > 255 ||
        text !== text.trim() || /[\r\n\t]/.test(text)) throw new ViewProblem("header", address)
      const key = text.normalize("NFKC").toUpperCase()
      if (headers.has(key)) throw new ViewProblem("duplicate", address)
      headers.add(key)
      fields.push({ index: i, address, text })
    }
  }
  return fields
}

export function planView(doc: EditableCopy, sheet: Sheet, state: Review, box: RangeBox, draft: ViewDraft) {
  const source = doc.sheetViews?.get(sheet.name)
  const before = currentView(doc, sheet.name, state)
  if (!source || !before || doc.format !== "xlsx" || box.first.sheet !== sheet.name || box.last.sheet !== sheet.name) {
    throw new ViewProblem("blocked")
  }
  if (state.design.sheetRows?.some(r => r.sheet === sheet.name)) throw new ViewProblem("rowsFirst")
  if (![draft.rows, draft.columns].every(s => /^(0|[1-9]\d?)$/.test(s))) throw new ViewProblem("panes")
  const edit: ViewEdit = { sheet: sheet.name, range: box.label, filter: draft.filter,
    rows: Number(draft.rows), columns: Number(draft.columns) }
  const changes = checkView(source, sheet, doc.blocks, state.value, state.design.formulaCells, edit)
  const view = asView(edit)
  if (sameView(before, view)) throw new ViewProblem("same")
  const viewEdits = (state.design.viewEdits ?? []).filter(rule => rule.sheet !== sheet.name)
  if (!sameView(source, view)) viewEdits.push(edit)
  if (viewEdits.length > VIEW_LIMITS.sheets) throw new ViewProblem("limit")
  const review = designReview(state, { ...state.design, viewEdits })
  return { box, changes, view, before, review }
}
