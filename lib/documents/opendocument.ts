import { changeRuns, MAX_CELL_CHARS, MAX_CHARS, mime, requireValue, type BlockKind, type CellAddress } from "./model"
import { all, attribute, first, hasAncestor, type PackageData } from "./xml-package"
import { columnName, parseRows } from "./structured-text"
import { slideCellPositions } from "./slide-cells"
import { impressSlides } from "./impress-slides"
import { impressNotes } from "./impress-notes"
import { registerSlides } from "./slide-order"
import { simpleNumber } from "./formula"

const OASIS = "urn:oasis:names:tc:opendocument:xmlns:"
const OFFICE = OASIS + "office:1.0"
const TEXT = OASIS + "text:1.0"
const DRAW = OASIS + "drawing:1.0"
const PRESENTATION = OASIS + "presentation:1.0"
const STYLE = OASIS + "style:1.0"
const TABLE = OASIS + "table:1.0"
const XLINK = "http://www.w3.org/1999/xlink"
const PART = "content.xml"
const SPACING_MARKS = /^ +| {2,}| +$|\t|\n/g
const MAX_XML_ELEMENTS = 220_000 // Same ceiling as xml-package, which checks the entire output.

function repeated(el: Element, name: string) {
  const value = Number(attribute(el, TABLE, name) || 1)
  requireValue(Number.isSafeInteger(value) && value > 0 && value <= 1_048_576, "limit")
  return value
}

// Only plain ODF spacing elements are text. A positioned tab, a field,
// change tracking or other embedded markup makes the whole block read-only.
function textRuns(p: Element, spacing: boolean, remaining: number, hidden?: (el: Element) => boolean) {
  const nodes: Node[] = []
  const values: string[] = []
  const walker = p.ownerDocument.createTreeWalker(p, 1 | 4 | 8) // elements, text, CDATA
  let node: Node | null
  while ((node = walker.nextNode())) {
    let value: string
    if (node.nodeType === 3) value = node.nodeValue || ""
    else {
      const el = node as Element
      if (node.nodeType !== 1 || el.namespaceURI !== TEXT || hidden?.(el)) return
      const name = el.localName
      if (name === "span" || name === "a") continue
      if (!spacing || el.hasChildNodes() || !["s", "tab", "line-break"].includes(name)) return
      if (Array.from(el.attributes).some(a => a.namespaceURI !== "http://www.w3.org/2000/xmlns/" &&
        !(name === "s" && a.namespaceURI === TEXT && a.localName === "c"))) return
      if (name === "s") {
        const raw = el.getAttributeNS(TEXT, "c") ?? "1"
        if (!/^\d+$/.test(raw) || Number(raw) === 0) return
        const count = Number(raw)
        requireValue(Number.isSafeInteger(count) && count <= remaining, "limit")
        value = " ".repeat(count)
      } else value = name === "tab" ? "\t" : "\n"
    }
    remaining -= value.length
    requireValue(remaining >= 0, "limit")
    nodes.push(node)
    values.push(value)
  }
  return { nodes, values }
}

// Replace leaf nodes in their original containers. Do not flatten styles or
// hyperlinks, and never parse user text as XML.
function replaceRun(p: Element, old: Node | undefined, value: string) {
  const doc = p.ownerDocument
  const fragment = doc.createDocumentFragment()
  let start = 0
  for (const { 0: token, index } of value.matchAll(SPACING_MARKS)) {
    if (index > start) fragment.appendChild(doc.createTextNode(value.slice(start, index)))
    const tag = token === "\t" ? "tab" : token === "\n" ? "line-break" : "s"
    const marker = doc.createElementNS(TEXT, "text:" + tag)
    if (tag === "s") marker.setAttributeNS(TEXT, "text:c", String(token.length))
    fragment.appendChild(marker)
    start = index + token.length
  }
  if (start < value.length) fragment.appendChild(doc.createTextNode(value.slice(start)))
  if (old) old.parentNode!.replaceChild(fragment, old)
  else p.appendChild(fragment)
}

