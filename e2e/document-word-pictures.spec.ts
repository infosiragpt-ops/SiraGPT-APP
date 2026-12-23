import { expect, test } from "@playwright/test"
import { Document, Header, ImageRun, Packer, Paragraph, TextRun } from "docx"
import JSZip from "jszip"
import { posix } from "node:path"
import { photo } from "./helpers/office-pictures"
import { download, launch } from "./helpers/document-studio"

test.use({ locale: "es-PE", hasTouch: true })
test.describe.configure({ timeout: 110_000 })

async function documentFile(onlyImage = false, track = false) {
  const initial = await photo()
  const picture = (name: string) => new ImageRun({
    data: initial.buffer, transformation: { width: 200, height: 120 },
    altText: { name, title: name, description: name },
  })
  const row = (name: string) => new Paragraph({ children: [new TextRun(name), picture(name)] })
  const doc = new Document({ creator: "QA", features: { trackRevisions: track }, sections: [{
    headers: onlyImage ? undefined : { default: new Header({ children: [row("Cabecera")] }) },
    children: onlyImage ? [new Paragraph({ children: [picture("Vista")] })]
      : [new Paragraph("Informe local"), row("Vista A"), row("Vista B")],
  }] })
  const zip = await JSZip.loadAsync(await Packer.toBuffer(doc))
  if (!onlyImage) {
    // Model layouts produced by Word and python-docx that deduplicate
    // identical bitmaps, even between paragraphs and a repeating header.
    const rel = "word/_rels/document.xml.rels"
    const body = "word/document.xml"
    const header = "word/_rels/header1.xml.rels"
    const rels = await zip.file(rel)!.async("string")
    const [first, second] = rels.match(/<Relationship\b[^>]*\/image"[^>]*\/>/g)!
    const target = (ref: string) => ref.match(/Target="([^"]+)"/)![1]
    const id = (ref: string) => ref.match(/Id="([^"]+)"/)![1]
    zip.file(rel, rels.replace(second, ""))
    const xml = await zip.file(body)!.async("string")
    zip.file(body, xml.replace('r:embed="' + id(second) + '"', 'r:embed="' + id(first) + '"'))
    const headerRels = await zip.file(header)!.async("string")
    const headerRef = headerRels.match(/<Relationship\b[^>]*\/image"[^>]*\/>/)![0]
    zip.file(header, headerRels.replace(target(headerRef), target(first)))
    for (const ref of [second, headerRef]) zip.remove(posix.join("word", target(ref)))
  }
  const buffer = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })
  return { name: "Valle.docx", mimeType: "application/octet-stream", buffer }
}

async function images(buffer: Buffer) {
  const zip = await JSZip.loadAsync(buffer, { checkCRC32: true })
  const parts = ["word/document.xml", ...zip.file(/^word\/header\d+\.xml$/).map(item => item.name)]
  const values: Array<{ data: Buffer; name: string; frame: string; part: string }> = []
  for (const part of parts) {
    const rels = await zip.file("word/_rels/" + posix.basename(part) + ".rels")!.async("string")
    const body = await zip.file(part)!.async("string")
    for (const [image] of body.matchAll(/<w:drawing\b[^>]*>[\s\S]*?<\/w:drawing>/g)) {
      const id = image.match(/r:embed="([^"]+)"/)![1]
      const ref = rels.match(/<Relationship\b[^>]*>/g)!.find(edge => edge.includes('Id="' + id + '"'))!
      const target = ref.match(/Target="([^"]+)"/)![1]
      const file = posix.join("word", target)
      const data = await zip.file(file)!.async("nodebuffer")
      values.push({
        data, name: image.match(/descr="([^"]+)"/)![1], part: file,
        frame: image.match(/<wp:extent\b[^>]*>/)![0],
      })
    }
  }
  return values
}

