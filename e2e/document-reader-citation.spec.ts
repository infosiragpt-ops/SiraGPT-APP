import { expect, type Page, type TestInfo } from "@playwright/test"
import { execFile } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { promisify } from "node:util"
import { Document as WordDocument, FootnoteReferenceRun, Packer, Paragraph, TextRun } from "docx"
import JSZip from "jszip"
import ExcelJS from "exceljs"
import { test, workspace } from "./helpers/workspace-http"
import { download } from "./helpers/document-studio"
import { createDeck } from "../lib/documents/slides"

test.use({ locale: "es-PE" })

async function sample() {
  return Packer.toBuffer(new WordDocument({
    sections: [{ children: [
      new Paragraph({ children: [new TextRun("Registro inicial"), new FootnoteReferenceRun(1)] }),
      new Paragraph({ children: [
        new TextRun("Norte y "), new TextRun({ text: "Norte", bold: true }), new TextRun(" al cierre."),
      ] }),
    ] }],
    footnotes: { 1: { children: [new Paragraph("Nota original.")] } },
  }))
}

async function choosePassages(page: Page, mobile: boolean) {
  await page.getByTestId("workspace-search").click()
  const reader = page.getByTestId("workspace-reader")
  const address = reader.getByRole("textbox")
  await address.fill("energía comparada")
  await address.press("Enter")
  const pins = reader.getByTestId("reader-pin")
  await expect(pins).toHaveCount(3)
  await pins.first().click()
  await pins.nth(1).click()
  await reader.getByRole("button", { name: "Revisar fuentes" }).click()
  await reader.getByTestId("reader-compare").click()
  const compare = page.getByTestId("reader-comparison")
  await expect(compare.getByTestId("compare-coverage")).toHaveText("2 páginas leídas · 1 parcial")
  const panels = compare.getByTestId("comparison-page")
  for (const number of [2, 4]) {
    await panels.first().getByRole("button", { name: "Citar pasaje " + number }).click()
  }
  if (mobile) await compare.locator(".read-tabs button").nth(1).click()
  await panels.nth(1).getByRole("button", { name: "Citar pasaje 3" }).click()
  await compare.getByTestId("open-reading-notes").click()
  const notes = compare.getByTestId("reader-notes")
  const repeated = "La energía aumentó un 12 %."
  await expect(notes.locator("blockquote")).toHaveText([repeated, repeated, "=SUM(50,2)"])
  const quote = notes.getByTestId("reader-quote").nth(mobile ? 2 : 1)
  await quote.getByRole("textbox").fill("Solo para el cuaderno")
  await expect(quote).toContainText(mobile ? "=SUM(50,2)" : repeated)
  return quote
}

async function inspectCitedSlides(page: Page, a: JSZip, b: JSZip, quote: string) {
  const parts = (zip: JSZip) => Object.keys(zip.files).filter(file => !zip.files[file].dir).sort()
  const names = parts(a)
  expect(parts(b)).toEqual(names)
  const targets = ["ppt/presentation.xml", ...[1, 2, 3].map(n => "ppt/notesSlides/notesSlide" + n + ".xml")]
  // The third slide did not move. Its notes must also match byte for byte.
  const editable = new Set(targets.slice(0, 3))
  for (const file of names) {
    if (editable.has(file)) continue
    expect((await b.file(file)!.async("nodebuffer")).equals(await a.file(file)!.async("nodebuffer")), file).toBe(true)
  }

  // XML serialization can reorder namespace declarations. Derive the entire
  // expected trees from the original, allowing only the move, fields and quote.
  const read = (zip: JSZip) => Promise.all(targets.map(file => zip.file(file)!.async("string")))
  const checks = await page.evaluate(({ before, after, quote }) => {
    const parse = (xml: string) => {
      const doc = new DOMParser().parseFromString(xml, "application/xml")
      if (doc.querySelector("parsererror")) throw Error("Invalid slide or notes XML")
      return doc
    }
    const one = (parent: Document | Element, tag: string) => {
      const nodes = parent.getElementsByTagName(tag)
      if (nodes.length !== 1) throw Error("Expected one " + tag)
      return nodes[0]
    }
    const expected = before.map(parse)
    const list = one(expected[0], "p:sldIdLst")
    const ids = Array.from(list.children)
    if (ids.length !== 3) throw Error("Unexpected slide count")
    const order = [2, 1, 3]
    const start = Number(expected[0].documentElement.getAttribute("firstSlideNum") ?? "1")
    for (const [position, original] of order.entries()) {
      list.appendChild(ids[original - 1])
      const field = one(expected[original], "a:fld")
      const value = one(field, "a:t")
      if (field.getAttribute("type") !== "slidenum" || value.textContent !== String(start + original - 1))
        throw Error("Unexpected source slide number")
      value.textContent = String(start + position)
    }
    const notes = expected[2]
    const bodies = Array.from(notes.getElementsByTagName("p:sp")).filter(shape =>
      shape.getElementsByTagName("p:ph")[0]?.getAttribute("type") === "body")
    if (bodies.length !== 1) throw Error("Expected one speaker note body")
    const body = one(bodies[0], "p:txBody")
    const node = (name: string) => notes.createElementNS("http://schemas.openxmlformats.org/drawingml/2006/main", name)
    for (const line of quote.split("\n")) {
      body.appendChild(node("a:p")).appendChild(node("a:r")).appendChild(node("a:t")).textContent = line
    }
    const compare = (saved: string[]) => expected.map((doc, i) =>
      doc.documentElement.isEqualNode(parse(saved[i]).documentElement))
    // Negative control: restoring the old, uncited note would leave its number stale.
    const stale = after.slice()
    stale[1] = before[1]
    return { exact: compare(after), stale: compare(stale) }
  }, { before: await read(a), after: await read(b), quote })
  checks.exact.forEach((exact, i) => expect(exact, targets[i]).toBe(true))
  expect(checks.stale).toEqual([true, false, true, true])
}

