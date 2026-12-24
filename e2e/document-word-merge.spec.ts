import { expect, test, type Locator } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { Document, FootnoteReferenceRun, Header, Packer, Paragraph, TextRun } from "docx"
import JSZip from "jszip"
import { launch } from "./helpers/document-studio"

test.use({ locale: "es-PE", hasTouch: true })
test.describe.configure({ timeout: 105_000 })

async function template(tracked = false, title = "Invitación local", prefix = "Para ") {
  const doc = new Document({
    creator: "QA",
    features: { trackRevisions: tracked },
    sections: [{
      headers: { default: new Header({ children: [new Paragraph("Oficina {{Ciudad}}")] }) },
      children: [
        new Paragraph(title),
        new Paragraph({ children: [
          new TextRun(prefix), new TextRun({ text: "{{Nom", bold: true }),
          new TextRun({ text: "bre}}", bold: true }), new TextRun(" en {{Ciudad}}"),
        ] }),
        new Paragraph({ children: [new TextRun("{{Nombre}} según el atlas"), new FootnoteReferenceRun(1)] }),
      ],
    }],
    footnotes: { 1: { children: [new Paragraph("Referencia local 12")] } },
  })
  return { name: "Carta base.docx", mimeType: "application/octet-stream", buffer: await Packer.toBuffer(doc) }
}

async function fits(...regions: Locator[]) {
  for (const region of regions) expect(await region.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
}

for (const width of [1366, 390, 320]) {
  test("review and explicitly download separate local letters at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 854 })
    const { dialog, editor, errors, uploads, sent, calls } = await launch(page, true)
    const downloads: string[] = []
    page.on("download", item => downloads.push(item.suggestedFilename()))
    const source = await template()
    await dialog.getByTestId("studio-picker").setInputFiles(source)
    const revision = dialog.getByTestId("studio-revision")
    await expect(revision).toHaveValue("Invitación local")
    await revision.fill("Invitación actualizada")
    const open = dialog.getByTestId("word-merge-start")
    await expect(open).toHaveAccessibleName("Combinar correspondencia")
    await open.click()
    const panel = page.getByTestId("studio-word-merge")
    await expect(panel).toHaveAccessibleName("Combinar correspondencia")
    await expect(panel).toContainText("ediciones actuales")
    const heading = panel.locator(".studio-head")
    await expect(heading.getByRole("button")).toHaveAccessibleName("Volver al documento")
    expect(await heading.evaluate(element => {
      const center = (target: Element) => {
        const box = target.getBoundingClientRect()
        return box.top + box.height / 2
      }
      return Math.abs(center(element.querySelector("button")!) - center(element.querySelector("h2")!))
    })).toBeLessThan(3)
    const table = panel.getByTestId("word-merge-table")
    const review = panel.getByTestId("word-merge-check")
    await expect(table).toHaveAccessibleName("Tabla de datos")
    await expect(review).toBeDisabled()
    await panel.getByRole("button", { name: "Insertar encabezados" }).click()
    await expect(table).toHaveValue("Nombre\tCiudad\n")
    await table.fill("Ciudad\tNombre\nSol\t=1+1")
    await review.click()
    await expect(panel.getByRole("alert")).toContainText("fórmulas")
    await expect(panel.getByTestId("word-merge-generate")).toHaveCount(0)
    await table.fill("Ciudad\tNombre\nSol & Mar\tAlba\nRío <Sur>\tBruno")
    await fits(dialog, panel, panel.locator(".word-merge-scroll"))
    await review.click()

    const selection = panel.getByRole("combobox", { name: "Elegir registro" })
    const preview = panel.getByTestId("word-merge-preview")
    await expect(selection.locator("option")).toHaveCount(2)
    await expect(preview).toContainText("Para Alba en Sol & Mar")
    await selection.selectOption("1")
    await expect(preview).toContainText("Para Bruno en Río <Sur>")
    await expect(preview).toContainText("Oficina Río <Sur>")
    await expect(preview).not.toContainText("Alba")
    const generate = panel.getByTestId("word-merge-generate")
    await expect(generate).toBeInViewport({ ratio: .98 })
    await fits(panel, panel.locator(".word-merge-scroll"))
    await page.screenshot({ path: info.outputPath("letters-" + width + ".png"), animations: "disabled" })
    await generate.click()
    const save = panel.getByTestId("word-merge-download")
    await expect(save).toBeEnabled({ timeout: 30_000 })
    expect(downloads).toEqual([])
    await expect(save).toBeInViewport({ ratio: .98 })
    const event = page.waitForEvent("download", { timeout: 15_000 })
    await save.click()
    const result = await event
    expect(await result.failure()).toBeNull()
    expect(result.suggestedFilename()).toBe("DOCX.zip")
    const zip = await JSZip.loadAsync(await readFile(await result.path()), { checkCRC32: true })
    expect(Object.keys(zip.files)).toEqual(["001.docx", "002.docx"])
    for (const [key, name, city, excluded] of [
      ["001.docx", "Alba", "Sol &amp; Mar", "Bruno"], ["002.docx", "Bruno", "Río &lt;Sur&gt;", "Alba"],
    ]) {
      const doc = await JSZip.loadAsync(await zip.file(key)!.async("nodebuffer"), { checkCRC32: true })
      const body = (await doc.file("word/document.xml")!.async("string")).replace(/<[^>]+>/g, "")
      expect(body).toContain("Invitación actualizada")
      expect(body).toContain("Para " + name + " en " + city)
      expect(body).toContain(name + " según el atlas")
      expect(body).not.toContain(excluded)
      expect(body).not.toContain("{{")
      expect(await doc.file("word/footnotes.xml")!.async("string")).toContain("Referencia local 12")
      expect(await doc.file(/^word\/header\d+\.xml$/)[0].async("string")).toContain(city)
    }

    await panel.getByTestId("word-merge-back").click()
    await expect(save).toHaveCount(0)
    await table.fill("Nombre\nIncompleto")
    await review.click()
    await expect(panel.getByRole("alert")).toContainText("encabezados")
    await expect(save).toHaveCount(0)
    await panel.getByRole("button", { name: "Volver al documento" }).first().click()
    await expect(panel).toHaveCount(0)
    await expect(revision).toHaveValue("Invitación actualizada")
    await open.click()
    await expect(table).toHaveValue("")
    await page.keyboard.press("Escape")
    await expect(panel).toHaveCount(0)
    await expect(dialog).toBeVisible()
    await expect(editor).toHaveValue("Borrador del chat")
    expect(downloads).toEqual(["DOCX.zip"])
    expect(uploads).toEqual([])
    expect(sent("/ai/generate")).toEqual([])
    expect(JSON.stringify(calls)).not.toContain("Bruno")
    expect(errors).toEqual([])
  })
}

