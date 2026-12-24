import { requireValue, type SheetArea, type TextBlock } from "./model"
import { MAX_TABLE_COLUMNS } from "./word-table"
import { all, attribute, first, REL, WORD, type PackageData } from "./xml-package"

const main = "word/document.xml"
const xml = "http://www.w3.org/XML/1998/namespace"
const isWord = (node: Element | null, name: string) => node?.namespaceURI === WORD && node.localName === name
const children = (node: Element, name: string) => Array.from(node.children).filter(el => isWord(el, name))
const names = (node: Element) => Array.from(node.children, el => el.namespaceURI === WORD ? el.localName : "?").join(" ")
const edges = "top left bottom right insideH insideV start end"
const properties = new Map([
  ["tblPr", "tblW tblStyle tblLayout tblLook tblBorders tblCellMar tblInd jc shd"],
  ["tblBorders", edges], ["tcBorders", edges], ["tblCellMar", edges], ["tcMar", edges],
  ["trPr", "tblHeader cantSplit"], ["tcPr", "tcW tcBorders tcMar vAlign shd"],
  ["pPr", "pStyle spacing ind jc contextualSpacing rPr"],
  ["rPr", "rStyle rFonts b bCs i iCs u color sz szCs lang highlight shd rtl"],
])

// Never copy a native row wholesale. Keep only plain formatting from
// each column. Paragraph IDs, sessions, references and old text stay behind.
function formatting(node: Element, styles: Set<string>) {
  for (const item of [node, ...all(node, "*", "*")]) {
    if (item.namespaceURI !== WORD || item !== node &&
      !properties.get(item.parentElement!.localName)?.split(" ").includes(item.localName)) return false
    if (Array.from(item.attributes).some(a => a.namespaceURI !== WORD || /^(id|rsid.*)$/i.test(a.localName)) ||
      Array.from(item.childNodes).some(n => n.nodeType !== 1 && !(n.nodeType === 3 && !n.textContent?.trim()))) return false
    const value = attribute(item, WORD, "val")
    if (["pStyle", "rStyle", "tblStyle"].includes(item.localName) && !styles.has(value)) return false
    // A styled last row may be a summary. Do not move its special role.
    if (item.localName === "tblLook" && (/^(1|true|on)$/i.test(attribute(item, WORD, "lastRow")) ||
      value && (!/^[a-f\d]{4}$/i.test(value) || (Number.parseInt(value, 16) & 64)))) return false
    if (item.localName === "spacing" && attribute(item, WORD, "lineRule") === "exact") return false
    if (/^sz(Cs)?$/.test(item.localName) && !(Number(value) > 0)) return false
  }
  return true
}

function plainTable(table: Element, sheet: string, exposed: Map<Element, TextBlock>, styles: Set<string>) {
  if (!/^(tblPr )?tblGrid( tr){2,}$/.test(names(table))) return
  const grid = first(table, WORD, "tblGrid")!
  const width = grid.children.length
  if (!width || width > MAX_TABLE_COLUMNS || !Array.from(grid.children).every(col =>
    isWord(col, "gridCol") && !col.children.length && Number(attribute(col, WORD, "w")) > 0)) return
  for (const name of properties.keys()) {
    // Check only roots. Descendants are covered by formatting().
    if (!["tblPr", "trPr", "tcPr", "pPr", "rPr"].includes(name)) continue
    for (const prop of all(table, WORD, name)) if (!formatting(prop, styles)) return
  }
  const rows = children(table, "tr")
  for (const [y, row] of rows.entries()) {
    if (!/^(trPr )?tc( tc)*$/.test(names(row)) || y && first(row, WORD, "tblHeader")) return
    const cells = children(row, "tc")
    if (cells.length !== width) return
    for (const [x, cell] of cells.entries()) {
      if (!/^(tcPr )?p$/.test(names(cell))) return
      const p = cell.lastElementChild!, block = exposed.get(p)
      if (!block?.cell || block.cell.sheet !== sheet || block.cell.col !== x + 1 || block.cell.row !== y + 1 ||
        block.protectedText || block.tracking || block.revision || !y && !block.text.trim() ||
        !["", "pPr", "r", "pPr r"].includes(names(p))) return
      const run = p.lastElementChild
      if (run && isWord(run, "r") && (!["", "rPr", "t", "rPr t"].includes(names(run)) ||
        first(run, WORD, "t")?.children.length)) return
    }
  }
  return { width, height: rows.length, word: true, filter: false, database: false } as const
}

