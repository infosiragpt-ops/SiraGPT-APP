import { readFile } from "node:fs/promises"
import JSZip from "jszip"
import { expect, test } from "@playwright/test"
import { editorCase, postgresMode, initial, changed, submitted } from "./helpers/text-versions"

// The regular UI group stubs the HTTP API. The text-ui group bridges the
// exact same Chromium flows to Express and isolated PostgreSQL for versions.
// Account authentication, the upload envelope and original read are fixtures.
test.use({ locale: "es-PE", serviceWorkers: "block" })
test.describe.configure({ timeout: 120_000 })
const mode = postgresMode ? "local PostgreSQL" : "mock API"

for (const width of [1440, 390]) test(mode + " · save, export Word and reopen the selected text without touching the upload at " + width, async ({ page }, info) => {
  await editorCase(page, info, width, async ({ studio, input, dialog, history, open, calls, posts, rows, denied }) => {
    expect(calls.map(c => c.url)).toEqual(["/api/files/file-fixture/original"])
    await input.fill(changed)
    const download = page.waitForEvent("download")
    await studio.getByTestId("studio-text-word").click()
    const docx = await download
    expect(docx.suggestedFilename()).toBe("Informe.docx")
    const zip = await JSZip.loadAsync(await readFile(await docx.path()))
    const xml = await zip.file("word/document.xml")!.async("string")
    expect(xml).toMatch(/>Informe<[\s\S]*>Norte y sur\.<[\s\S]*>Añadido<[\s\S]*en agosto\./)
    expect(xml).toContain("Heading1")
    expect(xml).toMatch(/<w:b(?: |\/)/)
    expect(posts()).toHaveLength(0)
    await history()
    const save = dialog.getByTestId("text-version-save")
    await expect(save).toBeEnabled()
    await expect(dialog.getByText(/Se creará la versión 1/)).toBeVisible()
    await page.screenshot({ path: info.outputPath("save-text-" + width + ".png") })
    await save.click()
    await expect(dialog.getByTestId("text-version-confirmed")).toHaveText("Versión 1 guardada y comprobada.")
    expect(posts()).toHaveLength(1)
    expect(posts()[0]).toMatchObject({ status: 201, body: { expectedVersion: 0, content: submitted } })
    expect(posts()[0].body?.requestId).toMatch(/^[a-f0-9-]{36}$/)
    expect(calls.at(-1)?.url).toMatch(/\/versions\/text-[a-f0-9]{64}\/content$/)
    expect(await rows()).toEqual({ versions: [{ version: 1, content: submitted }] })
    await denied()
    await dialog.getByRole("button", { name: "Volver al editor" }).click()
    await expect(studio).toContainText("Versión 1 guardada y comprobada.")
    await studio.getByRole("button", { name: "Cerrar editor" }).click()
    await expect(studio).toHaveCount(0)
    await open()
    await expect(input).toHaveValue(initial)
    await history()
    await expect(dialog.getByTestId("text-version-save")).toBeDisabled()
    await dialog.locator('[data-version="1"]').click()
    await expect(dialog.getByTestId("text-version-preview")).toHaveText(changed, { useInnerText: true })
    await page.screenshot({ path: info.outputPath("text-history-" + width + ".png") })
    await dialog.getByTestId("text-version-open").click()
    await expect(input).toHaveValue(changed)
    await expect(studio.getByTestId("studio-download")).toBeEnabled()
    const copy = page.waitForEvent("download")
    await studio.getByTestId("studio-download").click()
    const md = await copy
    expect(md.suggestedFilename()).toBe("Informe-v1.md")
    expect(await readFile(await md.path(), "utf-8")).toEqual(submitted)
    expect(posts()).toHaveLength(1)
    expect(calls.filter(c => c.url.endsWith("/original"))).toHaveLength(2)
  })
})

