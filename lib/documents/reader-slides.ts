import type { CitationTable } from "@/lib/chat/reader-notebook"
import { mime } from "./model"
import type { ReadingLabels } from "./reader-report"
import { compactLabel, measure, readingPages, sourceDetails } from "./reading-layout"

const blue = "224ECC", ink = "142747", paper = "F9F9F6", muted = "4C607B", mint = "B9EFDF"
const number = (n: number) => String(n).padStart(2, "0")
const host = (url: string) => compactLabel(new URL(url).hostname.replace(/^www\./, ""), 25)

type Style = {
  serif?: boolean; bold?: boolean; right?: boolean; caps?: boolean; top?: boolean
}

/** Render passive text and native, editable PowerPoint objects only.
 * No HTML, Markdown, remote images, embedded code or external relationships. */
export async function readingSlides(table: CitationTable, l: ReadingLabels) {
  const pages = readingPages(table, l)
  const { default: Presentation } = await import("pptxgenjs")
  const deck = new Presentation()
  deck.layout = "LAYOUT_WIDE"
  deck.author = "SiraGPT"
  deck.company = "SiraGPT"
  deck.title = table.topic || l.name
  deck.theme = { headFontFace: "Georgia", bodyFontFace: "Aptos" }

  for (const [index, page] of pages.entries()) {
    const slide = deck.addSlide()
    const title = page.kind === "title"
    const dark = title || page.kind === "summary"
    slide.background = { color: dark ? ink : paper }
    slide.addNotes(page.notes)
    function rect(x: number, y: number, w: number, h: number, color: string) {
      slide.addShape(deck.ShapeType.rect, {
        x, y, w, h, fill: { color }, line: { transparency: 100 },
      })
    }
    function text(name: string, value: string, x: number, y: number, w: number, h: number,
      size: number, color: string, style: Style = {}) {
      slide.addText(style.caps ? value.toUpperCase() : value, {
        objectName: name, x, y, w, h, fontFace: style.serif ? "Georgia" : "Aptos",
        fontSize: size, color, margin: 0, align: style.right ? "right" : "left", bold: style.bold,
        valign: style.top ? "top" : "middle", charSpacing: style.caps ? 1.4 : 0,
        paraSpaceAfter: 0, paraSpaceBefore: 0, fit: "shrink", wrap: true,
      })
    }
    const accent = dark ? mint : blue
    const shade = dark ? "C4D3E7" : muted
    const line = dark ? "405575" : "CFD9E4"
    const position = number(index + 1) + "   /   " + number(pages.length)
    rect(.83, .71, .42, .08, accent)
    text("Page", position, 10.9, .52, 1.6, .44, 13, shade, { right: true, bold: true })

    if (page.kind === "title") {
      text("Series", l.name, 1.49, .5, 7.8, .48, 14, mint, { bold: true, caps: true })
      const weight = measure(page.text)
      text("Title", page.text, .8, 1.45, 7.2, 4.13,
        weight < 28 ? 48 : weight < 55 ? 38 : weight < 88 ? 29 : 24, "FFFFFF", { serif: true })
      rect(.83, 6.05, 11.67, .014, line)
      text("Coverage", l.unique + "   " + table.unique + "      /      " + l.quotes + "   " + table.entries.length,
        .83, 6.32, 9.4, .5, 15, "E0EBF8")
      text("Publisher", "SiraGPT", 10.3, 6.32, 2.2, .5, 16, mint, { bold: true, right: true })

      // A stack of highlighted pages built with PowerPoint shapes.
      rect(8.46, 1.31, 3.23, 3.65, "244AA8")
      rect(8.82, 1.68, 3.23, 3.65, "4378FF")
      rect(9.18, 2.05, 3.23, 3.65, paper)
      rect(9.55, 2.48, .64, .1, blue)
      rect(9.55, 3.06, 1.98, .1, ink)
      rect(9.55, 3.36, 2.32, .1, ink)
      rect(9.45, 3.84, 2.65, .36, mint)
      rect(9.55, 3.97, 2.24, .1, ink)
      rect(9.55, 4.4, 1.76, .1, ink)
      rect(9.55, 4.7, 2.32, .1, ink)
      rect(9.55, 5.0, 1.15, .1, ink)
      continue
    }

    if (page.kind === "sources") {
      text("Section", l.sources, 1.49, .5, 8.8, .48, 14, blue, { caps: true, bold: true })
      page.rows.forEach((source, row) => {
        const y = 1.35 + row * 1.82
        rect(.83, y, 11.67, .014, line)
        text("Number " + source.number, "[" + source.number + "]", .83, y + .3, .86, .58, 22, blue, { serif: true })
        text("Title " + source.number, compactLabel(source.title, 53), 1.86, y + .13, 10.64, .91,
          measure(source.title) > 32 ? 19 : 23, ink, { serif: true })
        text("Reference " + source.number, (source.title === host(source.url) ? "" : host(source.url) + "   ·   ") + sourceDetails(source, l),
          1.86, y + 1.08, 10.6, .54, 13, muted)
      })
      rect(.83, 6.83, 11.67, .014, line)
      continue
    }

    const entry = page.kind === "quote" ? page.entry : null
    const label = entry ? l.quote + " " + number(entry.number) + "    /    " + l.passage + " " + entry.passage : l.summary
    const part = page.total > 1 ? "    ·    " + page.part + " / " + page.total : ""
    text("Section", label + part, 1.49, .5, 9.2, .48, 14, accent, { caps: true, bold: true })
    const value = entry ? page.text : page.text.replace(/\s+/g, " ")
    const weight = measure(value)
    const size = weight < 49 ? 36 : weight < 93 ? 30 : weight < 148 ? 25 : weight < 190 ? 22 : 19
    if (entry) {
      text("Quotation mark", "“", .76, 1.25, .76, 1.02, 57, blue, { serif: true, top: true })
      rect(.91, 1.98, .035, 3.49, "B5C8FA")
      text("Quotation " + number(entry.number), value, 1.52, 1.29, 10.85, 4.32, size, ink, { serif: true })
    } else {
      text("Summary " + page.part, value, .84, 1.25, 11.5, 4.4, size, "FFFFFF")
    }
    rect(.83, 5.98, 11.67, .015, line)
    if (entry) {
      const source = entry.source
      text("Attribution", "[" + source.number + "]   " + compactLabel(source.title, 40),
        .84, 6.13, 7.8, .91, 15, ink, { bold: true })
      text("Site", host(source.url), 8.85, 6.1, 3.64, .55, 13, blue, { right: true })
      text("Reading status", l[source.state], 8.85, 6.65, 3.64, .37, 12, muted, { right: true })
    } else {
      text("Topic", compactLabel((table.topic || l.name).replace(/\s+/g, " "), 49),
        .84, 6.24, 11.6, .68, 15, shade)
    }
  }
  const data = await deck.write({ outputType: "arraybuffer", compression: true })
  return new Blob([data as ArrayBuffer], { type: mime("pptx") })
}
