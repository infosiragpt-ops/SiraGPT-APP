import { DocumentProblem, MAX_SOURCE_BYTES, mime, requireValue, type Changes } from "./model"
import { all, attribute, first, openPackage, orderedParts, REL, RID, XL, type PackageData } from "./xml-package"
import { add, BOOK, canAppendWorksheet, registerWorksheet } from "./workbook-tabs"
import { loadWorkbook, requestTabRecalculation } from "./workbook"
import { pivotData, type PivotSpec, type PivotSource, type SourceRange } from "./workbook-pivot-data"
import { CACHE, RECORDS, TABLE, pivotParts, pivotTypes, putParts, relsOf } from "./workbook-pivot-xml"

export { PIVOT_LIMITS, PIVOT_OPERATIONS, type PivotOperation, type PivotSource, type PivotSpec } from "./workbook-pivot-data"

const CT = "[Content_Types].xml"
const TYPES = "http://schemas.openxmlformats.org/package/2006/content-types"
const MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml."
const pivotPath = /^xl\/(?:pivot|slicer|timeline)/i
const reportKeys = ["sheet", "range", "name", "caption", "totalLabel", "operation", "group", "value"] as const

type Tab = Awaited<ReturnType<typeof orderedParts>>[number]
export type PivotBinding = {
  book: XMLDocument
  spec: PivotSpec
  path: string
  tableName: string
  start: number
  end: number
  indices: number[][]
}

async function inputs(input: ArrayBuffer) {
  requireValue(input.byteLength <= MAX_SOURCE_BYTES, "limit")
  const pkg = await openPackage(input.slice(0))
  await loadWorkbook(pkg)
  requireValue(await canAppendWorksheet(pkg) && !pkg.names.some(n => pivotPath.test(n)), "protected")
  const types = await pkg.xml(CT)
  requireValue(!all(types, TYPES, "Override").some(node =>
    pivotPath.test((node.getAttribute("PartName") || "").slice(1)) || /pivot|slicer/i.test(node.getAttribute("ContentType") || "")), "protected")
  return pkg
}

export async function inspectPivotSource(input: ArrayBuffer, selection: SourceRange): Promise<PivotSource> {
  const source = { ...selection }
  return (await pivotData(await inputs(input), source)).source
}

function checkedSheet(tab: Tab) {
  return { path: tab.path, name: tab.element.getAttribute("name"), id: attribute(tab.element, RID, "id"),
    sheetId: tab.element.getAttribute("sheetId"), state: tab.element.getAttribute("state") }
}

async function addCache(pkg: PackageData) {
  const book = await pkg.xml(BOOK)
  const rels = await pkg.xml(relsOf(BOOK))
  const ids = new Set(all(rels, REL, "Relationship").map(node => node.getAttribute("Id")?.toLowerCase()))
  let n = 1
  while (ids.has("ridpivotcache" + n)) n++
  const id = "rIdPivotCache" + n
  add(rels.documentElement, "Relationship", {
    Id: id, Type: RID + "/pivotCacheDefinition", Target: CACHE.slice(3),
  })
  const root = book.documentElement
  const after = Array.from(root.children).find(c =>
    /^(smartTagPr|smartTagTypes|webPublishing|fileRecoveryPr|webPublishObjects|extLst)$/.test(c.localName))
  const caches = add(root, "pivotCaches")
  if (after) root.insertBefore(caches, after)
  add(caches, "pivotCache", { cacheId: "1" }).setAttributeNS(RID, "r:id", id)
  await requestTabRecalculation(pkg, book)
  // Defined names and native tables may already use the preferred label.
  const taken = new Set(all(book, XL, "definedName").map(node => node.getAttribute("name")?.toUpperCase()))
  for (const path of pkg.names.filter(name => /^xl\/tables\/[^/]+\.xml$/i.test(name))) {
    const table = (await pkg.xml(path)).documentElement
    taken.add(table.getAttribute("displayName")?.toUpperCase())
    taken.add(table.getAttribute("name")?.toUpperCase())
  }
  let i = 1
  while (taken.has("SIRAPIVOT" + i)) i++
  return "SiraPivot" + i
}

function verifySpec(first: PivotSpec, second: PivotSpec) {
  requireValue(reportKeys.every(k => first[k] === second[k]), "verify")
}

