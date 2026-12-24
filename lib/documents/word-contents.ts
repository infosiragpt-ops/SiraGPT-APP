import { all, attribute, first, WORD, type PackageData } from "./xml-package"
import { requireValue, type WordContents, type WordContentsState } from "./model"
import { validateContents, type IndexLine } from "./word-outline"
import { trackableParagraph } from "./word-revisions"
import type { readWordLayout } from "./word-layout"

const main = "word/document.xml"
const tag = "SiraOutline_v1_"
const prefix = "_SiraOutline_"
type Target = { text: string; level: number; paragraph: Element; id: string }
type Describe = Awaited<ReturnType<typeof readWordLayout>>["describe"]

function add(parent: Element, name: string, attrs: Record<string, string> = {}) {
  const item = parent.ownerDocument.createElementNS(WORD, "w:" + name)
  for (const [key, value] of Object.entries(attrs)) item.setAttributeNS(WORD, "w:" + key, value)
  parent.appendChild(item)
  return item
}

function marker(doc: XMLDocument, id: string, start: boolean) {
  const mark = doc.createElementNS(WORD, start ? "w:bookmarkStart" : "w:bookmarkEnd")
  mark.setAttributeNS(WORD, "w:id", id)
  if (start) mark.setAttributeNS(WORD, "w:name", prefix + id)
  return mark
}

// Word receives a native field plus a complete, hyperlinked result for
// readers that do not update fields. Never guess pagination in a browser.
function contents(doc: XMLDocument, spec: WordContents, targets: Target[]) {
  const control = doc.createElementNS(WORD, "w:sdt")
  const props = add(control, "sdtPr")
  add(props, "alias", { val: spec.title })
  add(props, "tag", { val: tag + spec.depth })
  const part = add(props, "docPartObj")
  add(part, "docPartGallery", { val: "Table of Contents" })
  add(part, "docPartUnique")
  const content = add(control, "sdtContent")
  const title = add(content, "p")
  const top = add(title, "pPr")
  add(top, "keepNext")
  add(top, "spacing", { before: "120", after: "250" })
  add(top, "outlineLvl", { val: "9" })
  const titleRun = add(title, "r")
  const style = add(titleRun, "rPr")
  add(style, "b")
  add(style, "color", { val: "182B49" })
  add(style, "sz", { val: "38" })
  add(titleRun, "t").textContent = spec.title

  for (const [i, target] of targets.entries()) {
    const line = add(content, "p")
    const layout = add(line, "pPr")
    add(layout, "keepLines")
    add(layout, "spacing", { before: target.level === 1 ? "95" : "0", after: "100", line: "288", lineRule: "auto" })
    add(layout, "ind", { left: String((target.level - 1) * 300) })
    add(layout, "outlineLvl", { val: "9" })
    if (!i) {
      add(add(line, "r"), "fldChar", { fldCharType: "begin" })
      const field = add(add(line, "r"), "instrText")
      field.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve")
      field.textContent = ' TOC \\o "1-' + spec.depth + '" \\u \\h \\z \\n '
      add(add(line, "r"), "fldChar", { fldCharType: "separate" })
    }
    const link = add(line, "hyperlink", { anchor: prefix + target.id, history: "1" })
    const run = add(link, "r")
    const font = add(run, "rPr")
    if (target.level === 1) add(font, "b")
    add(font, "color", { val: target.level === 1 ? "193E74" : "265DA5" })
    add(font, "sz", { val: target.level === 1 ? "24" : "22" })
    add(run, "t").textContent = target.text
    if (i === targets.length - 1) add(add(line, "r"), "fldChar", { fldCharType: "end" })
  }
  return control
}

