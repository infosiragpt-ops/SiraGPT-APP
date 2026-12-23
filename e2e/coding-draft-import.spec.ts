import { expect, type Page } from "@playwright/test"
import { createHash } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { downloadDrafts, reviewDraft } from "../lib/agentes-coding/draft-patch"
import { diskTest as test, openFile, replaceEditor, setup } from "./helpers/coding-ide"

test.describe.configure({ timeout: 125_000 })
test.use({ locale: "es-PE" })

const main = { path: "app.js", original: "export const coste = 4;", text: "export const coste = 12;" }
const report = {
  path: "balance.ts",
  original: "\uFEFF// Informe de abril\r\nexport const año = 2025;\r\n",
  text: "\uFEFF// Resumen 🌕 de abril\r\nexport const año = 2026;\r\n// " + "letra".repeat(165) + "FIN_DE_LA_LÍNEA\r\n",
}
type Disk = { file: string; api: string }

async function patch() {
  return Buffer.from(downloadDrafts(await Promise.all([main, report].map(async file => {
    const revision = createHash("sha256").update(file.original).digest("hex")
    const result = await reviewDraft({ ...file, revision })
    if ("issue" in result) throw Error(result.issue)
    return result
  }))))
}

async function originals(disk: Disk) {
  await writeFile(disk.file, main.original)
  await writeFile(join(disk.file, "..", report.path), report.original)
}

async function start(page: Page, disk: Disk, active = true) {
  const other = join(disk.file, "..", report.path)
  const state = await setup(page, { editorApi: disk.api })
  const ide = page.getByTestId("agentes-coding-ide")
  const staged = ide.getByTestId("replace-staged")
  const pin = (name: string) => ide.locator('[data-path="' + name + '"][data-testid="pinned-file"]')
  const dialog = page.getByTestId("draft-import")
  const confirm = dialog.getByTestId("draft-import-confirm")
  const pick = (buffer: Buffer) => dialog.getByTestId("draft-import-file").setInputFiles({
    name: "sira-drafts.patch", mimeType: "text/x-patch", buffer,
  })
  if (active) await openFile(page)
  const launch = async () => {
    await ide.getByTestId("agentes-coding-pane-changes").click()
    await ide.getByTestId("draft-import-open").click()
    await expect(dialog).toBeVisible()
  }
  await launch()
  const startAt = state.requests.length
  const reads = () => state.requests.slice(startAt).filter(request => request === "GET /codex/projects/code-project/file")
  const writes = () => state.requests.slice(startAt).filter(request =>
    /^(PUT|PATCH|DELETE) |^POST .*\/(publish|files?|exec|runs|generate)\b/.test(request))
  async function intact() {
    expect(writes()).toEqual([])
    expect(await readFile(disk.file, "utf8")).toEqual(main.original)
    expect(await readFile(other, "utf8")).toEqual(report.original)
  }
  const include = (path: string) => dialog.getByRole("checkbox", { name: "Incluir " + path, exact: true })
  return { ide, dialog, confirm, launch, pick, pin, staged, reads, writes, include, intact, other, errors: state.errors }
}

for (const width of [1440, 390, 320]) {
  test("reimports two files for review and undoes both without saving at " + width, async ({ page, disk }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 892 })
    if (width === 390) await page.addInitScript(() => localStorage.setItem("theme", "dark"))
    await originals(disk)
    const { ide, dialog, confirm, pick, pin, staged, reads, include, intact, errors } = await start(page, disk)
    const layout = async (action: string) => {
      for (const el of [dialog, dialog.locator(".draft-import-scroll"), dialog.locator(".draft-import-footer")]) {
        expect(await el.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
      }
      await expect(confirm).toBeInViewport()
      await page.screenshot({ path: info.outputPath("import-" + action + "-" + width + ".png"), animations: "disabled" })
    }
    await pick(await patch())
    await expect(include(main.path)).toBeChecked()
    await expect(include(report.path)).toBeChecked()
    await expect(confirm).toHaveText("Verificar originales")
    expect(reads()).toHaveLength(0)
    await layout("select")
    await confirm.click()
    await expect(confirm).toHaveText("Preparar borradores")
    await expect(dialog.locator("details.draft-import-preview")).toHaveCount(2)
    await expect(dialog.locator("pre").first()).toContainText("+" + main.text)
    await expect(dialog.locator("pre").first()).toContainText("Sin salto final")
    await dialog.locator(".draft-import-preview > summary").last().click()
    await expect(dialog.locator("pre").last()).toContainText("FIN_DE_LA_LÍNEA")
    await expect(dialog.locator("pre").last()).toContainText("Resumen 🌕")
    await page.keyboard.press("Control+s")
    await expect(dialog).toBeVisible()
    expect(reads()).toHaveLength(2)
    await layout("preview")
    await intact()
    await confirm.click()
    await expect(staged).toBeVisible()
    await expect(dialog).toHaveCount(0)
    expect(reads()).toHaveLength(4)
    for (const file of [main, report]) await expect(pin(file.path)).toHaveAttribute("data-dirty", "true")
    await expect(ide.locator(".view-lines").first()).toContainText("12")
    await intact()
    await staged.getByRole("button", { name: "Deshacer grupo" }).click()
    await expect(staged).toHaveCount(0)
    for (const file of [main, report]) await expect(pin(file.path)).toHaveAttribute("data-dirty", "false")
    await expect(ide.locator(".view-lines").first()).toContainText("4")
    await intact()
    expect(errors).toEqual([])
  })
}

