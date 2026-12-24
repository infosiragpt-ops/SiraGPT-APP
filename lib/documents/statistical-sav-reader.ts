import { simpleNumber } from "./formula"
import {
  checkChanges, DocumentProblem, MAX_BLOCKS, MAX_CHARS, requireValue,
  type Changes, type EditableCopy, type SavField, type TextBlock,
} from "./model"
import { calendarDay, calendarSeconds, SDATE10 } from "./statistical-dates"
import { statisticalSav } from "./statistical-sav"
import { readByteCases, readByteDictionary, systemMissing, writeByteCases } from "./statistical-sav-compressed"
import { statistics } from "./statistics"
import { columnName } from "./structured-text"

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

// A scale's F32.d is the maximum precision across its cases. A single column
// can contain both 15-digit integers and fractions with 14 decimal places.
// Show the shortest valid decimal with the exact stored value, including -0.
function display(field: SavField, number: number) {
  if (number === systemMissing) return ""
  if (field.isDate) return calendarDay(number)
  if (field.compressed) {
    // Do not accept values which require rounding or overflow the declared Fw.d.
    const size = number.toFixed(field.decimals).length + (Object.is(number, -0) ? 1 : 0)
    requireValue(size <= field.compressed.width, "savValue")
  }
  if (field.measure === "nominal") {
    requireValue(Number.isInteger(number) && number >= 1 && number <= field.labels.length)
    return field.labels[number - 1]
  }
  requireValue(Number.isFinite(number) && Math.abs(number) < 1e15)
  if (Object.is(number, -0)) return "-0"
  for (let precision = 0; precision <= field.decimals; precision++) {
    const text = number.toFixed(precision)
    if (simpleNumber(text) && Object.is(Number(text), number)) return text
  }
  throw new DocumentProblem("savValue")
}

function encode(field: SavField, text: string) {
  if (!text) return systemMissing
  if (field.isDate) return calendarSeconds(text)
  if (field.measure === "nominal") {
    const code = field.labels.indexOf(text)
    requireValue(code >= 0, "savValue")
    return code + 1
  }
  requireValue(simpleNumber(text) && (text.split(".")[1]?.length ?? 0) <= field.decimals, "savValue")
  return Number(text)
}

