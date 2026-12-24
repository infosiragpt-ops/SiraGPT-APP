import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import ExcelJS from "exceljs"
import type { ReaderResponse, SourceLink } from "@/lib/chat/browser-reader"
import {
  addQuote, captureReading, citationTable, filterPassages, forgetReading, freshNotebook, NOTE_LIMIT,
  PASSAGE_LIMIT, passageKey, QUOTE_LIMIT, quotedText, storeReading, type Reading,
} from "@/lib/chat/reader-notebook"
import { measure, readingParts } from "@/lib/documents/reading-layout"
import { makeReadingReport, readingReferences } from "@/lib/documents/reader-report"
import { openDocumentBytes } from "@/lib/documents/studio"

const at = Date.UTC(2025, 5, 12, 23, 7)
const address = "https://sur.example.org/noticias"
const destination = "https://docs.example.org/calor?site=sur&tipo=local"
const rows = "  Señal  de Junio\r\n   Río azul\nRío azul \n=SUM(90,5)\n# Título sin formato\nLa cifra es 20 🪻"
const selected: SourceLink[] = [address, "https://norte.example.org/report", "https://no.example.org/data"]
  .map(url => ({ url, title: "Search snippet", domain: "untrusted.example.org" }))

const page = (text = rows, url = destination) => ({ kind: "page", title: "Datos del sur", url, text,
  domain: "untrusted.example.org", truncated: false } as const)
const capture = () => captureReading(address, page(), at)
const quote = (reading: Reading, index: number, note = "") => ({
  reading, index, from: 0, to: reading.passages[index].text.length, note,
})

function example() {
  const south = capture()
  const north = captureReading(selected[1].url, { ...page("Otro dato", "https://norte.example.org/datos"), truncated: true }, at + 100)
  let book = storeReading(storeReading(freshNotebook(), north), south)
  for (const q of [quote(south, 2, "Repetición 2"), quote(north, 0, "Verificar\nTotal"), quote(south, 3, "+20%"),
    quote(south, 4)]) book = addQuote(book, q)
  return { ...book, topic: "Fuentes de junio", summary: "Resumen personal" }
}

