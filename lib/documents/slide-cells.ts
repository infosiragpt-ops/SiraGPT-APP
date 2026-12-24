import { columnName } from "./structured-text"
import { all, DRAW } from "./xml-package"

// Label ordinary grid cells for selection and search. Only report physical
// addresses when the rows and columns are explicit, e.g. never infer them
// from a list of non-empty text runs or expand a repeated/merged ODF cell.
export function slideCellPositions(slide: Element | XMLDocument, ns: string, text = ns) {
  const addresses = new Map<Element, string>()
  const pptx = ns === DRAW
  const rowsName = pptx ? "tr" : "table-row"
  const cellName = pptx ? "tc" : "table-cell"
  const repeated = (el: Element) => Array.from(el.attributes).some(attr =>
    /repeated|spanned|span|merge/i.test(attr.localName))
  for (const [i, table] of all(slide, ns, pptx ? "tbl" : "table").entries()) {
    const parts = Array.from(table.children)
    if (!pptx && parts.some(p => p.localName !== "table-column" && p.localName !== rowsName)) continue
    const rows = parts.filter(part => part.namespaceURI === ns && part.localName === rowsName)
    if (rows.some(repeated)) continue
    const grid = rows.map(row => Array.from(row.children))
    if (grid.some(row => row.length > 16384 || row.length !== grid[0].length ||
      row.some(cell => cell.namespaceURI !== ns || cell.localName !== cellName || repeated(cell)))) continue
    grid.forEach((row, r) => row.forEach((cell, c) => {
      const container = pptx ? Array.from(cell.children).find(el => el.localName === "txBody" && el.namespaceURI === ns) : cell
      const items = container && Array.from(container.children).filter(el => el.localName === "p" && el.namespaceURI === text)
      if (items?.length === 1) addresses.set(items[0], "T" + (i + 1) + " · " + columnName(c + 1) + (r + 1))
    }))
  }
  return addresses
}

// PowerPoint omits a:r altogether in an empty cell. Keep this run detached
// until a replacement is requested, so untouched empty cells remain empty.
export function emptySlideCell(p: Element) {
  if (Array.from(p.children).some(el => el.namespaceURI !== DRAW ||
    !["pPr", "endParaRPr"].includes(el.localName))) return
  const create = (name: string) => p.ownerDocument.createElementNS(DRAW, (p.prefix ? p.prefix + ":" : "") + name)
  const end = Array.from(p.children).find(el => el.localName === "endParaRPr")
  const run = create("r"), props = create("rPr")
  if (end) {
    for (const name of ["lang", "sz", "b", "i", "u"]) {
      const attr = end.getAttribute(name)
      if (attr) props.setAttribute(name, attr)
    }
    // Carry character styling only. Never duplicate click actions or links.
    for (const part of Array.from(end.children)) {
      if (part.namespaceURI === DRAW && ["solidFill", "latin", "ea", "cs"].includes(part.localName))
        props.appendChild(part.cloneNode(true))
    }
  }
  // The end marker in a dark header often contains font size but no colour.
  if (!props.getElementsByTagNameNS(DRAW, "solidFill").length) {
    const tc = p.parentElement?.parentElement
    const style = tc && Array.from(tc.children).find(el => el.localName === "tcPr")
    const bg = style && Array.from(style.children).find(el => el.localName === "solidFill")
    const rgb = bg?.getElementsByTagNameNS(DRAW, "srgbClr")[0]?.getAttribute("val")
    if (rgb && /^[a-f0-9]{6}$/i.test(rgb)) {
      const [r, g, b] = [0, 2, 4].map(i => Number.parseInt(rgb.slice(i, i + 2), 16))
      const fill = create("solidFill"), color = create("srgbClr")
      color.setAttribute("val", 0.299 * r + 0.587 * g + 0.114 * b < 128 ? "FFFFFF" : "102244")
      fill.appendChild(color)
      props.insertBefore(fill, props.firstChild)
    }
  }
  const text = create("t")
  run.appendChild(props)
  run.appendChild(text)
  return { text, insert: () => p.insertBefore(run, end ?? null) }
}
