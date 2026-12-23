import { type SheetArea, type TextBlock, requireValue } from "./model"
import { MAX_ROW_WIDTH } from "./sheet-rows"
import { columnName } from "./structured-text"
import { all, first, XL, setRuns, snapshotElements, type PackageData } from "./xml-package"

const allowed = new Set(["sheetPr", "dimension", "sheetViews", "sheetFormatPr", "cols", "sheetData", "autoFilter",
  "printOptions", "pageMargins", "pageSetup", "headerFooter", "sheetCalcPr"])
const enabled = (flag: string | null | undefined) => !!flag && !/^(0|false)$/i.test(flag)

function range(width: number, height: number, dollars = "") {
  return dollars + "A" + dollars + "1:" + dollars + columnName(width) + dollars + height
}

/** Only extend a single visible, dense rectangle. Formats and decorations
 * on existing rows stay untouched. Filtering with active conditions, tables,
 * hidden rows and validation outside the visible area all require a separate
 * model. Never synthesize cells in those sheets. */
export function sheetRegion(doc: XMLDocument, book: XMLDocument, name: string, ordinal: number,
  fixedConditions = false, fixedLists = false) {
  const root = doc.documentElement
  const cells = first(root, XL, "sheetData")
  if (root.namespaceURI !== XL || !cells || cells.parentElement !== root ||
    Array.from(root.children).some(el => el.namespaceURI !== XL || (!allowed.has(el.localName) &&
      !(fixedConditions && el.localName === "conditionalFormatting") && !(fixedLists && el.localName === "dataValidations"))) ||
    all(doc, XL, "sheetData").length !== 1 || all(doc, XL, "autoFilter").length > 1 || all(doc, XL, "dimension").length > 1 ||
    first(root, "*", "extLst") || first(root, "*", "AlternateContent") || (!fixedLists && first(root, "*", "dataValidations")) ||
    first(book, XL, "externalReferences") || first(book, XL, "pivotCaches") || first(book, XL, "fileSharing")) return

  const props = first(root, XL, "sheetPr")
  const format = first(root, XL, "sheetFormatPr")
  if (props?.hasAttribute("codeName") || enabled(props?.getAttribute("filterMode")) ||
    enabled(format?.getAttribute("zeroHeight")) || Number(format?.getAttribute("defaultRowHeight") ?? 1) <= 0 ||
    Number(format?.getAttribute("defaultColWidth") ?? 1) <= 0 || all(root, XL, "col").some(el =>
      enabled(el.getAttribute("hidden")) || enabled(el.getAttribute("collapsed")) ||
      Number(el.getAttribute("width") ?? 1) <= 0 || enabled(el.getAttribute("style")))) return
  const rows = snapshotElements(cells.children)
  const width = rows[0]?.children.length
  const height = rows.length
  if (!width || width > MAX_ROW_WIDTH || rows.some((row, i) =>
    row.namespaceURI !== XL || row.localName !== "row" || row.getAttribute("r") !== String(i + 1) ||
    row.children.length !== width || enabled(row.getAttribute("hidden")) || enabled(row.getAttribute("collapsed")) ||
    enabled(row.getAttribute("outlineLevel")) || Number(row.getAttribute("ht") ?? 1) <= 0 ||
    Array.from(row.children).some((cell, j) => cell.namespaceURI !== XL ||
      cell.localName !== "c" || cell.getAttribute("r") !== columnName(j + 1) + (i + 1)))) return
  const dimension = first(root, XL, "dimension")
  const filter = first(root, XL, "autoFilter")
  const expected = range(width, height)
  if ((dimension && (dimension.parentElement !== root || (dimension.getAttribute("ref") !== expected &&
    !(width === 1 && height === 1 && dimension.getAttribute("ref") === "A1")))) ||
    (filter && (filter.parentElement !== root || filter.children.length || filter.getAttribute("ref") !== expected))) return

  // Excel/openpyxl may mirror the worksheet filter in a hidden local name.
  // Update both in lockstep. Leave defined names with a custom meaning alone.
  const names = all(book, XL, "definedName")
  if (names.some(item => item.getAttribute("name") !== "_xlnm._FilterDatabase" ||
    !/^(0|[1-9]\d*)$/.test(item.getAttribute("localSheetId") ?? ""))) return
  const entries = names.filter(item => item.getAttribute("localSheetId") === String(ordinal))
  if (entries.length > 1) return
  const database = entries[0]
  const quoted = "'" + name.replaceAll("'", "''") + "'!"
  const absolute = range(width, height, "$")
  if (database && (!filter || database.children.length || ![quoted + absolute, name + "!" + absolute].includes(database.textContent ?? ""))) return

  const area: SheetArea = { width, height, filter: !!filter, database: !!database }
  return { area, cells, filter, dimension, database, quoted }
}

