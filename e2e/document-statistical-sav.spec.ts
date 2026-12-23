import { expect, test } from "@playwright/test"
import { execFile } from "node:child_process"
import { readFile } from "node:fs/promises"
import { promisify } from "node:util"
import { download, launch } from "./helpers/document-studio"

const csv = [
  "Región,Lote,Precio",
  "Árbol,1,2.50",
  "Fuera,0,999",
  "Ñandú,3,",
  "Árbol,2,-0.125",
  "D'Ávila,1,0",
].join("\n")

const verifySav = String.raw`
import sys, math, pyreadstat
rows, meta = pyreadstat.read_sav(sys.argv[1], user_missing=True, output_format="dict")
assert meta.file_encoding == "UTF-8"
assert meta.column_names == ["v1", "v2", "v3"]
assert meta.column_labels == ["Región", "Lote", "Precio"]
assert meta.variable_measure == {"v1": "nominal", "v2": "nominal", "v3": "scale"}
assert meta.variable_value_labels == { "v1": {1: "Ñandú", 2: "Árbol", 3: "D'Ávila"},
                                       "v2": {1: "3", 2: "2", 3: "1"} }
assert meta.original_variable_types == {"v1": "F8.0", "v2": "F8.0", "v3": "F32.3"}
assert rows["v1"] == [1, 2, 2, 3] and rows["v2"] == [1, 2, 3, 3]
assert (rows["v3"][0] is None or math.isnan(rows["v3"][0])) and rows["v3"][1:] == [-.125, 2.5, 0]
print("OK")
`

test.use({ locale: "es-PE" })
for (const width of [1440, 320]) {
  test("SPSS system file follows the reviewed order and measurements at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width > 900 ? 980 : 720 })
    const { dialog, editor, sent, errors } = await launch(page)
    await dialog.getByTestId("studio-format").selectOption("csv")
    const source = dialog.getByTestId("studio-source")
    await source.fill(csv)
    await dialog.getByTestId("transfer-open").click()
    const panel = page.getByTestId("studio-transfer")
    const save = panel.getByTestId("transfer-sav")
    await expect(save).toHaveCount(0)
    await panel.getByTestId("transfer-target").selectOption("sps")
    await panel.getByTestId("transfer-name").fill("Muestra")
    await panel.getByTestId("analysis-toggle").click()
    await panel.getByTestId("analysis-add-filter").click()
    const filter = panel.getByTestId("analysis-filter-0")
    await filter.locator("select").first().selectOption("1")
    await filter.locator("select").last().selectOption("above")
    await filter.locator("input").fill("0")
    await panel.getByTestId("analysis-add-sort").click()
    const order = panel.getByTestId("analysis-sort-0").locator("select")
    await order.first().selectOption("1")
    await order.last().selectOption("desc")
    await expect(panel.getByTestId("analysis-info")).toContainText("Se usan 4 de 5 filas")
    await panel.getByLabel("Medición de Lote", { exact: true }).selectOption("nominal")
    await expect(save).toHaveAccessibleName("Descargar .sav")
    await expect(save).toBeInViewport()
    expect(await panel.locator(".studio-bottom").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath("sav-" + width + ".png"), animations: "disabled" })

    const event = page.waitForEvent("download")
    await save.click()
    const file = await event
    expect(file.suggestedFilename()).toBe("Muestra.sav")
    expect(await file.failure()).toBeNull()
    const path = await file.path()
    const bytes = await readFile(path)
    expect(bytes.subarray(0, 4).toString()).toBe("$FL2")
    expect([68, 72, 80].map(offset => bytes.readInt32LE(offset))).toEqual([3, 0, 4])
    for (const label of ["Región", "Ñandú", "Árbol", "D'Ávila"]) expect(bytes.includes(label)).toBe(true)
    expect(bytes.includes("Fuera")).toBe(false)
    expect(Array.from({ length: 12 }, (_, i) => bytes.readDoubleLE(bytes.length - 96 + i * 8)))
      .toEqual([1, 1, -Number.MAX_VALUE, 2, 2, -.125, 2, 3, 2.5, 3, 3, 0])

    if (process.env.SIRA_TEST_PYREADSTAT === "1") {
      const read = await promisify(execFile)("python3", ["-IB", "-c", verifySav, path], {
        timeout: 30_000, env: { NODE_ENV: "test", PATH: process.env.PATH, LANG: "C.UTF-8", HOME: info.outputDir },
      })
      expect(read.stdout.trim()).toBe("OK")
    }
    const syntax = await download(page, true)
    expect(syntax.name).toEqual("Muestra.sps")
    expect(syntax.buffer.toString()).toContain("BEGIN DATA\n1 1 .\n2 2 -0.125\n2 3 2.50\n3 3 0\nEND DATA.")
    expect(syntax.buffer.toString()).toContain("VARIABLE LEVEL v2 (NOMINAL).")

    // A change that invalidates the preview must retire both download paths.
    await filter.locator("input").fill("100")
    await expect(panel.getByRole("alert")).toBeVisible()
    await expect(save).toHaveCount(0)
    await expect(panel.getByTestId("transfer-download")).toBeDisabled()
    await page.keyboard.press("Escape")
    await expect(panel).toBeHidden()
    await expect(source).toHaveValue(csv)
    await expect(editor).toHaveValue("Borrador del chat")
    expect(sent("/files/upload")).toEqual([])
    expect(sent("/ai/generate")).toEqual([])
    expect(errors).toEqual([])
  })
}