test("tracked Word template never offers a merge archive or sends a chat", async ({ page }) => {
  const { dialog, errors, uploads, sent } = await launch(page, true)
  await dialog.getByTestId("studio-picker").setInputFiles(await template(true))
  await dialog.getByTestId("word-merge-start").click()
  const panel = page.getByTestId("studio-word-merge")
  await expect(panel.getByRole("alert")).toContainText("protegida")
  await expect(panel.getByTestId("word-merge-table")).toHaveCount(0)
  await expect(panel.getByTestId("word-merge-download")).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(dialog).toBeVisible()
  expect(uploads).toEqual([])
  expect(sent("/ai/generate")).toEqual([])
  expect(errors).toEqual([])
})

test("isolate the preview from a same-name replacement and a new chat, leaving unrelated drafts intact", async ({ page }) => {
  const drafts = {
    "sira:chat-draft:workspace-owner:untouched-chat": "Otro chat de prueba",
    "sira:chat-draft:untouched-user:workspace-chat": "Borrador de otra cuenta de prueba",
  }
  await page.addInitScript(seed => {
    for (const [key, value] of Object.entries(seed)) localStorage.setItem(key, value)
  }, drafts)
  const { dialog, uploads, sent, errors, calls } = await launch(page, true)
  const downloads: string[] = []
  page.on("download", file => downloads.push(file.suggestedFilename()))
  const picker = dialog.getByTestId("studio-picker")
  const revision = dialog.getByTestId("studio-revision")
  const open = dialog.getByTestId("word-merge-start")
  const panel = page.getByTestId("studio-word-merge")
  const table = panel.getByTestId("word-merge-table")
  const preview = panel.getByTestId("word-merge-preview")
  const old = await template()
  const other = await template(false, "Segundo documento", "Aviso para ")
  expect(old.name).toBe(other.name)
  await picker.setInputFiles(old)
  await open.click()
  await table.fill("Nombre\tCiudad\nPrimeraQA\tValle")
  await panel.getByTestId("word-merge-check").click()
  await expect(preview).toContainText("Para PrimeraQA en Valle")

  // The underlying chooser cannot change the template under a modal's
  // active preview, even if a pending chooser returns after it opened.
  await picker.setInputFiles(other)
  await expect(preview).toContainText("Para PrimeraQA en Valle")
  await page.keyboard.press("Escape")
  await expect(revision).toHaveValue("Invitación local")
  await picker.setInputFiles(other)
  await expect(revision).toHaveValue("Segundo documento")
  await open.click()
  await expect(table).toHaveValue("")
  await expect(preview).toHaveCount(0)
  await table.fill("Nombre\tCiudad\nSegundaQA\tPuerto")
  await panel.getByTestId("word-merge-check").click()
  await expect(preview).toContainText("Aviso para SegundaQA en Puerto")
  await expect(panel).not.toContainText("PrimeraQA")
  await panel.getByTestId("word-merge-generate").click()
  await expect(panel.getByTestId("word-merge-download")).toBeVisible({ timeout: 30_000 })

  await page.keyboard.press("Control+k")
  const search = page.locator('[data-chat-search-dialog="1"]')
  await search.getByText("Energía solar", { exact: true }).click()
  await expect.poll(() => page.evaluate(() => localStorage.getItem("currentChatId"))).toBe("workspace-chat")
  await expect(panel).toHaveCount(0)
  await expect(dialog).toHaveCount(0)
  expect(await page.evaluate(keys => Object.fromEntries(keys.map(key => [key, localStorage.getItem(key)])),
    Object.keys(drafts))).toEqual(drafts)
  expect(JSON.stringify(calls)).not.toMatch(/PrimeraQA|SegundaQA/)
  expect(downloads).toEqual([])
  expect(uploads).toEqual([])
  expect(sent("/ai/generate")).toEqual([])
  expect(errors).toEqual([])
})
