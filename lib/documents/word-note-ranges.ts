import { lastToken } from "./footnote-draft"
import { MAX_CHARS, requireValue, type WordFootnote } from "./model"
import { all, attribute, first, WORD } from "./xml-package"

type Pair = { start: Element; end: Element }
type Saved = Pair & { reference: Element; length: number }
export type NoteRanges = ReturnType<typeof readNoteRanges>

const prefix = "_SiraNote1_"
const signature = /^_SiraNote1_([1-9]\d{0,8})_(0|[1-9]\d{0,9})_([1-9]\d{0,6})$/
const key = (s: string) => s.normalize("NFKC").toUpperCase()
const isWord = (node: Element, tag: string) => node.namespaceURI === WORD && node.localName === tag

function bookmark(doc: XMLDocument, id: string, name?: string) {
  const node = doc.createElementNS(WORD, name ? "w:bookmarkStart" : "w:bookmarkEnd")
  node.setAttributeNS(WORD, "w:id", id)
  if (name) node.setAttributeNS(WORD, "w:name", name)
  return node
}

// Reject extra properties (e.g. table column bounds) even on a familiar name.
function bare(node: Element, attributes: number) {
  return !node.childNodes.length && Array.from(node.attributes)
    .filter(attr => attr.namespaceURI !== "http://www.w3.org/2000/xmlns/").length === attributes
}

// A real inline selection, with no field, other anchor or marker inside.
// Follow sibling runs only. Never reconstruct an interval by searching text.
function encloses(start: Element, end: Element, size: number) {
  let run = start.nextElementSibling
  let length = 0
  while (run && run !== end) {
    const text = run.lastElementChild
    if (!isWord(run, "r") || !text || !isWord(text, "t") || text.children.length ||
      !(run.children.length === 1 || (run.children.length === 2 && isWord(run.firstElementChild!, "rPr")))) return false
    length += text.textContent?.length ?? 0
    if (length > size) return false
    run = run.nextElementSibling
  }
  return run === end && length === size
}

/** Word itself stores just the end marker. Reserve IDs before opening any
 * managed table of contents. Names carry only IDs and a UTF-16 length. */
export function readNoteRanges(doc: XMLDocument) {
  const starts = all(doc, WORD, "bookmarkStart")
  const names = new Set<string>(), repeated = new Set<string>()
  const ids = new Map<number, number>()
  const ends = new Map<number, Element>()
  const markers = new WeakSet<Element>()
  const byNote = new Map<number, Saved>()
  for (const node of starts) {
    const name = key(attribute(node, WORD, "name"))
    if (names.has(name)) repeated.add(name)
    names.add(name)
  }
  for (const item of [...starts, ...all(doc, WORD, "bookmarkEnd")]) {
    const id = Number(attribute(item, WORD, "id"))
    ids.set(id, (ids.get(id) ?? 0) + 1)
    if (isWord(item, "bookmarkEnd")) ends.set(id, item)
  }
  for (const start of starts) {
    const name = attribute(start, WORD, "name")
    const match = signature.exec(name)
    if (!match || repeated.has(key(name)) || !bare(start, 2)) continue
    const [, id, owner, span] = match
    const p = start.parentElement, end = ends.get(Number(id))
    if (ids.get(Number(id)) !== 2 || !end || !bare(end, 1) || !p || !isWord(p, "p") ||
      !p.parentElement || !isWord(p.parentElement, "body") || p.parentElement.parentElement !== doc.documentElement ||
      end.parentElement !== p || attribute(start, WORD, "id") !== id || attribute(end, WORD, "id") !== id) continue
    const run = end.nextElementSibling
    const reference = run && first(run, WORD, "footnoteReference")
    if (!run || !isWord(run, "r") || !reference || reference.parentElement !== run ||
      attribute(reference, WORD, "id") !== owner || Number(span) > MAX_CHARS || !encloses(start, end, Number(span))) continue
    markers.add(start)
    markers.add(end)
    byNote.set(Number(owner), { start, end, reference, length: Number(span) })
  }
  let free = 1
  function create(note: number, length: number): Pair {
    while (free < 1_000_000_000) {
      const id = free++
      const name = prefix + id + "_" + note + "_" + length
      if (ids.has(id) || names.has(key(name))) continue
      return { start: bookmark(doc, String(id), name), end: bookmark(doc, String(id)) }
    }
    requireValue(false, "limit")
  }
  return { markers, byNote, create }
}

export function needsNoteRange(note: WordFootnote, value: string, ranges: NoteRanges) {
  return note.id !== undefined && ranges.byNote.has(note.id) || note.start !== lastToken(value, note.end)
}
