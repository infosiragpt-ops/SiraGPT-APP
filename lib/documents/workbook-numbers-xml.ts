import { DocumentProblem, requireValue, type Changes, type TextBlock } from "./model"
import { reference } from "./sheet"
import { add, BOOK } from "./workbook-tabs"
import type { CellCondition, ConditionSheet } from "./workbook-condition"
import { checkNumber, NUMBER_CODES, numericKind, type NumberEdits, type NumberSheet } from "./workbook-numbers"
import { all, first, orderedParts, REL, RID, XL, type PackageData } from "./xml-package"

const path = "xl/styles.xml"
const builtIns = new Map([
  [0, "General"], [1, "0"], [2, "0.00"], [3, "#,##0"], [4, "#,##0.00"], [9, "0%"], [10, "0.00%"],
  // The display order of Excel's short date is local. Preview the same
  // calendar day in ISO, keeping the native format untouched.
  [14, "m/d/yy"],
])
const maxStyles = 4096

// ExcelJS includes empty default theme records even in a new workbook.
// Preserve these exactly. Decline unknown extensions or embedded styles.
function simpleExtensions(root: Element) {
  return all(root, "*", "extLst").every(list => list.parentElement === root && list.namespaceURI === XL &&
    Array.from(list.children).every(ext => {
      const item = ext.firstElementChild
      if (!item || item.attributes.length !== 1 || ext.children.length !== 1 || item.children.length ||
        ext.localName !== "ext" || ext.namespaceURI !== XL) return false
      return item.localName === "slicerStyles" && item.hasAttribute("defaultSlicerStyle") &&
        item.namespaceURI === "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main" ||
        item.localName === "timelineStyles" && item.hasAttribute("defaultTimelineStyle") &&
        item.namespaceURI === "http://schemas.microsoft.com/office/spreadsheetml/2010/11/main"
    }))
}
const on = (e: Element, attr: string) => !["0", "false"].includes(e.getAttribute(attr) ?? "0")
function unsigned(value: string | null, fallback = 0) {
  if (value === null) return fallback
  requireValue(/^(?:0|[1-9]\d{0,4})$/.test(value), "protected")
  return Number(value)
}
function records(root: Element, type: string, child: string, required = false) {
  const groups = all(root, "*", type)
  if (!required && !groups.length) return []
  const group = groups[0]
  requireValue(groups.length === 1 && group.parentElement === root && group.namespaceURI === XL &&
    (!required || group.children.length) && group.children.length <= maxStyles &&
    (!group.hasAttribute("count") || group.getAttribute("count") === String(group.children.length)), "protected")
  const values = Array.from(group.children)
  requireValue(values.every(e => e.localName === child && e.namespaceURI === XL), "protected")
  return values
}

// A uniform foreground matching the fill conceals the value. Detect
// identical declared colors, not arbitrary themes or screen contrast.
// Excel ignores the alpha channel in cell colors.
function colorKey(color: Element | null) {
  if (!color) return
  const rgb = color.getAttribute("rgb")
  const tint = Number(color.getAttribute("tint") ?? "0")
  if (rgb && /^(?:[\da-f]{2})?[\da-f]{6}$/i.test(rgb)) return rgb.slice(-6).toUpperCase() + ":" + tint
  for (const field of ["indexed", "theme"]) {
    const value = color.getAttribute(field)
    if (value && /^\d+$/.test(value)) return field + ":" + Number(value) + ":" + tint
  }
}

