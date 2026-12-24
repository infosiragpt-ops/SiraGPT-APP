import { checkText, MAX_BLOCKS, requireValue } from "./model"
import { calendarSeconds } from "./statistical-dates"
import { simpleNumber } from "./formula"

export type Measure = "scale" | "nominal"
export type Variable = {
  name: string
  label: string
  numeric: boolean
  isDate?: boolean
  measure: Measure
  missing: number
  decimals: number
  categories: string[]
}

const encoder = new TextEncoder()

// A value label occupies one quoted token on one physical syntax line.
// User input never supplies an SPSS command, variable name or data row.
function label(value: string) {
  checkText(value, 120)
  requireValue(value.trim() && value.trim() === value && encoder.encode(value).length <= 120 &&
    !/[\t\n\r\u007f-\u009f\u2028-\u202e\u2066-\u2069\ufeff]/u.test(value), "transferLabels")
  return "'" + value.replace(/'/g, "''") + "'"
}

/** Derive a small dictionary from a rectangle with headers. Non-numeric
 * values are coded by exact first appearance. The mapping is part of the
 * downloadable syntax. Empty cells are system missing, never category zero. */
export function statistics([header, ...data]: string[][], choices: ReadonlyMap<number, Measure> = new Map(),
  dateColumns: ReadonlySet<number> = new Set()) {
  requireValue(header && data.length && header.length && data.every(row => row.length === header.length), "invalidTable")
  requireValue(header.length <= 64 && header.length * (data.length + 1) <= MAX_BLOCKS, "limit")
  requireValue(new Set(header.map(value => value.normalize("NFC").toUpperCase())).size === header.length, "transferLabels")
  for (const column of dateColumns) {
    requireValue(Number.isInteger(column) && column >= 0 && column < header.length && choices.get(column) !== "nominal", "invalidValue")
  }
  const cases = data.map(() => [] as string[])
  const variables: Variable[] = header.map((heading, i) => {
    label(heading)
    const name = "v" + (i + 1)
    const values = data.map(row => row[i])
    const present = values.filter(value => value !== "")
    const isDate = dateColumns.has(i)
    const numeric = !isDate && present.length > 0 && present.every(simpleNumber)
    const measure = isDate ? "scale" : choices.get(i) ?? (numeric ? "scale" : "nominal")
    requireValue(measure === "nominal" || (measure === "scale" && (isDate || numeric)), "invalidValue")
    const categories = new Map<string, number>()
    let decimals = 0
    values.forEach((value, row) => {
      if (value === "") cases[row].push(".")
      else if (isDate) cases[row].push(String(calendarSeconds(value)))
      else if (measure === "scale") {
        decimals = Math.max(decimals, value.split(".")[1]?.length || 0)
        cases[row].push(value)
      } else {
        label(value)
        if (!categories.has(value)) categories.set(value, categories.size + 1)
        requireValue(categories.size <= 500, "transferCodes")
        cases[row].push(String(categories.get(value)))
      }
    })
    return { name, label: heading, numeric, measure, ...(isDate ? { isDate } : {}), missing: values.length - present.length,
      decimals, categories: Array.from(categories.keys()) }
  })
  const lines = [
    "PRESERVE.", "SET DECIMAL=DOT.", "DATA LIST FREE /",
    ...variables.map(({ name }, i) => "  " + name + " (F40.0)" + (i + 1 === variables.length ? "." : "")),
    "BEGIN DATA",
    ...cases.map(row => row.join(" ")),
    "END DATA.",
  ]
  for (const variable of variables) {
    const { name, measure, decimals, categories } = variable
    lines.push("VARIABLE LABELS " + name + " " + label(variable.label) + ".")
    if (categories.length) {
      lines.push("VALUE LABELS " + name)
      categories.forEach((item, i) => lines.push("  " + (i + 1) + " " + label(item) + (i + 1 === categories.length ? "." : "")))
    }
    const format = variable.isDate ? "SDATE10" : measure === "scale" ? "F32." + decimals : "F8.0"
    lines.push("FORMATS " + name + " (" + format + ").")
    lines.push("VARIABLE LEVEL " + name + " (" + measure.toUpperCase() + ").")
  }
  lines.push("EXECUTE.", "RESTORE.", "")
  const text = lines.join("\n")
  checkText(text)
  return { variables, cases, text }
}
