import { expect, type Page } from "@playwright/test"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { diskTest as test, openFile, replaceEditor, setup } from "./helpers/coding-ide"

test.describe.configure({ timeout: 130_000 })
test.use({ locale: "es-PE" })

const base = "export const coste = precio.total;"
const draft = "export const local = precio.total + 17;"
const extra = "\uFEFF// Informe\r\n// 🌕 Precio.total + precio.total\r\n// precio.totalBruto\r\n"
const next = "importe.enero"
const target = "balance.ts"

async function prepare(page: Page, disk: { file: string; api: string }) {
  const other = join(disk.file, "..", target)
  await writeFile(disk.file, base)
  await writeFile(other, extra)
  const state = await setup(page, { editorApi: disk.api })
  const ide = page.getByTestId("agentes-coding-ide")
  const project = page.getByTestId("coding-search")
  const panel = page.getByTestId("coding-replace")
  const check = panel.getByTestId("replace-check")
  const hits = panel.getByTestId("replace-hit")
  const staged = ide.getByTestId("replace-staged")
  const pin = (name: string) => ide.locator('[data-path="' + name + '"][data-testid="pinned-file"]')
  const opened = ide.getByTestId("coding-path")
  const writes = () => state.requests.filter(url => url.startsWith("PUT "))
  async function start() {
    await ide.getByRole("button", { name: "Abrir archivo por nombre" }).click()
    await page.getByTestId("coding-search-trigger").click()
    await project.getByRole("button", { name: "Palabra completa" }).click()
    await project.getByRole("combobox").fill("precio.total")
    await project.getByRole("combobox").press("Enter")
    await expect(project.getByTestId("code-result")).toHaveCount(3)
    await project.getByTestId("replace-open").click()
    await expect(hits).toHaveCount(3)
    await expect(panel.getByRole("textbox")).toBeFocused()
    await expect(check).toBeDisabled()
    await panel.getByRole("textbox").fill(next)
    await panel.getByRole("button", { name: "Marcar todo" }).click()
    await hits.nth(1).getByRole("checkbox").uncheck()
    await expect(panel.getByText("2 cambios en 2 archivos")).toBeVisible()
    await expect(hits.locator("ins")).toHaveCount(2)
  }
  await openFile(page)
  await replaceEditor(page, draft)
  return { ide, project, panel, check, hits, staged, pin, writes, other, start, opened, errors: state.errors }
}

