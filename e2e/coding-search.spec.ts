import { expect, type Page } from "@playwright/test"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { diskTest as test, openFile, replaceEditor, setup } from "./helpers/coding-ide"

test.describe.configure({ timeout: 115_000 })
test.use({ locale: "es-PE" })

const url = "/codex/projects/code-project/editor/search"
const sample = "\uFEFF// Informe\r\n// 🌕 Precio.total + precio.total\r\n// precio.totalBruto\r\n"
const original = "export const coste = precio.total;"
const local = "export const local = precio.total + 17;"
const source = "src/balance.ts"

async function sources(file: string) {
  const path = (name: string) => join(file, "..", name)
  await mkdir(path("src"), { recursive: true })
  await writeFile(file, original)
  await writeFile(path(source), sample)
  await writeFile(path("src/índice.ts"), "export const otra = precioXtotal;")
  await writeFile(path("src/credentials.json"), '{"demo":"precio.total"}')
  await writeFile(path("src/memo.bin"), "precio.total")
  await writeFile(path("ignorado.ts"), "precio.total")
  await writeFile(path(".gitignore"), "ignorado.ts\n")
  return path
}

async function show(page: Page) {
  const ide = page.getByTestId("agentes-coding-ide")
  await ide.getByRole("button", { name: "Abrir archivo por nombre" }).click()
  await page.getByTestId("coding-search-trigger").click()
  const dialog = page.getByTestId("coding-search")
  const query = dialog.getByRole("combobox")
  await expect(query).toBeFocused()
  return { dialog, query, hits: dialog.getByTestId("code-result"), ide }
}

for (const width of [1518, 390, 320]) {
  test("project search jumps to a second literal, holds a dirty file and saves exactly one edit at " + width, async ({ page, disk }, info) => {
    const path = await sources(disk.file)
    await page.setViewportSize({ width, height: width > 700 ? 960 : 844 })
    const state = await setup(page, { editorApi: disk.api })
    const requests: Record<string, unknown>[] = []
    page.on("request", req => {
      if (req.method() === "POST" && req.url().endsWith(url)) requests.push(req.postDataJSON())
    })
    await openFile(page)
    await replaceEditor(page, local)
    const { query, hits, ide, dialog } = await show(page)
    const writes = () => state.requests.filter(r => r.startsWith("PUT "))
    const save = ide.getByTestId("agentes-coding-save")
    await query.fill("precio.total")
    await dialog.getByRole("button", { name: "Palabra completa" }).click()
    await query.press("Enter")
    await expect(hits).toHaveCount(3)
    await expect(dialog.getByRole("status")).toHaveText("3 resultados · 3 archivos · 1 borrador")
    await expect(hits.first()).toContainText("Borrador")
    await expect(hits.nth(1)).toContainText("2:7")
    await expect(hits.nth(2)).toContainText("2:22")
    expect(requests).toEqual([{ query: "precio.total", filter: "", wholeWord: true, matchCase: false }])
    await query.press("ArrowUp")
    await expect(hits.last()).toHaveAttribute("aria-selected", "true")
    expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath("project-search-" + width + ".png") })
    await query.press("Enter")
    await expect(dialog).toHaveCount(0)
    await expect(ide.getByTestId("coding-path")).toHaveAttribute("title", source)
    await expect(ide.getByRole("status").filter({ hasText: "Línea 2, columna 22" })).toBeVisible()
    await expect(ide.getByTestId("coding-pins").locator('[data-path="app.js"]')).toHaveAttribute("data-dirty", "true")
    await expect(ide.locator(".monaco-editor.focused").first()).toBeVisible()
    expect(writes()).toEqual([])
    expect(await readFile(path(source), "utf8")).toBe(sample)
    expect(await readFile(disk.file, "utf8")).toBe(original)
    await page.keyboard.insertText("importe")
    await expect(save).toBeEnabled()
    expect(writes()).toEqual([])
    await save.click()
    await expect(ide.getByText("Guardado y comprobado en el proyecto.")).toBeVisible()
    expect(await readFile(path(source), "utf8")).toBe(sample.replace(" + precio.total", " + importe"))
    expect(writes()).toHaveLength(1)
    expect(await readFile(disk.file, "utf8")).toBe(original)

    // A draft-only search never contacts the project and can restore a pin.
    await ide.locator(".view-lines").first().click()
    await page.keyboard.press("Control+Shift+f")
    await expect(query).toBeFocused()
    await dialog.getByRole("checkbox", { name: "Solo borradores" }).check()
    await query.fill("local")
    await query.press("Enter")
    await expect(hits).toHaveCount(1)
    await hits.first().click()
    await expect(ide.getByTestId("coding-path")).toHaveAttribute("title", "app.js")
    await expect(ide.locator(".monaco-editor.focused").first()).toBeVisible()
    await expect(ide.locator(".view-lines").first()).toContainText("17")
    expect(requests).toHaveLength(1)
    expect(writes()).toHaveLength(1)
    expect(await readFile(disk.file, "utf8")).toBe(original)
    expect(state.generated).toHaveLength(0)
    expect(state.errors).toEqual([])
  })
}

