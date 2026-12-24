import { requireValue, type SlideFrame, type SlideBox, type SlidePlacement } from "./model"
import { designReview, type Review } from "./history"

export const EMU_CM = 360_000
export const MIN_EDGE = 45_720
export const MAX_BOXES = 500
export type Anchor = "left" | "center" | "right" | "top" | "middle" | "bottom"
export type FrameGesture = "move" | "resize"

export function equalBox(a: SlideBox, b: SlideBox) {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h
}

export function slideBounds(frame: Pick<SlideFrame, "width" | "height">, box: SlideBox) {
  requireValue([box.x, box.y, box.w, box.h].every(v => Number.isSafeInteger(v) && v >= 0) &&
    box.w >= MIN_EDGE && box.h >= MIN_EDGE &&
    box.x + box.w <= frame.width && box.y + box.h <= frame.height, "invalidSlides")
}

export function anchorFrame(frame: SlideFrame, box: SlideBox, side: Anchor): SlideBox {
  const right = frame.width - box.w, bottom = frame.height - box.h
  switch (side) {
    case "left": return { ...box, x: 0 }
    case "center": return { ...box, x: Math.round(right / 2) }
    case "right": return { ...box, x: right }
    case "top": return { ...box, y: 0 }
    case "middle": return { ...box, y: Math.round(bottom / 2) }
    case "bottom": return { ...box, y: bottom }
  }
}

export function updateFrame(frame: SlideFrame, box: SlideBox, action: FrameGesture, dx: number, dy: number): SlideBox {
  requireValue(Number.isFinite(dx) && Number.isFinite(dy), "invalidSlides")
  const limit = (v: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(v)))
  return action === "resize" ? {
    ...box,
    w: limit(box.w + dx, MIN_EDGE, frame.width - box.x),
    h: limit(box.h + dy, MIN_EDGE, frame.height - box.y),
  } : {
    ...box,
    x: limit(box.x + dx, 0, frame.width - box.w),
    y: limit(box.y + dy, 0, frame.height - box.h),
  }
}

/** New text underneath a photo can disappear. Text in front can be a
 * caption. Preserve existing pairings in imported posters and templates. */
export function photoConflict(frame: SlideFrame, box: SlideBox) {
  let caption = false
  for (const pic of frame.arrangement?.photos ?? []) {
    if (!overlaps(box, pic.box) || equalBox(box, frame.box)) continue
    if (frame.layer < pic.layer) return "covered"
    if (!overlaps(frame.box, pic.box)) caption = true
  }
  if (caption) return "caption"
}

export function requirePlacement(frame: SlideFrame, next: SlidePlacement) {
  slideBounds(frame, next)
  const conflict = photoConflict(frame, next)
  requireValue(!conflict || conflict === "caption" && next.caption === true, "invalidSlides")
}

type Move = { frame: SlideFrame; box: SlideBox }
function positions(review: Review, moves: readonly Move[], mode: "draft" | "apply" | "caption") {
  const slideBoxes = new Map(review.design.slideBoxes)
  let changed = false
  for (const { frame, box } of moves) {
    if (equalBox(slideBoxes.get(frame.anchor) ?? frame.box, box)) continue
    const { x, y, w, h } = box
    const next: SlidePlacement = mode === "caption" && photoConflict(frame, box) === "caption"
      ? { x, y, w, h, caption: true } : { x, y, w, h }
    if (mode === "draft") slideBounds(frame, next)
    else requirePlacement(frame, next)
    if (equalBox(frame.box, next)) slideBoxes.delete(frame.anchor)
    else slideBoxes.set(frame.anchor, next)
    changed = true
  }
  requireValue(slideBoxes.size <= MAX_BOXES, "limit")
  return changed ? designReview(review, { ...review.design, slideBoxes }) : review
}

// A drag may cross an image on its way to a free spot. Only the final
// positions are eligible to leave the dialog and enter document history.
export function previewPosition(review: Review, frame: SlideFrame, box: SlideBox) {
  return positions(review, [{ frame, box }], "draft")
}

export function applyPositions(review: Review, moves: readonly Move[], confirmCaptions = false) {
  return positions(review, moves, confirmCaptions ? "caption" : "apply")
}

export function positionReview(review: Review, frame: SlideFrame, box: SlideBox) {
  return applyPositions(review, [{ frame, box }])
}

export type BoxField = keyof SlideBox
export function boxFromCentimeters(frame: SlideFrame, box: SlideBox, field: BoxField, input: string): SlideBox | null {
  if (!/^\d{1,3}(?:[.,]\d{1,4})?$/.test(input.trim())) return null
  const value = Math.round(Number(input.trim().replace(",", ".")) * EMU_CM)
  const next = { ...box, [field]: value }
  try { slideBounds(frame, next); return next }
  catch { return null }
}

export function sameBoxes(state: Review, next: Review) {
  const start = state.design.slideBoxes, end = next.design.slideBoxes
  if ((start?.size ?? 0) !== (end?.size ?? 0)) return false
  for (const [key, box] of start ?? []) {
    const proposed = end?.get(key)
    if (!proposed || !equalBox(box, proposed)) return false
  }
  return true
}

export function overlaps(a: SlideBox, b: SlideBox) {
  return a.x < b.x + b.w && a.y < b.y + b.h && b.x < a.x + a.w && b.y < a.y + a.h
}
