import { mime } from "./model"
import { slideBands } from "./slide-table"
import { slideOutline } from "./structured-text"

/** Native, editable PowerPoint shapes. No remote templates, external images
 * or flattening into screenshots. Sizing caps align with slideOutline. */
export async function createDeck(input: string) {
  const slides = slideOutline(input)
  const { default: Presentation } = await import("pptxgenjs")
  const deck = new Presentation()
  deck.layout = "LAYOUT_WIDE"
  deck.author = "SiraGPT"
  deck.company = "SiraGPT"
  deck.title = slides[0].title
  deck.theme = { headFontFace: "Aptos Display", bodyFontFace: "Aptos" }
  slides.forEach(({ title, lines, notes, table }, index) => {
    const slide = deck.addSlide()
    if (notes) slide.addNotes(notes)
    const section = !lines.length
    const accent = section ? "80ACFF" : "1358FA"
    const text = section ? "FFFFFF" : "102244"
    slide.background = { color: section ? "102953" : "FFFFFF" }
    const bar = (x: number, y: number, w: number, color: string) => slide.addShape(deck.ShapeType.rect, {
      x, y, w, h: 0.06, fill: { color }, line: { transparency: 100 },
    })
    bar(0.9, 0.66, 0.76, accent)
    slide.addText(title, {
      objectName: "Title", x: 0.88, y: section ? 1.42 : 0.92, w: 11.5, h: section ? 4.55 : 1.4,
      fontFace: "Aptos Display", fontSize: section ? 48 : title.length > 62 ? 27 : 33,
      bold: true, margin: 0, color: text, valign: "middle", fit: "shrink",
    })
    slideBands(lines, table).forEach((band, n) => {
      const { top: y, height: h } = band
      if ("table" in band) {
        const { rows, columns, size } = band.table
        slide.addTable(rows.map((cells, i) => cells.map((value, j) => ({
          text: value,
          options: {
            align: columns[j].right ? "right" as const : "left" as const,
            bold: i === 0, color: i === 0 ? "FFFFFF" : "102953",
            fill: { color: i === 0 ? "163D83" : i % 2 ? "F1F6FF" : "FFFFFF" },
          },
        }))), {
          objectName: "Table " + (index + 1), x: 0.9, y, w: 11.5, h, rowH: h / rows.length,
          colW: columns.map(col => col.width), autoPage: false,
          fontFace: "Aptos", fontSize: size, valign: "middle", margin: [0.03, 0.14, 0.03, 0.14],
          border: { color: "D2DEEF", pt: 0.65, type: "solid" },
        })
        return
      }
      const line = band.text
      slide.addShape(deck.ShapeType.ellipse, { x: 0.98, y: y + 0.14, w: 0.10, h: 0.10, fill: { color: accent }, line: { transparency: 100 } })
      slide.addText(line, {
        objectName: "Item " + (n + 1), x: 1.38, y, w: 10.97, h, margin: 0,
        fontFace: "Aptos", fontSize: lines.length >= 6 || line.length > 78 ? 16 : 20,
        color: "243852", valign: "top", fit: "shrink",
      })
    })
    bar(0.9, 6.91, 11.5, section ? "284673" : "E4EBF6")
    bar(0.9, 6.91, 0.76, accent)
  })
  const data = await deck.write({ outputType: "arraybuffer", compression: true })
  return new Blob([data as ArrayBuffer], { type: mime("pptx") })
}
