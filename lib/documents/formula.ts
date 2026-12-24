import { requireValue } from "./model"
import { parseFormula, simpleNumber } from "./formula-grammar"

export { simpleNumber }

export function cellValue(value: string, allowMath = false): string | number | { formula: string } {
  if (allowMath && value.startsWith("=")) {
    const formula = value.slice(1)
    parseFormula(formula)
    return { formula }
  }
  return simpleNumber(value) ? Number(value) : value
}

// Delimited files have no explicit string cell type. Avoid silently producing
// a new executable formula when a spreadsheet opens the download.
export function checkDelimitedValue(value: string) {
  const v = value.trimStart()
  requireValue(!/^[=+\-@＝＋－＠]/.test(v) || /^[+-]\d+(?:[.,]\d+)?$/.test(v), "formula")
}
