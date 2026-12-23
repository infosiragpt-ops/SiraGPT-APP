import { MAX_SCENE_SHAPES, MAX_SOURCE_BYTES, requireValue, type EditableCopy } from "./model"
import { all, first, openPackage, orderedParts, PPT, DRAW } from "./xml-package"
import { insertionTree, slideSize } from "./slide-frame"
import { equalBox, overlaps } from "./slide-position"
import { slideColors, validateItem, type SlideItem } from "./slide-item"

export function element(parent: Element, tag: string, attrs: Record<string, string | number> = {}) {
  const node = parent.ownerDocument.createElementNS(tag.startsWith("p:") ? PPT : DRAW, tag)
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value))
  parent.appendChild(node)
  return node
}

export function identity(slide: XMLDocument) {
  const used = new Set<number>()
  const names = new Set<string>()
  for (const prop of all(slide, PPT, "cNvPr")) {
    const raw = prop.getAttribute("id")
    requireValue(raw && /^\d{1,10}$/.test(raw) && Number(raw) <= 4294967295, "invalidSlides")
    used.add(Number(raw))
    names.add(prop.getAttribute("name") ?? "")
  }
  let id = 2
  while (used.has(id) || names.has("Sira " + id)) id++
  return { id: String(id), name: "Sira " + id }
}

function draw(tree: Element, item: SlideItem, props: { id: string; name: string }) {
  const { x, y, w, h } = item.box
  const isText = item.preset === "text"
  const color = slideColors[item.color]
  const shape = element(tree, "p:sp")
  // The root extension list, when present, must stay last. Never append
  // under a nested group or edit any relationship to make a simple shape.
  const extensions = Array.from(tree.children).filter(c => c.namespaceURI === PPT && c.localName === "extLst")
  requireValue(extensions.length <= 1, "invalidSlides")
  if (extensions.length) tree.insertBefore(shape, extensions[0])
  const nv = element(shape, "p:nvSpPr")
  element(nv, "p:cNvPr", props)
  element(nv, "p:cNvSpPr", isText ? { txBox: 1 } : {})
  element(nv, "p:nvPr")
  const spPr = element(shape, "p:spPr")
  const transform = element(spPr, "a:xfrm")
  element(transform, "a:off", { x, y })
  element(transform, "a:ext", { cx: w, cy: h })
  element(element(spPr, "a:prstGeom", { prst: isText ? "rect" : item.preset }), "a:avLst")
  if (isText) element(spPr, "a:noFill")
  else element(element(spPr, "a:solidFill"), "a:srgbClr", { val: color })
  element(element(spPr, "a:ln"), "a:noFill")
  element(spPr, "a:effectLst")
  const body = element(shape, "p:txBody")
  const inset = Math.min(Math.floor(w / 12), Math.floor(h / 10), 91440)
  element(element(body, "a:bodyPr", { wrap: "square", anchor: "ctr", lIns: inset, rIns: inset, tIns: 0, bIns: 0 }), "a:normAutofit")
  element(body, "a:lstStyle")
  const paragraph = element(body, "a:p")
  element(element(paragraph, "a:pPr", { algn: "ctr" }), "a:buNone")
  const run = element(paragraph, "a:r")
  const style = element(run, "a:rPr", { sz: item.size * 100 })
  element(element(style, "a:solidFill"), "a:srgbClr", { val: isText ? color : "FFFFFF" })
  element(style, "a:latin", { typeface: "Aptos" })
  element(run, "a:t").textContent = item.text
}

export async function insertSlideShape(bytes: ArrayBuffer, index: number, item: SlideItem) {
  const pkg = await openPackage(bytes, "presentation")
  const main = "ppt/presentation.xml"
  const doc = await pkg.xml(main)
  const page = slideSize(doc)
  const parts = await orderedParts(pkg, main)
  const part = parts[index]?.path
  requireValue(page && Number.isInteger(index) && part && /^ppt\/slides\/slide[1-9]\d*\.xml$/.test(part)
    && !first(doc, "*", "sectionLst") && !first(doc, PPT, "custShowLst") && !first(doc, PPT, "modifyVerifier"), "unsupported")
  validateItem(page, item)
  const slide = await pkg.xml(part)
  const tree = insertionTree(slide)
  requireValue(tree, "unsupported")
  const props = identity(slide)
  draw(tree, item, props)
  pkg.changed.add(part)
  const output = await pkg.build(false)
  requireValue(output.byteLength <= MAX_SOURCE_BYTES, "limit")
  return { part, id: props.id, bytes: output }
}

/** A new text paragraph can precede the slide's chart blocks. Identify
 * it by its native part and ID. Prove the existing projection is unchanged
 * everywhere else before moving overlays onto it. */
export function verifyInsertion(before: EditableCopy, deck: EditableCopy, slide: number, item: SlideItem,
  { part, id }: { part: string; id: string }) {
  const starts = before.slides, next = deck.slides
  requireValue(starts && next && starts.length === next.length && !deck.skipped && !deck.unreviewedNotes &&
    before.blocks.length + 1 === deck.blocks.length, "verify")
  const selected = deck.blocks.findIndex(b => b.frame?.part === part && b.frame.id === id)
  const added = deck.blocks[selected]
  requireValue(added && added.slide === slide && added.frame?.anchor === selected && equalBox(item.box, added.frame.box) &&
    added.text === item.text && added.kind === "slide", "verify")
  const scene = before.blocks.find(b => b.slide === slide && b.frame?.arrangement)?.frame?.arrangement
  if (scene?.photos?.length) {
    // The new shape is always appended above existing pictures. Do not
    // discard the diagram used to keep later positions safe.
    requireValue(scene.count + scene.fixed.length < MAX_SCENE_SHAPES, "limit")
    requireValue(item.caption === true || !scene.photos.some(p => overlaps(item.box, p.box)), "invalidSlides")
  }
  const shift = (i: number) => i >= selected ? i + 1 : i
  for (let i = 0; i < starts.length; i++) {
    requireValue(next[i] === starts[i] + Number(i > slide) &&
      deck.speakerNotes?.get(next[i]) === before.speakerNotes?.get(starts[i]), "verify")
  }
  for (const [i, block] of before.blocks.entries()) {
    const retained = { ...block }
    if (block.frame) {
      let { arrangement } = block.frame
      if (block.frame.part === part && arrangement) {
        // The inserted shape adds a text box, never a fixed obstacle.
        arrangement = arrangement.count + arrangement.fixed.length < MAX_SCENE_SHAPES
          ? { ...arrangement, count: arrangement.count + 1 } : undefined
      }
      retained.frame = { ...block.frame, anchor: shift(block.frame.anchor), arrangement }
    }
    if (block.speaker !== undefined) retained.speaker = next[block.slide!]
    requireValue(JSON.stringify(retained) === JSON.stringify(deck.blocks[shift(i)]), "verify")
  }
  return { deck, selected }
}
