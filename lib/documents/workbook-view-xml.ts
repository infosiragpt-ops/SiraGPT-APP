import { DocumentProblem, requireValue, type Changes } from "./model"
import { indexSheets } from "./sheet"
import { add, BOOK } from "./workbook-tabs"
import { asView, checkView, sameView, VIEW_LIMITS, viewSplit, type SheetView, type ViewEdit } from "./workbook-view"
import { all, first, orderedParts, XL, type PackageData } from "./xml-package"

const order = ["sheetPr", "dimension", "sheetViews", "sheetFormatPr", "cols", "sheetData", "sheetCalcPr",
  "autoFilter", "phoneticPr", "conditionalFormatting", "dataValidations", "printOptions", "pageMargins", "pageSetup", "headerFooter"]
const database = "_xlnm._FilterDatabase"
const enabled = (element: Element | undefined, key: string) =>
  !!element?.hasAttribute(key) && !/^(?:0|false)$/i.test(element.getAttribute(key)!)
const only = (el: Element, names: string[]) => Array.from(el.attributes).every(a => names.includes(a.name))

function optional(root: Element, name: string) {
  const found = all(root, "*", name)
  requireValue(!found.length || found.length === 1 && found[0].parentElement === root && found[0].namespaceURI === XL, "protected")
  return found[0] as Element | undefined
}

function freezePositions(rows: number, columns: number) {
  const panes = new Map<string, string>()
  if (columns) panes.set("topRight", viewSplit(0, columns))
  if (rows) panes.set("bottomLeft", viewSplit(rows, 0))
  if (rows && columns) panes.set("bottomRight", viewSplit(rows, columns))
  return panes
}

function split(el: Element, axis: string, max: number) {
  const raw = el.getAttribute(axis) ?? "0"
  requireValue(/^(0|[1-9]\d?)$/.test(raw) && Number(raw) <= max, "protected")
  return Number(raw)
}

// Never rewrite custom scroll positions, multiple windows or selections.
// Allow the conventional default selections of ExcelJS, XlsxWriter and
// openpyxl, which can omit the inactive pane selections or anchor at A1.
function inspectPanes(root: Element) {
  const views = optional(root, "sheetViews")
  const view = views && optional(views, "sheetView")
  let rows = 0, columns = 0
  if (views) {
    requireValue(views.children.length === 1 && view && view.getAttribute("workbookViewId") === "0" &&
      (view.getAttribute("view") ?? "normal") === "normal" && !enabled(view, "rightToLeft") &&
      (view.getAttribute("topLeftCell") ?? "A1") === "A1" &&
      Array.from(view.children).every(n => n.namespaceURI === XL && ["pane", "selection"].includes(n.localName)), "protected")
    const pane = optional(view, "pane")
    if (pane) {
      rows = split(pane, "ySplit", VIEW_LIMITS.rows)
      columns = split(pane, "xSplit", VIEW_LIMITS.columns)
      requireValue((rows || columns) && view.firstElementChild === pane && !pane.childNodes.length &&
        only(pane, ["state", "topLeftCell", "activePane", "xSplit", "ySplit"]) && pane.getAttribute("state") === "frozen" &&
        pane.getAttribute("topLeftCell") === viewSplit(rows, columns) &&
        pane.getAttribute("activePane") === [...freezePositions(rows, columns).keys()].at(-1), "protected")
    }
    const expected = freezePositions(rows, columns)
    if (!pane) expected.set("", "A1")
    for (const selection of all(view, XL, "selection")) {
      const key = selection.getAttribute("pane") ?? ""
      const cell = selection.getAttribute("activeCell")
      requireValue(expected.has(key) && !selection.childNodes.length && only(selection, ["pane", "activeCell", "sqref"]) &&
        cell === selection.getAttribute("sqref") && (cell === null || cell === "A1" || cell === expected.get(key)), "protected")
      expected.delete(key)
    }
  }
  return { rows, columns, view }
}

function dbReference(name: string, ref: string) {
  const absolute = ref.replace(/([A-Z]+)(\d+)/g, (_, col, row) => "$" + col + "$" + row)
  return "'" + name.replaceAll("'", "''") + "'!" + absolute
}