function addParagraph(pkg: PackageData, p: Element, kind: BlockKind, location: string,
  hidden?: (el: Element) => boolean, cell?: Element, address?: CellAddress) {
  if (hidden) {
    for (let parent: Element | null = p; parent; parent = parent.parentElement) {
      if (hidden(parent)) { pkg.skip(); return }
    }
  }
  if (hasAncestor(p, OFFICE, ["annotation"]) || hasAncestor(p, TEXT, ["tracked-changes", "p", "h"])) {
    pkg.skip()
    return
  }
  const numeric = cell && attribute(cell, OFFICE, "value-type") === "float"
  const spacing = !numeric
  const runs = textRuns(p, spacing, cell ? MAX_CELL_CHARS : MAX_CHARS, hidden)
  if (!runs) { pkg.skip(); return }
  const { nodes, values } = runs
  const text = values.join("")
  if (numeric && attribute(cell, OFFICE, "value") !== text) { pkg.skip(); return }
  pkg.add(PART, { kind: numeric ? "number" : kind, location, text, ...(address ? { cell: address } : {}) }, next => {
    requireValue(!next.includes("\r") && (spacing || !/[\n\t]|^ | $| {2}/.test(next)), "invalidValue")
    if (cell) requireValue(next.length <= MAX_CELL_CHARS, "limit")
    // A long paste can fit the text budget but not the XML element budget.
    // Fail before creating a DOM node for every tab or line break.
    if (spacing && next.length > MAX_XML_ELEMENTS) {
      let markers = 0
      for (const _ of next.matchAll(SPACING_MARKS)) requireValue(++markers <= MAX_XML_ELEMENTS, "limit")
    }
    if (cell && numeric) {
      requireValue(simpleNumber(next), "invalidValue")
      cell.setAttributeNS(OFFICE, "office:value", next)
    } else if (cell && cell.hasAttributeNS(OFFICE, "string-value")) {
      cell.setAttributeNS(OFFICE, "office:string-value", next)
    }
    if (!nodes.length) replaceRun(p, undefined, next)
    else changeRuns(values, next).forEach((value, i) => {
      if (value === values[i]) return
      if (spacing) replaceRun(p, nodes[i], value)
      else nodes[i].nodeValue = value
    })
  })
}

