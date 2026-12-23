import { describe, expect, it } from "vitest"
import { codebook, codeTree } from "@/lib/documents/codebook"
import { type TextBlock } from "@/lib/documents/model"
import { freshReview } from "@/lib/documents/history"
import { indexSheets } from "@/lib/documents/sheet"
import { statistics } from "@/lib/documents/statistics"
import { delimitedTable, jiraTable, tablePage, tableRows, visibleRange, workbookTable } from "@/lib/documents/table-transfer"
import { editText, parseRows } from "@/lib/documents/structured-text"
import { openDocumentBytes } from "@/lib/documents/studio"

function sheet() {
  const blocks: TextBlock[] = [
    ["Código", "Grupo", "Puntos"], ["001", "Norte", "0"], ["002", "Sur", "-4.75"],
  ].flatMap((row, r) => row.map((text, c) => ({
    kind: "cell" as const, text, location: "A", cell: { sheet: "A", row: r + 3, col: c + 2 },
  })))
  blocks.push({ kind: "cell", text: "Otra hoja", location: "B", cell: { sheet: "B", row: 4, col: 3 } })
  return { mode: "sheet" as const, sheet: indexSheets(blocks).get("A")!, blocks, review: freshReview() }
}
function read(blob: Blob) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}
const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer

describe("transfer a reviewed range", () => {
  it("uses exact addresses, including an edited zero, and leaves the source and other sheets alone", () => {
    const source = sheet()
    source.review.value = new Map([[4, "Este"], [8, "0"], [9, "ignored"]])
    expect(visibleRange(source.sheet)).toBe("B3:D5")
    expect(tableRows(source, "c3:d5")).toEqual([["Grupo", "Puntos"], ["Este", "0"], ["Sur", "0"]])
    expect(source.blocks[8].text).toBe("-4.75")
  })
  it.each(["B1:C5", "D4:C2", "A1:XFD1048576", "B3:D5,B2:D3", "B3:D7", "B3", "C4:B5"])("rejects %s", range => {
    expect(() => tableRows(sheet(), range)).toThrow("transferRange")
  })
  it("refuses an interior hole, including a reference into a second sheet", () => {
    const source = sheet()
    const row = source.sheet.byRow.get(4)!
    row.delete(3)
    expect(() => tableRows(source, "B3:D5")).toThrow("transferRange")
    row.set(3, 9)
    expect(() => tableRows(source, "B3:D5")).toThrow("transferRange")
  })
  it("does not manufacture results from native, converted or draft formula cells", () => {
    const source = sheet()
    source.review.design.formulaCells = new Set([5])
    expect(() => tableRows(source, "B3:D5")).toThrow("transferFormula")
    source.blocks[4].kind = "formula"
    expect(() => tableRows(source, "C3:C4")).toThrow("transferFormula")
    expect(() => tableRows({ mode: "draft", text: "A,B\n2,=A2", tsv: false, formulas: true })).toThrow("transferFormula")
  })
  it("uses explicit review decisions only and validates constrained numeric cells", () => {
    const source = sheet()
    source.blocks[4].revision = [{ kind: "delete", text: "Oeste" }, { kind: "insert", text: "Norte" }]
    expect(() => tableRows(source, "C3:C4")).toThrow("transferPending")
    source.review.design.wordReview = new Map([[4, "reject"]])
    expect(tableRows(source, "C3:C4")).toEqual([["Grupo"], ["Oeste"]])
    source.review.design.wordReview = new Map([[4, "accept"]])
    expect(tableRows(source, "C3:C4")).toEqual([["Grupo"], ["Norte"]])
    source.review.design.wordReview = new Map([[5, "suggest"]])
    expect(() => tableRows(source, "D3:D4")).toThrow("transferPending")
    source.review = freshReview()
    source.blocks[5].inputRule = { type: "whole", allowBlank: false, min: 1 }
    expect(() => tableRows(source, "D3:D4")).toThrow("invalidValue")
  })
  it("rejects unequal rows instead of padding or clipping data", () => {
    expect(() => tableRows({ mode: "draft", text: "A,B\n1", tsv: false, formulas: false })).toThrow("invalidTable")
  })
  it.each([",", "\t"] as const)("round trips %j and retains all field boundaries", delimiter => {
    const table = [["a,b", "c;d", "id"], ["", 'a\n"b"\t', "-2"]]
    const text = delimitedTable(table, delimiter)
    expect(parseRows(text, delimiter === "\t" ? delimiter : undefined)).toEqual(table)
    expect(editText(delimiter === "," ? "csv" : "tsv", bytes(text)).blocks.map(x => x.text)).toEqual(table.flat())
  })
  it.each(["=SUM(A1:A2)", " +CMD", "@name", "＝1", "\n-X"])("blocks an active field %j even inside quotes", value => {
    expect(() => delimitedTable([["a"], [value]], ",")).toThrow("formula")
  })
  it("reopens a new workbook with text IDs, literal formula-like entries and native negative numbers", async () => {
    const table = await workbookTable([["Id", "Texto", "Importe"], ["001", "=A1", "-4.75"]])
    const doc = await openDocumentBytes("Tabla.xlsx", await read(table))
    expect(doc.blocks.map(b => [b.kind, b.text]).slice(-3)).toEqual([["cell", "001"], ["cell", "=A1"], ["number", "-4.75"]])
  })
})