export async function appendPivotTable(input: ArrayBuffer, request: PivotSpec): Promise<Blob> {
  const spec = { ...request }
  requireValue(typeof spec.name === "string" && spec.name.length > 0 && spec.name.trim() === spec.name, "sheetTitle")
  const pkg = await inputs(input)
  const data = await pivotData(pkg, spec)
  spec.range = data.range
  const before = (await orderedParts(pkg, BOOK)).map(checkedSheet)
  const { ws, reserve } = await registerWorksheet(pkg, spec.name)
  for (const [path, kind] of pivotTypes) {
    const entry = reserve(path.split("/")[1], kind, "spreadsheetml." + kind)
    requireValue(entry.path === path, "protected")
  }
  const tableName = await addCache(pkg)
  const parts = pivotParts(data, spec, ws.path, tableName, pkg.targets.length)
  for (const path of parts.keys()) requireValue(!pkg.zip.file(path), "protected")
  putParts(pkg, parts)
  const output = await pkg.build(false)
  requireValue(output.byteLength <= MAX_SOURCE_BYTES, "limit")

  const checked = await openPackage(output)
  await loadWorkbook(checked)
  const after = (await orderedParts(checked, BOOK)).map(checkedSheet)
  const last = after.pop()
  const verified = await inspectWorkbookPivot(checked)
  requireValue(last?.name === spec.name && last.path === ws.path && !last.state &&
    JSON.stringify(before) === JSON.stringify(after) && verified && verified.start === pkg.targets.length &&
    verified.tableName === tableName && pkg.skipped === checked.skipped, "verify")
  verifySpec(spec, verified.spec)
  for (const { path } of before) requireValue(await pkg.readString(path) === await checked.readString(path), "verify")
  return new Blob([output], { type: mime("xlsx") })
}

function protect(target: PackageData["targets"][number]) {
  target.block.protectedText = true
  target.block.formulaTarget = false
  target.replace = () => { throw new DocumentProblem("protected") }
}

function prop(node: Element | null, name: string): string {
  const value = node?.getAttribute(name)
  requireValue(value, "verify")
  return value
}

async function readBinding(pkg: PackageData, book: XMLDocument, destination: Tab): Promise<PivotBinding> {
  const path = destination.path
  const name = prop(destination.element, "name")
  requireValue((destination.element.getAttribute("state") ?? "visible") === "visible", "protected")
  const typeDoc = await pkg.xml(CT)
  const types = all(typeDoc, TYPES, "Override")
  for (const [file, kind] of [...pivotTypes, [path, "worksheet"]]) {
    const entry = types.filter(n => n.getAttribute("PartName") === "/" + file)
    requireValue(entry.length === 1 && entry[0].getAttribute("ContentType") === MIME + kind + "+xml", "verify")
  }
  const cache = await pkg.xml(CACHE)
  const root = first(book, XL, "pivotCaches")
  const nodes = all(book, XL, "pivotCache")
  requireValue(root?.parentElement === book.documentElement && root.children.length === 1 && nodes.length === 1 &&
    nodes[0].parentElement === root && nodes[0].getAttribute("cacheId") === "1", "verify")
  const rels = all(await pkg.xml(relsOf(BOOK)), REL, "Relationship")
  const binding = rels.filter(rel => rel.getAttribute("Id") === attribute(nodes[0], RID, "id"))
  requireValue(binding.length === 1 && binding[0].getAttribute("Type") === RID + "/pivotCacheDefinition" &&
    binding[0].getAttribute("Target") === CACHE.slice(3) && !binding[0].hasAttribute("TargetMode"), "verify")
  const source = first(cache, XL, "worksheetSource")
  const definition = await pkg.xml(TABLE)
  const table = definition.documentElement
  const tableName = prop(table, "name")
  const field = first(definition, XL, "dataField")
  const spec: PivotSpec = {
    name, sheet: prop(source, "sheet"), range: prop(source, "ref"),
    group: Number(prop(first(definition, XL, "field"), "x")), value: Number(prop(field, "fld")),
    caption: prop(field, "name"), totalLabel: prop(table, "grandTotalCaption"),
    operation: prop(field, "subtotal") as PivotSpec["operation"],
  }
  requireValue(spec.sheet !== name && /^[A-Za-z_][A-Za-z0-9_]{0,100}$/.test(tableName), "protected")
  const data = await pivotData(pkg, spec)
  const start = pkg.targets.findIndex(t => t.block.cell?.sheet === name)
  const end = start + 2 * (data.source.columns[spec.group]?.distinct + 2)
  requireValue(start > 0 && end <= pkg.targets.length && pkg.targets.slice(start, end).every(t => t.block.cell?.sheet === name) &&
    !pkg.targets.slice(end).some(t => t.block.cell?.sheet === name), "verify")

  // An id or filename alone cannot establish ownership. Recompute all
  // seven parts from the visible source, including the exact result cells,
  // dictionary indices, records, aggregation, layout and every local link.
  const expected = pivotParts(data, spec, path, tableName, start)
  requireValue(pkg.names.every(n => !pivotPath.test(n) || expected.has(n)), "verify")
  for (const [file, contents] of expected) requireValue(await pkg.readString(file) === contents, "verify")
  return { book, spec, path, tableName, start, end, indices: data.indices }
}

