import { checkText, requireValue, type SlideBox, type SlideFrame } from "./model"
import { overlaps, slideBounds } from "./slide-position"

export const slidePresets = ["text", "rect", "roundRect", "ellipse", "rightArrow"] as const
export const slideColors = {
  ink: "102953", blue: "1551C7", teal: "006D64", violet: "6A44B8", rose: "A62E54", ochre: "91470E",
} as const

export type SlideCanvas = Pick<SlideFrame, "width" | "height">
export type ShapePreset = typeof slidePresets[number]
export type ShapeColor = keyof typeof slideColors
export type SlideItem = Readonly<{
  caption?: true
  preset: ShapePreset
  text: string
  color: ShapeColor
  size: number
  box: SlideBox
}>

export function validateItem(page: SlideCanvas, item: SlideItem) {
  requireValue(item && slidePresets.includes(item.preset) && Object.hasOwn(slideColors, item.color)
    && Number.isInteger(item.size) && item.size >= 10 && item.size <= 60
    && typeof item.text === "string" && item.text.trim() && !/[\r\n\t]/.test(item.text) && item.box, "invalidSlides")
  checkText(item.text, 260)
  slideBounds(page, item.box)
}

/** Pick an open slot in the diagram of addressable text shapes. Pictures
 * and master artwork are not measured. The user can place it explicitly. */
export function itemPosition(page: SlideCanvas, preset: ShapePreset, boxes: readonly SlideBox[], slot?: number) {
  const w = Math.round(page.width * (preset === "ellipse" ? .23 : preset === "text" ? .42 : .32))
  const h = Math.round(page.height * (preset === "ellipse" ? .26 : preset === "rightArrow" ? .22 : .16))
  const at = (position: number) => {
    const x = [page.width * .06, (page.width - w) / 2, page.width * .94 - w][position % 3]
    const y = [page.height * .08, (page.height - h) / 2, page.height * .89 - h][Math.floor(position / 3)]
    return { x: Math.round(x), y: Math.round(y), w, h }
  }
  if (slot !== undefined) {
    requireValue(Number.isInteger(slot) && slot >= 0 && slot < 9, "invalidSlides")
    return { slot, box: at(slot) }
  }
  let best = 4, count = Infinity
  for (const i of [4, 7, 8, 6, 5, 3, 1, 2, 0]) {
    const candidate = at(i)
    const n = boxes.filter(box => overlaps(box, candidate)).length
    if (n < count) { best = i; count = n }
    if (!n) break
  }
  return { slot: best, box: at(best) }
}
