import { requireValue, type WordTable } from "./model"
import { all, attribute, first, WORD, type PackageData } from "./xml-package"

const main = "word/document.xml"
const palette = {
  navy: { header: "1F3A60", ink: "FFFFFF", band: "EEF4FC", border: "C6D4E7" },
  forest: { header: "15564D", ink: "FFFFFF", band: "EBF6F2", border: "C2DCD4" },
  paper: { header: "E8E9EC", ink: "15171B", band: "FFFFFF", border: "B9BDC4" },
}

// A direct w:p can look ordinary and still be inside a field result or
// a range spanning multiple paragraphs. A structural edit cannot safely
// be made there. Track ranges in document order, even on skipped nodes.
export function tableBoundaries(doc: XMLDocument) {
  const eligible = new WeakSet<Element>()
  const ranges = new Set<string>()
  const body = first(doc, WORD, "body")
  if (body?.parentElement !== doc.documentElement) return eligible
  let fields = 0
  const visit = (node: Element) => {
    if (node.localName === "fldChar") {
      const key = attribute(node, WORD, "fldCharType")
      if (key === "begin") fields++
      else if (key === "end" && fields) fields--
      return
    }
    const match = /^(bookmark|perm|commentRange|moveFromRange|moveToRange|customXml\w+Range)(Start|End)$/.exec(node.localName)
    if (match) {
      const key = match[1] + ":" + attribute(node, WORD, "id")
      if (match[2] === "Start") ranges.add(key)
      else ranges.delete(key)
    }
  }
  for (const item of Array.from(body.children)) {
    if (item.namespaceURI === WORD) visit(item)
    for (const node of all(item, WORD, "*")) visit(node)
    if (item.namespaceURI === WORD && (item.localName === "p" || item.localName === "tbl") && !fields && !ranges.size) eligible.add(item)
  }
  return eligible
}

function add(parent: Element, key: string, fields: Record<string, number | string> = {}) {
  const prefix = (parent.prefix || "w") + ":"
  const node = parent.ownerDocument.createElementNS(WORD, prefix + key)
  for (const [name, v] of Object.entries(fields)) node.setAttributeNS(WORD, prefix + name, String(v))
  parent.appendChild(node)
  return node
}

function colors(table: WordTable, row: number) {
  const paint = palette[table.theme]
  const header = table.header && row === 0
  return { header, color: header ? paint.ink : "202A38",
    fill: header ? paint.header : (row + Number(table.header)) % 2 === 0 ? "FFFFFF" : paint.band }
}

function createTable(p: Element, spec: WordTable) {
  const table = p.ownerDocument.createElementNS(WORD, (p.prefix || "w") + ":tbl")
  const props = add(table, "tblPr")
  add(props, "tblW", { w: 5000, type: "pct" })
  const borders = add(props, "tblBorders")
  for (const edge of ["top", "left", "bottom", "right", "insideH", "insideV"]) {
    add(borders, edge, { val: "single", sz: 4, color: palette[spec.theme].border })
  }
  add(props, "tblLayout", { type: "fixed" })
  const margins = add(props, "tblCellMar")
  for (const edge of ["top", "left", "bottom", "right"]) {
    add(margins, edge, { w: edge === "left" || edge === "right" ? 100 : 80, type: "dxa" })
  }
  const grid = add(table, "tblGrid")
  const width = spec.align.length
  function share(total: number, i: number) {
    return Math.round(total * (i + 1) / width) - Math.round(total * i / width)
  }
  for (let i = 0; i < width; i++) add(grid, "gridCol", { w: share(9000, i) })
  for (const [r, row] of spec.rows.entries()) {
    const tr = add(table, "tr")
    const { header, color, fill } = colors(spec, r)
    if (header) add(add(tr, "trPr"), "tblHeader")
    for (const [c, value] of row.entries()) {
      const cell = add(tr, "tc")
      const format = add(cell, "tcPr")
      add(format, "tcW", { type: "pct", w: share(5000, c) })
      add(format, "shd", { val: "clear", fill })
      add(format, "vAlign", { val: "center" })
      const text = add(cell, "p")
      const paragraph = add(text, "pPr")
      add(paragraph, "spacing", { before: 0, after: 0, line: 264, lineRule: "auto" })
      add(paragraph, "jc", { val: spec.align[c] })
      const run = add(text, "r")
      const runProps = add(run, "rPr")
      if (header) add(runProps, "b")
      add(runProps, "color", { val: color })
      add(runProps, "sz", { val: 21 })
      const t = add(run, "t")
      if (/^\s|\s$/.test(value)) t.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve")
      t.textContent = value
    }
  }
  return table
}

