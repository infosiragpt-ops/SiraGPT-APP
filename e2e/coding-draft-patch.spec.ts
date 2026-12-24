import { expect, type Page, type Locator } from "@playwright/test"
import { createHash } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { diskTest as test, openFile, replaceEditor, setup } from "./helpers/coding-ide"
import { verifyDraftPatch } from "../tests/fixtures/verify-draft-patch"

test.describe.configure({ timeout: 110_000 })
test.use({ locale: "es-PE" })

const first = { path: "app.js", original: "export const total = 4;", text: "export const total = 8;" }
const second = {
  path: "ui/resumen.ts",
  original: "\uFEFF// Informe de abril\r\nexport const título = 'Detalle';\r\n",
  text: "\uFEFF// Informe de abril\r\nexport const título = 'Resumen';\r\n",
}
async function download(page: Page, review: Locator) {
  const event = page.waitForEvent("download")
  await review.getByTestId("draft-download").click()
  const item = await event
  expect(item.suggestedFilename()).toBe("sira-drafts.patch")
  return readFile(await item.path())
}

for (const width of [1518, 390, 320]) {
  test("exports scoped drafts, checks with Git and leaves project files intact at " + width, async ({ page, disk }, info) => {
    const other = join(disk.file, "..", second.path)
    await mkdir(join(disk.file, "..", "ui"), { recursive: true })
    await writeFile(disk.file, first.original)
    await writeFile(other, second.original)
    await page.setViewportSize({ width, height: width < 350 ? 640 : 934 })
    const state = await setup(page, { editorApi: disk.api })
    const ide = page.getByTestId("agentes-coding-ide")
    const changes = ide.getByTestId("agentes-coding-pane-changes")
    const review = ide.getByTestId("draft-review")
    const saved = ide.getByTestId("agentes-coding-changes-unlinked")
    const button = (name: string) => review.getByRole("button", { name, exact: true })
    const check = (path: string) => review.getByRole("checkbox", { name: "Incluir " + path, exact: true })
    const assertUnchanged = async () => {
      expect(await readFile(disk.file, "utf8")).toEqual(first.original)
      expect(await readFile(other, "utf8")).toEqual(second.original)
      expect(state.requests.filter(path => /^(PUT|PATCH|DELETE) |^POST .*\/(publish|files?|exec|runs|generate)\b/.test(path))).toEqual([])
    }
    await expect(ide.getByTestId("agentes-coding-file-tree").getByText("resumen.ts")).toHaveCount(1)
    await openFile(page)
    await ide.getByTestId("coding-pin-current").click()
    await replaceEditor(page, first.text)
    await expect(ide.getByTestId("pinned-file")).toHaveAttribute("data-dirty", "true")
    await ide.getByRole("button", { name: "Abrir archivo por nombre" }).click()
    const input = page.getByTestId("coding-quick-open").getByRole("combobox")
    await input.fill(second.path)
    await input.press("Enter")
    await expect(ide.getByTestId("coding-path")).toHaveAttribute("title", second.path)
    await expect(ide.locator(".view-lines").first()).toContainText("Detalle")
    await replaceEditor(page, second.text.slice(1))
    await expect(ide.locator(".view-lines").first()).toContainText("Resumen")
    await changes.click()
    await expect(review.getByTestId("draft-patch-file")).toHaveCount(2)
    await expect(review).toContainText("2 archivos seleccionados")
    await expect(saved).toHaveCount(0)
    await expect(ide.getByTestId("agentes-coding-save")).toHaveCount(0)
    const explorer = ide.getByTestId("agentes-coding-file-tree")
    if (width <= 390) {
      await expect(explorer).toBeHidden()
      await ide.getByRole("button", { name: "Mostrar explorador de archivos" }).click()
      await expect(explorer).toBeVisible()
      await ide.getByRole("button", { name: "Ocultar explorador de archivos" }).click()
      await expect(explorer).toBeHidden()
      expect(await review.locator("pre").evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
    } else await expect(explorer).toBeVisible()
    await expect(review.locator("pre")).toContainText("-export const título = 'Detalle';")
    await expect(review.locator("pre")).toContainText("+export const título = 'Resumen';")
    await expect(review.locator("details code")).toHaveText(createHash("sha256").update(second.original).digest("hex"))
    for (const el of [review, review.locator(".draft-review-main"), review.locator(".draft-review-footer")]) {
      expect(await el.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
    }
    await page.screenshot({ path: info.outputPath("patch-" + width + ".png"), animations: "disabled" })
    await assertUnchanged()
    verifyDraftPatch(await download(page, review), [first, second])
    await check(second.path).uncheck()
    await button("Ver cambios en " + first.path).click()
    await expect(review.locator("pre")).toContainText("Sin salto final")
    await button("Proyecto").click()
    await expect(saved).toBeVisible()
    await expect(review).toContainText("excluye los borradores")
    await button("Borradores · 2").click()
    await expect(check(second.path)).not.toBeChecked()
    await expect(check(first.path)).toBeChecked()
    const one = await download(page, review)
    verifyDraftPatch(one, [first])
    expect(one.toString()).not.toContain(second.path)
    await check(first.path).uncheck()
    await expect(review.getByTestId("draft-download")).toBeDisabled()
    await button("Ver cambios en " + second.path).click()
    await review.getByTestId("draft-show").first().press("Control+s")
    await expect(ide.getByText("Abre el archivo en el editor para guardar ese borrador en el proyecto.")).toBeVisible()
    await button("Abrir en el editor").click()
    await expect(ide.getByTestId("agentes-coding-save")).toBeEnabled()
    await expect(explorer).toBeVisible()
    await expect(ide.locator(".view-lines").first()).toContainText("Resumen")
    await expect(ide.getByTestId("pinned-file")).toHaveAttribute("data-dirty", "true")
    await assertUnchanged()
    expect(state.errors).toEqual([])
  })
}

test("keeps unreviewable content out of the diff and blocks the download", async ({ page, disk }) => {
  const sample = "password = synthetic_example"
  await writeFile(disk.file, sample)
  const state = await setup(page, { editorApi: disk.api })
  await openFile(page)
  const ide = page.getByTestId("agentes-coding-ide")
  await replaceEditor(page, "contenido reemplazado")
  await ide.getByTestId("agentes-coding-pane-changes").click()
  const review = ide.getByTestId("draft-review")
  await expect(review.getByTestId("draft-blocked")).toContainText("privado")
  await expect(review.locator("pre")).toHaveCount(0)
  await expect(review).not.toContainText("synthetic_example")
  await expect(review.getByTestId("draft-download")).toBeDisabled()
  expect(await readFile(disk.file, "utf8")).toBe(sample)
  expect(state.requests.filter(path => path.startsWith("PUT "))).toEqual([])
  expect(state.errors).toEqual([])
})
