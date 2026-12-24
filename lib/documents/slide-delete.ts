import { MAX_SOURCE_BYTES, requireValue, type EditableCopy } from "./model"
import { all, attribute, DRAW, first, openPackage, orderedParts, type PackageData, PPT, REL, RID } from "./xml-package"
import { validateReferences } from "./slide-duplicate"
import { firstNumber, notePosition } from "./powerpoint-notes"

const main = "ppt/presentation.xml", types = "[Content_Types].xml"
const app = "docProps/app.xml", core = "docProps/core.xml"
const rootRels = "_rels/.rels", mainRels = "ppt/_rels/presentation.xml.rels"
const page = /^ppt\/slides\/slide[1-9]\d*\.xml$/
const note = /^ppt\/notesSlides\/notesSlide[1-9]\d*\.xml$/
const preview = /^docProps\/thumbnail\.(jpeg|jpg|png)$/i
const image = /^ppt\/media\/[^/]+\.(png|jpeg|jpg|gif|bmp|emf|wmf|webp)$/i
const chart = /^ppt\/charts\/chart[1-9]\d*\.xml$/
const workbook = /^ppt\/embeddings\/[^/]+\.xlsx$/
const permitted = new Map<string, RegExp>([
  ["officeDocument", /^ppt\/presentation\.xml$/], ["extended-properties", /^docProps\/app\.xml$/],
  ["metadata/core-properties", /^docProps\/core\.xml$/], ["metadata/thumbnail", preview],
  ["slide", page], ["notesSlide", note], ["chart", chart], ["package", workbook], ["image", image],
  ["slideMaster", /^ppt\/slideMasters\/slideMaster\d+\.xml$/], ["slideLayout", /^ppt\/slideLayouts\/slideLayout\d+\.xml$/],
  ["notesMaster", /^ppt\/notesMasters\/notesMaster\d+\.xml$/], ["theme", /^ppt\/theme\/theme\d+\.xml$/],
  ["presProps", /^ppt\/presProps\.xml$/], ["viewProps", /^ppt\/viewProps\.xml$/],
  ["tableStyles", /^ppt\/tableStyles\.xml$/], ["printerSettings", /^ppt\/printerSettings\/printerSettings\d+\.bin$/],
])

