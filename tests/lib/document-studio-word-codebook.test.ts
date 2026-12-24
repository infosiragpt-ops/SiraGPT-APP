import { beforeAll, describe, expect, it } from "vitest"
import { Document, Packer, Paragraph } from "docx"
import ExcelJS from "exceljs"
import {
  addCategory, assign, dictionary, evidence, limits, passage, prepare, previewDictionary, restore, validateAnalysis,
  type Analysis, type Source,
} from "@/lib/documents/word-categories"

const parent = "a76cf0d7-fa4d-4eab-95df-0972c401446e"
const child = "bf94cc8a-414a-453d-8d41-b82633467d93"
const last = "c35a318b-d30b-487b-b2ba-c13ef24b9499"
const group = '<r:Code name="Servicio" guid="' + parent + '" isCodable="false">'
const item = '<r:Code guid="' + child + '" name="Demora &amp; trato" isCodable="1" color="#1964ac">' +
  '<r:Description>Tiempo &lt; alto\n🪻</r:Description></r:Code>'
const sibling = '<r:Code name="Cancelación" guid="' + last + '" isCodable="true"/>'
const book = (body = group + item + "</r:Code>") =>
  '<?xml version="1.0" encoding="UTF-8"?><r:CodeBook xmlns:r="urn:QDA-XML:codebook:1.0" ' +
  'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="urn:QDA-XML:codebook:1.0 local.xsd">' +
  '<r:Codes>' + body + '</r:Codes></r:CodeBook>'
const utf8 = (value: string) => new TextEncoder().encode(value).buffer
const empty = { codes: [], links: [] }
let source: Source

beforeAll(async () => {
  const doc = new Document({ sections: [{ children: [new Paragraph("🪻 demora y demora")] }] })
  source = await prepare(Uint8Array.from(await Packer.toBuffer(doc)).buffer)
}, 20_000)

function preview(state: Analysis = empty, xml = book()) {
  return previewDictionary(source, state, utf8(xml))
}

