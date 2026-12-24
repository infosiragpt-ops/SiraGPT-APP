import { MAX_SCENE_SHAPES, requireValue, type SlideBox, type SlidePhoto, type SlideFrame, type SlidePlacement } from "./model"
import { all, first, DRAW, PPT, REL, RID, type PackageData } from "./xml-package"
import { equalBox, requirePlacement, MAX_BOXES, slideBounds } from "./slide-position"

type Size = Pick<SlideFrame, "width" | "height">
const integer = (value: string | null) => value && /^(0|[1-9]\d{0,9})$/.test(value) ? Number(value) : NaN
const is = (node: Element | null, ns: string, tag: string) => node?.namespaceURI === ns && node.localName === tag
function child(parent: Element | undefined | null, ns: string, name: string) {
  if (!parent) return
  const matches = Array.from(parent.children).filter(e => is(e, ns, name))
  if (matches.length === 1) return matches[0]
}

export function slideSize(doc: XMLDocument): Size | undefined {
  const size = child(doc.documentElement, PPT, "sldSz")
  if (!size) return
  const width = integer(size.getAttribute("cx")), height = integer(size.getAttribute("cy"))
  // OOXML ST_SlideSizeCoordinate covers slides of 1 to 56 inches.
  if ([width, height].every(n => n >= 914400 && n <= 51206400)) return { width, height }
}

function isSet(element: Element, key: string) {
  return element.hasAttribute(key) && !/^(0|false|off)$/i.test(element.getAttribute(key)!)
}

// Index each object's own nonvisual properties once. Descendants inherit
// visibility from groups, but a hidden sibling must not hide the entire tree.
export function slideRestrictions(doc: XMLDocument) {
  const hidden = new Set<Element>(), locked = new Set<Element>()
  for (const props of all(doc, PPT, "cNvPr")) {
    const owner = props.parentElement?.parentElement // nvSpPr, nvGrpSpPr, nvGraphicFramePr, ...
    if (owner && isSet(props, "hidden")) hidden.add(owner)
  }
  for (const lock of all(doc, DRAW, "spLocks")) {
    const owner = lock.parentElement?.parentElement?.parentElement // cNvSpPr / nvSpPr / sp
    if (owner && isSet(lock, "noTextEdit")) locked.add(owner)
  }
  return (target: Element) => {
    if (!hidden.size && !locked.size) return
    let protectedText = false
    for (let item: Element | null = target; item; item = item.parentElement) {
      if (hidden.has(item)) return "hidden"
      if (locked.has(item)) protectedText = true
    }
    if (protectedText) return "locked"
  }
}

function lockedGeometry(shape: Element) {
  return all(shape, DRAW, "spLocks").some(lock => lock.children.length ||
    Array.from(lock.attributes).some(attr => attr.name !== "noTextEdit" && isSet(lock, attr.name)))
}

function transformed(frame: Element) {
  return ["rot", "flipH", "flipV"].some(key => isSet(frame, key))
}

// Only direct children of an identity slide tree use slide coordinates.
// Some writers explicitly emit a zero top-level group transform.
function unitTransform(tree: Element) {
  const group = child(tree, PPT, "grpSpPr")
  const properties = child(tree, PPT, "nvGrpSpPr")
  if (!group || !properties || first(properties, DRAW, "grpSpLocks")) return false
  const frames = all(group, DRAW, "xfrm")
  if (!frames.length) return true
  const frame = child(group, DRAW, "xfrm")
  if (frames.length !== 1 || !frame || transformed(frame)) return false
  return [["off", "chOff", "x", "y"], ["ext", "chExt", "cx", "cy"]].every(([a, b, ...keys]) => {
    const outer = child(frame, DRAW, a), inner = child(frame, DRAW, b)
    return outer && inner && keys.every(key => integer(outer.getAttribute(key)) === integer(inner.getAttribute(key)))
  })
}

function geometry(shape: Element) {
  const props = child(shape, PPT, "spPr")
  const transform = child(props, DRAW, "xfrm")
  if (!transform || transformed(transform)) return
  const off = child(transform, DRAW, "off"), ext = child(transform, DRAW, "ext")
  if (!off || !ext || transform.children.length !== 2) return
  return { off, ext }
}

function descriptor(shape: Element, part: string, size: Size, ids: Map<string, number>) {
  const nv = child(shape, PPT, "nvSpPr")
  const properties = child(nv, PPT, "cNvPr")
  const id = properties?.getAttribute("id")
  if (!properties || !id || !(integer(id) > 0) || ids.get(id) !== 1 || isSet(properties, "hidden") ||
    !child(nv, PPT, "cNvSpPr") || lockedGeometry(shape) || first(shape, PPT, "ph") ||
    first(shape, DRAW, "custGeom") || first(shape, "*", "AlternateContent")) return
  const body = child(shape, PPT, "txBody")
  const settings = child(body, DRAW, "bodyPr")
  if (!body || !settings || isSet(settings, "rot") || !/^(horz)?$/.test(settings.getAttribute("vert") || "") ||
    first(body, DRAW, "spAutoFit") || first(body, DRAW, "fld") || first(body, DRAW, "br")) return
  const rect = geometry(shape)
  if (!rect) return
  const { off, ext } = rect
  const box = {
    x: integer(off.getAttribute("x")), y: integer(off.getAttribute("y")),
    w: integer(ext.getAttribute("cx")), h: integer(ext.getAttribute("cy")),
  }
  try { slideBounds(size, box) } catch { return }
  const name = (properties.getAttribute("name") || "").slice(0, 120)
  return { part, ...size, id, name, box }
}