describe("SPSS syntax generation", () => {
  it("round trips nominal labels including identifiers, signed numbers and missing observations", () => {
    const rows = [["Id", "Región", "Valor"], ["007", "D'Ávila", "-4.75"], ["008", "A", ""], ["", "D'Ávila", "0"]]
    const { text, variables, cases } = statistics(rows)
    expect(variables.map(column => column.measure)).toEqual(["nominal", "nominal", "scale"])
    expect(variables.map(column => column.missing)).toEqual([1, 0, 1])
    expect(cases).toEqual([["1", "1", "-4.75"], ["2", "2", "."], [".", "1", "0"]])
    expect(text).toContain("1 'D''Ávila'")
    expect(text).toContain("FORMATS v3 (F32.2).")
    expect(text).toContain("BEGIN DATA\n1 1 -4.75\n2 2 .\n. 1 0\nEND DATA.")
    expect(cases.map(row => row.map((value, i) => value === "." ? "" : variables[i].categories[+value - 1] ?? value))).toEqual(rows.slice(1))
  })
  it("can keep numeric codes nominal but never coerce leading zeros", () => {
    const rows = [["ID", "Code"], ["020", "3"], ["021", "1"]]
    const { variables } = statistics(rows, new Map([[1, "nominal"]]))
    expect(variables[1].categories).toEqual(["3", "1"])
    expect(() => statistics(rows, new Map([[0, "scale"]]))).toThrow("invalidValue")
  })
  it.each(["END DATA.\nEXECUTE.", "x\rY", "\u2028", " x", "á".repeat(61)])("rejects a nonrepresentable label %j", value => {
    expect(() => statistics([["a"], [value]])).toThrow("transferLabels")
  })
  it("isolates quoted content and rejects duplicate headers and large dictionaries", () => {
    const { text } = statistics([["a'."], ["' . EXECUTE. '"]])
    expect(text).toContain("VARIABLE LABELS v1 'a''.'.")
    expect(text).toContain("\n  1 ''' . EXECUTE. '''.")
    expect(() => statistics([["A", "a"], ["1", "2"]])).toThrow("transferLabels")
    expect(() => statistics([["A"], ...Array.from({ length: 501 }, (_, i) => ["a" + i])])).toThrow("transferCodes")
  })
})

