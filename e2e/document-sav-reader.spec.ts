import { expect, test } from "@playwright/test"
import { execFile } from "node:child_process"
import { readFile } from "node:fs/promises"
import { promisify } from "node:util"
import { download, launch } from "./helpers/document-studio"

const verifyEdit = String.raw`
import sys, pyreadstat
source, meta = pyreadstat.read_sav(sys.argv[1], output_format="dict")
edited, review = pyreadstat.read_sav(sys.argv[2], output_format="dict")
for key in ("column_names", "column_labels", "variable_measure", "variable_value_labels",
            "original_variable_types", "variable_display_width", "file_encoding", "missing_ranges"):
    assert getattr(meta, key) == getattr(review, key)
assert meta.variable_value_labels == {"v1": {1: "Ñandú", 2: "Árbol", 3: "D'Ávila"},
                                      "v2": {1: "1.00", 2: "1", 3: "0"}}
assert source["v1"] == source["v2"] == [1, 2, 3]
assert source["v3"][1:] == [-.125, 0]
assert edited == {"v1": [2, 2, 3], "v2": [3, 2, 3], "v3": [-1.25, -.125, 0]}
print("OK")
`

test.use({ locale: "es-PE" })
for (const width of [1440, 320]) {
  test("a local SAV round trip retains the codebook after the first case changes at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width > 900 ? 980 : 720 })
    const { dialog, editor, errors, sent } = await launch(page)
    await dialog.getByTestId("studio-format").selectOption("csv")
    await dialog.getByTestId("studio-source").fill("Región,Lote,300\nÑandú,1.00,\nÁrbol,1,-0.125\nD'Ávila,0,0")
    await dialog.getByTestId("transfer-open").click()
    const panel = page.getByTestId("studio-transfer")
    await panel.getByTestId("transfer-target").selectOption("sps")
    await panel.getByTestId("transfer-name").fill("Nativa")
    await panel.getByLabel("Medición de Lote", { exact: true }).selectOption("nominal")
    const event = page.waitForEvent("download")
    await panel.getByTestId("transfer-sav").click()
    const file = await event
    expect(file.suggestedFilename()).toBe("Nativa.sav")
    const sourcePath = await file.path()
    const source = await readFile(sourcePath)
    await page.keyboard.press("Escape")
    await expect(panel).toBeHidden()
    await download(page)
    await dialog.getByRole("button", { name: "Editar copia" }).click()
    const picker = dialog.getByTestId("studio-picker")
    await expect(picker).toHaveAttribute("accept", /(?:^|,)\.sav(?:,|$)/)
    const mimeType = "application/x-spss-sav"
    await picker.setInputFiles({ name: "Nativa.sav", buffer: source, mimeType })
    const sheet = dialog.getByTestId("studio-sheet")
    const cell = (ref: string) => sheet.locator('[data-cell="' + ref + '"]')
    await expect(cell("A2")).toHaveText("Ñandú")
    await expect(dialog.getByTestId("studio-attach")).toHaveCount(0)
    await expect(dialog.getByTestId("transfer-open")).toHaveCount(0)
    await expect(dialog.getByTestId("studio-download")).toBeDisabled()
    await cell("A1").click()
    await expect(dialog.getByTestId("studio-revision")).toHaveAttribute("readonly", "")
    await expect(dialog.getByTestId("sav-field")).toContainText("Encabezado fijo")
    await dialog.getByTestId("sav-dictionary").click()
    const dictionary = page.getByTestId("sav-details")
    await expect(dictionary).toContainText("$FL2")
    await expect(dictionary.locator("tbody td")).toHaveText(["1", "Ñandú", "2", "Árbol", "3", "D'Ávila"])
    await dictionary.getByTestId("sav-variable").selectOption("1")
    await expect(dictionary.locator("tbody td")).toHaveText(["1", "1.00", "2", "1", "3", "0"])
    await page.screenshot({ path: info.outputPath("sav-dictionary-" + width + ".png"), animations: "disabled" })
    await dictionary.getByTestId("sav-variable").selectOption("2")
    await expect(dictionary.getByTestId("sav-field")).toContainText("F32.3")
    await page.keyboard.press("Escape")
    await expect(dictionary).toBeHidden()
    await cell("A2").click()
    const select = dialog.getByTestId("sav-choice")
    await select.selectOption("Árbol")
    await expect(cell("A2")).toHaveText("Árbol")
    await dialog.getByRole("button", { name: "Deshacer", exact: true }).click()
    await expect(cell("A2")).toHaveText("Ñandú")
    await expect(dialog.getByTestId("studio-download")).toBeDisabled()
    await dialog.getByRole("button", { name: "Rehacer", exact: true }).click()
    await cell("B2").click()
    await expect(sheet.getByTestId("sheet-stats")).not.toContainText("Suma")
    await select.selectOption("0")
    await cell("C2").click()
    await expect(sheet.getByTestId("sheet-stats")).toContainText(/2 valores numéricos · Suma -0[.,]125 ·/)
    const numeric = dialog.getByTestId("studio-revision")
    await numeric.fill("0.0001")
    await dialog.getByTestId("studio-download").click()
    await expect(dialog.getByRole("alert")).toContainText("decimales indicados")
    await numeric.fill("-1.25")
    await numeric.blur()
    await expect(cell("C2")).toHaveText("-1.25")
    expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath("sav-edits-" + width + ".png"), animations: "disabled" })
    const receipt = page.waitForEvent("download")
    await dialog.getByTestId("studio-download").click()
    const copy = await receipt
    expect(copy.suggestedFilename()).toBe("Nativa-v2.sav")
    const copyPath = await copy.path()
    const edited = await readFile(copyPath)
    const expected = Buffer.from(source)
    const start = source.length - 9 * 8
    expect(source.readDoubleLE(start + 16)).toBe(-Number.MAX_VALUE)
    for (const [index, value] of [2, 3, -1.25].entries()) expected.writeDoubleLE(value, start + 8 * index)
    expect(edited).toEqual(expected)
    expect(await readFile(sourcePath)).toEqual(source)
    if (process.env.SIRA_TEST_PYREADSTAT === "1") {
      const check = await promisify(execFile)("python3", ["-IB", "-c", verifyEdit, sourcePath, copyPath], {
        timeout: 30_000, env: { NODE_ENV: "test", PATH: process.env.PATH, LANG: "C.UTF-8", HOME: info.outputDir },
      })
      expect(check.stdout.trim()).toBe("OK")
    }
    await picker.setInputFiles({ name: "Incompleta.sav", buffer: edited.subarray(0, -1), mimeType })
    await expect(dialog.getByRole("alert")).toContainText("Solo se admiten archivos .sav")
    await expect(cell("A2")).toHaveText("Árbol")
    await picker.setInputFiles({ name: copy.suggestedFilename(), buffer: edited, mimeType })
    await expect(dialog.getByRole("alert")).toHaveCount(0)
    await expect(dialog.getByTestId("studio-download")).toBeDisabled()
    await cell("A2").click()
    await expect(select).toHaveValue("Árbol")
    await expect(select.locator("option")).toHaveText(["Valor perdido", "1 · Ñandú", "2 · Árbol", "3 · D'Ávila"])
    await expect(cell("B2")).toHaveText("0")
    await expect(cell("C2")).toHaveText("-1.25")
    await expect(dialog.getByTestId("studio-attach")).toHaveCount(0)
    await expect(editor).toHaveValue("Borrador del chat")
    expect(sent("/files/upload")).toEqual([])
    expect(sent("/ai/generate")).toEqual([])
    expect(errors).toEqual([])
  })
}