// Existing third-party pivot layouts may include calculated fields, filters,
// alternate measures and unknown caches. Protect their report sheets and the
// ranges that feed them. Unrelated cells remain editable when known.
async function protectForeign(pkg: PackageData, sheets: Set<string>, cacheParts: string[]) {
  const ranges: Array<{ sheet: string; x: number; y: number; endX: number; endY: number }> = []
  const docs = new Set((await orderedParts(pkg, BOOK)).map(t => t.element.getAttribute("name")))
  const column = (text: string) => Array.from(text).reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0)
  let ambiguous = !sheets.size || !cacheParts.length || cacheParts.length > 32
  for (const file of cacheParts.slice(0, 32)) {
    const doc = await pkg.xml(file)
    const source = all(doc, XL, "worksheetSource")
    if (source.length !== 1) { ambiguous = true; break }
    const sheet = source[0].getAttribute("sheet")
    if (!sheet || !docs.has(sheet)) { ambiguous = true; break }
    const ref = (source[0].getAttribute("ref") ?? "").toUpperCase().replaceAll("$", "")
    const pair = /^([A-Z]{1,3})([1-9]\d{0,6}):([A-Z]{1,3})([1-9]\d{0,6})$/.exec(ref)
    if (!pair || source[0].hasAttribute("name")) { sheets.add(sheet); continue }
    const x = column(pair[1]), endX = column(pair[3]), y = Number(pair[2]), endY = Number(pair[4])
    if (x > endX || y > endY || endX > 16384 || endY > 1048576) sheets.add(sheet)
    else ranges.push({ sheet, x, y, endX, endY })
  }
  for (const target of pkg.targets) {
    const at = target.block.cell
    if (ambiguous || !at || sheets.has(at.sheet) || ranges.some(r => at.sheet === r.sheet &&
      at.col >= r.x && at.col <= r.endX && at.row >= r.y && at.row <= r.endY)) protect(target)
  }
}

export async function inspectWorkbookPivot(pkg: PackageData): Promise<PivotBinding | undefined> {
  const book = await pkg.xml(BOOK)
  if (!first(book, XL, "pivotCaches") && !pkg.names.some(n => pivotPath.test(n))) return
  const tabs = await orderedParts(pkg, BOOK)
  const owners = new Map(tabs.map(tab => [relsOf(tab.path), tab]))
  const destinations: Tab[] = []
  let edges = 0
  for (const path of pkg.names.filter(n => n.endsWith(".rels"))) {
    for (const link of all(await pkg.xml(path), REL, "Relationship")) {
      const type = link.getAttribute("Type") || ""
      if (!/\/pivot(?:Table|CacheDefinition|CacheRecords)$/i.test(type)) continue
      edges++
      const tab = owners.get(path)
      if (tab && type === RID + "/pivotTable") destinations.push(tab)
    }
  }
  const caches = pkg.names.filter(name => /^xl\/pivotCache\/pivotCacheDefinition[^/]*\.xml$/i.test(name))
  // Some producers leave an empty pivotCaches element after deleting the
  // last report. Without a cache, relationship or table there is no source
  // to protect. Keep ordinary edits available in those books.
  if (!edges && !caches.length && !first(book, XL, "pivotCache") &&
      !pkg.names.some(name => /^xl\/pivotTables\//i.test(name))) return
  if (edges === 4 && destinations.length === 1 && caches.length === 1 && caches[0] === CACHE &&
      [TABLE, RECORDS].every(name => pkg.zip.file(name))) {
    try {
      const pivot = await readBinding(pkg, book, destinations[0])
      for (let i = pivot.start; i < pivot.end; i++) protect(pkg.targets[i])
      for (const [y, row] of pivot.indices.entries()) for (const i of row) {
        const cell = pkg.targets[i].block
        if (!y) protect(pkg.targets[i]) // renaming a field changes the cache schema
        cell.formulaTarget = false
      }
      return pivot
    } catch (error) {
      if (!(error instanceof DocumentProblem)) throw error
    }
  }
  await protectForeign(pkg, new Set(destinations.map(t => prop(t.element, "name"))), caches)
}

export async function refreshWorkbookPivot(pkg: PackageData, owned: PivotBinding | undefined, edits: Changes, formulas: ReadonlySet<number>) {
  if (!owned || !owned.indices.some(row => row.some(i => edits.has(i)))) return
  const data = await pivotData(pkg, owned.spec, edits, formulas)
  const updated = pivotParts(data, owned.spec, owned.path, owned.tableName, owned.start)
  putParts(pkg, updated)
  return owned
}

export function verifyWorkbookPivot(before: PivotBinding, after?: PivotBinding) {
  requireValue(after && before.path === after.path && before.start === after.start &&
    before.tableName === after.tableName, "verify")
  verifySpec(before.spec, after.spec)
}
