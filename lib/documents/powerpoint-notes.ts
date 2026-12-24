import { all, DRAW, first, PPT, REL, RID, type PackageData } from "./xml-package"
import { newNotesWriter } from "./new-powerpoint-notes"
import { requireValue } from "./model"
import { registerPresenter } from "./presenter"
import { slideRestrictions } from "./slide-frame"

const folder = "ppt/notesSlides/"
const TYPE = "application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"
const TYPES = "http://schemas.openxmlformats.org/package/2006/content-types"
const rels = (part: string) => part.replace(/\/([^/]+)$/, "/_rels/$1.rels")
const links = (doc: XMLDocument, type: string) =>
  all(doc, REL, "Relationship").filter(rel => rel.getAttribute("Type") === RID + "/" + type)

export function firstNumber(doc: XMLDocument) {
  const n = Number(doc.documentElement.getAttribute("firstSlideNum") ?? "1")
  return Number.isSafeInteger(n) && n >= 0 && n < 2_000_000_000 ? n : 1
}

// Only a native slide-number placeholder carries the position cache. Other
// fields and ordinary numbers in the speaker's text belong to the author.
function numberField(doc: XMLDocument) {
  if (doc.documentElement.namespaceURI !== PPT || doc.documentElement.localName !== "notes") return
  const shapes = all(doc, PPT, "sp").filter(el => first(el, PPT, "ph")?.getAttribute("type") === "sldNum")
  const shape = shapes[0]
  if (shapes.length !== 1 || shape.parentElement?.localName !== "spTree" || slideRestrictions(doc)(shape)) return
  const body = first(shape, PPT, "txBody")
  if (body?.parentElement !== shape) return
  const fields = all(body, DRAW, "fld").filter(el => el.getAttribute("type") === "slidenum")
  const field = fields[0]
  if (fields.length !== 1 || field.parentElement?.localName !== "p" || field.parentElement.parentElement !== body) return
  const texts = all(field, DRAW, "t")
  const value = texts[0]
  if (texts.length === 1 && value.parentElement === field && !value.children.length && /^\d+$/.test(value.textContent || "")) return value
}

export function notePosition(doc: XMLDocument, position: number) {
  const field = numberField(doc)
  if (!field || field.textContent === String(position)) return false
  field.textContent = String(position)
  return true
}

/** Edit the ordinary notes body only. Do not copy fields, hyperlinks, slide
 * numbers, private extensions or an existing rich run to a different line. */
function noteBody(root: XMLDocument) {
  if (root.documentElement.namespaceURI !== PPT || root.documentElement.localName !== "notes") return
  const candidates = all(root, PPT, "sp").filter(s => first(s, PPT, "ph")?.getAttribute("type") === "body")
  const shape = candidates[0]
  if (candidates.length !== 1 || slideRestrictions(root)(shape) || shape.parentElement?.localName !== "spTree") return
  const body = first(shape, PPT, "txBody")
  if (!body || body.parentElement !== shape || first(body, DRAW, "hlinkClick") || first(body, DRAW, "hlinkMouseOver")) return
  const paragraphs = all(body, DRAW, "p")
  if (!paragraphs.length || paragraphs.length > 300 || paragraphs.some(p => p.parentElement !== body ||
    all(p, DRAW, "r").length > 1 || all(p, DRAW, "t").length > 1 || first(p, DRAW, "extLst") ||
    Array.from(p.children).some(c => c.namespaceURI !== DRAW || !["pPr", "r", "endParaRPr"].includes(c.localName)))) return
  const text = paragraphs.map(p => first(p, DRAW, "t")?.textContent || "").join("\n")
  return { body, text, paragraphs }
}

function writeBody(note: NonNullable<ReturnType<typeof noteBody>>, text: string) {
  const { body } = note
  // A PowerPoint run may contain its own line breaks. For a literal append
  // retain all prior paragraphs, runs, empty lines and formatting in place.
  const append = note.text.length > 0 && text.startsWith(note.text + "\n")
  const paragraphs = append ? [] : note.paragraphs
  const node = (tag: string) => body.ownerDocument.createElementNS(DRAW, "a:" + tag)
  const lines = (append ? text.slice(note.text.length + 1) : text).split("\n")
  for (const [index, line] of lines.entries()) {
    let p = paragraphs[index]
    if (!p) p = body.appendChild(node("p"))
    let run = first(p, DRAW, "r")
    if (!run) run = p.insertBefore(node("r"), first(p, DRAW, "endParaRPr"))
    const value = first(run, DRAW, "t") ?? run.appendChild(node("t"))
    value.textContent = line
  }
  paragraphs.slice(lines.length).forEach(p => p.remove())
}

