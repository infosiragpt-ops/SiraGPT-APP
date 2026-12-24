import { simpleNumber } from "./formula-grammar"
import { requireValue, type Changes, type TextBlock } from "./model"
import { indexSheets, reference } from "./sheet"
import {
  CONDITION_COLORS, CONDITION_LIMITS, conditionRange, conditionRows, twoBounds, validateCondition,
  type CellCondition, type ConditionDraft, type ConditionSheet,
} from "./workbook-condition"
import { all, first, orderedParts, REL, RID, XL, type PackageData } from "./xml-package"

const stylesPath = "xl/styles.xml"
const main = "xl/workbook.xml"
const colors = Object.keys(CONDITION_COLORS) as ConditionDraft["color"][]
const rgb = (color: ConditionDraft["color"]) => "FF" + CONDITION_COLORS[color].slice(1)
const enabled = (value?: string | null) => !!value && !/^(?:0|false)$/i.test(value)

function node(parent: Element, local: string, attributes: Record<string, string> = {}) {
  const el = parent.ownerDocument.createElementNS(XL, parent.prefix ? parent.prefix + ":" + local : local)
  for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value)
  return el
}

// A differential style only affects the fill when its rule matches. Never
// assign another style index to a cell or change the underlying number format.
function differential(parent: Element, color: ConditionDraft["color"]) {
  const dxf = node(parent, "dxf")
  const fill = dxf.appendChild(node(parent, "fill"))
  const pattern = fill.appendChild(node(parent, "patternFill"))
  pattern.append(node(parent, "bgColor", { rgb: rgb(color) }))
  return dxf
}

function formatting(root: Element, rule: CellCondition, priority: number, dxf: number) {
  const group = node(root, "conditionalFormatting", { sqref: conditionRange(rule) })
  const order = String(priority)
  if (rule.op === "colorScale") {
    const native = group.appendChild(node(root, "cfRule", { type: "colorScale", priority: order }))
    const scale = native.appendChild(node(root, "colorScale"))
    scale.append(node(root, "cfvo", { type: "num", val: rule.low }), node(root, "cfvo", { type: "num", val: rule.high }),
      node(root, "color", { rgb: "FFFFFFFF" }), node(root, "color", { rgb: rgb(rule.color) }))
  } else {
    const native = group.appendChild(node(root, "cfRule", {
      type: "cellIs", dxfId: String(dxf), priority: order, operator: rule.op,
    }))
    for (const value of rule.op === "between" ? [rule.low, rule.high] : [rule.low]) {
      native.appendChild(node(root, "formula")).textContent = value
    }
  }
  return group
}

function coordinate(value: string) {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(value)
  requireValue(match, "protected")
  return { col: [...match[1]].reduce((sum, ch) => sum * 26 + ch.charCodeAt(0) - 64, 0), row: Number(match[2]) }
}

// An imported rule is never editable. Only display a supported, exact
// structure whose target is fully visible. No reliance on a sheet or style
// name, and no evaluation of arbitrary Excel formulas.
function readRule(group: Element, sheet: string, dxfs: Element[], priority: number): CellCondition {
  const ref = (group.getAttribute("sqref") ?? "").split(":")
  const from = coordinate(ref[0]), to = coordinate(ref.at(-1)!)
  const rule = group.firstElementChild
  requireValue(rule, "protected")
  const scale = rule.getAttribute("type") === "colorScale"
  const op = scale ? "colorScale" : rule.getAttribute("operator") as ConditionDraft["op"]
  const endpoints = all(rule, XL, scale ? "cfvo" : "formula")
  const bound = (index: number) => (scale ? endpoints[index]?.getAttribute("val") : endpoints[index]?.textContent) ?? ""
  const dxf = Number(rule.getAttribute("dxfId"))
  const color = colors.find(name => scale
    ? all(rule, XL, "color")[1]?.getAttribute("rgb") === rgb(name)
    : dxfs[dxf]?.isEqualNode(differential(dxfs[dxf], name)))
  requireValue(color, "protected")
  const result = {
    sheet, top: from.row, left: from.col, bottom: to.row, right: to.col, op, color,
    low: bound(0), high: twoBounds(op) ? bound(1) : "",
  }
  requireValue(group.isEqualNode(formatting(group, result, priority, dxf)), "protected")
  return result
}

function records(root: Element, list: string, item: string, required = false) {
  const containers = all(root, XL, list)
  if (!containers.length && !required) return []
  const group = containers[0]
  requireValue(containers.length === 1 && group.parentElement === root && group.children.length <= 4096 &&
    (!group.hasAttribute("count") || group.getAttribute("count") === String(group.children.length)), "protected")
  const items = Array.from(group.children)
  requireValue(items.every(el => el.namespaceURI === XL && el.localName === item), "protected")
  return items
}

