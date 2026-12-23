import { checkText, MAX_SCENE_SHAPES, requireValue, type EditableCopy, type SlideBox, type SlidePhoto, type TextBlock } from "./model"
import { designReview, type Review } from "./history"
import { equalBox, overlaps, slideBounds, MIN_EDGE } from "./slide-position"
import type { SlideCanvas } from "./slide-item"

export type SlidePhotoChange = Readonly<{
  kind: "photo"
  alt: string
  box: SlideBox
} & ({ file: Blob; target?: never } | { file?: never; target: SlidePhoto })>

/** Use the same addressable diagram as alignment, including pending moves.
 * A picture is an obstacle, never another paragraph or search result. */
export function photoScene(blocks: readonly TextBlock[], slide: number, review: Pick<Review, "value" | "design">) {
  const frames = blocks.flatMap(({ frame, slide: index }, i) => index === slide && frame?.anchor === i ? [frame] : [])
  const first = frames[0]
  const scene = first?.arrangement
  if (!scene || frames.length !== scene.count || !frames.every(f => f.arrangement === scene)) return
  const texts = frames.map(frame => ({
    text: review.value.get(frame.anchor) ?? blocks[frame.anchor].text,
    box: review.design.slideBoxes?.get(frame.anchor) ?? frame.box,
  }))
  const photos = scene.photos ?? []
  const full = frames.length + scene.fixed.length >= MAX_SCENE_SHAPES
  if (full && !photos.length) return
  return { page: first, part: first.part, texts, photos, full, fixed: scene.fixed }
}
export type PhotoScene = NonNullable<ReturnType<typeof photoScene>>

export function photoObstacles(scene: PhotoScene, target?: SlidePhoto) {
  return [...scene.texts.map(t => t.box), ...scene.fixed.filter(box => box !== target?.box)]
}

/** Correcting an existing description changes no geometry. A caption
 * already present over that picture must not prevent an accessible edit. */
export function changesPhotoFrame(box: SlideBox, target?: SlidePhoto) {
  return !target || !equalBox(target.box, box)
}

export function validatePhoto(scene: PhotoScene, change: SlidePhotoChange) {
  const { box, alt, target } = change
  requireValue(change.kind === "photo" && box && typeof alt === "string" && alt.trim() &&
    !/[\r\n\t]/.test(alt) && (target ? !change.file && scene.photos.includes(target) : change.file && !scene.full),
    "invalidSlides")
  checkText(alt, 240)
  slideBounds(scene.page, box)
  if (changesPhotoFrame(box, target)) {
    requireValue(!photoObstacles(scene, target).some(other => overlaps(box, other)), "invalidSlides")
  }
}

/** The user picks a proportion of the maximum fitting size. Aspect ratio
 * comes from decoded pixels. Offsets span the *remaining* space. */
export function photoSize(page: SlideCanvas, pixels: SlideCanvas, percent: number) {
  if (![page.width, page.height, pixels.width, pixels.height].every(n => Number.isSafeInteger(n) && n > 0) ||
    !(percent > 0 && percent <= 100)) return
  const scale = Math.min(page.width / pixels.width, page.height / pixels.height) * percent / 100
  const w = Math.round(pixels.width * scale), h = Math.round(pixels.height * scale)
  if (w < MIN_EDGE || h < MIN_EDGE || w > page.width || h > page.height) return
  return { w, h }
}

/** Search the free intervals. At most 100 native
 * objects contribute two vertical edges each. Prefer a centered photo
 * with a gutter, even on a page with narrow decorative bars. */
export function photoPosition(page: SlideCanvas, pixels: SlideCanvas, obstacles: readonly SlideBox[]) {
  const max = photoSize(page, pixels, 100)
  if (!max || obstacles.length > MAX_SCENE_SHAPES) return
  const minimum = Math.ceil(100 * MIN_EDGE / Math.min(max.w, max.h))
  const ordered = [...obstacles].sort((a, b) => a.x - b.x)
  const sizes = new Set([Math.max(minimum, 36), 28, 20, 14, 10, 7, 4, minimum])
  for (const gap of [Math.round(Math.min(page.height, page.width) * .02), 0]) {
    for (const size of sizes) {
      const dimensions = photoSize(page, pixels, size)
      if (!dimensions) continue
      const { w, h } = dimensions
      const cx = Math.round((page.width - w) / 2), cy = Math.round((page.height - h) / 2)
      const right = page.width - w - gap, bottom = page.height - h - gap
      const rows = [cy, gap, bottom, ...ordered.flatMap(box => [box.y - h - gap, box.y + box.h + gap])]
      for (const y of new Set(rows.sort((a, b) => Math.abs(a - cy) - Math.abs(b - cy)))) {
        if (y < gap || y > bottom) continue
        let left = gap, x = Infinity
        function consider(end: number) {
          if (end < left) return
          const candidate = Math.min(end, Math.max(cx, left))
          if (Math.abs(candidate - cx) < Math.abs(x - cx)) x = candidate
        }
        for (const box of ordered) {
          if (y >= box.y + box.h + gap || y + h + gap <= box.y) continue
          consider(Math.min(right, box.x - w - gap))
          left = Math.max(left, box.x + box.w + gap)
          if (left > right) break
        }
        consider(right)
        if (Number.isFinite(x)) return { x, y, w, h }
      }
    }
  }
}

export async function photoReview(state: Review, doc: EditableCopy, slide: number, request: SlidePhotoChange) {
  const selected = doc.slides?.[slide]
  requireValue(selected !== undefined && doc.editPhoto && (!state.design.slideDeck || state.design.slideDeck === doc),
    "unsupported")
  const scene = photoScene(doc.blocks, slide, state)
  requireValue(scene, "unsupported")
  validatePhoto(scene, request)
  const deck = await doc.editPhoto(slide, request, state.design.slideBoxes)
  // Track the structural change at this slide's first text block. Duplication,
  // insertion and deletion already remap this index with the other shapes.
  const insertedShapes = new Set(state.design.insertedShapes)
  insertedShapes.add(selected)
  const slideBoxes = new Map(state.design.slideBoxes)
  for (const [i, box] of slideBoxes) {
    const moved = deck.blocks[i]?.frame
    if (moved && !equalBox(moved.box, doc.blocks[i].frame!.box)) {
      requireValue(equalBox(moved.box, box), "verify")
      slideBoxes.delete(i)
      insertedShapes.add(i)
    }
  }
  requireValue(insertedShapes.size <= 500, "limit")
  return { review: designReview(state, { ...state.design, slideDeck: deck, insertedShapes, slideBoxes }), selected }
}