test("rejects unfamiliar or protected input locally, skips an unchecked file and saves only on request", async ({ page, disk }) => {
  await originals(disk)
  const { ide, dialog, confirm, pick, pin, staged, reads, writes, include, intact, other, errors } = await start(page, disk, false)
  const bytes = await patch()
  await pick(Buffer.from(bytes.toString().slice(bytes.indexOf("diff --git"))))
  await expect(dialog.getByRole("alert")).toContainText("otro formato")
  await expect(confirm).toHaveCount(0)
  await pick(Buffer.from(bytes.toString().replaceAll(main.path, ".env")))
  await expect(dialog.getByRole("alert")).toContainText("protegidos")
  await expect(confirm).toHaveCount(0)
  await pick(bytes)
  await include(main.path).uncheck()
  await include(report.path).uncheck()
  await expect(confirm).toBeDisabled()
  await include(report.path).check()
  expect(reads()).toHaveLength(0)
  await confirm.click()
  await expect(confirm).toHaveText("Preparar borradores")
  await expect(dialog.locator("pre")).toHaveCount(1)
  await expect(dialog.locator("pre")).toContainText("FIN_DE_LA_LÍNEA")
  expect(reads()).toHaveLength(1)
  await confirm.click()
  await expect(staged).toBeVisible()
  await expect(pin(report.path)).toHaveAttribute("data-dirty", "true")
  await expect(pin(main.path)).toHaveCount(0)
  await intact()
  await pin(report.path).locator(".code-pin-open").click()
  await expect(ide.locator(".view-lines").first()).toContainText("2026")
  await intact()
  await ide.getByTestId("agentes-coding-save").click()
  await expect(ide.getByText("Guardado y comprobado en el proyecto.")).toBeVisible()
  await expect(staged).toHaveCount(0)
  expect(writes()).toEqual(["PUT /codex/projects/code-project/file"])
  expect(await readFile(other, "utf8")).toBe(report.text)
  expect(await readFile(disk.file, "utf8")).toBe(main.original)
  expect(errors).toEqual([])
})

test("does not stage the first file if the second changes after preview", async ({ page, disk }) => {
  await originals(disk)
  const { ide, dialog, confirm, pick, pin, staged, writes, reads, other, errors } = await start(page, disk)
  await pick(await patch())
  await confirm.click()
  await expect(confirm).toHaveText("Preparar borradores")
  const changed = report.original.replace("2025", "2027")
  await writeFile(other, changed)
  await confirm.click()
  await expect(dialog.getByRole("alert")).toContainText("Algún archivo cambió")
  await expect(confirm).toHaveText("Verificar originales")
  await expect(dialog.locator("pre")).toHaveCount(0)
  expect(reads()).toHaveLength(4)
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  await expect(staged).toHaveCount(0)
  await expect(pin(main.path)).toHaveCount(0)
  await expect(pin(report.path)).toHaveCount(0)
  await expect(ide.locator('[data-dirty="true"]')).toHaveCount(0)
  expect(writes()).toEqual([])
  expect(await readFile(other, "utf8")).toBe(changed)
  expect(await readFile(disk.file, "utf8")).toBe(main.original)
  expect(errors).toEqual([])
})

test("cancels a slow recheck and discards the late reply without changing drafts", async ({ page, disk }) => {
  await originals(disk)
  const { ide, dialog, confirm, pick, staged, intact, errors } = await start(page, disk)
  await pick(await patch())
  await confirm.click()
  await expect(confirm).toHaveText("Preparar borradores")
  let release!: () => void, received!: () => void, done!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const late = new Promise<void>(resolve => { received = resolve })
  const settled = new Promise<void>(resolve => { done = resolve })
  await page.route("**/projects/code-project/file?**", async route => {
    const url = new URL(route.request().url())
    if (url.searchParams.get("path") !== report.path) return route.fallback()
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
    await confirm.click()
    await late
    await dialog.getByRole("button", { name: "Cancelar", exact: true }).click()
    await expect(confirm).toHaveText("Preparar borradores")
  } finally { release() }
  await settled
  await expect(dialog.locator(".draft-import-preview")).toHaveCount(2)
  await dialog.getByRole("button", { name: "Volver a la selección de archivos" }).click()
  await expect(confirm).toHaveText("Verificar originales")
  await dialog.getByRole("button", { name: "Cerrar importación" }).click()
  await expect(dialog).toHaveCount(0)
  await expect(staged).toHaveCount(0)
  await expect(ide.locator('[data-dirty="true"]')).toHaveCount(0)
  await intact()
  expect(errors).toEqual([])
})

test("a real download can be reviewed in a new tab without mutating its source", async ({ page, disk }) => {
  await originals(disk)
  const state = await setup(page, { editorApi: disk.api })
  await openFile(page)
  await replaceEditor(page, main.text)
  const source = page.getByTestId("agentes-coding-ide")
  await expect(source.locator(".view-lines").first()).toContainText("12")
  await source.getByTestId("agentes-coding-pane-changes").click()
  const event = page.waitForEvent("download")
  await source.getByTestId("draft-download").click()
  const download = await event
  const data = await readFile(await download.path())
  const next = await page.context().newPage()
  try {
    const { ide, confirm, pick, staged, intact, errors } = await start(next, disk)
    await pick(data)
    await confirm.click()
    await expect(confirm).toHaveText("Preparar borradores")
    await confirm.click()
    await expect(staged).toBeVisible()
    await expect(ide.locator(".view-lines").first()).toContainText("12")
    await staged.getByRole("button", { name: "Deshacer grupo" }).click()
    await expect(ide.locator(".view-lines").first()).toContainText("4")
    await intact()
    expect(errors).toEqual([])
  } finally { await next.close() }
  await expect(source.getByTestId("draft-review").locator("pre")).toContainText("+" + main.text)
  expect(state.requests.filter(req => req.startsWith("PUT "))).toEqual([])
  expect(state.errors).toEqual([])
})
