import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { wordWithRepeats } from "../fixtures/word-changes"
import { editOffice } from "@/lib/documents/office"
import { effectiveText, freshReview, resetBlock, revision, wordDecision, type Review } from "@/lib/documents/history"
import { chooseWordGroup, groupContext, unresolvedGroups } from "@/lib/documents/review-text"
import { all, attribute, first, WORD } from "@/lib/documents/xml-package"
import { trackableParagraph } from "@/lib/documents/word-revisions"
import type { EditableCopy, WordDecision, WordSelections } from "@/lib/documents/model"

const path = "word/document.xml"
const source = async () => Uint8Array.from(await wordWithRepeats()).buffer

function bytes(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

async function parse(input: ArrayBuffer) {
  const zip = await JSZip.loadAsync(input, { checkCRC32: true })
  const xml = new DOMParser().parseFromString(await zip.file(path)!.async("string"), "application/xml")
  const [first, second] = all(xml, WORD, "p")
  const pending = Array.from(first.children).filter(e => ["ins", "del"].includes(e.localName))
  const ids = pending.map(e => attribute(e, WORD, "id"))
  const text = all(first, WORD, "t").map(n => n.textContent).join("")
  return { zip, first, second, pending, text, ids }
}

function decide(doc: EditableCopy, state: Review, group: number, value: WordDecision | null) {
  const action = chooseWordGroup(doc.blocks[0], state.design.wordReview?.get(0), group, value)
  return wordDecision(state, doc.blocks, 0, action)
}

describe("independent changes in a Word paragraph", () => {
  it("rejects only the second repeated replacement, preserving the first revision including author, date and runs", async () => {
    const input = await source(), snapshot = input.slice(0)
    const doc = await editOffice("docx", input)
    const block = doc.blocks[0]
    expect(block.revisionIds).toEqual(["del:7|ins:8", "del:9|ins:10"])
    expect(JSON.stringify(block)).not.toContain("Equipo de prueba")
    expect(groupContext(block.revision!, 0)).toEqual({
      before: "Venta Norte ", removed: "10", added: "20", after: " y venta Sur ",
    })
    expect(groupContext(block.revision!, 1)).toEqual({
      before: " y venta Sur ", removed: "10", added: "20", after: " unidades.",
    })
    const state = decide(doc, freshReview(), 1, "reject")
    expect(state.value.size).toBe(0)
    expect(unresolvedGroups(block, state.design.wordReview?.get(0))).toEqual([0])
    expect(effectiveText(block, 0, state)).toBe("Venta Norte 20 y venta Sur 10 unidades.")
    const undo = revision(state, "undo")
    expect(effectiveText(block, 0, undo)).toBe(block.text)
    expect(revision(undo, "redo").design.wordReview).toEqual(state.design.wordReview)
    expect(resetBlock(state, 0).design.wordReview?.size).toBe(0)
    expect(decide(doc, state, 1, null).design.wordReview?.size).toBe(0)
    const saved = await bytes(await doc.save(state.value, state.design))
    const before = await parse(input), after = await parse(saved)
    expect(after.ids).toEqual(["7", "8"])
    expect(after.pending.every((node, i) => node.isEqualNode(before.pending[i]))).toBe(true)
    expect(after.second.isEqualNode(before.second)).toBe(true)
    expect(after.text).toBe("Venta Norte 20 y venta Sur 10 unidades.")
    expect(first(all(after.first, WORD, "t").find(t => t.textContent === "10")!.parentElement!, WORD, "i")).toBeTruthy()
    for (const key of Object.keys(before.zip.files)) {
      if (key !== path && !before.zip.files[key].dir) expect(await after.zip.file(key)!.async("base64")).toBe(await before.zip.file(key)!.async("base64"))
    }
    const reopened = await editOffice("docx", saved)
    expect(reopened.blocks[0].revisionIds).toBeUndefined()
    expect(unresolvedGroups(reopened.blocks[0])).toEqual([0])
    const fullyResolved = wordDecision(freshReview(), reopened.blocks, 0, "reject")
    const resolved = await parse(await bytes(await reopened.save(fullyResolved.value, fullyResolved.design)))
    expect(resolved.ids).toEqual([])
    expect(resolved.text).toBe("Venta Norte 10 y venta Sur 10 unidades.")
    expect(input).toEqual(snapshot)
  })

  it("mixes choices, reopens just one, then applies the paragraph decision without flattening the remaining style", async () => {
    const doc = await editOffice("docx", await source())
    const both = decide(doc, decide(doc, freshReview(), 0, "reject"), 1, "accept")
    expect(unresolvedGroups(doc.blocks[0], both.design.wordReview?.get(0))).toEqual([])
    const result = await parse(await bytes(await doc.save(both.value, both.design)))
    expect(result.ids).toEqual([])
    expect(result.text).toBe("Venta Norte 10 y venta Sur 20 unidades.")
    expect(first(all(result.first, WORD, "t").find(t => t.textContent === "20")!.parentElement!, WORD, "b")).toBeTruthy()
    const restored = decide(doc, both, 1, null)
    expect((await parse(await bytes(await doc.save(restored.value, restored.design)))).ids).toEqual(["9", "10"])
    const whole = wordDecision(restored, doc.blocks, 0, "accept")
    expect(effectiveText(doc.blocks[0], 0, whole)).toBe("Venta Norte 20 y venta Sur 20 unidades.")
    expect(unresolvedGroups(doc.blocks[0], decide(doc, whole, 0, null).design.wordReview?.get(0))).toEqual([0])
    expect(revision(whole, "undo").design.wordReview).toEqual(restored.design.wordReview)
  })

  it("keeps native ids tied to their original paragraph and verifies all selections against the source on export", async () => {
    const data = await source()
    const doc = await editOffice("docx", data)
    const action = chooseWordGroup(doc.blocks[0], undefined, 1, "reject") as WordSelections
    expect(() => chooseWordGroup(doc.blocks[0], undefined, 2, "accept")).toThrow("unsupported")
    const save = (selection: WordSelections) => doc.save(new Map(), { marks: new Map(), wordReview: new Map([[0, selection]]) })
    for (const changed of [
      { ids: [...action.ids].reverse() }, { choices: ["accept"] }, { choices: [null, null] },
      { choices: [null, "suggest"] }, { location: "2" }, { parts: [] },
    ]) await expect(save({ ...action, ...changed } as WordSelections)).rejects.toThrow("unsupported")
    await expect(doc.save(new Map([[0, "Cambio directo"]]), { marks: new Map(), wordReview: new Map([[0, action]]) })).rejects.toThrow()
    const stale = await JSZip.loadAsync(data)
    stale.file(path, (await stale.file(path)!.async("string")).replace("venta Sur", "venta Nueva"))
    const other = await editOffice("docx", await stale.generateAsync({ type: "arraybuffer" }))
    await expect(other.save(new Map(), { marks: new Map(), wordReview: new Map([[0, action]]) })).rejects.toThrow("unsupported")
    const choices = [...action.choices]
    const current = save({ ...action, choices })
    choices[1] = "accept"
    expect((await parse(await bytes(await current))).text).toBe("Venta Norte 20 y venta Sur 10 unidades.")
  })

  it("can resolve isolated insertion or deletion without absorbing original text", async () => {
    const input = await JSZip.loadAsync(await source())
    const xml = new DOMParser().parseFromString(await input.file(path)!.async("string"), "application/xml")
    all(xml, WORD, "del")[0].remove()
    all(xml, WORD, "ins")[1].remove()
    input.file(path, new XMLSerializer().serializeToString(xml))
    const doc = await editOffice("docx", await input.generateAsync({ type: "arraybuffer" }))
    expect(doc.blocks[0].revisionIds).toEqual(["ins:8", "del:9"])
    const one = decide(doc, freshReview(), 0, "reject")
    expect((await parse(await bytes(await doc.save(one.value, one.design)))).ids).toEqual(["9"])
    const both = decide(doc, one, 1, "reject")
    const result = await parse(await bytes(await doc.save(both.value, both.design)))
    expect(result.ids).toEqual([])
    expect(result.text).toBe("Venta Norte  y venta Sur 10 unidades.")
  })

  it("does not split ambiguous replacements, fields, moves, links, tables, empty separators or duplicate ids", async () => {
    const input = await parse(await source())
    const del = input.pending[0].outerHTML, ins = input.pending[1].outerHTML
    const second = input.pending[2].outerHTML + input.pending[3].outerHTML
    const keep = "<w:r><w:t> y </w:t></w:r>"
    function parts(body: string, cell = false) {
      const doc = new DOMParser().parseFromString('<w:body xmlns:w="' + WORD + '">' +
        (cell ? "<w:tbl><w:tr><w:tc>" : "") + "<w:p>" + body + "</w:p>" +
        (cell ? "</w:tc></w:tr></w:tbl>" : "") + "</w:body>", "application/xml")
      return trackableParagraph(first(doc, WORD, "p")!, cell)?.revisionIds
    }
    const ordinary = del + ins + keep + second
    expect(parts(ordinary)).toHaveLength(2)
    for (const candidate of [
      del + ins.replace("Equipo de prueba", "Otra persona") + keep + second,
      del + ins.replace("2025-", "2019-") + keep + second,
      del + ins + second, del + ins + keep.replace(" y ", " ") + second, del + ins + keep + del + ins,
      del + ins + "<w:fldSimple/>" + keep + second, del + ins + "<w:moveFrom/>" + keep + second,
      del + ins + "<w:hyperlink>" + keep + "</w:hyperlink>" + second,
      del + ins + "<w:r><w:footnoteReference w:id=\"3\"/></w:r>" + keep + second,
      del + ins + "<w:bookmarkStart w:id=\"17\"/>" + keep + second,
    ]) expect(parts(candidate)).toBeUndefined()
    expect(parts(ordinary, true)).toBeUndefined()
  })
})