function section(root: Element, name: string, entry: Element | undefined) {
  let last = -1
  for (const child of Array.from(root.children)) {
    const n = order.indexOf(child.localName)
    requireValue(child.namespaceURI === XL && n >= 0 && (n > last || child.localName === "conditionalFormatting" && n === last), "protected")
    last = n
  }
  const props = optional(root, "sheetPr"), format = optional(root, "sheetFormatPr")
  const rows = optional(root, "sheetData")
  requireValue(root.namespaceURI === XL && rows && !enabled(props, "filterMode") && !enabled(format, "zeroHeight") &&
    Number(format?.getAttribute("defaultRowHeight") ?? 1) > 0 && Number(format?.getAttribute("defaultColWidth") ?? 1) > 0 &&
    !["extLst", "AlternateContent", "sortState", "filterColumn", "mergeCell", "sheetProtection"].some(t => first(root, "*", t)) &&
    ![...all(rows, XL, "row"), ...all(root, XL, "col")].some(n =>
      enabled(n, "hidden") || enabled(n, "collapsed") || enabled(n, "outlineLevel") ||
      !(Number(n.getAttribute(n.localName === "col" ? "width" : "ht") ?? 1) > 0)), "protected")
  const auto = optional(root, "autoFilter")
  const filter = auto?.getAttribute("ref") ?? ""
  if (auto) requireValue(!auto.childNodes.length && only(auto, ["ref"]) &&
    /^[A-Z]{1,3}[1-9]\d{0,6}:[A-Z]{1,3}[1-9]\d{0,6}$/.test(filter), "protected")
  if (entry) {
    const absolute = dbReference(name, filter)
    requireValue(auto && !entry.children.length && (entry.textContent === absolute ||
      entry.textContent === name + "!" + absolute.split("!").at(-1)), "protected")
  }
  const { rows: frozen, columns, view } = inspectPanes(root)
  return { auto, view, entry, state: { filter, rows: frozen, columns } }
}

function workbook(book: Element, count: number) {
  requireValue(book.namespaceURI === XL && book.localName === "workbook" &&
    !["customWorkbookViews", "externalReferences", "pivotCaches", "fileSharing", "AlternateContent", "extLst"]
      .some(t => first(book, "*", t)), "protected")
  const windows = optional(book, "bookViews")
  if (windows) requireValue(windows.children.length === 1 && optional(windows, "workbookView"), "protected")
  const sheets = optional(book, "sheets")
  requireValue(sheets && sheets.children.length === count &&
    (windows || (sheets.firstElementChild?.getAttribute("state") ?? "visible") === "visible"), "protected")
  const names = optional(book, "definedNames")
  const entries = new Map<number, Element>()
  for (const name of Array.from(names?.children ?? [])) {
    const sheet = Number(name.getAttribute("localSheetId"))
    requireValue(name.namespaceURI === XL && name.localName === "definedName" && name.getAttribute("name") === database &&
      only(name, ["name", "localSheetId", "hidden"]) && /^(1|true)$/i.test(name.getAttribute("hidden") ?? "") &&
      String(sheet) === name.getAttribute("localSheetId") && Number.isInteger(sheet) && sheet >= 0 && sheet < count &&
      !entries.has(sheet), "protected")
    entries.set(sheet, name)
  }
  requireValue(all(book, "*", "definedName").length === entries.size, "protected")
  return entries
}

type Binding = ReturnType<typeof section> & { path: string; root: Element; book: Element; index: number }

// Unknown sheet objects affect eligibility for this operation only. Don't
// retain document nodes in the editable projection or expose hidden tabs.
async function bindings(pkg: PackageData) {
  const result = new Map<string, Binding>()
  if (pkg.names.some(path => /^xl\/(?:pivot|slicer|tables\/|timeline|metadata\.xml|queryTables\/)/i.test(path))) return result
  const book = (await pkg.xml(BOOK)).documentElement
  const sheets = await orderedParts(pkg, BOOK)
  let names: Map<number, Element>
  try { names = workbook(book, sheets.length) }
  catch { return result }
  const cells = new Map<string, number>()
  for (const { block } of pkg.targets) {
    const name = block.cell?.sheet
    if (name) cells.set(name, block.protectedText || block.addedCell ? -Infinity : (cells.get(name) ?? 0) + 1)
  }
  for (const { path, index, element } of sheets) {
    const name = element.getAttribute("name")
    if (!name || (element.getAttribute("state") ?? "visible") !== "visible" || (cells.get(name) ?? 0) < 2) continue
    const root = (await pkg.xml(path)).documentElement
    if (cells.get(name) !== all(root, XL, "c").length) continue
    try { result.set(name, { path, root, book, index, ...section(root, name, names.get(index)) }) }
    catch { /* Keep unrelated cells editable. */ }
  }
  return result
}

