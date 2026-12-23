import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { formulaExamples } from "@/lib/documents/formula-examples"
import { cellValue } from "@/lib/documents/formula"
import { planFormula } from "@/lib/documents/formula-range"
import { freshReview } from "@/lib/documents/history"
import { editOffice } from "@/lib/documents/office"
import { indexSheets, selectAddress } from "@/lib/documents/sheet"
import { createWorkbook, singleDraft, workbookData } from "@/lib/documents/workbook-draft"

async function bytes(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

const table = ["Id\tValor\tPeso\tSalida", "11\t1\t2\t0", "12\t4\t1\t0", "13\t9\t3\t0"].join("\n")
const sample = () => createWorkbook([singleDraft(table, "Prueba", false)]).then(bytes)

describe("typed spreadsheet functions", () => {
  for (const input of [
    "IF(AND(A2>=0,B2<>0),ROUND(A2/B2,2),0)",
    "IFERROR(VLOOKUP(A2,$A$2:$C$6,3,FALSE),0)",
    "HLOOKUP(A2,B2:D5,2,0)",
    "IF(A1<=-0.5,NOT(B1>0),OR(B1=0,C1<2))",
    "INDEX(B2:C5,MATCH(A2,A2:A5,0),2)",
    "COUNTIF(B2:B8,\">0\")", "SUMIF(A2:A10,2,B2:B10)", "AVERAGEIF(A2:A5,\">=-1.25\")",
    "SUMIFS(C2:C8,A2:A8,1,B2:B8,\"<5\")", "COUNTIFS(A1:A4,1,B1:B4,2)",
    "AVERAGEIFS(D1:D4,A1:A4,\"<>0\",B1:B4,A9)",
    "MEDIAN(A1:A3,B2,5)", "STDEV(A1:A9)+STDEVP(B1:B6)",
    "VAR(A1:A9)+VARP(B1:B6)", "COUNTA(A2:C8)-COUNTBLANK(B1:B5)",
    "PRODUCT(A1:A4)/SUMPRODUCT(A2:A5,B2:B5)",
    "ROUNDUP(A1,1)+ROUNDDOWN(B2,0)-TRUNC(C2,2)",
    "TRUNC(A2)+INT(B2)+SIGN(C1)", "POWER(A2,2)+SQRT(B3)-MOD(B3,2)",
    "LARGE(A1:A5,2)-SMALL(A1:A5,2)", "if( a2 = 2 , b2 * c2 , 0 )",
  ]) {
    it("admits " + input, () => {
      expect(cellValue("=" + input, true)).toEqual({ formula: input })
      expect(cellValue("=" + input)).toBe("=" + input)
    })
  }

  for (const input of [
    "IF(1,2)", "IF(1,2,3,4)", "IF(B1=0,\"\",B1/2)", "IF(A1>1,2,WEBSERVICE(B1))",
    "IF(A1>1,2,0);CMD()", "OR()", "NOT(A1,B2)", "A1>B1>C1", "A1!=0", "A1--",
    "VLOOKUP(A1,B1:C2,3,0)", "VLOOKUP(A1,B1:C2,2,1)", "VLOOKUP(A1,B1:C2,2)",
    "HLOOKUP(A1,B1:C2,3,0)", "MATCH(A1,A1:B5,0)", "MATCH(A1,A1:A2,1)",
    "INDEX(A1:C5,0,1)", "INDEX(A1:C2,3,1)", "INDEX(B1:C2,1,3)",
    "SUMPRODUCT(A2:B3,C2:C5)", "SUMIF(A2:A4,2,B2:B3)", "SUMIFS(B2:B8,A2:A3,0)",
    "SUMIFS(A2:A6,B2:B6)", "COUNTIFS(A2:A5,1,B2:B5)", "COUNTIF(A1:A3,\"a1\")",
    "SUMIF(A1:A2,\"*\",B1:B2)", "COUNTIF(A2:A5,\">=\"&C2)", "A1:A3", "\"<2\"",
    "IFERROR(A1+B2,INDIRECT(A2))", "DDE(A1)", "OFFSET(B2,0,1)", "IF(A1=0,2,Sheet2!A1)",
    "MEDIAN()", "MEDIAN(A1:A2+3)", "TRUNC(1,2,3)", "SQRT(A1:A2)", "ROUNDUP(1)", "VAR(A1,,B1)",
  ]) {
    it("blocks " + input, () => expect(() => cellValue("=" + input, true)).toThrow("formula"))
  }
})

it("fills anchored lookups and conditions, reopens OOXML and leaves the source untouched", async () => {
  const source = await sample()
  const snapshot = source.slice(0)
  const doc = await editOffice("xlsx", source)
  const sheets = indexSheets(doc.blocks)
  const sheet = sheets.get("Prueba")!
  const start = selectAddress(sheet, "D2")!
  const formula = '=IFERROR(VLOOKUP(A2,$A$2:$C$4,2,0)+SUMIF($B$2:B2,">=2",$C$2:C2),0)'
  const plan = planFormula(doc.blocks, sheets, freshReview(), start, formula, "D4")
  expect(plan.first).toBe(formula)
  expect(plan.final).toBe('=IFERROR(VLOOKUP(A4,$A$2:$C$4,2,0)+SUMIF($B$2:B4,">=2",$C$2:C4),0)')
  const file = await bytes(await doc.save(plan.review.value, plan.review.design))
  const reopened = await editOffice("xlsx", file)
  expect(reopened.blocks.filter(b => b.kind === "formula").map(b => b.text)).toEqual([
    formula, '=IFERROR(VLOOKUP(A3,$A$2:$C$4,2,0)+SUMIF($B$2:B3,">=2",$C$2:C3),0)', plan.final,
  ])
  const zip = await JSZip.loadAsync(file, { checkCRC32: true })
  expect(await zip.file("xl/workbook.xml")!.async("string")).toContain('forceFullCalc="1"')
  expect(source).toEqual(snapshot)
})

it("validates dimensions again after each shift and rejects cycles even in a conditional branch", async () => {
  const doc = await editOffice("xlsx", await sample())
  const sheets = indexSheets(doc.blocks)
  const start = selectAddress(sheets.get("Prueba")!, "D2")!
  const state = freshReview()
  const plan = (input: string, to = "") => planFormula(doc.blocks, sheets, state, start, input, to)
  expect(plan('=SUMIF(B$2:B2,">0",C2:C2)').count).toBe(1)
  expect(() => plan('=SUMIF(B$2:B2,">0",C2:C2)', "D3")).toThrow("formula")
  expect(() => plan("=IF(0,D2,0)")).toThrow("formulaCycle")
  expect(() => plan("=IFERROR(VLOOKUP(A2,A2:D3,2,0),0)")).toThrow("formulaCycle")
  expect(() => plan("=MATCH(A2,A1:A7,0)")).toThrow("missingCell")
  expect(() => plan("=IFERROR(VLOOKUP(A2,A2:C7,2,0),0)")).toThrow("missingCell")
  expect(() => plan("=INDEX(A2:C4,MATCH(A2,B2:B3,0),2)")).toThrow("formula")
  expect(state.value.size).toBe(0)
})

it("numeric comparisons in a new draft still need explicit formula opt-in", () => {
  const text = "Id\tImporte\tValidado\n2\t45\t=IF(B2>=10,B2,0)"
  const plain = workbookData([singleDraft(text, "Hoja", false)])
  const approved = workbookData([singleDraft(text, "Hoja", true)])
  expect(plain[0].rows[1][2]).toBe("=IF(B2>=10,B2,0)")
  expect(approved[0].rows[1][2]).toEqual({ formula: "IF(B2>=10,B2,0)" })
})

it("suggests only contiguous visible numbers and keeps invalid weights out of suggested averages", async () => {
  const doc = await editOffice("xlsx", await sample())
  const sheets = indexSheets(doc.blocks)
  const sheet = sheets.get("Prueba")!
  const start = selectAddress(sheet, "D2")!
  const cell = doc.blocks[start].cell!
  const review = freshReview()
  const examples = () => formulaExamples(cell, sheet, doc.blocks, review)
  expect(examples().map(o => o.id)).toEqual(["round", "running", "median", "positive",
    "conditional", "conditionalSum", "weighted", "lookup"])
  for (const option of examples()) {
    expect(planFormula(doc.blocks, sheets, review, start, option.expression, "D4").count).toBe(3)
  }
  const at = (name: string) => selectAddress(sheet, name)!
  review.value = new Map([[at("C4"), "-3"]])
  expect(examples().some(o => o.id === "weighted")).toBe(false)
  review.value = new Map([2, 3, 4].map(row => [at("C" + row), "0"]))
  expect(examples().some(o => o.id === "weighted")).toBe(false)
  review.value = new Map()
  sheet.byRow.delete(3)
  expect(examples().map(o => o.id)).toEqual(["round", "conditional"])
})

it("does not misread extra syntax, positional arguments or external sources as static addresses", () => {
  for (const body of [
    "VLOOKUP(A1,B1:C2,TRUE,FALSE)", "INDEX(A1:C5,TRUE,1)", "INDEX(A1:C5,1,FALSE)",
    "SUMIF(B1:B3,\">=5\",C1:C4)", 'COUNTIF(A1:A4,">0"&A1)', 'COUNTIF(A1:A4,"not empty")',
    "A1\n+B1", "SUM(Á2)", "SUM('Informe'!A2)", "SUM(A1#)", "A1:B4*2", "A1:A3+0", "STDEV.P(A1:A2)",
    "VLOOKUP(A1,SomeTable,1,FALSE)", "VLOOKUP(A1,A1:C2,2,TRUE)", "HLOOKUP(A1,A1:C2,2,1)",
  ]) expect(() => cellValue("=" + body, true)).toThrow("formula")
})
