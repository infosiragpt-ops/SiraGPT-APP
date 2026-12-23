import { wordPictureIndex, wordPictureXml } from "../../backend/src/services/document-editing/docx-picture-parts"
import { DocumentProblem, requireValue, type WordImage } from "./model"
import { all, attribute, DRAW, first, REL, RID, WORD, type PackageData } from "./xml-package"
import { embed } from "./office-picture-add"
import { hasWordPictures } from "./word-picture"
import { wordImageMaxWidth } from "./word-image"

const main = "word/document.xml"
const relations = "word/_rels/document.xml.rels"
const WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
const PIC = "http://schemas.openxmlformats.org/drawingml/2006/picture"

async function catalog(pkg: PackageData) {
  const docs = new Map<string, XMLDocument>()
  const names = [...new Set([...pkg.names, ...pkg.changed])]
  for (const part of names.filter(wordPictureXml)) docs.set(part, await pkg.xml(part))
  try {
    const graph = wordPictureIndex(names, (name: string) => docs.get(name))
    return { graph, docs }
  } catch { throw new DocumentProblem("protected") }
}

const namespaces = { w: WORD, wp: WP, pic: PIC, a: DRAW }

function child(parent: Element, prefix: keyof typeof namespaces, name: string, attributes: Record<string, string | number> = {}) {
  const node = parent.ownerDocument.createElementNS(namespaces[prefix], prefix + ":" + name)
  for (const [key, value] of Object.entries(attributes)) {
    if (prefix === "w") node.setAttributeNS(WORD, "w:" + key, String(value))
    else node.setAttribute(key, String(value))
  }
  parent.appendChild(node)
  return node
}

function insert(anchor: Element, spec: WordImage, ref: string, id: number) {
  const p = anchor.ownerDocument.createElementNS(WORD, "w:p")
  const props = child(p, "w", "pPr")
  child(props, "w", "spacing", { before: 0, after: 0, line: 240, lineRule: "auto" })
  child(props, "w", "ind", { left: 0, right: 0, firstLine: 0 })
  child(props, "w", "jc", { val: "center" })
  const drawing = child(child(p, "w", "r"), "w", "drawing")
  const frame = child(drawing, "wp", "inline", { distT: 0, distB: 0, distL: 0, distR: 0 })
  const cx = spec.widthMm * 36_000
  const size = { cx, cy: Math.round(cx * spec.source.height / spec.source.width) }
  requireValue(size.cy > 0, "limit")
  child(frame, "wp", "extent", size)
  const name = "Image " + id
  child(frame, "wp", "docPr", { id, name, descr: spec.alt })
  child(child(frame, "wp", "cNvGraphicFramePr"), "a", "graphicFrameLocks", { noChangeAspect: 1 })
  const data = child(child(frame, "a", "graphic"), "a", "graphicData", { uri: PIC })
  const pic = child(data, "pic", "pic")
  const nv = child(pic, "pic", "nvPicPr")
  child(nv, "pic", "cNvPr", { id, name, descr: spec.alt })
  child(nv, "pic", "cNvPicPr")
  const fill = child(pic, "pic", "blipFill")
  child(fill, "a", "blip").setAttributeNS(RID, "r:embed", ref)
  child(child(fill, "a", "stretch"), "a", "fillRect")
  const shape = child(pic, "pic", "spPr")
  const transform = child(shape, "a", "xfrm")
  child(transform, "a", "off", { x: 0, y: 0 })
  child(transform, "a", "ext", size)
  child(child(shape, "a", "prstGeom", { prst: "rect" }), "a", "avLst")
  anchor.after(p)
  return { p, id, size }
}

export async function insertWordImages(pkg: PackageData, images: ReadonlyMap<number, WordImage>,
  splits?: ReadonlyMap<number, readonly unknown[]>) {
  const doc = await pkg.xml(main)
  const links = pkg.zip.file(relations) || pkg.changed.has(relations)
    ? await pkg.xml(relations) : pkg.createPart(relations, REL, "Relationships")
  const { graph, docs } = await catalog(pkg)
  const taken = new Set<number>()
  for (const part of docs.values()) {
    for (const prop of all(part, WP, "docPr")) taken.add(Number(prop.getAttribute("id")))
  }
  let id = 0
  const entries = []
  for (const [index, spec] of images) {
    const target = pkg.targets[index]
    requireValue(target?.paragraph && spec.widthMm <= wordImageMaxWidth(target.block, spec.source), "protected")
    // Follow any new lines of this exact paragraph, never a text match.
    let anchor = target.paragraph
    for (let remaining = (splits?.get(index)?.length ?? 1) - 1; remaining > 0; remaining--) {
      const next = anchor.nextElementSibling
      requireValue(next?.namespaceURI === WORD && next.localName === "p", "verify")
      anchor = next
    }
    const { file, width, height } = spec.source
    const resource = embed(pkg, graph, doc, main, links, {
      bytes: await file.arrayBuffer(), extension: file.type === "image/png" ? "png" : "jpeg", width, height,
    })
    do { id++ } while (taken.has(id))
    entries.push({ ...insert(anchor, spec, resource.embed, id), ...resource, spec })
  }
  pkg.changed.add(main)
  const positions = new Map(all(doc, WORD, "p").map((p, i) => [p, i]))
  return {
    originalCount: graph.images.length,
    entries: entries.map(({ p, ...item }) => ({ ...item, at: positions.get(p)! })),
  }
}

type Plan = Awaited<ReturnType<typeof insertWordImages>>

// Reopen the final ZIP before download. Check native placement, accessible
// text, both frame sizes, owner-local relationship and exact file payload.
export async function verifyWordImages(pkg: PackageData, plan: Plan) {
  const doc = await pkg.xml(main)
  const { graph } = await catalog(pkg)
  requireValue(graph.images.length === plan.originalCount + plan.entries.length && await hasWordPictures(pkg), "verify")
  const paragraphs = all(doc, WORD, "p")
  for (const { at, id, spec, path, embed, size } of plan.entries) {
    const p = paragraphs[at]
    const pic = graph.images.find(row => row.part === main && row.paragraph === at && row.relId === embed)
    requireValue(p?.parentElement?.localName === "body" && p.previousElementSibling?.localName === "p" &&
      pic?.partName === path && !pic.floating && !pic.cropped && pic.name === spec.alt, "verify")
    const props = first(p, WP, "docPr")
    requireValue(props?.getAttribute("id") === String(id) && props.getAttribute("descr") === spec.alt, "verify")
    const ref = first(p, DRAW, "blip")
    requireValue(ref && attribute(ref, RID, "embed") === embed, "verify")
    for (const dims of [first(p, WP, "extent"), first(p, DRAW, "ext")]) {
      requireValue(dims?.getAttribute("cx") === String(size.cx) && dims.getAttribute("cy") === String(size.cy), "verify")
    }
    const saved = await pkg.zip.file(path)?.async("uint8array")
    const original = new Uint8Array(await spec.source.file.arrayBuffer())
    requireValue(saved && saved.length === original.length && saved.every((v, i) => v === original[i]), "verify")
    // Only the temporary verification tree is modified. Project back onto
    // the numbering used by the existing text, table and annotation checks.
    p.remove()
  }
  const locations = new Map(all(doc, WORD, "p").map((p, i) => [p, String(i + 1)]))
  for (const target of pkg.targets) {
    if (target.block.kind !== "paragraph") continue
    const location = target.paragraph && locations.get(target.paragraph)
    requireValue(location, "verify")
    target.block = { ...target.block, location }
  }
}