describe("Word and REFI-QDA codebooks", () => {
  it.each(["es", "en"] as const)("reopens a literal Excel backup and round trips a nested dictionary in %s", async language => {
    const before = await source.snapshot.arrayBuffer()
    const initial = addCategory(empty, "Anterior", "Ya existía")
    const range = passage(source, 1, 12, 18)
    const current = assign(source, initial, { ...range, guid: initial.codes[0].guid, memo: "=2+3" })
    const plan = preview(current, "\uFEFF" + book())
    expect(plan.added.size).toBe(2)
    expect(current.codes).toEqual(initial.codes)
    expect(plan.next.links).toBe(current.links)
    expect(plan.incoming).toEqual([
      { name: "Servicio", guid: parent, description: "", codable: false },
      { name: "Demora & trato", guid: child, parent, description: "Tiempo < alto\n🪻", color: "#1964ac" },
    ])
    expect(() => assign(source, plan.next, { ...range, guid: parent, memo: "" })).toThrow("selection")
    const state = assign(source, plan.next, { ...range, guid: child, memo: "Segunda cita" })
    const workbook = await evidence(source, state, language)
    const restored = await restore(source, await workbook.arrayBuffer())
    expect(restored).toEqual(state)
    expect(restored.links[0]).toMatchObject({ start: 12, end: 18, quote: "demora", memo: "=2+3" })
    const xml = await (await dictionary(restored)).text()
    expect(xml).not.toContain("Segunda cita")
    expect(xml).not.toContain("demora")
    expect(preview(empty, xml).next.codes).toEqual(state.codes)
    expect(preview(state, xml).next).toBe(state)
    expect(new Uint8Array(await source.snapshot.arrayBuffer())).toEqual(new Uint8Array(before))
  }, 20_000)

  it("adds a sibling using the existing parent spelling and keeps roots in document order", () => {
    const initial = addCategory(preview().next, "Último", "Otra familia")
    const plan = preview(initial, book(group + item + sibling + "</r:Code>").replace(parent, parent.toUpperCase())
      .replace(child, child.toUpperCase()).replace("1964ac", "1964AC").replace("false", "0"))
    expect([...plan.added]).toEqual([last])
    expect(plan.next.codes.map(code => code.guid)).toEqual([parent, child, last, initial.codes[2].guid])
    expect(plan.next.codes[2].parent).toBe(parent)
    expect(plan.next.codes[1]).toBe(initial.codes[1])
    expect(initial.codes).toHaveLength(3)
  })

  it("preserves prior assignments on conflicts in identity, hierarchy and the last entry of a batch", () => {
    const current = assign(source, preview().next, { ...passage(source, 1, 4, 10), memo: "Primera", guid: child })
    const original = JSON.stringify(current)
    for (const conflict of [
      book().replace(child, last), book().replace("Servicio", "Otro"), book().replace("false", "1"),
      book().replace("1964ac", "222222"), book().replace("Tiempo", "Nuevo"), book(item),
      book(sibling + group.replace("Servicio", "SERVICIO").replace(parent, crypto.randomUUID()) + "</r:Code>"),
    ]) {
      expect(() => preview(current, conflict)).toThrow("conflict")
      expect(JSON.stringify(current)).toBe(original)
    }
  })

  it.each([
    ["foreign namespace", book().replace("urn:QDA-XML", "other")],
    ["wrong type", book().replace("UTF-8", "UTF-16")],
    ["empty book", book("")], ["mixed text", book("oops" + item)],
    ["sets", book().replace("</r:CodeBook>", "<r:Sets/></r:CodeBook>")],
    ["attribute extension", book().replace("isCodable", "foreign=\"1\" isCodable")],
    ["missing flag", book().replace(' isCodable="1"', "")],
    ["missing id", book().replace(child, "")], ["case-folded id", book().replace(child, parent.toUpperCase())],
    ["bad color", book().replace("#1964ac", "green")], ["bad boolean", book().replace("false", "false ")],
    ["ambiguous names", book(sibling + sibling.replace(last, child).replace("Cancelación", "CANCELACIO\u0301N"))],
    ["nested label", book().replace("Tiempo", "<r:Code/>")],
    ["repeated description", book().replace("Tiempo", "</r:Description><r:Description>")],
    ["xml with type declaration", book().replace("<r:CodeBook", "<!DOCTYPE CodeBook><r:CodeBook")],
    ["instructions", book().replace("<r:Codes>", "<?xml-stylesheet?><r:Codes>")],
    ["too long", book().replace("Tiempo", "x".repeat(limits.description))],
    ["invalid xml", book().slice(0, -1)],
    ["too deep", book(Array.from({ length: 25 }, (_, i) => group.replace(parent, crypto.randomUUID())
      .replace("Servicio", String(i))).join("") + "</r:Code>".repeat(25))],
  ])("rejects %s instead of flattening it", (_, xml) => {
    expect(() => preview(empty, xml)).toThrow("invalidBook")
  })

  it("bounds input bytes, incoming count and total after combining libraries", () => {
    for (const bytes of [new ArrayBuffer(0), new ArrayBuffer(limits.book + 1), new Uint8Array([0xff, 0xfe]).buffer]) {
      expect(() => previewDictionary(source, empty, bytes)).toThrow("invalidBook")
    }
    const data = Array.from({ length: limits.codes }, (_, i) =>
      sibling.replace(last, crypto.randomUUID()).replace("Cancelación", String(i))).join("")
    expect(() => preview(empty, book(data + item))).toThrow("invalidBook")
    expect(() => preview(preview().next, book(data))).toThrow("limit")
    expect(preview(empty, book(data)).next.codes).toHaveLength(limits.codes)
  })

  it("does not resume a workbook with an altered color, group relationship or codability", async () => {
    const initial = preview().next
    const buf = await (await evidence(source, initial, "es")).arrayBuffer()
    const book = new ExcelJS.Workbook()
    await book.xlsx.load(buf)
    const table = book.worksheets[1]
    expect(table.columnCount).toBe(7)
    for (const [address, change] of [["F3", "#dddddd"], ["G2", "true"], ["E3", ""], ["E3", child]]) {
      const cell = table.getCell(address)
      const before = cell.value
      cell.value = change
      await expect(restore(source, Uint8Array.from(await book.xlsx.writeBuffer()).buffer)).rejects.toThrow("workbook")
      cell.value = before
    }
    expect(() => validateAnalysis(source, { codes: [{ ...initial.codes[1], parent }], links: [] })).toThrow("name")
  }, 20_000)
})
