import { MAX_CELL_CHARS, requireValue, type SheetArea } from "./model"
import { sheetInputs, validateCellInput } from "./cell-input"
import { cellValue, simpleNumber } from "./formula"
import { parseFormula } from "./formula-grammar"
import { arrayMembers, coordinate } from "./workbook-calculation"
import { trackCalculations, type Calculation } from "./workbook-dependencies"
import { all, first, orderedParts, setRuns, XL, type PackageData } from "./xml-package"
import type { RowPlan } from "./sheet-rows"
import { extendRegion, sheetRegion, sortableStyles } from "./sheet-rows-xml"
import type { ConditionSheet } from "./workbook-condition"
import type { ListSheet } from "./workbook-list"
import { inspectLists } from "./workbook-list-xml"

const MAIN = "xl/workbook.xml"
const STRINGS = "xl/sharedStrings.xml"

// Merging only displays the top-left cell. Some producers leave values in
// covered positions. Neither the editor nor a chart may surface those values.
function coveredCells(doc: XMLDocument) {
  const covered = new Set<number>()
  let budget = 200_000
  for (const merge of all(doc, XL, "mergeCell")) {
    const refs = (merge.getAttribute("ref") || "").split(":")
    requireValue(refs.length === 1 || refs.length === 2)
    const a = coordinate(refs[0], requireValue), b = coordinate(refs[1] ?? refs[0], requireValue)
    requireValue(a.row <= b.row && a.col <= b.col)
    budget -= (b.row - a.row + 1) * (b.col - a.col + 1)
    requireValue(budget >= 0, "limit")
    for (let row = a.row; row <= b.row; row++) {
      for (let col = a.col; col <= b.col; col++) {
        if (row !== a.row || col !== a.col) covered.add((row - 1) * 16384 + col)
      }
    }
  }
  return covered
}

function textParts(root: Element) {
  // Do not include phonetic guides in displayed string values.
  return all(root, XL, "t").filter(t => ["si", "r", "is"].includes(t.parentElement?.localName || ""))
}
function newTag(root: Element, local: string) {
  return root.ownerDocument.createElementNS(XL, root.prefix ? root.prefix + ":" + local : local)
}

// Follow only unambiguous dependencies. A sheet can depend indirectly on
// another through its own visible calculations. Never evaluate an expression
// or guess the meaning of defined names, dynamic ranges or external books.
function calculationInputs(bySheet: Map<string, Element[]>, roots: Iterable<string>) {
  const direct = /^(?:'((?:[^']|''){1,31})'|([\p{L}\p{N}_.]{1,31}))!(\$?[A-Za-z]{1,3}\$?[1-9]\d{0,6})$/u
  const needed = new Set(roots)
  let budget = 4096
  // Set iteration visits new entries once, including for a cycle of sheets.
  for (const name of needed) {
    const formulas = bySheet.get(name)
    if (!formulas) return
    for (const formula of formulas) {
      if (formula.attributes.length || --budget < 0) return
      const value = formula.textContent ?? ""
      const link = direct.exec(value)
      if (link) needed.add(link[1]?.replaceAll("''", "'") ?? link[2])
      try { parseFormula(link?.[3] ?? value) } catch { return }
    }
  }
  return needed
}

export async function requestTabRecalculation(pkg: PackageData, book: XMLDocument) {
  // Adding a tab cannot affect references confined to the original sheets,
  // but can change SHEETS() or other expressions outside the known grammar.
  const sources = new Map<string, Element[]>()
  const parts = new Set(pkg.names)
  for (const { path, element } of await orderedParts(pkg, MAIN)) {
    if (parts.has(path)) sources.set(element.getAttribute("name")!, all(await pkg.xml(path), XL, "f"))
  }
  requestRecalculation(pkg, book, !calculationInputs(sources, sources.keys()))
}

