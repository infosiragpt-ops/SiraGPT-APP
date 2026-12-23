import { checkText, MAX_BLOCKS, requireValue, type SavField } from "./model"

export const systemMissing = -Number.MAX_VALUE
const lowest = -1.7976931348623155e308
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
const encoder = new TextEncoder()
const identifier = /^\p{L}[\p{L}0-9_]*$/u

/** Numeric, row-compressed $FL2. The producer string is not proof of the
 * layout. Verify the complete dictionary, including the exact extensions
 * that describe byte order, display formats, names and case count. */
export function readByteDictionary(bytes: Uint8Array, offset: number, cases: number,
  fields: readonly SavField[], shortNames: string[], widths: number[]) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  function int() {
    const n = view.getInt32(offset, true)
    offset += 4
    return n
  }
  function expect(...values: number[]) {
    for (const expected of values) requireValue(int() === expected)
  }
  const product = decoder.decode(bytes.subarray(4, 64))
  const title = decoder.decode(bytes.subarray(109, 173))
  checkText(title, 64)
  requireValue(/^@\(#\) SPSS DATA FILE [ -~]+$/.test(product) &&
    !/[\t\n\r\u007f-\u009f\u2028-\u202e\u2066-\u2069\ufeff]/u.test(title) &&
    bytes.subarray(173, 176).every(b => b === 0))

  expect(7, 3, 4, 8, 20, 0, 0, -1, 1, 1, 2, 65001)
  expect(7, 4, 8, 3)
  for (const marker of [systemMissing, Number.MAX_VALUE, lowest]) {
    requireValue(view.getFloat64(offset, true) === marker)
    offset += 8
  }
  expect(7, 11, 4, fields.length * 3)
  const measures = fields.map<SavField["measure"]>((field, i) => {
    const measure = int(), width = int(), alignment = int()
    requireValue(width >= 1 && width <= 255 && alignment === 1)
    // Unknown, ordinal and incomplete nominal dictionaries have no
    // faithful representation in Studio's analysis tools.
    requireValue(measure === (field.labels.length ? 1 : 3))
    if (measure === 1) requireValue(field.labels.length.toFixed(field.decimals).length <= widths[i])
    return measure === 1 ? "nominal" : "scale"
  })
  expect(7, 13, 1)
  const size = int()
  requireValue(size > 0 && size <= 74 * fields.length && offset + size <= bytes.length)
  const aliases = decoder.decode(bytes.subarray(offset, offset + size)).split("\t")
  requireValue(aliases.length === fields.length)
  offset += size
  expect(7, 16, 8, 2, 1, 0, cases, 0, 999, 0)

  const seen = new Set<string>()
  const keys = new Set<string>()
  const variables = fields.map((field, i) => {
    const [short, name, ...extra] = aliases[i].split("=")
    requireValue(!extra.length && short === shortNames[i] && identifier.test(short) && name &&
      identifier.test(name) && encoder.encode(name).length <= 64)
    const key = name.normalize("NFC").toUpperCase()
    requireValue(!seen.has(key) && !keys.has(short.toUpperCase()))
    seen.add(key)
    keys.add(short.toUpperCase())
    const compressed = Object.freeze({ name, width: widths[i] })
    return { ...field, title: field.title || name, measure: measures[i], compressed }
  })
  return { variables, offset }
}

function checkSize(bytes: Uint8Array, offset: number, cases: number, width: number) {
  requireValue(Number.isInteger(offset) && offset >= 176 && offset < bytes.length && bytes.length <= 2_000_000 &&
    Number.isInteger(width) && width >= 1 && width <= 64 && Number.isInteger(cases) && cases > 0 &&
    (cases + 1) * width <= MAX_BLOCKS)
}

// ReadStat's row compressor begins each case on an eight-code boundary.
// A full final group is followed by a padding group. Only the final case
// carries 252. Literal doubles immediately follow their own control group.
export function readByteCases(bytes: Uint8Array, offset: number, cases: number, width: number) {
  checkSize(bytes, offset, cases, width)
  const input = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const values = new Float64Array(cases * width)
  for (let row = 0; row < cases; row++) {
    for (let base = 0; base <= width; base += 8) {
      const group = offset
      offset += 8
      requireValue(offset <= bytes.length)
      for (let i = 0; i < 8; i++) {
        const column = base + i, code = bytes[group + i]
        if (column >= width) {
          requireValue(code === (row === cases - 1 && column === width ? 252 : 0))
          continue
        }
        const index = row * width + column
        if (code === 253) {
          const number = input.getFloat64(offset, true)
          requireValue(Number.isFinite(number) && number !== systemMissing)
          values[index] = number
          offset += 8
        } else if (code === 255) values[index] = systemMissing
        else {
          requireValue(code > 0 && code <= 251)
          values[index] = code - 100
        }
      }
    }
  }
  requireValue(offset === bytes.length)
  return values
}

export function writeByteCases(source: Uint8Array, start: number, values: Float64Array, width: number) {
  const cases = values.length / width
  checkSize(source, start, cases, width)
  // At most one literal per value, plus one control block for every
  // eight columns and the partial or padding block for each case.
  const controls = (Math.floor(width / 8) + 1) * cases * 8
  const bytes = new Uint8Array(start + controls + values.length * 8)
  bytes.set(source.subarray(0, start))
  const view = new DataView(bytes.buffer)
  let offset = start
  for (let row = 0; row < cases; row++) {
    for (let base = 0; base <= width; base += 8) {
      const group = offset
      offset += 8
      for (let i = 0; i < 8; i++) {
        const column = base + i
        if (column >= width) {
          if (row === cases - 1) bytes[group + i] = 252
          break
        }
        const number = values[row * width + column]
        requireValue(Number.isFinite(number))
        if (number === systemMissing) bytes[group + i] = 255
        else if (Number.isInteger(number) && number >= -99 && number <= 151 && !Object.is(number, -0)) {
          bytes[group + i] = number + 100
        } else {
          bytes[group + i] = 253
          view.setFloat64(offset, number, true)
          offset += 8
        }
      }
    }
  }
  requireValue(offset <= 2_000_000, "limit")
  return bytes.slice(0, offset)
}