async function catalog(pkg: PackageData) {
  const book = await pkg.xml(BOOK)
  const props = all(book, "*", "workbookPr")
  const system = props[0]?.getAttribute("date1904") ?? "0"
  requireValue(!props.length || props.length === 1 && props[0].parentElement === book.documentElement &&
    props[0].namespaceURI === XL && /^(?:0|false|1|true)$/.test(system), "protected")
  const rels = await pkg.xml("xl/_rels/workbook.xml.rels")
  const refs = all(rels, REL, "Relationship").filter(r => r.getAttribute("Type") === RID + "/styles")
  const overrides = all(await pkg.xml("[Content_Types].xml"), "*", "Override").filter(n => n.getAttribute("PartName") === "/" + path)
  requireValue(refs.length === 1 && !refs[0].hasAttribute("TargetMode") &&
    ["styles.xml", "/" + path].includes(refs[0].getAttribute("Target") ?? "") && overrides.length === 1 &&
    overrides[0].getAttribute("ContentType") === "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml", "protected")
  const root = (await pkg.xml(path)).documentElement
  requireValue(root.localName === "styleSheet" && root.namespaceURI === XL && !first(root, "*", "AlternateContent"), "protected")
  const xfs = records(root, "cellXfs", "xf", true)
  const parents = records(root, "cellStyleXfs", "xf")
  const fonts = records(root, "fonts", "font", true)
  const fills = records(root, "fills", "fill", true)
  const borders = records(root, "borders", "border", true)
  const formats = records(root, "numFmts", "numFmt")
  const codes = new Map(builtIns)
  for (const item of formats) {
    const id = unsigned(item.getAttribute("numFmtId"))
    const value = item.getAttribute("formatCode")
    requireValue(id >= 164 && id < 65536 && !codes.has(id) && value !== null && !item.children.length, "protected")
    codes.set(id, value)
  }
  const ink = fonts.map(font => colorKey(first(font, XL, "color")))
  const paper = fills.map(fill => {
    const pattern = first(fill, XL, "patternFill")
    if (pattern?.getAttribute("patternType") === "solid") return colorKey(first(pattern, XL, "fgColor"))
    if (pattern && (pattern.getAttribute("patternType") ?? "none") === "none") return "FFFFFF:0"
  })
  const concealedStyles = xfs.map(xf => {
    const color = ink[unsigned(xf.getAttribute("fontId"))]
    return !!color && color === paper[unsigned(xf.getAttribute("fillId"))]
  })
  const styles = xfs.map(xf => {
    const id = unsigned(xf.getAttribute("numFmtId"))
    if (on(xf, "xfId") || on(xf, "pivotButton") || on(xf, "quotePrefix") ||
      !["1", "true"].includes(xf.getAttribute("applyNumberFormat") ?? "1") ||
      (parents.length && codes.get(unsigned(parents[0].getAttribute("numFmtId"))) !== "General") ||
      unsigned(xf.getAttribute("fontId")) >= fonts.length || unsigned(xf.getAttribute("fillId")) >= fills.length ||
      unsigned(xf.getAttribute("borderId")) >= borders.length ||
      Array.from(xf.children).some(n => n.namespaceURI !== XL || !["alignment", "protection"].includes(n.localName))) return ""
    const code = codes.get(id) ?? ""
    return numericKind(code) === "unknown" ? "" : code
  })
  // Also reserve references in differential styles and orphaned XFs so a
  // newly assigned custom ID cannot change the interpretation of another cell.
  const reserved = new Set([...codes.keys()])
  for (const e of [...all(root, XL, "xf"), ...all(root, XL, "numFmt")]) reserved.add(unsigned(e.getAttribute("numFmtId")))
  return { root, codes, reserved, xfs, styles, concealedStyles, date1904: system === "1" || system === "true" }
}

type Catalog = Awaited<ReturnType<typeof catalog>>
// Project only original visible numeric constants. A foreign or ambiguous
// format is flagged as unknown. It is never interpreted or offered for edits.
export async function readNumberSheets(pkg: PackageData, conditions: ReadonlyMap<string, ConditionSheet>) {
  const result = new Map<string, NumberSheet>()
  if (!pkg.zip.file(path)) return result
  const numbers = new Map<string, Set<string>>()
  for (const { block } of pkg.targets) if (block.kind === "number" && block.cell && !block.addedCell && !block.protectedText) {
    const sheet = block.cell.sheet
    const set = numbers.get(sheet) ?? new Set<string>()
    set.add(reference(block.cell))
    numbers.set(sheet, set)
  }
  if (!numbers.size) return result
  try {
    const { styles, root, date1904, concealedStyles } = await catalog(pkg)
    const base = new Map<string, { cells: Map<string, string>; hideZeros: boolean; concealed: Set<string>; eligible: boolean }>()
    let writable = styles.length < maxStyles && simpleExtensions(root)
    for (const { path, element } of await orderedParts(pkg, BOOK)) {
      const name = element.getAttribute("name")!
      const sheet = await pkg.xml(path)
      const cols = all(sheet, XL, "col"), rows = all(sheet, XL, "row")
      // Appending an xf must never activate a dangling index elsewhere.
      if (cols.some(c => unsigned(c.getAttribute("style")) >= styles.length) ||
        rows.some(r => unsigned(r.getAttribute("s")) >= styles.length)) writable = false
      const visible = numbers.get(name)
      const known = conditions.has(name)
      const inherited = cols.some(c => on(c, "style"))
      const ambiguous = !!first(sheet, "*", "AlternateContent") || !!first(sheet, "*", "extLst") ||
        !known && !!first(sheet, XL, "conditionalFormatting")
      const cells = new Map<string, string>()
      const concealed = new Set<string>()
      for (const cell of all(sheet, XL, "c")) {
        const style = unsigned(cell.getAttribute("s"))
        if (style >= styles.length) writable = false
        const ref = cell.getAttribute("r")!
        if (!visible?.has(ref)) continue
        if (concealedStyles[style]) concealed.add(ref)
        const value = cell.firstElementChild
        const literal = cell.children.length === 1 && value?.namespaceURI === XL && value.localName === "v" &&
          !value.children.length && !cell.hasAttribute("cm") && !cell.hasAttribute("vm")
        cells.set(ref, !ambiguous && literal && !inherited && !on(cell.parentElement!, "s") ? styles[style] ?? "" : "")
      }
      const hideZeros = all(sheet, XL, "sheetView").some(view => !/^(?:1|true)$/.test(view.getAttribute("showZeros") ?? "1"))
      if (visible) base.set(name, { cells, hideZeros, concealed, eligible: known && !ambiguous && !inherited &&
        !["sheetProtection", "mergeCells", "tableParts"].some(t => first(sheet, XL, t)) })
    }
    for (const [name, { eligible, ...sheet }] of base) result.set(name, { ...sheet, date1904, writable: writable && eligible })
  } catch {
    // Preserve ordinary editing of files whose style catalog cannot be proven.
    for (const [name, refs] of numbers) {
      result.set(name, { writable: false, date1904: false, cells: new Map([...refs].map(ref => [ref, ""])) })
    }
  }
  return result
}