/** Only top-level shapes on an untransformed, static slide can be
 * positioned safely in native slide coordinates. */
export function insertionTree(slide: XMLDocument) {
  const root = slide.documentElement
  if (root.namespaceURI !== PPT || root.localName !== "sld" || /^(0|false|off)$/i.test(root.getAttribute("show") || "")) return
  const tree = child(child(root, PPT, "cSld"), PPT, "spTree")
  if (!tree || !unitTransform(tree) || ["timing", "oleObj", "control", "contentPart", "AlternateContent"].some(
    name => first(slide, "*", name))) return
  return tree
}

// Multi-selection needs to account for template artwork as well as all
// shapes in the slide. Cache only inside the current package inspection.
export function plainSlideLayout(pkg: PackageData) {
  const checked = new Map<string, boolean>()
  async function inspect(part: string, kind: "slideLayout" | "slideMaster"): Promise<boolean> {
    const rels = await pkg.xml(part.replace(/([^/]+)$/, "_rels/$1.rels"))
    const links = all(rels, REL, "Relationship").filter(link => link.getAttribute("Type") === RID + "/" + kind)
    if (links.length !== 1 || (links[0].getAttribute("TargetMode") ?? "Internal") !== "Internal") return false
    const target = links[0].getAttribute("Target") ?? ""
    const path = target.replace(/^(?:\.\.\/|\/ppt\/)/, "ppt/")
    if (!new RegExp("^ppt/" + kind + "s/" + kind + "[1-9]\\d*\\.xml$").test(path) || path === target) return false
    if (checked.has(path)) return checked.get(path)!
    checked.set(path, false)
    const doc = await pkg.xml(path)
    const root = doc.documentElement
    const tree = child(child(root, PPT, "cSld"), PPT, "spTree")
    if (!is(root, PPT, kind === "slideLayout" ? "sldLayout" : "sldMaster") || !tree ||
      ["timing", "AlternateContent", "control"].some(tag => first(doc, "*", tag))) return false
    // Uninstantiated placeholders in blank layouts are instructions, not
    // slide objects. A local placeholder will fail the frame count below.
    for (const item of Array.from(tree.children)) {
      if (is(item, PPT, "nvGrpSpPr") || is(item, PPT, "grpSpPr")) continue
      if (!is(item, PPT, "sp") || !child(child(child(item, PPT, "nvSpPr"), PPT, "nvPr"), PPT, "ph")) return false
    }
    const ok = kind === "slideMaster" || await inspect(path, "slideMaster")
    checked.set(path, ok)
    return ok
  }
  return async (part: string) => {
    try { return await inspect(part, "slideLayout") }
    catch { return false } // Unknown template. Keep the single-object tools.
  }
}

/** Only a plain, independent raster frame can participate in the
 * positioning diagram. No placeholder, crop, link, layer, rotation,
 * alternate media or editing lock may be lost by moving the picture. */
function simplePhoto(shape: Element, box: SlideBox, ids: Map<string, number>) {
  const nv = child(shape, PPT, "nvPicPr"), props = child(nv, PPT, "cNvPr")
  const kind = child(nv, PPT, "cNvPicPr"), extra = child(nv, PPT, "nvPr")
  const id = props?.getAttribute("id") || ""
  const fill = child(shape, PPT, "blipFill"), blip = child(fill, DRAW, "blip")
  const stretch = child(fill, DRAW, "stretch"), rect = child(stretch, DRAW, "fillRect")
  const geom = child(child(shape, PPT, "spPr"), DRAW, "prstGeom")
  if (!props || isSet(props, "hidden") || !kind || !extra || !blip || !rect || !geom || !(integer(id) > 0) || ids.get(id) !== 1 ||
    props.children.length || extra.children.length || kind.children.length > 1 ||
    shape.children.length !== 3 || nv!.children.length !== 3 || fill!.children.length !== 2 ||
    !blip.getAttributeNS(RID, "embed") || blip.hasAttributeNS(RID, "link") || blip.children.length ||
    stretch!.children.length !== 1 || rect.attributes.length || rect.children.length ||
    geom.getAttribute("prst") !== "rect" || geom.parentElement!.children.length !== 2) return
  const lock = child(kind, DRAW, "picLocks")
  if (kind.children.length && (!lock || lock.children.length ||
    Array.from(lock.attributes).some(a => a.name !== "noChangeAspect"))) return
  return { id, box, alt: props.getAttribute("descr") ?? "" }
}

