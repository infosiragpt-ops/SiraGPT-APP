import { expect, test } from "@playwright/test"
import { PDFDocument } from "pdf-lib"
import { createHash } from "node:crypto"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { join } from "node:path"
import { mkdir, writeFile, readFile } from "node:fs/promises"
import { choiceBytes, cities } from "../tests/fixtures/pdf-choices"
import { download, launch } from "./helpers/document-studio"

test.use({ locale: "es-PE" })
test.describe.configure({ timeout: 120_000 })

for (const width of [1440, 390, 320]) {
  test("edits closed PDF choices and verifies codes, rendered marks and history at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 1440 ? 960 : 844 })
    const { dialog, editor, errors, sent, uploads } = await launch(page, true)
    const bytes = Buffer.from(await choiceBytes())
    const hash = () => createHash("sha256").update(bytes).digest("hex")
    const original = hash()
    const picker = dialog.getByTestId("studio-picker")
    await picker.setInputFiles({ name: "ficha.pdf", mimeType: "application/pdf", buffer: bytes })
    const field = (index: number) => dialog.locator('[data-block-index="' + index + '"]')
    const menu = dialog.getByRole("combobox", { name: "Ciudad" })
    const choice = dialog.getByTestId("studio-choice")
    const radio = (name: string) => choice.getByRole("radio", { name })
    const check = (name: string) => choice.getByRole("checkbox", { name })
    await field(0).click()
    await expect(menu).toHaveValue("Lima")
    await expect(menu.locator("option")).toHaveText(["Elige una opción", ...cities])
    await expect(menu.locator("option").first()).toBeDisabled()
    await menu.selectOption("Cusco")
    await expect(dialog).not.toContainText("PE-1")
    await field(1).click()
    await expect(radio("Mañana")).toBeChecked()
    await radio("Tarde").check()
    await expect(radio("Mañana")).not.toBeChecked()
    await expect(radio("Tarde")).toBeChecked()
    await page.screenshot({ path: info.outputPath("radio-" + width + ".png"), animations: "disabled" })
    await field(2).click()
    const filter = choice.getByRole("searchbox")
    await expect(check("Norte")).toBeChecked()
    await expect(check("Sur")).toBeChecked()
    await check("Norte").uncheck()
    await filter.fill("seccion")
    await expect(choice.getByRole("checkbox")).toHaveCount(3)
    await filter.fill("selva")
    await check("Selva").check()
    await expect(choice).toContainText("2 seleccionadas")
    await expect(choice.locator(".choice-current")).toContainText("Sur")
    await filter.fill("")
    await dialog.getByRole("button", { name: "Quitar selección", exact: true }).click()
    await expect(check("Sur")).not.toBeChecked()
    await dialog.getByRole("button", { name: "Deshacer", exact: true }).click()
    await expect(check("Sur")).toBeChecked()
    await dialog.getByRole("button", { name: "Rehacer", exact: true }).click()
    await expect(check("Selva")).not.toBeChecked()
    await dialog.getByRole("button", { name: "Deshacer", exact: true }).click()
    await expect(check("Selva")).toBeChecked()
    await check("Selva").scrollIntoViewIfNeeded()
    expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath("choices-" + width + ".png"), animations: "disabled" })
    await expect(dialog).not.toContainText("Control interno")
    const result = await download(page)
    expect(result.name).toBe("ficha-v2.pdf")
    expect(hash()).toBe(original)
    const form = (await PDFDocument.load(result.buffer)).getForm()
    expect(form.getDropdown("Ciudad").getSelected()).toEqual(["PE-1"])
    expect(form.getRadioGroup("Horario").getSelected()).toBe("Tarde")
    expect(form.getOptionList("Zonas").getSelected()).toEqual(["Sur", "Selva"])
    expect(form.getDropdown("Control interno").getSelected()).toEqual(["Solo lectura"])
    if (process.env.SIRA_TEST_PDF === "1") {
      const dir = info.outputPath("verify")
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, "source.pdf"), bytes)
      await writeFile(join(dir, "copy.pdf"), result.buffer)
      const { stdout } = await promisify(execFile)("python3", ["-B", "scripts/workspace-qa/check-pdf-choices.py", dir],
        { timeout: 30_000 })
      expect(stdout.trim()).toBe("OK")
      const text = await promisify(execFile)("pdftotext", ["-layout", join(dir, "copy.pdf"), "-"])
      expect(text.stdout).toContain("Cusco")
      expect(text.stdout).not.toContain("PE-1")
    }
    await picker.setInputFiles({ ...result, mimeType: "application/pdf" })
    await expect(dialog.locator(".studio-file span")).toHaveText(result.name)
    await field(0).click()
    await expect(menu).toHaveValue("Cusco")
    await field(1).click()
    await expect(radio("Tarde")).toBeChecked()
    await field(2).click()
    await expect(check("Norte")).not.toBeChecked()
    await expect(check("Selva")).toBeChecked()
    await expect(editor).toHaveValue("Borrador del chat")
    for (const path of ["/files/upload", "/ai/generate", "/agent/task", "/chats", "/memory"]) expect(sent(path)).toEqual([])
    expect(uploads).toEqual([])
    expect(errors).toEqual([])
  })
}

if (process.env.SIRA_TEST_PDF === "1") {
  test("a ReportLab form retains distinct export values across an edit in Chromium", async ({ page }, info) => {
    const dir = info.outputPath("reportlab")
    await mkdir(dir, { recursive: true })
    const interop = async (phase: string) => {
      const { stdout } = await promisify(execFile)("python3",
        ["-B", "scripts/workspace-qa/pdf-form-interop.py", phase, dir], { timeout: 30_000 })
      expect(stdout.trim()).toBe("OK")
    }
    await interop("make")
    const { dialog, errors, uploads } = await launch(page, true)
    await dialog.getByTestId("studio-picker").setInputFiles({
      name: "external.pdf", mimeType: "application/pdf", buffer: await readFile(join(dir, "external.pdf")),
    })
    const field = (i: number) => dialog.locator('[data-block-index="' + i + '"]')
    await field(0).click()
    const menu = dialog.getByRole("combobox", { name: "Sede" })
    await expect(menu).toHaveValue("Trujillo")
    await menu.selectOption("Cajamarca")
    await field(1).click()
    await dialog.getByRole("radio", { name: "pm" }).check()
    await field(2).click()
    await dialog.getByRole("checkbox", { name: "Trabajo 1" }).uncheck()
    await dialog.getByRole("checkbox", { name: "Evaluación" }).check()
    await dialog.getByRole("checkbox", { name: "Revisión" }).check()
    await field(3).click()
    await dialog.getByTestId("studio-revision").fill("Mensaje")
    const copy = await download(page)
    await writeFile(join(dir, "edited.pdf"), copy.buffer)
    await interop("check")
    expect(uploads).toEqual([])
    expect(errors).toEqual([])
  })
}
