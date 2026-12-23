import { simpleNumber } from "./formula"
import { MAX_BLOCKS, requireValue, type Changes, type TextBlock } from "./model"
import type { Sheet } from "./sheet"
import { BOOK } from "./workbook-tabs"
import { all, attribute, first, orderedParts, REL, RID, XL, type PackageData } from "./xml-package"

const CHART = "http://schemas.openxmlformats.org/drawingml/2006/chart"
const XDR = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"

type SheetInfo = { name: string; formulas: boolean }
const sheetKey = (name: string) => name.normalize("NFC").toUpperCase()

async function related(pkg: PackageData, source: string, kind: "chart" | "drawing", links: Element[]) {
  if (!links.length) return []
  const [folder, subdir, name] = source.split("/")
  const rels = await pkg.xml([folder, subdir, "_rels", name + ".rels"].join("/"))
  const byId = new Map<string, Element>()
  for (const item of all(rels, REL, "Relationship")) {
    const id = item.getAttribute("Id")
    requireValue(id && !byId.has(id), "unsafe")
    byId.set(id, item)
  }
  return links.map(link => {
    const rel = byId.get(attribute(link, RID, "id"))
    requireValue(rel && rel.getAttribute("Type") === RID + "/" + kind &&
      (!rel.hasAttribute("TargetMode") || rel.getAttribute("TargetMode") === "Internal"), "unsafe")
    const target = rel.getAttribute("Target") || ""
    const path = target.startsWith("/xl/") ? target.slice(1) : target.startsWith("../") ? "xl/" + target.slice(3) : ""
    requireValue(kind === "chart" ? /^xl\/charts\/[^/\\]+\.xml$/.test(path) : /^xl\/drawings\/[^/\\]+\.xml$/.test(path), "unsafe")
    return { path, link }
  })
}

function hiddenFrame(link: Element) {
  for (let node = link.parentElement; node; node = node.parentElement) {
    if (node.namespaceURI !== XDR || !["graphicFrame", "grpSp"].includes(node.localName)) continue
    const props = first(node, XDR, "cNvPr")
    if (!props || /^(?:true|1)$/i.test(props.getAttribute("hidden") ?? "")) return true
  }
  return false
}

// Only follow a worksheet's actual relationships. Detached parts, thumbnails
// and similarly named objects in the archive are not editing targets.
export async function linkedChartParts(pkg: PackageData) {
  const drawings = new Map<string, boolean>(), charts = new Map<string, boolean>()
  const sourceSheets = new Map<string, SheetInfo>()
  for (const { element, path } of await orderedParts(pkg, BOOK)) {
    const sheet = await pkg.xml(path)
    const name = element.getAttribute("name")
    requireValue(name && !sourceSheets.has(sheetKey(name)), "chartRange")
    sourceSheets.set(sheetKey(name), { name, formulas: Boolean(first(sheet, XL, "f")) })
    const locked = (element.getAttribute("state") || "visible") !== "visible" || Boolean(first(sheet, XL, "sheetProtection"))
    for (const entry of await related(pkg, path, "drawing", all(sheet, XL, "drawing")))
      drawings.set(entry.path, locked || drawings.has(entry.path))
  }
  for (const [path, locked] of drawings) {
    const drawing = await pkg.xml(path)
    for (const entry of await related(pkg, path, "chart", all(drawing, CHART, "chart")))
      charts.set(entry.path, locked || charts.has(entry.path) || hiddenFrame(entry.link))
  }
  return { charts, sourceSheets }
}

type Context = {
  blocks: readonly TextBlock[]
  changes: Changes
  conversions: ReadonlySet<number>
  sheets: ReadonlyMap<string, Sheet>
  sourceSheets: ReadonlyMap<string, SheetInfo>
}

const column = (name: string) => [...name].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0)
const direct = /^(?:'((?:[^']|''){1,31})'|([\p{L}\p{N}_.]{1,31}))!\$([A-Z]{1,3})\$([1-9]\d{0,6})(?::\$([A-Z]{1,3})\$([1-9]\d{0,6}))?$/u
const children = (el: Element, tag: string) => Array.from(el.children).filter(n => n.namespaceURI === CHART && n.localName === tag)

