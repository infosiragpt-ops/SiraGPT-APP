import { expect, test } from "@playwright/test"
import ExcelJS from "exceljs"
import { execFile } from "node:child_process"
import { readFile, writeFile } from "node:fs/promises"
import { promisify } from "node:util"
import { download, launch } from "./helpers/document-studio"

test.use({ locale: "es-PE" })

const verify = String.raw`
import sys, datetime, pyreadstat
dates, meta = pyreadstat.read_sav(sys.argv[1], output_format="dict")
stored, raw = pyreadstat.read_sav(sys.argv[2], output_format="dict")
serial = int(sys.argv[3])
assert meta.variable_measure == {"v1": "nominal", "v2": "nominal", "v3": "scale"}
assert meta.variable_value_labels["v2"] == {1: "2024-01-01", 2: "2024-01-02"}
assert dates["v2"] == [1, 2] and stored["v2"] == [serial, serial + 1]
assert raw.variable_measure["v2"] == "scale" and dates["v3"] == stored["v3"] == [0.125, 0]
native, info = pyreadstat.read_sav(sys.argv[4], output_format="dict")
assert info.original_variable_types["v2"] == "SDATE10" and info.variable_measure["v2"] == "scale"
assert native["v2"] == [datetime.date(2024, 1, i) for i in (1, 2)]
edited, after = pyreadstat.read_sav(sys.argv[5], output_format="dict")
assert edited["v2"] == [datetime.date(2024, 2, 29), datetime.date(2024, 1, 2)]
assert after.original_variable_types == info.original_variable_types
assert after.variable_value_labels == info.variable_value_labels and "v2" not in after.variable_value_labels
for k in ("v1", "v3"): assert native[k] == edited[k] == dates[k]
print("OK")
`

