import assert from "node:assert/strict"
import { createRequire } from "node:module"
import path from "node:path"
import { test } from "node:test"

// CI resolves the frontend and server locks independently. Exercise their
// actual CommonJS call sites, including Cheerio's two different HTML parsers.
for (const folder of [".", "backend"]) {
  const load = createRequire(path.resolve(folder, "package.json"))
  const label = folder === "." ? "frontend" : "backend"

  test(label + " extracts source links from streamed HTML and parses XML", async () => {
    const cheerio = load("cheerio")
    const html = '<article><a href="/sol?q=per%C3%BA&amp;area=sur">Energía &amp; clima</a></article>'
    const $: any = await new Promise((resolve, reject) => {
      const input = cheerio.stringStream({}, (err: Error | null, value: unknown) =>
        err ? reject(err) : resolve(value))
      input.on("error", reject)
      input.write(html.slice(0, 25))
      input.end(html.slice(25))
    })
    const link = $("article").find("a[href]").first()
    assert.equal(link.text(), "Energía & clima")
    assert.equal(link.attr("href"), "/sol?q=per%C3%BA&area=sur")
    assert.match($.html(link), /Energía &amp; clima/)
    const xml = cheerio.load("<root><Title>Costos &amp; ventas</Title></root>", { xml: true })
    assert.equal(xml("root > Title").text(), "Costos & ventas")
    assert.equal(xml("title").length, 0)
    const client = load("axios").create({ baseURL: "https://fuentes.example.test" })
    assert.equal(client.getUri({ url: link.attr("href") }), "https://fuentes.example.test/sol?q=per%C3%BA&area=sur")
  })

  test(label + " reads a generated Word document without mutating the source", async () => {
    const { Document, Packer, Paragraph } = load("docx")
    const text = "Informe de prueba · Lima & Cusco"
    const doc = new Document({ sections: [{ children: [new Paragraph(text), new Paragraph(text)] }] })
    const buffer = await Packer.toBuffer(doc)
    const before = Buffer.from(buffer)
    const mammoth = load("mammoth")
    const result = await mammoth.extractRawText({ buffer })
    assert.deepEqual(result.value.trim().split(/\n+/), [text, text])
    const rendered = await mammoth.convertToHtml({ buffer })
    const $ = load("cheerio").load(rendered.value)
    assert.deepEqual($("p").toArray().map((node: unknown) => $(node).text()), [text, text])
    assert.deepEqual(buffer, before)
  })
}
