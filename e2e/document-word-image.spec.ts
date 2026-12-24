import { expect, test, type TestInfo } from "@playwright/test"
import { execFile } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { Document, Packer, Paragraph } from "docx"
import JSZip from "jszip"
import { photo } from "./helpers/office-pictures"
import { download, launch } from "./helpers/document-studio"

const run = promisify(execFile)
const alt = "Vista del valle & la costa"
const body = "Valle del sur"
const end = "Fin del informe"
test.use({ locale: "es-PE" })

async function checkCopy(info: TestInfo, data: Buffer, expected: Buffer) {
  const zip = await JSZip.loadAsync(data, { checkCRC32: true })
  const xml = await zip.file("word/document.xml")!.async("string")
  expect(xml.match(/<wp:inline\b/g)).toHaveLength(1)
  expect(xml).toContain('descr="Vista del valle &amp; la costa"')
  expect(xml).toContain('cx="3420000" cy="2052000"')
  const parts = zip.file(/^word\/media\/.*\.(?:png|jpeg)$/i)
  expect(parts).toHaveLength(1)
  expect(await parts[0].async("nodebuffer")).toEqual(expected)
  if (process.env.SIRA_TEST_LIBREOFFICE !== "1") return
  const dir = info.outputPath("word-image")
  await mkdir(dir, { recursive: true })
  const file = join(dir, "informe.docx")
  await writeFile(file, data)
  await writeFile(join(dir, "foto.bin"), expected)
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: process.env.PATH, LANG: "C.UTF-8", HOME: dir, TMPDIR: dir }
  const profile = pathToFileURL(join(dir, "profile")).href
  await run("soffice", ["-env:UserInstallation=" + profile, "--headless", "--norestore",
    "--convert-to", "pdf:writer_pdf_Export", "--outdir", dir, file], { env, timeout: 55_000 })
  const { stdout } = await run("python3", ["-IB", "-c", `
from pathlib import Path
from docx import Document
from docx.oxml.ns import qn
import fitz, sys
folder = Path(sys.argv[1])
doc = Document(folder / 'informe.docx')
body, end, alt = sys.argv[2:]
assert [p.text for p in doc.paragraphs] == [body, body, '', end]
assert len(doc.inline_shapes) == 1
shape = doc.inline_shapes[0]
assert (shape.width, shape.height) == (3420000, 2052000)
assert shape._inline.docPr.get("descr") == alt
assert len(list(doc.paragraphs[2]._p.iter(qn("wp:inline")))) == 1
rid = shape._inline.graphic.graphicData.pic.blipFill.blip.embed
assert doc.part.related_parts[rid].blob == (folder / "foto.bin").read_bytes()
with fitz.open(folder / "informe.pdf") as pdf:
    assert len(pdf) == 1
    page = pdf[0]
    images = [fitz.Rect(b["bbox"]) for b in page.get_text("dict")["blocks"] if b["type"] == 1]
    assert len(images) == 1
    box = images[0]
    assert abs(box.width * 25.4 / 72 - 95) < 0.3
    assert abs(box.height * 25.4 / 72 - 57) < 0.3
    assert abs((box.x0 + box.x1 - page.rect.width)/2) < 1
    # Font line boxes can include leading in the next line. Check actual
    # intersections, then measure vertical order on the em-height boxes.
    assert not any(box.intersects(hit) for hit in page.search_for(body) + page.search_for(end))
    fitz.TOOLS.set_small_glyph_heights(True)
    hits = page.search_for(body)
    assert len(hits) == 2 and hits[1].y1 <= box.y0 < box.y1 <= page.search_for(end)[0].y0
print("OK")
`, dir, body, end, alt], { env, timeout: 20_000 })
  expect(stdout.trim()).toBe("OK")
}