function resolve(owner: string, target: string) {
  requireValue(target && !/[\\%?#:]/.test(target), "unsupported")
  const parts = target.startsWith("/") ? [] : owner.split("/").slice(0, -1)
  for (const step of target.replace(/^\//, "").split("/")) {
    requireValue(step && (step !== ".." || parts.length), "unsupported")
    if (step === "..") parts.pop()
    else if (step !== ".") parts.push(step)
  }
  return parts.join("/")
}

type Edge = { path: string; link: Element }
// Follow OPC links from the package root. Reject unsupported part types,
// dangling targets and detached files rather than guessing their ownership.
async function inventory(pkg: PackageData) {
  const graph = new Map<string, { file: string; edges: Edge[] }>()
  const names = new Set(pkg.names)
  for (const file of names) {
    if (!file.endsWith(".rels")) continue
    const owner = file === rootRels ? "" : file.replace(/(^|\/)_rels\/([^/]+)\.rels$/, "$1$2")
    requireValue(owner !== file && (!owner || names.has(owner) && owner.endsWith(".xml")) && !graph.has(owner), "unsupported")
    const root = (await pkg.xml(file)).documentElement
    const links = Array.from(root.children), ids = new Set<string>()
    const edges: Edge[] = []
    requireValue(root.localName === "Relationships", "unsupported")
    for (const link of links) {
      const id = link.getAttribute("Id"), type = link.getAttribute("Type") ?? ""
      const mode = link.getAttribute("TargetMode") ?? "Internal", target = link.getAttribute("Target") ?? ""
      requireValue(link.namespaceURI === REL && link.localName === "Relationship" && !link.children.length &&
        id && !ids.has(id), "unsupported")
      ids.add(id)
      if (mode === "External") {
        requireValue(type === RID + "/hyperlink" && /^(https?:\/\/|mailto:)/i.test(target), "unsupported")
        continue
      }
      const path = resolve(owner, target)
      const kind = type.startsWith(RID + "/") ? type.slice(RID.length + 1)
        : !owner && type.startsWith(REL + "/metadata/") ? type.slice(REL.length + 1) : ""
      requireValue(mode === "Internal" && names.has(path) && permitted.get(kind)?.test(path), "unsupported")
      edges.push({ path, link })
    }
    if (owner) {
      const doc = await pkg.xml(owner)
      const jumps = validateReferences(doc, links)
      const images = new Set(all(doc, DRAW, "blip").map(el => attribute(el, RID, "embed")))
      for (const { path, link } of edges) {
        const id = link.getAttribute("Id")!
        // An unused relationship must not keep a deleted page's private
        // image alive. Shared images must be embedded by each owning part.
        if (image.test(path)) requireValue(images.has(id), "unsupported")
        if (page.test(path) && owner !== main && !note.test(owner)) requireValue(jumps.has(id), "unsupported")
        if (note.test(path)) requireValue(page.test(owner), "unsupported")
        requireValue(!preview.test(path), "unsupported")
      }
    }
    graph.set(owner, { file, edges })
  }
  const reachable = () => {
    const kept = new Set([types])
    const pending = [""]
    while (pending.length) {
      const entry = graph.get(pending.pop()!)
      if (!entry) continue
      kept.add(entry.file)
      for (const { path, link } of entry.edges) {
        if (!link.parentElement || kept.has(path)) continue
        kept.add(path)
        pending.push(path)
      }
    }
    return kept
  }
  requireValue(reachable().size === names.size, "unsupported")
  return { edges: (part: string) => graph.get(part)?.edges ?? [], reachable }
}

async function clearCaches(pkg: PackageData, kept: Set<string>, deleted: XMLDocument, count: number) {
  if (kept.has(app)) {
    const doc = await pkg.xml(app)
    // Optional title and hyperlink vectors can be stale or localized. Never
    // carry the old titles forward when a presentation loses a page.
    for (const tag of ["HeadingPairs", "TitlesOfParts", "HLinks"]) {
      for (const entry of all(doc, "*", tag)) entry.remove()
    }
    const pages = first(doc, "*", "Slides"), notes = first(doc, "*", "Notes")
    if (pages) pages.textContent = String(count)
    if (notes) notes.textContent = String([...kept].filter(path => note.test(path)).length)
    pkg.changed.add(app)
  }
  if (kept.has(core)) {
    // The local writer sets the package title from the first slide.
    const title = first(await pkg.xml(core), "http://purl.org/dc/elements/1.1/", "title")
    if (title?.textContent && all(deleted, DRAW, "p").some(p =>
      all(p, DRAW, "t").map(t => t.textContent).join("").trim() === title.textContent!.trim())) {
      title.remove()
      pkg.changed.add(core)
    }
  }
}

export async function deleteSlide(bytes: ArrayBuffer, index: number) {
  const pkg = await openPackage(bytes, "presentation")
  const parts = await orderedParts(pkg, main)
  const source = parts[index]
  requireValue(Number.isInteger(index) && source && parts.length > 1 && parts.length <= 200, "invalidSlides")
  const doc = await pkg.xml(main), list = first(doc, PPT, "sldIdLst")
  const ids = new Set(parts.map(({ element }) => Number(element.getAttribute("id"))))
  requireValue(list && list.parentElement === doc.documentElement && list.children.length === parts.length &&
    ids.size === parts.length && [...ids].every(id => Number.isInteger(id) && id >= 256 && id < 2147483648) &&
    parts.every(part => part.element.parentElement === list && page.test(part.path)) &&
    !["sectionLst", "custShowLst", "modifyVerifier"].some(tag => first(doc, "*", tag)), "unsupported")
  if (pkg.zip.file("ppt/presProps.xml")) requireValue(!first(await pkg.xml("ppt/presProps.xml"), "*", "sldRg"), "unsupported")
  const slide = await pkg.xml(source.path)
  requireValue(!["timing", "transition", "oleObj", "control", "contentPart", "AlternateContent"]
    .some(tag => first(slide, "*", tag)), "unsupported")
  const { edges, reachable } = await inventory(pkg)
  const links = edges(main).filter(e => page.test(e.path))
  const selected = links.find(e => e.link.getAttribute("Id") === attribute(source.element, RID, "id"))
  requireValue(links.length === parts.length && selected?.path === source.path, "unsupported")
  const notes = edges(source.path).filter(e => note.test(e.path))
  requireValue(notes.length <= 1, "unsupported")
  source.element.remove()
  selected.link.remove()
  pkg.changed.add(main)
  pkg.changed.add(mainRels)
  for (const { path, link } of edges("")) if (preview.test(path)) {
    link.remove()
    pkg.changed.add(rootRels)
  }

  // If any surviving page or master points back into the removed slide
  // (directly or through a note), deletion must fail. Shared media stay.
  const kept = reachable()
  requireValue(!kept.has(source.path) && notes.every(e => !kept.has(e.path)), "unsupported")
  const removed = new Set(pkg.names.filter(name => !kept.has(name)))
  for (const path of removed) {
    requireValue(path === source.path || path === notes[0]?.path || path.endsWith(".rels") ||
      preview.test(path) || image.test(path) || chart.test(path) || workbook.test(path), "unsupported")
    pkg.zip.remove(path)
  }
  const declared = await pkg.xml(types)
  for (const item of all(declared, "*", "Override")) {
    requireValue(!/comment|person/i.test(item.getAttribute("ContentType") ?? ""), "unsupported")
    if (removed.has((item.getAttribute("PartName") ?? "").slice(1))) item.remove()
  }
  pkg.changed.add(types)
  const survivors = parts.filter(part => part !== source)
  await clearCaches(pkg, kept, slide, survivors.length)
  for (const [i, part] of survivors.entries()) {
    for (const { path } of edges(part.path)) if (note.test(path) &&
      notePosition(await pkg.xml(path), firstNumber(doc) + i)) pkg.changed.add(path)
  }
  const output = await pkg.build(false)
  requireValue(output.byteLength <= MAX_SOURCE_BYTES, "limit")
  const checked = await openPackage(output, "presentation")
  requireValue(checked.names.length === kept.size && checked.names.every(name => kept.has(name)), "verify")
  await inventory(checked)
  const order = await orderedParts(checked, main)
  requireValue(order.length === survivors.length && order.every((part, i) => part.path === survivors[i].path), "verify")
  return output
}

export function verifyDeletion(before: EditableCopy, after: EditableCopy, source: number) {
  const starts = before.slides, next = after.slides
  requireValue(starts && next && starts.length === next.length + 1 && !after.skipped && !after.unreviewedNotes, "verify")
  const removed = (starts[source + 1] ?? before.blocks.length) - starts[source]
  requireValue(after.blocks.length === before.blocks.length - removed, "verify")
  for (const [i, first] of next.entries()) {
    const prior = i < source ? i : i + 1
    const delta = i < source ? 0 : removed
    requireValue(first + delta === starts[prior] && after.speakerNotes?.get(first) === before.speakerNotes?.get(first + delta), "verify")
    for (let j = first; j < (next[i + 1] ?? after.blocks.length); j++) {
      const block = before.blocks[j + delta]
      const retained = { ...block, slide: i, location: block.location.replace(/^\d+/, String(i + 1)) }
      if (block.frame) retained.frame = { ...block.frame, anchor: block.frame.anchor - delta }
      if (block.speaker !== undefined) retained.speaker = first
      requireValue(JSON.stringify(retained) === JSON.stringify(after.blocks[j]), "verify")
    }
  }
  return after
}