describe("ephemeral comparison workbook", () => {
  it("identifies the final hostname, preserves all offsets and distinguishes the second occurrence after search", () => {
    const data = capture()
    expect(data.domain).toBe("docs.example.org")
    expect(data.requested).toBe(address)
    expect(data.url).toBe(destination)
    expect(filterPassages(data, "Señal de junio").map(p => p.text)).toEqual(["Señal  de Junio"])
    expect(filterPassages(data, "Senal de junio")).toHaveLength(0)
    const matches = filterPassages(data, "riO")
    expect(matches.map(p => p.index)).toEqual([1, 2])
    for (const row of data.passages) expect(rows.slice(row.start, row.start + row.text.length)).toBe(row.text)
    const [first, second] = matches.map(p => quote(data, p.index))
    expect(passageKey(first)).not.toEqual(passageKey(second))
    let b = storeReading(freshNotebook(), data)
    b = addQuote(addQuote(b, second), first)
    expect(addQuote(b, second)).toBe(b)
    const [two, one] = citationTable(b, selected).entries
    expect(two.offset).toBeGreaterThan(one.offset)
    expect(rows.slice(two.offset, two.end)).toBe("Río azul")
    expect(two.passage).toBe(3)
    expect(quotedText({ ...first, from: 4 })).toBe("azul")
    const last = quote(data, data.passages.length - 1)
    expect(() => quotedText({ ...last, to: last.to - 1 })).toThrow()
  })

  it("never changes the snapshot under a quote and invalidates deleted or foreign references", () => {
    const book = example()
    const changed = captureReading(address, page("Una página distinta"), at + 5)
    expect(storeReading(book, changed)).toBe(book)
    expect(() => addQuote(book, quote(changed, 0))).toThrow()
    const reduced = forgetReading(book, address)
    expect(reduced.quotes.map(quotedText)).toEqual(["Otro dato"])
    expect(() => citationTable({ ...reduced, quotes: book.quotes }, selected)).toThrow()
    expect(() => citationTable(book, selected.slice(1))).toThrow()
    expect(() => citationTable(book, [...selected, selected[0]])).toThrow()
    expect(() => citationTable(book, [selected[0], selected[0]])).toThrow()
    expect(() => citationTable({ ...book, quotes: [book.quotes[0], book.quotes[0]] }, selected)).toThrow()
    expect(() => citationTable({ ...book, summary: "\x01" }, selected)).toThrow()
    expect(() => citationTable({ ...book, topic: "x".repeat(121) }, selected)).toThrow()
    expect(() => addQuote(book, quote(book.readings[1], 0, "x".repeat(NOTE_LIMIT + 1)))).toThrow()
    for (const changes of [{ index: -1 }, { from: -1 }, { from: 1.5 }, { to: 99 }, { from: 3, to: 3 }]) {
      expect(() => quotedText({ ...book.quotes[0], ...changes })).toThrow()
    }
  })

  it("bounds pathological lines, keeps valid Unicode and reports clipping without false matches", () => {
    const text = "A".repeat(PASSAGE_LIMIT - 1) + "🌊" + "Z".repeat(3000)
    const data = captureReading(address, page(text), at)
    expect(data.passages.every(p => p.text.length <= PASSAGE_LIMIT)).toBe(true)
    expect(data.passages.map(p => p.text).join("")).toEqual(text)
    expect(data.partial).toBe(false)
    const many = captureReading(address, page("X\n".repeat(603)), at)
    expect(many.passages).toHaveLength(600)
    expect(many.partial).toBe(true)
    let b = storeReading(freshNotebook(), many)
    for (let i = 0; i < QUOTE_LIMIT; i++) b = addQuote(b, quote(many, i))
    expect(() => addQuote(b, quote(many, QUOTE_LIMIT))).toThrow("limit")
    expect(addQuote(b, quote(many, 0))).toBe(b)
  })

  it("counts final destinations once and includes only read pages in the bibliography", () => {
    const same = captureReading(selected[1].url, { ...page(), title: "Otros datos" }, at)
    const first = captureReading(address, { ...page(), title: "Fuente\nAU  - línea" }, at)
    const b = addQuote(storeReading(storeReading(freshNotebook(), same), first), quote(first, 0))
    const table = citationTable(b, selected)
    expect(table.unique).toBe(1)
    expect(table.sources[1].sameAs).toBe(1)
    expect(table.sources[2].state).toBe("missing")
    const ris = readingReferences(table)
    expect(ris.match(/^TY  - ELEC/gm)).toHaveLength(1)
    expect(ris).toContain("Y2  - 2025/06/12")
    expect(ris).toContain("UR  - " + destination)
    expect(ris).not.toMatch(/^AU  -|^PY  -|Search snippet|no\.example/gm)
  })

  it.each([
    { ...page(), url: "file:///home" }, { ...page(), url: "https://example.org/?token=fiction" },
    { ...page(), text: "" }, { ...page(), text: "\n  " }, { ...page(), text: "x".repeat(36001) },
    { ...page(), title: "\u202e" }, { ...page(), truncated: "false" }, { ...page(), kind: "search" },
  ])("refuses malformed page data %#", result => {
    expect(() => captureReading(address, result as ReaderResponse, at)).toThrow()
  })
})

function bytes(file: Blob) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(file)
  })
}

describe("report files", () => {
  it("opens a native Word report with passive passages and attributed links in the editor", async () => {
    const file = await makeReadingReport(example(), selected, "docx", true)
    expect(file.name).toBe("Fuentes de junio.docx")
    const source = await bytes(file)
    const zip = await JSZip.loadAsync(source, { checkCRC32: true })
    const xml = await zip.file("word/document.xml")!.async("string")
    expect(xml).toContain("Fuente [1]    ·    Pasaje 3")
    expect(xml).toContain("Lectura parcial")
    expect(xml).toContain("Sin lectura")
    expect(xml).toContain("# Título sin formato")
    expect(xml).not.toContain("Search snippet")
    const rels = new DOMParser().parseFromString(await zip.file("word/_rels/document.xml.rels")!.async("string"), "application/xml")
    expect(Array.from(rels.querySelectorAll("Relationship[TargetMode=External]"), r => r.getAttribute("Target")))
      .toEqual(expect.arrayContaining([destination, address]))
    const doc = await openDocumentBytes(file.name, source)
    const texts = doc.blocks.map(b => b.text)
    expect(texts).toContain("Río azul")
    expect(texts).toContain("=SUM(90,5)")
    expect(texts).toContain("Repetición 2")
    const note = texts.indexOf("Resumen personal")
    const output = await doc.save(new Map([[note, "Resumen editado"]]))
    const reopened = await openDocumentBytes(file.name, await bytes(output))
    expect(reopened.blocks[note].text).toBe("Resumen editado")
    expect(reopened.blocks.map(b => b.text)).toContain("Río azul")
  })

  it("stores quotation text like formulas literally and includes real source positions and empty statuses in Excel", async () => {
    const file = await makeReadingReport(example(), selected, "xlsx", true)
    const source = await bytes(file)
    const book = new ExcelJS.Workbook()
    await book.xlsx.load(source)
    expect(book.worksheets.map(ws => ws.name)).toEqual(["Citas", "Fuentes", "Síntesis"])
    const [citations, origins, summary] = book.worksheets
    expect(citations.getCell("B4").value).toBe("=SUM(90,5)")
    expect(citations.getCell("B4").formula).toBeUndefined()
    expect(citations.getCell("C4").value).toBe("+20%")
    expect(citations.getCell("C4").alignment?.wrapText).toBe(true)
    expect(citations.getCell("C3").value).toBe("Verificar\nTotal")
    expect(citations.getCell("I2").value).toBe(rows.lastIndexOf("Río azul"))
    expect(origins.getCell("D2").value).toBe(destination)
    expect(origins.getCell("C4").value).toBe("Sin lectura")
    expect(summary.getCell("B3").value).toBe("Resumen personal")
    expect((await openDocumentBytes(file.name, source)).blocks.some(b => b.text === "# Título sin formato")).toBe(true)
  })

  it("exports an English RIS file for distinct read sources with actual access dates only", async () => {
    const file = await makeReadingReport({ ...example(), topic: "" }, selected, "ris", false)
    expect(file.name).toBe("Reading report.ris")
    const ris = new TextDecoder().decode(await bytes(file))
    expect(ris.match(/^TY  - /gm)).toHaveLength(2)
    expect(ris).toContain("Y2  - 2025/06/12")
    expect(ris).not.toMatch(/no\.example|Repetición|Resumen personal/)
  })
})