for (const incident of ["lost", "mismatch"]) test(mode + " · " + incident + " confirmation is resolved by GET after leaving the history dialog", async ({ page }, info) => {
  await editorCase(page, info, 390, async ({ studio, input, dialog, history, posts, rows, calls }) => {
    await input.fill(changed)
    await history()
    await dialog.getByTestId("text-version-save").click()
    await expect(dialog.getByTestId("text-version-problem")).toContainText("No se pudo confirmar")
    await expect(dialog.getByTestId("text-version-confirmed")).toHaveCount(0)
    await expect(dialog.getByTestId("text-version-save")).toHaveCount(0)
    expect(posts()).toHaveLength(1)
    await dialog.getByRole("button", { name: "Cerrar versiones" }).click()
    await expect(studio).toContainText("Guardado por confirmar")
    const further = changed + "Borrador posterior"
    if (incident === "mismatch") await input.fill(further)
    await history()
    await expect(dialog.getByTestId("text-version-save")).toHaveCount(0)
    await dialog.getByTestId("text-version-check").click()
    await expect(dialog.getByTestId("text-version-confirmed")).toContainText(incident === "lost" ?
      "Versión 1 guardada y comprobada." : "La copia tiene cambios posteriores.")
    await dialog.getByRole("button", { name: "Cerrar versiones" }).click()
    await expect(input).toHaveValue(incident === "lost" ? changed : further)
    if (incident === "mismatch") await expect(studio).not.toContainText("guardada y comprobada")
    expect(posts()).toHaveLength(1)
    expect(calls.at(-2)?.url).toBe("/api/files/file-fixture/text-versions?requestId=" + posts()[0].body?.requestId)
    expect(calls.at(-1)?.url).toMatch(/\/versions\/text-[a-f0-9]{64}\/content$/)
    expect(await rows()).toEqual({ versions: [{ version: 1, content: submitted }] })
  }, { loseAck: incident === "lost", spoofRead: incident === "mismatch" })
})

test(mode + " · another writer wins, review before resubmitting and explicitly preserve the draft", async ({ page }, info) => {
  await editorCase(page, info, 1440, async ({ dialog, input, history, rows, posts, competing }) => {
    await input.fill(changed)
    await history()
    await competing()
    await dialog.getByTestId("text-version-save").click()
    await expect(dialog.getByTestId("text-version-problem")).toContainText("Hay una versión nueva.")
    await expect(dialog.getByTestId("text-version-confirmed")).toHaveCount(0)
    expect(posts().map(p => p.status)).toEqual([409])
    expect(await rows()).toEqual({ versions: [{ version: 1, content: "Edición paralela" }] })
    await dialog.getByRole("button", { name: "Actualizar" }).click()
    await dialog.locator('[data-version="1"]').click()
    await expect(dialog.getByTestId("text-version-preview")).toHaveText("Edición paralela")
    const confirmation = new Promise<string>(resolve => page.once("dialog", async d => {
      await d.dismiss()
      resolve(d.message())
    }))
    await dialog.getByTestId("text-version-open").click()
    expect(await confirmation).toContain("Se descartarán los cambios")
    await dialog.getByRole("button", { name: "Volver a versiones" }).click()
    await expect(dialog.getByText(/Se creará la versión 2/)).toBeVisible()
    await dialog.getByTestId("text-version-save").click()
    await expect(dialog.getByTestId("text-version-confirmed")).toHaveText("Versión 2 guardada y comprobada.")
    await dialog.getByRole("button", { name: "Volver al editor" }).click()
    await expect(input).toHaveValue(changed)
    expect(posts().map(p => [p.status, p.body?.expectedVersion])).toEqual([[409, 0], [201, 1]])
    expect(await rows()).toEqual({ versions: [
      { version: 1, content: "Edición paralela" }, { version: 2, content: submitted },
    ] })
  })
})

if (!postgresMode) test("literal text stays literal in Word and a local file with the same name loses access to history", async ({ page }, info) => {
  await editorCase(page, info, 320, async ({ studio, input, history, dialog, calls, posts }) => {
    const text = "# Esto no es un título\n**ni una negrita**\n \tFin"
    await input.fill(text)
    await history()
    await expect(dialog.getByTestId("text-version-save")).toBeEnabled()
    await dialog.getByRole("button", { name: "Cerrar versiones" }).click()
    const download = page.waitForEvent("download")
    await studio.getByTestId("studio-text-word").click()
    const word = await download
    const zip = await JSZip.loadAsync(await readFile(await word.path()))
    const xml = await zip.file("word/document.xml")!.async("string")
    expect(xml).toContain("# Esto no es un título")
    expect(xml).toContain("**ni una negrita**")
    expect(xml).toContain("<w:tab")
    expect(xml).not.toContain("Heading1")
    page.once("dialog", d => d.accept())
    await studio.getByTestId("studio-picker").setInputFiles({
      name: "Informe.txt", mimeType: "text/plain", buffer: Buffer.from("Un archivo nuevo"),
    })
    await expect(input).toHaveValue("Un archivo nuevo")
    await expect(studio.getByTestId("studio-versions")).toHaveCount(0)
    await expect(studio.getByTestId("studio-text-word")).toBeVisible()
    expect(posts()).toHaveLength(0)
    expect(calls.map(c => c.url)).toEqual(["/api/files/file-fixture/original", "/api/files/file-fixture/text-versions"])
  }, { name: "Informe.txt" })
})
