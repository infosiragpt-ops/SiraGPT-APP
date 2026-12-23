import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { Document, Footer, FootnoteReferenceRun, Header, Packer, Paragraph, Table, TableCell, TableRow, TextRun } from "docx"
import { changeComment, changeFootnote, editReview, freshReview } from "@/lib/documents/history"
import { editOffice } from "@/lib/documents/office"
import { prepareWordMerge, WORD_MERGE_LIMITS } from "@/lib/documents/word-merge"
import { all, first, REL, WORD } from "@/lib/documents/xml-package"

const path = "word/document.xml"
const data = '\uFEFFCódigo\tCiudad\tNombre\r\n007\tSol <Norte>\t"Ana ""QA"" & Eva"\r\n010\tSur\tMía 🌙\r\n'

function bytes(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

async function sample() {
  const doc = new Document({
    creator: "QA",
    sections: [{
      headers: { default: new Header({ children: [new Paragraph("Sede {{Ciudad}}")] }) },
      footers: { default: new Footer({ children: [new Paragraph("Ref. {{ Código }}")] }) },
      children: [
        new Paragraph("Invitación"),
        new Paragraph({ children: [
          new TextRun("Para "), new TextRun({ text: "{{Nom", bold: true }), new TextRun({ text: "bre}}", bold: true }),
          new TextRun(" en "), new TextRun({ text: "{{Ciudad}}", italics: true }), new TextRun("."),
        ] }),
        new Paragraph({ children: [new TextRun("{{Nombre}} según el atlas"), new FootnoteReferenceRun(1), new TextRun(".")] }),
        new Table({ rows: [new TableRow({ children: [new TableCell({ children: [new Paragraph("{{Código}}")] })] })] }),
        new Paragraph("Revisar al final"),
      ],
    }],
    footnotes: { 1: { children: [new Paragraph("Atlas ficticio, p. 4.")] } },
  })
  return Uint8Array.from(await Packer.toBuffer(doc)).buffer
}

const text = (value: string) => "<w:r><w:t>" + value + "</w:t></w:r>"
const field = text("{{Nombre}}")
async function fixture(body = field, extra: Record<string, string> = {}) {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
  zip.file(path, '<w:document xmlns:w="' + WORD + '"><w:body><w:p>' + body + "</w:p><w:p>" + text("Pie") + "</w:p></w:body></w:document>")
  for (const [name, value] of Object.entries(extra)) zip.file(name, value)
  return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
}

describe("local DOCX template copies", () => {
  it("materializes current edits, resolves split and repeated fields by header, preserves styling and notes in each isolated copy", async () => {
    const file = await sample()
    const snapshot = file.slice(0)
    const doc = await editOffice("docx", file)
    const source = doc.wordTemplateBytes!()
    new Uint8Array(source).fill(0)
    expect(doc.wordTemplateBytes!()).toEqual(snapshot)

    let state = editReview(freshReview(), doc.blocks, new Map([[0, "Invitación revisada"]]))
    state = changeFootnote(state, doc.blocks, 2, doc.blocks[2].originalFootnotes![0], "Atlas ficticio, p. 8.")
    const comment = { start: 0, end: 7, text: "Control local" }
    state = changeComment(state, doc.blocks, 4, comment, comment.text)
    const template = await prepareWordMerge(await bytes(await doc.save(state.value, state.design)))
    expect(template.fields).toEqual(["Nombre", "Ciudad", "Código"])
    expect(template.occurrences).toBe(6)
    const batch = template.bind(data)
    expect(batch.count).toBe(2)
    expect(batch.preview(1).map(line => line.text)).toContain("Para Mía 🌙 en Sur.")
    expect(batch.preview(0).map(line => line.text)).toContain('Para Ana "QA" & Eva en Sol <Norte>.')
    expect(() => batch.preview(2)).toThrow("table")

    const progress: number[] = []
    const archive = await bytes(await batch.generate(undefined, count => progress.push(count)))
    const zip = await JSZip.loadAsync(archive, { checkCRC32: true })
    expect(Object.keys(zip.files)).toEqual(["001.docx", "002.docx"])
    expect(progress).toEqual([1, 2])
    for (const [name, person, city, code, absent] of [
      ["001.docx", 'Ana "QA" & Eva', "Sol <Norte>", "007", "Mía 🌙"],
      ["002.docx", "Mía 🌙", "Sur", "010", "Ana"],
    ]) {
      const output = await zip.file(name)!.async("arraybuffer")
      const reopened = await editOffice("docx", output)
      const values = reopened.blocks.map(block => block.text)
      expect(values).toEqual(expect.arrayContaining(["Invitación revisada", "Para " + person + " en " + city + ".",
        person + " según el atlas.", code, "Ref. " + code, "Sede " + city]))
      expect(values.join("")).not.toContain(absent)
      expect(reopened.blocks[2].originalFootnotes?.[0]).toMatchObject({
        end: (person + " según el atlas").length, text: "Atlas ficticio, p. 8.",
      })
      expect(reopened.blocks[4].originalComments).toEqual([comment])
      const inner = await JSZip.loadAsync(output, { checkCRC32: true })
      const xml = await inner.file(path)!.async("string")
      const main = new DOMParser().parseFromString(xml, "application/xml")
      const runs = all(all(main, WORD, "p")[1], WORD, "r")
      expect(runs.filter(r => first(r, WORD, "b")).map(r => r.textContent).join("")).toBe(person)
      expect(runs.filter(r => first(r, WORD, "i")).map(r => r.textContent).join("")).toBe(city)
      if (code === "007") expect(xml).toContain("Sol &lt;Norte&gt;")
      expect(xml).not.toContain("{{")
    }
    expect(file).toEqual(snapshot)
    expect(doc.wordTemplateBytes!()).toEqual(snapshot)
    expect(state.value.get(0)).toBe("Invitación revisada")
  }, 25_000)

  it("discards an interrupted batch, then regenerates from the same clean template with new data", async () => {
    const template = await prepareWordMerge(await fixture(field + text(" y ") + field))
    const controller = new AbortController()
    const batch = template.bind("Nombre\nUno\nDos")
    await expect(batch.generate(controller.signal, () => controller.abort())).rejects.toMatchObject({ name: "AbortError" })
    const next = template.bind("Nombre\nTres")
    expect(next.preview(0)[0].text).toBe("Tres y Tres")
    const zip = await JSZip.loadAsync(await bytes(await next.generate()), { checkCRC32: true })
    expect(Object.keys(zip.files)).toEqual(["001.docx"])
    expect((await editOffice("docx", await zip.file("001.docx")!.async("arraybuffer"))).blocks[0].text).toBe("Tres y Tres")
  })

  it("rejects incomplete, duplicated or excess TSV columns, controls, formulas, recursive input and oversized work", async () => {
    const template = await prepareWordMerge(await fixture(field + text("{{Código}}")))
    for (const [source, code] of [
      ["Nombre\tCódigo", "table"], ["Nombre\tCódigo\nUno", "table"], ["Nombre\nUno", "headers"],
      ["Nombre\tNombre\nUno\tDos", "headers"], ["Nombre\tCódigo\tExtra\nUno\tDos\tTres", "headers"],
      ["Nombre\tCódigo\nUno\t ", "cell"], ["Nombre\tCódigo\nUno\t{{Nombre}}", "cell"],
      ['Nombre\tCódigo\n"Uno\nDos"\tTres', "cell"], ["Nombre\tCódigo\nUno\t\u202eTexto", "cell"],
      ["Nombre\tCódigo\nUno\t\u0000", "table"], ["Nombre\tCódigo\nUno\t\ud800", "table"],
      ["Nombre\tCódigo\nUno\t =1+1", "formula"], ["Nombre\tCódigo\nUno\t＠valor", "formula"],
      ["Nombre\tCódigo\nUno\t" + "X".repeat(513), "limit"],
      ["Nombre\tCódigo" + "\nUno\tDos".repeat(21), "limit"],
    ]) expect(() => template.bind(source)).toThrow(code)
    expect(template.bind("Código\tNombre\n-100\tIris").preview(0)[0].text).toBe("Iris-100")
    await expect(prepareWordMerge(new ArrayBuffer(WORD_MERGE_LIMITS.sourceBytes + 1))).rejects.toThrow("limit")
    await expect(prepareWordMerge(await fixture(field.repeat(129)))).rejects.toThrow("limit")
    const material = Array.from({ length: 265_000 }, (_, i) => String(10_000_000 + i)).join("")
    const large = await prepareWordMerge(await fixture(field, { "word/media/local.bin": material }))
    expect(() => large.bind("Nombre" + "\nAna".repeat(20))).toThrow("limit")
  })

  it("requires unambiguous placeholders and refuses hidden, locked or unresolved copies of the same field", async () => {
    for (const [body, code] of [
      [text("Sin campos"), "noFields"], [text("{{Nombre}"), "template"], [text("{{}}"), "template"],
      [text("{{Nombre}}{{nombre}}"), "template"], [text("{{A + B}}"), "template"],
      ['<w:bookmarkStart w:id="2" w:name="R"/>' + field + '<w:bookmarkEnd w:id="2"/>', "protected"],
      [field + '</w:p><w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>{{Nombre}}</w:t></w:r>', "protected"],
      [field + '</w:p><w:p><w:sdt><w:sdtContent>' + text("{{Nom") + text("bre}}") + "</w:sdtContent></w:sdt>", "protected"],
      [field + '</w:p><w:p><w:hyperlink w:anchor="Otro">' + field + "</w:hyperlink>", "protected"],
      [field + '</w:p><w:p><w:r><w:instrText> MERGEFIELD Nombre </w:instrText></w:r>', "unsafe"],
      [field + '</w:p><w:p><w:fldSimple w:instr=" = 1+1 ">' + text("2") + "</w:fldSimple>", "unsafe"],
    ]) await expect(prepareWordMerge(await fixture(body))).rejects.toThrow(code)
    const comment = '<w:comments xmlns:w="' + WORD + '"><w:comment w:id="1"><w:p>' +
      text("&#123;&#123;Nombre&#125;&#125;") + "</w:p></w:comment></w:comments>"
    await expect(prepareWordMerge(await fixture(field, { "word/comments.xml": comment }))).rejects.toThrow("protected")
    const settings = '<w:settings xmlns:w="' + WORD + '"><w:trackRevisions/></w:settings>'
    await expect(prepareWordMerge(await fixture(field, { "word/settings.xml": settings }))).rejects.toThrow("protected")
    const rels = '<Relationships xmlns="' + REL + '"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" ' +
      'Target="https://example.invalid/" TargetMode="External"/></Relationships>'
    await expect(prepareWordMerge(await fixture(field, { "word/_rels/document.xml.rels": rels }))).rejects.toThrow("unsafe")
  })
})
