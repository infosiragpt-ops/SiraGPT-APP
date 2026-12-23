import { requireValue, type TextBlock } from "./model"
import type { PackageData, SlideRef } from "./xml-package"

/** Slide identity follows its native relationship/page name. The number on
 * screen may change. Block ids, notes, hyperlinks and shape ids must not. */
export function registerSlides(pkg: PackageData, entries: SlideRef[], allowSingle = false) {
  if (entries.length < (allowSingle ? 1 : 2) || entries.length > 200 || pkg.skipped ||
    new Set(entries.map(entry => entry.id)).size !== entries.length) return
  const parent = entries[0].node.parentElement
  if (!parent || entries[0].first !== 0 || entries.some(({ first, node, id }, i) =>
    !id || first >= pkg.targets.length || (i > 0 && first <= entries[i - 1].first) || node.parentElement !== parent)) return
  entries.forEach((entry, i) => {
    const until = entries[i + 1]?.first ?? pkg.targets.length
    for (let j = entry.first; j < until; j++) pkg.targets[j].block.slide = i
  })
  pkg.slideRefs.push(...entries)
}

export function validateOrder(size: number, order: readonly number[]) {
  requireValue(size >= 2 && size <= 200 && order.length === size && new Set(order).size === size &&
    order.every(i => Number.isInteger(i) && i >= 0 && i < size), "invalidSlides")
}

export function applyOrder(pkg: PackageData, order: readonly number[]) {
  const refs = pkg.slideRefs
  validateOrder(refs.length, order)
  // Move existing nodes via temporary slots, leaving other children in place.
  const slots = refs.map(({ node }) => {
    const slot = node.ownerDocument.createComment("slide")
    node.replaceWith(slot)
    return slot
  })
  slots.forEach((slot, i) => slot.replaceWith(refs[order[i]].node))
  pkg.changed.add(refs[0].part)
}

export function verifyOrder(source: PackageData, checked: PackageData, order: readonly number[]) {
  const before = source.slideRefs, after = checked.slideRefs
  requireValue(after.length === before.length && before.length === order.length, "verify")
  const indices: number[] = []
  for (const [i, from] of order.entries()) {
    const entry = before[from]
    requireValue(after[i].id === entry.id && indices.length === after[i].first, "verify")
    const end = before[from + 1]?.first ?? source.targets.length
    for (let block = entry.first; block < end; block++) indices.push(block)
  }
  requireValue(indices.length === checked.targets.length, "verify")
  return indices
}

export function locationOf(block: TextBlock, positions?: readonly number[]) {
  if (!positions || block.slide === undefined) return block.location
  return block.location.replace(/^\d+/, String(positions[block.slide] + 1))
}

export function positionsOf(order?: readonly number[]) {
  if (!order) return undefined
  const positions: number[] = []
  order.forEach((slide, i) => { positions[slide] = i })
  return positions
}

// Numeric offsets shift when a native shape is inserted before the chart
// blocks or on an earlier slide. A retained locator also lets redo restore
// focus on an item that temporarily disappears during undo.
export function slideSelection(blocks: readonly TextBlock[], index: number) {
  const row = blocks[index]
  if (row?.slide === undefined) return { index }
  return { index, slide: row.slide, location: row.location, id: row.frame?.id, chart: row.plot?.id, ref: row.plot?.ref }
}

export function selectedOffset(blocks: readonly TextBlock[], slides: readonly number[] | undefined,
  selection: ReturnType<typeof slideSelection>) {
  if (!slides || selection.slide === undefined) return selection.index < blocks.length ? selection.index : 0
  const first = slides[selection.slide]
  if (first === undefined) return 0
  const matches = (b?: TextBlock) => b?.slide === selection.slide && b?.location === selection.location &&
    b?.frame?.id === selection.id && b?.plot?.id === selection.chart && b?.plot?.ref === selection.ref
  if (matches(blocks[selection.index])) return selection.index
  const end = slides[selection.slide + 1] ?? blocks.length
  for (let i = first; i < end; i++) if (matches(blocks[i])) return i
  return first
}
