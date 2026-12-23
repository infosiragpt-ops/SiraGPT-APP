import { describe, it, expect } from "vitest"
import { pageLines, findPdfText, locatePdfHit, glyphSteps, pdfFindTerm, PDF_FIND_LIMIT } from "@/lib/documents/pdf-find"
import type { PdfFrame } from "@/lib/documents/model"
import type { TextItem } from "pdfjs-dist/types/src/display/api"

const frame: PdfFrame = { left: 20, bottom: 30, right: 380, top: 630, turns: 0, number: 1, generation: 0 }
function run(str: string, x = 50, y = 520, overrides: Partial<TextItem> = {}): TextItem {
  return { str, dir: "ltr", width: str.length * 8, height: 16, hasEOL: false,
    transform: [16, 0, 0, 16, x, y], fontName: "body", ...overrides }
}
function lines(items: TextItem[], page = 0) { return pageLines(page, frame, items) }

describe("PDF text from visible, horizontal runs", () => {
  it("matches in copy order, folds accents and whitespace, and keeps ñ distinct from n", () => {
    const a = lines([run("Peña de  señoras"), run("análisis", 50, 460)])
    const b = lines([run("ANA\u0301LISIS")], 1)
    expect(findPdfText([b, a], "  Análisis ").hits.map(h => h.page)).toEqual([1, 0])
    expect(findPdfText([a], "peña de SEÑORAS").hits).toHaveLength(1)
    expect(findPdfText([a], "pena").hits).toHaveLength(0)
    expect(pdfFindTerm("  \t  ")).toBe("")
    expect(findPdfText([a], ".*").hits).toHaveLength(0)
  })

  it("keeps nearby spans together and never matches across columns, line or page breaks", () => {
    const a = lines([run("Meta"), run("de", 86), run("ventas", 106), run("Anexo", 250), run("Neto", 50, 465)])
    expect(findPdfText([a], "Meta de ventas").hits).toHaveLength(1)
    expect(findPdfText([a], "ventas Anexo").hits).toHaveLength(0)
    expect(findPdfText([a], "Anexo Neto").hits).toHaveLength(0)
    expect(findPdfText([a, lines([run("Anexo")], 1)], "neto anexo").hits).toHaveLength(0)
    expect(findPdfText([lines([run("Meta", 50, 520, { hasEOL: true }), run("de", 86)])], "meta de").hits).toHaveLength(0)
    expect(findPdfText([lines([run("In"), run("forme", 66)])], "informe").hits).toHaveLength(1)
  })

  it("keeps clipped, vertical, RTL and malformed positions out of the searchable pages", () => {
    const a = lines([run("venta", 0), run("venta", 50, 628), run("venta", 50, 480, { dir: "rtl" }),
      run("venta", 50, 420, { transform: [0, 16, -16, 0, 50, 420] }), run("venta", NaN)])
    expect(a.partial).toBe(true)
    expect(findPdfText([a], "venta")).toMatchObject({ hits: [], partial: true })
  })
})

describe("PDF match locations", () => {
  it("uses measured advances for the second phrase, even beside a narrow letter", () => {
    const a = lines([run("IWIW", 56, 330, { width: 32 })])
    const results = findPdfText([a], "W")
    const steps = glyphSteps([200, 800, 200, 800].map((width, i) => ({ width, unicode: "IWIW"[i] })))!
    expect(steps.text).toBe("IWIW")
    expect(results.hits).toHaveLength(2)
    const areas = results.hits.map(hit => locatePdfHit(hit, () => steps.ends))
    // 56 + (200 + 800 + 200) * .016 = 75.2 pt. Crop starts at 20.
    expect(areas[1].exact).toBe(true)
    expect(areas[1].box.x).toBeCloseTo(1533, -1)
    expect(areas[1].box.w).toBeCloseTo(356, -1)
    expect(areas[0].box.x + areas[0].box.w).toBeLessThan(areas[1].box.x)
    expect(locatePdfHit(results.hits[1]).exact).toBe(false)
    expect(locatePdfHit(results.hits[1], () => [0, 500, 1000, 1500, 1980]).exact).toBe(false)
    expect(locatePdfHit(findPdfText([a], "IWIW").hits[0]).exact).toBe(true)
  })

  it("prevents clipping or splitting ligatures and handles explicit kerning", () => {
    const ligature = glyphSteps([{ unicode: "fi", width: 500 }, -20, { unicode: "n", width: 480 }])!
    expect(ligature.ends).toEqual([0, null, 520, 1000])
    const a = lines([run("fin", 50, 450, { width: 16 })])
    expect(locatePdfHit(findPdfText([a], "in").hits[0], () => ligature.ends).exact).toBe(false)
    expect(locatePdfHit(findPdfText([a], "fi").hits[0], () => ligature.ends).exact).toBe(true)
    expect(glyphSteps([{ unicode: "a", width: 100 }, 150])).toBeNull()
    expect(glyphSteps([{ unicode: "", width: 500 }])).toBeNull()
  })

  it("returns bounded non-overlapping matches and tells the user when the list is partial", () => {
    const all = Array.from({ length: 30 }, (_, page) => lines([run("x".repeat(40))], page))
    const found = findPdfText(all, "x")
    expect(found.hits).toHaveLength(PDF_FIND_LIMIT)
    expect(found.partial).toBe(true)
    expect(findPdfText([all[0]], "xx").hits).toHaveLength(20)
    expect(findPdfText([], " ").hits).toHaveLength(0)
  })
})