export function requestRecalculation(pkg: PackageData, book: XMLDocument, retainedResults: boolean) {
  let calc = first(book, XL, "calcPr")
  if (!calc) {
    calc = newTag(book.documentElement, "calcPr")
    const after = Array.from(book.documentElement.children).find(c =>
      /^(oleSize|customWorkbookViews|pivotCaches|smartTagPr|smartTagTypes|webPublishing|fileRecoveryPr|webPublishObjects|extLst)$/.test(c.localName))
    book.documentElement.insertBefore(calc, after ?? null)
  }
  calc.setAttribute("fullCalcOnLoad", "1")
  calc.setAttribute("forceFullCalc", "1")
  if (retainedResults) calc.setAttribute("calcCompleted", "0")
  pkg.changed.add(MAIN)
}

export async function loadWorkbook(pkg: PackageData, areas?: Map<string, SheetArea>, plan?: RowPlan,
  conditions?: ReadonlyMap<string, ConditionSheet>, listSheets?: Map<string, ListSheet>) {
  const book = await pkg.xml(MAIN)
  // openpyxl emits an empty element even for a newly created workbook.
  // Require the element to be completely empty. Any flag, password hash,
  // unknown setting or second record preserves the read-only boundary.
  const protection = all(book, XL, "workbookProtection")
  requireValue(!protection.length || (protection.length === 1 &&
    protection[0].parentElement === book.documentElement &&
    !protection[0].attributes.length && !protection[0].childNodes.length), "protected")
  const strings = pkg.zip.file(STRINGS) ? await pkg.xml(STRINGS) : null
  const shared = strings ? all(strings, XL, "si") : []
  // A thousand cells may refer to the exact same rich string. Keep one
  // read-only view. Edits are always applied to a private inline copy.
  const textViews = new WeakMap<Element, { nodes: Element[]; parts: string[]; text: string } | null>()
  function richText(root: Element) {
    const cached = textViews.get(root)
    if (cached !== undefined) return cached
    const nodes = textParts(root)
    const parts = nodes.map(node => node.textContent ?? "")
    const view = !nodes.length || first(root, XL, "rPh") || first(root, XL, "phoneticPr")
      ? null : { nodes, parts, text: parts.join("") }
    textViews.set(root, view)
    return view
  }
  const allowLists = !pkg.names.some(path => /^xl\/(?:pivot|tables\/|queryTables\/|slicers?\/|metadata\.xml)/i.test(path))
  const sheetNames = new Set<string>()
  const calculations: Calculation[] = []
  let invalidate: ReturnType<typeof trackCalculations> | undefined
  let pending = false
  // A formula on another sheet could depend on an absolute row in this
  // selection. Only advertise sorting after checking the complete package.
  const sortStyles = new Map<string, readonly string[]>()
  let independent = !pkg.names.some(path => /^xl\/(?:charts|drawings|comments|tables|externalLinks|pivot|connections|queryTables|slicer|metadata|threadedComments)/i.test(path))

  function recalculate(sheet: string, cell?: { row: number; col: number }) {
    const first = !invalidate
    invalidate ??= trackCalculations(sheetNames, calculations, pkg.changed)
    const affected = invalidate(sheet, cell)
    if (first || (affected && !pending)) requestRecalculation(pkg, book, affected)
    pending ||= affected
  }

  for (const [ordinal, { path, element }] of (await orderedParts(pkg, MAIN)).entries()) {
    const doc = await pkg.xml(path)
    const formulas = all(doc, XL, "f")
    // Only exact, static display rules have no cell dependencies. Unknown
    // conditions still exclude the sheet from structural operations.
    const fixed = !!conditions?.get(element.getAttribute("name") ?? "")?.existing.length
    if (formulas.length || all(doc, XL, "formula").some(f => !fixed || f.parentElement?.localName !== "cfRule") ||
      first(doc, XL, "formula1") || first(doc, XL, "formula2")) independent = false
    const hidden = ["hidden", "veryHidden"].includes(element.getAttribute("state") || "")
    const locked = Boolean(first(doc, XL, "sheetProtection"))
    const name = element.getAttribute("name")
    requireValue(name && !sheetNames.has(name) && doc.documentElement.localName === "worksheet")
    sheetNames.add(name)
    const lists = inspectLists(doc, name, allowLists && !hidden && !locked)
    if (lists.info) listSheets?.set(name, lists.info)
    const covered = coveredCells(doc)
    const inputAt = sheetInputs(doc)
    const defaultHidden = /^(?:true|1)$/i.test(first(doc, XL, "sheetFormatPr")?.getAttribute("zeroHeight") || "")
    const hiddenColumns = new Uint8Array(16_385)
    for (const column of all(doc, XL, "col")) {
      if (!/^(?:true|1)$/i.test(column.getAttribute("hidden") || "") && Number(column.getAttribute("width") ?? 1) !== 0) continue
      const lo = Number(column.getAttribute("min")), hi = Number(column.getAttribute("max"))
      requireValue(Number.isInteger(lo) && Number.isInteger(hi) && lo >= 1 && lo <= hi && hi <= 16_384)
      hiddenColumns.fill(1, lo, hi + 1)
    }
    // Never change cell types inside an array, table, merged sheet or a
    // workbook with a precomputed calculation chain.
    const standalone = !pkg.zip.file("xl/calcChain.xml") && !first(doc, XL, "tableParts") &&
      !first(doc, XL, "mergeCells") && !formulas.some(f => f.attributes.length)
    const region = areas && standalone && !hidden && !locked && !defaultHidden &&
      (!element.hasAttribute("state") || element.getAttribute("state") === "visible")
      ? sheetRegion(doc, book, name, ordinal, fixed, lists.fixed) : undefined
    const extra = plan?.get(name)
    const start = pkg.targets.length
    if (extra) {
      requireValue(region, "protected")
      extendRegion(pkg, path, region, extra)
    }
    const seen = new Set<string>()
    const cells = all(doc, XL, "c")
    const arrays = arrayMembers(cells, formulas, requireValue)
    for (const cell of cells) {
      const ref = cell.getAttribute("r")
      requireValue(ref && !seen.has(ref))
      const { col: column, row } = coordinate(ref, requireValue)
      const parent = cell.parentElement
      requireValue(parent?.localName === "row" && parent.parentElement?.localName === "sheetData" &&
        Number(parent.getAttribute("r")) === row)
      const rowHidden = parent.hasAttribute("hidden") ? /^(?:1|true)$/i.test(parent.getAttribute("hidden") || "") : defaultHidden
      seen.add(ref)
      const location = name + " · " + ref
      const address = { sheet: name, row, col: column }
      const type = cell.getAttribute("t") || "n"
      const val = first(cell, XL, "v")
      const f = first(cell, XL, "f")
      const array = arrays?.has(cell)
      const restricted = hidden || locked || !!hiddenColumns[column] || rowHidden ||
        Number(parent.getAttribute("ht") ?? 1) === 0 || covered.has((row - 1) * 16384 + column)
      if (f || array) calculations.push({
        ...address, path, formula: f, value: val?.parentElement === cell ? val : null, restricted,
      })
      if (restricted) { pkg.skip(); continue }
      if (array || cell.hasAttribute("cm") || cell.hasAttribute("vm")) {
        pkg.skip()
        continue
      }
      if (f) {
        if (f.attributes.length || !f.textContent || pkg.zip.file("xl/calcChain.xml")) { pkg.skip(); continue }
        const text = "=" + f.textContent
        // Preserve unsupported formulas as-is. Only a limited grammar can be
        // authored, and array, table and shared formulas stay read-only.
        try { cellValue(text, true) } catch { pkg.skip(); continue }
        pkg.add(path, { kind: "formula", text, location, cell: address }, next => {
          const formula = cellValue(next, true)
          requireValue(typeof formula === "object", "formula")
          recalculate(name)
          f.textContent = formula.formula
          cell.removeAttribute("t")
        })
        continue
      }
      const rule = inputAt(ref, row)
      const blankInput = rule && !val?.textContent && (type === "n" || type === "inlineStr")
        && (!cell.children.length || (cell.children.length === 1 && val?.parentElement === cell))
      if (blankInput) {
        pkg.add(path, { kind: rule.type === "text" ? "cell" : "number", text: "", location, cell: address, inputRule: rule }, next => {
          validateCellInput(next, rule)
          recalculate(name, address)
          val?.remove()
          if (rule.type === "text") {
            const inline = newTag(cell, "is")
            const node = newTag(cell, "t")
            inline.appendChild(node)
            cell.appendChild(inline)
            cell.setAttribute("t", "inlineStr")
            setRuns([node], next)
          } else {
            const value = newTag(cell, "v")
            value.textContent = next
            cell.setAttribute("t", "n")
            cell.appendChild(value)
          }
        })
        continue
      }
      if ((type === "n" || type === "b") && val?.textContent) {
        const text = type === "b" ? (val.textContent === "1" ? "TRUE" : "FALSE") : val.textContent
        const inputRule = type === "n" && rule?.type !== "text" ? rule : undefined
        const formulaTarget = !rule && standalone && type === "n" && val.parentElement === cell &&
          cell.children.length === 1 && simpleNumber(text)
        pkg.add(path, { kind: type === "b" ? "boolean" : "number", text, location, cell: address, formulaTarget, inputRule }, (next, asFormula) => {
          if (asFormula) {
            requireValue(formulaTarget, "formulaRange")
            const parsed = cellValue(next, true)
            requireValue(typeof parsed === "object", "formula")
            const f = newTag(cell, "f")
            f.textContent = parsed.formula
            recalculate(name)
            val.replaceWith(f)
            cell.removeAttribute("t")
            return
          }
          if (inputRule) validateCellInput(next, inputRule)
          else requireValue(type === "b" ? /^(true|false)$/i.test(next) : simpleNumber(next), "invalidValue")
          recalculate(name, address)
          val.textContent = type === "b" ? (next.toLowerCase() === "true" ? "1" : "0") : next
        })
        continue
      }
      // A cleared, formatted cell can retain its style without any
      // contents. Count it as skipped as usual, but identify that subset
      // for review workbooks where a blank D cell means no proposal.
      if (type === "n" && !cell.children.length && !cell.textContent?.trim()) {
        pkg.skip("empty-cell")
        continue
      }
      let root: Element | null
      if (type === "inlineStr") root = first(cell, XL, "is")
      else if (type === "s" && val && /^\d+$/.test(val.textContent || "")) root = shared[Number(val.textContent)]
      else { pkg.skip(); continue }
      requireValue(root)
      const view = richText(root)
      if (!view) { pkg.skip(); continue }
      const { nodes, parts, text } = view
      const inputRule = rule?.type === "text" ? rule : undefined
      pkg.add(path, { kind: "cell", text, location, cell: address, inputRule,
        nativeRuns: parts.length > 1 ? parts : undefined }, (next, _formula, reviewed) => {
        requireValue(next.length <= MAX_CELL_CHARS, "limit")
        if (inputRule) validateCellInput(next, inputRule)
        recalculate(name, address)
        if (type === "s" && val && strings) {
          // Never edit the shared entry: unrelated cells may use its index.
          const local = newTag(cell, "is")
          for (const child of Array.from(root.childNodes)) local.appendChild(doc.importNode(child, true))
          val.replaceWith(local)
          cell.setAttribute("t", "inlineStr")
          // count is optional; dropping both avoids stale workbook totals.
          strings.documentElement.removeAttribute("count")
          strings.documentElement.removeAttribute("uniqueCount")
          pkg.changed.add(STRINGS)
          setRuns(textParts(local), next, reviewed)
        } else setRuns(nodes, next, reviewed)
      }, nodes)
    }
    for (let i = start; i < pkg.targets.length; i++) lists.protect(pkg.targets[i].block)
    // The original must be entirely editable. Even a single skipped cell
    // makes its physical row unsuitable as an anchor for more rows.
    if (region) {
      const height = region.area.height + (extra?.length ?? 0)
      if (pkg.targets.length - start === height * region.area.width && seen.size === height * region.area.width) {
        areas?.set(name, { ...region.area, height })
        const styles = independent && sortableStyles(region.cells, shared)
        if (styles) sortStyles.set(name, styles)
      }
    }
  }
  if (independent && areas) {
    for (const [sheet, styles] of sortStyles) areas.set(sheet, { ...areas.get(sheet)!, sortStyles: styles })
  }
  if (plan) for (const name of plan.keys()) recalculate(name)
  return sheetNames.size
}