export async function loadOdf(pkg: PackageData, format: string) {
  requireValue(await pkg.readString("mimetype") === mime(format), "unsupported")
  const manifest = await pkg.xml("META-INF/manifest.xml")
  requireValue(!first(manifest, "*", "encryption-data"), "protected")
  const content = await pkg.xml(PART)
  requireValue(content.documentElement.namespaceURI === OFFICE)
  const hiddenStyles = new Set<string>()
  const parentStyles = new Map<string, string>()
  const hiddenText = new Set<string>()
  const textParents = new Map<string, string>()
  for (const name of [PART, "styles.xml"]) {
    if (!pkg.zip.file(name)) continue
    const doc = await pkg.xml(name)
    for (const element of all(doc, "*", "*")) {
      if (/^(?:1|true)$/i.test(attribute(element, TABLE, "protected")) || /^(?:1|true)$/i.test(attribute(element, TEXT, "protected"))
        || element.hasAttributeNS(TEXT, "protection-key")) requireValue(false, "protected")
      if (element.namespaceURI === STYLE && element.localName === "style") {
        const family = attribute(element, STYLE, "family")
        if (family === "paragraph" || family === "text") {
          const key = family + ":" + attribute(element, STYLE, "name")
          const parent = attribute(element, STYLE, "parent-style-name")
          if (parent) textParents.set(key, family + ":" + parent)
          const props = first(element, STYLE, "text-properties")
          if (props && attribute(props, TEXT, "display") === "none") hiddenText.add(key)
        }
      }
      if (format === "ods" && element.namespaceURI === STYLE && element.localName === "style"
        && attribute(element, STYLE, "family") === "table") {
        const id = attribute(element, STYLE, "name")
        const properties = first(element, STYLE, "table-properties")
        if (properties && /^(?:false|0)$/i.test(attribute(properties, TABLE, "display"))) hiddenStyles.add(id)
        const parent = attribute(element, STYLE, "parent-style-name")
        if (parent) parentStyles.set(id, parent)
      }
      const link = attribute(element, XLINK, "href")
      if (link && /^(?:[a-z]+:|[/\\]|\.\.)/i.test(link)) {
        requireValue(element.namespaceURI === TEXT && element.localName === "a" && /^(?:https?:\/\/|mailto:)/i.test(link), "unsafe")
      }
      requireValue(!["script", "event-listeners", "object", "object-ole", "applet", "plugin", "formulas"].includes(element.localName), "unsafe")
    }
  }
  // Never reveal a hidden section or character style as a side effect of
  // recognising spacing markers. Skip the entire paragraph around it.
  const hiddenElement = (el: Element) => {
    if (el.namespaceURI !== TEXT) return false
    if (/^(?:none|condition|false|0)$/.test(attribute(el, TEXT, "display")) || el.hasAttributeNS(TEXT, "condition")) return true
    if (!hiddenText.size) return false
    const family = el.localName === "p" || el.localName === "h" ? "paragraph" : "text"
    let key: string | undefined = family + ":" + attribute(el, TEXT, "style-name")
    for (let depth = 0; key; depth++) {
      if (depth >= 64 || hiddenText.has(key)) return true
      key = textParents.get(key)
    }
    return false
  }
  if (format === "ods") {
    const book = first(content, OFFICE, "spreadsheet")
    requireValue(book)
    const sheets = new Set<string>()
    const hidden = (element: Element) => /^(?:collapse|filter)$/i.test(attribute(element, TABLE, "visibility")) ||
      /^(?:false|0)$/i.test(attribute(element, TABLE, "display"))
    const hiddenParent = (element: Element) => {
      for (let parent: Element | null = element; parent && parent !== book; parent = parent.parentElement) {
        if (parent.namespaceURI === TABLE && hidden(parent)) return true
      }
      return false
    }
    for (const table of all(book, TABLE, "table")) {
      let row = 1
      const sheet = attribute(table, TABLE, "name")
      requireValue(sheet && !sheets.has(sheet) && !hasAncestor(table, TABLE, ["table"]))
      sheets.add(sheet)
      let style = attribute(table, TABLE, "style-name")
      let depth = 0
      while (style && parentStyles.has(style) && !hiddenStyles.has(style)) {
        requireValue(++depth < 64)
        style = parentStyles.get(style)!
      }
      const sheetHidden = hiddenStyles.has(style) || hiddenParent(table)
      const obscured = new Uint8Array(16385)
      let firstColumn = 1
      for (const column of all(table, TABLE, "table-column")) {
        const width = repeated(column, "number-columns-repeated")
        if (hiddenParent(column)) {
          obscured.fill(1, firstColumn, firstColumn + width)
        }
        firstColumn += width
      }
      for (const r of all(table, TABLE, "table-row")) {
        let col = 1
        const times = repeated(r, "number-rows-repeated")
        const rowHidden = sheetHidden || hiddenParent(r)
        for (const c of Array.from(r.children)) {
          if (c.namespaceURI !== TABLE || !["table-cell", "covered-table-cell"].includes(c.localName)) continue
          const width = repeated(c, "number-columns-repeated")
          const cells = all(c, TEXT, "p")
          if (cells.length) {
            if (rowHidden || obscured[col]
              || row > 1048576 || col > 16384 || c.localName !== "table-cell"
              || times !== 1 || width !== 1 || cells.length !== 1 || attribute(c, TABLE, "formula")
              || !["string", "float"].includes(attribute(c, OFFICE, "value-type"))) pkg.skip()
            else addParagraph(pkg, cells[0], "cell", sheet + " · " + columnName(col) + row, hiddenElement, c, { sheet, row, col })
          }
          col += width
        }
        row += times
      }
    }
    return sheets.size
  } else if (format === "odp") {
    const presentation = first(content, OFFICE, "presentation")
    requireValue(presentation)
    const refs = []
    for (const [i, page] of all(presentation, DRAW, "page").entries()) {
      refs.push({ part: PART, node: page, first: pkg.targets.length, id: attribute(page, DRAW, "name") })
      if (attribute(page, PRESENTATION, "visibility") === "hidden") {
        if (first(page, PRESENTATION, "notes")) pkg.notes.unreviewed = true
        pkg.skip()
        continue
      }
      const cells = slideCellPositions(page, TABLE, TEXT)
      for (const [j, p] of all(page, TEXT, "p").entries()) {
        if (hasAncestor(p, PRESENTATION, ["notes"])) continue
        addParagraph(pkg, p, "slide", (i + 1) + " · " + (cells.get(p) ?? (j + 1)), hiddenElement)
      }
      impressNotes(pkg, page, refs[i].first)
    }
    if (refs.every(({ node }) => node.parentElement === presentation) &&
      !first(presentation, PRESENTATION, "settings") && !first(presentation, PRESENTATION, "show")) registerSlides(pkg, refs)
  } else {
    const body = first(content, OFFICE, "text")
    requireValue(body)
    let i = 0
    for (const p of all(body, TEXT, "*")) {
      if (p.localName === "p" || p.localName === "h") addParagraph(pkg, p, "paragraph", String(++i), hiddenElement)
    }
  }
}