// Numeric dates, hidden custom formats and pre-existing fills must not be
// presented as ordinary numbers over a light color swatch.
function numericFormats(root: Element) {
  const fonts = records(root, "fonts", "font", true)
  const formats = records(root, "cellXfs", "xf", true)
  const valid = new Set<string>()
  for (const [index, style] of formats.entries()) {
    const font = fonts[Number(style.getAttribute("fontId") ?? "0")]
    if (!font || enabled(style.getAttribute("fillId")) || enabled(style.getAttribute("xfId")) ||
      enabled(style.getAttribute("quotePrefix")) || !/^(?:[0-9]|10|11|3[789]|40|48)$/.test(style.getAttribute("numFmtId") ?? "0")) continue
    const color = first(font, XL, "color")
    if (color && (enabled(color.getAttribute("tint")) ||
      !(color.getAttribute("theme") === "1" || /^(?:FF|00)000000$/i.test(color.getAttribute("rgb") ?? "") ||
        ["0", "64"].includes(color.getAttribute("indexed") ?? "")))) continue
    valid.add(String(index))
  }
  return valid
}

const afterRule = new Set(["dataValidations", "hyperlinks", "printOptions", "pageMargins", "pageSetup", "headerFooter",
  "rowBreaks", "colBreaks", "customProperties", "cellWatches", "ignoredErrors", "smartTags", "drawing", "legacyDrawing",
  "legacyDrawingHF", "picture"])
const beforeRule = new Set(["sheetPr", "dimension", "sheetViews", "sheetFormatPr", "cols", "sheetData", "sheetCalcPr",
  "autoFilter", "sortState", "phoneticPr", "conditionalFormatting"])

function readSheet(doc: XMLDocument, sheet: string, formats: Set<string>, dxfs: Element[]): ConditionSheet | undefined {
  const root = doc.documentElement
  if (root.namespaceURI !== XL || root.localName !== "worksheet" ||
    Array.from(root.children).some(n => n.namespaceURI !== XL || !(beforeRule.has(n.localName) || afterRule.has(n.localName))) ||
    first(doc, "*", "extLst") || first(doc, "*", "AlternateContent") || first(doc, XL, "filterColumn") ||
    enabled(first(doc, XL, "sheetFormatPr")?.getAttribute("zeroHeight")) ||
    all(doc, XL, "col").some(col => enabled(col.getAttribute("style")) || enabled(col.getAttribute("hidden")) ||
      enabled(col.getAttribute("collapsed")) || Number(col.getAttribute("width") ?? 1) <= 0)) return
  const numbers = new Set<string>()
  for (const cell of all(doc, XL, "c")) {
    const row = cell.parentElement
    const value = cell.firstElementChild
    if (row && !enabled(row.getAttribute("s")) && !enabled(row.getAttribute("hidden")) &&
      !enabled(row.getAttribute("collapsed")) && Number(row.getAttribute("ht") ?? 1) > 0 &&
      formats.has(cell.getAttribute("s") ?? "0") && (cell.getAttribute("t") ?? "n") === "n" &&
      !cell.hasAttribute("cm") && !cell.hasAttribute("vm") && cell.children.length === 1 &&
      value?.localName === "v" && value.namespaceURI === XL && !value.children.length && simpleNumber(value.textContent ?? "")) {
      numbers.add(cell.getAttribute("r") ?? "")
    }
  }
  const existing: CellCondition[] = []
  const info = { numbers, existing }
  const groups = all(doc, XL, "conditionalFormatting")
  if (groups.length > CONDITION_LIMITS.count || all(doc, "*", "cfRule").length !== groups.length) return
  for (const group of groups) {
    if (group.parentElement !== root) return
    const condition = readRule(group, sheet, dxfs, existing.length + 1)
    validateCondition(condition, info, existing)
    for (let row = condition.top; row <= condition.bottom; row++) for (let col = condition.left; col <= condition.right; col++) {
      if (!numbers.has(reference({ sheet, row, col }))) return
    }
    existing.push(condition)
  }
  return info
}

