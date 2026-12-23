import { chartBook, type ChartBook } from "./slide-chart-book"
import { simpleNumber } from "./formula"
import { chartLabel, chartNameKey, validPie } from "./slide-plot-data"
import { requireValue, type SlidePlotKind, type SlidePlotOrientation } from "./model"
import { columnName } from "./structured-text"
import type { slideRestrictions } from "./slide-frame"
import { all, attribute, DRAW, REL, RID, setRuns, type PackageData } from "./xml-package"

const CHART = "http://schemas.openxmlformats.org/drawingml/2006/chart"
const mainType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

function children(parent: Element, local: string) {
  return Array.from(parent.children).filter(el => el.namespaceURI === CHART && el.localName === local)
}

function child(parent: Element, local: string) {
  const nodes = children(parent, local)
  requireValue(nodes.length === 1, "unsupported")
  return nodes[0]
}

// The same category is cached separately in each series. Resolve every
// reference, validate its shape and compare every point with the backing
// cell before offering even a single edit.
function bindSeries(plot: Element, book: ChartBook) {
  const targets = new Map<string, Element[]>()
  const series = children(plot, "ser")
  const sheet = book.name
  const quoted = "'" + sheet.replaceAll("'", "''") + "'"
  function points(root: Element, col: number, header: boolean, numeric: boolean) {
    const multi = !numeric && !header && children(root, "multiLvlStrRef").length === 1
    const prefix = numeric ? "num" : multi ? "multiLvlStr" : "str"
    const source = child(root, prefix + "Ref")
    const range = child(source, "f").textContent
    const letter = columnName(col)
    const ref = "$" + letter + "$"
    const suffix = header ? ref + 1 : ref + 2 + ":" + ref + book.rows
    requireValue(root.children.length === 1 && (range === sheet + "!" + suffix || range === quoted + "!" + suffix), "chartRange")
    const cache = child(source, prefix + "Cache")
    const entries = children(multi ? child(cache, "lvl") : cache, "pt")
    const count = header ? 1 : book.rows - 1
    requireValue(child(cache, "ptCount").getAttribute("val") === String(count) && entries.length === count, "verify")
    const seen = new Set<string>()
    for (const point of entries) {
      const raw = point.getAttribute("idx") ?? ""
      const row = Number(raw)
      requireValue(Number.isSafeInteger(row) && row >= 0 && row < count && raw === String(row) && !seen.has(raw), "verify")
      seen.add(raw)
      const part = child(point, "v")
      const address = letter + (header ? 1 : row + 2)
      const value = book.cells.get(address)?.block.text
      const text = part.textContent || ""
      requireValue(value !== undefined && !part.children.length && (numeric
        ? simpleNumber(text) && Number(text) === Number(value) : text === value), "verify")
      if (!numeric) chartLabel(value)
      targets.set(address, [...(targets.get(address) ?? []), part])
    }
  }
  requireValue(series.length === book.width - 1 && all(plot.ownerDocument, CHART, "ser").length === series.length
    && all(plot.ownerDocument, CHART, "f").length === 3 * series.length, "chartRange")
  for (const [i, ser] of series.entries()) {
    requireValue(child(ser, "order").getAttribute("val") === String(i), "chartRange")
    points(child(ser, "tx"), i + 2, true, false)
    points(child(ser, "cat"), 1, false, false)
    points(child(ser, "val"), i + 2, false, true)
  }
  requireValue(targets.size === book.width * book.rows - 1, "chartRange")
  return targets
}

async function related(pkg: PackageData, source: string, el: Element, kind: "chart" | "package") {
  const [folder, subdir, name] = source.split("/")
  const id = attribute(el, RID, "id")
  const rels = await pkg.xml([folder, subdir, "_rels", name + ".rels"].join("/"))
  const matches = all(rels, REL, "Relationship").filter(link => link.getAttribute("Id") === id)
  const link = matches[0]
  requireValue(id && matches.length === 1 && link.getAttribute("Type") === RID + "/" + kind
    && (!link.hasAttribute("TargetMode") || link.getAttribute("TargetMode") === "Internal"), "unsafe")
  const target = link.getAttribute("Target") || ""
  requireValue(target.startsWith("/ppt/") || target.startsWith("../"), "unsafe")
  const path = target.startsWith("/") ? target.slice(1) : "ppt/" + target.slice(3)
  requireValue(kind === "chart" ? /^ppt\/charts\/chart[1-9][0-9]*\.xml$/.test(path)
    : pkg.chartBooks.includes(path), "unsafe")
  return path
}

