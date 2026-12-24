import { MAX_SOURCE_BYTES, requireValue, type EditableCopy } from "./model"
import { firstNumber, notePosition } from "./powerpoint-notes"
import { all, attribute, DRAW, first, openPackage, orderedParts, type PackageData, PPT, REL, RID } from "./xml-package"

const main = "ppt/presentation.xml", types = "[Content_Types].xml"
const app = "docProps/app.xml"
const rels = (file: string) => file.replace(/([^/]+)$/, "_rels/$1.rels")
const serialize = (doc: XMLDocument) => new XMLSerializer().serializeToString(doc)
const kind = (link: Element) => link.getAttribute("Type")?.slice(RID.length + 1)
const slideName = /^ppt\/slides\/slide[1-9]\d*\.xml$/
const noteName = /^ppt\/notesSlides\/notesSlide[1-9]\d*\.xml$/
const chartName = /^ppt\/charts\/chart[1-9]\d*\.xml$/
const bookName = /^ppt\/embeddings\/[\p{L}\p{N}_. -]{1,120}\.xlsx$/u

function target(link: Element) {
  const value = link.getAttribute("Target") || ""
  const path = value.startsWith("/ppt/") ? value.slice(1) : value.startsWith("../") ? "ppt/" + value.slice(3) : ""
  requireValue(path && !/[/\\]\.\.?[/\\]|[\\%?#:]/.test(path) &&
    (!link.hasAttribute("TargetMode") || link.getAttribute("TargetMode") === "Internal"), "unsupported")
  return path
}

function relationships(doc: XMLDocument) {
  const items = Array.from(doc.documentElement.children)
  const ids = new Set<string>()
  for (const item of items) {
    const id = item.getAttribute("Id")
    requireValue(item.namespaceURI === REL && item.localName === "Relationship" &&
      item.getAttribute("Type")?.startsWith(RID + "/") && id && !ids.has(id), "unsupported")
    ids.add(id)
  }
  return items
}

function only(links: Element[], type: string) {
  const found = links.filter(link => kind(link) === type)
  requireValue(found.length === 1, "unsupported")
  return found[0]
}

export function validateReferences(doc: XMLDocument, links: Element[]) {
  const ids = new Map(links.map(link => [link.getAttribute("Id"), kind(link)]))
  const jumps = new Set<string>()
  for (const el of all(doc, "*", "*")) {
    for (const attr of Array.from(el.attributes)) {
      if (attr.namespaceURI === RID) requireValue(ids.has(attr.value), "unsupported")
    }
    if (el.namespaceURI === DRAW && el.getAttribute("action") === "ppaction://hlinksldjump" &&
      ["hlinkClick", "hlinkHover", "hlinkMouseOver"].includes(el.localName)) {
      const id = attribute(el, RID, "id")
      requireValue(ids.get(id) === "slide", "unsupported")
      jumps.add(id)
    }
  }
  return jumps
}

function newNames(pkg: PackageData, declared: XMLDocument) {
  const used = new Set(pkg.names.map(s => s.normalize("NFC").toLowerCase()))
  for (const part of all(declared, "*", "Override")) {
    const path = part.getAttribute("PartName")
    if (path) used.add(path.slice(1).normalize("NFC").toLowerCase())
  }
  return (stem: string, suffix = ".xml") => {
    for (let i = 1; i <= 10_000; i++) {
      const path = "ppt/" + stem + i + suffix
      if (used.has(path.toLowerCase()) || used.has(rels(path).toLowerCase())) continue
      used.add(path.toLowerCase())
      used.add(rels(path).toLowerCase())
      return path
    }
    throw new Error("No available part name")
  }
}

function copyType(doc: XMLDocument, from: string, to: string) {
  const parts = all(doc, "*", "Override").filter(el => el.getAttribute("PartName") === "/" + from)
  if (!parts.length && bookName.test(from)) return // validated XLSX default in presentationCharts
  requireValue(parts.length === 1 && parts[0].parentElement === doc.documentElement, "unsupported")
  const clone = parts[0].cloneNode(true) as Element
  clone.setAttribute("PartName", "/" + to)
  doc.documentElement.appendChild(clone)
}

// Shape ids and local relationship ids are scoped to the slide. Office's
// creation ids and field ids instead identify the object across copies.
function freshIds(doc: XMLDocument) {
  for (const el of all(doc, "*", "creationId")) {
    if (el.hasAttribute("val")) {
      const v = new Uint32Array(1)
      crypto.getRandomValues(v)
      el.setAttribute("val", String(v[0]))
    } else if (el.hasAttribute("id")) el.setAttribute("id", "{" + crypto.randomUUID().toUpperCase() + "}")
    else requireValue(false, "unsupported")
  }
  for (const field of all(doc, DRAW, "fld")) field.setAttribute("id", "{" + crypto.randomUUID().toUpperCase() + "}")
}

// docProps is an optional cache. Only rewrite the slide-title range when
// the pair counts and vector size agree. Leave font and theme names intact.
async function properties(pkg: PackageData, before: number, order: readonly number[], withNotes = false) {
  if (!pkg.zip.file(app)) return
  const doc = await pkg.xml(app)
  const count = first(doc, "*", "Slides"), notes = first(doc, "*", "Notes")
  if (count) count.textContent = String(order.length)
  if (withNotes && notes && /^\d+$/.test(notes.textContent || "")) notes.textContent = String(Number(notes.textContent) + 1)
  const titles = first(doc, "*", "TitlesOfParts")?.firstElementChild
  const pairs = first(doc, "*", "HeadingPairs")?.firstElementChild
  if (titles && pairs?.children.length && pairs.children.length % 2 === 0) {
    const groups = Array.from(pairs.children)
    const counts = groups.filter((_, i) => i % 2 === 1).map(el => Number(el.textContent))
    const n = titles.children.length
    const titleCount = groups.at(-1)?.firstElementChild
    if (/^(slide titles|títulos de diapositivas)$/i.test(groups.at(-2)?.textContent || "") &&
      titleCount && counts.at(-1) === before && counts.every(v => Number.isSafeInteger(v) && v >= 0) &&
      counts.reduce((a, b) => a + b, 0) === n && Number(titles.getAttribute("size")) === n) {
      const entries = Array.from(titles.children).slice(n - before)
      entries.forEach(item => item.remove())
      order.forEach((source, i) => {
        const cloned = entries[source].cloneNode(true) as Element
        if (cloned.textContent === "Slide " + (source + 1)) cloned.textContent = "Slide " + (i + 1)
        titles.appendChild(cloned)
      })
      titles.setAttribute("size", String(titles.children.length))
      titleCount.textContent = String(order.length)
    }
  }
  pkg.changed.add(app)
}

export async function refreshSlideOrder(pkg: PackageData, order: readonly number[]) {
  await properties(pkg, order.length, order)
}

// Append the native parts. The existing order projection places the
// copy next to the source, preserving all original block and note indices.
export async function duplicateSlide(bytes: ArrayBuffer, index: number) {
  const pkg = await openPackage(bytes, "presentation")
  const doc = await pkg.xml(main)
  const parts = await orderedParts(pkg, main)
  const source = parts[index]
  requireValue(Number.isInteger(index) && source && slideName.test(source.path) && parts.length < 200 &&
    !first(doc, "*", "sectionLst") && !first(doc, PPT, "custShowLst") && !first(doc, PPT, "modifyVerifier"), "unsupported")
  const list = first(doc, PPT, "sldIdLst")
  requireValue(list && list.parentElement === doc.documentElement && list.children.length === parts.length &&
    parts.every(part => part.element.parentElement === list), "unsupported")

  const declared = await pkg.xml(types)
  const allocate = newNames(pkg, declared)
  const added = allocate("slides/slide")
  const slide = await pkg.xml(source.path)
  const sourceLinks = await pkg.xml(rels(source.path))
  const links = relationships(sourceLinks)
  requireValue(slide.documentElement.namespaceURI === PPT && slide.documentElement.localName === "sld" &&
    !/^(0|false)$/i.test(slide.documentElement.getAttribute("show") || "") &&
    !["timing", "transition", "oleObj", "control", "contentPart", "AlternateContent"].some(name => first(slide, "*", name)), "unsupported")
  const jumps = validateReferences(slide, links)
  only(links, "slideLayout")
  // A direct jump is a slide relationship, not an external hyperlink.
  // The copy lives in the same folder. Preserve the actual destination
  // part even if its number no longer matches the displayed position.
  const destinations = new Set(parts.map(part => part.path))
  let withNotes = false
  const write = (path: string, value: XMLDocument | Uint8Array) =>
    pkg.zip.file(path, value instanceof Uint8Array ? value : serialize(value), { compression: "DEFLATE", createFolders: false })
  for (const link of links) {
    const type = kind(link)
    if (type === "slide") {
      const match = /^(?:\.\/|\.\.\/slides\/|\/ppt\/slides\/)?(slide[1-9]\d*\.xml)$/.exec(link.getAttribute("Target") || "")
      requireValue(match && destinations.has("ppt/slides/" + match[1]) && jumps.has(link.getAttribute("Id")!) &&
        (!link.hasAttribute("TargetMode") || link.getAttribute("TargetMode") === "Internal"), "unsupported")
      continue
    }
    if (type === "hyperlink") {
      requireValue(link.getAttribute("TargetMode")?.toLowerCase() === "external" &&
        /^(https?:\/\/|mailto:)/i.test(link.getAttribute("Target") || ""), "unsupported")
      continue
    }
    const path = target(link)
    requireValue(pkg.zip.file(path), "unsupported")
    if (type === "slideLayout") {
      requireValue(/^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(path), "unsupported")
    } else if (type === "image") {
      requireValue(/^ppt\/media\/[^/]+\.(png|jpeg|jpg|gif|bmp|emf|wmf|webp)$/i.test(path), "unsupported")
    } else if (type === "notesSlide") {
      requireValue(!withNotes && noteName.test(path), "unsupported")
      withNotes = true
      const notes = await pkg.xml(path)
      const back = await pkg.xml(rels(path))
      const refs = relationships(back)
      validateReferences(notes, refs)
      const master = target(only(refs, "notesMaster"))
      const owner = only(refs, "slide")
      requireValue(refs.length === 2 && target(owner) === source.path &&
        /^ppt\/notesMasters\/notesMaster\d+\.xml$/.test(master) && pkg.zip.file(master), "unsupported")
      const duplicate = allocate("notesSlides/notesSlide")
      copyType(declared, path, duplicate)
      owner.setAttribute("Target", "../" + added.slice(4))
      link.setAttribute("Target", "../" + duplicate.slice(4))
      freshIds(notes)
      notePosition(notes, firstNumber(doc) + parts.length)
      write(duplicate, notes)
      write(rels(duplicate), back)
    } else if (type === "chart") {
      requireValue(chartName.test(path), "unsupported")
      const chart = await pkg.xml(path)
      const related = await pkg.xml(rels(path))
      const refs = relationships(related)
      validateReferences(chart, refs)
      const embedded = only(refs, "package")
      const book = target(embedded)
      requireValue(refs.length === 1 && bookName.test(book) && pkg.chartBooks.includes(book), "unsupported")
      const newChart = allocate("charts/chart")
      const newBook = allocate("embeddings/Workbook", ".xlsx")
      copyType(declared, path, newChart)
      copyType(declared, book, newBook)
      link.setAttribute("Target", "../" + newChart.slice(4))
      embedded.setAttribute("Target", "../" + newBook.slice(4))
      freshIds(chart)
      write(newChart, chart)
      write(rels(newChart), related)
      write(newBook, await pkg.zip.file(book)!.async("uint8array"))
    } else requireValue(false, "unsupported")
  }

  freshIds(slide)
  copyType(declared, source.path, added)
  write(added, slide)
  write(rels(added), sourceLinks)
  pkg.changed.add(types)

  const presLinks = await pkg.xml(rels(main))
  const relationshipsList = relationships(presLinks)
  const sourceLink = relationshipsList.find(item => item.getAttribute("Id") === attribute(source.element, RID, "id"))
  requireValue(sourceLink && kind(sourceLink) === "slide" && relationshipsList.filter(item => kind(item) === "slide").length === parts.length, "unsupported")
  const ids = new Set(relationshipsList.map(item => item.getAttribute("Id")))
  let r = 1
  while (ids.has("rId" + r)) r++
  const rid = "rId" + r
  const link = sourceLink.cloneNode(false) as Element
  link.setAttribute("Id", rid)
  link.setAttribute("Target", added.slice(4))
  presLinks.documentElement.appendChild(link)
  const numeric = new Set(parts.map(p => Number(p.element.getAttribute("id"))))
  requireValue(numeric.size === parts.length && Array.from(numeric).every(n =>
    Number.isInteger(n) && n >= 256 && n < 2147483648), "unsupported")
  let id = 256
  while (numeric.has(id)) id++
  const node = source.element.cloneNode(false) as Element
  node.setAttribute("id", String(id))
  node.setAttributeNS(RID, "r:id", rid)
  list.appendChild(node)
  pkg.changed.add(main)
  pkg.changed.add(rels(main))
  await properties(pkg, parts.length, [...parts.map(p => p.index), index], withNotes)
  const output = await pkg.build(false)
  requireValue(output.byteLength <= MAX_SOURCE_BYTES, "limit")
  return output
}

export function verifyDuplicate(before: EditableCopy, after: EditableCopy, source: number) {
  const first = before.slides?.[source]
  const count = before.slides?.length
  requireValue(first !== undefined && count && after.slides?.length === count + 1 &&
    after.slides[count] === before.blocks.length && !after.skipped && !after.unreviewedNotes, "verify")
  const end = before.slides?.[source + 1] ?? before.blocks.length
  requireValue(after.blocks.length === before.blocks.length + end - first, "verify")
  for (const [i, block] of before.blocks.entries()) {
    requireValue(JSON.stringify(after.blocks[i]) === JSON.stringify(block), "verify")
  }
  for (const [i, note] of before.speakerNotes ?? []) requireValue(after.speakerNotes?.get(i) === note, "verify")
  const shift = before.blocks.length - first
  requireValue(after.speakerNotes?.get(first + shift) === before.speakerNotes?.get(first), "verify")
  for (let i = first; i < end; i++) {
    const original = before.blocks[i], clone = after.blocks[i + shift]
    requireValue(clone.text === original.text && clone.slide === count && clone.kind === original.kind &&
      clone.location === original.location.replace(/^\d+/, String(count + 1)) &&
      clone.styleable === original.styleable && Boolean(clone.frame) === Boolean(original.frame) &&
      Boolean(clone.plot) === Boolean(original.plot), "verify")
    if (original.frame) requireValue(clone.frame && clone.frame.part !== original.frame.part &&
      clone.frame.anchor === original.frame.anchor + shift && clone.frame.id === original.frame.id &&
      JSON.stringify(original.frame.box) === JSON.stringify(clone.frame.box), "verify")
    if (original.plot) requireValue(clone.plot && clone.plot.id !== original.plot.id &&
      clone.plot.ref === original.plot.ref && clone.plot.type === original.plot.type, "verify")
  }
  return after
}