function codeId(cat: Catalog, code: string) {
  for (const [id, value] of cat.codes) if (value === code) return id
  let id = 164
  while (cat.reserved.has(id)) id++
  requireValue(id < 65536, "limit")
  let group = first(cat.root, XL, "numFmts")
  if (!group) group = cat.root.insertBefore(add(cat.root, "numFmts"), cat.root.firstElementChild)
  requireValue(group.children.length < 200, "limit")
  add(group, "numFmt", { numFmtId: String(id), formatCode: code })
  group.setAttribute("count", String(group.children.length))
  cat.codes.set(id, code)
  cat.reserved.add(id)
  return id
}

function cloneStyle(cat: Catalog, index: number, code: string) {
  const prototype = cat.xfs[index]
  requireValue(prototype && cat.styles[index], "protected")
  const group = prototype.parentElement!
  requireValue(group.children.length < maxStyles, "limit")
  // Keep existing cells and named styles tied to the original xf.
  const xf = prototype.cloneNode(true) as Element
  xf.setAttribute("numFmtId", String(codeId(cat, code)))
  xf.setAttribute("applyNumberFormat", "1")
  const id = group.children.length
  group.append(xf)
  group.setAttribute("count", String(id + 1))
  return String(id)
}

export async function writeNumbers(pkg: PackageData, sheets: ReadonlyMap<string, NumberSheet>, edits: NumberEdits,
  blocks: readonly TextBlock[], values: Changes, formulas: ReadonlySet<number>, existing: ReadonlyMap<string, ConditionSheet>,
  conditions: readonly CellCondition[]) {
  const cat = await catalog(pkg)
  const paths = new Map((await orderedParts(pkg, BOOK)).map(entry => [entry.element.getAttribute("name"), entry.path]))
  const cells = new Map<string, Map<string, Element>>()
  const cloned = new Map<string, string>()
  const expected: Array<{ sheet: string; address: string; code: string; date1904: boolean }> = []
  for (const [i, choice] of edits) {
    const block = blocks[i]
    const sheet = block?.cell?.sheet
    const target = sheet && paths.get(sheet)
    requireValue(sheet && target && !formulas.has(i), "protected")
    const rules = [...(existing.get(sheet)?.existing ?? []), ...conditions]
    let address: string
    try { address = checkNumber(sheets.get(sheet), block, values.get(i) ?? block.text, false, choice, rules).address }
    catch { throw new DocumentProblem("protected") }
    if (!cells.has(sheet)) cells.set(sheet, new Map(all(await pkg.xml(target), XL, "c").map(node => [node.getAttribute("r")!, node])))
    const node = cells.get(sheet)?.get(address)
    requireValue(node && (node.getAttribute("t") ?? "n") === "n" && !first(node, XL, "f") &&
      node.children.length === 1 && node.firstElementChild?.textContent === (values.get(i) ?? block.text), "protected")
    const index = unsigned(node.getAttribute("s"))
    const key = index + ":" + choice
    const code = NUMBER_CODES[choice]
    requireValue(cat.styles[index] === sheets.get(sheet)?.cells.get(address) && cat.styles[index] !== code, "protected")
    if (!cloned.has(key)) cloned.set(key, cloneStyle(cat, index, code))
    node.setAttribute("s", cloned.get(key)!)
    expected.push({ sheet, address, code, date1904: cat.date1904 })
    pkg.changed.add(target)
    pkg.changed.add(path)
  }
  return expected
}

export function verifyNumbers(sheets: ReadonlyMap<string, NumberSheet>, expected: Awaited<ReturnType<typeof writeNumbers>>) {
  for (const item of expected) {
    const sheet = sheets.get(item.sheet)
    requireValue(sheet && sheet.date1904 === item.date1904 && sheet.cells.get(item.address) === item.code, "verify")
  }
}
