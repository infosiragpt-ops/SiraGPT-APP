import { expect, test } from "@playwright/test"
import JSZip from "jszip"
import { launch, download } from "./helpers/document-studio"
import { bookText, checkEpub, pandocBook } from "../scripts/workspace-qa/epub-fixtures"

test.use({ locale: "es-PE" })
test.describe.configure({ timeout: 90_000 })
for (const width of [1440, 390, 320]) {
  test("edits the second EPUB chapter, both indices and literal paragraph by spine position at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width >= 960 ? 940 : 844 })
    const { dialog, sent, errors, editor } = await launch(page)
    await dialog.getByRole("button", { name: "Libro EPUB" }).click()
    await expect(dialog.getByTestId("studio-format")).toHaveValue("epub")
    await expect(dialog.getByTestId("studio-source")).toHaveValue(/Apuntes del litoral/)
    await dialog.getByTestId("studio-source").fill(bookText)
    await dialog.getByTestId("studio-name").fill("Litoral")
    await expect(dialog.getByTestId("studio-attach")).toHaveCount(0)
    const original = await download(page)
    expect(original.name).toBe("Litoral.epub")
    const pristine = Buffer.from(original.buffer)
    await dialog.getByRole("button", { name: "Editar copia" }).click()
    const picker = dialog.getByTestId("studio-picker")
    await picker.setInputFiles(original)
    const input = dialog.getByTestId("studio-revision")
    await expect(input).toHaveValue("Agua y arena")
    const filter = dialog.getByLabel("Buscar texto o posición")
    await filter.fill("La costa")
    const hits = dialog.locator("[data-block-index]")
    await expect(hits).toHaveCount(2)
    await hits.last().click()
    await expect(hits.last()).toHaveAttribute("data-block-index", "4")
    await input.fill("El bosque")
    await filter.fill("Línea repetida")
    await expect(hits).toHaveCount(2)
    await hits.last().click()
    await input.fill("Segunda observación.")
    await filter.clear()
    await dialog.getByRole("button", { name: "Deshacer" }).click()
    await expect(input).toHaveValue("Línea repetida.")
    await dialog.getByRole("button", { name: "Rehacer" }).click()
    await expect(input).toHaveValue("Segunda observación.")
    await expect(dialog.getByTestId("studio-attach")).toHaveCount(0)
    expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(2)
    await page.screenshot({ path: info.outputPath("epub-" + width + ".png"), animations: "disabled" })
    const copy = await download(page)
    expect(copy.name).toBe("Litoral-v2.epub")
    expect(original.buffer.equals(pristine)).toBe(true)
    const zip = await JSZip.loadAsync(copy.buffer)
    expect(await zip.file("EPUB/nav.xhtml")!.async("string")).toContain('part2.xhtml#chapter-2">El bosque')
    expect(await zip.file("EPUB/toc.ncx")!.async("string")).toContain("<text>El bosque</text>")
    if (process.env.SIRA_TEST_EPUB === "1") {
      const reopened = checkEpub(copy.buffer)
      expect(reopened.labels).toEqual(["Agua y arena", "La costa", "El bosque"])
      for (const text of [reopened.text, reopened.content]) {
        expect(text.replace(/\s+/g, " ")).toContain("La costa Línea repetida. El bosque Segunda observación.")
      }
    }
    await picker.setInputFiles(copy)
    await dialog.locator('[data-block-index="5"]').click()
    await expect(input).toHaveValue("Segunda observación.")
    await dialog.locator('[data-block-index="3"]').click()
    await expect(input).toHaveValue("Línea repetida.")
    expect(sent("/files/upload")).toHaveLength(0)
    expect(sent("/ai/generate")).toHaveLength(0)
    await expect(editor).toHaveValue("Borrador del chat")
    expect(errors).toEqual([])
  })
}

test("refuses an encrypted book before showing a title and accepts a subsequent valid book", async ({ page }) => {
  const { dialog, sent, errors } = await launch(page)
  await dialog.getByRole("button", { name: "Libro EPUB" }).click()
  const sample = await download(page)
  const zip = await JSZip.loadAsync(sample.buffer)
  zip.file("mimetype", "application/epub+zip", { compression: "STORE" })
  zip.file("META-INF/encryption.xml", "<encrypted/>", { createFolders: false })
  const encrypted = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })
  await dialog.getByRole("button", { name: "Editar copia" }).click()
  const picker = dialog.getByTestId("studio-picker")
  await picker.setInputFiles({ ...sample, buffer: encrypted })
  await expect(dialog.getByRole("alert")).toBeVisible()
  await expect(dialog.getByTestId("studio-revision")).toHaveCount(0)
  await picker.setInputFiles(sample)
  await expect(dialog.getByTestId("studio-revision")).toHaveValue("Apuntes del litoral")
  expect(sent("/files/upload")).toHaveLength(0)
  expect(errors).toEqual([])
})

if (process.env.SIRA_TEST_EPUB === "1") {
  for (const format of ["epub2", "epub3"] as const) {
    test("round-trips an independent " + format + " book through the browser and two parsers", async ({ page }) => {
      const { dialog, errors, sent } = await launch(page, true)
      await dialog.getByTestId("studio-picker").setInputFiles({
        name: "Costa.epub", mimeType: "application/epub+zip", buffer: pandocBook(format),
      })
      const input = dialog.getByTestId("studio-revision")
      await expect(input).toHaveValue("Agua")
      await input.fill("Bahía")
      await dialog.locator('[data-block-index="3"]').click()
      await expect(input).toHaveValue("Sur")
      await input.fill("Sur y oeste")
      const output = await download(page)
      const result = checkEpub(output.buffer)
      expect(result.title).toBe("Bahía")
      expect(result.labels).toContain("Sur y oeste")
      expect(result.text).toContain("Sur y oeste")
      expect(result.content).toContain("Sur y oeste")
      expect(sent("/files/upload")).toHaveLength(0)
      expect(errors).toEqual([])
    })
  }
}
