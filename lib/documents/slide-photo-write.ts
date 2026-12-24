import { pictureIndex, pictureXml } from "../../backend/src/services/document-editing/pptx-picture-parts"
import { relFile, mime } from "../../backend/src/services/document-editing/office-picture-parts"
import { DocumentProblem, MAX_SOURCE_BYTES, requireValue, type EditableCopy, type SlideBox } from "./model"
import { DRAW, first, openPackage, orderedParts, PPT, RID, type PackageData } from "./xml-package"
import { insertionTree } from "./slide-frame"
import { element, identity } from "./slide-insert"
import { overlaps } from "./slide-position"
import { embed } from "./office-picture-add"
import { decodePicture } from "./office-picture"
import { changesPhotoFrame, photoScene, validatePhoto, type SlidePhotoChange } from "./slide-photo"

async function catalog(pkg: PackageData) {
  const xml = new Map<string, XMLDocument>()
  for (const name of pkg.names.filter(pictureXml)) xml.set(name, await pkg.xml(name))
  try { return pictureIndex(pkg.names, (name: string) => xml.get(name)) }
  catch { throw new DocumentProblem("protected") }
}

function addPhoto(tree: Element, props: { id: string; name: string }, rid: string) {
  const pic = element(tree, "p:pic")
  const nv = element(pic, "p:nvPicPr")
  element(nv, "p:cNvPr", props)
  element(element(nv, "p:cNvPicPr"), "a:picLocks", { noChangeAspect: 1 })
  element(nv, "p:nvPr")
  const fill = element(pic, "p:blipFill")
  element(fill, "a:blip").setAttributeNS(RID, "r:embed", rid)
  element(element(fill, "a:stretch"), "a:fillRect")
  const body = element(pic, "p:spPr")
  const frame = element(body, "a:xfrm")
  element(frame, "a:off")
  element(frame, "a:ext")
  element(element(body, "a:prstGeom", { prst: "rect" }), "a:avLst")
  return pic
}

export async function writePhoto(bytes: ArrayBuffer, doc: EditableCopy, slideId: number, request: SlidePhotoChange,
  boxes: ReadonlyMap<number, SlideBox>) {
  const scene = photoScene(doc.blocks, slideId, { value: new Map(), design: { marks: new Map(), slideBoxes: boxes } })
  requireValue(scene, "unsupported")
  validatePhoto(scene, request)
  const { box, target, alt } = request
  const placing = changesPhotoFrame(box, target)
  // A photo can use space freed by earlier text moves. Those moves must
  // travel with this structural edit, or resetting the overlay could
  // uncover a stale text position beneath the new picture.
  const committed = new Map<number, SlideBox>()
  if (placing) {
    for (const [i, move] of boxes) {
      const frame = doc.blocks[i]?.frame
      if (frame?.part === scene.part && overlaps(frame.box, box)) committed.set(i, move)
    }
  }
  if (committed.size) {
    const snapshot = await doc.save(new Map(), { marks: new Map(), slideBoxes: committed })
    bytes = await snapshot.arrayBuffer()
  }
  const pkg = await openPackage(bytes, "presentation")
  const main = "ppt/presentation.xml"
  const part = (await orderedParts(pkg, main))[slideId]?.path
  requireValue(part && part === scene.part && /^ppt\/slides\/slide[1-9]\d*\.xml$/.test(part), "invalidSlides")
  const slide = await pkg.xml(part)
  const tree = insertionTree(slide)
  requireValue(tree, "unsupported")
  const graph = await catalog(pkg)
  let id: string, path: string, pic: Element, source: Blob
  if (target) {
    const item = graph.images.find(image => image.part === part && image.editable && image.id === target.id)
    requireValue(item && /^(?:png|jpe?g)$/.test(item.extension) && !item.cropped, "unsupported")
    id = target.id
    path = item.partName
    pic = item.blip.parentElement.parentElement
    requireValue(pic.parentElement === tree && (alt !== target.alt || placing), "noContent")
    source = new Blob([await pkg.zip.file(path)!.async("arraybuffer")], { type: mime(item.extension) })
  } else source = request.file
  const decoded = await decodePicture(source)
  // Allow at most one native unit of rounding on each edge.
  requireValue(Math.abs(box.w * decoded.height - box.h * decoded.width) <= decoded.width + decoded.height,
    "invalidSlides")
  if (!target) {
    const props = identity(slide)
    const resource = embed(pkg, graph, slide, part, await pkg.xml(relFile(part)), decoded)
    path = resource.path
    id = props.id
    pic = addPhoto(tree, props, resource.embed)
  }
  first(pic!, PPT, "cNvPr")!.setAttribute("descr", alt)
  if (placing) {
    const off = first(pic!, DRAW, "off")!, ext = first(pic!, DRAW, "ext")!
    off.setAttribute("x", String(box.x))
    off.setAttribute("y", String(box.y))
    ext.setAttribute("cx", String(box.w))
    ext.setAttribute("cy", String(box.h))
  }
  pkg.changed.add(part)
  const result = await pkg.build(false)
  requireValue(result.byteLength <= MAX_SOURCE_BYTES, "limit")

  const checked = await openPackage(result, "presentation")
  const after = await catalog(checked)
  const inserted = after.images.find(image => image.part === part && image.id === id)
  requireValue(inserted?.editable && inserted.partName === path! &&
    (target || (!inserted.repeated && !inserted.shared)), "verify")
  const prior = target ? after.images : after.images.filter(image => image !== inserted)
  requireValue(prior.length === graph.images.length && prior.every((image, i) => {
    const old = graph.images[i]
    return old.part === image.part && old.id === image.id && old.relId === image.relId && old.partName === image.partName
  }), "verify")
  const saved = await checked.zip.file(path!)!.async("uint8array")
  requireValue(decoded.bytes.byteLength === saved.length &&
    new Uint8Array(decoded.bytes).every((value, i) => value === saved[i]), "verify")
  return { bytes: result, id: id!, part, committed }
}

export function verifyPhoto(doc: EditableCopy, deck: EditableCopy, request: SlidePhotoChange,
  { part, id, committed }: Awaited<ReturnType<typeof writePhoto>>) {
  requireValue(deck.presentationBytes && !deck.skipped && !deck.unreviewedNotes &&
    deck.blocks.length === doc.blocks.length && deck.slides?.length === doc.slides!.length &&
    doc.slides!.every((start, i) => deck.slides![i] === start &&
      deck.speakerNotes?.get(start) === doc.speakerNotes?.get(start)), "verify")
  for (const [i, block] of doc.blocks.entries()) {
    const retained = { ...block }
    if (block.frame?.part === part) {
      const scene = block.frame.arrangement!
      const layer = request.target?.layer ?? scene.count + scene.fixed.length + 2
      const nextPhoto = { id, box: request.box, alt: request.alt, layer }
      const fixed = scene.fixed.map(box => box === request.target?.box ? request.box : box)
      const photos = (scene.photos ?? []).map(p => request.target === p ? nextPhoto : p)
      if (!request.target) { fixed.push(request.box); photos.push(nextPhoto) }
      const { x, y, w, h } = committed.get(block.frame.anchor) ?? block.frame.box
      retained.frame = { ...block.frame, box: { x, y, w, h }, arrangement: { ...scene, fixed, photos } }
    }
    requireValue(JSON.stringify(retained) === JSON.stringify(deck.blocks[i]), "verify")
  }
  return deck
}