// Keep Studio's canonical uncompressed profile separate from the supported
// row-compressed dictionary. Only numeric variables and system missing values
// are representable in the editor and in the report.
async function dictionary(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const int = (start: number) => view.getInt32(start, true)
  const width = int(68), cases = int(80)
  requireValue(width >= 1 && width <= 64 && cases >= 1 && (cases + 1) * width <= MAX_BLOCKS)
  const compressed = int(72) === 1
  const limit = compressed ? bytes.length : bytes.length - cases * width * 8
  requireValue(limit > 176 && decoder.decode(bytes.subarray(0, 4)) === "$FL2" && int(64) === 2 &&
    (compressed || int(72) === 0) && int(76) === 0 && view.getFloat64(84, true) === 100)
  const date = decoder.decode(bytes.subarray(92, 109))
  requireValue(/^(?:0[1-9]|[12]\d|3[01]) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d\d(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(date))
  let at = 176
  function label(length: number, alignment: 4 | 8) {
    requireValue(length > 0 && length <= 120 && at + length <= limit)
    const value = decoder.decode(bytes.subarray(at, at + length))
    const padding = at + length
    at += alignment === 4 ? Math.ceil(length / 4) * 4 : Math.ceil((length + 1) / 8) * 8 - 1
    requireValue(at <= limit && bytes.subarray(padding, at).every(b => b === (alignment === 4 ? 0 : 32)))
    return value
  }
  let fields: SavField[] = []
  const shortNames: string[] = [], widths: number[] = []
  for (let column = 0; column < width; column++) {
    requireValue(at + 32 <= limit && int(at) === 2 && int(at + 4) === 0 && int(at + 12) === 0)
    const named = int(at + 8), format = int(at + 16), decimals = format & 255
    requireValue((named === 1 || compressed && named === 0) && decimals <= 14 && int(at + 20) === format)
    if (compressed) {
      const digits = (format >> 8) & 255
      requireValue((format >>> 16) === 5 && digits >= 1 && digits <= 32 && (!decimals || digits >= 2 + decimals))
      widths.push(digits)
      shortNames.push(decoder.decode(bytes.subarray(at + 24, at + 32)).replace(/ +$/, ""))
    } else requireValue(format === 0x050800 || format === 0x052000 + decimals || format === SDATE10)
    at += 32
    let title = ""
    if (named) {
      const length = int(at)
      at += 4
      title = label(length, 4)
    }
    fields.push({ title, decimals, ...(format === SDATE10 ? { isDate: true } : {}),
      measure: format === 0x050800 ? "nominal" : "scale", labels: [] })
  }
  let previous = 0
  while (at + 8 <= limit && int(at) === 3) {
    const size = int(at + 4)
    requireValue(size > 0 && size <= 500 && size <= cases)
    at += 8
    const labels: string[] = []
    for (let index = 0; index < size; index++) {
      requireValue(at + 9 <= limit && view.getFloat64(at, true) === index + 1)
      const length = bytes[at + 8]
      at += 9
      labels.push(label(length, 8))
    }
    requireValue(new Set(labels).size === size && at + 12 <= limit && int(at) === 4 && int(at + 4) === 1)
    const number = int(at + 8)
    requireValue(number > previous && number <= width && (compressed || fields[number - 1].measure === "nominal"))
    fields[number - 1] = { ...fields[number - 1], labels }
    previous = number
    at += 12
  }

  let end = limit
  if (compressed) {
    const profile = readByteDictionary(bytes, at, cases, fields, shortNames, widths)
    fields = profile.variables
    end = profile.offset
  }

  // Build an independent canonical dictionary using every label in *code*
  // order. Edits can change the first case or leave categories unused.
  // This also checks every name, code, format, extension and reserved byte.
  const sample = [fields.map(field => field.title)]
  for (let i = 0; i < cases; i++) {
    sample.push(fields.map(field => field.measure === "nominal"
      ? field.labels[i] ?? "" : i ? "" : field.isDate ? "2000-01-01" : (0).toFixed(field.decimals)))
  }
  const choices = new Map(fields.map((field, index) => [index, field.measure] as const))
  if (compressed) {
    // Apply Studio's same label, uniqueness, encoding and study limits.
    statistics(sample, choices)
  } else {
    const dates = new Set(fields.flatMap((field, i) => field.isDate ? [i] : []))
    const expected = new Uint8Array(await statisticalSav(sample, choices, dates).arrayBuffer())
    requireValue(expected.length === bytes.length)
    for (let i = 0; i < end; i++) {
      if (i < 92 || i >= 109) requireValue(bytes[i] === expected[i])
    }
  }
  for (const field of fields) {
    Object.freeze(field.labels)
    Object.freeze(field)
  }
  const values = compressed ? readByteCases(bytes, end, cases, width)
    : Float64Array.from({ length: cases * width }, (_, i) => view.getFloat64(end + 8 * i, true))
  return { fields: Object.freeze(fields), end, cases, width, compressed, values }
}

export async function openStudioSav(file: File): Promise<EditableCopy> {
  // 12,000 cells and 120-byte labels fit below 2 MB even if every value is distinct.
  requireValue(/\.sav$/i.test(file.name) && file.size > 176 && file.size <= 2_000_000, "savUnsupported")
  const bytes = new Uint8Array(await file.arrayBuffer())
  requireValue(bytes.length === file.size, "savUnsupported")
  try {
    const { fields, end, cases, width, compressed, values } = await dictionary(bytes)
    const blocks: TextBlock[] = []
    let length = 0
    for (let row = 0; row <= cases; row++) {
      fields.forEach((field, column) => {
        const index = (row - 1) * width + column
        const text = row ? display(field, values[index]) : field.title
        requireValue((length += text.length) <= MAX_CHARS)
        const block: TextBlock = {
          kind: "cell", text, location: columnName(column + 1) + (row + 1),
          cell: { sheet: "", row: row + 1, col: column + 1 },
        }
        if (!row || (field.measure === "nominal" && !field.labels.length)) block.protectedText = true
        else if (field.isDate) block.inputRule = { type: "text", allowBlank: true, max: 10 }
        else if (field.measure === "scale") {
          block.kind = "number"
          block.inputRule = { type: "number", allowBlank: true }
        } else {
          block.inputRule = { type: "text", choices: field.labels, allowBlank: true }
          block.choice = { kind: "menu", labels: field.labels, multiple: false, canClear: true, required: false }
        }
        blocks.push(block)
      })
    }
    // Saving and analyzing must interpret each pending edit identically.
    // Keep the original block indexes, including the fixed header row.
    function encodedEdits(changes: Changes) {
      const edits = new Map<number, number>()
      if (!changes.size) return edits
      checkChanges(blocks, changes)
      let total = length
      for (const [index, text] of changes) {
        requireValue(index >= width && !blocks[index].protectedText, "protected")
        const field = fields[index % width]
        const number = encode(field, text)
        total += display(field, number).length - blocks[index].text.length
        edits.set(index, number)
      }
      requireValue(total <= MAX_CHARS, "limit")
      return edits
    }
    return {
      format: "sav", sav: fields, blocks, skipped: 0,
      savStudy(changes) {
        const edits = encodedEdits(changes)
        // Assignments may have removed an entire category or reversed its
        // first occurrence. Read the stored code, never recode by label order.
        const variables = fields.map((field, i) => ({
          name: field.compressed?.name ?? "v" + (i + 1), label: field.title, measure: field.measure,
          decimals: field.decimals, categories: field.labels, ...(field.isDate ? { isDate: true } : {}),
        }))
        const rows = Array.from({ length: cases }, (_, row) => fields.map((field, col) => {
          const position = row * width + col
          const value = edits.get(width + position) ?? values[position]
          if (value === systemMissing) return "."
          return field.isDate || field.measure === "nominal" ? String(value) : display(field, value)
        }))
        return { variables, cases: rows }
      },
      async save(changes) {
        const edits = encodedEdits(changes)
        const result = values.slice()
        for (const [index, number] of edits) result[index - width] = number
        requireValue(result.some((value, i) => !Object.is(value, values[i])), "noContent")
        const out = compressed ? writeByteCases(bytes, end, result, width) : bytes.slice()
        const copy = new DataView(out.buffer)
        if (!compressed) for (const [index, number] of edits) copy.setFloat64(end + 8 * (index - width), number, true)
        // Only the selected case values may differ, even after repeated saves.
        requireValue(out.subarray(0, end).every((value, i) => bytes[i] === value), "verify")
        const checked = compressed ? readByteCases(out, end, cases, width) : null
        for (let n = 0; n < cases * width; n++) {
          const edit = changes.get(n + width)
          const expected = edit === undefined ? values[n] : encode(fields[n % width], edit)
          requireValue(Object.is(expected, checked ? checked[n] : copy.getFloat64(end + 8 * n, true)), "verify")
        }
        return new Blob([out], { type: "application/x-spss-sav" })
      },
    }
  } catch {
    throw new DocumentProblem("savUnsupported")
  }
}