// Word can refresh a REF field in another part (for example a header)
// even when none of its cached result runs was touched. Protect the named
// range itself, not just paragraphs containing field codes. Validated,
// managed contents anchors have already been detached by openContents.
export function bookmarkParagraphs(doc: XMLDocument, noteMarkers?: WeakSet<Element>) {
  const locked = new WeakSet<Element>()
  if (!first(doc, WORD, "bookmarkStart")) return locked
  // A malformed marker without a later end can protect its paragraph,
  // but must not make unrelated paragraphs to the end of the file unusable.
  const ends = new Map(all(doc, WORD, "bookmarkEnd").map(n => [attribute(n, WORD, "id"), n] as const))
  const active = new Set<string>()
  for (const node of all(doc, WORD, "*")) {
    if (node.localName === "p" && active.size) locked.add(node)
    if (node.localName !== "bookmarkStart" && node.localName !== "bookmarkEnd") continue
    if (noteMarkers?.has(node)) continue
    const id = attribute(node, WORD, "id")
    if (node.localName === "bookmarkStart") {
      // A collapsed cursor has no text to redistribute across its endpoints.
      const next = node.nextElementSibling
      if (!active.has(id) && id && next?.namespaceURI === WORD && next.localName === "bookmarkEnd" && attribute(next, WORD, "id") === id) continue
      if (id && ends.has(id)) active.add(id)
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        if (parent.namespaceURI === WORD && parent.localName === "p") locked.add(parent)
      }
    } else if (node === ends.get(id)) {
      active.delete(id)
      ends.delete(id)
    }
  }
  return locked
}

// A field can continue through an otherwise plain paragraph, including
// inside a table or a header. Word may nest fields in the cached result.
// Keep the rest of the part read-only if an outer field is never closed.
export function fieldParagraphs(doc: XMLDocument) {
  const locked = new WeakSet<Element>()
  if (!first(doc, WORD, "fldChar")) return locked
  let depth = 0
  for (const node of all(doc, WORD, "*")) {
    if (node.localName === "fldChar") {
      const type = attribute(node, WORD, "fldCharType")
      if (type === "begin") depth++
      else if (type === "end" && depth) depth--
    } else if (depth && node.localName === "p") locked.add(node)
  }
  return locked
}

// A heading carrying a recognized annotation may still supply its plain
// label. Inspect an ephemeral copy with only the annotation markers removed.
// This never unlocks the original paragraph for formatting or revision.
export function annotatedLabel(p: Element, noteMarkers?: WeakSet<Element>) {
  if (p.children.length > 2048) return false
  const body = p.ownerDocument.createElementNS(WORD, "w:body")
  const copy = body.appendChild(p.cloneNode(true) as Element)
  const original = Array.from(p.children)
  for (const [index, el] of Array.from(copy.children).entries()) {
    if (noteMarkers?.has(original[index])) { el.remove(); continue }
    if (el.namespaceURI !== WORD) return false
    if (["commentRangeStart", "commentRangeEnd"].includes(el.localName) && !el.children.length) el.remove()
    if (el.localName !== "r") continue
    const ref = el.lastElementChild
    if (ref?.namespaceURI === WORD && ["commentReference", "footnoteReference"].includes(ref.localName) &&
        !ref.children.length && (el.children.length === 1 ||
          (el.children.length === 2 && el.firstElementChild?.localName === "rPr" && !first(el, WORD, "t")))) el.remove()
  }
  const plain = trackableParagraph(copy)
  return !!plain && !plain.revision
}

type OpenedContents = WordContentsState & { rows?: ReadonlyArray<Pick<Target, "level" | "text">> }

