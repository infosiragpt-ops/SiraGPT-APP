import { DocumentProblem, requireValue } from "./model"

type Range = { start: number; end: number }
type Fields = Map<string, Range>
type RecordValue = Record<string, unknown>

/**
 * A small bounded JSON reader for surgical edits. JSON.parse alone discards
 * duplicate fields and rounds large numbers, e.g. IDs inside notebook results.
 * Keep the original ranges, including for opaque extension data. Never stringify
 * a parsed payload to export it. Only replacements come from the editor.
 */
export function readJsonFields(text: string) {
  const spans = new WeakMap<object, Range>()
  const fields = new WeakMap<object, Fields>()
  let at = 0, nodes = 0

  function space() {
    while (at < text.length && /[ \n\r\t]/.test(text[at])) at++
  }
  function string(): string {
    const start = at
    requireValue(text[at++] === '"', "invalidJson")
    while (at < text.length) {
      const ch = text[at++]
      if (ch === '"') return JSON.parse(text.slice(start, at))
      if (ch === "\\") at++
    }
    throw new DocumentProblem("invalidJson")
  }
  function read(depth: number): unknown {
    requireValue(depth <= 64 && ++nodes <= 200_000, "limit")
    space()
    const start = at, next = text[at]
    if (next === '"') return string()
    if (next === "{") {
      at++
      const map: Fields = new Map()
      const record: RecordValue = Object.create(null)
      space()
      if (text[at] !== "}") {
        while (true) {
          const name = string()
          requireValue(!map.has(name), "invalidJson")
          space()
          requireValue(text[at++] === ":", "invalidJson")
          space()
          const from = at
          record[name] = read(depth + 1)
          map.set(name, { start: from, end: at })
          space()
          if (text[at] !== ",") break
          at++
          space()
        }
      }
      requireValue(text[at++] === "}", "invalidJson")
      fields.set(record, map)
      spans.set(record, { start, end: at })
      return record
    }
    if (next === "[") {
      const array = []
      at++
      space()
      if (text[at] !== "]") {
        while (true) {
          array.push(read(depth + 1))
          space()
          if (text[at] !== ",") break
          at++
        }
      }
      requireValue(text[at++] === "]", "invalidJson")
      spans.set(array, { start, end: at })
      return array
    }
    // The native parser is the authority on escapes and scalar syntax.
    while (at < text.length && /[a-z0-9.+-]/i.test(text[at])) at++
    requireValue(start < at, "invalidJson")
    return JSON.parse(text.slice(start, at))
  }
  function slice(range: Range) {
    return text.slice(range.start, range.end)
  }
  function raw(record: object) {
    const range = spans.get(record)
    requireValue(range, "verify")
    return slice(range)
  }
  function fieldRange(record: object, name: string): Readonly<Range> {
    const range = fields.get(record)?.get(name)
    requireValue(range, "verify")
    return { ...range }
  }
  function replace(record: object, values: Record<string, string | null>) {
    const map = fields.get(record)
    requireValue(map, "verify")
    if (!Object.keys(values).some(key => map.has(key))) return raw(record)
    const pairs: string[] = []
    for (const [name, range] of map) {
      const value = Object.hasOwn(values, name) ? values[name] : slice(range)
      if (value !== null) pairs.push(JSON.stringify(name) + ": " + value)
    }
    return "{\n " + pairs.join(",\n ") + "\n}"
  }

  try {
    const value = read(0)
    space()
    requireValue(at === text.length, "invalidJson")
    return { value, raw, replace, fieldRange }
  } catch (error) {
    if (error instanceof DocumentProblem) throw error
    throw new DocumentProblem("invalidJson")
  }
}