for (const width of [1366, 390, 320]) {
  test("keep two document drawings and the shared header independent at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 854 })
    const { dialog, editor, errors, uploads, sent } = await launch(page, true)
    const source = await documentFile()
    const before = await images(source.buffer)
    expect(before.map(p => p.name)).toEqual(["Vista A", "Vista B", "Cabecera"])
    expect(new Set(before.map(p => p.part)).size).toBe(1)
    const picker = dialog.getByTestId("studio-picker")
    await picker.setInputFiles(source)
    const text = dialog.getByTestId("studio-revision")
    await text.fill("Informe actualizado")
    const start = dialog.getByTestId("picture-start")
    await start.click()
    const panel = page.getByTestId("studio-word-picture")
    const choice = panel.getByRole("combobox")
    await expect(choice.locator("option")).toHaveCount(3)
    await expect(choice.locator("option").nth(1)).toContainText("Vista B")
    await choice.selectOption("2")
    await expect(panel.getByRole("status")).toContainText("páginas")
    await choice.selectOption("1")
    await expect(panel.getByRole("status")).not.toContainText("páginas")
    await expect(panel.locator("figcaption").first()).toContainText("Párrafo 3")
    const file = await photo(true)
    await panel.getByTestId("picture-picker").setInputFiles(file)
    const apply = panel.getByTestId("picture-submit")
    await expect(apply).toBeEnabled()
    await expect(apply).toBeInViewport({ ratio: .98 })
    for (const section of [dialog, panel, panel.locator(".picture-scroll")]) {
      expect(await section.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    }
    await page.screenshot({ path: info.outputPath("word-picture-" + width + ".png"), animations: "disabled" })
    page.once("dialog", alert => void alert.accept())
    await apply.click()
    await expect(panel).toHaveCount(0)
    await expect(text).toHaveValue("Vista B")
    const copy = await download(page)
    expect(copy.name).toBe("Valle-v2.docx")
    const next = await images(copy.buffer)
    expect(next.map(p => p.data)).toEqual([before[0].data, file.buffer, before[2].data])
    expect(next.map(p => [p.frame, p.name])).toEqual(before.map(p => [p.frame, p.name]))
    const archive = await JSZip.loadAsync(copy.buffer)
    expect(await archive.file("word/document.xml")!.async("string")).toContain("Informe actualizado")
    expect(await images(source.buffer)).toEqual(before)
    await picker.setInputFiles(copy)
    await expect(text).toHaveValue("Informe actualizado")
    await start.click()
    await choice.selectOption("2")
    await expect(panel.getByRole("status")).toContainText("páginas")
    await panel.getByTestId("picture-picker").setInputFiles(file)
    await apply.click()
    await expect(panel).toHaveCount(0)
    await expect(text).toHaveValue("Cabecera")
    const third = await download(page)
    expect((await images(third.buffer)).map(p => p.data)).toEqual([before[0].data, file.buffer, file.buffer])
    await expect(editor).toHaveValue("Borrador del chat")
    expect(uploads).toEqual([])
    expect(sent("/ai/generate")).toEqual([])
    expect(errors).toEqual([])
  })
}

test("Word with only a picture reopens, while revision tracking suppresses untracked swaps", async ({ page }) => {
  const { dialog, errors, uploads } = await launch(page, true)
  const picker = dialog.getByTestId("studio-picker")
  await picker.setInputFiles(await documentFile(false, true))
  await expect(dialog.getByTestId("studio-revision")).toBeVisible()
  const start = dialog.getByTestId("picture-start")
  await expect(start).toHaveCount(0)
  await picker.setInputFiles(await documentFile(true))
  await expect(dialog).toContainText("no contiene texto editable")
  await expect(dialog.getByTestId("studio-revision")).toHaveCount(0)
  await start.click()
  const panel = page.getByTestId("studio-word-picture")
  const next = await photo(true)
  await panel.getByTestId("picture-picker").setInputFiles(next)
  await panel.getByTestId("picture-submit").click()
  await expect(panel).toHaveCount(0)
  const first = await download(page)
  expect((await images(first.buffer)).map(p => p.data)).toEqual([next.buffer])
  await picker.setInputFiles(first)
  await expect(start).toBeVisible()
  expect(errors).toEqual([])
  expect(uploads).toEqual([])
})
