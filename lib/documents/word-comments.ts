import { requireValue, type WordNote } from "./model"
import { all, attribute, first, REL, RID, WORD, type PackageData } from "./xml-package"
import { excludedWordCells } from "./word-cells"
import type { VisibleWordText } from "./word-visibility"

const part = "word/comments.xml"
const rels = "word/_rels/document.xml.rels"
const types = "[Content_Types].xml"
const contentNs = "http://schemas.openxmlformats.org/package/2006/content-types"
const contentType = "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"
const linkType = RID + "/comments"

// Only add to conventional, unambiguous classic Word comments. Do not
// reconstruct threaded replies, alternate locations or collaboration data.
async function parts(pkg: PackageData) {
  const content = await pkg.xml(types)
  const relationships = pkg.zip.file(rels) ? await pkg.xml(rels) : null
  const doc = pkg.zip.file(part) ? await pkg.xml(part) : null
  const overrides = all(content, contentNs, "Override").filter(e =>
    e.getAttribute("PartName")?.toLowerCase() === "/" + part || e.getAttribute("ContentType") === contentType)
  const links = relationships ? all(relationships, REL, "Relationship") : []
  const refs = links.filter(e => e.getAttribute("Type")?.endsWith("/comments") ||
    /^\/?(?:word\/)?comments\.xml$/i.test(e.getAttribute("Target") || ""))
  const extended = pkg.names.some(file => /^word\/(?:comments[^/]*|people)\.xml$/i.test(file) && file !== part)
  const valid = !extended && content.documentElement.namespaceURI === contentNs &&
    (!relationships || relationships.documentElement.localName === "Relationships") &&
    new Set(links.map(e => e.getAttribute("Id"))).size === links.length && (doc
      ? doc.documentElement.localName === "comments" && doc.documentElement.namespaceURI === WORD &&
        overrides.length === 1 && overrides[0].getAttribute("PartName") === "/" + part &&
        overrides[0].getAttribute("ContentType") === contentType &&
        refs.length === 1 && refs[0].getAttribute("Type") === linkType &&
        ["comments.xml", "/" + part].includes(refs[0].getAttribute("Target") || "")
      : overrides.length === 0 && refs.length === 0)
  return { doc, valid, relationships, links, content }
}

export async function inspectComments(pkg: PackageData, doc: XMLDocument, visibleText: VisibleWordText) {
  const source = await parts(pkg)
  const texts = new Map<string, string>()
  const protectedParagraphs = new WeakSet<Element>()
  const existing = new WeakMap<Element, WordNote[]>()
  const open = new Map<string, { p?: Element; start: number }>()
  const references = new Set<string>()
  let supported = source.valid
  if (source.doc) {
    const excluded = excludedWordCells(source.doc)
    for (const comment of all(source.doc, WORD, "comment")) {
      const id = attribute(comment, WORD, "id")
      if (texts.has(id) || !/^(0|[1-9]\d*)$/.test(id)) supported = false
      // Only project visible, inert text. Preserve the underlying annotation.
      const lines = all(comment, WORD, "p").filter(p => !excluded(p)).map(p => {
        const runs = all(p, WORD, "t")
        return visibleText(p, runs) ?? runs.map(t => t.textContent).join("")
      })
      texts.set(id, lines.join("\n"))
    }
  }
  let p: Element | undefined, offset = 0
  for (const node of all(doc, WORD, "*")) {
    const kind = node.localName
    if (kind === "p") {
      p = node
      offset = 0
      if (open.size) protectedParagraphs.add(p)
    } else if (kind === "t") offset += node.textContent?.length ?? 0
    else if (["commentRangeStart", "commentRangeEnd", "commentReference"].includes(kind)) {
      const id = attribute(node, WORD, "id")
      if (p) protectedParagraphs.add(p)
      if (!texts.has(id)) supported = false
      if (kind === "commentRangeStart") {
        if (open.has(id)) supported = false
        open.set(id, { p: node.parentElement === p ? p : undefined, start: offset })
      } else if (kind === "commentRangeEnd") {
        const range = open.get(id)
        if (p && range?.p === p && node.parentElement === p && texts.has(id) && range.start < offset) {
          const list = existing.get(p) ?? []
          list.push({ start: range.start, end: offset, text: texts.get(id)! })
          existing.set(p, list)
        }
        if (!open.delete(id)) supported = false
      } else {
        if (references.has(id)) supported = false
        references.add(id)
      }
    }
  }
  if (open.size) supported = false
  return (paragraph: Element, runs: Element[]) => {
    if (protectedParagraphs.has(paragraph)) {
      return { protectedText: true, originalComments: existing.get(paragraph), styleable: false }
    }
    if (supported && runs.every(t => t.parentElement?.parentElement === paragraph) &&
        Array.from(paragraph.children).every(el => el.namespaceURI === WORD && ["pPr", "r"].includes(el.localName)) &&
        !first(paragraph, WORD, "drawing") && !first(paragraph, WORD, "pPrChange")) return { commentable: true }
    return {}
  }
}