type Placement = { after: number; number: number; separator: boolean; spec: WordTable }

// Insert before splitting paragraphs. The splitter inserts its new lines
// directly after the anchor, so the table follows its entire edited text.
export async function insertWordTables(pkg: PackageData, tables: ReadonlyMap<number, WordTable>,
  splits?: ReadonlyMap<number, readonly unknown[]>) {
  const doc = await pkg.xml(main)
  const original = all(doc, WORD, "tbl")
  const placements: Placement[] = []
  let shift = 0
  for (const [index, target] of pkg.targets.entries()) {
    shift += (splits?.get(index)?.length ?? 1) - 1
    const spec = tables.get(index)
    if (!spec) continue
    const p = target.paragraph
    requireValue(p && target.block.tableAnchor, "protected")
    const next = p.nextElementSibling
    // Adjacent w:tbl elements can be combined by a word processor.
    const separator = next?.localName !== "p" || next.namespaceURI !== WORD
    const preceding = original.filter(el => el.compareDocumentPosition(p) & 4).length
    placements.push({ after: Number(target.block.location) + shift, number: preceding + placements.length + 1, separator, spec })
    const element = createTable(p, spec)
    p.after(element)
    if (separator) element.after(doc.createElementNS(WORD, (p.prefix || "w") + ":p"))
    shift += spec.rows.length * spec.align.length + Number(separator)
  }
  requireValue(placements.length === tables.size, "verify")
  pkg.changed.add(main)
  return placements
}

function confirmCells(element: Element, spec: WordTable) {
  const rows = all(element, WORD, "tr")
  requireValue(rows.length === spec.rows.length && all(element, WORD, "gridCol").length === spec.align.length, "verify")
  for (const [y, row] of rows.entries()) {
    const cells = all(row, WORD, "tc")
    const { header, color, fill } = colors(spec, y)
    requireValue(cells.length === spec.align.length && Boolean(first(row, WORD, "tblHeader")) === header, "verify")
    for (const [x, cell] of cells.entries()) {
      const shading = first(cell, WORD, "shd"), ink = first(cell, WORD, "color"), side = first(cell, WORD, "jc")
      requireValue(shading && attribute(shading, WORD, "fill") === fill && ink && attribute(ink, WORD, "val") === color &&
        Boolean(first(cell, WORD, "b")) === header && side && attribute(side, WORD, "val") === spec.align[x], "verify")
    }
  }
}


// Verify each new table at its physical position, then project the rest of
// the reopened targets back to the old numbering for the existing verifier.
// Header and footer numbering is independent of document.xml.
export async function verifyWordTables(pkg: PackageData, plan: Placement[]) {
  const doc = await pkg.xml(main)
  const paragraphs = all(doc, WORD, "p")
  const tables = all(doc, WORD, "tbl")
  for (const { after, number, separator, spec } of plan) {
    const table = tables[number - 1]
    requireValue(table && paragraphs[after - 1]?.nextElementSibling === table && table.parentElement?.localName === "body", "verify")
    if (separator) {
      const gap = table.nextElementSibling
      requireValue(gap?.namespaceURI === WORD && gap.localName === "p" && !gap.childNodes.length, "verify")
    }
    confirmCells(table, spec)
  }

  const original: PackageData["targets"] = []
  let inserted = 0, shift = 0, offset = 0
  for (const target of pkg.targets) {
    const { block } = target
    if (block.kind !== "paragraph") {
      original.push(target)
      continue
    }
    const location = Number(block.location)
    const table = plan[inserted]
    if (table && location > table.after) {
      const width = table.spec.align.length, row = Math.floor(offset / width), col = offset % width
      requireValue(location === table.after + offset + 1 && block.cell?.sheet === "T" + table.number &&
        block.cell.row === row + 1 && block.cell.col === col + 1 && !block.protectedText &&
        block.text === table.spec.rows[row][col], "verify")
      if (++offset === width * table.spec.rows.length) {
        inserted++
        shift += offset + Number(table.separator)
        offset = 0
      }
      continue
    }
    const cell = block.cell && { ...block.cell, sheet: "T" + (Number(block.cell.sheet.slice(1)) - inserted) }
    original.push({ ...target, block: { ...block, cell, location: String(location - shift) } })
  }
  requireValue(inserted === plan.length, "verify")
  return original
}
