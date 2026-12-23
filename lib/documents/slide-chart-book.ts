import { assertXlsxPreviewBounds } from "@/lib/xlsx-client"
import { maxCategories, seriesColors } from "./chart"
import { simpleNumber } from "./formula"
import { chartNameKey } from "./slide-plot-data"
import { DocumentProblem, requireValue } from "./model"
import { reference } from "./sheet"
import { columnName } from "./structured-text"
import { loadWorkbook } from "./workbook"
import { REL, RID, XL, all, first, openPackage } from "./xml-package"

const types = "[Content_Types].xml"
const tableName = "xl/tables/table1.xml"
const sheetPath = "xl/worksheets/sheet1.xml"
const files = new Set([
  types, "_rels/.rels", "docProps/app.xml", "docProps/core.xml",
  "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/sharedStrings.xml",
  "xl/styles.xml", "xl/theme/theme1.xml", sheetPath,
  "xl/worksheets/_rels/sheet1.xml.rels", tableName,
])
const links = new Map([
  [RID + "/officeDocument", "xl/workbook.xml"],
  [RID + "/extended-properties", "docProps/app.xml"],
  [REL + "/metadata/core-properties", "docProps/core.xml"],
  [RID + "/styles", "styles.xml"],
  [RID + "/sharedStrings", "sharedStrings.xml"],
  [RID + "/theme", "theme/theme1.xml"],
  [RID + "/worksheet", "worksheets/sheet1.xml"],
  [RID + "/table", "../tables/table1.xml"],
])

export type ChartBook = Awaited<ReturnType<typeof chartBook>>

