import { simpleNumber } from "./formula"
import { MAX_BLOCKS, MAX_CHARS, MAX_CELL_CHARS, checkText, requireValue } from "./model"

export const textTests = ["contains", "starts", "equals", "different", "blank", "filled"] as const
export const numericTests = ["above", "atLeast", "below", "atMost"] as const
export const measures = ["count", "unique", "sum", "average", "median", "min", "max"] as const
export const groupOrders = ["source", "key", "highest", "lowest"] as const
type FilterTest = typeof textTests[number] | typeof numericTests[number]
export type TableFilter = { column: number; test: FilterTest; query: string }
export type TableSort = { column: number; descending: boolean }
export type MeasureName = typeof measures[number]
export type Summary = {
  group: number
  across: number | null
  operation: MeasureName
  value: number
  order: typeof groupOrders[number]
  totals: boolean
}
export type TablePlan = {
  filters: TableFilter[]
  matchAny: boolean
  deduplicate: boolean
  sort: TableSort[]
  summary: Summary | null
}
export type AnalysisLabels = { measure: string; total: string; empty: string }
export function emptyTablePlan(): TablePlan {
  return { filters: [], matchAny: false, deduplicate: false, sort: [], summary: null }
}

export function isPlanned(plan: TablePlan) {
  return Boolean(plan.filters.length || plan.deduplicate || plan.sort.length || plan.summary)
}

function validate(rows: string[][]) {
  const width = rows[0]?.length
  requireValue(width && rows.every(row => row.length === width), "invalidTable")
  requireValue(width <= 512 && rows.length * width <= MAX_BLOCKS, "analysisSize")
  let length = 0
  for (const row of rows) for (const value of row) {
    checkText(value, MAX_CELL_CHARS)
    requireValue((length += value.length) <= MAX_CHARS, "limit")
  }
  return width
}

function checkColumn(column: number, width: number) {
  requireValue(Number.isSafeInteger(column) && column >= 0 && column < width, "analysisColumn")
}

const blank = (text: string) => !text.trim()

function filterBy({ column, test, query }: TableFilter, width: number, locale: string) {
  checkColumn(column, width)
  checkText(query, MAX_CELL_CHARS)
  if (test === "blank") return (row: string[]) => blank(row[column])
  if (test === "filled") return (row: string[]) => !blank(row[column])
  requireValue(!blank(query), "analysisFilter")
  if (test === "above" || test === "atLeast" || test === "below" || test === "atMost") {
    requireValue(simpleNumber(query), "analysisNumber")
    const threshold = Number(query)
    return (row: string[]) => {
      if (blank(row[column])) return false
      requireValue(simpleNumber(row[column]), "analysisNumber")
      const n = Number(row[column])
      return test === "above" ? n > threshold : test === "atLeast" ? n >= threshold
        : test === "below" ? n < threshold : n <= threshold
    }
  }
  const fold = (value: string) => value.normalize("NFC").toLocaleLowerCase(locale)
  const wanted = fold(query)
  requireValue(textTests.includes(test), "analysisFilter")
  return (row: string[]) => {
    const value = fold(row[column])
    return test === "contains" ? value.includes(wanted) : test === "starts" ? value.startsWith(wanted)
      : test === "equals" ? value === wanted : value !== wanted
  }
}

// Stable ordering. An identifier column containing "001" stays textual.
// Empty cells come last in both directions without becoming numeric zeros.
function orderBy(rows: string[][], keys: TableSort[], width: number, locale: string) {
  requireValue(keys.length <= 3 && new Set(keys.map(key => key.column)).size === keys.length, "analysisColumn")
  const collator = new Intl.Collator(locale, { sensitivity: "variant", numeric: false })
  const comparisons = keys.map(({ column, descending }) => {
    checkColumn(column, width)
    const numeric = rows.every(row => blank(row[column]) || simpleNumber(row[column]))
    return (a: string[], b: string[]) => {
      const left = a[column]
      const right = b[column]
      if (blank(left) || blank(right)) return Number(blank(left)) - Number(blank(right))
      const diff = numeric ? Number(left) - Number(right) : collator.compare(left, right)
      return descending ? -diff : diff
    }
  })
  if (comparisons.length) rows.sort((a, b) => {
    for (const compare of comparisons) {
      const diff = compare(a, b)
      if (diff) return diff
    }
    return 0
  })
}

// An accepted decimal has at most 15 digits including its integer part.
// Accumulate in integer units to avoid 0.1 + 0.2 floating-point drift.
// The downloadable workbook must still store a number, never a text fallback.
const zero = BigInt(0)
const two = BigInt(2)
const scale = BigInt("100000000000000")
function decimal(text: string) {
  requireValue(simpleNumber(text), "analysisNumber")
  const [whole, fraction = ""] = text.split(".")
  return BigInt(whole + fraction.padEnd(14, "0"))
}

function formatNumber(total: bigint, divisor = 1, round = false) {
  const absolute = total < zero ? -total : total
  const digits = (absolute / (scale * BigInt(divisor))).toString().length
  requireValue(digits <= 15, "analysisPrecision")
  const places = 15 - digits
  const denominator = BigInt(divisor) * BigInt("1" + "0".repeat(14 - places))
  const remainder = absolute % denominator
  requireValue(round || remainder === zero, "analysisPrecision")
  const fixed = absolute / denominator + BigInt(remainder * two >= denominator ? 1 : 0)
  const raw = fixed.toString().padStart(places + 1, "0")
  const fraction = places ? raw.slice(-places).replace(/0+$/, "") : ""
  const value = (total < zero && fixed !== zero ? "-" : "") +
    raw.slice(0, raw.length - places) + (fraction ? "." + fraction : "")
  requireValue(simpleNumber(value), "analysisPrecision")
  return value
}