function word(parent: Element, tag: string, attributes: Record<string, string> = {}) {
  const el = parent.ownerDocument.createElementNS(WORD, "w:" + tag)
  for (const [name, value] of Object.entries(attributes)) el.setAttributeNS(WORD, "w:" + name, value)
  return el
}

export async function writeComments(pkg: PackageData, groups: ReadonlyMap<Element, readonly WordNote[]>) {
  if (!groups.size) return
  const source = await parts(pkg)
  requireValue(source.valid, "protected")
  const doc = source.doc ?? pkg.createPart(part, WORD, "w:comments")
  if (!source.doc) {
    const rel = source.relationships ?? pkg.createPart(rels, REL, "Relationships")
    const ids = new Set(source.links.map(e => e.getAttribute("Id")))
    let n = 1
    while (ids.has("rId" + n)) n++
    const link = rel.createElementNS(REL, "Relationship")
    link.setAttribute("Id", "rId" + n)
    link.setAttribute("Type", linkType)
    link.setAttribute("Target", "comments.xml")
    rel.documentElement.appendChild(link)
    pkg.changed.add(rels)
    const override = source.content.createElementNS(contentNs, "Override")
    override.setAttribute("PartName", "/" + part)
    override.setAttribute("ContentType", contentType)
    source.content.documentElement.appendChild(override)
    pkg.changed.add(types)
  }
  const ids = new Set(all(doc, WORD, "comment").map(el => attribute(el, WORD, "id")))
  let next = 0
  for (const [p, notes] of groups) {
    const starts = new Map<number, Element>(), ends = new Map<number, Element>()
    let offset = 0
    // Native runs were split once at the union of style and comment
    // boundaries. Map offsets, never text or a nearest matching sentence.
    for (const t of all(p, WORD, "t")) {
      if (!t.textContent) continue
      const run = t.parentElement!
      requireValue(run.parentElement === p && run.localName === "r", "commentAnchor")
      starts.set(offset, run)
      offset += t.textContent.length
      ends.set(offset, run)
    }
    for (const note of notes) {
      const firstRun = starts.get(note.start), lastRun = ends.get(note.end)
      requireValue(firstRun && lastRun, "commentAnchor")
      while (ids.has(String(next))) next++
      const id = String(next++)
      const item = word(doc.documentElement, "comment", { id, author: "SiraGPT" })
      for (const line of note.text.split("\n")) {
        const paragraph = word(item, "p")
        const run = word(item, "r")
        const text = word(item, "t")
        text.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve")
        text.textContent = line
        run.appendChild(text)
        paragraph.appendChild(run)
        item.appendChild(paragraph)
      }
      doc.documentElement.appendChild(item)
      firstRun.before(word(p, "commentRangeStart", { id }))
      const ref = word(p, "r")
      const properties = word(ref, "rPr")
      properties.appendChild(word(properties, "rStyle", { val: "CommentReference" }))
      ref.append(properties, word(ref, "commentReference", { id }))
      lastRun.after(word(p, "commentRangeEnd", { id }), ref)
    }
  }
  pkg.changed.add(part)
  pkg.changed.add("word/document.xml")
}

export function verifyComments(actual: readonly WordNote[] = [], expected: readonly WordNote[] = []) {
  requireValue(actual.length === expected.length && actual.every((note, i) =>
    note.start === expected[i].start && note.end === expected[i].end && note.text === expected[i].text), "verify")
}
