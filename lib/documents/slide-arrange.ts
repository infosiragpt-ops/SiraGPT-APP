import { designReview, type Review } from "./history"
import { MAX_SCENE_SHAPES, type SlideBox, type SlideFrame, type TextBlock } from "./model"
import { equalBox, MAX_BOXES, overlaps, photoConflict, slideBounds, type Anchor } from "./slide-position"

export type Arrangement = Anchor | "horizontal" | "vertical"
type Problem = "selection" | "unknown" | "ambiguous" | "room" | "overlap" | "limit"

export class ArrangementProblem extends Error {
  constructor(readonly code: Problem) { super(code) }
}

export function canArrange(frames: readonly SlideFrame[]) {
  const scene = frames[0]?.arrangement
  if (!scene || frames.length !== scene.count || frames.length < 2 || frames.length + scene.fixed.length > MAX_SCENE_SHAPES) return false
  return frames.every(f => f.part === frames[0].part && f.width === frames[0].width && f.height === frames[0].height &&
    f.arrangement === scene) && new Set(frames.map(f => f.id)).size === frames.length
}

const alignments = ["left", "center", "right", "top", "middle", "bottom"]

/** Compute all positions from the same snapshot; never walk the selection
 * updating intermediate boxes. Only the final diagram is collision-tested. */
export function arrangeReview(review: Review, blocks: readonly TextBlock[], anchors: readonly number[], action: Arrangement) {
  const distribute = action === "horizontal" || action === "vertical"
  if ((!distribute && !alignments.includes(action)) || anchors.length < (distribute ? 3 : 2) || anchors.length > MAX_SCENE_SHAPES ||
    new Set(anchors).size !== anchors.length) throw new ArrangementProblem("selection")
  const part = blocks[anchors[0]]?.frame?.part
  if (!part) throw new ArrangementProblem("selection")
  const frames = blocks.flatMap(({ frame }, i) => frame?.part === part && frame.anchor === i ? [frame] : [])
  if (!canArrange(frames)) throw new ArrangementProblem("unknown")
  const boxes = new Map<number, SlideBox>()
  for (const f of frames) {
    const box = review.design.slideBoxes?.get(f.anchor) ?? f.box
    slideBounds(f, box)
    boxes.set(f.anchor, box)
  }
  const selected = anchors.map(anchor => {
    const box = boxes.get(anchor)
    if (!box) throw new ArrangementProblem("selection")
    return { anchor, box }
  })
  const horizontal = ["left", "center", "right", "horizontal"].includes(action)
  const axis = horizontal ? "x" : "y", size = horizontal ? "w" : "h"
  const start = Math.min(...selected.map(({ box }) => box[axis]))
  const end = Math.max(...selected.map(({ box }) => box[axis] + box[size]))
  const span = end - start
  let gap: number | undefined
  if (distribute) {
    selected.sort((a, b) => a.box[axis] - b.box[axis])
    for (let i = 1; i < selected.length; i++) {
      const a = selected[i - 1].box, b = selected[i].box
      if (a[axis] >= b[axis] || a[axis] + a[size] >= b[axis] + b[size]) throw new ArrangementProblem("ambiguous")
    }
    const available = span - selected.reduce((sum, { box }) => sum + box[size], 0)
    if (available < 0) throw new ArrangementProblem("room")
    gap = available / (selected.length - 1)
  }
  const moved = new Set<number>()
  let cursor = start
  selected.forEach(({ anchor, box }, i) => {
    // Round offsets cumulatively, so the extremes stay fixed and the gaps
    // differ by at most one native EMU even when not exactly divisible.
    const position = gap !== undefined ? cursor + Math.round(i * gap)
      : action === "left" || action === "top" ? start
      : action === "right" || action === "bottom" ? end - box[size]
      : start + Math.round((span - box[size]) / 2)
    cursor += box[size]
    if (box[axis] === position) return
    const next = { ...box, [axis]: position }
    slideBounds(frames[0], next)
    boxes.set(anchor, next)
    moved.add(anchor)
  })
  if (!moved.size) return { review, moved: 0, gap }
  const slideBoxes = new Map(review.design.slideBoxes)
  // The diagram shares box instances between fixed objects and photos.
  // Check the latter by native layer, so a background already under the
  // selected text does not prevent alignment. Keep other obstacles intact.
  const scene = frames[0].arrangement!
  const pictures = new Set(scene.photos?.map(photo => photo.box))
  const obstacles = scene.fixed.filter(box => !pictures.has(box))
  for (const anchor of moved) {
    const next = boxes.get(anchor)!
    if (photoConflict(blocks[anchor].frame!, next) || obstacles.some(other => overlaps(next, other)) ||
      frames.some(f => f.anchor !== anchor && overlaps(next, boxes.get(f.anchor)!))) throw new ArrangementProblem("overlap")
    if (equalBox(blocks[anchor].frame!.box, next)) slideBoxes.delete(anchor)
    else slideBoxes.set(anchor, next)
  }
  if (slideBoxes.size > MAX_BOXES) throw new ArrangementProblem("limit")
  return { review: designReview(review, { ...review.design, slideBoxes }), moved: moved.size, gap }
}
