import { parseFormula, type FormulaRange } from "./formula-grammar"
import { editReview, type Review } from "./history"
import { MAX_CHARS, requireValue, type TextBlock, type Changes } from "./model"
import { indexSheets, reference, selectAddress, type Sheet } from "./sheet"
import { columnName } from "./structured-text"
import { conditionContains } from "./workbook-condition"

// Offsets refer to the original expression after the leading "=". Only
// address tokens are shifted. A quoted numeric condition is copied verbatim.
function translated(input: string, refs: FormulaRange[], dx: number, dy: number) {
  let next = ""
  let cursor = 0
  for (const { from, to } of refs) {
    for (const ref of to ? [from, to] : [from]) {
      const x = ref.col + (ref.fixedCol ? 0 : dx)
      const y = ref.row + (ref.fixedRow ? 0 : dy)
      requireValue(x >= 1 && x <= 16_384 && y >= 1 && y <= 1_048_576, "formulaRange")
      next += input.slice(cursor, ref.start) + (ref.fixedCol ? "$" : "") + columnName(x) + (ref.fixedRow ? "$" : "") + y
      cursor = ref.end
    }
  }
  next += input.slice(cursor)
  // Mixed anchors can change the dimensions of lookup/aggregate arguments.
  parseFormula(next)
  return "=" + next
}

/** Follow only the dependency graph touched by an authored formula. The
 * editor never evaluates expressions, loads links or expands a sparse sheet.
 * A missing reference may be a protected/hidden cell. Do not guess its value. */
export function validateFormulaChanges(
  blocks: readonly TextBlock[], changes: Changes, conversions: ReadonlySet<number>,
  indexed?: ReadonlyMap<string, Sheet>,
) {
  for (const i of conversions) {
    requireValue(Number.isInteger(i) && blocks[i]?.formulaTarget && changes.get(i)?.startsWith("="), "formulaRange")
  }
  const isFormula = (i: number) => conversions.has(i) || blocks[i]?.kind === "formula"
  const edited = [...changes.keys()].filter(isFormula)
  if (!edited.length) return
  const sheets = indexed ?? indexSheets(blocks)
  const done = new Set<number>()
  const stack = new Set<number>()
  let remaining = 50_000
  function visit(index: number) {
    requireValue(!stack.has(index), "formulaCycle")
    if (done.has(index) || !isFormula(index)) return
    requireValue(stack.size < 100, "limit")
    const sheet = sheets.get(blocks[index].cell!.sheet)
    const value = changes.get(index) ?? blocks[index].text
    requireValue(sheet && value.startsWith("="), "formula")
    stack.add(index)
    for (const { from, to = from } of parseFormula(value.slice(1))) {
      const a = from.col, b = to.col
      const x = from.row, y = to.row
      remaining -= (Math.abs(a - b) + 1) * (Math.abs(x - y) + 1)
      requireValue(remaining >= 0, "limit")
      for (let row = Math.min(x, y); row <= Math.max(x, y); row++) {
        for (let col = Math.min(a, b); col <= Math.max(a, b); col++) {
          const ref: number | undefined = sheet.byRow.get(row)?.get(col)
          requireValue(ref !== undefined, "missingCell")
          visit(ref)
        }
      }
    }
    stack.delete(index)
    done.add(index)
  }
  for (const i of edited) visit(i)
}

/** Use a separate, confirmed command for numeric → formula conversion.
 * Ordinary typing and clipboard paste never promote user data into code. */
export function planFormula(
  blocks: readonly TextBlock[], sheets: ReadonlyMap<string, Sheet>, state: Review,
  start: number, input: string, destination: string,
) {
  const from = blocks[start]?.cell
  const sheet = from && sheets.get(from.sheet)
  requireValue(from && sheet, "missingCell")
  const last = selectAddress(sheet, destination.trim() || reference(from))
  const to = last === undefined ? null : blocks[last].cell
  requireValue(to && to.sheet === from.sheet, "missingCell")
  const width = to.col - from.col + 1, height = to.row - from.row + 1
  requireValue(width >= 1 && height >= 1 && width * height <= 1000, "formulaRange")
  const expression = input.trim()
  requireValue(!/[\r\n\t]/.test(expression) && expression.startsWith("="), "formula")
  const body = expression.slice(1)
  const refs = parseFormula(body)
  const edits = new Map<number, string>()
  const formulaCells = new Set(state.design.formulaCells)
  let first = "", final = ""
  for (let dy = 0; dy < height; dy++) {
    for (let dx = 0; dx < width; dx++) {
      const index: number | undefined = sheet.byRow.get(from.row + dy)?.get(from.col + dx)
      requireValue(index !== undefined, "missingCell")
      const block: TextBlock = blocks[index]
      requireValue(block.kind === "formula" || block.formulaTarget, "formulaRange")
      requireValue(!state.design.numberFormats?.has(index), "formulaRange")
      requireValue(!state.design.conditions?.some(rule => conditionContains(rule, block.cell!)), "formulaRange")
      const formula = translated(body, refs, dx, dy)
      if (!dx && !dy) first = formula
      if (index === last) final = formula
      if (block.formulaTarget) formulaCells.add(index)
      if (formula !== (state.value.get(index) ?? block.text) ||
          (block.formulaTarget && !state.design.formulaCells?.has(index))) edits.set(index, formula)
    }
  }
  requireValue(edits.size > 0, "noContent")
  const reviewed = editReview(state, blocks, edits)
  let weight = 0
  for (const text of reviewed.value.values()) requireValue((weight += text.length) <= MAX_CHARS, "limit")
  validateFormulaChanges(blocks, reviewed.value, formulaCells, sheets)
  return {
    review: { ...reviewed, design: { ...reviewed.design, formulaCells } },
    from: reference(from), to: reference(to), first, final, count: edits.size,
  }
}