for (const [width, calendar, serial] of [[1366, 1900, 45292], [320, 1904, 43830]]) {
  test("explicit text and SPSS dates from Excel " + calendar + " at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 680 : 880 })
    const { dialog, sent, editor, errors } = await launch(page, true)
    const book = new ExcelJS.Workbook()
    book.properties.date1904 = calendar === 1904
    const sheet = book.addWorksheet("Tareas")
    sheet.addRows([["Resumen", "Descripción", "Etiquetas"], ["Norte", serial, .125], ["Sur", serial + 1, 0]])
    for (const row of [2, 3]) {
      sheet.getCell("B" + row).numFmt = "yyyy-mm-dd"
      sheet.getCell("C" + row).numFmt = "0.0%"
    }
    const original = Buffer.from(await book.xlsx.writeBuffer())
    const picker = dialog.getByTestId("studio-picker")
    await picker.setInputFiles({ name: "Tareas.xlsx", buffer: original, mimeType: "application/octet-stream" })
    const grid = dialog.getByTestId("studio-sheet")
    await expect(grid.locator('[data-cell="B2"]')).toContainText("2024-01-01")
    await grid.getByTestId("transfer-open").click()
    const panel = page.getByTestId("studio-transfer")
    const target = panel.getByTestId("transfer-target")
    const representation = panel.getByTestId("transfer-values")
    const save = panel.getByTestId("transfer-download")
    await target.selectOption("jira")
    await expect(panel.getByTestId("transfer-values-info")).toContainText(String(calendar))
    await expect(representation).toHaveValue("")
    await expect(save).toBeDisabled()
    await representation.selectOption("shown")
    await expect(panel.locator("tbody tr").first().locator("td")).toHaveText(["Norte", "2024-01-01", "12.5%"])
    expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath("jira.png"), animations: "disabled" })
    const csv = await download(page, true)
    expect(csv.buffer.toString()).toContain('"Norte","2024-01-01","12.5%"')
    await target.selectOption("atlas")
    await expect(save).toHaveText(/\.json$/)
    await expect(save).toBeDisabled()
    await representation.selectOption("shown")
    const table = await download(page, true)
    expect(table.name).toMatch(/\.json$/)
    const adf = JSON.parse(table.buffer.toString())
    expect([adf.version, adf.type, adf.content[0].type]).toEqual([1, "doc", "table"])
    expect(adf.content[0].content[1].content.map(
      (entry: { content: { content: { text: string }[] }[] }) => entry.content[0].content[0].text,
    )).toEqual(["Norte", "2024-01-01", "12.5%"])
    await writeFile(info.outputPath("Indicadores.json"), table.buffer)
    await target.selectOption("html")
    await expect(save).toBeDisabled()
    await representation.selectOption("shown")
    const html = await download(page, true)
    expect(html.buffer.toString()).toContain("<td>Sur</td><td>2024-01-02</td><td>0.0%</td>")
    await target.selectOption("sps")
    await expect(representation).toHaveValue("")
    await expect(save).toBeDisabled()
    const sav = panel.getByTestId("transfer-sav")
    await expect(sav).toHaveCount(0)
    async function saveSav(mode: "iso" | "stored" | "native") {
      await representation.selectOption(mode)
      await expect(sav).toBeEnabled()
      const day = mode === "native" ? 13923446400 : serial
      await expect(panel.locator("pre")).toContainText(mode === "iso" ? "1 '2024-01-01'" : "1 " + day + " 0.125")
      if (mode === "native") {
        await expect(panel.locator("pre")).toContainText("FORMATS v2 (SDATE10).")
        await expect(panel.getByTestId("transfer-day-1")).toHaveText("Fecha · SDATE10")
      } else {
        await expect(panel.locator("pre")).not.toContainText("SDATE10")
      }
      const event = page.waitForEvent("download")
      await sav.click()
      const file = await event
      expect(await file.failure()).toBeNull()
      const bytes = await readFile(await file.path())
      expect(bytes.subarray(0, 4).toString()).toBe("$FL2")
      expect(Array.from({ length: 6 }, (_, i) => bytes.readDoubleLE(bytes.length - 48 + i * 8)))
        .toEqual(mode === "iso" ? [1, 1, .125, 2, 2, 0] : [1, day, .125, 2, day + (mode === "native" ? 86400 : 1), 0])
      const output = info.outputPath(mode === "iso" ? "Fechas.sav" : mode === "native" ? "Calendario.sav" : "Serie.sav")
      await writeFile(output, bytes)
      return output
    }
    const iso = await saveSav("iso")
    const native = await saveSav("native")
    const syntax = await download(page, true)
    expect(syntax.buffer.toString()).toContain("FORMATS v2 (SDATE10).")
    await writeFile(info.outputPath("Calendario.sps"), syntax.buffer)
    const stored = await saveSav("stored")
    await panel.getByTestId("transfer-range").fill("A1:B3")
    await expect(save).toBeDisabled()
    await expect(sav).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(panel).toBeHidden()
    await expect(grid.locator('[data-cell="B2"]')).toContainText("2024-01-01")
    const bytes = await readFile(native)
    await picker.setInputFiles({ name: "Calendario.sav", buffer: bytes, mimeType: "application/x-spss-sav" })
    const selected = grid.locator('[data-cell="B2"]')
    await expect(grid.locator('[data-cell="C2"]')).toHaveText("0.125")
    await selected.click()
    await expect(dialog.getByTestId("sav-field")).toContainText("SDATE10")
    const edit = dialog.getByTestId("studio-revision")
    await edit.fill("2023-02-29")
    await dialog.getByTestId("studio-download").click()
    await expect(dialog.getByRole("alert")).toContainText("día válido")
    await edit.fill("2024-02-29")
    await edit.blur()
    await expect(selected).toHaveText("2024-02-29")
    const copy = await download(page)
    expect(copy.name).toBe("Calendario-v2.sav")
    const expected = Buffer.from(bytes)
    expected.writeDoubleLE(13923446400 + 59 * 86400, bytes.length - 40)
    expect(copy.buffer).toEqual(expected)
    const edited = info.outputPath(copy.name)
    await writeFile(edited, copy.buffer)
    expect(await readFile(native)).toEqual(bytes)
    await expect(editor).toHaveValue("Borrador del chat")
    expect(sent("/files/upload")).toEqual([])
    expect(errors).toEqual([])
    await writeFile(info.outputPath("Original.xlsx"), original)
    await writeFile(info.outputPath("Tareas.csv"), csv.buffer)
    await writeFile(info.outputPath("Tabla.html"), html.buffer)
    if (process.env.SIRA_TEST_PYREADSTAT === "1") {
      const result = await promisify(execFile)("python3", ["-IB", "-c", verify, iso, stored, String(serial), native, edited], {
        timeout: 30_000, env: { NODE_ENV: "test", PATH: process.env.PATH, LANG: "C.UTF-8", HOME: info.outputDir },
      })
      expect(result.stdout.trim()).toBe("OK")
    }
  })
}
