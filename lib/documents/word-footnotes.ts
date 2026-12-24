import { requireValue, type TextBlock, type WordFootnote } from "./model"
import { all, attribute, first, REL, RID, WORD, setRuns, type PackageData } from "./xml-package"
import { checkFootnote, lastToken, MAX_REFERENCES, NOTES_PER_PARAGRAPH, REFERENCE_CHARS } from "./footnote-draft"
import type { VisibleWordText } from "./word-visibility"
import { needsNoteRange, type NoteRanges } from "./word-note-ranges"

const main = "word/document.xml"
const part = "word/footnotes.xml"
const rels = "word/_rels/document.xml.rels"
const types = "[Content_Types].xml"
const contentNs = "http://schemas.openxmlformats.org/package/2006/content-types"
const contentType = "application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"
const linkType = RID + "/footnotes"
const tag = (el: Element, name: string) => el.namespaceURI === WORD && el.localName === name
const only = (el: Element, ...names: string[]) => Array.from(el.children).every(c => c.namespaceURI === WORD && names.includes(c.localName))
const numberId = (raw: string) => /^(?:0|[1-9]\d{0,9})$/.test(raw) && Number(raw) < 2147483647

/** Only conventional internal parts with a single unambiguous owner.
 * Opaque references are preserved, never rewritten as ordinary text. */
async function inspectParts(pkg: PackageData, body: XMLDocument) {
  const typesDoc = await pkg.xml(types)
  const rel = pkg.zip.file(rels) || pkg.changed.has(rels) ? await pkg.xml(rels) : null
  const notes = pkg.zip.file(part) ? await pkg.xml(part) : null
  const links = rel ? all(rel, REL, "Relationship") : []
  const targets = links.filter(e => e.getAttribute("Type")?.endsWith("/footnotes") ||
    /^\/?(?:word\/)?footnotes\.xml$/i.test(e.getAttribute("Target") || ""))
  const entries = all(typesDoc, contentNs, "Override").filter(el =>
    el.getAttribute("PartName")?.toLowerCase() === "/" + part || el.getAttribute("ContentType") === contentType)
  let valid = typesDoc.documentElement.namespaceURI === contentNs &&
    (!rel || (rel.documentElement.namespaceURI === REL && rel.documentElement.localName === "Relationships")) &&
    new Set(links.map(e => e.getAttribute("Id"))).size === links.length &&
    !pkg.names.some(n => n !== part && n.toLowerCase() === part) &&
    (notes ? tag(notes.documentElement, "footnotes") && only(notes.documentElement, "footnote") &&
      entries.length === 1 && entries[0].getAttribute("PartName") === "/" + part &&
      entries[0].getAttribute("ContentType") === contentType && targets.length === 1 &&
      targets[0].getAttribute("Type") === linkType && !targets[0].getAttribute("TargetMode") &&
      ["footnotes.xml", "/" + part].includes(targets[0].getAttribute("Target") || "")
      : !entries.length && !targets.length)
  const used = new Set<string>()
  const bodies = new Map<string, Element>()
  if (notes) for (const node of all(notes, WORD, "footnote")) {
    const id = attribute(node, WORD, "id")
    const type = attribute(node, WORD, "type") || "normal"
    if (used.has(id) || !(numberId(id) || id === "-1")) valid = false
    used.add(id)
    if (type === "normal") {
      if (!numberId(id)) valid = false
      bodies.set(id, node)
    }
  }
  const references = new Set<string>()
  for (const ref of all(body, WORD, "footnoteReference")) {
    const id = attribute(ref, WORD, "id")
    if (!bodies.has(id) || references.has(id)) valid = false
    references.add(id)
  }
  return { notes, typesDoc, rel, links, bodies, used, valid }
}

function hasChanges(root: Element) {
  return ["ins", "del", "pPrChange", "rPrChange", "vanish", "webHidden", "specVanish", "moveFrom", "moveTo"]
    .some(name => first(root, WORD, name))
}

