import { checkText, MAX_SOURCE_BYTES, requireValue, type TextBlock, type WordImage, type WordPhoto } from "./model"
import { designReview, type Review } from "./history"
import { decodePicture, PICTURE_LIMITS } from "./office-picture"
import { attribute, first, WORD } from "./xml-package"

// Each review snapshot shares the same immutable, locally decoded file.
// A caller cannot substitute new bytes or claim a different aspect ratio.
const approved = new WeakSet<WordPhoto>()

export async function prepareWordPhoto(input: Blob): Promise<WordPhoto> {
  const { bytes, extension, width, height } = await decodePicture(input)
  const file = new Blob([bytes], { type: "image/" + extension })
  const source = Object.freeze({ file, width, height })
  approved.add(source)
  return source
}

function printable(section: Element) {
  const size = first(section, WORD, "pgSz"), margins = first(section, WORD, "pgMar")
  if (!size || !margins || first(section, WORD, "sectPrChange")) return
  const columns = first(section, WORD, "cols")
  if (columns && (Number(attribute(columns, WORD, "num") || 1) !== 1 || first(columns, WORD, "col"))) return
  const twips = (el: Element, key: string, fallback = NaN) => {
    const raw = attribute(el, WORD, key)
    return !raw ? fallback : /^\d{1,5}$/.test(raw) ? Number(raw) : NaN
  }
  const pageWidth = twips(size, "w"), pageHeight = twips(size, "h")
  if (pageWidth > 31680 || pageHeight > 31680) return
  const gutter = twips(margins, "gutter", 0)
  const width = pageWidth - twips(margins, "left") - twips(margins, "right") - gutter
  // A gutter may move to the top. Leave one line of vertical room for the
  // inline marker and never infer missing page dimensions from a locale.
  const height = pageHeight - gutter - 360 - Math.max(twips(margins, "top"), twips(margins, "header", 0)) -
    Math.max(twips(margins, "bottom"), twips(margins, "footer", 0))
  const mm = (v: number) => Math.floor(v * 25.4 / 1440)
  if (mm(width) > 0 && mm(height) > 0) return Object.freeze({ width: mm(width), height: mm(height) })
}

// Word describes a section at its END. Keep each body paragraph tied to
// its own section, including in mixed portrait and landscape documents.
export function wordImageAreas(doc: XMLDocument) {
  const areas = new WeakMap<Element, NonNullable<TextBlock["wordImageArea"]>>()
  const body = first(doc, WORD, "body")
  if (body?.parentElement !== doc.documentElement) return areas
  let area: ReturnType<typeof printable>
  for (const el of Array.from(body.children).reverse()) {
    if (el.namespaceURI !== WORD) continue
    if (el.localName === "sectPr") area = printable(el)
    if (el.localName !== "p") continue
    const section = first(el, WORD, "sectPr")
    if (section) area = printable(section)
    else if (area) areas.set(el, area)
  }
  return areas
}

export function wordImageMaxWidth(block: TextBlock, source: WordPhoto) {
  const area = block?.wordImageArea
  requireValue(area && block.tableAnchor && !block.protectedText && !block.tracking && !block.revision, "protected")
  requireValue(approved.has(source), "invalid")
  const width = Math.min(area.width, Math.floor(area.height * source.width / source.height))
  requireValue(width >= 1, "limit")
  return width
}

export function snapshotWordImages(blocks: readonly TextBlock[], images?: ReadonlyMap<number, WordImage>) {
  const snapshot = new Map<number, WordImage>()
  let bytes = 0, pixels = 0
  for (const [i, { source, widthMm, alt }] of images ?? []) {
    requireValue(Number.isInteger(i), "protected")
    const available = wordImageMaxWidth(blocks[i], source)
    requireValue(Number.isInteger(widthMm) && widthMm > 0 && widthMm <= available, "limit")
    requireValue(typeof alt === "string" && alt.trim() && !/[\r\n\t]/.test(alt), "invalidValue")
    checkText(alt, 160)
    bytes += source.file.size
    pixels += source.width * source.height
    requireValue(snapshot.size < PICTURE_LIMITS.count && bytes <= MAX_SOURCE_BYTES && pixels <= 64_000_000, "limit")
    snapshot.set(i, Object.freeze({ source, widthMm, alt }))
  }
  return snapshot
}

export function changeWordImage(state: Review, blocks: readonly TextBlock[], index: number, image: WordImage | null) {
  requireValue(!state.design.wordReview?.has(index), "protected")
  const images = new Map(state.design.wordImages)
  if (image) images.set(index, image)
  else if (!images.delete(index)) return state
  return designReview(state, { ...state.design, wordImages: snapshotWordImages(blocks, images) })
}
