import { readJsonFields } from "./json-fields"
import {
  checkChanges, checkText, MAX_BLOCKS, MAX_CHARS, MAX_SOURCE_BYTES, mime, requireValue,
  type EditableCopy, type TextBlock,
} from "./model"
import { decodeText } from "./structured-text"

type Row = Record<string, unknown>
type Reader = ReturnType<typeof readJsonFields>
type Target = { start: number; end: number; quoted: boolean }
type Family = "adf" | "jira" | "comment" | "confluence"
type Section = "body" | "description" | "environment" | "summary" | "title"
type Role = "heading" | "paragraph" | "codeBlock" | "quote" | "list" | "table" | "panel" | "task"
const marks = ["strong", "em", "strike", "underline", "code", "link"] as const
type Mark = typeof marks[number] | "other"
type Fragment = number | "mention" | "break" | "locked"
type Item = Readonly<{
  section: Section
  role: Role
  marks: readonly Mark[]
  line: readonly Fragment[]
}>
export type AtlasIndex = Readonly<{ family: Family; parts: readonly Item[] }>

function object(value: unknown): value is Row {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function valid(ok: unknown): asserts ok {
  requireValue(ok, "invalidAdf")
}

function adf(value: unknown): value is Row {
  return object(value) && value.type === "doc" && "version" in value && "content" in value
}

function encoded(value: unknown): value is Row & { representation: "atlas_doc_format"; value: unknown } {
  return object(value) && value.representation === "atlas_doc_format" && "value" in value
}

/** Accept one body, not a result list or an arbitrary object with a text key. */
function identify(value: Row): Family | null {
  const choices: Family[] = []
  if (adf(value)) choices.push("adf")
  if (object(value.fields) && (adf(value.fields.description) || adf(value.fields.environment))) choices.push("jira")
  if (adf(value.body)) choices.push("comment")
  if (encoded(value) || (object(value.body) && (encoded(value.body) || encoded(value.body.atlas_doc_format)))) choices.push("confluence")
  valid(choices.length <= 1)
  return choices[0] ?? null
}

/** Confluence can wrap the entire body in a JSON string. Translate each
 * inner UTF-16 boundary to the corresponding offset in the original file.
 * Escaped slashes, indentation, wide IDs and opaque siblings stay intact. */
function boundaries(source: string, reader: Reader, record: Row, text: string) {
  const { start, end } = reader.fieldRange(record, "value")
  const positions = new Uint32Array(text.length + 1)
  let at = start + 1
  for (let i = 0; i < text.length; i++) {
    positions[i] = at
    at += source[at] !== "\\" ? 1 : source[at + 1] === "u" ? 6 : 2
  }
  positions[text.length] = at
  valid(at === end - 1)
  return positions
}

function markNames(record: Row): Mark[] {
  if (record.marks === undefined) return []
  valid(Array.isArray(record.marks))
  return [...new Set<Mark>(record.marks.map(mark => {
    valid(object(mark) && typeof mark.type === "string")
    return marks.find(type => type === mark.type) ?? "other"
  }))]
}

const containers = new Map<string, Role | null>([
  ["doc", null], ["panel", "panel"], ["blockquote", "quote"], ["bulletList", "list"], ["orderedList", "list"],
  ["listItem", "list"], ["taskList", "task"], ["table", "table"], ["tableRow", "table"], ["tableCell", "table"],
  ["tableHeader", "table"], ["decisionList", "list"], ["layoutSection", null], ["layoutColumn", null],
  ["expand", null], ["nestedExpand", null],
])
const lines = new Set(["paragraph", "heading", "codeBlock", "taskItem", "decisionItem"])

function validateText(text: string, item: Pick<Item, "section" | "role">) {
  checkText(text)
  requireValue(text.length && !text.includes("\r") && (item.role === "codeBlock" || !text.includes("\n")), "adfText")
  if (item.section === "summary" || item.section === "title") {
    requireValue(text.trim() && text.length <= 255, "adfText")
  }
}

/** Each native text node remains independently addressable. Never pass
 * attributes, mentions, cards, URLs, extensions or media to the text editor. */
function scan(source: string) {
  let record: unknown
  try { record = JSON.parse(source) } catch { return null }
  if (!object(record)) return null
  const family = identify(record)
  if (!family) return null
  const reader = readJsonFields(source)
  const root = reader.value
  valid(object(root) && identify(root) === family)
  const blocks: TextBlock[] = [], spans: Target[] = [], parts: Item[] = []
  let skipped = 0

  function add(owner: Row, field: string, path: string, section: Section, role: Role,
    line: Fragment[], input = reader, map?: Uint32Array) {
    const value = owner[field]
    valid(typeof value === "string")
    validateText(value, { section, role })
    requireValue(blocks.length < MAX_BLOCKS, "limit")
    const { start, end } = input.fieldRange(owner, field)
    const range = map ? { start: map[start], end: map[end], quoted: true } : { start, end, quoted: false }
    valid(range.start < range.end && range.end <= source.length)
    spans.push(range)
    parts.push({ section, role, line, marks: field === "text" ? markNames(owner) : [] })
    line.push(blocks.length)
    blocks.push({ kind: "text", text: value, location: section + "/" + path })
  }

  function visitDocument(value: unknown, section: Section, input = reader, map?: Uint32Array) {
    valid(adf(value) && value.version === 1 && Array.isArray(value.content))
    function visit(node: Row, path: string, context: Role = "paragraph") {
      const kind = node.type
      valid(typeof kind === "string")
      if (lines.has(kind)) {
        const role = kind === "codeBlock" || kind === "heading" ? kind : context
        const line: Fragment[] = []
        if (node.content === undefined) { skipped++; return }
        valid(Array.isArray(node.content))
        node.content.forEach((entry, i) => {
          valid(object(entry) && typeof entry.type === "string")
          if (entry.type === "text") {
            valid(entry.content === undefined)
            add(entry, "text", path + "." + (i + 1), section, role, line, input, map)
          } else {
            skipped++
            line.push(entry.type === "mention" ? "mention" : entry.type === "hardBreak" ? "break" : "locked")
          }
        })
        return
      }
      if (!containers.has(kind)) { skipped++; return }
      valid(Array.isArray(node.content))
      node.content.forEach((entry, i) => {
        valid(object(entry) && entry.type !== "doc" && entry.type !== "text")
        visit(entry, path ? path + "." + (i + 1) : String(i + 1), containers.get(kind) ?? context)
      })
    }
    visit(value, "")
  }

  if (family === "adf") visitDocument(root, "body")
  else if (family === "jira") {
    const fields = root.fields
    valid(object(fields))
    if (fields.summary != null) add(fields, "summary", "1", "summary", "heading", [])
    for (const section of ["description", "environment"] as const) {
      if (adf(fields[section])) visitDocument(fields[section], section)
      else if (fields[section] != null) skipped++
    }
  } else if (family === "comment") visitDocument(root.body, "body")
  else {
    const body = object(root.body) ? root.body : null
    const bodies = [root, body, body?.atlas_doc_format].filter(encoded)
    valid(bodies.length === 1)
    const wrapper = bodies[0]
    if ((root.type === "page" || root.type === "blogpost") && root.title != null) add(root, "title", "1", "title", "heading", [])
    if (typeof wrapper.value === "string") {
      const inner = readJsonFields(wrapper.value)
      visitDocument(inner.value, "body", inner, boundaries(source, reader, wrapper, wrapper.value))
    } else visitDocument(wrapper.value, "body")
  }
  requireValue(blocks.length, "invalidAdf")
  return { blocks, spans, skipped, atlas: { family, parts } }
}

function patch(source: string, replacements: (Target & { value: string })[]) {
  let at = 0
  const segments: string[] = []
  let length = source.length
  for (const { value, start, end, quoted } of replacements.sort((a, b) => a.start - b.start)) {
    requireValue(start >= at && end > start && end <= source.length, "verify")
    const literal = JSON.stringify(value)
    const encoded = quoted ? JSON.stringify(literal).slice(1, -1) : literal
    length += encoded.length - (end - start)
    segments.push(source.slice(at, start), encoded)
    at = end
  }
  requireValue(length <= MAX_CHARS, "limit")
  return segments.join("") + source.slice(at)
}

/** Keep plain JSON in the existing source editor. A detected ADF document
 * must round trip through the same index and keep all untouched bytes. */
export function editAtlassian(bytes: ArrayBuffer): EditableCopy | null {
  const text = decodeText(bytes)
  const bom = text[0] === "\uFEFF" ? text[0] : ""
  const source = text.slice(bom.length)
  const scanned = scan(source)
  if (!scanned) return null
  const { blocks, spans, atlas, skipped } = scanned
  return {
    format: "json", blocks, atlas, skipped,
    async save(input) {
      const changes = new Map(input)
      checkChanges(blocks, changes)
      const edits: (Target & { value: string })[] = []
      for (const [index, value] of changes) {
        validateText(value, atlas.parts[index])
        if (value !== blocks[index].text) edits.push({ ...spans[index], value })
      }
      const updated = patch(source, edits)
      checkText(bom + updated)
      const checked = scan(updated)
      requireValue(checked && checked.atlas.family === atlas.family && checked.skipped === skipped &&
        checked.blocks.length === blocks.length && checked.blocks.every((block, i) =>
          block.location === blocks[i].location && block.text === (changes.get(i) ?? blocks[i].text)), "verify")
      const file = new Blob([bom, updated], { type: mime("json") })
      requireValue(file.size <= MAX_SOURCE_BYTES, "limit")
      return file
    },
  }
}