export async function powerPointNotes(pkg: PackageData, slides: readonly { path: string }[]) {
  const unclaimed = new Set(pkg.names.filter(name => /^ppt\/notesSlides\/[^/]+\.xml$/i.test(name)))
  const missing = new Set<string>()
  const targets = new Map<string, string>()
  const duplicates = new Set<string>()
  const content = await pkg.xml("[Content_Types].xml")
  const overrides = all(content, TYPES, "Override").filter(n => n.getAttribute("ContentType") === TYPE)
  for (const { path } of slides) {
    if (!pkg.zip.file(rels(path))) continue
    const references = links(await pkg.xml(rels(path)), "notesSlide")
    if (!references.length) {
      if (/^ppt\/slides\/slide\d+\.xml$/.test(path)) missing.add(path)
      continue
    }
    if (references.length !== 1) { pkg.notes.unreviewed = true; continue }
    const target = references[0].getAttribute("Target") || ""
    const match = /^(?:\.\.\/|\/ppt\/)notesSlides\/([A-Za-z0-9_-]+\.xml)$/.exec(target)
    if (!match) { pkg.notes.unreviewed = true; continue }
    const file = folder + match[1]
    if (targets.has(file)) duplicates.add(file)
    targets.set(file, path)
  }
  const bySlide = new Map<string, string>()
  for (const [file, slide] of targets) {
    if (duplicates.has(file) || !unclaimed.has(file) || !pkg.zip.file(rels(file)) ||
      overrides.filter(n => n.getAttribute("PartName") === "/" + file).length !== 1) continue
    const back = links(await pkg.xml(rels(file)), "slide")
    if (back.length !== 1 || !["/" + slide, "../" + slide.slice(4)].includes(back[0].getAttribute("Target") || "")) continue
    bySlide.set(slide, file)
  }
  const writer = missing.size && !duplicates.size && overrides.length === bySlide.size ? await newNotesWriter(pkg) : undefined
  const firstPage = firstNumber(await pkg.xml("ppt/presentation.xml"))
  const positions = new Map(slides.map(({ path }, i) => [path, firstPage + i]))
  const updated = new Map<string, number>()
  function stamp(slide: string, doc: XMLDocument) {
    const position = positions.get(slide)!
    if (!notePosition(doc, position)) return false
    updated.set(slide, position)
    return true
  }
  return {
    async register(slide: string, start: number) {
      const file = bySlide.get(slide)
      if (!file) {
        if (writer && missing.has(slide)) registerPresenter(pkg, start, "", text =>
          writer(slide, rels(slide), doc => {
            const note = noteBody(doc)
            requireValue(note, "verify")
            writeBody(note, text)
            stamp(slide, doc)
          }))
        return
      }
      const root = await pkg.xml(file)
      const note = noteBody(root)
      if (!note) return
      if (all(root, DRAW, "t").some(t => !note.body.contains(t) && t.textContent &&
        !(t.parentElement?.localName === "fld" && t.parentElement.getAttribute("type") === "slidenum"))) pkg.notes.unreviewed = true
      unclaimed.delete(file)
      registerPresenter(pkg, start, note.text, text => { writeBody(note, text); pkg.changed.add(file) })
    },
    // Run after ownership checks and before any missing notes are created.
    // Numbering follows the display order, never the relationship filename.
    async reorder(order: readonly number[]) {
      for (const [i, from] of order.entries()) {
        if (from === i) continue
        const slide = slides[from].path
        positions.set(slide, firstPage + i)
        const file = bySlide.get(slide)
        if (file && !unclaimed.has(file) && stamp(slide, await pkg.xml(file))) pkg.changed.add(file)
      }
    },
    async verify(checked: { numberOf: (slide: string) => Promise<string | null | undefined> }) {
      for (const [slide, position] of updated) requireValue(await checked.numberOf(slide) === String(position), "verify")
    },
    async numberOf(slide: string) {
      const file = bySlide.get(slide)
      return file && !unclaimed.has(file) ? numberField(await pkg.xml(file))?.textContent : undefined
    },
    finish() {
      if (unclaimed.size || overrides.length !== bySlide.size) pkg.notes.unreviewed = true
    },
  }
}
