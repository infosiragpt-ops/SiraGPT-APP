import { slideBands, type SlideTable } from "./slide-table"
import { slideOutline } from "./structured-text"
import { notesMarkup } from "./impress-notes"

const cm = (inches: number) => (inches * 2.54).toFixed(3) + "cm"

// A real Impress table in a drawing frame. Use only numeric style IDs from
// the slide index. User-provided strings belong exclusively in text nodes.
function impressTable(table: SlideTable, index: number, y: number, height: number,
  escape: (value: string) => string) {
  const id = "Slide" + index
  const styles: string[] = []
  const style = (key: string, family: string, properties: string) => {
    const name = id + key
    styles.push('<style:style style:name="' + name + '" style:family="' + family + '">' + properties + "</style:style>")
    return name
  }
  const row = style("Row", "table-row", '<style:table-row-properties style:row-height="' +
    cm(height / table.rows.length) + '" style:use-optimal-row-height="false"/>')
  const cols = table.columns.map(({ width }, i) => {
    const col = style("Col" + i, "table-column", '<style:table-column-properties style:column-width="' +
      cm(width) + '" style:use-optimal-column-width="false"/>')
    return '<table:table-column table:style-name="' + col + '"/>'
  })
  const fill = ["#163D83", "#F1F6FF", "#FFFFFF"].map((color, i) => style("Fill" + i, "table-cell",
    '<style:table-cell-properties fo:background-color="' + color + '" fo:border="0.65pt solid #D2DEEF" style:vertical-align="middle"/>' +
    '<loext:graphic-properties xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0" draw:fill="solid" ' +
    'draw:fill-color="' + color + '" draw:textarea-vertical-align="middle" fo:padding-left="0.35cm" fo:padding-right="0.35cm" ' +
    'fo:padding-top="0.07cm" fo:padding-bottom="0.07cm"/><style:paragraph-properties fo:border="0.35pt solid #D2DEEF"/>'))
  const type = ["Head", "Body"].map((kind, i) => ["left", "right"].map(align =>
    style(kind + align, "paragraph", '<style:paragraph-properties fo:margin="0cm" fo:text-align="' + align + '"/>' +
      '<style:text-properties fo:font-size="' + table.size + 'pt" fo:color="' + (i ? "#102953" : "#FFFFFF") +
      '" fo:font-weight="' + (i ? "normal" : "bold") + '"/>')))
  const rows = table.rows.map((values, i) => '<table:table-row table:style-name="' + row + '">' +
    values.map((value, j) => '<table:table-cell table:style-name="' + fill[i === 0 ? 0 : i % 2 ? 1 : 2] + '">' +
      '<text:p text:style-name="' + type[i ? 1 : 0][table.columns[j].right ? 1 : 0] + '">' +
      escape(value) + "</text:p></table:table-cell>").join("") + "</table:table-row>")
  const xml = '<draw:frame draw:name="' + id + '" svg:x="' + cm(0.9) + '" svg:y="' + cm(y) +
    '" svg:width="' + cm(11.5) + '" svg:height="' + cm(height) + '"><table:table>' + cols.join("") +
    rows.join("") + "</table:table></draw:frame>"
  return { xml, styles: styles.join("") }
}

function box(x: number, y: number, w: number, h: number) {
  return ' svg:x="' + cm(x) + '" svg:y="' + cm(y) + '" svg:width="' + cm(w) + '" svg:height="' + cm(h) + '"'
}

function canvas(name: string, color: string, page = false) {
  const kind = page ? "drawing-page" : "graphic"
  return '<style:style style:name="' + name + '" style:family="' + kind + '"><style:' + kind +
    '-properties draw:fill="solid" draw:fill-color="' + color + '"' + (page ? "" : ' draw:stroke="none"') + "/></style:style>"
}

function typography(name: string, size: number, color: string, bold = false) {
  return '<style:style style:name="' + name + '" style:family="paragraph"><style:paragraph-properties fo:margin="0cm" fo:text-align="left"/>' +
    '<style:text-properties fo:font-size="' + size + 'pt" fo:color="' + color + '"' +
    (bold ? ' fo:font-weight="bold"' : "") + "/></style:style>"
}

// Set both stroke and fill on every text frame. Inheriting the local
// Impress drawing defaults can put a solid background behind each line.
function frameStyle(name: string, position: string) {
  return '<style:style style:name="' + name + '" style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="none" ' +
    'fo:padding="0cm" draw:textarea-vertical-align="' + position + '" draw:auto-grow-height="false" style:shrink-to-fit="true"/></style:style>'
}

export function impressSlides(input: string, styles: string[], escape: (value: string) => string) {
  styles.push(canvas("Cover", "#102953", true), canvas("Paper", "#FFFFFF", true),
    canvas("Blue", "#1358FA"), canvas("Ice", "#80ACFF"), canvas("Light", "#E4EBF6"), canvas("Deep", "#284673"),
    frameStyle("Heading", "middle"), frameStyle("Point", "top"),
    typography("CoverTitle", 46, "#FFFFFF", true), typography("PageTitle", 33, "#102244", true),
    typography("LongTitle", 27, "#102244", true), typography("Item", 20, "#243852"), typography("Small", 16, "#243852"))
  const frame = (where: string, style: string, text: string, title = false) =>
    '<draw:frame draw:style-name="' + (title ? "Heading" : "Point") + '"' + where +
    '><draw:text-box><text:p text:style-name="' + style + '">' + escape(text) + "</text:p></draw:text-box></draw:frame>"
  const bar = (y: number, width: number, style: string) => '<draw:rect draw:style-name="' + style + '"' + box(0.9, y, width, 0.06) + "/>"
  const pages = slideOutline(input).map(({ title, lines, notes, table }, i) => {
    const cover = !lines.length
    const accent = cover ? "Ice" : "Blue"
    const body = slideBands(lines, table).map(band => {
      if ("text" in band) {
        const small = lines.length >= 6 || band.text.length > 78
        return '<draw:ellipse draw:style-name="Blue"' + box(0.98, band.top + 0.14, 0.1, 0.1) + "/>" +
          frame(box(1.38, band.top, 10.97, band.height), small ? "Small" : "Item", band.text)
      }
      const part = impressTable(band.table, i, band.top, band.height, escape)
      styles.push(part.styles)
      return part.xml
    }).join("")
    return '<draw:page draw:name="S' + (i + 1) + '" draw:master-page-name="Main" draw:style-name="' + (cover ? "Cover" : "Paper") + '">' +
      bar(0.66, 0.76, accent) + frame(box(0.88, cover ? 1.42 : 0.92, 11.5, cover ? 4.55 : 1.4),
        cover ? "CoverTitle" : title.length > 62 ? "LongTitle" : "PageTitle", title, true) +
      body + bar(6.91, 11.5, cover ? "Deep" : "Light") + bar(6.91, 0.76, accent) +
      (notes ? notesMarkup(notes) : "") + "</draw:page>"
  })
  return "<office:presentation>" + pages.join("") + "</office:presentation>"
}