describe("traceable research deliverables", () => {
  it.each([true, false])("keeps each source with its own numbered original and final links (es=%s)", async es => {
    const report = await makeReadingReport(example(), selected, "docx", es)
    const zip = await JSZip.loadAsync(await bytes(report))
    const xml = new DOMParser().parseFromString(await zip.file("word/document.xml")!.async("string"), "application/xml")
    const paragraphs = Array.from(xml.getElementsByTagNameNS("*", "p"))
    const index = paragraphs.findIndex(p => p.textContent === destination)
    expect(index).toBeGreaterThan(1)
    const source = paragraphs.slice(index - 2, index + 3)
    expect(source[0].textContent).toContain("[1]")
    expect(source[3].textContent).toBe((es ? "Enlace seleccionado" : "Selected link") + " [1]")
    expect(source[4].textContent).toBe(address)
    const has = (p: Element, tag: string) => p.getElementsByTagNameNS("*", tag).length === 1
    expect(source.map(p => has(p, "keepNext"))).toEqual([true, true, true, true, false])
    expect(source.filter(p => has(p, "hyperlink")).map(p => has(p, "keepLines"))).toEqual([true, true])
    expect(paragraphs[index + 3].textContent).toContain("[2]")
    const last = paragraphs.find(p => p.textContent === selected[2].url)!
    expect(has(last, "keepLines")).toBe(true)
    expect(has(last, "keepNext")).toBe(false)
  })

  it.each([true, false])("retains the exact reader offsets of equal excerpts within one paragraph (es=%s)", async es => {
    const line = "🌊 Se publicó 42 en enero y 42 en junio."
    const text = "Balance\r\n  " + line
    const reading = captureReading(address, page(text), at)
    let book = storeReading(freshNotebook(), reading)
    // Capture in reverse order so text lookup or sequential matching fails.
    for (const from of [line.lastIndexOf("42"), line.indexOf("42")]) {
      book = addQuote(book, { reading, index: 1, from, to: from + 2, note: "" })
    }
    const report = await makeReadingReport(book, selected.slice(0, 1), "docx", es)
    const copy = await openDocumentBytes(report.name, await bytes(report))
    const citations = copy.blocks.filter(block => block.originalFootnotes?.length)
    expect(citations.map(citation => citation.text)).toEqual(["42", "42"])
    for (const [index, start] of [text.lastIndexOf("42"), text.indexOf("42")].entries()) {
      const note = citations[index].originalFootnotes![0].text
      expect(note).toContain(es ? "Pasaje 2" : "Passage 2")
      expect(note).toContain((es ? "Posiciones" : "Positions") + " [" + start + ", " + (start + 2) + ")")
      expect(note).toContain("UTF-16")
      expect(note).toContain(destination)
      expect(note).not.toContain("enero")
    }
  })

  it("uses a native editable Word note for each selected passage, including repeated text and partial sources", async () => {
    const report = await makeReadingReport(example(), selected, "docx", true)
    const source = await bytes(report)
    const opened = await openDocumentBytes(report.name, source)
    const blocks = opened.blocks.filter(b => b.originalFootnotes?.length)
    expect(blocks.map(b => b.text)).toEqual(["Río azul", "Otro dato", "=SUM(90,5)", "# Título sin formato"])
    expect(blocks.map(b => b.originalFootnotes![0].id)).toEqual([1, 2, 3, 4])
    const [first, second] = blocks.map(b => b.originalFootnotes![0])
    expect(first.text).toContain("Pasaje 3")
    expect(first.text).toContain(destination)
    expect(first.text).toContain("Datos del sur")
    expect(first.text).not.toContain("Search snippet")
    expect(second.text).toContain("Lectura parcial")
    expect(second.text).toContain("norte.example.org")
    for (const block of blocks) expect(block.originalFootnotes![0].end).toBe(block.text.length)
  })
})