export async function readSheetViews(pkg: PackageData) {
  return new Map(Array.from(await bindings(pkg), ([name, value]) => [name, value.state] as const))
}

function insert(root: Element, name: string, attrs: Record<string, string> = {}) {
  const el = add(root, name, attrs)
  const next = Array.from(root.children).find(n => order.indexOf(n.localName) > order.indexOf(name))
  if (next) root.insertBefore(el, next)
  return el
}

function writePanes(pkg: PackageData, target: Binding, edit: ViewEdit) {
  const { rows, columns } = edit
  if (rows === target.state.rows && columns === target.state.columns) return
  const { root, book } = target
  if (!first(book, XL, "bookViews")) {
    const sheets = first(book, XL, "sheets")!
    const windows = book.insertBefore(add(book, "bookViews"), sheets)
    add(windows, "workbookView")
    pkg.changed.add(BOOK)
  }
  const view = target.view ?? add(insert(root, "sheetViews"), "sheetView", { workbookViewId: "0" })
  for (const child of Array.from(view.children)) child.remove()
  if (!rows && !columns) return
  const panes = freezePositions(rows, columns)
  const activePane = [...panes.keys()].at(-1)!
  add(view, "pane", { ...(rows ? { ySplit: String(rows) } : {}), ...(columns ? { xSplit: String(columns) } : {}),
    topLeftCell: viewSplit(rows, columns), state: "frozen", activePane })
  for (const [pane, cell] of panes) add(view, "selection", { pane, activeCell: cell, sqref: cell })
}

function writeFilter(pkg: PackageData, target: Binding, edit: ViewEdit) {
  const { auto, entry, book, root, index } = target
  if (edit.filter === Boolean(auto)) return
  if (auto) {
    auto.remove()
    if (entry) { entry.remove(); pkg.changed.add(BOOK) }
    return
  }
  insert(root, "autoFilter", { ref: edit.range })
  let entries = first(book, XL, "definedNames")
  if (!entries) {
    const before = Array.from(book.children).find(n =>
      ["calcPr", "oleSize", "smartTagPr", "smartTagTypes", "webPublishing", "fileRecoveryPr", "webPublishObjects"].includes(n.localName))
    entries = add(book, "definedNames")
    if (before) book.insertBefore(entries, before)
  }
  add(entries, "definedName", { name: database, localSheetId: String(index), hidden: "1" })
    .textContent = dbReference(edit.sheet, edit.range)
  pkg.changed.add(BOOK)
}

export function snapshotViews(format: string, edits?: readonly ViewEdit[]) {
  if (edits === undefined) return []
  requireValue(format === "xlsx" && Array.isArray(edits) && edits.length <= VIEW_LIMITS.sheets, "protected")
  const seen = new Set<string>()
  const result: ViewEdit[] = []
  for (const e of edits) {
    requireValue(e && typeof e.sheet === "string" && !seen.has(e.sheet), "protected")
    seen.add(e.sheet)
    result.push({ sheet: e.sheet, range: e.range, rows: e.rows, columns: e.columns, filter: e.filter })
  }
  return result
}

export async function writeSheetViews(pkg: PackageData, edits: readonly ViewEdit[], changes: Changes,
  formulas: ReadonlySet<number>, newRows: ReadonlyMap<string, unknown>) {
  const source = await bindings(pkg)
  const blocks = pkg.targets.map(t => t.block)
  const sheets = indexSheets(blocks)
  const expected = new Map<string, SheetView>()
  for (const edit of edits) {
    const target = source.get(edit.sheet)
    requireValue(target && !newRows.has(edit.sheet) && !sameView(target.state, asView(edit)), "protected")
    try { checkView(target.state, sheets.get(edit.sheet), blocks, changes, formulas, edit) }
    catch { throw new DocumentProblem("protected") }
    writePanes(pkg, target, edit)
    writeFilter(pkg, target, edit)
    pkg.changed.add(target.path)
    expected.set(edit.sheet, asView(edit))
  }
  return expected
}

export function verifySheetViews(actual: ReadonlyMap<string, SheetView>, expected: ReadonlyMap<string, SheetView>) {
  for (const [sheet, after] of expected) {
    const view = actual.get(sheet)
    requireValue(view && sameView(view, after), "verify")
  }
}
