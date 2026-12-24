import { calendarDay, DAY_SECONDS } from "./statistical-dates"
import { requireValue } from "./model"
import type { Variable } from "./statistics"

// The calculator needs only encoded values and their original dictionary.
// A native SAV has no generated syntax and must never infer new codes.
export type Dictionary = {
  variables: readonly (Pick<Variable, "name" | "label" | "measure" | "decimals" | "isDate"> & {
    categories: readonly string[]
  })[]
  cases: string[][]
}
export type StudyChoice = { first: number; second?: number }
export type Study = ReturnType<typeof study>

const zero = BigInt(0)
const scale = (decimals: number) => BigInt(10) ** BigInt(decimals)
const ratio = (numerator: bigint, denominator: bigint) => Number(numerator) / Number(denominator)

// All input decimals have already passed simpleNumber. Compute differences
// in integer units so 999999999999991 and 999999999999992 stay distinct even
// in n*sum(x²) - sum(x)². Convert only the final ratios and square roots.
function series(rows: string[][], column: number, decimals: number) {
  const unit = scale(decimals)
  const values = rows.map(row => {
    const [whole, fraction = ""] = row[column].split(".")
    return BigInt(whole + fraction.padEnd(decimals, "0"))
  })
  let sum = zero, squares = zero
  for (const value of values) {
    sum += value
    squares += value * value
  }
  const n = BigInt(values.length)
  return { unit, values, sum, n, centered: n * squares - sum * sum }
}

type Series = ReturnType<typeof series>

function describe({ n, values, sum, unit, centered }: Series) {
  const count = values.length
  const sorted = [...values].sort((a, b) => a < b ? -1 : a > b ? 1 : 0)
  const mid = Math.floor(count / 2)
  const median = count % 2 ? ratio(sorted[mid], unit) : ratio(sorted[mid - 1] + sorted[mid], BigInt(2) * unit)
  return {
    count, median, min: ratio(sorted[0], unit), max: ratio(sorted[count - 1], unit),
    mean: ratio(sum, n * unit),
    sd: count < 2 ? null : Math.sqrt(ratio(centered, n * (n - BigInt(1)) * unit * unit)),
  }
}

// Least squares with an intercept. A constant response can still have a
// horizontal line. Pearson r requires variation on both axes.
function linear(x: Series, y: Series) {
  let products = zero
  for (let i = 0; i < x.values.length; i++) products += x.values[i] * y.values[i]
  const xy = x.n * products - x.sum * y.sum
  const xx = x.centered, yy = y.centered
  const estimable = xx > zero && yy > zero
  const r2 = estimable ? Math.min(1, ratio(xy * xy, xx * yy)) : null
  return {
    x: describe(x), y: describe(y),
    r: r2 === null ? null : (xy < zero ? -1 : 1) * Math.sqrt(r2),
    r2,
    slope: xx === zero ? null : ratio(xy * x.unit, xx * y.unit),
    intercept: xx === zero ? null : ratio(y.sum * xx - x.sum * xy, x.n * xx * y.unit),
  }
}

function categories(data: Dictionary, rows: string[][], column: number) {
  const codes = data.variables[column].categories
  const buckets: string[][][] = codes.map(() => [])
  for (const row of rows) buckets[Number(row[column]) - 1].push(row)
  return buckets.map((members, index) => ({
    category: codes[index], code: String(index + 1), members,
  })).filter(bucket => bucket.members.length)
}

// A long table keeps the same column positions for sparse and dense data.
// Omit unused levels from both margins. Keep zero cells within the margins.
function cross(data: Dictionary, rows: string[][], first: number, second: number) {
  const a = categories(data, rows, first), b = categories(data, rows, second)
  requireValue(a.length * b.length <= 1000, "studySize")
  const df = (a.length - 1) * (b.length - 1)
  let sum = 0, smallExpected = 0
  const cells = a.flatMap(row => {
    const counts = new Map<string, number>()
    for (const values of row.members) counts.set(values[second], (counts.get(values[second]) ?? 0) + 1)
    const rowTotal = row.members.length
    return b.map(column => {
      const count = counts.get(column.code) ?? 0
      const columnTotal = column.members.length
      const expected = rowTotal * columnTotal / rows.length
      if (expected < 5) smallExpected++
      sum += (count - expected) ** 2 / expected
      return { row: row.category, column: column.category, count, expected,
        rowPercent: 100 * count / rowTotal, columnPercent: 100 * count / columnTotal, rowTotal, columnTotal }
    })
  })
  const cramer = df ? Math.min(1, Math.sqrt(sum / (rows.length * Math.min(a.length - 1, b.length - 1)))) : null
  return { cells, chi2: df ? sum : null, df, cramer, smallExpected }
}

