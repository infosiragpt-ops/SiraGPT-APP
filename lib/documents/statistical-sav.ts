import { MAX_SOURCE_BYTES, requireValue } from "./model"
import { SDATE10 } from "./statistical-dates"
import { statistics, type Measure, type Variable } from "./statistics"

const encoder = new TextEncoder()
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const systemMissing = -Number.MAX_VALUE
// SPSS reserves the smallest finite double for SYSMIS, then LOWEST.
const lowest = -1.7976931348623155e308

const padded = (length: number, alignment: number) => Math.ceil(length / alignment) * alignment
const width = (variable: Variable) => variable.isDate ? 10 : variable.measure === "scale" ? 32 : 8

/** GNU PSPP Developer's Guide, System File Format. Only the numeric,
 * uncompressed little-endian subset used by the reviewed .sps dictionary.
 * The same validation fixes names, bounds, numeric precision and code order. */
export function statisticalSav(rows: string[][], choices: ReadonlyMap<number, Measure> = new Map(),
  dateColumns?: ReadonlySet<number>) {
  const { variables, cases } = statistics(rows, choices, dateColumns)
  const count = variables.length
  const labels = variables.map(variable => ({
    title: encoder.encode(variable.label),
    values: variable.categories.map(value => encoder.encode(value)),
  }))
  const aliases = encoder.encode(variables.map(v => v.name.toUpperCase() + "=" + v.name).join("\t"))

  // Header, dictionary, five type-7 extension records, terminator and cases.
  const extensions = 48 + 40 + (16 + count * 12) + (16 + aliases.length) + 32
  let size = 176 + extensions + 8 + cases.length * count * 8
  for (const { title, values } of labels) {
    size += 36 + padded(title.length, 4)
    if (values.length) size += 20 + values.reduce((sum, value) => sum + 8 + padded(value.length + 1, 8), 0)
  }
  requireValue(size <= MAX_SOURCE_BYTES, "limit")
  const bytes = new Uint8Array(size)
  const data = new DataView(bytes.buffer)
  let offset = 0
  function integers(...values: number[]) {
    for (const value of values) {
      data.setInt32(offset, value, true)
      offset += 4
    }
  }
  function double(value: number) {
    requireValue(Number.isFinite(value), "invalidValue")
    data.setFloat64(offset, value, true)
    offset += 8
  }
  function field(value: Uint8Array, length: number, fill = 32) {
    requireValue(value.length <= length, "verify")
    bytes.fill(fill, offset, offset + length)
    bytes.set(value, offset)
    offset += length
  }
  const ascii = (value: string, length: number) => field(encoder.encode(value), length)

  const now = new Date()
  const iso = now.toISOString()
  ascii("$FL2", 4)
  ascii("@(#) SPSS DATA FILE - SiraGPT", 60)
  integers(2, count, 0, 0, cases.length)
  double(100)
  ascii(iso.slice(8, 10) + " " + months[now.getUTCMonth()] + " " + iso.slice(2, 4), 9)
  ascii(iso.slice(11, 19), 8)
  ascii("", 64)
  offset += 3

  variables.forEach((variable, column) => {
    // Record 2, numeric F or SDATE print/write format and UTF-8 label.
    const format = variable.isDate ? SDATE10 : (5 << 16) | (width(variable) << 8) | variable.decimals
    integers(2, 0, 1, 0, format, format)
    ascii(variable.name.toUpperCase(), 8)
    const { title } = labels[column]
    integers(title.length)
    field(title, padded(title.length, 4), 0)
  })
  labels.forEach(({ values }, column) => {
    if (!values.length) return
    // Record 3 codes are doubles, each label includes a one-byte byte count.
    // Record 4 binds the preceding codebook to a one-based variable index.
    integers(3, values.length)
    values.forEach((value, index) => {
      double(index + 1)
      bytes[offset++] = value.length
      field(value, padded(value.length + 1, 8) - 1)
    })
    integers(4, 1, column + 1)
  })

  integers(7, 3, 4, 8, 20, 0, 0, -1, 1, 1, 2, 65001) // IEEE, little-endian, UTF-8
  integers(7, 4, 8, 3)
  double(systemMissing)
  double(Number.MAX_VALUE)
  double(lowest)
  integers(7, 11, 4, count * 3)
  for (const variable of variables) integers(variable.measure === "scale" ? 3 : 1, width(variable), 1)
  integers(7, 13, 1, aliases.length)
  field(aliases, aliases.length)
  integers(7, 16, 8, 2, 1, 0, cases.length, 0) // 64-bit count, bounded by statistics()
  integers(999, 0)

  for (const row of cases) {
    for (const token of row) double(token === "." ? systemMissing : Number(token))
  }
  requireValue(offset === size, "verify")
  return new Blob([bytes], { type: "application/x-spss-sav" })
}