function plotKind(plot: Element, book: ChartBook): SlidePlotKind {
  const grouping = children(plot, "grouping")
  if (plot.localName === "pieChart") {
    requireValue(!grouping.length && book.width === 2 && children(plot, "ser").length === 1, "unsupported")
    return "pie"
  }
  requireValue(grouping.length <= 1 && grouping.every(node =>
    ["standard", "clustered"].includes(node.getAttribute("val") ?? "")), "unsupported")
  if (plot.localName === "lineChart") return "line"
  requireValue(plot.localName === "barChart", "unsupported")
  const direction = child(plot, "barDir").getAttribute("val")
  requireValue(direction === "bar" || direction === "col", "unsupported")
  return direction === "bar" ? "bar" : "column"
}

function plotOrientation(type: SlidePlotKind, plot: Element, area: Element): SlidePlotOrientation | undefined {
  if (type === "pie") {
    const angles = children(plot, "firstSliceAng")
    const angle = angles.length ? Number(angles[0].getAttribute("val")) : 0
    requireValue(angles.length <= 1 && Number.isInteger(angle) && angle >= 0 && angle <= 360, "unsupported")
    return { firstSliceAngle: angle }
  }
  if (type === "bar") {
    const reversed = (axis: string) => children(area, axis).some(node =>
      children(node, "scaling").some(scale => children(scale, "orientation").some(el => el.getAttribute("val") === "maxMin")))
    return { reverseCategories: reversed("catAx"), reverseValues: reversed("valAx") }
  }
}

function register(add: PackageData["add"] | undefined, path: string, doc: XMLDocument, index: number, ordinal: number, book: ChartBook) {
  requireValue(doc.documentElement.namespaceURI === CHART && doc.documentElement.localName === "chartSpace")
  const chart = child(doc.documentElement, "chart")
  const area = child(chart, "plotArea")
  const plots = Array.from(area.children).filter(el => el.namespaceURI === CHART && el.localName.endsWith("Chart"))
  requireValue(plots.length === 1, "unsupported")
  const plot = plots[0]
  const type = plotKind(plot, book)
  const identity = { id: path, type, ordinal, orientation: plotOrientation(type, plot, area) }
  requireValue(!all(doc, CHART, "pivotSource").length && !all(doc, CHART, "protection").length
    && !all(doc, CHART, "dLbl").some(el => children(el, "tx").length), "protected")
  const caches = bindSeries(plot, book)
  const prefix = (index + 1) + " · G" + ordinal
  const title = children(chart, "title")
  let titleChanged = false
  if (title.length) {
    const runs = all(title[0], DRAW, "t")
    requireValue(title.length === 1 && all(title[0], DRAW, "p").length === 1 &&
      !all(title[0], DRAW, "br").length && !all(title[0], DRAW, "fld").length && runs.length, "unsupported")
    const text = runs.map(run => run.textContent).join("")
    chartLabel(text)
    add?.(path, { kind: "slide", location: prefix, text, plot: { ...identity, ref: "title" } }, value => {
      chartLabel(value)
      setRuns(runs, value)
      titleChanged = true
    })
  }
  const headers = new Map<string, string>()
  const pieValues = type === "pie" ? [] as number[] : undefined
  let dirty = false
  function validateHeaders() {
    requireValue(new Set([...headers.values()].map(chartNameKey)).size === headers.size, "chartHeader")
  }
  const corner = book.cells.get("A1")?.block.text
  if (corner !== undefined) {
    if (corner) chartLabel(corner)
    headers.set("A1", corner)
    add?.(path, {
      kind: "slide", location: prefix + " · A1", text: corner,
      plot: { ...identity, ref: "A1", row: 1, col: 1, numeric: false },
    }, next => {
      if (corner || next) chartLabel(next)
      headers.set("A1", next)
      book.change("A1", next)
      dirty = true
    })
  }
  for (let row = 1; row <= book.rows; row++) {
    for (let col = row === 1 ? 2 : 1; col <= book.width; col++) {
      const ref = columnName(col) + row
      const target = book.cells.get(ref)
      const points = caches.get(ref)
      requireValue(target && points?.length === (col === 1 ? book.width - 1 : 1), "verify")
      const text = target.block.text
      if (row === 1) headers.set(ref, text)
      const numeric = row > 1 && col > 1
      if (numeric && pieValues) pieValues[row - 2] = Number(text)
      add?.(path, {
        kind: "slide", location: prefix + " · " + ref, text, plot: { ...identity, ref, row, col, numeric },
      }, value => {
        if (numeric) requireValue(simpleNumber(value), "chartValues")
        else chartLabel(value)
        if (numeric && pieValues) pieValues[row - 2] = Number(value)
        if (row === 1) headers.set(ref, value)
        book.change(ref, value)
        for (const point of points) point.textContent = value
        dirty = true
      })
    }
  }
  validateHeaders()
  return async () => {
    // Check the final series as a unit. An untouched zero-total or negative
    // source can survive edits elsewhere and can be repaired in one paste.
    if (pieValues && (titleChanged || dirty)) requireValue(validPie(pieValues), "chartPie")
    if (!dirty) return
    validateHeaders()
    return book.build()
  }
}