// Only the small, single-sheet, literal data workbooks used by native
// charts are supported. Inspect the nested directory against a cumulative
// budget before decompression. Never follow external relationships.
export async function chartBook(bytes: ArrayBuffer, budget: { remaining: number }) {
  requireValue(bytes.byteLength <= 2 * 1024 * 1024, "limit")
  let directory: Map<string, number>
  try { directory = assertXlsxPreviewBounds(bytes) }
  catch { throw new DocumentProblem("unsafe") }
  requireValue(directory.size <= 36, "limit")
  let total = 0
  for (const [name, size] of directory) {
    requireValue(files.has(name) || (name.endsWith("/") && size === 0), "unsafe")
    requireValue((total += size) <= 2 * 1024 * 1024 && (budget.remaining -= size) >= 0, "limit")
  }
  const pkg = await openPackage(bytes)
  requireValue(pkg.names.includes("_rels/.rels"), "unsafe")
  const references = new Set<string>()
  for (const name of pkg.names) {
    const doc = await pkg.xml(name)
    if (name.endsWith(".rels")) {
      const ids = new Set<string>()
      for (const rel of Array.from(doc.documentElement.children)) {
        const id = rel.getAttribute("Id")
        const type = rel.getAttribute("Type") ?? ""
        const target = rel.getAttribute("Target")
        const expected = links.get(type)
        const absolute = expected && (expected.startsWith("../") ? "xl/" + expected.slice(3)
          : name === "_rels/.rels" ? expected : "xl/" + expected)
        const scope = expected === "../tables/table1.xml" ? "xl/worksheets/_rels/sheet1.xml.rels"
          : expected && (expected.startsWith("docProps/") || expected.startsWith("xl/")) ? "_rels/.rels" : "xl/_rels/workbook.xml.rels"
        requireValue(scope === name && !references.has(type) && absolute && pkg.names.includes(absolute)
          && rel.namespaceURI === REL && rel.localName === "Relationship"
          && id && !ids.has(id) && expected && (target === expected || target === "/" + absolute)
          && (!rel.hasAttribute("TargetMode") || rel.getAttribute("TargetMode") === "Internal"), "unsafe")
        references.add(type)
        ids.add(id)
      }
    }
    requireValue(!all(doc, "*", "*").some(el =>
      /^(?:f|formula\d*|.*formula|definedName|externalReference|hyperlink|dataValidation|AlternateContent|mergeCell|oleObject|connection|pivotCache|webPublishObject|customSheetView)$/i.test(el.localName)),
    "unsafe")
  }
  requireValue(references.has(RID + "/officeDocument") && references.has(RID + "/worksheet"), "unsafe")
  const manifest = await pkg.xml(types)
  requireValue(all(manifest, "*", "Override").filter(el => el.getAttribute("PartName") === "/xl/workbook.xml"
    && el.getAttribute("ContentType") === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml").length === 1,
  "unsafe")
  const sheet = await pkg.xml(sheetPath)
  const main = await pkg.xml("xl/workbook.xml")
  requireValue(sheet.documentElement.namespaceURI === XL && main.documentElement.namespaceURI === XL
    && all(main, XL, "sheet").length === 1 && all(sheet, XL, "c").length <= (maxCategories + 1) * (seriesColors.length + 1), "chartRange")
  // Only accept one literal value for each cell. Picking the first of two
  // values would leave an ambiguous copy after updating the chart cache.
  for (const cell of all(sheet, XL, "c")) {
    const type = cell.getAttribute("t") || "n"
    const value = cell.firstElementChild
    requireValue(["s", "inlineStr", "n"].includes(type) && value && cell.children.length === 1
      && value.namespaceURI === XL && (type === "inlineStr" ? value.localName === "is"
        : value.localName === "v" && !value.children.length), "chartValues")
    if (type === "s") requireValue(references.has(RID + "/sharedStrings"), "unsafe")
  }
  requireValue(await loadWorkbook(pkg) === 1 && !pkg.skipped, "protected")
  const cells = new Map<string, typeof pkg.targets[number]>()
  const name = pkg.targets[0]?.block.cell?.sheet
  requireValue(name && name.length <= 31 && !/[\[\]:\\/*?]/.test(name), "chartHeader")
  for (const target of pkg.targets) {
    const { cell, kind, text } = target.block
    requireValue(cell && cell.sheet === name, "chartRange")
    const label = cell.row === 1 || cell.col === 1
    requireValue(label ? kind === "cell" : kind === "number" && simpleNumber(text), "chartValues")
    const key = reference(cell)
    requireValue(!cells.has(key), "chartRange")
    cells.set(key, target)
  }
  const columns = pkg.names.includes(tableName) ? await pkg.xml(tableName) : null
  const headers = columns && all(columns, XL, "tableColumn")
  const rows = Math.max(0, ...pkg.targets.map(t => t.block.cell!.row))
  const width = Math.max(0, ...pkg.targets.map(t => t.block.cell!.col))
  requireValue(rows >= 3 && rows <= maxCategories + 1 && width >= 2 && width <= seriesColors.length + 1
    && cells.size === width * rows - Number(!cells.has("A1")), "chartRange")
  const range = "A1:" + columnName(width) + rows
  if (columns && headers) {
    const ref = columns.documentElement.getAttribute("ref")
    // Some exports include a stray final quote in the table range.
    const names = headers.map(h => h.getAttribute("name") || "")
    const corner = cells.get("A1")?.block.text
    requireValue(references.has(RID + "/table") && (ref === range || ref === range + "'")
      && headers.length === width && names.every(s => s.trim()) && (!corner || names[0] === corner)
      && new Set(names.map(chartNameKey)).size === width
      && names.slice(1).every((name, i) => name === cells.get(columnName(i + 2) + 1)?.block.text), "chartHeader")
  }
  function change(ref: string, next: string) {
    const target = cells.get(ref)
    requireValue(target && target.block.cell, "chartRange")
    target.replace(next)
    if (headers && target.block.cell.row === 1) {
      requireValue(next.trim(), "chartHeader")
      headers[target.block.cell.col - 1].setAttribute("name", next)
      pkg.changed.add(tableName)
    }
  }
  async function build() {
    // A changed shared label becomes a private inline string. Remove any now
    // unreferenced entries so a downloaded workbook does not retain the old
    // label. The single-sheet guard is essential for this remap.
    const strings = "xl/sharedStrings.xml"
    if (pkg.changed.has(strings)) {
      const shared = await pkg.xml(strings)
      const items = all(shared, XL, "si")
      const used = all(sheet, XL, "c").filter(cell => cell.getAttribute("t") === "s")
        .map(cell => first(cell, XL, "v")!)
      const retained = new Set(used.map(cell => Number(cell.textContent)))
      const order = new Map<number, number>()
      items.forEach((item, i) => {
        if (retained.has(i)) order.set(i, order.size)
        else item.remove()
      })
      for (const cell of used) {
        const index = order.get(Number(cell.textContent))
        requireValue(index !== undefined, "verify")
        cell.textContent = String(index)
      }
      pkg.changed.add(sheetPath)
    }
    if (columns && columns.documentElement.getAttribute("ref") !== range) {
      columns.documentElement.setAttribute("ref", range)
      pkg.changed.add(tableName)
    }
    return pkg.build(false)
  }
  return { cells, name, rows, width, change, build }
}