describe("interchange files", () => {
  const guid = "5f74ed3c-380d-4ffe-b2b7-d179c8b77f3e"
  const generated = "08733df0-4f65-451c-9917-c03d4532a8fb"
  it("preserves identifiers and escapes every description while rebuilding a code tree", () => {
    const rows = [
      ["Código", "Padre", "Descripción", "Color", "GUID", "Codificable"],
      ["Zona <Norte>", "Proyecto & A", "<Code>medición</Code>", "#304060", guid, "true"],
      ["Proyecto & A", "", "Lima", "", "", "false"],
    ]
    const tree = codeTree(rows)
    expect(tree.map(code => [code.depth, code.name])).toEqual([[0, "Proyecto & A"], [1, "Zona <Norte>"]])
    const xml = codebook(tree, () => generated)
    const doc = new DOMParser().parseFromString(xml, "application/xml")
    expect(doc.documentElement.namespaceURI).toBe("urn:QDA-XML:codebook:1.0")
    const codes = doc.getElementsByTagName("Code")
    expect(codes).toHaveLength(2)
    expect(codes[1].parentElement).toBe(codes[0])
    expect(codes[0].getAttribute("guid")).toBe(generated)
    expect(codes[0].getAttribute("isCodable")).toBe("false")
    expect(codes[1].getAttribute("guid")).toBe(guid)
    expect(codes[1].getAttribute("color")).toBe("#304060")
    expect(codes[1].getAttribute("name")).toBe("Zona <Norte>")
    expect(codes[1].textContent?.trim()).toBe("<Code>medición</Code>")
    expect(() => codebook(tree, () => guid)).toThrow("transferColumns")
    expect(() => codebook(tree, () => "08733df0-4f65-451c-9917-co3d4532a8fb")).toThrow("transferColumns")
  })
  it.each([
    { reason: "transferHierarchy", rows: [["Code", "Parent"], ["A", "B"], ["B", "A"]] },
    { reason: "transferHierarchy", rows: [["Code", "Parent"], ["A", "B"]] },
    { reason: "transferHierarchy", rows: [["Code"], ["A"], ["a"]] },
    { reason: "transferColumns", rows: [["Code", "guid"], ["A", guid], ["B", guid.toUpperCase()]] },
    { reason: "transferColumns", rows: [["Code", "color"], ["A", "red"]] },
    { reason: "transferColumns", rows: [["Code", "Extra"], ["A", "Something"]] },
    { reason: "transferColumns", rows: [["Code", "Código"], ["A", "Something"]] },
    { reason: "transferHierarchy", rows: [["Code", "Parent"], ...Array.from({ length: 25 }, (_, i) => [String(i + 1), i ? String(i) : ""])] },
  ])("refuses a lossy or ambiguous codebook $reason", ({ reason, rows }) => {
    expect(() => codeTree(rows)).toThrow(reason)
  })
  it("translates the Jira headings, requiring one summary per row, and creates no links or scripts in the HTML table", () => {
    const rows = [["Tipo", "Resumen", "Descripción"], ["Task", "Examinar", "<img src='/x'>\n<i>texto</i>"]]
    const ready = jiraTable(rows)
    expect(ready[0]).toEqual(["Issue Type", "Summary", "Description"])
    expect(parseRows(delimitedTable(ready, ","))).toEqual([ready[0], rows[1]])
    expect(() => jiraTable([["Resumen"], [""]])).toThrow("transferJira")
    expect(() => jiraTable([["Summary", "Título"], ["A", "B"]])).toThrow("transferJira")
    expect(() => jiraTable([["Summary", "Clave"], ["A", "B"]])).toThrow("transferJira")
    expect(() => delimitedTable(jiraTable([["Resumen"], ["=CMD(1)"]]), ",")).toThrow("formula")
    const doc = new DOMParser().parseFromString(tablePage(rows, "<script>1</script>", true), "text/html")
    expect(doc.querySelector("script, img, i")).toBeNull()
    expect(doc.querySelector("h1")?.textContent).toBe("<script>1</script>")
    expect(doc.querySelectorAll("th")).toHaveLength(3)
    expect(doc.querySelector("td:last-child")?.textContent).toBe("<img src='/x'><i>texto</i>")
    expect(doc.querySelectorAll("td br")).toHaveLength(1)
  })
})