const ns = 'xmlns:office="' + OFFICE + '" xmlns:text="' + TEXT + '" xmlns:table="' + TABLE +
  '" xmlns:draw="' + DRAW + '" xmlns:style="' + OASIS + 'style:1.0" xmlns:fo="' + OASIS +
  'xsl-fo-compatible:1.0" xmlns:svg="' + OASIS + 'svg-compatible:1.0" office:version="1.3"'
const xmlHeader = '<?xml version="1.0" encoding="UTF-8"?>'

function odfText(text: string) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/^ +| {2,}| +$/g, spaces => '<text:s text:c="' + spaces.length + '"/>')
    .replace(/\t/g, "<text:tab/>").replace(/\r\n?|\n/g, "<text:line-break/>")
}

function odfBody(format: string, input: string, styles: string[]) {
  if (format === "ods") {
    const rows = parseRows(input)
    const width = Math.max(...rows.map(row => row.length))
    const data = rows.map(row => "<table:table-row>" + row.map(cell => {
      const attrs = simpleNumber(cell) ? 'office:value-type="float" office:value="' + cell + '"' : 'office:value-type="string"'
      return "<table:table-cell " + attrs + "><text:p>" + odfText(cell) + "</text:p></table:table-cell>"
    }).join("") + "</table:table-row>").join("")
    return '<office:spreadsheet><table:table table:name="Data"><table:table-column table:style-name="Col" table:number-columns-repeated="' +
      width + '"/>' + data + "</table:table></office:spreadsheet>"
  }
  if (format === "odp") return impressSlides(input, styles, odfText)
  const paragraphs = input.split(/\r\n|\r|\n/).map(line => {
    const h = /^(#{1,3})\s+(.*)$/.exec(line)
    if (h) return '<text:h text:outline-level="' + h[1].length + '" text:style-name="Title">' + odfText(h[2]) + "</text:h>"
    return '<text:p text:style-name="Line">' + odfText(line) + "</text:p>"
  }).join("")
  return "<office:text>" + paragraphs + "</office:text>"
}

export async function createOdf(format: string, input: string) {
  const { default: JSZip } = await import("jszip")
  const zip = new JSZip()
  const presentation = format === "odp"
  const media = mime(format)
  const style = (name: string, size: number, attrs = "") =>
    '<style:style style:name="' + name + '" style:family="paragraph"><style:paragraph-properties fo:margin-bottom="0.28cm"/>' +
    '<style:text-properties fo:font-size="' + size + 'pt" ' + attrs + "/></style:style>"
  const noteStyle = presentation ? '<style:style style:name="Main-notes" style:family="presentation">' +
    '<style:graphic-properties draw:fill="none" draw:stroke="none"/>' +
    '<style:text-properties fo:color="#18243d" fo:font-size="16pt"/></style:style>' : ""
  const styles = presentation ? "" : style("Title", 18, 'fo:font-weight="bold" fo:color="#174AB8"') +
    style("Line", 11, 'fo:color="#18243D"') +
    '<style:style style:name="Col" style:family="table-column"><style:table-column-properties style:column-width="4.2cm"/></style:style>'
  const layout = presentation ? 'fo:page-width="33.867cm" fo:page-height="19.05cm" style:print-orientation="landscape" fo:margin="0cm"' :
    'fo:page-width="21cm" fo:page-height="29.7cm" fo:margin="2cm"'
  zip.file("mimetype", media, { compression: "STORE" })
  zip.file("META-INF/manifest.xml", xmlHeader +
    '<manifest:manifest xmlns:manifest="' + OASIS + 'manifest:1.0" manifest:version="1.3">' +
    '<manifest:file-entry manifest:full-path="/" manifest:version="1.3" manifest:media-type="' + media + '"/>' +
    '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>' +
    '<manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/></manifest:manifest>')
  zip.file("styles.xml", xmlHeader + "<office:document-styles " + ns + "><office:styles>" + noteStyle + "</office:styles><office:automatic-styles>" +
    '<style:page-layout style:name="Page"><style:page-layout-properties ' + layout + "/></style:page-layout></office:automatic-styles>" +
    '<office:master-styles><style:master-page style:name="Main" style:page-layout-name="Page"/></office:master-styles></office:document-styles>')
  const extra: string[] = []
  const body = odfBody(format, input, extra)
  zip.file(PART, xmlHeader + "<office:document-content " + ns + "><office:automatic-styles>" + styles + extra.join("") +
    "</office:automatic-styles><office:body>" + body + "</office:body></office:document-content>")
  return new Blob([await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })], { type: media })
}
