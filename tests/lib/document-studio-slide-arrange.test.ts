import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { arrangementDeck, firstSlide, nextSlide } from "../fixtures/slide-arrange"
import { editOffice } from "@/lib/documents/office"
import { editReview, freshReview, insertShapeReview, revision } from "@/lib/documents/history"
import { arrangeReview, canArrange } from "@/lib/documents/slide-arrange"
import { positionReview, sameBoxes } from "@/lib/documents/slide-position"
import { all, DRAW, PPT } from "@/lib/documents/xml-package"

function buffer(output: Blob) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(output)
  })
}

const parse = (raw: string) => new DOMParser().parseFromString(raw, "application/xml")
const serialize = (doc: XMLDocument) => new XMLSerializer().serializeToString(doc)
async function changed(modify: (doc: XMLDocument) => void, part = firstSlide) {
  const zip = await JSZip.loadAsync(await arrangementDeck())
  const doc = parse(await zip.file(part)!.async("string"))
  modify(doc)
  zip.file(part, serialize(doc))
  return editOffice("pptx", await zip.generateAsync({ type: "arraybuffer" }))
}

describe("native PowerPoint multi-selection", () => {
  it("moves only two boxes in one undo entry, retaining the original, links, styling, z-order, notes and a timed slide", async () => {
    const bytes = await arrangementDeck()
    const pristine = Uint8Array.from(new Uint8Array(bytes))
    const doc = await editOffice("pptx", bytes)
    const { blocks } = doc
    expect(blocks.slice(0, 2).map(b => b.text)).toEqual(["Balance", "Balance"])
    expect(blocks.map(b => b.frame?.id)).toEqual(["2", "3", "4", "5", undefined])
    const initial = freshReview()
    const right = arrangeReview(initial, blocks, [2, 0, 1], "right")
    expect(right.moved).toBe(2)
    expect(right.review.undo).toHaveLength(1)
    expect(sameBoxes(initial, revision(right.review, "undo"))).toBe(true)
    const again = revision(revision(right.review, "undo"), "redo")
    expect(sameBoxes(right.review, again)).toBe(true)
    expect(arrangeReview(again, blocks, [0, 2, 1], "right").review).toBe(again)
    const spaced = arrangeReview(again, blocks, [1, 2, 0], "vertical")
    expect(spaced.moved).toBe(1)
    expect(spaced.gap).toBe(1_737_360)
    expect(sameBoxes(revision(spaced.review, "undo"), right.review)).toBe(true)
    const copy = await buffer(await doc.save(spaced.review.value, spaced.review.design))
    const opened = await editOffice("pptx", copy)
    expect(opened.blocks[0].frame!.box).toEqual({ x: 6675120, y: 457200, w: 1463040, h: 548640 })
    expect(opened.blocks[1].frame!.box).toEqual({ x: 6309360, y: 2743200, w: 1828800, h: 731520 })
    expect(opened.blocks.slice(2)).toEqual(blocks.slice(2))
    const input = await JSZip.loadAsync(bytes), output = await JSZip.loadAsync(copy, { checkCRC32: true })
    expect(Object.keys(output.files).sort()).toEqual(Object.keys(input.files).sort())
    for (const path of Object.keys(input.files)) {
      if (path !== firstSlide && !input.files[path].dir)
        expect(await output.file(path)!.async("string")).toBe(await input.file(path)!.async("string"))
    }
    const normalized = async (zip: JSZip) => {
      const slide = parse(await zip.file(firstSlide)!.async("string"))
      for (const shape of all(slide, PPT, "sp").slice(0, 2)) {
        const offset = all(shape, DRAW, "off")[0]
        offset.removeAttribute("x")
        offset.removeAttribute("y")
      }
      return serialize(slide)
    }
    expect(await normalized(output)).toBe(await normalized(input))
    expect(await output.file(nextSlide)!.async("string")).toContain('<p:animEffect transition="in" filter="fade">')
    expect(new Uint8Array(bytes)).toEqual(pristine)
  })

  it("aligns every edge and center to the selection and keeps a preceding resize and pending text", async () => {
    const doc = await editOffice("pptx", await arrangementDeck(false))
    const { blocks } = doc
    const first = blocks[0].frame!
    const resized = positionReview(freshReview(), first, { ...first.box, w: first.box.w + 1, h: first.box.h - 1 })
    const state = editReview(resized, blocks, new Map([[1, "Revisado"]]))
    const frames = blocks.slice(0, 3).map(b => b.frame!)
    const before = frames.map(f => state.design.slideBoxes?.get(f.anchor) ?? f.box)
    for (const side of ["left", "center", "right", "top", "middle", "bottom"] as const) {
      const { review } = arrangeReview(state, blocks, [1, 0, 2], side)
      expect(sameBoxes(revision(review, "undo"), state)).toBe(true)
      expect(review.value.get(1)).toBe("Revisado")
      for (const [i, f] of frames.entries()) {
        const after = review.design.slideBoxes?.get(f.anchor) ?? f.box
        const right = before[2].x + before[2].w, bottom = before[2].y + before[2].h
        if (side === "left") expect(after).toEqual({ ...before[i], x: before[0].x })
        if (side === "right") expect(after).toEqual({ ...before[i], x: right - before[i].w })
        if (side === "center") expect(after).toEqual({ ...before[i], x: Math.round((right + before[0].x - before[i].w) / 2) })
        if (side === "top") expect(after).toEqual({ ...before[i], y: before[0].y })
        if (side === "bottom") expect(after).toEqual({ ...before[i], y: bottom - before[i].h })
        if (side === "middle") expect(after).toEqual({ ...before[i], y: Math.round((bottom + before[0].y - before[i].h) / 2) })
      }
    }
  })

  it("holds horizontal extremes fixed and rounds a fractional gap without accumulating drift", async () => {
    const { blocks } = await editOffice("pptx", await arrangementDeck())
    const a = blocks[0].frame!, b = blocks[1].frame!, c = blocks[2].frame!
    const state = positionReview(freshReview(), a, { ...a.box, x: a.box.x + 1 })
    const { review } = arrangeReview(state, blocks, [2, 1, 0], "horizontal")
    expect(review.design.slideBoxes!.get(0)).toEqual(state.design.slideBoxes!.get(0))
    expect(review.design.slideBoxes!.has(2)).toBe(false)
    const middle = review.design.slideBoxes!.get(1)!
    const left = middle.x - a.box.x - 1 - a.box.w, right = c.box.x - middle.x - middle.w
    expect(Math.abs(left - right)).toBe(1)
    expect(middle.y).toBe(b.box.y)
    expect(review.design.slideBoxes!.has(3)).toBe(false)
  })

  it("rejects collisions with a fixed decorative shape, an unselected box or a selected peer without partial moves", async () => {
    const { blocks } = await editOffice("pptx", await arrangementDeck())
    const start = freshReview()
    expect(() => arrangeReview(start, blocks, [0, 1, 2], "left")).toThrow("overlap")
    const fourth = blocks[3].frame!
    const blocking = positionReview(start, fourth, { ...fourth.box, x: 6_600_000 })
    expect(() => arrangeReview(blocking, blocks, [0, 1, 2], "right")).toThrow("overlap")
    expect(blocking.design.slideBoxes!.size).toBe(1)
    const aligned = arrangeReview(start, blocks, [0, 1, 2], "right").review
    expect(() => arrangeReview(aligned, blocks, [0, 1, 2], "top")).toThrow("overlap")
    expect(() => arrangeReview(aligned, blocks, [0, 1, 2], "horizontal")).toThrow("ambiguous")
    expect(start.undo).toHaveLength(0)
    expect(start.design.slideBoxes).toBeUndefined()
  })

  it("keeps one anchor per shape, even with repeated paragraphs or an independent noTextEdit flag", async () => {
    const { blocks } = await changed(slide => {
      const shape = all(slide, PPT, "sp")[0]
      const paragraph = all(shape, DRAW, "p")[0]
      paragraph.parentElement!.appendChild(paragraph.cloneNode(true))
      const lock = slide.createElementNS(DRAW, "a:spLocks")
      lock.setAttribute("noTextEdit", "1")
      all(shape, PPT, "cNvSpPr")[0].append(lock)
    })
    expect(blocks[0].protectedText).toBe(true)
    expect(blocks[1].frame?.anchor).toBe(0)
    expect(() => arrangeReview(freshReview(), blocks, [1, 2, 3], "right")).toThrow("selection")
    const { review } = arrangeReview(freshReview(), blocks, [0, 2, 3], "right")
    expect([...review.design.slideBoxes!.keys()]).toEqual([0, 2])
  })

  it.each(["locked", "hidden", "picture", "animated", "rotated", "layout", "master", "missing"])(
    "protects slides with an unaccounted-for object or transform (%s)", async kind => {
      const part = kind === "master" ? "ppt/slideMasters/slideMaster1.xml"
        : kind === "layout" ? "ppt/slideLayouts/slideLayout1.xml"
        : kind === "missing" ? "ppt/slides/_rels/slide1.xml.rels" : firstSlide
      const { blocks } = await changed(doc => {
        if (kind === "missing") {
          all(doc, "*", "Relationship").find(n => n.getAttribute("Type")?.endsWith("/slideLayout"))!
            .setAttribute("Target", "../slideLayouts/slideLayout999.xml")
        } else if (kind === "layout" || kind === "master" || kind === "picture") {
          all(doc, PPT, "spTree")[0].append(doc.createElementNS(PPT, "p:pic"))
        } else if (kind === "animated") {
          doc.documentElement.append(doc.createElementNS(PPT, "p:timing"))
        } else {
          const shape = all(doc, PPT, "sp")[3]
          if (kind === "locked") {
            const lock = doc.createElementNS(DRAW, "a:spLocks")
            lock.setAttribute("noMove", "1")
            all(shape, PPT, "cNvSpPr")[0].append(lock)
          } else if (kind === "hidden") all(shape, PPT, "cNvPr")[0].setAttribute("hidden", "1")
          else all(shape, DRAW, "xfrm")[0].setAttribute("rot", "5400000")
        }
      }, part)
      expect(canArrange(blocks.flatMap(b => b.frame ? [b.frame] : []))).toBe(false)
      expect(() => arrangeReview(freshReview(), blocks, [0, 1, 2], "right")).toThrow()
      if (kind !== "animated") expect(blocks[0].frame?.id).toBe("2")
    })

  it("keeps independent position editing when an insertion takes a slide over 100 objects", async () => {
    const doc = await changed(slide => {
      const decoration = all(slide, PPT, "sp")[4]
      for (let i = 0; i < 95; i++) {
        const clone = decoration.cloneNode(true) as Element
        all(clone, PPT, "cNvPr")[0].setAttribute("id", String(i + 20))
        decoration.parentElement!.appendChild(clone)
      }
    })
    expect(canArrange(doc.blocks.flatMap(b => b.frame ? [b.frame] : []))).toBe(true)
    const { review, selected } = await insertShapeReview(freshReview(), doc, 0, {
      text: "Nuevo", preset: "roundRect", color: "teal", size: 14,
      box: { x: 2000000, y: 4200000, w: 1800000, h: 750000 },
    })
    const { blocks } = review.design.slideDeck!
    const frame = blocks[selected].frame!
    expect(canArrange(blocks.flatMap(b => b.frame ? [b.frame] : []))).toBe(false)
    expect(() => arrangeReview(review, blocks, [0, 1, 2], "right")).toThrow("unknown")
    const moved = positionReview(review, frame, { ...frame.box, x: 2150000 })
    expect(moved.design.slideBoxes!.get(selected)?.x).toBe(2150000)
  })

  it("does not mix valid frames from two different slides even if their native IDs match", async () => {
    const { blocks } = await changed(slide => all(slide, PPT, "timing")[0].remove(), nextSlide)
    expect(blocks[4].frame?.id).toBe(blocks[0].frame?.id)
    expect(blocks[4].frame?.part).not.toBe(blocks[0].frame?.part)
    expect(() => arrangeReview(freshReview(), blocks, [0, 4], "left")).toThrow("selection")
  })

  it("rejects insufficient space, repeated indices, other slides and an unknown action", async () => {
    const { blocks } = await editOffice("pptx", await arrangementDeck())
    const start = freshReview()
    const end = blocks[2].frame!
    const narrow = positionReview(start, end, { ...end.box, x: 3_400_000 })
    expect(() => arrangeReview(narrow, blocks, [0, 1, 2], "horizontal")).toThrow("room")
    for (const anchors of [[0, 1], [0, 0, 2], [0, 1, 4], [0, 1, 999]]) {
      expect(() => arrangeReview(start, blocks, anchors, "vertical")).toThrow("selection")
    }
    expect(() => arrangeReview(start, blocks, [0, 1], "rotate" as "right")).toThrow("selection")
  })
})