// A differently located settings or styles part could override the one
// inspected by the ordinary text reader. Only extend a standard DOCX.
async function standardSources(pkg: PackageData) {
  if (!pkg.zip.file("[Content_Types].xml")) return false
  const types = await pkg.xml("[Content_Types].xml")
  const entries = all(types, "*", "Override").filter(el => el.getAttribute("PartName") === "/" + main)
  if (entries.length !== 1 || entries[0].getAttribute("ContentType") !==
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml") return false
  const rels = "word/_rels/document.xml.rels"
  const seen = new Set<string>()
  if (pkg.zip.file(rels)) {
    for (const rel of all(await pkg.xml(rels), REL, "Relationship")) {
      const kind = rel.getAttribute("Type")?.split("/").pop()
      if (!kind || !["styles", "settings", "stylesWithEffects"].includes(kind)) continue
      const file = kind + ".xml", target = rel.getAttribute("Target")
      if (seen.has(file) || (target !== file && target !== "/word/" + file) || !pkg.zip.file("word/" + file)) return false
      seen.add(file)
    }
  }
  return pkg.names.every(name => !/^word\/(styles|settings)/i.test(name) || seen.has(name.slice(5)))
}

/** Eligibility is local to this operation. Continue to expose ordinary
 * cell edits when the row model cannot be safely extended. */
export async function readWordAreas(pkg: PackageData, doc: XMLDocument, boundaries: WeakSet<Element>,
  areas: Map<string, SheetArea>) {
  const tables = all(doc, WORD, "tbl")
  if (!tables.some(table => boundaries.has(table)) || !await standardSources(pkg)) return
  if (pkg.zip.file("word/settings.xml")) {
    const settings = await pkg.xml("word/settings.xml")
    if (first(settings, WORD, "writeProtection") || first(settings, WORD, "documentProtection")) return
  }
  const styles = new Set<string>()
  for (const part of ["word/styles.xml", "word/stylesWithEffects.xml"]) {
    if (!pkg.zip.file(part)) continue
    // Table and conditional style inheritance can conceal even an empty
    // model cell. Reject ambiguous styles without changing text handling.
    const text = await pkg.readString(part)
    if (/[<:](?:vanish|webHidden|specVanish|hideMark|hidden|rPrChange|tblPrChange)[\s/>]/.test(text)) return
    if (part === "word/styles.xml") {
      for (const node of all(await pkg.xml(part), WORD, "style")) {
        const id = attribute(node, WORD, "styleId")
        if (!id || styles.has(id)) return
        styles.add(id)
      }
    }
  }
  const exposed = new Map<Element, TextBlock>()
  for (const { paragraph, block } of pkg.targets) if (paragraph && block.cell) exposed.set(paragraph, block)
  for (const [i, table] of tables.entries()) {
    if (!boundaries.has(table)) continue
    const name = "T" + (i + 1)
    const area = plainTable(table, name, exposed, styles)
    if (area) areas.set(name, area)
  }
}

function blankRow(model: Element) {
  const clone = (parent: Element, name: string, props: string) => {
    const copy = parent.ownerDocument.createElementNS(WORD, (parent.prefix || "w") + ":" + name)
    const style = parent.firstElementChild
    if (style && isWord(style, props)) copy.appendChild(style.cloneNode(true))
    return copy
  }
  const row = clone(model, "tr", "trPr")
  for (const source of children(model, "tc")) {
    const cell = clone(source, "tc", "tcPr")
    const paragraph = source.lastElementChild!
    const line = clone(paragraph, "p", "pPr")
    const original = paragraph.lastElementChild
    const run = clone(original && isWord(original, "r") ? original : paragraph, "r", "rPr")
    run.appendChild(model.ownerDocument.createElementNS(WORD, (model.prefix || "w") + ":t"))
    line.appendChild(run)
    cell.appendChild(line)
    row.appendChild(cell)
  }
  return row
}

// Bind each table before any other insertion changes its ordinal. Append
// after other edits, using the original format and the current text values.
export async function bindWordRows(pkg: PackageData, areas: ReadonlyMap<string, SheetArea>, input: Map<string, string[][]>) {
  const doc = await pkg.xml(main)
  const tables = all(doc, WORD, "tbl")
  let cost = 0
  const prepared = Array.from(input, ([sheet, rows]) => {
    const table = tables[Number(sheet.slice(1)) - 1], area = areas.get(sheet)
    requireValue(table && area?.word && rows.every(row => row.length === area.width), "protected")
    const model = blankRow(table.lastElementChild!)
    requireValue((cost += model.outerHTML.length * rows.length) <= 2_000_000, "limit")
    return { table, rows, model, height: area.height }
  })
  return () => {
    const current = all(doc, WORD, "tbl")
    pkg.changed.add(main)
    return prepared.map(({ table, rows, model, height }) => {
      const index = current.indexOf(table)
      requireValue(index >= 0 && children(table, "tr").length === height, "verify")
      const added = rows.map(values => {
        const row = model.cloneNode(true) as Element
        all(row, WORD, "t").forEach((t, x) => {
          const value = values[x]
          t.textContent = value
          if (/^\s|\s$/.test(value)) t.setAttributeNS(xml, "xml:space", "preserve")
        })
        table.appendChild(row)
        return row
      })
      return { index, height, added, rows }
    })
  }
}

type Receipt = ReturnType<Awaited<ReturnType<typeof bindWordRows>>>

// Verify actual exported cells and row styles before projecting them out
// of the reopened verification tree. Other validators keep their original
// physical paragraph numbers, including after skipped fields.
export async function verifyWordRows(pkg: PackageData, receipt: Receipt) {
  const doc = await pkg.xml(main), tables = all(doc, WORD, "tbl")
  const projected = new Map(pkg.targets.map(t => [t.paragraph, t.block]))
  const inserted = new Set<Element>()
  for (const { index, height, added, rows } of receipt) {
    const table = tables[index]
    requireValue(table, "verify")
    const actual = children(table, "tr")
    requireValue(actual.length === height + added.length, "verify")
    for (const [i, expected] of added.entries()) {
      const row = actual[height + i]
      requireValue(row.isEqualNode(expected), "verify")
      const paragraphs = all(row, WORD, "p")
      requireValue(paragraphs.length === rows[i].length, "verify")
      paragraphs.forEach((p, j) => {
        const block = projected.get(p)
        requireValue(block?.cell?.sheet === "T" + (index + 1) && block.cell.row === height + i + 1 &&
          block.cell.col === j + 1 && !block.protectedText && block.text === rows[i][j], "verify")
        inserted.add(p)
      })
      row.remove()
    }
  }
  let shift = 0, out = 0
  for (const target of pkg.targets) {
    if (target.paragraph && inserted.has(target.paragraph)) { shift++; continue }
    if (shift && target.block.kind === "paragraph") {
      target.block = { ...target.block, location: String(Number(target.block.location) - shift) }
    }
    pkg.targets[out++] = target
  }
  requireValue(shift === inserted.size, "verify")
  pkg.targets.length = out
}
