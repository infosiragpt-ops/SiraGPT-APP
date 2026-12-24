import { simpleNumber } from "./formula-grammar"
import { requireValue, type Changes, type TextBlock } from "./model"
import { indexSheets } from "./sheet"
import {
  LIST_LIMITS, listAddress, listFormula, listRows, overlapsList, withListChoice,
  type CellList, type ListRange, type ListSheet,
} from "./workbook-list"
import { all, first, orderedParts, XL, type PackageData } from "./xml-package"

const yes = (value?: string | null) => /^(1|true)$/i.test(value ?? "")
const no = (value?: string | null) => !value || /^(0|false)$/i.test(value)
const afterLists = new Set(["hyperlinks", "printOptions", "pageMargins", "pageSetup", "headerFooter",
  "rowBreaks", "colBreaks", "customProperties", "cellWatches", "ignoredErrors", "smartTags", "drawing", "legacyDrawing", "legacyDrawingHF", "picture"])
const beforeLists = new Set(["sheetPr", "dimension", "sheetViews", "sheetFormatPr", "cols", "sheetData",
  "sheetCalcPr", "autoFilter", "sortState", "phoneticPr", "conditionalFormatting"])

type Rect = ListRange & { right: number }
function rect(sheet: string, src: string): Rect | undefined {
  const match = /^\$?([A-Z]{1,3})\$?([1-9]\d{0,6})(?::\$?([A-Z]{1,3})\$?([1-9]\d{0,6}))?$/.exec(src)
  if (!match) return
  const column = (s: string) => [...s].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0)
  const col = column(match[1]), right = column(match[3] ?? match[1])
  const start = Number(match[2]), end = Number(match[4] ?? match[2])
  if (col <= right && right <= 16_384 && start <= end && end <= 1_048_576) return { sheet, col, right, start, end }
}

function staticList(el: Element, area: ListRange, one: string, two: string) {
  if (!yes(el.getAttribute("showErrorMessage")) || !no(el.getAttribute("showDropDown")) ||
    ![null, "stop"].includes(el.getAttribute("errorStyle")) || ![null, "between"].includes(el.getAttribute("operator")) ||
    (!no(el.getAttribute("allowBlank")) && !yes(el.getAttribute("allowBlank"))) ||
    area.end - area.start + 1 > LIST_LIMITS.rows || (two && two !== "0") || one.length > LIST_LIMITS.length) return
  const labels = one.slice(1, -1).split(",")
  try {
    if (listFormula(labels) === one) return { ...area, labels, allowBlank: yes(el.getAttribute("allowBlank")) }
  } catch { /* An expression or unfamiliar literal is not a safe menu. */ }
}

function inspectRule(el: Element, area: ListRange) {
  const children = Array.from(el.children)
  if (!children.length || children.length > 2 || children.some((n, i) =>
    n.namespaceURI !== XL || n.localName !== "formula" + (i + 1) || n.children.length)) return
  const type = el.getAttribute("type") ?? ""
  const one = children[0].textContent ?? "", two = children[1]?.textContent ?? ""
  if (type === "list") return staticList(el, area, one, two)
  if (["whole", "decimal", "textLength"].includes(type) && simpleNumber(one) &&
    (children.length === 1 || simpleNumber(two))) return true
}