for (const width of [1518, 390, 320]) {
  test("reviews selected occurrences, undoes both drafts and verifies individual CAS saves at " + width, async ({ page, disk }, info) => {
    await page.setViewportSize({ width, height: width < 350 ? 640 : 894 })
    const { ide, panel, check, staged, pin, writes, other, start, opened, errors } = await prepare(page, disk)
    const shot = (action: string) => page.screenshot({ path: info.outputPath("replace-" + action + "-" + width + ".png"), animations: "disabled" })
    async function checkLayout() {
      for (const item of [panel, panel.locator(".code-replace-scroll")]) {
        expect(await item.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
      }
      if (width <= 390) {
        const smallest = () => panel.locator("button:visible").evaluateAll(buttons => Math.min(...buttons.flatMap(b => {
          const { width, height } = b.getBoundingClientRect()
          return [width, height]
        })))
        await expect.poll(smallest).toBeGreaterThanOrEqual(44)
      }
    }
    const before = async () => {
      expect(writes()).toHaveLength(0)
      expect(await readFile(disk.file, "utf8")).toBe(base)
      expect(await readFile(other, "utf8")).toBe(extra)
    }
    const draftChanged = draft.replace("precio.total", next)
    const otherChanged = extra.replace(" + precio.total", " + " + next)
    await start()
    await checkLayout()
    await shot("select")
    await check.click()
    await expect(panel.getByTestId("replace-preview")).toHaveCount(2)
    await expect(panel.getByTestId("replace-after").first()).toContainText(draftChanged)
    await expect(panel.getByTestId("replace-after").last()).toContainText("// 🌕 Precio.total + " + next)
    await expect(panel.getByTestId("replace-before").last()).toContainText("Precio.total + precio.total")
    await checkLayout()
    await shot("review")
    await before()
    await check.click()
    await expect(staged).toBeVisible()
    await expect(panel).toHaveCount(0)
    await expect(ide).not.toHaveCSS("pointer-events", "none")
    await expect(pin("app.js")).toHaveAttribute("data-dirty", "true")
    await expect(pin(target)).toHaveAttribute("data-dirty", "true")
    await expect(ide.locator(".view-lines").first()).toContainText("importe")
    await expect(ide.locator(".view-lines").first()).toContainText("17")
    await shot("buffer")
    await before()
    await staged.getByRole("button", { name: "Deshacer grupo" }).click()
    await expect(staged).toHaveCount(0)
    await expect(pin("app.js")).toHaveAttribute("data-dirty", "true")
    await expect(pin(target)).toHaveAttribute("data-dirty", "false")
    await expect(ide.locator(".view-lines").first()).toContainText("precio")
    await expect(ide.locator(".view-lines").first()).toContainText("17")
    await before()

    await start()
    await check.click()
    await expect(check).toHaveText("Preparar borradores")
    await check.click()
    await expect(staged).toBeVisible()
    await pin(target).locator(".code-pin-open").click()
    await expect(opened).toHaveAttribute("title", target)
    await expect(ide.locator(".view-lines").first()).toContainText("importe")
    await expect(staged).toBeVisible()
    await before()
    const save = ide.getByTestId("agentes-coding-save")
    await save.click()
    await expect(ide.getByText("Guardado y comprobado en el proyecto.")).toBeVisible()
    await expect(staged).toHaveCount(0)
    expect(writes()).toHaveLength(1)
    expect(await readFile(other, "utf8")).toBe(otherChanged)
    expect(await readFile(disk.file, "utf8")).toBe(base)
    await pin("app.js").locator(".code-pin-open").click()
    await expect(opened).toHaveAttribute("title", "app.js")
    await expect(ide.locator(".view-lines").first()).toContainText("17")
    await save.click()
    await expect(ide.getByText("Guardado y comprobado en el proyecto.")).toBeVisible()
    expect(writes()).toHaveLength(2)
    expect(await readFile(other, "utf8")).toBe(otherChanged)
    expect(await readFile(disk.file, "utf8")).toBe(draftChanged)
    expect(errors).toEqual([])
  })
}

test("a changed second file after the preview cancels staging without overwriting either file", async ({ page, disk }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { ide, panel, check, staged, writes, other, start, errors } = await prepare(page, disk)
  await start()
  await check.click()
  await expect(check).toHaveText("Preparar borradores")
  const changed = extra + "// Cambio concurrente\r\n"
  await writeFile(other, changed)
  await check.click()
  await expect(panel.getByRole("alert")).toContainText("Cambió una versión")
  await expect(staged).toHaveCount(0)
  await expect(ide.getByTestId("pinned-file")).toHaveCount(0)
  await panel.getByRole("button", { name: "Cambiar selección" }).click()
  await panel.getByRole("button", { name: "Volver a los resultados" }).click()
  await expect(page.getByTestId("coding-search").getByRole("combobox")).toHaveValue("precio.total")
  await page.keyboard.press("Escape")
  await expect(ide.locator(".view-lines").first()).toContainText("17")
  expect(writes()).toHaveLength(0)
  expect(await readFile(disk.file, "utf8")).toBe(base)
  expect(await readFile(other, "utf8")).toBe(changed)
  expect(errors).toEqual([])
})

test("cancelling the final read ignores a late successful response", async ({ page, disk }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { panel, check, staged, writes, other, start, errors } = await prepare(page, disk)
  await start()
  await check.click()
  await expect(check).toHaveText("Preparar borradores")
  let release!: () => void, received!: () => void, done!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const late = new Promise<void>(resolve => { received = resolve })
  const settled = new Promise<void>(resolve => { done = resolve })
  await page.route("**/projects/code-project/file?**", async route => {
    const url = new URL(route.request().url())
    if (url.searchParams.get("path") !== target) return route.fallback()
    const response = await page.request.get(disk.api + url.pathname.replace(/^\/api/, "") + url.search, {
      headers: { "x-editor-fixture": "code-user" },
    })
    received()
    expect(response.status()).toBe(200)
    await gate
    await route.fulfill({ response }).catch(() => {})
    done()
  })
  try {
    await check.click()
    await late
    await expect(check).toHaveText("Cancelar")
    await check.click()
    await expect(check).toHaveText("Preparar borradores")
  } finally { release() }
  await settled
  await expect(panel.getByTestId("replace-preview")).toHaveCount(2)
  await expect(staged).toHaveCount(0)
  expect(writes()).toHaveLength(0)
  expect(await readFile(disk.file, "utf8")).toBe(base)
  expect(await readFile(other, "utf8")).toBe(extra)
  expect(errors).toEqual([])
})
