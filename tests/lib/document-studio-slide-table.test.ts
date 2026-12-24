import JSZip from "jszip"
import { describe, it, expect } from "vitest"
import { answerDeck } from "@/lib/documents/answer"
import { slideOutline } from "@/lib/documents/structured-text"
import { slideBands } from "@/lib/documents/slide-table"
import { slideCellPositions } from "@/lib/documents/slide-cells"
import { editOffice } from "@/lib/documents/office"
import { createDeck } from "@/lib/documents/slides"
import { createOdf } from "@/lib/documents/opendocument"
import { example } from "@/lib/documents/templates"

async function buffer(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

const notes = "Lectura del comité"
const rows = ["| Ciudad | Serie | MWh | Estado |", "|---|---|---|---|", "| Lima | 0016 | 17 | A \\| B |",
  "| Cusco | 0018 | 19 | <5% & más |", "| Lima | 0019 | −12 | =1+2 |"]
const title = "# Junio"
const source = [title, "- Inicio", ...rows, "- Fin", ":::notes", notes, "---", "# Cierre"].join("\n")
const xml = (text: string) => new DOMParser().parseFromString(text, "application/xml")
const elements = (el: Element | Document, name: string) => Array.from(el.getElementsByTagNameNS("*", name))

it("preserves the visible order and measures one line per cell before placing a native grid", () => {
  const [slide] = slideOutline(source)
  expect(slide.table?.rows).toEqual([["Ciudad", "Serie", "MWh", "Estado"], ["Lima", "0016", "17", "A | B"],
    ["Cusco", "0018", "19", "<5% & más"], ["Lima", "0019", "−12", "=1+2"]])
  expect(slide.table?.columns.map(c => c.right)).toEqual([false, true, true, false])
  expect(slide.table?.columns.reduce((sum, c) => sum + c.width, 0)).toBeCloseTo(11.5)
  const [first, grid, last] = slideBands(slide.lines, slide.table)
  expect(first).toMatchObject({ text: "Inicio" })
  expect(grid).toMatchObject({ table: slide.table })
  expect(last).toMatchObject({ text: "Fin" })
  expect(grid.top).toBeGreaterThan(first.top + first.height)
  expect(last.top).toBeGreaterThan(grid.top + grid.height)
  expect(last.top + last.height).toBeLessThan(6.91)
  expect(slide.notes).toBe(notes)
  for (const lang of [true, false]) expect(slideOutline(example("tplSlides", lang))[1].table?.rows).toHaveLength(3)
})

it("repeats only headers on a long table, separates adjacent tables, and keeps literal notes public", () => {
  const data = Array.from({ length: 13 }, (_, i) => ["Fila " + i, "00" + i, "A | B", ":::notes"])
  const lines = data.map(row => row.map(cell => cell.replace(/\|/g, "\\|")).join(" | "))
  const pages = slideOutline(answerDeck([title, "Resumen", ...rows.slice(0, 2), ...lines, "", ...rows, "",
    ":::notes", "Visible"].join("\n"), "Datos"))
  expect(pages).toHaveLength(4)
  expect(pages.every(page => page.title === "Junio" && !page.notes && page.lines.length <= 7)).toBe(true)
  expect(pages.slice(0, 3).flatMap(p => p.table?.rows.slice(1))).toEqual(data)
  expect(pages.map(p => p.table?.rows[0])).toEqual(Array(4).fill(["Ciudad", "Serie", "MWh", "Estado"]))
  expect(pages.at(-1)!.lines.slice(-2)).toEqual([":::notes", "Visible"])
})

it("leaves malformed, oversized, quoted code or bullet examples as text without dropping a row", () => {
  const wide = "W".repeat(65)
  for (const content of [
    ["A | B", "---|---", "a|b|c"],
    ["A | B | C | D | E | F | G", "--|--|--|--|--|--|--", "1|2|3|4|5|6|7"],
    ["A | B", "---|---", "Lima | " + wide],
    ["~~~md", ...rows, "~~~"],
  ]) {
    const slides = slideOutline(answerDeck([title, ...content].join("\n"), "Otro"))
    expect(slides.every(s => !s.table)).toBe(true)
    expect(slides.flatMap(s => s.lines).join(" ")).toContain(content.at(content[0].startsWith("~~~") ? -2 : -1)!.split("|").find(Boolean)!.trim())
  }
  const bullet = slideOutline([title, ...rows.map(row => "- " + row)].join("\n"))[0]
  expect(bullet.table).toBeUndefined()
  expect(bullet.lines).toEqual(rows)
})

it("declines to infer addresses from repeated or merged slide cells", () => {
  const table = (attr: string) => xml('<table xmlns="grid"><table-row><table-cell ' + attr + '><p>Uno</p></table-cell></table-row></table>')
  expect([...slideCellPositions(table(""), "grid").values()]).toEqual(["T1 · A1"])
  for (const attr of ['number-columns-repeated="99"', 'number-columns-spanned="2"', 'rowSpan="3"']) {
    expect(slideCellPositions(table(attr), "grid").size).toBe(0)
  }
})

describe.each(["pptx", "odp"])("editable native %s tables", format => {
  it("reopens an edited cell, leaving identical text, leading zeros, literal formulas, notes and the input intact", async () => {
    const ppt = format === "pptx"
    const original = await buffer(ppt ? await createDeck(source) : await createOdf(format, source))
    const snapshot = original.slice(0)
    const doc = await editOffice(format, original)
    expect(doc.blocks.filter(b => b.text === "Lima").map(b => b.location)).toEqual(["1 · T1 · A2", "1 · T1 · A4"])
    expect(doc.blocks.map(b => b.text)).toEqual(["Junio", "Inicio", ...slideOutline(source)[0].table!.rows.flat(), "Fin", "Cierre"])
    const selected = doc.blocks.findIndex(b => b.location === "1 · T1 · A4")
    const copy = await buffer(await doc.save(new Map([[selected, "Piura"]]), {
      marks: ppt ? new Map([[selected, [{ start: 0, end: 5, style: "italic" as const }]]]) : new Map(), slideOrder: [1, 0],
    }))
    const pkg = await JSZip.loadAsync(copy)
    const data = xml(await pkg.file(ppt ? "ppt/slides/slide1.xml" : "content.xml")!.async("string"))
    expect(elements(data, "parsererror")).toHaveLength(0)
    const tables = elements(data, ppt ? "tbl" : "table")
    expect(tables).toHaveLength(1)
    expect(elements(tables[0], ppt ? "tr" : "table-row")).toHaveLength(4)
    const cells = elements(tables[0], ppt ? "tc" : "table-cell")
    expect(cells).toHaveLength(16)
    // The text of a:tc also includes whitespace between border/fill tags.
    const values = cells.map(c => elements(c, ppt ? "t" : "p").map(n => n.textContent).join(""))
    expect(values).toEqual(slideOutline(source)[0].table!.rows.flat().map((v, i) => i === 12 ? "Piura" : v))
    expect(tables[0].textContent).not.toContain(notes)
    expect(elements(tables[0], "f")).toHaveLength(0)
    if (ppt) {
      expect(elements(cells[12], "rPr")[0].getAttribute("i")).toBe("1")
      expect(elements(cells[4], "rPr")[0].getAttribute("i")).not.toBe("1")
    } else {
      expect(elements(data, "graphic-properties").filter(el => el.getAttribute("draw:fill") === "none")).toHaveLength(2)
    }
    const reopened = await editOffice(format, copy)
    expect(reopened.blocks[0].text).toBe("Cierre")
    expect(reopened.blocks.filter(b => b.text === "Lima").map(b => b.location)).toEqual(["2 · T1 · A2"])
    expect(reopened.blocks.find(b => b.text === "Piura")?.location).toBe("2 · T1 · A4")
    expect(reopened.speakerNotes?.get(1)).toBe(notes)
    expect(new Uint8Array(original)).toEqual(new Uint8Array(snapshot))
  })
})

it.each(["pptx", "odp"])("fills just one empty %s cell and keeps the grid shape after clearing a neighbour", async format => {
  const ppt = format === "pptx"
  const grid = "# Mediciones\n| Ciudad |  |\n| --- | --- |\n| Lima |  |\n|  | Cusco |\n|  |  |"
  const bytes = await buffer(ppt ? await createDeck(grid) : await createOdf("odp", grid))
  const copy = await editOffice(format, bytes)
  const cell = (address: string) => copy.blocks.findIndex(b => b.location === "1 · T1 · " + address)
  expect(copy.blocks).toHaveLength(9)
  expect(copy.blocks[cell("A3")].text).toBe("")
  const changes = new Map([[cell("B1"),"Destino"], [cell("B3"),""], [cell("A3"),"Puno"]])
  const data = await buffer(await copy.save(changes, { marks: ppt ?
    new Map([[cell("B1"), [{ start: 0, end: 7, style: "bold" as const }]]]) : new Map() }))
  const out = await editOffice(format, data)
  expect(out.blocks.map(b => b.location)).toEqual(copy.blocks.map(b => b.location))
  expect(out.blocks.map(b => b.text)).toEqual(["Mediciones", "Ciudad", "Destino", "Lima", "", "Puno", "", "", ""])
  if (ppt) {
    const doc = xml(await (await JSZip.loadAsync(data)).file("ppt/slides/slide1.xml")!.async("string"))
    const cells = elements(doc, "tc")
    expect(elements(cells[1], "rPr")[0].getAttribute("b")).toBe("1")
    expect(elements(elements(cells[1], "rPr")[0], "srgbClr")[0].getAttribute("val")).toBe("FFFFFF")
    expect(elements(cells[3], "r")).toHaveLength(0)
    expect(elements(cells[6], "r")).toHaveLength(0)
    expect(elements(cells[7], "r")).toHaveLength(0)
  }
})