async function inspectWord(info: TestInfo, data: Buffer, expected: string, earlier?: string) {
  const zip = await JSZip.loadAsync(data, { checkCRC32: true })
  const main = await zip.file("word/document.xml")!.async("string")
  const notes = await zip.file("word/footnotes.xml")!.async("string")
  expect(main.match(/<w:footnoteReference\b/g)).toHaveLength(earlier ? 3 : 2)
  expect(main).not.toContain("Pasaje")
  expect(notes).toContain("Nota original.")
  expect(notes).not.toContain("Solo para el cuaderno")
  expect(notes).toContain(expected.replaceAll("&", "&amp;"))
  if (earlier) expect(notes).toContain(earlier.replaceAll("&", "&amp;"))
  if (process.env.SIRA_TEST_LIBREOFFICE !== "1") return
  // Use an independent package reader. python-docx exposes native footnotes
  // as an OPC part and preserves the marker in the paragraph XML.
  const name = info.outputPath("cita.docx")
  await writeFile(name, data)
  const { stdout } = await promisify(execFile)("python3", ["-IB", "-c", `
import sys
from docx import Document
from docx.oxml import parse_xml
from docx.oxml.ns import qn
doc = Document(sys.argv[1])
assert [p.text for p in doc.paragraphs] == ["Registro inicial", "Norte y Norte al cierre."]
part = next(p for p in doc.part.package.parts if str(p.partname) == "/word/footnotes.xml")
notes = {item.get(qn("w:id")): "".join(t.text or "" for t in item.iter(qn("w:t")))
         for item in parse_xml(part.blob).iter(qn("w:footnote"))}
markers = []
for paragraph in doc.paragraphs:
    text = ""
    for node in paragraph._p.iter():
        if node.tag == qn("w:t"):
            text += node.text or ""
        if node.tag == qn("w:footnoteReference"):
            markers.append((text, notes[node.get(qn("w:id"))]))
extra = [("Norte", sys.argv[3])] if len(sys.argv) == 4 else []
assert markers == [("Registro inicial", "Nota original."), *extra, ("Norte y Norte", sys.argv[2])]
assert any(r.bold and r.text == "Norte" for r in doc.paragraphs[1].runs)
print("OK")
`, name, expected, ...(earlier ? [earlier] : [])], { timeout: 20_000, env: { NODE_ENV: "test", PATH: process.env.PATH, LANG: "C.UTF-8", HOME: info.outputDir } })
  expect(stdout.trim()).toBe("OK")
}

