import { expect, test } from "@playwright/test"
import { execFile } from "node:child_process"
import { readFile, writeFile } from "node:fs/promises"
import { promisify } from "node:util"
import { download, launch } from "./helpers/document-studio"

const verify = String.raw`
import sys, pyreadstat
def read(name):
    return pyreadstat.read_sav(name, output_format="dict", user_missing=True)
source, meta = read(sys.argv[1])
edited, review = read(sys.argv[2])
unsupported, other = read(sys.argv[3])
assert unsupported == source and other.variable_measure["zona"] == "ordinal"
assert meta.variable_measure == {"ingreso":"scale", "zona":"nominal", "peso_extra":"scale"}
assert meta.variable_value_labels == {"zona": {1:"Árbol", 2:"Ñandú"}}
for key in ("column_names", "column_labels", "variable_measure", "variable_value_labels",
            "original_variable_types", "variable_display_width", "file_encoding", "missing_ranges"):
    assert getattr(meta, key) == getattr(review, key)
assert source["ingreso"][0] == 0 and source["zona"][:2] == [1, 2]
source["ingreso"][0] = 152.25
source["zona"][:2] = [2, None]
assert edited == source
print("OK")
`

test.use({ locale: "es-PE" })
for (const width of [1440, 320]) {
  test("a numeric byte-compressed SAV keeps its native metadata and rejects unsupported levels at " + width,
    async ({ page }, info) => {
      await page.setViewportSize({ width, height: width === 320 ? 720 : 980 })
      const { dialog, editor, errors, sent, uploads } = await launch(page, true)
      const input = await readFile("tests/fixtures/studio-sav-compressed.sav")
      const source = info.outputPath("Muestra.sav")
      const unsupported = info.outputPath("Ordinal.sav")
      const ordinal = Buffer.from(input)
      // ReadStat display parameters, second variable. Valid SAV, but its
      // ordinal measure cannot be reduced to the editor's nominal type.
      expect(ordinal.readInt32LE(476)).toBe(1)
      ordinal.writeInt32LE(2, 476)
      await writeFile(unsupported, ordinal)
      await writeFile(source, input)
      const picker = dialog.getByTestId("studio-picker")
      await picker.setInputFiles(unsupported)
      const alert = dialog.getByRole("alert")
      await expect(alert).toContainText("Solo se admiten archivos .sav")
      for (const id of ["studio-sheet", "studio-revision", "sav-choice", "sav-dictionary", "sav-analyze",
        "studio-attach", "studio-download"]) await expect(dialog.getByTestId(id)).toHaveCount(0)
      await page.screenshot({ path: info.outputPath("rechazo.png"), animations: "disabled" })

      await picker.setInputFiles(source)
      await expect(alert).toHaveCount(0)
      const cell = (ref: string) => dialog.getByTestId("studio-sheet").locator('[data-cell="' + ref + '"]')
      const save = dialog.getByTestId("studio-download")
      const inputBox = dialog.getByTestId("studio-revision")
      await expect(cell("B2")).toHaveText("Árbol")
      await expect(save).toBeDisabled()
      await expect(dialog.getByTestId("studio-attach")).toHaveCount(0)
      await cell("A1").click()
      await expect(inputBox).toHaveAttribute("readonly", "")
      await dialog.getByTestId("sav-dictionary").click()
      const dictionary = page.getByTestId("sav-details")
      await expect(dictionary).toContainText("compresión por bytes")
      const variable = dictionary.getByTestId("sav-variable")
      await expect(variable.locator("option")).toHaveText(["ingreso · Ingreso neto", "zona · Zona", "peso_extra · Peso □"])
      await expect(dictionary.getByTestId("sav-field")).toContainText("F32.3")
      await variable.selectOption("1")
      await expect(dictionary.getByTestId("sav-field")).toContainText("F8.0")
      await expect(dictionary.locator("tbody td")).toHaveText(["1", "Árbol", "2", "Ñandú"])
      await page.screenshot({ path: info.outputPath("diccionario.png"), animations: "disabled" })
      await page.keyboard.press("Escape")
      await expect(dictionary).toBeHidden()

      await cell("A2").click()
      await inputBox.fill("152.25")
      await inputBox.blur()
      await expect(cell("A2")).toHaveText("152.25")
      const choices = dialog.getByTestId("sav-choice")
      await cell("B2").click()
      await choices.selectOption("Ñandú")
      await cell("B3").click()
      await choices.selectOption("")
      await dialog.getByRole("button", { name: "Deshacer", exact: true }).click()
      await expect(cell("B3")).toHaveText("Ñandú")
      await dialog.getByRole("button", { name: "Rehacer", exact: true }).click()
      await expect(choices).toHaveValue("")
      expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      await page.screenshot({ path: info.outputPath("edicion.png"), animations: "disabled" })

      const edited = await download(page)
      expect(edited.name).toBe("Muestra-v2.sav")
      const output = info.outputPath(edited.name)
      await writeFile(output, edited.buffer)
      expect(edited.buffer.subarray(0, 601)).toEqual(input.subarray(0, 601))
      expect(edited.buffer.length).toBe(input.length + 8)
      expect([...edited.buffer.subarray(601, 604)]).toEqual([253, 102, 253])
      expect(edited.buffer.readDoubleLE(609)).toBe(152.25)
      expect(edited.buffer[626]).toBe(255)
      expect(await readFile(source)).toEqual(input)
      expect(await readFile(unsupported)).toEqual(ordinal)
      if (process.env.SIRA_TEST_PYREADSTAT === "1") {
        const result = await promisify(execFile)("python3", ["-IB", "-c", verify, source, output, unsupported], {
          timeout: 30_000, env: { NODE_ENV: "test", PATH: process.env.PATH, LANG: "C.UTF-8", HOME: info.outputDir, OPENBLAS_NUM_THREADS: "1" },
        })
        expect(result.stdout.trim()).toBe("OK")
      }
      await picker.setInputFiles(output)
      await expect(save).toBeDisabled()
      await expect(cell("A2")).toHaveText("152.25")
      await expect(cell("B2")).toHaveText("Ñandú")
      await cell("B3").click()
      await expect(choices).toHaveValue("")
      await expect(choices.locator("option")).toHaveText(["Valor perdido", "1 · Árbol", "2 · Ñandú"])
      await expect(editor).toHaveValue("Borrador del chat")
      expect(uploads).toEqual([])
      expect(sent("/files/upload")).toEqual([])
      expect(sent("/ai/generate")).toEqual([])
      expect(errors).toEqual([])
    })
}