function diagram(slide: XMLDocument, size: Size, ids: Map<string, number>): SlideFrame["arrangement"] {
  const tree = insertionTree(slide)
  if (!tree || tree.children.length > MAX_SCENE_SHAPES + 2) return
  const fixed: SlideBox[] = [], photos: SlidePhoto[] = []
  let count = 0
  for (const [layer, shape] of Array.from(tree.children).entries()) {
    if (is(shape, PPT, "nvGrpSpPr") || is(shape, PPT, "grpSpPr")) continue
    const picture = is(shape, PPT, "pic")
    if (!picture && !is(shape, PPT, "sp")) return
    if (!picture && first(shape, PPT, "txBody")) { count++; continue }
    // Decorative bars and bullets in locally generated presentations have
    // native coordinates but no text. Reserve their entire bounding boxes.
    const properties = child(child(shape, PPT, picture ? "nvPicPr" : "nvSpPr"), PPT, "cNvPr")
    const rect = geometry(shape)
    if (!properties || isSet(properties, "hidden") || !rect || first(shape, PPT, "ph") || first(shape, DRAW, "custGeom")) return
    const box = {
      x: integer(rect.off.getAttribute("x")), y: integer(rect.off.getAttribute("y")),
      w: integer(rect.ext.getAttribute("cx")), h: integer(rect.ext.getAttribute("cy")),
    }
    if (![box.x, box.y, box.w, box.h].every(Number.isSafeInteger) || box.w <= 0 || box.h <= 0 ||
      box.x + box.w > size.width || box.y + box.h > size.height) return
    if (picture) {
      const photo = simplePhoto(shape, box, ids)
      if (!photo) return
      photos.push({ ...photo, layer })
    }
    fixed.push(box)
  }
  if (count) return photos.length ? { count, fixed, photos } : { count, fixed }
}

// All visible paragraphs in a box share its first absolute block index.
// Neither a search result index nor text equality is a shape identity.
export function frameReader(slide: XMLDocument, part: string, size?: Size, plainLayout = false) {
  const tree = child(child(slide.documentElement, PPT, "cSld"), PPT, "spTree")
  if (!size || !tree || first(slide, PPT, "timing") || !unitTransform(tree)) return
  const ids = new Map<string, number>()
  for (const node of all(slide, PPT, "cNvPr")) {
    const id = (node.getAttribute("id") ?? "").replace(/^0+(?=\d)/, "")
    ids.set(id, (ids.get(id) ?? 0) + 1)
  }
  const arrangement = plainLayout ? diagram(slide, size, ids) : undefined
  const layers = new Map(Array.from(tree.children, (element, i) => [element, i]))
  const known = new Map<Element, SlideFrame | undefined>()
  return (paragraph: Element, index: number) => {
    const body = paragraph.parentElement, shape = body?.parentElement
    if (!shape || !is(body, PPT, "txBody") || !is(shape, PPT, "sp") || shape.parentElement !== tree) return
    if (!known.has(shape)) {
      const box = descriptor(shape, part, size, ids)
      known.set(shape, box && { ...box, anchor: index, layer: layers.get(shape)!, arrangement })
    }
    return known.get(shape)
  }
}

// Recompute identity on the fresh XML snapshot. Update only four attributes
// of an already supported shape, without touching its runs or relationships.
export function writeFrames(pkg: PackageData, changes: ReadonlyMap<number, SlidePlacement>) {
  requireValue(changes.size <= MAX_BOXES, "limit")
  for (const [index, next] of changes) {
    const target = pkg.targets[index]
    const frame = target?.block.frame
    requireValue(frame && frame.anchor === index, "unsupported")
    requirePlacement(frame, next)
    const shape = target.paragraph?.parentElement?.parentElement
    requireValue(shape && is(shape, PPT, "sp"), "unsupported")
    const rect = geometry(shape)
    requireValue(rect && child(child(shape, PPT, "nvSpPr"), PPT, "cNvPr")?.getAttribute("id") === frame.id, "unsupported")
    rect.off.setAttribute("x", String(next.x))
    rect.off.setAttribute("y", String(next.y))
    rect.ext.setAttribute("cx", String(next.w))
    rect.ext.setAttribute("cy", String(next.h))
    pkg.changed.add(frame.part)
  }
}

export function verifyFrame(before: SlideFrame | undefined, after: SlideFrame | undefined,
  changes: ReadonlyMap<number, SlideBox>, order?: readonly number[]) {
  if (!before && !after) return
  requireValue(before && after && before.part === after.part && before.id === after.id && before.layer === after.layer &&
    (order?.[after.anchor] ?? after.anchor) === before.anchor &&
    before.width === after.width && before.height === after.height &&
    equalBox(changes.get(before.anchor) ?? before.box, after.box), "verify")
}
