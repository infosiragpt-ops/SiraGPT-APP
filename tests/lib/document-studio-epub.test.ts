import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { createDocument, openDocumentBytes } from "@/lib/documents/studio"
import { example } from "@/lib/documents/templates"
import { bookText, checkEpub, pandocBook } from "../../scripts/workspace-qa/epub-fixtures"

function bytes(blob: Blob) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}
const open = (value: ArrayBuffer) => openDocumentBytes("Lectura.EPUB", value)
const sample = async (input = bookText) => bytes(await createDocument("epub", input))
const zipText = async (book: JSZip, path: string) => book.file(path)!.async("string")
const generate = (book: JSZip) => book.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })

describe("EPUB editing", () => {
  it("builds a linked table of contents and keeps the original order and styled words on repeated export", async () => {
    const input = await sample()
    const doc = await open(input)
    const texts = doc.blocks.map(item => item.text)
    expect(texts).toEqual(["Agua y arena", "Entrada", "La costa", "Línea repetida.", "La costa", "Línea repetida.", "Notas", "Uno", "Dos"])
    const changes = new Map([[0, "Día & noche"], [4, "Sierra <sur>"], [5, "Fila repetida."]])
    const result = await doc.save(changes)
    expect(result.type).toBe("application/epub+zip")
    const output = await bytes(result)
    const zip = await JSZip.loadAsync(output)
    const toc = await zipText(zip, "EPUB/nav.xhtml")
    expect(toc).toContain('part0.xhtml#chapter-0">Día &amp; noche')
    expect(toc).toContain('part1.xhtml#chapter-1">La costa')
    expect(toc).toContain('part2.xhtml#chapter-2">Sierra &lt;sur&gt;')
    expect(await zipText(zip,"EPUB/part2.xhtml")).toContain("Fila <strong>repetida</strong>.")
    expect((await open(output)).blocks.map(b => b.text)).toEqual(texts.map((text, i) => changes.get(i) ?? text))
    expect((await open(input)).blocks.map(b => b.text)).toEqual(texts)
    const fresh = await open(await bytes(await doc.save(new Map([[1, "Regreso"]]))))
    expect(fresh.blocks[4].text).toBe("La costa")
    expect(fresh.blocks[5].text).toBe("Línea repetida.")
    expect(fresh.blocks[1].text).toBe("Regreso")
  })

  it.runIf(process.env.SIRA_TEST_EPUB === "1")("reopens with PyMuPDF and Pandoc", async () => {
    const result = checkEpub(Buffer.from(await sample()))
    expect(result.labels).toEqual(["Agua y arena", "La costa", "La costa"])
    expect(result.title).toBe("Agua y arena")
    expect(result.content).toContain("Línea repetida.")
  })
})

describe("Books produced outside the studio", () => {
  it.runIf(process.env.SIRA_TEST_EPUB === "1").each(["epub2", "epub3"] as const)("updates only the selected section of a Pandoc %s book", async format => {
    const before = pandocBook(format)
    const doc = await open(Uint8Array.from(before).buffer)
    expect(doc.blocks.map(item => item.text)).toEqual(["Agua","Norte","Entrada del puerto.","Sur","Entrada del puerto."])
    const blob = await doc.save(new Map([[0, "Puerto"], [3, "Nuevo Sur"], [4, "Salida del puerto."]]))
    const input = Buffer.from(await bytes(blob))
    const verified = checkEpub(input)
    expect(verified.title).toBe("Puerto")
    expect(verified.labels).toContain("Nuevo Sur")
    expect(verified.labels).not.toContain("Sur")
    for (const raw of [verified.text, verified.content]) {
      const text = raw.replace(/\s+/g, " ")
      expect(text).toContain("Norte Entrada del puerto.")
      expect(text).toContain("Nuevo Sur Salida del puerto.")
    }
    const out = await JSZip.loadAsync(input)
    expect(await zipText(out, "EPUB/nav.xhtml")).toContain("Nuevo Sur")
    expect(await zipText(out, "EPUB/toc.ncx")).toContain("Nuevo Sur")
    const first = await JSZip.loadAsync(before)
    expect(await zipText(out, "EPUB/text/ch001.xhtml")).toEqual(await zipText(first, "EPUB/text/ch001.xhtml"))
    expect(await zipText(out, "EPUB/text/ch002.xhtml")).toContain("<!DOCTYPE html")
  })
  it.each([true,false])("opens a template, supports literal input and correct document language", async spanish => {
    const draft = example("tplBook", spanish)
    const raw = await bytes(await createDocument("epub",draft + "\n<script>alert(1)</script>",false,spanish ? "es" : "en"))
    const zip = await JSZip.loadAsync(raw)
    expect(await zipText(zip, "EPUB/book.opf")).toContain("<dc:language>" + (spanish ? "es" : "en") + "</dc:language>")
    expect(await zipText(zip, "EPUB/part2.xhtml")).toContain("&lt;script&gt;")
    const result = await open(raw)
    expect(result.blocks.at(-1)?.text).toBe("<script>alert(1)</script>")
  })
})

async function alter(input: ArrayBuffer, changes: Record<string, (prev: string) => string>, files: Record<string, string | Uint8Array> = {}) {
  const book = await JSZip.loadAsync(input)
  book.file("mimetype", "application/epub+zip", { compression: "STORE" })
  for (const [path, fn] of Object.entries(changes)) book.file(path, fn(await zipText(book, path)), { createFolders: false })
  for (const [path, raw] of Object.entries(files)) book.file(path, raw, { createFolders: false })
  return generate(book)
}

