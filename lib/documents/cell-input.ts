import { simpleNumber } from "./formula"
import { requireValue, type CellInputRule } from "./model"
import { all, first, XL } from "./xml-package"

type Range = { start: number; end: number; rule: CellInputRule }

function parseRule(validation: Element, anchor: string): CellInputRule | undefined {
  const type = validation.getAttribute("type")
  const allowBlank = /^(?:1|true)$/i.test(validation.getAttribute("allowBlank") || "")
  const formula = first(validation, XL, "formula1")?.textContent?.trim() || ""
  if (type === "custom" && formula.toUpperCase() === "ISNUMBER(" + anchor + ")") {
    return { type: "number", allowBlank }
  }
  if (!simpleNumber(formula)) return
  const op = validation.getAttribute("operator") || "between"
  const bound = Number(formula)
  if (type === "textLength" && op === "lessThanOrEqual" && Number.isInteger(bound) && bound > 0) {
    return { type: "text", max: bound, allowBlank }
  }
  if (type !== "whole" && type !== "decimal") return
  const rule: CellInputRule = { type: type === "whole" ? "whole" : "number", allowBlank }
  if (op === "greaterThanOrEqual") return { ...rule, min: bound }
  if (op === "lessThanOrEqual") return { ...rule, max: bound }
  const upper = first(validation, XL, "formula2")?.textContent?.trim() || ""
  if (op === "between" && simpleNumber(upper) && Number(upper) >= bound) return { ...rule, min: bound, max: Number(upper) }
}

// Match a bounded set of single-column ranges. We never materialize a
// worksheet-sized rectangle or infer editable cells from arbitrary formulae.
export function sheetInputs(doc: XMLDocument) {
  const byColumn = new Map<string, Range[]>()
  const validations = all(doc, XL, "dataValidation")
  if (validations.length <= 512) {
    for (const entry of validations) {
      const match = /^([A-Z]{1,3})([1-9]\d{0,6})(?::\1([1-9]\d{0,6}))?$/.exec(entry.getAttribute("sqref") || "")
      if (!match) continue
      const [, name, row, last] = match
      const rule = parseRule(entry, name + row)
      if (!rule) continue
      const group = byColumn.get(name) || []
      group.push({ start: Number(row), end: Number(last || row), rule })
      byColumn.set(name, group)
    }
  }
  return (ref: string, row: number) => {
    const group = byColumn.get(ref.replace(/\d+$/, ""))
    if (!group || group.length > 64) return
    const matches = group.filter(range => range.start <= row && row <= range.end)
    return matches.length === 1 ? matches[0].rule : undefined
  }
}

export function validateCellInput(value: string, rule: CellInputRule) {
  if (!value && rule.allowBlank) return
  if (rule.type === "text") {
    requireValue(rule.max === undefined || value.length <= rule.max, "invalidValue")
    if (rule.choices) requireValue(rule.choices.includes(value), "invalidValue")
    return
  }
  const number = Number(value)
  requireValue(simpleNumber(value) && (rule.type !== "whole" || Number.isInteger(number)) &&
    (rule.min === undefined || number >= rule.min) &&
    (rule.max === undefined || number <= rule.max), "invalidValue")
}