// Command templates use only validated column indexes and fixed literals.
// Syntax in a label can never become part of a procedure or variable name.
export function study(data: Dictionary, { first, second }: StudyChoice) {
  const columns = second === undefined ? [first] : [first, second]
  requireValue(first !== second && columns.every(i => Number.isInteger(i) &&
    i >= 0 && i < data.variables.length), "analysisColumn")
  const calendar = columns.some(i => data.variables[i].isDate)
  requireValue(!calendar || columns.every(i => data.variables[i].isDate), "datePair")
  const rows = data.cases.filter(row => columns.every(i => row[i] !== "."))
  const info = { columns, valid: rows.length, omitted: data.cases.length - rows.length }
  if (!rows.length) return { ...info, mode: "empty" as const, commands: "" }

  const axis = (i: number, sample = rows) => series(sample, i, data.variables[i].decimals)
  const x = "v" + (first + 1)
  if (calendar) {
    if (second === undefined) {
      const seconds = rows.map(row => Number(row[first]))
      const low = Math.min(...seconds), high = Math.max(...seconds)
      return {
        ...info, mode: "calendar" as const, firstDay: calendarDay(low), lastDay: calendarDay(high),
        days: (high - low) / DAY_SECONDS,
        commands: "FREQUENCIES VARIABLES=" + x + "\n /FORMAT=NOTABLE\n /STATISTICS=MINIMUM MAXIMUM.\n",
      }
    }
    const gaps = rows.map(row => [String((Number(row[second]) - Number(row[first])) / DAY_SECONDS)])
    return {
      ...info, mode: "interval" as const, sample: describe(series(gaps, 0, 0)),
      // Use a temporary variable to avoid changing the source dictionary.
      commands: "TEMPORARY.\nCOMPUTE sira_days = (v" + (second + 1) + " - " + x + ") / 86400.\n" +
        "FREQUENCIES VARIABLES=sira_days\n /FORMAT=NOTABLE\n /STATISTICS=MEAN MEDIAN STDDEV MINIMUM MAXIMUM.\n",
    }
  }
  const nominal = data.variables[first].measure === "nominal"
  if (second === undefined) {
    if (nominal) return {
      ...info, mode: "frequencies" as const,
      frequencies: categories(data, rows, first).map(({ category, members }) => ({
        category, count: members.length, percent: 100 * members.length / rows.length,
      })),
      commands: "FREQUENCIES VARIABLES=" + x + ".\n",
    }
    return {
      ...info, mode: "scale" as const, sample: describe(axis(first)),
      commands: "FREQUENCIES VARIABLES=" + x + "\n /FORMAT=NOTABLE\n /STATISTICS=MEAN MEDIAN STDDEV MINIMUM MAXIMUM.\n",
    }
  }

  const y = "v" + (second + 1)
  const otherNominal = data.variables[second].measure === "nominal"
  if (nominal && otherNominal) {
    const table = cross(data, rows, first, second)
    return {
      ...info, ...table, mode: "cross" as const,
      commands: "CROSSTABS\n /TABLES=" + x + " BY " + y + "\n" +
        (table.df ? " /STATISTICS=CHISQ PHI\n" : "") + " /CELLS=COUNT EXPECTED ROW COLUMN.\n",
    }
  }
  if (nominal || otherNominal) {
    const group = nominal ? first : second, numeric = nominal ? second : first
    return {
      ...info, mode: "groups" as const, group, numeric,
      groups: categories(data, rows, group).map(({ category, members }) =>
        ({ category, ...describe(axis(numeric, members)) })),
      commands: "MEANS TABLES=" + (nominal ? y : x) + " BY " + (nominal ? x : y) +
        "\n /CELLS=COUNT MEAN STDDEV MEDIAN MIN MAX.\n",
    }
  }
  const fit = linear(axis(first), axis(second))
  return {
    ...info, ...fit, mode: "linear" as const,
    // Ensure both procedures operate on the same complete pairs. Suppress
    // a regression with no residual degrees of freedom or a constant axis.
    commands: fit.r === null
      ? "DESCRIPTIVES VARIABLES=" + x + " " + y + "\n /MISSING=LISTWISE\n /STATISTICS=MEAN STDDEV MIN MAX.\n"
      : "CORRELATIONS\n /VARIABLES=" + x + " " + y + "\n /MISSING=PAIRWISE.\n" +
      (rows.length > 2
        ? "REGRESSION\n /MISSING LISTWISE\n /DEPENDENT " + y + "\n /METHOD=ENTER " + x + ".\n"
        : ""),
  }
}

// Normalize in the same fixed-point units as the fit. Avoid subtracting
// a large rounded intercept and slope to draw a small change on screen.
export function scatter(data: Dictionary, fit: Extract<Study, { mode: "linear" }>) {
  if (fit.r === null) return null
  const [a, b] = fit.columns
  const cases = data.cases.map((row, index) => ({ index: index + 1, row }))
    .filter(({ row }) => row[a] !== "." && row[b] !== ".")
  const rows = cases.map(c => c.row)
  function normalized(column: number) {
    const { values } = series(rows, column, data.variables[column].decimals)
    const min = values.reduce((lo, value) => value < lo ? value : lo)
    const max = values.reduce((hi, value) => value > hi ? value : hi)
    return values.map(value => ratio(value - min, max - min))
  }
  const x = normalized(a), y = normalized(b)
  const average = (v: number[]) => v.reduce((total, value) => total + value, 0) / v.length
  const mx = average(x), my = average(y)
  const xx = x.reduce((sum, value) => sum + (value - mx) ** 2, 0)
  const xy = x.reduce((sum, value, i) => sum + (value - mx) * (y[i] - my), 0)
  return {
    start: my - mx * xy / xx,
    end: my + (1 - mx) * xy / xx,
    points: cases.map(({ index, row }, i) => ({ index, x: x[i], y: y[i], first: row[a], second: row[b] })),
  }
}
