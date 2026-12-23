import type JSZip from "jszip"

// Keep the lightweight XLSX reader independent of the document editor.
// The two callers retain their own validation and error contracts.
type Check = (value: unknown) => asserts value
const XL = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"

export function coordinate(ref: string, requireValue: Check) {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(ref)
  requireValue(match)
  const col = Array.from(match[1]).reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0)
  const row = Number(match[2])
  requireValue(col <= 16384 && row <= 1048576)
  return { col, row }
}

// Only the anchor of an array formula has an <f>. The other cells in ref
// can look like ordinary numeric inputs but contain calculated results.
// Sweep only stored cells, in row order. A Fenwick tree tracks the active
// column intervals without materializing potentially worksheet-sized refs.
export function arrayMembers(cells: Element[], formulas: Element[], requireValue: Check, allReferences = false) {
  const edges: { row: number; left: number; right: number; delta: number }[] = []
  for (const f of formulas) {
    if (!allReferences && f.getAttribute("t") !== "array") continue
    const ref = f.getAttribute("ref")
    if (!ref) continue // A lone formula is already read-only at its anchor.
    requireValue(ref.length <= 25) // $XFD$1048576:$XFD$1048576
    const ends = ref.toUpperCase().split(":").map(s => s.replace(/^\$?([A-Z]+)\$?(\d+)$/, "$1$2"))
    // Never let a damaged ref designate unrelated inputs as cached values.
    requireValue(ends.length <= 2 && f.parentElement?.localName === "c" &&
      f.parentElement.getAttribute("r") === ends[0])
    const [a, b = a] = ends.map(ref => coordinate(ref, requireValue))
    requireValue(a.col <= b.col && a.row <= b.row)
    edges.push({ row: a.row, left: a.col, right: b.col, delta: 1 },
      { row: b.row + 1, left: a.col, right: b.col, delta: -1 })
  }
  if (!edges.length) return
  edges.sort((a, b) => a.row - b.row)
  const positions = cells.map(cell => ({ cell, ...coordinate(cell.getAttribute("r") || "", requireValue) }))
    .sort((a, b) => a.row - b.row)
  const offsets = new Int32Array(16_385)
  function update(col: number, delta: number) {
    for (let i = col; i < offsets.length; i += i & -i) offsets[i] += delta
  }
  const members = new Set<Element>()
  let cursor = 0
  for (const { cell, col, row } of positions) {
    while (cursor < edges.length && edges[cursor].row <= row) {
      const { left, right, delta } = edges[cursor++]
      update(left, delta)
      update(right + 1, -delta)
    }
    let active = 0
    for (let i = col; i > 0; i -= i & -i) active += offsets[i]
    if (active) members.add(cell)
  }
  return members
}

/** Operate on the bounded preview ZIP only. ExcelJS discards calcCompleted,
 * and spill cells can look like unrelated constants once it has loaded them. */
export async function maskPendingResults(zip: JSZip, error: (limit?: boolean) => Error) {
  function requireValue(value: unknown, limit = false): asserts value {
    if (!value) throw error(limit)
  }
  for (const part of zip.file(/^xl\/worksheets\/[^/]+\.xml$/i)) {
    const xml = await part.async("string")
    if (!/<(?:[\w.-]+:)?f(?=[\s/>])/.test(xml)) continue
    requireValue(xml.length <= 6_000_000, true)
    requireValue(!/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(xml))
    let elements = 0
    for (const _ of xml.matchAll(/<[^/!?]/g)) requireValue(++elements <= 220_000, true)
    const doc = new DOMParser().parseFromString(xml, "application/xml")
    requireValue(doc.documentElement.namespaceURI === XL && !doc.getElementsByTagName("parsererror").length)
    const collect = (tag: string) => {
      const list = doc.getElementsByTagNameNS(XL, tag)
      return Array.from({ length: list.length }, (_, i) => list[i])
    }
    const cells = collect("c")
    const members = arrayMembers(cells, collect("f"), requireValue, true)
    for (const cell of cells) {
      const formula = cell.getElementsByTagNameNS(XL, "f").item(0)
      if (!formula && !members?.has(cell)) continue
      if (formula?.textContent && formula.parentElement === cell) {
        cell.removeAttribute("t")
        cell.replaceChildren(formula)
      } else {
        // Followers of shared, array and table calculations have no local
        // expression. Do not invent one or fall back to the old number.
        const literal = doc.createElementNS(XL, "is")
        literal.appendChild(doc.createElementNS(XL, "t")).textContent = "—"
        cell.setAttribute("t", "inlineStr")
        cell.replaceChildren(literal)
      }
    }
    zip.file(part.name, new XMLSerializer().serializeToString(doc), { createFolders: false, compression: "STORE" })
  }
}
