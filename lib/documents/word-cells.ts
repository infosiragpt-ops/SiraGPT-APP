import type { CellAddress } from "./model"
import { all, attribute, first, WORD } from "./xml-package"

function children(node: Element, name: string) {
  return Array.from(node.children).filter(el => el.namespaceURI === WORD && el.localName === name)
}

// A continuation can still contain old text. Even when the table is too
// complex to index, don't present that text as a free-standing paragraph.
export function excludedWordCells(doc: XMLDocument) {
  const excluded = new Set<Element>()
  for (const name of ["tcPr", "trPr"]) {
    for (const props of all(doc, WORD, name)) {
      const owner = props.parentElement
      if (owner?.namespaceURI !== WORD || owner.localName !== (name === "tcPr" ? "tc" : "tr")) continue
      for (const flag of Array.from(props.children)) {
        if (flag.namespaceURI !== WORD) continue
        const value = attribute(flag, WORD, "val")
        if (flag.localName === "cellDel" || flag.localName === "del" ||
          (flag.localName === "hidden" && !/^(?:0|false|off)$/i.test(value)) ||
          (["hMerge", "vMerge"].includes(flag.localName) && value !== "restart")) excluded.add(owner)
      }
    }
  }
  return (paragraph: Element) => {
    if (!excluded.size) return false
    for (let node = paragraph.parentElement; node; node = node.parentElement) {
      if (excluded.has(node)) return true
    }
    return false
  }
}

// A merged grid needs explicit columns. Keep just the top-left addresses
// and check the entire vertical chain before publishing any address. The
// cost depends on stored cells, never on the area of a merged rectangle.
function tablePositions(table: Element, sheet: string) {
  const rows = children(table, "tr"), grids = children(table, "tblGrid")
  if (!rows.length || grids.length > 1 || rows.length !== all(table, WORD, "tr").length) return
  const width = grids.length ? children(grids[0], "gridCol").length : children(rows[0], "tc").length
  if (!width || width > 16384) return
  const entries = new Map<Element, CellAddress>()
  let prior = new Map<number, number>(), count = 0
  for (const [y, row] of rows.entries()) {
    const active = new Map<number, number>()
    let col = 1
    for (const cell of children(row, "tc")) {
      count++
      const props = children(cell, "tcPr")
      if (props.length > 1) return
      const spans = props.length ? children(props[0], "gridSpan") : []
      const merges = props.length ? children(props[0], "vMerge") : []
      if (spans.length > 1 || merges.length > 1 || (!grids.length && (spans.length || merges.length))) return
      const raw = spans.length ? attribute(spans[0], WORD, "val") : "1"
      if (!/^[1-9]\d{0,4}$/.test(raw) || col + Number(raw) > width + 1) return
      const span = Number(raw)
      const merge = merges.length ? merges[0].getAttributeNS(WORD, "val") ?? "continue" : undefined
      if (merge !== undefined) {
        if (merge !== "restart" && (merge !== "continue" || prior.get(col) !== span)) return
        active.set(col, span)
      }
      if (merge !== "continue" && Array.from(cell.children).every(el =>
        el.namespaceURI === WORD && ["p", "tcPr"].includes(el.localName))) {
        const paragraphs = children(cell, "p")
        if (paragraphs.length === 1) entries.set(paragraphs[0], { sheet, row: y + 1, col })
      }
      col += span
    }
    if (col !== width + 1) return
    prior = active
  }
  if (count === all(table, WORD, "tc").length) return entries
}

// Keep Word's physical paragraph number as the export anchor. Never infer
// coordinates from the number of paragraphs that happened to be editable.
export function wordCellPositions(doc: XMLDocument) {
  const positions = new Map<Element, CellAddress>()
  for (const [index, table] of all(doc, WORD, "tbl").entries()) {
    const parent = table.parentElement
    if (parent?.namespaceURI !== WORD || parent.localName !== "body") continue
    if (["tbl", "hMerge", "gridBefore", "gridAfter", "bidiVisual", "tblGridChange", "tcPrChange",
      "cellIns", "cellDel", "cellMerge", "trPrChange"].some(tag => first(table, WORD, tag))) continue
    if (all(table, WORD, "trPr").some(props => first(props, WORD, "ins") || first(props, WORD, "del"))) continue
    const entries = tablePositions(table, "T" + (index + 1))
    if (entries) for (const [paragraph, cell] of entries) positions.set(paragraph, cell)
  }
  return positions
}

// Many editors use a bare w:p for empty cells. Attach the new run only
// when saving an actual edit. Keep a single empty run's own formatting.
export function emptyWordCell(p: Element) {
  const runs = children(p, "r")
  if (runs.length > 1 || Array.from(p.children).some(el =>
    el.namespaceURI !== WORD || !["pPr", "r"].includes(el.localName))) return
  if (["pPrChange", "rPrChange", "del", "ins", "moveFrom", "moveTo", "vanish", "webHidden", "specVanish"].some(name => first(p, WORD, name))) return
  const create = (tag: string) => p.ownerDocument.createElementNS(WORD, p.prefix ? p.prefix + ":" + tag : tag)
  const run = runs[0] || create("r")
  if (Array.from(run.children).some(el => el.namespaceURI !== WORD || el.localName !== "rPr")) return
  const text = create("t")
  if (!runs.length) run.appendChild(text)
  return { text, insert: () => runs.length ? run.appendChild(text) : p.appendChild(run) }
}