function bodyText(node: Element) {
  const p = node.firstElementChild
  if (!p || node.children.length !== 1 || !tag(p, "p") || !only(p, "pPr", "r") || hasChanges(p)) return
  const runs = Array.from(p.children).filter(e => tag(e, "r"))
  const text: Element[] = []
  let seen = false, tab = false
  for (const run of runs) {
    if (!only(run, "rPr", "footnoteRef", "tab", "t")) return
    for (const el of Array.from(run.children)) {
      if (tag(el, "rPr")) continue
      if (tag(el, "footnoteRef") && !seen && !text.length) seen = true
      else if (tag(el, "tab") && seen && !text.length && !tab) tab = true
      else if (tag(el, "t") && seen && !el.children.length) text.push(el)
      else return
    }
  }
  if (!seen || !text.length || text.length > 256 || text.length !== all(p, WORD, "t").length) return
  const value = text.map(t => t.textContent).join("")
  try { checkFootnote(value) } catch { return }
  return { p, text, value }
}

function markerRun(ref: Element, paragraph: Element) {
  const run = ref.parentElement
  return run && tag(run, "r") && run.parentElement === paragraph && !ref.hasAttributeNS(WORD, "customMarkFollows") &&
    only(run, "rPr", "footnoteReference") && all(run, WORD, "footnoteReference").length === 1 ? run : null
}

export async function footnotesFor(pkg: PackageData, body: XMLDocument, visibleText: VisibleWordText, ranges: NoteRanges) {
  const source = await inspectParts(pkg, body)
  let count = 0, chars = 0
  return (p: Element, text: string, writable: boolean): Pick<TextBlock, "lockedFootnotes" | "footnoteTarget" | "originalFootnotes"> => {
    const refs = all(p, WORD, "footnoteReference")
    const locked = { lockedFootnotes: true }
    if (first(p, WORD, "endnoteReference") || refs.length > NOTES_PER_PARAGRAPH) return locked
    if (!source.valid || !writable || p.parentElement?.parentElement !== body.documentElement ||
      !p.parentElement || !tag(p.parentElement, "body") || hasChanges(p) ||
      Array.from(p.children).some(el => !tag(el, "pPr") && !tag(el, "r") && !ranges.markers.has(el)) ||
      Array.from(p.children).some(el => tag(el, "r") && !only(el, "t", "footnoteReference", "rPr"))) {
      return refs.length ? locked : {}
    }
    if (!refs.length) return { footnoteTarget: true }
    const list: WordFootnote[] = []
    let offset = 0
    for (const el of all(p, WORD, "*")) {
      if (tag(el, "t")) offset += el.textContent?.length ?? 0
      if (!tag(el, "footnoteReference")) continue
      const id = attribute(el, WORD, "id")
      const node = source.bodies.get(id)
      const contents = node && bodyText(node)
      const range = ranges.byNote.get(Number(id))
      if (range && range.reference !== el) return locked
      const start = range ? offset - range.length : lastToken(text, offset)
      if (!contents || visibleText(contents.p, contents.text) !== undefined ||
        !markerRun(el, p) || start >= offset || start < (list.at(-1)?.end ?? 0) ||
        ++count > MAX_REFERENCES || (chars += contents.value.length) > REFERENCE_CHARS) return locked
      list.push({ id: Number(id), start, end: offset, text: contents.value })
    }
    return { footnoteTarget: true, originalFootnotes: list }
  }
}

function word(parent: Element, name: string, attributes: Record<string, string> = {}) {
  const child = parent.ownerDocument.createElementNS(WORD, "w:" + name)
  for (const [k, v] of Object.entries(attributes)) child.setAttributeNS(WORD, "w:" + k, v)
  parent.appendChild(child)
  return child
}

function createNotes(pkg: PackageData, source: Awaited<ReturnType<typeof inspectParts>>) {
  const doc = pkg.createPart(part, WORD, "w:footnotes")
  const rel = source.rel ?? pkg.createPart(rels, REL, "Relationships")
  const links = new Set(source.links.map(ref => ref.getAttribute("Id")))
  let i = 1
  while (links.has("rId" + i)) i++
  const link = rel.createElementNS(REL, "Relationship")
  link.setAttribute("Id", "rId" + i)
  link.setAttribute("Type", linkType)
  link.setAttribute("Target", "footnotes.xml")
  rel.documentElement.appendChild(link)
  pkg.changed.add(rels)
  const entry = source.typesDoc.createElementNS(contentNs, "Override")
  entry.setAttribute("PartName", "/" + part)
  entry.setAttribute("ContentType", contentType)
  source.typesDoc.documentElement.appendChild(entry)
  pkg.changed.add(types)
  for (const [id, type] of [["-1", "separator"], ["0", "continuationSeparator"]]) {
    const node = word(doc.documentElement, "footnote", { id, type })
    word(word(word(node, "p"), "r"), type)
  }
  return doc
}