test("a changed result is refused before it can replace a draft or select a different occurrence", async ({ page, request, disk }) => {
  const path = await sources(disk.file)
  const params = { query: "Precio.total", matchCase: true, filter: "src/" }
  const target = disk.api + url
  expect((await request.post(target, { data: params })).status()).toBe(401)
  expect((await request.post(target, { data: params, headers: { "x-editor-fixture": "other" } })).status()).toBe(404)
  const state = await setup(page, { editorApi: disk.api })
  await openFile(page)
  const draft = "export const subtotal = 19;"
  await replaceEditor(page, draft)
  const { query, dialog, hits, ide } = await show(page)
  await query.fill("precio.total")
  await dialog.getByRole("button", { name: "Palabra completa" }).click()
  await query.press("Enter")
  // The saved app.js still contains precio.total, but the draft has removed it.
  await expect(hits).toHaveCount(2)
  await dialog.getByRole("button", { name: "Distinguir mayúsculas" }).click()
  await expect(hits).toHaveCount(0)
  await dialog.getByLabel("Filtrar por ruta").fill("src/")
  await query.fill("Precio.total")
  await query.press("Enter")
  await expect(hits).toHaveCount(1)
  const updated = sample + "// New revision\r\n"
  await writeFile(path(source), updated)
  await hits.click()
  await expect(ide.getByRole("alert")).toContainText("Cambió el archivo o su borrador")
  await expect(ide.getByTestId("coding-path")).toHaveAttribute("title", "app.js")
  await expect(ide.locator(".view-lines").first()).toContainText("subtotal")
  expect(await readFile(path(source), "utf8")).toBe(updated)
  expect(await readFile(disk.file, "utf8")).toBe(original)
  expect(state.requests.filter(r => r.startsWith("PUT "))).toEqual([])
  expect(state.errors).toEqual([])
})

test("an unavailable or cancelled project search keeps local matches and cannot reopen the dialog", async ({ page, disk }) => {
  await sources(disk.file)
  const state = await setup(page, { editorApi: disk.api })
  await openFile(page)
  await replaceEditor(page, local)
  const { hits, dialog, query } = await show(page)
  let first = true
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  await page.route("**" + url, async route => {
    if (first) {
      first = false
      return route.fulfill({ status: 502, json: { error: "search_unavailable" } })
    }
    await delayed
    await route.fulfill({ status: 200, json: { hits: [], scanned: 0, skipped: 0, truncated: false } }).catch(() => {})
  })
  await query.fill("local")
  await query.press("Enter")
  await expect(dialog.getByRole("alert")).toContainText("Puedes revisar los borradores")
  await expect(hits).toHaveCount(1)
  await expect(hits.first()).toContainText("Borrador")
  await query.fill("subtotal")
  await query.press("Enter")
  await dialog.getByRole("button", { name: "Detener" }).click()
  await expect(hits).toHaveCount(0)
  await expect(dialog.getByRole("alert")).toHaveCount(0)
  await page.keyboard.press("Escape")
  release()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Abrir archivo por nombre" })).toBeFocused()
  expect(state.requests.filter(r => r.startsWith("PUT "))).toEqual([])
  expect(state.errors).toEqual([])
})