// Keep unrelated constraints unmodified. If a list is dynamic, overlaps a
// rule or has an unrecognized form, only display its affected cells read-only.
// Range endpoints are bounded without expanding a whole Excel column.
export function inspectLists(doc: XMLDocument, sheet: string, packageAllowed: boolean) {
  const root = doc.documentElement
  const groups = all(doc, "*", "dataValidations")
  const entries = all(doc, "*", "dataValidation")
  const group = groups[0]
  let supported = entries.length <= 128 && (groups.length === 0 ? !entries.length :
    groups.length === 1 && group.namespaceURI === XL && group.parentElement === root &&
    group.children.length === entries.length &&
    (!group.hasAttribute("count") || group.getAttribute("count") === String(entries.length)))
  const occupied: ListRange[] = [], existing: CellList[] = [], guarded: Rect[] = []
  let ambiguous = false
  for (const el of entries) {
    const isList = el.getAttribute("type") === "list"
    const source = el.getAttribute("sqref") ?? first(el, "*", "sqref")?.textContent ?? ""
    if (isList && !ambiguous) {
      for (const part of source.trim().split(/\s+/)) {
        const bounds = rect(sheet, part)
        if (!bounds || guarded.length >= 512) { ambiguous = true; break }
        guarded.push(bounds)
      }
    }
    if (!supported) continue
    const bounds = rect(sheet, source)
    if (el.namespaceURI !== XL || el.parentElement !== group || !bounds || bounds.col !== bounds.right ||
      occupied.some(r => overlapsList(bounds, r))) { supported = false; continue }
    const result = inspectRule(el, bounds)
    if (!result) { supported = false; continue }
    occupied.push(bounds)
    if (result !== true) existing.push(result)
  }

  const rows = first(root, XL, "sheetData")
  const fixed = supported && existing.length > 0 && existing.length === entries.length &&
    existing.every(list => rows && list.end <= rows.children.length && list.col <= (rows.firstElementChild?.children.length ?? 0))
  const canAdd = supported && packageAllowed &&
    root.namespaceURI === XL && Array.from(root.children).every(n => n.namespaceURI === XL &&
      (beforeLists.has(n.localName) || n.localName === "dataValidations" || afterLists.has(n.localName))) &&
    !first(root, "*", "extLst") && !first(root, "*", "AlternateContent") && !first(root, XL, "filterColumn") &&
    no(first(root, XL, "sheetFormatPr")?.getAttribute("zeroHeight")) &&
    all(root, XL, "col").every(col => no(col.getAttribute("hidden")) && no(col.getAttribute("collapsed")) &&
      Number(col.getAttribute("width") ?? 1) > 0)
  const info: ListSheet | undefined = canAdd ? { occupied, existing } : undefined

  function protect(block: TextBlock) {
    if (!guarded.length && !ambiguous) return
    const { row, col } = block.cell!
    if (!ambiguous && !guarded.some(r => r.col <= col && col <= r.right && r.start <= row && row <= r.end)) return
    const rule = supported && existing.find(r => r.col === col && r.start <= row && row <= r.end)
    if (!rule || block.kind !== "cell" || block.protectedText || block.nativeRuns || block.inputRule ||
      !(rule.allowBlank && !block.text) && !rule.labels.includes(block.text)) {
      block.protectedText = true
      block.lockedList = true
      block.formulaTarget = false
      return
    }
    Object.assign(block, withListChoice(block, rule))
  }
  return { fixed, info, protect }
}

function node(parent: Element, name: string) {
  return parent.ownerDocument.createElementNS(XL, parent.prefix ? parent.prefix + ":" + name : name)
}

export async function writeLists(pkg: PackageData, profiles: ReadonlyMap<string, ListSheet>, values: Changes,
  lists: readonly CellList[]) {
  const paths = new Map((await orderedParts(pkg, "xl/workbook.xml")).map(item => [item.element.getAttribute("name"), item.path]))
  const blocks = pkg.targets.map(t => t.block)
  const sheets = indexSheets(blocks)
  const pending: CellList[] = []
  for (const list of lists) {
    const sheet = sheets.get(list.sheet)
    const profile = profiles.get(list.sheet)
    const path = paths.get(list.sheet)
    requireValue(sheet && profile && path, "protected")
    try { listRows(list, profile, pending, sheet, blocks, values) } catch { requireValue(false, "protected") }
    const root = (await pkg.xml(path)).documentElement
    let group = first(root, XL, "dataValidations")
    if (!group) {
      const next = Array.from(root.children).find(child => afterLists.has(child.localName))
      group = root.insertBefore(node(root, "dataValidations"), next ?? null)
    }
    const el = group.appendChild(node(group, "dataValidation"))
    for (const [key, value] of Object.entries({
      type: "list", sqref: listAddress(list), showErrorMessage: "1", errorStyle: "stop",
      // In SpreadsheetML a true showDropDown hides the arrow.
      showDropDown: "0", allowBlank: "0", showInputMessage: "0",
    })) el.setAttribute(key, value)
    el.appendChild(node(el, "formula1")).textContent = listFormula(list.labels)
    group.setAttribute("count", String(group.children.length))
    pkg.changed.add(path)
    pending.push(list)
  }
}

export function verifyLists(profiles: ReadonlyMap<string, ListSheet>, lists: readonly CellList[], blocks: readonly TextBlock[]) {
  const sheets = indexSheets(blocks)
  for (const list of lists) {
    const sheet = sheets.get(list.sheet)
    const saved = profiles.get(list.sheet)?.existing.find(r => listAddress(r) === listAddress(list))
    requireValue(sheet && saved && !saved.allowBlank && listFormula(saved.labels) === listFormula(list.labels), "verify")
    for (let row = list.start; row <= list.end; row++) {
      const index: number | undefined = sheet.byRow.get(row)?.get(list.col)
      const block: TextBlock | undefined = index === undefined ? undefined : blocks[index]
      requireValue(block?.choice?.kind === "menu" && !block.protectedText && saved.labels.includes(block.text), "verify")
    }
  }
}
