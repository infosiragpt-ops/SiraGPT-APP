import { expect, type Locator } from "@playwright/test"
import { readFile, writeFile } from "node:fs/promises"
import { diskTest as test, openFile, replaceEditor, setup } from "./helpers/coding-ide"

test.use({ locale: "es-PE" })
test.describe.configure({ timeout: 105_000 })

const base = [
  'const nombre = "Lima";',
  "const divisor = 3;",
  "const coste = 12;",
  "const comision = 0;",
  "const tasa = 1;",
  "const cantidad = 10;",
  "const resultado = coste * cantidad;",
  "module.exports = { nombre, resultado };",
].join("\n")
const mine = base.replace("Lima", "Cusco").replace("12;", "13;").replace("tasa = 1", "tasa = 2")
const theirs = base.replace("Lima", "Arequipa").replace("12;", "14;").replace("10;", "20;")
const later = theirs.replace("{ nombre, resultado }", "{ nombre, coste, resultado }")
const resolved = later.replace("Arequipa", "Cusco").replace("14;", "18;").replace("tasa = 1", "tasa = 2")

async function usable(control: Locator) {
  await expect(control).toBeVisible()
  const size = await control.boundingBox()
  expect(size!.height).toBeGreaterThanOrEqual(44)
  expect(size!.width).toBeGreaterThanOrEqual(44)
}

for (const width of [1366, 390, 320]) {
  test("resolves two overlapping blocks and rechecks a concurrent edit before saving at " + width,
    async ({ page, disk }, info) => {
      await page.setViewportSize({ width, height: width === 320 ? 660 : width === 390 ? 844 : 900 })
      await writeFile(disk.file, base)
      const state = await setup(page, { editorApi: disk.api })
      await openFile(page)
      const writes = () => state.requests.filter(r => r.startsWith("PUT ")).length
      const ide = page.getByTestId("agentes-coding-ide")
      const save = ide.getByTestId("agentes-coding-save")
      const compare = ide.getByRole("button", { name: "Comparar versiones" }).first()
      const review = page.getByTestId("coding-file-review")
      const panel = page.getByTestId("coding-conflicts")
      const button = (name: string) => panel.getByRole("button", { name, exact: true })
      const read = () => readFile(disk.file, "utf8")
      if (width < 600) await usable(save)
      await replaceEditor(page, mine)
      await writeFile(disk.file, theirs)
      await save.click()
      await compare.click()
      await review.getByRole("button", { name: "Resolver por bloques (2)" }).click()
      await expect(panel.getByRole("heading")).toHaveText("Bloque 1 de 2")
      await expect(button("Preparar borrador")).toBeDisabled()
      await expect(panel).toContainText("Arequipa")
      await expect(panel).toContainText("Cusco")
      await button("Mi borrador").click()
      if (width < 600) {
        for (const name of ["Mi borrador", "Proyecto", "Bloque siguiente", "Escribir mi versión", "Ir al pendiente"]) {
          await usable(button(name))
        }
      }
      expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
      await page.screenshot({ path: info.outputPath("choose-block-" + width + ".png") })

      await button("Ir al pendiente").click()
      await expect(panel.getByRole("heading")).toHaveText("Bloque 2 de 2")
      await button("Escribir mi versión").click()
      const custom = panel.getByRole("textbox", { name: "Resultado del bloque" })
      await custom.fill("const coste = 18;\n")
      page.once("dialog", dialog => dialog.dismiss())
      await custom.press("Escape")
      await expect(custom).toHaveValue("const coste = 18;\n")
      await custom.press("Control+s")
      await expect(save).toBeDisabled()
      expect(writes()).toBe(1)
      await button("Bloque anterior").click()
      await expect(button("Mi borrador")).toHaveAttribute("aria-pressed", "true")
      await button("Bloque siguiente").click()
      await expect(custom).toHaveValue("const coste = 18;\n")
      await expect(button("Preparar borrador")).toBeEnabled()
      await page.screenshot({ path: info.outputPath("resolve-block-" + width + ".png") })
      await button("Preparar borrador").click()
      await expect(panel).toBeHidden()
      await expect(ide).toContainText("Borrador preparado")
      expect(await read()).toBe(theirs)
      expect(writes()).toBe(1)

      await writeFile(disk.file, later)
      await save.click()
      await expect(compare).toBeVisible()
      expect(await read()).toBe(later)
      expect(writes()).toBe(2)
      await compare.click()
      await review.getByRole("button", { name: "Combinar en borrador" }).click()
      expect(await read()).toBe(later)
      await save.click()
      await expect(ide).toContainText("Guardado y comprobado")
      expect(await read()).toBe(resolved)
      expect(writes()).toBe(3)
      expect(state.errors).toEqual([])
    })
}