// Sorting in the editor moves values, never formatting rules or other
// workbook objects. Require an identical layout for all participating data
// rows. Keep the header separate and use "" for a new, unstyled data row.
export function sortableStyles(cells: Element, shared: readonly Element[]) {
  const styles: string[] = []
  for (const row of snapshotElements(cells.children)) {
    const values: string[] = []
    for (const attr of Array.from(row.attributes)) {
      // ExcelJS writes x14ac:dyDescent even on default rows. It's a
      // baseline hint for the renderer, independent of the stored values.
      if (attr.localName === "dyDescent" && attr.namespaceURI === "http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac") continue
      if (["r", "spans"].includes(attr.localName) || attr.localName === "s" && attr.value === "0") continue
      if (!["s", "ht", "customHeight", "customFormat", "thickTop", "thickBot"].includes(attr.localName)) return
      values.push(attr.name + "=" + attr.value)
    }
    for (const [i, cell] of Array.from(row.children).entries()) {
      if (cell.children.length !== 1 || Array.from(cell.attributes).some(attr =>
        attr.namespaceURI || !["r", "s", "t"].includes(attr.name))) return
      const style = cell.getAttribute("s") ?? "0"
      if (!/^\d{1,8}$/.test(style)) return
      if (style !== "0") values.push(i + ":" + style)
      const kind = cell.getAttribute("t") ?? "n"
      const value = cell.firstElementChild!
      const inline = kind === "inlineStr"
      if (value.namespaceURI !== XL || value.localName !== (inline ? "is" : "v")) return
      if (kind === "s" || inline) {
        const text = inline ? value : shared[Number(value.textContent)]
        if (!text || text.children.length !== 1 || text.firstElementChild?.namespaceURI !== XL ||
            text.firstElementChild.localName !== "t" || text.firstElementChild.children.length) return
      } else if (kind !== "n" && kind !== "b" || value.children.length ||
        kind === "b" && !/^[01]$/.test(value.textContent ?? "")) return
    }
    styles.push(values.sort().join("|"))
  }
  return Object.freeze(styles)
}

export function extendRegion(
  pkg: PackageData, path: string,
  region: NonNullable<ReturnType<typeof sheetRegion>>, rows: readonly TextBlock[][],
) {
  const { cells, area, filter, database, dimension, quoted } = region
  const tag = (name: string) => cells.ownerDocument.createElementNS(XL, cells.prefix ? cells.prefix + ":" + name : name)
  for (const [offset, items] of rows.entries()) {
    const row = tag("row")
    const y = String(area.height + offset + 1)
    row.setAttribute("r", y)
    requireValue(items.length === area.width, "verify")
    for (const [x, block] of items.entries()) {
      const cell = tag("c")
      cell.setAttribute("r", columnName(x + 1) + y)
      if (block.kind === "number") {
        const number = tag("v")
        number.textContent = block.text
        cell.appendChild(number)
      } else {
        const inline = tag("is")
        const value = tag("t")
        cell.setAttribute("t", "inlineStr")
        setRuns([value], block.text)
        inline.appendChild(value)
        cell.appendChild(inline)
      }
      row.appendChild(cell)
    }
    cells.appendChild(row)
  }
  const next = area.height + rows.length
  dimension?.setAttribute("ref", range(area.width, next))
  filter?.setAttribute("ref", range(area.width, next))
  if (database) {
    database.textContent = quoted + range(area.width, next, "$")
    pkg.changed.add("xl/workbook.xml")
  }
  pkg.changed.add(path)
}

// Reconcile every original AND added cell, including edits across worksheets.
// Changing the physical count in an early tab must not redirect later edits.
export function reconcileRows(pkg: PackageData, blocks: readonly TextBlock[]) {
  const targets = new Map(pkg.targets.map(target => [target.block.location, target]))
  requireValue(targets.size === blocks.length && pkg.targets.length === blocks.length, "verify")
  for (const [i, expected] of blocks.entries()) {
    const target = targets.get(expected.location)
    const address = target?.block.cell
    requireValue(target && address && address.sheet === expected.cell?.sheet &&
      address.col === expected.cell.col && address.row === expected.cell.row, "verify")
    pkg.targets[i] = target
    targets.delete(expected.location)
  }
}
