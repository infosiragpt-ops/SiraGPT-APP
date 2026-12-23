import { simpleNumber } from "./formula-grammar"
import { designReview, type Review } from "./history"
import { requireValue, type CellAddress, type Changes, type EditableCopy, type TextBlock } from "./model"
import { reference, type Sheet } from "./sheet"
import type { RangeBox } from "./sheet-range"

export const CONDITION_COLORS = Object.freeze({
  blue: "#9BBEFE", green: "#A3E8C4", gold: "#FFD88C", coral: "#FFB7A7",
})
export const CONDITION_LIMITS = { count: 8, cells: 1000 } as const
export type ConditionDraft = {
  op: "greaterThan" | "lessThan" | "between" | "colorScale"
  color: keyof typeof CONDITION_COLORS
  low: string
  high: string
}
export type CellCondition = Readonly<ConditionDraft & {
  sheet: string
  top: number
  left: number
  bottom: number
  right: number
}>
export type ConditionSheet = {
  numbers: ReadonlySet<string>
  existing: readonly CellCondition[]
}

export class ConditionProblem extends Error {
  constructor(readonly code: "cell" | "blocked" | "limit" | "overlap" | "bounds", readonly cell = "") { super(code) }
}

export function conditionContains(rule: CellCondition, cell: CellAddress) {
  return rule.sheet === cell.sheet && cell.row >= rule.top && cell.row <= rule.bottom &&
    cell.col >= rule.left && cell.col <= rule.right
}

export function conditionRange(rule: CellCondition) {
  const from = reference({ sheet: rule.sheet, row: rule.top, col: rule.left })
  const to = reference({ sheet: rule.sheet, row: rule.bottom, col: rule.right })
  return from === to ? from : from + ":" + to
}

export function twoBounds(op: ConditionDraft["op"]) {
  return op === "between" || op === "colorScale"
}

export function validateCondition(rule: CellCondition, info: ConditionSheet, others: readonly CellCondition[]) {
  if (!info || !["greaterThan", "lessThan", "between", "colorScale"].includes(rule.op) ||
    typeof rule.color !== "string" || !Object.prototype.hasOwnProperty.call(CONDITION_COLORS, rule.color)) throw new ConditionProblem("blocked")
  if (typeof rule.low !== "string" || !simpleNumber(rule.low) || typeof rule.high !== "string" ||
    (twoBounds(rule.op) ? !simpleNumber(rule.high) || Number(rule.high) <= Number(rule.low) : rule.high !== "")) {
    throw new ConditionProblem("bounds")
  }
  const { top, bottom, left, right } = rule
  if (![top, bottom, left, right].every(Number.isInteger) || top < 1 || left < 1 || bottom > 1_048_576 || right > 16_384 ||
    bottom < top || right < left || (bottom - top + 1) * (right - left + 1) > CONDITION_LIMITS.cells ||
    others.filter(other => other.sheet === rule.sheet).length >= CONDITION_LIMITS.count) throw new ConditionProblem("limit")
  if (others.some(other => other.sheet === rule.sheet && other.top <= bottom && other.bottom >= top &&
    other.left <= right && other.right >= left)) throw new ConditionProblem("overlap")
}

export function conditionEffect(rule: CellCondition, value: string) {
  const n = Number(value), low = Number(rule.low)
  const color = CONDITION_COLORS[rule.color]
  if (rule.op === "colorScale") {
    const ratio = Math.max(0, Math.min(1, (n - low) / (Number(rule.high) - low)))
    const rgb = [1, 3, 5].map(i => {
      const channel = Number.parseInt(color.slice(i, i + 2), 16)
      return (255 - Math.trunc((255 - channel) * ratio)).toString(16).padStart(2, "0")
    })
    return { fill: "#" + rgb.join("").toUpperCase(), level: Math.round(100 * ratio) }
  }
  const match = rule.op === "greaterThan" ? n > low : rule.op === "lessThan" ? n < low : n >= low && n <= Number(rule.high)
  return { fill: match ? color : "", level: undefined }
}

/** The preview and final validation both read the current overlay. Only
 * visible, original, literal numbers under a known numeric style qualify. */
export function conditionRows(rule: CellCondition, info: ConditionSheet, sheet: Sheet, blocks: readonly TextBlock[],
  values: Changes, formulas?: ReadonlySet<number>) {
  const result = []
  for (let row = rule.top; row <= rule.bottom; row++) for (let col = rule.left; col <= rule.right; col++) {
    const index = sheet.byRow.get(row)?.get(col)
    const address = reference({ sheet: rule.sheet, row, col })
    if (index === undefined || !info.numbers.has(address)) throw new ConditionProblem("cell", address)
    const block = blocks[index]
    const text = values.get(index) ?? block?.text
    if (!block?.cell || block.cell.sheet !== rule.sheet || block.cell.row !== row || block.cell.col !== col ||
      block.kind !== "number" || block.protectedText || block.addedCell || formulas?.has(index) || !simpleNumber(text)) {
      throw new ConditionProblem("cell", address)
    }
    result.push({ index, address, text, ...conditionEffect(rule, text) })
  }
  return result
}

export function planCondition(doc: EditableCopy, sheet: Sheet, state: Review, box: RangeBox, draft: ConditionDraft) {
  const info = doc.conditions?.get(sheet.name)
  if (doc.format !== "xlsx" || !info || box.first.sheet !== sheet.name || box.last.sheet !== sheet.name) {
    throw new ConditionProblem("blocked")
  }
  const pending = state.design.conditions ?? []
  if (pending.length >= CONDITION_LIMITS.count) throw new ConditionProblem("limit")
  const number = (v: string) => v.trim().replace(",", ".")
  const rule: CellCondition = {
    sheet: sheet.name, top: box.first.row, left: box.first.col, bottom: box.last.row, right: box.last.col,
    op: draft.op, color: draft.color, low: number(draft.low), high: twoBounds(draft.op) ? number(draft.high) : "",
  }
  validateCondition(rule, info, [...info.existing, ...pending])
  const changes = conditionRows(rule, info, sheet, doc.blocks, state.value, state.design.formulaCells)
  if (changes.some(cell => state.design.numberFormats?.has(cell.index))) throw new ConditionProblem("blocked")
  const review = designReview(state, { ...state.design, conditions: [...pending, rule] })
  return { box, changes, review, rule }
}

export function snapshotConditions(format: string, rules?: readonly CellCondition[]) {
  if (rules === undefined) return []
  requireValue(format === "xlsx" && Array.isArray(rules) && rules.length <= CONDITION_LIMITS.count, "protected")
  return rules.map(rule => ({ ...rule } as CellCondition))
}