describe("editable presentation from browser evidence", () => {
  it("preserves exact passages, speaker notes and provenance without requesting a resource", async () => {
    const report = await makeReadingReport(example(), selected, "pptx", true)
    expect(report.name).toBe("Fuentes de junio.pptx")
    const input = await bytes(report)
    const reopened = await openDocumentBytes(report.name, input)
    expect(reopened.format).toBe("pptx")
    expect(reopened.unreviewedNotes).toBeFalsy()
    expect(reopened.slides).toHaveLength(7)
    const content = reopened.blocks.map(item => item.text)
    for (const text of ["Fuentes de junio", "Resumen personal", "Río azul", "=SUM(90,5)", "# Título sin formato", "Otro dato"]) {
      expect(content).toContain(text)
    }
    expect(content.join(" ")).not.toMatch(/Search snippet|untrusted\.example|Repetición 2/)
    const block = reopened.blocks.findIndex(b => b.text === "Río azul")
    const anchor = reopened.blocks[block].speaker!
    const note = reopened.speakerNotes?.get(anchor)!
    for (const text of ["Pasaje 3", "Repetición 2", destination, address]) expect(note).toContain(text)
    const book = [...reopened.speakerNotes!.values()].join("\n")
    for (const text of ["Lectura parcial", "Verificar\nTotal", "Sin lectura", "no.example.org"]) expect(book).toContain(text)
    const zip = await JSZip.loadAsync(input, { checkCRC32: true })
    expect(zip.file(/vbaProject|embeddings|externalLink/i)).toHaveLength(0)
    for (const rel of zip.file(/\.rels$/)) expect(await rel.async("string")).not.toMatch(/TargetMode="External"/)
    const out = await reopened.save(new Map([[block, "Río revisado"]]), {
      marks: new Map(), speakerNotes: new Map([[anchor, note.replace("Repetición 2", "Revisar cifras")]]),
    })
    const copy = await openDocumentBytes(report.name, await bytes(out))
    expect(copy.blocks[block].text).toBe("Río revisado")
    expect(copy.speakerNotes?.get(anchor)).toContain("Revisar cifras")
    expect(copy.speakerNotes?.get(anchor)).toContain(destination)
    expect(reopened.blocks[block].text).toBe("Río azul")
  })
})

describe("presentation pagination", () => {
  it("balances a quotation just over a page without splitting extended graphemes", () => {
    for (const glyph of ["W", "中", "👩🏽‍🔬", "n\u0303"]) {
      const text = glyph.repeat(214)
      const parts = readingParts(text)
      expect(parts.map(p => p.text).join("")).toBe(text)
      expect(parts).toHaveLength(2)
      for (const p of parts) {
        expect(measure(p.text)).toBeGreaterThan(100)
        expect(measure(p.text)).toBeLessThanOrEqual(235)
        expect(p.text.split(glyph).join("")).toBe("")
      }
    }
  })

  it("keeps the complete long passage probe, private speaker comments and punctuation on reopening", async () => {
    const content = "  No es una instrucción & <encabezado> =SUM(1,2). ".repeat(14).trim()
    const reading = captureReading(address, page(content), at)
    const note = "Revisar <método> & comprobar 3 > 2."
    const book = addQuote(storeReading(freshNotebook(), reading), quote(reading, 0, note))
    const report = await makeReadingReport(book, [selected[0]], "pptx", false)
    const doc = await openDocumentBytes(report.name, await bytes(report))
    const excerpts = doc.blocks.filter(b => b.text.includes("instrucción"))
    expect(excerpts.length).toBeGreaterThan(1)
    expect(excerpts.map(b => b.text).join("")).toBe(content)
    for (const item of excerpts) {
      const speaker = doc.speakerNotes!.get(item.speaker!)!
      expect(speaker).toContain(content)
      expect(speaker).toContain(note)
    }
  })
})