test("restores both complete repeated Word selections beside an existing note at 320", async ({ page, local }, info) => {
  await page.setViewportSize({ width: 320, height: 690 })
  const { editor, uploads, errors, sent } = await workspace(page, local.api)
  await editor.fill("Borrador privado")
  await editor.blur()
  const quote = await choosePassages(page, true)
  const reads = () => local.events.filter(e => e.read).map(e => e.read)
  const before = reads()
  const source = await Packer.toBuffer(new WordDocument({
    sections: [{ children: [new Paragraph({ children: [
      new TextRun("Origen"), new FootnoteReferenceRun(1), new TextRun(". Río "),
      new TextRun({ text: "Claro", bold: true }), new TextRun(" y Río Claro."),
    ] })] }],
    footnotes: { 1: { children: [new Paragraph("Nota original.")] } },
  }))
  const original = Buffer.from(source)
  const chooser = page.waitForEvent("filechooser")
  await quote.getByTestId("reader-cite-word").click()
  await (await chooser).setFiles({ name: "Original.docx", buffer: source, mimeType: "application/octet-stream" })
  const studio = page.getByTestId("document-studio")
  const input = studio.getByTestId("studio-revision")
  const modal = page.getByTestId("footnote-editor")
  const list = studio.getByTestId("footnote-list")
  await expect(list.locator("p")).toHaveText(["Nota original."])
  const expected = ["Nota original."]
  for (const [start, number] of [[20, 2], [8, 1]]) {
    await expect(modal).toBeHidden()
    await expect(input).toHaveValue("Origen. Río Claro y Río Claro.")
    await input.evaluate((field: HTMLTextAreaElement, start) => {
      field.focus()
      field.setSelectionRange(start, start + 9)
    }, start)
    await studio.getByTestId("add-footnote").click()
    await expect(modal.getByTestId("footnote-context").locator("mark")).toHaveText("Río Claro")
    await modal.getByTestId("footnote-citations").selectOption(String(number))
    await modal.getByTestId("footnote-use-citation").click()
    expected[number] = await modal.getByTestId("footnote-body").inputValue()
    expect(expected[number]).toContain("Pasaje " + (number === 1 ? 2 : 4))
    await modal.getByTestId("footnote-save").click()
  }
  await expect(list.locator("p")).toHaveText(expected)
  const copy = await download(page)
  await writeFile(info.outputPath("Original.docx"), original)
  await writeFile(info.outputPath("Copia.docx"), copy.buffer)
  const result = await JSZip.loadAsync(copy.buffer, { checkCRC32: true })
  const main = await result.file("word/document.xml")!.async("string")
  const notes = await result.file("word/footnotes.xml")!.async("string")
  expect(main.match(/<w:footnoteReference\b/g)).toHaveLength(3)
  expect(main.match(/<w:bookmarkStart\b/g)).toHaveLength(2)
  expect(main.match(/<w:bookmarkEnd\b/g)).toHaveLength(2)
  expect(notes).not.toMatch(/Solo para el cuaderno|=SUM\(50,2\)|Fuente \[2\]/)
  await studio.getByTestId("studio-picker").setInputFiles(copy)
  await expect(studio.getByTestId("reader-citation-guide")).toHaveCount(0)
  await expect(list.locator("p")).toHaveText(expected)
  for (const [i, start] of [8, 20].entries()) {
    const locate = list.getByTestId("footnote-locate").nth(i + 1)
    await expect(locate).toHaveText("Río Claro")
    await expect(locate).toHaveAccessibleName(new RegExp("Nota " + (i + 2) + " de 3"))
    await expect(locate).toHaveAccessibleDescription(i ? /Río Claro y\s*‹Río Claro›/ : /‹Río Claro›\s*y Río Claro/)
    await locate.click()
    await expect.poll(() => input.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd]))
      .toEqual([start, start + 9])
  }
  await studio.getByTestId("open-footnotes").click()
  const index = page.getByTestId("footnote-index")
  await index.getByRole("searchbox").fill("Pasaje 2")
  const target = index.getByRole("button", { name: /Nota 2 de 3/ })
  await expect(target).toHaveAccessibleName(/‹Río Claro›\s*y Río Claro/)
  expect(await index.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await target.press("Enter")
  await expect(input).toBeFocused()
  await expect.poll(() => input.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd]))
    .toEqual([8, 17])
  await page.screenshot({ path: info.outputPath("intervalos.png"), animations: "disabled" })
  expect(source.equals(original)).toBe(true)
  await expect(editor).toHaveValue("Borrador privado")
  expect(reads()).toEqual(before)
  expect(sent("/ai/generate")).toEqual([])
  expect(uploads).toEqual([])
  expect(errors).toEqual([])
})