for (const width of [1366, 320]) {
  test("inserts an accessible image below the second paragraph of a DOCX with no images at " + width, async ({ page }, info) => {
    test.setTimeout(130_000)
    await page.setViewportSize({ width, height: width === 320 ? 690 : 900 })
    const { dialog, editor, uploads, sent, errors } = await launch(page, true)
    const data = await Packer.toBuffer(new Document({ sections: [{
      children: [new Paragraph(body), new Paragraph(body), new Paragraph(end)],
    }] }))
    const original = Buffer.from(data)
    const picker = dialog.getByTestId("studio-picker")
    await picker.setInputFiles({ name: "Valle.docx", buffer: data, mimeType: "application/octet-stream" })
    const paragraph = (i: number) => dialog.locator('[data-block-index="' + i + '"]')
    const button = dialog.getByTestId("word-image-toggle")
    const panel = page.getByTestId("word-image-editor")
    const image = panel.getByTestId("word-image-file")
    const save = panel.getByTestId("word-image-save")
    const size = panel.getByTestId("word-image-width")
    const description = panel.getByTestId("word-image-alt")
    await expect(button).toBeVisible()
    await expect(dialog.getByTestId("picture-start")).toHaveCount(0)
    await paragraph(1).click()
    await button.click()
    await expect(panel).toContainText("debajo del párrafo 2")
    await expect(panel.locator("blockquote")).toHaveText(body)
    await expect(save).toBeDisabled()
    await image.setInputFiles({ name: "incorrecta.png", mimeType: "image/png", buffer: Buffer.from("inválida") })
    await expect(panel.getByRole("alert")).toBeVisible()
    await expect(save).toBeDisabled()
    const selected = await photo(width === 320)
    await image.setInputFiles(selected)
    await expect(panel.getByRole("img", { name: "Vista previa de la imagen local" })).toBeVisible()
    await expect(save).toBeDisabled()
    await description.fill(alt)
    await size.fill("160")
    await expect(size).toHaveAttribute("aria-invalid", "true")
    await expect(save).toBeDisabled()
    await size.fill("95")
    await expect(panel).toContainText("Alto proporcional de 57 mm")
    await expect(save).toBeEnabled()
    await expect(save).toBeInViewport({ ratio: .95 })
    for (const el of [panel, panel.locator(".word-image-fields")]) {
      expect(await el.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
    }
    await page.screenshot({ path: info.outputPath("word-image-" + width + ".png"), animations: "disabled" })
    await save.click()
    await expect(panel).toHaveCount(0)
    await expect(button).toContainText("95 mm")
    await paragraph(0).click()
    await expect(button).toHaveAttribute("data-added", "false")
    await paragraph(1).click()
    await button.click()
    await expect(description).toHaveValue(alt)
    await expect(size).toHaveValue("95")
    await panel.getByRole("button", { name: "Quitar imagen insertada" }).click()
    await expect(button).toHaveAttribute("data-added", "false")
    const undo = dialog.getByRole("button", { name: "Deshacer", exact: true })
    await undo.click()
    await expect(button).toHaveAttribute("data-added", "true")
    await undo.click()
    await expect(button).toHaveAttribute("data-added", "false")
    await dialog.getByRole("button", { name: "Rehacer", exact: true }).click()
    await expect(button).toHaveAttribute("data-added", "true")
    const copy = await download(page)
    expect(copy.name).toBe("Valle-v2.docx")
    await checkCopy(info, copy.buffer, selected.buffer)
    await picker.setInputFiles(copy)
    await expect(dialog.getByTestId("studio-revision")).toHaveValue(body)
    await dialog.getByTestId("picture-start").click()
    const viewer = page.getByTestId("studio-word-picture")
    await expect(viewer.getByRole("combobox").locator("option")).toHaveCount(1)
    await expect(viewer.getByRole("combobox").locator("option")).toContainText(alt)
    await expect(viewer.locator("figcaption").first()).toContainText("Párrafo 3")
    await expect(editor).toHaveValue("Borrador del chat")
    expect(data.equals(original)).toBe(true)
    expect(uploads).toEqual([])
    expect(errors).toEqual([])
    for (const path of ["/files/upload", "/memory", "/ai/generate", "/chats"]) expect(sent(path)).toHaveLength(0)
  })
}