// null: cache may be stale and cannot be rebuilt from visible literals.
// undefined: no source cell changed. Never guess a sheet by position.
function vector(ctx: Context, formula: string, numeric: boolean, count: number) {
  const ref = direct.exec(formula)
  if (!ref) {
    requireValue(!/[\[\]]/.test(formula) && !/#REF!/i.test(formula), "chartRange")
    return null
  }
  const sheetName = ref[1]?.replaceAll("''", "'") ?? ref[2]
  const info = ctx.sourceSheets.get(sheetKey(sheetName))
  requireValue(info, "chartRange")
  const sheet = ctx.sheets.get(info.name)
  const row = Number(ref[4]), col = column(ref[3])
  const down = ref[6] ? Number(ref[6]) - row : 0, across = ref[5] ? column(ref[5]) - col : 0
  if (down < 0 || across < 0 || (down && across) || row + down > 1048576 || col + across > 16384 ||
      down + across + 1 !== count || count > MAX_BLOCKS) return null
  let affected = false, usable = true
  const pairs: Array<{ original: string; next: string }> = []
  for (let i = 0; i < count; i++) {
    const id = sheet?.byRow.get(row + (down ? i : 0))?.get(col + (across ? i : 0))
    if (id === undefined) {
      // Hidden, merged, protected, skipped or blank. A missing cell could
      // also contain an indirect formula dependency on another worksheet.
      if (info.formulas) return null
      usable = false
      continue
    }
    const cell = ctx.blocks[id]
    if (cell.kind === "formula" || cell.protectedText || ctx.conversions.has(id)) return null
    const next = ctx.changes.get(id) ?? cell.text
    if (next !== cell.text) affected = true
    if (numeric ? cell.kind !== "number" || !simpleNumber(cell.text) || !simpleNumber(next)
      : cell.kind !== "cell" || !cell.text.trim() || !next.trim() || next.length > 255) usable = false
    pairs.push({ original: cell.text, next })
  }
  return !affected ? undefined : usable ? pairs : null
}

// Work on existing reference caches only, never on literal series. No data
// ranges are inferred from the chart type, series order or adjacent columns.
export function refreshLinkedChart(doc: XMLDocument, raw: string, ctx: Context) {
  requireValue(doc.documentElement.namespaceURI === CHART && doc.documentElement.localName === "chartSpace", "unsupported")
  let dirty = false
  for (const formula of all(doc, CHART, "f")) {
    const ref = formula.parentElement
    if (!ref || ref.namespaceURI !== CHART || !["strRef", "numRef", "multiLvlStrRef"].includes(ref.localName)) continue
    const name = ref.localName.replace(/Ref$/, "Cache")
    const caches = children(ref, name)
    if (!caches.length) continue
    requireValue(caches.length === 1 && children(ref, "f").length === 1 && !formula.children.length, "chartRange")
    const cache = caches[0], numeric = name === "numCache"
    const points = children(cache, "pt")
    const values = vector(ctx, formula.textContent || "", numeric, points.length)
    if (values === undefined) continue
    const byIndex = new Map<number, Element>()
    const counts = children(cache, "ptCount")
    let valid = counts.length === 1 && counts[0].getAttribute("val") === String(points.length)
    for (const point of points) {
      const idx = point.getAttribute("idx"), i = Number(idx)
      const [item] = children(point, "v")
      const old = item?.textContent ?? ""
      const source = values?.[i]?.original
      if (String(i) !== idx || byIndex.has(i) || !item || item.children.length || point.children.length !== 1 ||
          source === undefined || (numeric ? !simpleNumber(old) || Number(old) !== Number(source) : old !== source)) valid = false
      byIndex.set(i, item)
    }
    if (!values || !valid) {
      // A cache is optional. Keep the live formula for the spreadsheet to
      // recalculate, but never remove extension data or private metadata.
      requireValue(!first(cache, CHART, "extLst") && all(cache, "*", "*").every(n =>
        n.namespaceURI === CHART && ["ptCount", "pt", "v", "formatCode", "lvl"].includes(n.localName)), "protected")
      cache.remove()
    } else values.forEach(({ original, next }, i) => {
      if (next !== original) byIndex.get(i)!.textContent = next
    })
    dirty = true
  }
  if (!dirty) return
  requireValue(!first(doc, CHART, "protection") && !first(doc, CHART, "pivotSource") &&
    !first(doc, CHART, "externalData"), "protected")
  const declaration = /^\s*<\?xml\s[^?]*\?>\s*/i.exec(raw)?.[0] ?? ""
  return declaration + new XMLSerializer().serializeToString(doc)
}