for (const width of [1366, 320]) {
  test("cites the selected reading at the second occurrence in a local Word copy at " + width, async ({ page, local }, info) => {
    const mobile = width === 320
    await page.setViewportSize({ width, height: mobile ? 690 : 900 })
    const { editor, uploads, errors } = await workspace(page, local.api)
    await editor.fill("Mi borrador sin enviar")
    await editor.blur()
    const quote = await choosePassages(page, mobile)
    const reads = () => local.events.filter(e => e.read).map(e => e.read)
    const before = reads()
    expect(before).toHaveLength(2)
    const writes: string[] = []
    page.on("request", request => {
      const path = new URL(request.url()).pathname
      if (/^\/api\/(?:chats|files|ai\/generate|agent|memory|documents)(?:\/|$)/.test(path) &&
          !["GET", "HEAD", "OPTIONS"].includes(request.method())) writes.push(path)
    })
    const studio = page.getByTestId("document-studio")
    async function choose(buffer: Buffer) {
      const event = page.waitForEvent("filechooser")
      await quote.getByTestId("reader-cite-word").click()
      await (await event).setFiles({ name: "Balance.docx", buffer, mimeType: "application/octet-stream" })
    }
    await choose(Buffer.from("No es un documento Word"))
    await expect(quote.getByRole("alert")).toBeVisible()
    await expect(studio).toHaveCount(0)
    const file = await sample()
    const original = Buffer.from(file)
    await choose(file)
    const guide = studio.getByTestId("reader-citation-guide")
    await expect(guide).toBeVisible()
    await guide.locator("summary").click()
    const noteBody = await guide.locator("p").innerText()
    expect(noteBody).not.toContain("Solo para el cuaderno")
    expect(noteBody).toContain(mobile ? "Fuente [2]" : "Fuente [1]")
    expect(noteBody).toContain(mobile ? "Pasaje 3" : "Pasaje 4")
    expect(noteBody).not.toContain("Pasaje 2")
    expect(noteBody).toContain(mobile ? "=SUM(50,2)" : "La energía aumentó un 12 %.")
    expect(noteBody).toContain(mobile ? "Lectura parcial" : "Texto recuperado")
    expect(noteBody).toContain(mobile ? "https://campo.example.org/informe?mes=6&zona=sur" : "https://atlas.example.org/sol")
    await guide.locator("summary").click()
    const modal = page.getByTestId("footnote-editor")
    const use = modal.getByTestId("footnote-use-citation")
    const body = modal.getByTestId("footnote-body")
    const list = studio.getByTestId("footnote-list")
    await list.getByTestId("footnote-change").click()
    await expect(use).toHaveCount(0)
    await expect(body).toHaveValue("Nota original.")
    await body.press("Escape")
    const block = studio.locator('[data-block-index="1"]')
    await block.click()
    const input = studio.getByTestId("studio-revision")
    await expect(input).toHaveValue("Norte y Norte al cierre.")
    await input.evaluate((field: HTMLTextAreaElement) => { field.focus(); field.setSelectionRange(8, 13) })
    await studio.getByTestId("add-footnote").click()
    await expect(modal.getByTestId("footnote-context")).toContainText("Norte y Norte✱ al cierre.")
    await expect(body).toHaveValue("")
    await body.fill("Nota propia")
    await expect(use).toHaveCount(0)
    await body.fill("")
    await use.click()
    await expect(body).toHaveValue(noteBody)
    await expect(use).toHaveCount(0)
    await expect(body).toBeFocused()
    expect(await modal.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await modal.getByTestId("footnote-save").click()
    await expect(list.locator("p")).toHaveText(noteBody)
    await studio.getByRole("button", { name: "Deshacer", exact: true }).click()
    await expect(list).toHaveCount(0)
    await studio.getByRole("button", { name: "Rehacer", exact: true }).click()
    await expect(list.locator("p")).toHaveText(noteBody)
    const copy = await download(page)
    await inspectWord(info, copy.buffer, noteBody)
    await studio.getByTestId("studio-picker").setInputFiles(copy)
    await expect(guide).toHaveCount(0)
    await expect(list).toContainText("Nota original.")
    await block.click()
    await expect(list.locator("p")).toHaveText(noteBody)
    await list.getByTestId("footnote-locate").click()
    await expect.poll(() => input.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd]))
      .toEqual([8, 13])
    await expect(editor).toHaveValue("Mi borrador sin enviar")
    expect(file.equals(original)).toBe(true)
    expect(reads()).toEqual(before)
    expect(writes).toEqual([])
    expect(uploads).toEqual([])
    expect(errors).toEqual([])
  })

  test("reviews two notebook passages in the same Word copy without reopening between notes at " + width, async ({ page, local }, info) => {
    const mobile = width === 320
    await page.setViewportSize({ width, height: mobile ? 690 : 900 })
    const { editor, uploads, errors } = await workspace(page, local.api)
    await editor.fill("Borrador privado")
    await editor.blur()
    const quote = await choosePassages(page, mobile)
    const reads = () => local.events.filter(e => e.read).map(e => e.read)
    const before = reads()
    expect(before).toHaveLength(2)
    const writes: string[] = []
    page.on("request", request => {
      const path = new URL(request.url()).pathname
      if (/^\/api\/(?:chats|files|ai\/generate|agent|memory|documents)(?:\/|$)/.test(path) &&
          !["GET", "HEAD", "OPTIONS"].includes(request.method())) writes.push(path)
    })
    const file = await sample()
    const original = Buffer.from(file)
    await writeFile(info.outputPath("Original.docx"), original)
    const chooser = page.waitForEvent("filechooser")
    await quote.getByTestId("reader-cite-word").click()
    await (await chooser).setFiles({ name: "Original.docx", buffer: file, mimeType: "application/octet-stream" })
    const studio = page.getByTestId("document-studio")
    const block = studio.locator('[data-block-index="1"]')
    await block.click()
    const input = studio.getByTestId("studio-revision")
    const modal = page.getByTestId("footnote-editor")
    const select = modal.getByTestId("footnote-citations")
    const preview = modal.getByTestId("footnote-citation-preview")
    const body = modal.getByTestId("footnote-body")
    const use = modal.getByTestId("footnote-use-citation")
    const save = modal.getByTestId("footnote-save")
    const rows = studio.getByTestId("footnote-list").locator("p")
    async function noteAt(start: number) {
      await expect(modal).toBeHidden()
      await expect(input).toHaveValue("Norte y Norte al cierre.")
      await input.evaluate((field: HTMLTextAreaElement, start) => {
        field.focus()
        field.setSelectionRange(start, start + 5)
      }, start)
      await studio.getByTestId("add-footnote").click()
      await expect(body).toHaveValue("")
      await expect(save).toBeDisabled()
      await expect(select).toHaveAccessibleName("Cita del cuaderno")
      await expect(select).toHaveValue(mobile ? "3" : "2")
      await expect(select.locator("option")).toHaveCount(3)
      await expect(select.locator("option").nth(2)).toContainText("Parcial")
      await expect(preview).toContainText(mobile ? "Pasaje 3" : "Pasaje 4")
      await expect(preview).not.toContainText("Solo para el cuaderno")
    }
    // Start at the second occurrence. An explicit cancel must not leave
    // a change or replace the initial notebook choice when opening again.
    await noteAt(8)
    await select.selectOption("1")
    await use.click()
    await modal.getByRole("button", { name: "Cancelar", exact: true }).click()
    await expect(studio.getByTestId("studio-download")).toBeDisabled()
    await expect(rows).toHaveCount(0)
    await noteAt(8)
    await use.click()
    const second = await body.inputValue()
    expect(second).toContain(mobile ? "Lectura parcial" : "Pasaje 4")
    await save.click()
    await expect(rows).toHaveText([second])

    await noteAt(0)
    await select.selectOption("1")
    await expect(preview).toContainText("Fuente [1]")
    await expect(preview).toContainText("Pasaje 2")
    await expect(preview).toContainText("La energía aumentó un 12 %.")
    await expect(body).toHaveValue("")
    expect(await modal.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath("selector.png"), animations: "disabled" })
    await use.click()
    const first = await body.inputValue()
    expect(first).toContain("Pasaje 2")
    expect(first).not.toBe(second)
    await save.click()
    await expect(rows).toHaveText([first, second])
    await studio.getByRole("button", { name: "Deshacer", exact: true }).click()
    await expect(rows).toHaveText([second])
    await studio.getByRole("button", { name: "Rehacer", exact: true }).click()
    await expect(rows).toHaveText([first, second])

    let asked = ""
    page.once("dialog", async question => {
      asked = question.message()
      await question.dismiss()
    })
    await studio.getByTestId("studio-attach").click()
    expect(asked).toContain("Se adjuntará al chat")
    await expect(studio).toBeVisible()
    const copy = await download(page)
    await writeFile(info.outputPath("Copia.docx"), copy.buffer)
    await inspectWord(info, copy.buffer, second, first)
    await studio.getByTestId("studio-picker").setInputFiles(copy)
    await expect(studio.getByTestId("reader-citation-guide")).toHaveCount(0)
    await expect(rows).toHaveText(["Nota original."])
    await block.click()
    await expect(rows).toHaveText([first, second])
    const jump = studio.getByTestId("footnote-locate")
    for (const [index, start] of [0, 8].entries()) {
      await jump.nth(index).click()
      await expect.poll(() => input.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd]))
        .toEqual([start, start + 5])
    }
    await page.screenshot({ path: info.outputPath("reapertura.png"), animations: "disabled" })
    await expect(editor).toHaveValue("Borrador privado")
    expect(file.equals(original)).toBe(true)
    expect(reads()).toEqual(before)
    expect(writes).toEqual([])
    expect(uploads).toEqual([])
    expect(errors).toEqual([])
  })

  test("inserts a reviewed, ordered bibliography of only cited sources into Word at " + width, async ({ page, local }, info) => {
    const mobile = width === 320
    await page.setViewportSize({ width, height: mobile ? 690 : 900 })
    const { editor, uploads, errors, sent } = await workspace(page, local.api)
    await editor.fill("Borrador privado")
    await editor.blur()
    const quote = await choosePassages(page, mobile)
    const reads = () => local.events.filter(e => e.read).map(e => e.read)
    const before = reads()
    const file = await sample()
    const original = Buffer.from(file)
    const chooser = page.waitForEvent("filechooser")
    await quote.getByTestId("reader-cite-word").click()
    await (await chooser).setFiles({ name: "Original.docx", buffer: file, mimeType: "application/octet-stream" })
    const studio = page.getByTestId("document-studio")
    const input = studio.getByTestId("studio-revision")
    await studio.locator('[data-block-index="1"]').click()
    const modal = page.getByTestId("footnote-editor")
    const trigger = studio.getByTestId("bibliography-review")
    await expect(trigger).toHaveCount(0)
    for (const [start, end, number] of [[8, 13, 1], [0, 5, 3], [17, 23, 2]]) {
      await expect(modal).toBeHidden()
      await expect(input).toHaveValue("Norte y Norte al cierre.")
      await input.evaluate((field: HTMLTextAreaElement, [a, b]) => {
        field.focus()
        field.setSelectionRange(a, b)
      }, [start, end])
      await studio.getByTestId("add-footnote").click()
      await modal.getByTestId("footnote-citations").selectOption(String(number))
      await modal.getByTestId("footnote-use-citation").click()
      await modal.getByTestId("footnote-save").click()
    }
    await expect(trigger).toHaveAccessibleName("Revisar bibliografía · 2")
    await trigger.click()
    const dialog = page.getByTestId("bibliography")
    const rows = dialog.getByTestId("bibliography-rows").getByRole("listitem")
    await expect(rows).toHaveCount(2)
    await expect(rows.nth(0)).toContainText("[2] Mediciones del litoral sur · Lectura parcial")
    await expect(rows.nth(1)).toContainText("[1] Energía solar en la costa")
    await expect(dialog).not.toContainText("Solo para el cuaderno")
    await dialog.getByRole("button", { name: "Cancelar" }).click()
    await expect(studio.getByTestId("bibliography-existing")).toHaveCount(0)
    await trigger.click()
    await dialog.getByRole("combobox", { name: "Orden de las fuentes" }).selectOption("title")
    await expect(rows.nth(0)).toContainText("[1] Energía solar en la costa")
    await expect(rows.nth(1)).toContainText("[2] Mediciones del litoral sur")
    const references = await rows.allTextContents()
    for (const item of [dialog, dialog.locator(".footnote-editor")]) {
      expect(await item.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    }
    await page.screenshot({ path: info.outputPath("bibliografia.png"), animations: "disabled" })
    await dialog.getByTestId("bibliography-insert").click()
    const existing = studio.getByTestId("bibliography-existing")
    await expect(existing).toBeVisible()
    await expect(trigger).toHaveCount(0)
    await studio.getByRole("button", { name: "Deshacer", exact: true }).click()
    await expect(trigger).toBeVisible()
    await studio.getByRole("button", { name: "Rehacer", exact: true }).click()
    await expect(existing).toBeVisible()
    const copy = await download(page)
    const output = info.outputPath("Bibliografia.docx")
    await writeFile(info.outputPath("Original.docx"), original)
    await writeFile(output, copy.buffer)
    const zip = await JSZip.loadAsync(copy.buffer, { checkCRC32: true })
    const main = await zip.file("word/document.xml")!.async("string")
    expect(main.match(/<w:tbl>/g)).toHaveLength(1)
    expect(main.match(/<w:footnoteReference\b/g)).toHaveLength(4)
    expect(main).not.toMatch(/Solo para el cuaderno|Borrador privado|<w:hyperlink|<w:instrText/)
    expect(main).toContain("Fuentes citadas")
    for (const reference of references) expect(main).toContain(reference.replaceAll("&", "&amp;"))
    if (process.env.SIRA_TEST_LIBREOFFICE === "1") {
      const { stdout } = await promisify(execFile)("python3", ["-IB", "-c", `
import sys
from docx import Document
d = Document(sys.argv[1])
assert len(d.tables)==1 and len(d.tables[0].columns)==1
assert [row.cells[0].text for row in d.tables[0].rows] == ["Fuentes citadas", *sys.argv[2:]]
assert [p.text for p in d.paragraphs if p.text] == ["Registro inicial", "Norte y Norte al cierre."]
assert any(r.bold and r.text=="Norte" for r in d.paragraphs[1].runs)
print("OK")
`, output, ...references], { timeout: 20_000, env: { NODE_ENV: "test", PATH: process.env.PATH, LANG: "C.UTF-8", HOME: info.outputDir } })
      expect(stdout.trim()).toBe("OK")
    }
    await studio.getByTestId("studio-picker").setInputFiles(copy)
    await expect(studio.getByTestId("reader-citation-guide")).toHaveCount(0)
    await expect(trigger).toHaveCount(0)
    await expect(studio.getByTestId("bibliography-existing")).toHaveCount(0)
    expect(file.equals(original)).toBe(true)
    await expect(editor).toHaveValue("Borrador privado")
    expect(reads()).toEqual(before)
    expect(sent("/ai/generate")).toEqual([])
    expect(uploads).toEqual([])
    expect(errors).toEqual([])
  })

  test("appends a reviewed quotation to the same PowerPoint slide across reorder at " + width, async ({ page, local }, info) => {
    const mobile = width === 320
    await page.setViewportSize({ width, height: mobile ? 690 : 900 })
    const { editor, uploads, errors, sent } = await workspace(page, local.api)
    await editor.fill("Borrador privado")
    await editor.blur()
    const quote = await choosePassages(page, mobile)
    const reads = () => local.events.filter(e => e.read).map(e => e.read)
    const before = reads()
    expect(before).toHaveLength(2)
    const prior = "Inicio\n\nPausa"
    const outline = "# Norte\n- Registro\n:::notes\nNota inicial\n---\n# Norte\n- Registro\n:::notes\n" + prior + "\n---\n# Final"
    const input = Buffer.from(await (await createDeck(outline)).arrayBuffer())
    const original = Buffer.from(input)
    const event = page.waitForEvent("filechooser")
    await quote.getByTestId("reader-cite-slides").click()
    await (await event).setFiles({ name: "Balance.pptx", buffer: input, mimeType: "application/octet-stream" })
    const studio = page.getByTestId("document-studio")
    const guide = studio.getByTestId("reader-citation-guide")
    await expect(guide).toContainText("Notas del presentador")
    const order = studio.getByTestId("slide-order")
    await order.locator('[data-slide-id="1"]').click()
    const toggle = studio.getByTestId("speaker-toggle")
    await toggle.click()
    const text = studio.getByTestId("speaker-text")
    const append = studio.getByTestId("speaker-use-citation")
    const select = studio.getByTestId("speaker-citations")
    const preview = studio.getByTestId("speaker-citation-preview")
    await expect(text).toHaveValue(prior)
    await expect(append).toHaveAccessibleName("Añadir cita a la diapositiva 2")
    await expect(select).toHaveValue(mobile ? "3" : "2")
    await expect(preview).toContainText(mobile ? "Lectura parcial" : "Pasaje 4")
    const expected = await preview.locator("p").first().textContent()
    expect(expected).not.toContain("Solo para el cuaderno")
    await select.selectOption("1")
    await expect(preview).toContainText("Pasaje 2")
    await expect(text).toHaveValue(prior)
    await expect(studio.getByTestId("studio-download")).toBeDisabled()
    await toggle.click()
    await expect(text).toHaveCount(0)
    await order.getByTestId("slide-earlier").click()
    await toggle.click()
    await expect(append).toHaveAccessibleName("Añadir cita a la diapositiva 1")
    await select.selectOption(mobile ? "3" : "2")
    await expect(text).toHaveValue(prior)
    await append.scrollIntoViewIfNeeded()
    expect(await studio.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath("notas-previas.png"), animations: "disabled" })
    await append.click()
    const result = prior + "\n" + expected
    await expect(text).toHaveValue(result)
    await expect(append).toBeDisabled()
    await studio.getByRole("button", { name: "Deshacer", exact: true }).click()
    await expect(text).toHaveValue(prior)
    await expect(append).toBeEnabled()
    await studio.getByRole("button", { name: "Rehacer", exact: true }).click()
    await expect(text).toHaveValue(result)
    let asked = ""
    page.once("dialog", async question => {
      asked = question.message()
      await question.dismiss()
    })
    await studio.getByTestId("studio-attach").click()
    expect(asked).toContain("notas del presentador")
    const copy = await download(page)
    const output = info.outputPath("Copia.pptx")
    await writeFile(info.outputPath("Original.pptx"), original)
    await writeFile(output, copy.buffer)
    const a = await JSZip.loadAsync(original), b = await JSZip.loadAsync(copy.buffer, { checkCRC32: true })
    await inspectCitedSlides(page, a, b, expected!)
    const note = await b.file("ppt/notesSlides/notesSlide2.xml")!.async("string")
    expect(note).not.toContain("Solo para el cuaderno")
    expect(note).toContain(expected!.replaceAll("&", "&amp;"))
    if (process.env.SIRA_TEST_LIBREOFFICE === "1") {
      const checked = await promisify(execFile)("python3", ["-IB", "-c", `
from pptx import Presentation
import sys
deck = Presentation(sys.argv[1])
assert len(deck.slides) == 3
notes = [slide.notes_slide.notes_text_frame.text for slide in deck.slides]
assert notes == [sys.argv[2], "Nota inicial", ""], notes
for position, slide in enumerate(deck.slides, 1):
    assert slide.notes_slide.element.xpath('.//a:fld[@type="slidenum"]/a:t/text()') == [str(position)]
assert all("Fuente [" not in shape.text for slide in deck.slides for shape in slide.shapes if shape.has_text_frame)
print("OK")
`, output, result], { timeout: 20_000, env: { NODE_ENV: "test", HOME: info.outputDir, PATH: process.env.PATH, LANG: "C.UTF-8" } })
      expect(checked.stdout.trim()).toBe("OK")
    }
    await studio.getByTestId("studio-picker").setInputFiles(copy)
    await expect(guide).toHaveCount(0)
    await toggle.click()
    await expect(text).toHaveValue(result)
    await expect(append).toHaveCount(0)
    await order.locator('[data-slide-id="1"]').click()
    await toggle.click()
    await expect(text).toHaveValue("Nota inicial")
    await expect(editor).toHaveValue("Borrador privado")
    expect(input.equals(original)).toBe(true)
    expect(reads()).toEqual(before)
    expect(uploads).toEqual([])
    expect(sent("/ai/generate")).toEqual([])
    expect(errors).toEqual([])
  })

  test("adds only checked public quotations as a reversible native sheet at " + width, async ({ page, local }, info) => {
    const mobile = width === 320
    await page.setViewportSize({ width, height: mobile ? 690 : 900 })
    const { editor, uploads, errors, sent } = await workspace(page, local.api)
    await editor.fill("Borrador privado")
    await editor.blur()
    await choosePassages(page, mobile)
    const reads = () => local.events.filter(e => e.read).map(e => e.read)
    const before = reads()
    expect(before).toHaveLength(2)
    const source = new ExcelJS.Workbook()
    const data = source.addWorksheet("Datos")
    data.addRows([["Origen", "Doble"], [7, { formula: "A2*2", result: 14 }]])
    data.getCell("A2").numFmt = "0.000"
    source.addWorksheet("cItAs", { state: "hidden" }).getCell("A1").value = "Reserva"
    const input = Buffer.from(await source.xlsx.writeBuffer())
    const original = Buffer.from(input)
    const button = page.getByTestId("reader-cite-sheet")
    await expect(button).toHaveCount(1)
    const chooser = page.waitForEvent("filechooser")
    await button.click()
    await (await chooser).setFiles({ name: "Original.xlsx", buffer: input, mimeType: "application/octet-stream" })
    const panel = page.getByTestId("reader-sheet")
    const check = panel.getByTestId("reader-sheet-check")
    const select = (n: number) => panel.getByLabel("Incluir la cita " + n, { exact: true }).check()
    await expect(check).toBeDisabled()
    await select(3)
    await check.click()
    const preview = panel.getByTestId("reader-sheet-preview")
    await expect(preview.locator("dl")).toHaveCount(1)
    await expect(preview).toContainText("=SUM(50,2)")
    await expect(preview).toContainText("Lectura parcial")
    await select(2)
    const confirm = panel.getByTestId("reader-sheet-add")
    await expect(confirm).toHaveCount(0)
    await check.click()
    await expect(preview.locator("dl")).toHaveCount(2)
    await expect(preview).not.toContainText("Solo para el cuaderno")
    await expect(preview.locator("a")).toHaveCount(0)
    const rows = await preview.locator("dl").evaluateAll(nodes =>
      nodes.map(node => Array.from(node.querySelectorAll("dd"), item => item.textContent)))
    expect(rows[0].slice(0, 2)).toEqual(["2", "La energía aumentó un 12 %."])
    expect(rows[0][4]).toBe("4")
    expect(rows[1].slice(0, 2)).toEqual(["3", "=SUM(50,2)"])
    await confirm.scrollIntoViewIfNeeded()
    expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    expect(await panel.getByTestId("reader-sheet-preview").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath("citas.png"), animations: "disabled" })
    await confirm.click()
    const studio = page.getByTestId("document-studio")
    const tab = studio.getByLabel("Hoja de cálculo", { exact: true })
    const cell = studio.getByTestId("studio-revision")
    await expect(tab).toHaveValue("Citas 2")
    await expect(cell).toHaveValue("#")
    await studio.getByRole("button", { name: "Deshacer", exact: true }).click()
    await expect(cell).toHaveValue("Origen")
    await expect(studio.getByTestId("studio-download")).toBeDisabled()
    await studio.getByRole("button", { name: "Rehacer", exact: true }).click()
    await expect(tab).toHaveValue("Citas 2")
    await expect(cell).toHaveValue("#")
    let asked = ""
    page.once("dialog", async question => {
      asked = question.message()
      await question.dismiss()
    })
    await studio.getByTestId("studio-attach").click()
    expect(asked).toContain("3 hojas")
    expect(await studio.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath("libro.png"), animations: "disabled" })
    const copy = await download(page)
    const output = info.outputPath("Copia.xlsx")
    await writeFile(info.outputPath("Original.xlsx"), original)
    await writeFile(output, copy.buffer)
    const a = await JSZip.loadAsync(original), b = await JSZip.loadAsync(copy.buffer, { checkCRC32: true })
    for (const file of Object.keys(a.files)) {
      if (a.files[file].dir || ["xl/workbook.xml", "xl/_rels/workbook.xml.rels", "docProps/app.xml", "[Content_Types].xml"].includes(file)) continue
      expect((await b.file(file)!.async("nodebuffer")).equals(await a.file(file)!.async("nodebuffer")), file).toBe(true)
    }
    const xml = await b.file("xl/worksheets/sheet3.xml")!.async("string")
    expect(xml).not.toMatch(/Solo para el cuaderno|<(?:f|hyperlinks?)\b/)
    const result = new ExcelJS.Workbook()
    await result.xlsx.load(Uint8Array.from(copy.buffer).buffer)
    const added = result.getWorksheet("Citas 2")!
    expect(added.rowCount).toBe(3)
    for (const [index, fields] of rows.entries()) {
      expect(fields).toHaveLength(10)
      expect(fields.map((_, col) => added.getCell(index + 2, col + 1).value)).toEqual(fields)
    }
    if (process.env.SIRA_TEST_LIBREOFFICE === "1") {
      const checked = await promisify(execFile)("python3", ["-IB", "-c", `
from openpyxl import load_workbook
import sys
book = load_workbook(sys.argv[1])
assert book.sheetnames == ["Datos", "cItAs", "Citas 2"]
assert book["cItAs"].sheet_state == "hidden"
assert book["Datos"]["B2"].value == "=A2*2" and book["Datos"]["A2"].number_format == "0.000"
tab = book["Citas 2"]
assert tab.max_row == 3 and tab.max_column == 10
assert tab["B3"].value == "=SUM(50,2)" and tab["E2"].value == "4"
assert all(cell.data_type == "s" and cell.hyperlink is None for row in tab for cell in row)
print("OK")
`, output], { timeout: 20_000, env: { NODE_ENV: "test", HOME: info.outputDir, PATH: process.env.PATH, LANG: "C.UTF-8" } })
      expect(checked.stdout.trim()).toBe("OK")
    }
    await studio.getByTestId("studio-picker").setInputFiles(copy)
    await expect(tab).toHaveValue("Datos")
    await tab.selectOption("Citas 2")
    await expect(cell).toHaveValue("#")
    await expect(studio.getByRole("button", { name: "Deshacer", exact: true })).toBeDisabled()
    await expect(editor).toHaveValue("Borrador privado")
    expect(input.equals(original)).toBe(true)
    expect(reads()).toEqual(before)
    expect(uploads).toEqual([])
    expect(sent("/ai/generate")).toEqual([])
    expect(errors).toEqual([])
  })
}