// A workbook must have exactly one owner chart and that chart exactly
// one visible slide. Reject detached packages, linked workbooks and
// ambiguous relationships. There is no general OLE or nested ZIP opener.
export async function presentationCharts(pkg: PackageData) {
  const updates = new Map<string, () => Promise<ArrayBuffer | undefined>>()
  const seen = new Set<string>()
  const budget = { remaining: 8 * 1024 * 1024 }
  if (pkg.chartBooks.length) {
    requireValue(pkg.chartBooks.length <= 12, "limit")
    const types = await pkg.xml("[Content_Types].xml")
    const defaults = all(types, "*", "Default").filter(el => el.getAttribute("Extension")?.toLowerCase() === "xlsx")
    for (const file of pkg.chartBooks) {
      const custom = all(types, "*", "Override").filter(el => el.getAttribute("PartName") === "/" + file)
      const declared = custom.length ? custom : defaults
      requireValue(declared.length === 1 && declared[0].getAttribute("ContentType") === mainType, "unsafe")
    }
    let packages = 0
    for (const path of pkg.names.filter(name => name.endsWith(".rels"))) {
      for (const link of all(await pkg.xml(path), REL, "Relationship")) {
        const type = link.getAttribute("Type")
        if (type === RID + "/package") {
          requireValue(/^ppt\/charts\/_rels\/chart[1-9][0-9]*\.xml\.rels$/.test(path), "unsafe")
          packages++
        } else requireValue(!/(?:^|\/)embeddings\//i.test(link.getAttribute("Target") ?? ""), "unsafe")
      }
    }
    requireValue(packages === pkg.chartBooks.length, "unsafe")
  }
  return {
    async bind(slide: XMLDocument, source: string, index: number, restriction: ReturnType<typeof slideRestrictions>) {
      if (!pkg.chartBooks.length) return
      for (const [n, node] of all(slide, CHART, "chart").entries()) {
        const path = await related(pkg, source, node, "chart")
        requireValue(!seen.has(path), "unsafe")
        seen.add(path)
        const doc = await pkg.xml(path)
        const root = doc.documentElement
        const embedded = child(root, "externalData")
        requireValue(children(embedded, "autoUpdate").every(el => /^(0|false)$/.test(el.getAttribute("val") ?? "")), "unsafe")
        const file = await related(pkg, path, embedded, "package")
        const part = pkg.zip.file(file)
        requireValue(!updates.has(file) && part, "unsafe")
        const book = await chartBook(await part.async("arraybuffer"), budget)
        // Keep validating the chart and backing workbook, including when
        // their owning frame or group must not expose editable data.
        const blocked = restriction(node)
        if (blocked) pkg.skip()
        updates.set(file, register(blocked ? undefined : pkg.add, path, doc, index, n + 1, book))
      }
    },
    finish() {
      requireValue(updates.size === pkg.chartBooks.length, "unsafe")
      return async () => {
        for (const [file, update] of updates) {
          const data = await update()
          if (data) pkg.zip.file(file, data, { createFolders: false, compression: "DEFLATE" })
        }
      }
    },
  }
}
