import { MAX_BLOCKS, MAX_CHARS, MAX_SOURCE_BYTES, mime, requireValue } from "./model"
import { checkSheetText } from "./sheet-rows"
import { columnName } from "./structured-text"
import { loadWorkbook, requestTabRecalculation } from "./workbook"
import { workbookData, type SheetDraft } from "./workbook-draft"
import { add, BOOK, registerWorksheet } from "./workbook-tabs"
import { inspectWorkbookPivot, verifyWorkbookPivot } from "./workbook-pivot"
import { attribute, first, openPackage, orderedParts, RID, setRuns, XL, type PackageData } from "./xml-package"

type Data = ReturnType<typeof workbookData>[number]

function worksheetXml(book: XMLDocument, { rows }: Data) {
  const doc = book.implementation.createDocument(XL, "worksheet", null)
  const root = doc.documentElement
  const width = rows[0].length
  const ref = "A1:" + columnName(width) + rows.length
  const header = rows.length > 1 && rows[0].every(value => typeof value === "string" && value.trim())
  add(root, "dimension", { ref })
  if (header && first(book, XL, "workbookView")) {
    const view = add(add(root, "sheetViews"), "sheetView", { workbookViewId: "0" })
    add(view, "pane", { ySplit: "1", topLeftCell: "A2", activePane: "bottomLeft", state: "frozen" })
  }
  const columns = add(root, "cols")
  for (let i = 0; i < width; i++) {
    let size = 10
    for (const row of rows) {
      const value = row[i]
      size = Math.max(size, typeof value === "object" ? 16 : Math.min(String(value).length + 2, 50))
    }
    const index = String(i + 1)
    add(columns, "col", { min: index, max: index, width: String(size), customWidth: "1" })
  }
  const body = add(root, "sheetData")
  rows.forEach((values, y) => {
    const row = add(body, "row", { r: String(y + 1) })
    values.forEach((value, x) => {
      const cell = add(row, "c", { r: columnName(x + 1) + (y + 1) })
      if (typeof value === "object") add(cell, "f").textContent = value.formula
      else if (typeof value === "number") add(cell, "v").textContent = String(value)
      else {
        cell.setAttribute("t", "inlineStr")
        setRuns([add(add(cell, "is"), "t")], value)
      }
    })
  })
  if (header) add(root, "autoFilter", { ref })
  return new XMLSerializer().serializeToString(doc)
}

async function tabs(pkg: PackageData) {
  return (await orderedParts(pkg, BOOK)).map(({ path, element }) => ({
    path, name: element.getAttribute("name"), id: attribute(element, RID, "id"),
    sheetId: element.getAttribute("sheetId"), state: element.getAttribute("state"),
  }))
}

/** Append to either an untouched snapshot or a materialized edit. Never
 * rebuild existing sheets via a different workbook writer. */
export async function appendWorksheet(input: ArrayBuffer, draft: SheetDraft): Promise<Blob> {
  requireValue(input.byteLength <= MAX_SOURCE_BYTES, "limit")
  requireValue(typeof draft?.name === "string" && typeof draft.text === "string" && typeof draft.math === "boolean", "invalidValue")
  const text = draft.text.replace(/\r\n?/g, "\n")
  const [data] = workbookData([{ ...draft, text }])
  return (await appendData(input, data, text.length, false)).blob
}

/** Source quotations are already fields, never TSV. Do not infer numeric
 * types, formulas or hyperlinks from anything on a web page. */
export async function appendLiteralWorksheet(input: ArrayBuffer, label: string, cells: readonly (readonly string[])[]) {
  requireValue(input.byteLength <= MAX_SOURCE_BYTES, "limit")
  const width = cells[0]?.length
  requireValue(width && cells.length * width <= MAX_BLOCKS, "limit")
  let characters = 0
  const rows = cells.map(row => {
    requireValue(row.length === width, "invalidTable")
    return row.map(value => {
      requireValue(typeof value === "string" && value.length, "invalidValue")
      requireValue((characters += value.length) <= MAX_CHARS, "limit")
      return value
    })
  })
  return appendData(input, { name: label, rows }, characters, true)
}

async function appendData(input: ArrayBuffer, data: Data, size: number, automatic: boolean) {
  const { rows } = data
  checkSheetText(data.name)
  requireValue(rows.every(row => row.length === rows[0].length), "invalidTable")
  for (const row of rows) for (const value of row) if (typeof value === "string") checkSheetText(value)

  const pkg = await openPackage(input.slice(0))
  await loadWorkbook(pkg)
  const pivot = await inspectWorkbookPivot(pkg)
  const count = rows.length * rows[0].length
  requireValue(count + pkg.targets.length <= MAX_BLOCKS, "limit")
  const characters = pkg.targets.reduce((sum, item) => sum + item.block.text.length, 0)
  requireValue(characters + size <= MAX_CHARS, "limit")
  const book = await pkg.xml(BOOK)
  const calc = first(book, XL, "calcPr")
  if (rows.some(row => row.some(value => typeof value === "object"))) {
    requireValue(calc?.getAttribute("calcMode") !== "manual" && calc?.getAttribute("refMode") !== "R1C1", "protected")
  }
  const before = await tabs(pkg)
  let name = data.name
  if (automatic) {
    // Include hidden tabs without exposing their names in the editor.
    const occupied = new Set(before.map(tab => tab.name?.normalize("NFKC").toUpperCase()))
    for (let n = 2; occupied.has(name.normalize("NFKC").toUpperCase()); n++) name = data.name + " " + n
  }
  const { ws } = await registerWorksheet(pkg, name, pivot)
  const contents = worksheetXml(book, data)
  pkg.zip.file(ws.path, contents, { createFolders: false, compression: "DEFLATE" })
  // Even a new tab of literals may affect SHEETS(). Keep old cells intact
  // but mark cached results as pending a fresh calculation in Excel.
  await requestTabRecalculation(pkg, book)
  const output = await pkg.build(false)
  requireValue(output.byteLength <= MAX_SOURCE_BYTES, "limit")

  const check = await openPackage(output)
  const after = await tabs(check)
  const added = after.pop()
  requireValue(added?.path === ws.path && added.name === name && !added.state &&
    JSON.stringify(before) === JSON.stringify(after) && await check.readString(ws.path) === contents, "verify")
  await loadWorkbook(check)
  if (pivot) verifyWorkbookPivot(pivot, await inspectWorkbookPivot(check))
  requireValue(check.skipped === pkg.skipped && check.targets.length === pkg.targets.length + count &&
    pkg.targets.every(({ block }, i) => {
      const saved = check.targets[i].block
      return saved.location === block.location && saved.kind === block.kind && saved.text === block.text
    }), "verify")
  return { name, blob: new Blob([output], { type: mime("xlsx") }) }
}