// Lack of a verifiable style relationship or an unfamiliar rule disables
// this operation only. Existing workbooks retain their normal editing path.
export async function readConditions(pkg: PackageData): Promise<ReadonlyMap<string, ConditionSheet>> {
  const result = new Map<string, ConditionSheet>()
  if (!pkg.zip.file(stylesPath) || pkg.names.some(path => /^xl\/(?:pivot|tables\/|queryTables\/|slicers?\/|metadata\.xml)/i.test(path))) return result
  try {
    const rels = await pkg.xml("xl/_rels/workbook.xml.rels")
    const refs = all(rels, REL, "Relationship").filter(r => r.getAttribute("Type") === RID + "/styles")
    if (refs.length !== 1 || !["styles.xml", "/" + stylesPath].includes(refs[0].getAttribute("Target") ?? "")) return result
    const types = await pkg.xml("[Content_Types].xml")
    if (!all(types, "*", "Override").some(n => n.getAttribute("PartName") === "/" + stylesPath &&
      n.getAttribute("ContentType") === "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml")) return result
    const styles = (await pkg.xml(stylesPath)).documentElement
    if (styles.localName !== "styleSheet" || styles.namespaceURI !== XL) return result
    const formats = numericFormats(styles)
    const dxfs = records(styles, "dxfs", "dxf")
    if (!formats.size || dxfs.length > 4096 - CONDITION_LIMITS.count) return result
    const dangling = (node: Element) => node.hasAttribute("dxfId") &&
      (!/^\d+$/.test(node.getAttribute("dxfId")!) || Number(node.getAttribute("dxfId")) >= dxfs.length)
    // Appending a dxf must never make an unresolved index in another
    // sheet or a foreign table style suddenly point to our colors.
    if (all(styles, "*", "tableStyleElement").some(dangling)) return result
    for (const { path, element } of await orderedParts(pkg, main)) {
      const doc = await pkg.xml(path)
      if (["cfRule", "colorFilter", "sortCondition"].some(key => all(doc, "*", key).some(dangling))) return new Map()
      const sheet = element.getAttribute("name")
      if (!sheet || (element.getAttribute("state") ?? "visible") !== "visible") continue
      try {
        const info = readSheet(doc, sheet, formats, dxfs)
        if (info) result.set(sheet, info)
      } catch { /* Leave foreign or ambiguous formats alone. */ }
    }
    return result
  } catch { return new Map() }
}

function addDifferential(pkg: PackageData, root: Element, color: CellCondition["color"]) {
  let list = first(root, XL, "dxfs")
  if (!list) {
    const next = Array.from(root.children).find(n => ["tableStyles", "colors", "extLst"].includes(n.localName))
    list = root.insertBefore(node(root, "dxfs"), next ?? null)
  }
  const value = differential(list, color)
  const prior = Array.from(list.children).findIndex(entry => entry.isEqualNode(value))
  if (prior >= 0) return prior
  const id = list.children.length
  list.appendChild(value)
  list.setAttribute("count", String(id + 1))
  pkg.changed.add(stylesPath)
  return id
}

export async function writeConditions(pkg: PackageData, formats: ReadonlyMap<string, ConditionSheet>,
  blocks: readonly TextBlock[], values: Changes, formulas: ReadonlySet<number>, rules: readonly CellCondition[]) {
  const paths = new Map((await orderedParts(pkg, main)).map(item => [item.element.getAttribute("name"), item.path]))
  const sheets = indexSheets(blocks)
  const styles = (await pkg.xml(stylesPath)).documentElement
  const expected = new Map<string, CellCondition[]>()
  for (const rule of rules) {
    const sheet = sheets.get(rule.sheet)
    const info = formats.get(rule.sheet)
    const path = paths.get(rule.sheet)
    requireValue(sheet && info && path, "protected")
    const previous = expected.get(rule.sheet) ?? [...info.existing]
    try {
      validateCondition(rule, info, previous)
      conditionRows(rule, info, sheet, blocks, values, formulas)
    } catch { requireValue(false, "protected") }
    const root = (await pkg.xml(path)).documentElement
    const next = Array.from(root.children).find(el => afterRule.has(el.localName))
    const id = rule.op === "colorScale" ? -1 : addDifferential(pkg, styles, rule.color)
    root.insertBefore(formatting(root, rule, previous.length + 1, id), next ?? null)
    pkg.changed.add(path)
    previous.push(rule)
    expected.set(rule.sheet, previous)
  }
  return expected
}

export function verifyConditions(formats: ReadonlyMap<string, ConditionSheet>, expected: ReadonlyMap<string, CellCondition[]>) {
  for (const [name, checks] of expected) {
    const actual = formats.get(name)?.existing
    requireValue(actual && actual.length === checks.length && checks.every((rule, i) => {
      const saved = actual[i]
      return conditionRange(rule) === conditionRange(saved) && rule.op === saved.op && rule.color === saved.color &&
        rule.low === saved.low && rule.high === saved.high
    }), "verify")
  }
}