function aggregate(rows: string[][], { operation, value }: Summary) {
  if (!rows.length) return ""
  if (operation === "count") return String(rows.length)
  const items = rows.map(row => row[value]).filter(text => !blank(text))
  if (!items.length) return ""
  if (operation === "unique") return String(new Set(items).size)
  const numbers = items.map(decimal)
  if (operation === "sum" || operation === "average") {
    const sum = numbers.reduce((acc, n) => acc + n, zero)
    return operation === "sum" ? formatNumber(sum) : formatNumber(sum, numbers.length, true)
  }
  numbers.sort((a, b) => a === b ? 0 : a < b ? -1 : 1)
  if (operation === "min") return formatNumber(numbers[0])
  if (operation === "max") return formatNumber(numbers[numbers.length - 1])
  const middle = Math.floor(numbers.length / 2)
  return numbers.length % 2 ? formatNumber(numbers[middle]) :
    formatNumber(numbers[middle - 1] + numbers[middle], 2, true)
}

function groups(rows: string[][], column: number) {
  const result = new Map<string, string[][]>()
  for (const row of rows) {
    const key = blank(row[column]) ? "" : row[column]
    const list = result.get(key)
    if (list) list.push(row)
    else result.set(key, [row])
  }
  return result
}

// Do not merge legitimate categories called "Total" or "Sin dato" with
// generated labels. Ordinary category names are never changed.
function uniqueLabel(label: string, names: string[]) {
  const key = (s: string) => s.trim().normalize("NFC").toLowerCase()
  const existing = new Set(names.map(key))
  let name = label
  let i = 2
  while (existing.has(key(name))) name = label + " (" + i++ + ")"
  return name
}

function summarize(header: string[], rows: string[][], summary: Summary, locale: string, labels: AnalysisLabels) {
  const { operation, group, across, value, totals, order } = summary
  requireValue(measures.includes(operation) && groupOrders.includes(order), "analysisColumn")
  checkColumn(group, header.length)
  if (operation !== "count") checkColumn(value, header.length)
  if (across !== null) {
    checkColumn(across, header.length)
    requireValue(group !== across, "analysisColumn")
  }
  const byRow = groups(rows, group)
  const series = across === null ? [] : [...groups(rows, across).keys()]
  const width = 1 + (series.length ? series.length + Number(totals) : 1)
  // Reject a sparse cross-tab before allocating the Cartesian product.
  requireValue(width <= 512 && (1 + byRow.size + Number(totals)) * width <= MAX_BLOCKS, "analysisSize")
  const missingSeries = uniqueLabel(labels.empty, [header[group], ...series])
  const names = [header[group], ...series.map(name => name || missingSeries)]
  if (!series.length) names.push(uniqueLabel(labels.measure, names))
  else if (totals) names.push(uniqueLabel(labels.total, names))

  const keys = [...byRow.keys()]
  const missing = uniqueLabel(labels.empty, keys)
  const rowValues = (key: string, part: string[][]) => {
    const total = aggregate(part, summary)
    if (across === null) return [key, total]
    const buckets = groups(part, across)
    // The last field is always the aggregate over source rows. Used for
    // ranking even when the totals are hidden. Never average averages.
    return [key, ...series.map(category => aggregate(buckets.get(category) || [], summary)), total]
  }
  const body = [...byRow].map(([key, part]) => rowValues(key, part))
  if (order !== "source") {
    const last = body[0].length - 1
    orderBy(body, [{ column: order === "key" ? 0 : last, descending: order === "highest" }], last + 1, locale)
  }
  if (totals) body.push(rowValues(uniqueLabel(labels.total, [...keys, missing]), rows))
  for (const row of body) {
    if (!row[0]) row[0] = missing
    if (series.length && !totals) row.pop()
  }
  return [names, ...body]
}

export function analyzeTable(input: string[][], plan: TablePlan, locale: string, labels: AnalysisLabels) {
  const width = validate(input)
  const [header, ...source] = input
  requireValue(plan.filters.length <= 3, "analysisFilter")
  const tests = plan.filters.map(f => filterBy(f, width, locale))
  const seen = new Set<string>()
  let matched = 0
  const rows: string[][] = []
  for (const row of source) {
    // Evaluate every numeric comparison. A short-circuiting predicate
    // must not hide an invalid value when the filters are reordered.
    const matches = tests.map(test => test(row))
    if (matches.length && !(plan.matchAny ? matches.some(Boolean) : matches.every(Boolean))) continue
    matched++
    if (plan.deduplicate) {
      const signature = JSON.stringify(row)
      if (seen.has(signature)) continue
      seen.add(signature)
    }
    rows.push(row)
  }
  requireValue(rows.length > 0, "analysisEmpty")
  const summary = plan.summary
  if (!summary) orderBy(rows, plan.sort, width, locale)
  const result = summary ? summarize(header, rows, summary, locale, labels) : [header.slice(), ...rows.map(r => r.slice())]
  validate(result)
  const ignored = summary && summary.operation !== "count"
    ? rows.filter(row => blank(row[summary.value])).length : 0
  return { rows: result, input: source.length, kept: rows.length, duplicates: matched - rows.length, ignored }
}
