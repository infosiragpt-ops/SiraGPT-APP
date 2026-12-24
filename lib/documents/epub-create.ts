import { checkText, MAX_BLOCKS, MAX_SOURCE_BYTES, mime, requireValue } from "./model"
import { checkBook, DC, modified, NCX, OPF, OPS, XHTML } from "./epub-package"
import { editEpub } from "./epub"

const header = '<?xml version="1.0" encoding="utf-8"?>\n'
const stylesheet = [
  "body { font-family: serif; margin: 5%; line-height: 1.55; }",
  "h1, h2 { font-weight: 600; margin: 1em 0 .65em; line-height: 1.18; }",
  "h1 { font-size: 2em; } h2 { font-size: 1.35em; }",
  "p { margin: .45em 0; } li { margin: .3em 0; }",
  ".titlepage { padding-top: 18%; } .titlepage h1 { font-size: 2.55em; }",
].join("\n")
const escapeText = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
function inline(text: string) {
  const parts = escapeText(text).split("**")
  if (parts.length % 2 === 0) return parts.join("**")
  return parts.map((part, i) => i % 2 ? "<strong>" + part + "</strong>" : part).join("")
}
type Chapter = { title: string; lines: string[] }
function outline(input: string) {
  checkText(input)
  const lines = input.trim().split(/\r\n?|\n/, MAX_BLOCKS + 1)
  requireValue(lines.length <= MAX_BLOCKS, "limit")
  const title = (lines.shift() || "").replace(/^#\s+/, "").trim()
  checkBook(title && title.length <= 300)
  const chapters: Chapter[] = [{ title, lines: [] }]
  let paragraphs = 0
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (/^##\s+/.test(line)) {
      requireValue(chapters.length < 250, "limit")
      const name = line.replace(/^##\s+/, "").trim()
      checkBook(name && name.length <= 300)
      chapters.push({ title: name, lines: [] })
    } else {
      chapters[chapters.length - 1].lines.push(line)
      paragraphs++
    }
  }
  checkBook(paragraphs && chapters.slice(1).every(chapter => chapter.lines.length))
  return chapters
}

function chapterBody(chapter: Chapter, index: number) {
  const parts = [
    index === 0 ? '<section epub:type="titlepage" class="titlepage">' : '<section epub:type="chapter">',
    '<h1 id="chapter-' + index + '">' + escapeText(chapter.title) + "</h1>",
  ]
  let list = false
  for (const line of chapter.lines) {
    const bullet = /^[-*]\s+/.test(line)
    if (bullet !== list) parts.push(bullet ? "<ul>" : "</ul>")
    list = bullet
    if (bullet) parts.push("<li>" + inline(line.replace(/^[-*]\s+/, "")) + "</li>")
    else if (/^###\s+/.test(line)) parts.push("<h2>" + inline(line.replace(/^###\s+/, "")) + "</h2>")
    else parts.push("<p>" + inline(line) + "</p>")
  }
  if (list) parts.push("</ul>")
  parts.push("</section>")
  return parts.join("\n")
}

/** Native reflowable EPUB 3 with a linked table of contents. The source
 * is text; even markup typed into a paragraph remains literal. */
export async function createEpub(input: string, language: "es" | "en") {
  const chapters = outline(input)
  const { default: JSZip } = await import("jszip")
  const zip = new JSZip()
  function part(path: string, text: string, stored = false) {
    zip.file(path, text, { createFolders: false, compression: stored ? "STORE" : "DEFLATE" })
  }
  const lang = language === "en" ? "en" : "es"
  const title = escapeText(chapters[0].title)
  const id = "urn:uuid:" + globalThis.crypto.randomUUID()
  part("mimetype", mime("epub"), true)
  part("META-INF/container.xml", header +
    '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">' +
    '<rootfiles><rootfile full-path="EPUB/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
  part("EPUB/book.css", stylesheet)
  const entries: string[] = [], links: string[] = [], spine: string[] = [], points: string[] = []
  const page = (name: string, body: string) => header + '<!DOCTYPE html>\n<html xmlns="' + XHTML +
    '" xmlns:epub="' + OPS + '" lang="' + lang + '" xml:lang="' + lang + '"><head><title>' + name +
    '</title><link rel="stylesheet" type="text/css" href="book.css"/></head>\n<body>\n' + body + "\n</body></html>"
  for (const [i, chapter] of chapters.entries()) {
    const name = escapeText(chapter.title)
    const ref = "part" + i
    part("EPUB/" + ref + ".xhtml", page(name, chapterBody(chapter, i)))
    entries.push('<item id="' + ref + '" href="' + ref + '.xhtml" media-type="application/xhtml+xml"/>')
    links.push('<li><a href="' + ref + '.xhtml#chapter-' + i + '">' + name + "</a></li>")
    points.push('<navPoint id="point-' + i + '" playOrder="' + (i + 1) + '"><navLabel><text>' + name +
      '</text></navLabel><content src="' + ref + '.xhtml#chapter-' + i + '"/></navPoint>')
    spine.push('<itemref idref="' + ref + '"/>')
  }
  const toc = lang === "es" ? "Índice" : "Contents"
  part("EPUB/nav.xhtml", page(toc, '<nav epub:type="toc"><h1>' + toc + "</h1><ol>\n" + links.join("\n") + "\n</ol></nav>"))
  // EPUB 3 navigation is canonical. Retain an NCX mirror for engines
  // (including MuPDF) that read the spine's compatibility index.
  part("EPUB/toc.ncx", header + '<ncx xmlns="' + NCX + '" version="2005-1"><head>' +
    '<meta name="dtb:uid" content="' + id + '"/><meta name="dtb:depth" content="1"/>' +
    '<meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/>' +
    "</head><docTitle><text>" + title + "</text></docTitle><navMap>" + points.join("\n") + "</navMap></ncx>")
  part("EPUB/book.opf", header + '<package xmlns="' + OPF + '" version="3.0" unique-identifier="book-id">' +
    '<metadata xmlns:dc="' + DC + '"><dc:identifier id="book-id">' + id + "</dc:identifier>" +
    "<dc:title>" + title + "</dc:title><dc:language>" + lang + "</dc:language>" +
    '<meta property="dcterms:modified">' + modified() + "</meta></metadata>" +
    '<manifest><item id="toc" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>' +
    '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>' +
    '<item id="style" href="book.css" media-type="text/css"/>' + entries.join("\n") +
    '</manifest><spine toc="ncx">' + spine.join("\n") + "</spine></package>")
  const result = await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
  requireValue(result.byteLength <= MAX_SOURCE_BYTES, "limit")
  const reviewed = await editEpub(result)
  requireValue(reviewed.blocks[0].text === chapters[0].title && reviewed.blocks.length >= chapters.length, "verify")
  return new Blob([result], { type: mime("epub") })
}