function raised(parent: Element) {
  const run = word(parent, "r")
  word(word(run, "rPr"), "vertAlign", { val: "superscript" })
  return run
}

function insert(doc: XMLDocument, p: Element, id: string, text: string) {
  const body = word(word(doc.documentElement, "footnote", { id }), "p")
  word(raised(body), "footnoteRef")
  word(word(body, "r"), "tab")
  const value = word(word(body, "r"), "t")
  value.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve")
  value.textContent = text
  const marker = raised(p)
  word(marker, "footnoteReference", { id })
  return marker
}

function anchors(p: Element) {
  const runs = new Map<string, Element>()
  const starts = new Map<number, Element>(), ends = new Map<number, Element>()
  const parts: string[] = []
  let offset = 0
  for (const el of all(p, WORD, "*")) {
    if (tag(el, "t") && el.textContent) {
      const parent = el.parentElement
      requireValue(parent && parent.parentElement === p && tag(parent, "r"), "footnoteAnchor")
      starts.set(offset, parent)
      parts.push(el.textContent)
      offset += el.textContent.length
      ends.set(offset, parent)
    } else if (tag(el, "footnoteReference")) {
      const old = markerRun(el, p)
      requireValue(old, "footnoteAnchor")
      runs.set(attribute(el, WORD, "id"), old)
    }
  }
  return { runs, starts, ends, value: parts.join("") }
}

export function verifyFootnotes(actual: readonly WordFootnote[] = [], expected: readonly WordFootnote[] = []) {
  requireValue(expected.length === actual.length, "verify")
  for (const [i, note] of actual.entries()) {
    const spec = expected[i]
    requireValue(note.id === spec.id && note.start === spec.start && note.end === spec.end && note.text === spec.text, "verify")
  }
}

/** The map is a private export snapshot. Assign IDs on it for verification,
 * leaving the UI history unchanged. Split boundaries are native run edges. */
export async function writeFootnotes(pkg: PackageData, groups: Map<number, WordFootnote[]>, ranges: NoteRanges) {
  const source = await inspectParts(pkg, await pkg.xml(main))
  requireValue(source.valid, "protected")
  const doc = source.notes ?? createNotes(pkg, source)
  let next = 1
  for (const [index, list] of groups) {
    const owner = pkg.targets[index]
    const p = owner.paragraph
    requireValue(p && owner.block.footnoteTarget, "footnoteAnchor")
    const { starts, ends, runs, value } = anchors(p)
    for (const note of list) {
      const after = ends.get(note.end)
      const previous = note.id === undefined ? undefined : ranges.byNote.get(note.id)
      const exact = needsNoteRange(note, value, ranges)
      requireValue(after, "footnoteAnchor")
      let ref: Element
      if (note.id === undefined) {
        while (source.used.has(String(next))) next++
        note.id = next++
        ref = insert(doc, p, String(note.id), note.text)
        pkg.changed.add(part)
        pkg.changed.add(main)
      } else {
        const id = String(note.id)
        const old = runs.get(id)
        const item = source.bodies.get(id)
        const contents = item && bodyText(item)
        requireValue(contents && old, "footnoteAnchor")
        if (contents.value !== note.text) {
          setRuns(contents.text, note.text)
          pkg.changed.add(part)
        }
        runs.delete(id)
        ref = old
      }
      const before = starts.get(note.start)
      if (previous) {
        requireValue(previous.reference.parentElement === ref && previous.length === note.end - note.start, "footnoteAnchor")
        if (previous.start.nextElementSibling === before && previous.end.previousElementSibling === after &&
          previous.end.nextElementSibling === ref) continue
        previous.start.remove()
        previous.end.remove()
      }
      if (ref !== after.nextElementSibling) {
        p.insertBefore(ref, after.nextSibling)
        pkg.changed.add(main)
      }
      if (exact) {
        requireValue(before, "footnoteAnchor")
        const pair = previous ?? ranges.create(note.id, note.end - note.start)
        p.insertBefore(pair.start, before)
        p.insertBefore(pair.end, ref)
        pkg.changed.add(main)
      }
    }
    requireValue(!runs.size, "footnoteAnchor")
  }
}
