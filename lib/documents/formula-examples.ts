import { simpleNumber } from "./formula-grammar"
import type { CellAddress, TextBlock } from "./model"
import type { Review } from "./history"
import type { Sheet } from "./sheet"
import { columnName } from "./structured-text"

// Only suggest references to indexed, visible literal numbers. There may be
// a header or a hidden row between adjacent entries of a sparse sheet.
// The examples never modify cells. planFormula validates the selected draft.
export function formulaExamples(cell: CellAddress, sheet: Sheet, blocks: readonly TextBlock[], review: Review) {
  const options: { id: string; expression: string }[] = []
  const { row, col } = cell
  function numberAt(r: number, c: number) {
    const i = sheet.byRow.get(r)?.get(c)
    return i !== undefined && blocks[i].kind === "number" && !review.design.formulaCells?.has(i) &&
      simpleNumber(review.value.get(i) ?? blocks[i].text)
  }
  const candidates = sheet.columns.filter(c => c !== col && numberAt(row, c))
  const left = candidates.filter(c => c < col)
  const [b, a] = left.length ? left.reverse() : candidates
  if (!b) return options
  const amount = columnName(b)
  const price = amount + row
  options.push({ id: "round", expression: "=ROUND(" + price + ",2)" })
  let first = row, last = row
  while (first > 1 && row - first < 999 && numberAt(first - 1, b)) --first
  while (last - first < 999 && numberAt(last + 1, b)) ++last
  const series = "$" + amount + "$" + first + ":$" + amount + "$" + last
  if (first !== last) {
    options.push(
      { id: "running", expression: "=SUM($" + amount + "$" + first + ":" + price + ")" },
      { id: "median", expression: "=MEDIAN(" + series + ")" },
      { id: "positive", expression: '=COUNTIF(' + series + ',">0")' },
    )
  }
  if (!a) return options
  const other = columnName(a)
  const units = other + row
  options.push({ id: "conditional", expression: "=IF(" + units + ">0," + units + "*" + price + ",0)" })
  if (first === last) return options
  let positiveWeight = false, negativeWeight = false
  for (let r = first; r <= last; ++r) {
    if (!numberAt(r, a)) return options
    const i = sheet.byRow.get(r)!.get(b)!
    const weight = Number(review.value.get(i) ?? blocks[i].text)
    if (weight > 0) positiveWeight = true
    if (weight < 0) negativeWeight = true
  }
  const second = "$" + other + "$" + first + ":$" + other + "$" + last
  options.push(
    { id: "conditionalSum", expression: '=SUMIF(' + second + ',">0",' + series + ')' },
  )
  if (positiveWeight && !negativeWeight) {
    options.push({ id: "weighted", expression: "=SUMPRODUCT(" + second + "," + series + ")/SUM(" + series + ")" })
  }
  if (a + 1 === b) {
    options.push({ id: "lookup", expression: "=VLOOKUP(" + units + ",$" + other + "$" + first +
      ":$" + amount + "$" + last + ",2,0)" })
  }
  return options
}
