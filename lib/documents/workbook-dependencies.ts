import { parseFormula } from "./formula-grammar"

type Point = { row: number; col: number }
export type Calculation = Point & {
  sheet: string
  path: string
  formula: Element | null
  value: Element | null
  restricted: boolean
}

type Inputs = {
  cells: Map<number, Calculation[]>
  structural: Set<Calculation>
}

function index({ row, col }: Point) {
  return (row - 1) * 16384 + col
}

// Only for reading existing dependencies. Keep the editor's authoring grammar
// unchanged. Blank out a sheet qualifier without shifting token offsets so the
// strict A1 parser can still validate the complete expression and each range.
function inputs(formula: Element) {
  const text = formula.textContent ?? ""
  if (formula.attributes.length || !text || text.length > 512) return
  const qualifiers = new Map<number, string>()
  const local = text.replace(
    /(^|[(,+\-*/^=<> ])(?:'((?:[^']|''){1,62})'|([\p{L}\p{N}_.]{1,31}))!(?=\$?[A-Za-z]{1,3}\$?[1-9]\d{0,6}\b)/gu,
    (token, prefix: string, quoted: string | undefined, plain: string, start: number) => {
      qualifiers.set(start + token.length, quoted?.replaceAll("''", "'") ?? plain)
      return prefix.padEnd(token.length)
    },
  )
  try {
    const ranges = parseFormula(local)
    const result = ranges.map(({ from, to = from }) => {
      const sheet = qualifiers.get(from.start)
      qualifiers.delete(from.start)
      return { sheet, from, to }
    })
    if (!qualifiers.size) return result
  } catch { /* unsupported, dynamic or external reference */ }
}

/** Lazy reverse index for one export. Follow cells even when a formula has
 * no cached result. Unknown sources are always dirty, but they do not make
 * independent, statically understood results disappear. */
export function trackCalculations(names: Set<string>, formulas: Calculation[], changed: Set<string>) {
  const sources = new Map<string, Inputs>()
  for (const name of names) sources.set(name, { cells: new Map(), structural: new Set() })
  const dirty = new Set<Calculation>()
  const visited = new Set<Calculation>()
  let budget = 50_000
  for (const [i, result] of formulas.entries()) {
    sources.get(result.sheet)!.structural.add(result)
    const refs = i < 4096 && result.formula && inputs(result.formula)
    if (!refs) { dirty.add(result); continue }
    for (const { sheet, from, to } of refs) {
      const source = sources.get(sheet ?? result.sheet)
      const size = (Math.abs(from.col - to.col) + 1) * (Math.abs(from.row - to.row) + 1)
      if (!source || size > budget) { dirty.add(result); break }
      budget -= size
      source.structural.add(result)
      for (let row = Math.min(from.row, to.row); row <= Math.max(from.row, to.row); row++) {
        for (let col = Math.min(from.col, to.col); col <= Math.max(from.col, to.col); col++) {
          const key = index({ row, col })
          const list = source.cells.get(key)
          if (list) list.push(result)
          else source.cells.set(key, [result])
        }
      }
    }
  }

  function notify(sheet: string, cell?: Point) {
    const source = sources.get(sheet)!
    // Rewriting a formula or extending the grid changes the graph itself.
    // Recheck that sheet and anyone referring to it, at most once per save.
    const entries = cell ? source.cells.get(index(cell)) : source.structural
    if (entries) for (const result of entries) dirty.add(result)
    if (!cell) source.structural.clear()
  }

  let pending = false
  return (sheet: string, cell?: Point) => {
    notify(sheet, cell)
    // Set iteration also visits newly added dependents. Each result (including
    // cycles) is handled once across a multi-cell edit, with no recursion.
    for (const result of dirty) {
      if (visited.has(result)) continue
      visited.add(result)
      if (result.value) {
        if (result.restricted) pending = true
        else {
          result.value.remove()
          changed.add(result.path)
        }
      }
      notify(result.sheet, result)
    }
    dirty.clear()
    return pending
  }
}