it("uses the actual spine, protects complex blocks and preserves illustration bytes and link labels", async () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2p0AAAAASUVORK5CYII=", "base64")
  const after = await alter(await sample(), {
    "EPUB/book.opf": text => text
      .replace('<itemref idref="part1"/>\n<itemref idref="part2"/>', '<itemref idref="part2"/>\n<itemref idref="part1"/>')
      .replace("</manifest>",'<item id="logo" href="logo.png" media-type="image/png"/></manifest>'),
    "EPUB/nav.xhtml": text => text.replace('chapter-2">La costa', 'chapter-2">Otro rótulo'),
    "EPUB/part2.xhtml": text => text.replace("</section>",[
      '<p><a href="https://example.org/notes">Vínculo</a></p>',
      '<p><img src="logo.png" alt="Mapa"/></p>',
      '<div hidden="hidden"><p>Oculto</p></div>',
      "</section>",
    ].join("\n")),
  }, { "EPUB/logo.png": png })
  const doc = await open(after)
  const items = doc.blocks.map(block => block.text)
  expect(items).toEqual(["Agua y arena","Entrada","La costa","Línea repetida.","Notas","Uno","Dos","La costa","Línea repetida."])
  expect(doc.skipped).toBe(3)
  const edited = await bytes(await doc.save(new Map([[2,"La isla"],[3,"Informe."],[8,"Último."]])))
  const zip = await JSZip.loadAsync(edited)
  expect(Buffer.from(await zip.file("EPUB/logo.png")!.async("uint8array"))).toEqual(png)
  const changed = await zipText(zip,"EPUB/part2.xhtml")
  expect(changed).toContain("La isla")
  const text = (xml: string) => new DOMParser().parseFromString(xml, "application/xml")
  const current = text(changed)
  expect(current.getElementsByTagName("p")[0].textContent).toBe("Informe.")
  expect(current.getElementsByTagName("strong")).toHaveLength(1)
  expect(current.getElementsByTagName("strong")[0].textContent).toBe("")
  expect(changed).toContain('href="https://example.org/notes"')
  expect(changed).toContain('src="logo.png"')
  expect(changed).toContain("Oculto")
  expect(text(await zipText(zip,"EPUB/part1.xhtml")).getElementsByTagName("p")[0].textContent).toBe("Último.")
  expect(await zipText(zip,"EPUB/nav.xhtml")).toContain('chapter-2">Otro rótulo')
  expect(await zipText(zip,"EPUB/toc.ncx")).toContain("<text>La isla</text>")
})

describe("EPUB profile boundaries", () => {
  it.each([
    ["script", "<script>untrusted</script>"],
    ["event", '<span onclick="unknown()">Mapa</span>'],
    ["external image", '<img src="https://example.org/logo.png"/>'],
    ["frame", '<iframe src="x.xhtml"/>'],
    ["remote stylesheet", '<link rel="stylesheet" href="https://example.org/print.css"/>'],
    ["internal traversal", '<img src="../../logo.png"/>'],
    ["encoded traversal", '<img src="%2e%2e/%2e%2e/logo.png"/>'],
    ["base", '<base href="https://example.org/"/>'],
    ["active link", '<a href="javascript:void(0)">Salir</a>'],
    ["redirect", '<meta http-equiv="refresh" content="3"/>'],
    ["external import", '<style>@import "https://example.org/s.css"</style>'],
  ])("rejects %s even on another chapter", async (_, node) => {
    const book = await alter(await sample(), { "EPUB/part2.xhtml": text => text.replace("</body>",node + "</body>") })
    await expect(open(book)).rejects.toThrow("unsafe")
  })
  it("fails closed on encryption, duplicate spine entries, bad destinations and unsupported declarations", async () => {
    const input = await sample()
    await expect(open(await alter(input, {}, { "META-INF/encryption.xml": "<encrypted/>" }))).rejects.toThrow("protected")
    await expect(open(await alter(input, {}, { "EPUB/extra.xhtml": "<html/>" }))).rejects.toThrow("unsafe")
    await expect(open(await alter(input, { "EPUB/book.opf": text => text.replace('idref="part1"', 'idref="part2"') }))).rejects.toThrow("invalidEpub")
    await expect(open(await alter(input, { "EPUB/nav.xhtml": text => text.replace("#chapter-1", "#missing") }))).rejects.toThrow("invalidEpub")
    await expect(open(await alter(input, { "EPUB/part1.xhtml": text => text.replace("<!DOCTYPE html>", '<!DOCTYPE html SYSTEM "urn:unsupported">') }))).rejects.toThrow("unsafe")
  })
  it("preserves the snapshot and lets a failed change be corrected", async () => {
    const input = await sample()
    const doc = await open(input)
    new Uint8Array(input).fill(0)
    await expect(doc.save(new Map([[0,""]]))).rejects.toThrow("invalidValue")
    await expect(doc.save(new Map([[2," "]]))).rejects.toThrow("invalidValue")
    await expect(doc.save(new Map([[0,"Agua y arena"]]))).rejects.toThrow("noContent")
    const next = await open(await bytes(await doc.save(new Map([[0,"Nuevo libro"]]))))
    expect(next.blocks[0].text).toBe("Nuevo libro")
    expect(doc.blocks[0].text).toBe("Agua y arena")
  })
})
