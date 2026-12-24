import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { createDeck } from "@/lib/documents/slides"
import { editOffice } from "@/lib/documents/office"
import { editReview, freshReview, hasReviewChanges, orderReview, resetBlock, revision } from "@/lib/documents/history"
import { replaceMatches } from "@/lib/documents/replacements"
import { anchorFrame, boxFromCentimeters, MIN_EDGE, overlaps, positionReview, sameBoxes, slideBounds, updateFrame } from "@/lib/documents/slide-position"
import { DRAW, PPT, all } from "@/lib/documents/xml-package"
import type { SlideBox } from "@/lib/documents/model"

const slide = "ppt/slides/slide1.xml"
async function source() {
  const output = await createDeck("# Estudio\n- Igual\n- Igual\n:::notes\nNota del equipo\n---\n# Segunda\n- Epílogo")
  return buffer(output)
}

function buffer(output: Blob) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const read = new FileReader()
    read.onload = () => resolve(read.result as ArrayBuffer)
    read.onerror = () => reject(read.error)
    read.readAsArrayBuffer(output)
  })
}

const xml = (text: string) => new DOMParser().parseFromString(text, "application/xml")
const serialize = (doc: XMLDocument) => new XMLSerializer().serializeToString(doc)

async function changed(mutate: (doc: XMLDocument) => void, part = slide) {
  const zip = await JSZip.loadAsync(await source())
  const doc = xml(await zip.file(part)!.async("string"))
  mutate(doc)
  zip.file(part, serialize(doc))
  return zip.generateAsync({ type: "arraybuffer" })
}