// A tag alone never grants permission to remove an SDT. Reconstruct the
// entire managed control and the paired anchors. Foreign or modified fields
// stay part of the original, outside the editor's writable surface.
export function openContents(doc: XMLDocument, describe: Describe, tracking: boolean): OpenedContents | undefined {
  const body = first(doc, WORD, "body")
  if (!body || tracking) return
  const managed = all(doc, WORD, "tag").filter(n => attribute(n, WORD, "val").startsWith(tag))
  const candidate = managed[0]?.parentElement?.parentElement
  if (managed.length > 1 || candidate && (body.firstElementChild !== candidate || candidate.localName !== "sdt")) return
  const outside = (el: Element) => !candidate?.contains(el)
  const instructions = all(doc, WORD, "instrText").filter(outside).map(n => n.textContent ?? "").join("") +
    " " + all(doc, WORD, "fldSimple").map(n => attribute(n, WORD, "instr")).join(" ")
  if (/\bTOC\b|_SiraOutline_/i.test(instructions) ||
      all(doc, WORD, "docPartGallery").some(n => outside(n) && /table of contents/i.test(attribute(n, WORD, "val"))) ||
      all(doc, WORD, "hyperlink").some(n => outside(n) && /^_(?:SiraOutline_|Toc)/i.test(attribute(n, WORD, "anchor")))) return
  const begins = all(doc, WORD, "bookmarkStart")
  if (begins.some(n => /^_Toc/i.test(attribute(n, WORD, "name")))) return
  const starts = begins.filter(n => /^_SiraOutline_/i.test(attribute(n, WORD, "name")))
  if (!candidate) return !starts.length && !managed.length ? { current: null } : undefined
  if (!starts.length || starts.length > 500) return
  const title = first(candidate, WORD, "alias")
  if (!title) return
  const current = { title: attribute(title, WORD, "val"), depth: Number(attribute(managed[0], WORD, "val").slice(tag.length)) }
  const counts = new Map<number, number>(), ends = new Map<number, Element>()
  for (const el of [...begins, ...all(doc, WORD, "bookmarkEnd")]) {
    const id = Number(attribute(el, WORD, "id"))
    counts.set(id, 1 + (counts.get(id) ?? 0))
    if (el.localName === "bookmarkEnd") ends.set(id, el)
  }
  const targets: Target[] = []
  for (const start of starts) {
    const id = attribute(start, WORD, "id")
    const p = start.parentElement
    const end = ends.get(Number(id))
    if (!p || p.localName !== "p" || p.parentElement !== body || !end || p.lastElementChild !== end ||
        !/^[1-9]\d{0,8}$/.test(id) || counts.get(Number(id)) !== 2 ||
        !start.isEqualNode(marker(doc, id, true)) || !end.isEqualNode(marker(doc, id, false))) return
    const props = p.firstElementChild
    if (start !== (props?.localName === "pPr" ? props.nextElementSibling : props)) return
    const level = describe(p, true)?.level
    if (!level || level > current.depth) return
    const text = all(p, WORD, "t").map(t => t.textContent || "").join("").trim()
    targets.push({ level, text, paragraph: p, id })
  }
  try { validateContents(current, targets) } catch { return }
  if (!candidate.isEqualNode(contents(doc, current, targets))) return
  candidate.remove()
  for (const start of starts) {
    ends.get(Number(attribute(start, WORD, "id")))!.remove()
    start.remove()
  }
  return { current, rows: targets.map(({ text, level }) => ({ text, level })) }
}

export async function writeContents(pkg: PackageData, spec: WordContents | null, lines: IndexLine[]) {
  // openContents has detached a validated previous copy, if any.
  pkg.changed.add(main)
  if (!spec) return
  const doc = await pkg.xml(main)
  const body = first(doc, WORD, "body")
  requireValue(body, "protected")
  const used = new Set([...all(doc, WORD, "bookmarkStart"), ...all(doc, WORD, "bookmarkEnd")]
    .map(node => Number(attribute(node, WORD, "id"))))
  let next = 1
  const targets = lines.map(({ index, text, level }) => {
    const p = pkg.targets[index]?.paragraph
    requireValue(p && p.parentElement === body, "protected")
    while (used.has(next)) next++
    const id = String(next++)
    const props = p.firstElementChild
    p.insertBefore(marker(doc, id, true), props?.localName === "pPr" ? props.nextElementSibling : props)
    p.appendChild(marker(doc, id, false))
    return { paragraph: p, text, level, id }
  })
  body.insertBefore(contents(doc, spec, targets), body.firstChild)
}