describe("native PowerPoint text box positions", () => {
  it("moves the second occurrence while preserving slide identity, notes, drawings and the original bytes", async () => {
    const bytes = await source()
    const original = bytes.slice(0)
    const doc = await editOffice("pptx", bytes)
    const [title, first, second] = doc.blocks
    expect([first.text, second.text]).toEqual(["Igual", "Igual"])
    expect(title.frame).toMatchObject({ part: slide, width: 12192000, height: 6858000, anchor: 0 })
    const frame = second.frame!
    expect(frame.anchor).toBe(2)
    expect(first.frame!.id).not.toBe(frame.id)
    const proposal = { ...frame.box, x: 1_440_000, w: 7_200_000, h: 900_000 }
    const move = positionReview(freshReview(), frame, proposal)
    expect(hasReviewChanges(move)).toBe(true)
    expect(hasReviewChanges(revision(move, "undo"))).toBe(false)
    expect(positionReview(move, frame, proposal)).toBe(move)
    expect(hasReviewChanges(positionReview(move, frame, frame.box))).toBe(false)
    const edit = editReview(revision(revision(move, "undo"), "redo"), doc.blocks, new Map([[2, "Cifra revisada"]]))
    const state = orderReview(edit, doc.slides!, [1, 0])
    const saved = await buffer(await doc.save(state.value, state.design))
    const pkg = await JSZip.loadAsync(saved, { checkCRC32: true })
    const prior = await JSZip.loadAsync(original)
    const nodes = xml(await pkg.file(slide)!.async("string"))
    const pictures = all(nodes, PPT, "sp")
    const shape = pictures.find(element => all(element, PPT, "cNvPr")[0]?.getAttribute("id") === frame.id)!
    const offset = all(shape, DRAW, "off")[0], size = all(shape, DRAW, "ext")[0]
    expect(offset.getAttribute("x")).toBe("1440000")
    expect(offset.getAttribute("y")).toBe(String(frame.box.y))
    expect(size.getAttribute("cx")).toBe("7200000")
    expect(size.getAttribute("cy")).toBe("900000")
    for (const path of ["ppt/slides/slide2.xml", "ppt/slides/_rels/slide1.xml.rels"]) {
      expect(await pkg.file(path)!.async("string")).toBe(await prior.file(path)!.async("string"))
    }
    // Changing a shape alone leaves the note parts byte-identical. Moving
    // the slides also refreshes their native page numbers, and nothing else.
    const sameOrder = await JSZip.loadAsync(await buffer(await doc.save(edit.value, edit.design)))
    for (const [index, position] of [2, 1].entries()) {
      const path = "ppt/notesSlides/notesSlide" + (index + 1) + ".xml"
      const initial = await prior.file(path)!.async("string")
      expect(await sameOrder.file(path)!.async("string")).toBe(initial)
      const expected = xml(initial)
      const numbers = all(expected, DRAW, "fld").filter(item => item.getAttribute("type") === "slidenum")
      expect(numbers).toHaveLength(1)
      const field = all(numbers[0], DRAW, "t")[0]
      expect(field.textContent).toBe(String(index + 1))
      field.textContent = String(position)
      const actual = xml(await pkg.file(path)!.async("string"))
      expect(actual.documentElement.isEqualNode(expected.documentElement)).toBe(true)
    }
    const checked = await editOffice("pptx", saved)
    expect(checked.blocks.map(row => row.text)).toEqual(["Segunda", "Epílogo", "Estudio", "Igual", "Cifra revisada"])
    expect(checked.blocks[4].frame).toEqual({ ...frame, anchor: 4, box: proposal })
    expect(checked.blocks[3].frame).toEqual({ ...first.frame, anchor: 3 })
    expect(checked.speakerNotes?.get(2)).toBe("Nota del equipo")
    expect(new Uint8Array(bytes)).toEqual(new Uint8Array(original))
  })

  it("shares a single anchor across paragraphs within one shape and validates it on every export", async () => {
    const bytes = await changed(doc => {
      const body = all(doc, PPT, "txBody").find(e => e.textContent === "Igual")!
      const last = all(body, DRAW, "p")[0].cloneNode(true) as Element
      all(last, DRAW, "t")[0].textContent = "Otra línea"
      body.append(last)
    })
    const doc = await editOffice("pptx", bytes)
    const frame = doc.blocks[1].frame!
    expect(doc.blocks[2].frame).toEqual(frame)
    expect(doc.blocks[3].frame?.anchor).toBe(3)
    const next = anchorFrame(frame, frame.box, "left")
    const review = positionReview(freshReview(), doc.blocks[2].frame!, next)
    expect(Array.from(review.design.slideBoxes!.keys())).toEqual([1])
    const reset = resetBlock(review, 2, frame.anchor)
    expect(sameBoxes(reset, freshReview())).toBe(true)
    expect(hasReviewChanges(reset)).toBe(false)
    expect(sameBoxes(reset, review)).toBe(false)
    expect(sameBoxes(revision(reset, "undo"), review)).toBe(true)
    expect(sameBoxes(revision(revision(reset, "undo"), "redo"), reset)).toBe(true)
    const checked = await editOffice("pptx", await buffer(await doc.save(new Map([[2, "Línea interior"]]), review.design)))
    expect(checked.blocks[1].frame?.box.x).toBe(0)
    expect(checked.blocks[2].frame?.box.x).toBe(0)
    expect(checked.blocks[2].text).toBe("Línea interior")
    await expect(doc.save(new Map(), { ...review.design, slideBoxes: new Map([[2, next]]) })).rejects.toThrow("unsupported")
  })

  it("prevents non-integer, tiny and out-of-bounds drawings and makes a synchronous snapshot", async () => {
    const doc = await editOffice("pptx", await source())
    const f = doc.blocks[0].frame!
    const position = { ...f.box, x: 0 }
    const save = (box: SlideBox, index = 0) => doc.save(new Map(), { marks: new Map(), slideBoxes: new Map([[index, box]]) })
    for (const box of [{ x: -1 }, { h: 0 }, { w: 1 }, { y: .01 }, { x: Infinity }, { y: NaN }, { w: f.width + 1 }]) {
      expect(() => slideBounds(f, { ...position, ...box })).toThrow("invalidSlides")
      await expect(save({ ...position, ...box })).rejects.toThrow("invalidSlides")
    }
    await expect(save(position, 999)).rejects.toThrow("unsupported")
    const pending = save(position)
    position.x = -100
    const fresh = await editOffice("pptx", await buffer(await pending))
    expect(fresh.blocks[0].frame?.box.x).toBe(0)
    expect(f.box.x).toBeGreaterThan(0)
    const aligned = updateFrame(f, f.box, "move", Number.MAX_SAFE_INTEGER, -50000000)
    expect(aligned.x + aligned.w).toBe(f.width)
    expect(aligned.y).toBe(0)
  })

  it.each(["shape", "group"])("excludes a hidden %s from text, replacement and position edits", async kind => {
    const part = "ppt/slides/slide2.xml"
    const prior = await editOffice("pptx", await source())
    const index = prior.blocks.findIndex(b => b.text === "Epílogo")
    const frame = prior.blocks[index].frame!
    const bytes = await changed(doc => {
      const shape = all(doc, PPT, "sp").find(e => e.textContent === "Epílogo")!
      if (kind === "shape") all(shape, PPT, "cNvPr")[0].setAttribute("hidden", "1")
      else {
        const group = xml(`<p:grpSp xmlns:p="${PPT}"><p:nvGrpSpPr><p:cNvPr id="90" name="Grupo" hidden="true"/>
          <p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:grpSp>`).documentElement
        shape.replaceWith(group)
        group.append(shape)
      }
    }, part)
    const doc = await editOffice("pptx", bytes)
    expect(doc.skipped).toBe(1)
    expect(doc.blocks.some(b => b.text === "Epílogo" || b.frame?.part === part && b.frame.id === frame.id)).toBe(false)
    expect(replaceMatches(doc.blocks, new Map(), "Epílogo", "Cambio").size).toBe(0)
    await expect(doc.save(new Map([[index, "Cambio"]]))).rejects.toThrow("invalid")
    const move = positionReview(freshReview(), frame, { ...frame.box, x: 0 })
    await expect(doc.save(move.value, move.design)).rejects.toThrow("unsupported")
    const output = await buffer(await doc.save(new Map([[index - 1, "Visible"]])))
    async function hiddenShape(data: ArrayBuffer) {
      const page = xml(await (await JSZip.loadAsync(data)).file(part)!.async("string"))
      return all(page, PPT, "sp").find(s => all(s, PPT, "cNvPr")[0].getAttribute("id") === frame.id)!
    }
    expect((await hiddenShape(bytes)).isEqualNode(await hiddenShape(output))).toBe(true)
    expect((await editOffice("pptx", output)).blocks.at(-1)?.text).toBe("Visible")
  })

  it("applies noTextEdit and noMove independently to two otherwise identical shapes", async () => {
    const bytes = await changed(doc => {
      const shapes = all(doc, PPT, "sp").filter(e => e.textContent === "Igual")
      for (const [i, name] of ["noTextEdit", "noMove"].entries()) {
        const lock = doc.createElementNS(DRAW, "a:spLocks")
        lock.setAttribute(name, "1")
        all(shapes[i], PPT, "cNvSpPr")[0].append(lock)
      }
    })
    const doc = await editOffice("pptx", bytes)
    const [, locked, movableText] = doc.blocks
    expect(locked.protectedText).toBe(true)
    expect(locked.styleable).toBe(false)
    expect(movableText.frame).toBeUndefined()
    const changes = new Map([[1, "Cambio"]])
    expect(() => editReview(freshReview(), doc.blocks, changes)).toThrow("protected")
    await expect(doc.save(changes)).rejects.toThrow("protected")
    await expect(doc.save(new Map(), { marks: new Map([[1, [{ start: 0, end: 1, style: "bold" }]]]) })).rejects.toThrow("unsupported")
    const edits = replaceMatches(doc.blocks, new Map(), "Igual", "Disponible")
    expect([...edits]).toEqual([[2, "Disponible"]])
    const frame = locked.frame!
    const move = positionReview(freshReview(), frame, { ...frame.box, x: 0 })
    const copy = await editOffice("pptx", await buffer(await doc.save(edits, move.design)))
    expect(copy.blocks[1].text).toBe("Igual")
    expect(copy.blocks[1].protectedText).toBe(true)
    expect(copy.blocks[1].frame?.box.x).toBe(0)
    expect(copy.blocks[2].text).toBe("Disponible")
    expect(copy.blocks[2].frame).toBeUndefined()
  })

  it.each(["locked", "rotated", "mirrored", "ambiguous", "duplicate", "inherited", "group", "animated", "autofit", "offset", "vertical"])(
    "refuses position edits on a %s transform or shape", async scenario => {
      const bytes = await changed(doc => {
        const body = all(doc, PPT, "txBody").find(e => e.textContent === "Estudio")!
        const shape = body.parentElement!
        const frame = all(shape, DRAW, "xfrm")[0]
        const props = all(shape, PPT, "cNvPr")[0]
        if (scenario === "locked") {
          const lock = doc.createElementNS(DRAW, "a:spLocks")
          lock.setAttribute("noMove", "1")
          all(shape, PPT, "cNvSpPr")[0].append(lock)
        }
        if (scenario === "rotated") frame.setAttribute("rot", "1800000")
        if (scenario === "mirrored") frame.setAttribute("flipH", "1")
        if (scenario === "ambiguous") frame.parentElement!.append(frame.cloneNode(true))
        if (scenario === "duplicate") props.setAttribute("id", all(doc, PPT, "cNvPr")[0].getAttribute("id")!)
        if (scenario === "inherited") frame.remove()
        if (scenario === "offset") all(frame, DRAW, "off")[0].setAttribute("x", "-10")
        if (scenario === "group") {
          const group = doc.createElementNS(PPT, "p:grpSp")
          shape.replaceWith(group)
          group.append(shape)
        }
        if (scenario === "animated") doc.documentElement.append(doc.createElementNS(PPT, "p:timing"))
        if (scenario === "autofit") all(body, DRAW, "bodyPr")[0].append(doc.createElementNS(DRAW, "a:spAutoFit"))
        if (scenario === "vertical") all(body, DRAW, "bodyPr")[0].setAttribute("vert", "vert")
      })
      const doc = await editOffice("pptx", bytes)
      const index = doc.blocks.findIndex(b => b.text === "Estudio")
      expect(index).toBeGreaterThanOrEqual(0)
      expect(doc.blocks[index].frame).toBeUndefined()
      const changes = new Map([[index, { x: 0, y: 0, w: 1_000_000, h: 1_000_000 }]])
      await expect(doc.save(new Map(), { marks: new Map(), slideBoxes: changes })).rejects.toThrow("unsupported")
    })

  it("parses cm exactly, rejects malformed and out-of-bounds drafts and treats touching edges as adjacent", async () => {
    const { blocks } = await editOffice("pptx", await source())
    const f = blocks[0].frame!
    const origin = { x: 0, y: 0, w: 360_000, h: 360_000 }
    expect(boxFromCentimeters(f, origin, "h", " 0,127 ")?.h).toBe(MIN_EDGE)
    expect(boxFromCentimeters(f, origin, "x", "31.4567")?.x).toBe(11_324_412)
    expect(boxFromCentimeters(f, origin, "h", "19,05")?.h).toBe(f.height)
    for (const raw of ["-0", "1.0,6", "2,3.5", "1e1", "1.", "0.1269", "0,12701", "19.0501", "1 0", ""]) {
      expect(boxFromCentimeters(f, origin, "h", raw), raw).toBeNull()
    }
    expect(overlaps(origin, { ...origin, x: origin.w })).toBe(false)
    expect(overlaps(origin, { ...origin, x: origin.w - 1 })).toBe(true)
    const bottom = anchorFrame(f, origin, "bottom")
    expect(updateFrame(f, bottom, "resize", 0, 1)).toEqual(bottom)
    expect(updateFrame(f, origin, "resize", -1e8, -1e8)).toEqual({ ...origin, w: MIN_EDGE, h: MIN_EDGE })
  })

  it("does not infer dimensions when page size is missing", async () => {
    const data = await changed(doc => all(doc, PPT, "sldSz")[0].remove(), "ppt/presentation.xml")
    const doc = await editOffice("pptx", data)
    expect(doc.blocks.some(row => row.frame)).toBe(false)
  })
})
