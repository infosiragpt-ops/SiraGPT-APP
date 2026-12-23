import { expect, type Page } from "@playwright/test"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { diskTest as test, replaceEditor, setup } from "./helpers/coding-ide"

test.describe.configure({ timeout: 115_000 })
test.use({ locale: "es-PE" })

const first = "api/entry.ts"
const second = "ui/entry.ts"
const base = "export const api = 1;"
const baseUI = "export const ui = 2;"
const edited = "export const api = 101;"
const editedUI = "export const ui = 202;"

async function open(page: Page, path: string) {
  const ide = page.getByTestId("agentes-coding-ide")
  await ide.getByRole("button", { name: "Abrir archivo por nombre" }).click()
  const input = page.getByTestId("coding-quick-open").getByRole("combobox")
  await input.fill(path)
  await input.press("Enter")
  await expect(ide.getByTestId("coding-path")).toHaveAttribute("title", path)
  await expect(ide.locator(".monaco-editor").first()).toBeVisible()
}

function tab(page: Page, path: string) {
  return page.getByTestId("coding-pins").locator('[data-path="' + path + '"]')
}

for (const width of [1518, 390, 320]) {
  test("pinned files keep independent drafts and CAS after a project edit at " + width, async ({ page, disk }, info) => {
    const file = (path: string) => join(disk.file, "..", path)
    for (const folder of ["api", "ui"]) await mkdir(file(folder), { recursive: true })
    await writeFile(file(first), base)
    await writeFile(file(second), baseUI)
    await page.setViewportSize({ width, height: width > 700 ? 960 : 844 })
    const state = await setup(page, { editorApi: disk.api })
    const dialogs: string[] = []
    let approved = false
    page.on("dialog", async d => {
      dialogs.push(d.message())
      if (approved) await d.accept()
      else await d.dismiss()
    })
    const ide = page.getByTestId("agentes-coding-ide")
    const pin = ide.getByTestId("coding-pin-current")
    const firstTab = tab(page, first)
    const secondTab = tab(page, second)
    const save = ide.getByTestId("agentes-coding-save")
    const lines = ide.locator(".view-lines").first()
    const writes = () => state.requests.filter(r => r.startsWith("PUT "))
    await expect(ide.getByTestId("agentes-coding-file-tree").getByText("entry.ts")).toHaveCount(2)
    await open(page, first)
    await pin.click()
    await replaceEditor(page, edited)
    await expect(firstTab).toHaveAttribute("data-dirty", "true")
    await open(page, second)
    await pin.click()
    await expect(firstTab.locator("bdi")).toHaveText(first)
    await expect(secondTab.locator("bdi")).toHaveText(second)
    await replaceEditor(page, editedUI)
    await expect(secondTab).toHaveAttribute("data-dirty", "true")
    expect(await readFile(file(first), "utf8")).toBe(base)
    expect(await readFile(file(second), "utf8")).toBe(baseUI)
    expect(writes()).toHaveLength(0)
    await expect(firstTab.locator("bdi")).toBeInViewport({ ratio: .95 })
    await expect(secondTab.locator("bdi")).toBeInViewport({ ratio: .95 })
    await page.screenshot({ path: info.outputPath("tabs-" + width + ".png"), animations: "disabled" })

    // Exercise an unavailable recovery store. The live pin must still
    // hold its original version and the exact local draft.
    await page.evaluate(() => {
      for (const k of Object.keys(sessionStorage)) if (k.startsWith("siragpt:editor-draft:")) sessionStorage.removeItem(k)
    })
    const receive = page.waitForEvent("download")
    await firstTab.getByRole("button", { name: /Descargar borrador/ }).click()
    const backup = await receive
    expect(backup.suggestedFilename()).toBe("entry.ts.draft.txt")
    expect(await readFile(await backup.path(), "utf8")).toBe(edited)
    expect(writes()).toHaveLength(0)
    await firstTab.getByRole("button", { name: /Abrir/ }).click()
    await expect(lines).toContainText("101")
    await expect(secondTab).toHaveAttribute("data-dirty", "true")
    expect(dialogs).toEqual([])
    await secondTab.getByRole("button", { name: /Desfijar/ }).click()
    expect(dialogs).toEqual([expect.stringContaining(second)])
    await expect(secondTab).toBeVisible()
    await save.click()
    await expect(save).toBeDisabled()
    await expect(firstTab).toHaveAttribute("data-dirty", "false")
    expect(await readFile(file(first), "utf8")).toBe(edited)
    expect(await readFile(file(second), "utf8")).toBe(baseUI)
    expect(writes()).toHaveLength(1)
    await ide.getByTestId("agentes-coding-ide-collapse").click()
    expect(dialogs.at(-1)).toContain("1 archivo")
    await expect(ide).toBeVisible()
    const incoming = "export const ui = 77;"
    await writeFile(file(second), incoming)
    await secondTab.getByRole("button", { name: /Abrir/ }).click()
    await expect(lines).toContainText("202")
    await expect(ide.getByRole("alert").filter({ hasText: /archivo cambió/ })).toBeVisible()
    // On a known mismatch Save performs a fresh comparison without a PUT.
    // Both versions must remain available even without session storage.
    const reads = () => state.requests.filter(r => r === "GET /codex/projects/code-project/file")
    const beforeReview = reads().length
    await save.click()
    const review = ide.getByTestId("coding-file-review")
    await expect(review.getByRole("heading", { name: second })).toBeVisible()
    await expect(review.locator(".monaco-diff-editor").first()).toBeVisible()
    await expect(review).toContainText("77")
    await expect(review).toContainText("202")
    await expect(review).toContainText("revisión manual")
    await expect(save).toBeDisabled()
    expect(reads()).toHaveLength(beforeReview + 1)
    expect(writes()).toHaveLength(1)
    expect(await readFile(file(second), "utf8")).toBe(incoming)
    await review.getByRole("button", { name: "Volver sin cambios" }).click()
    await expect(secondTab).toHaveAttribute("data-dirty", "true")
    await expect(lines).toContainText("202")
    await firstTab.getByRole("button", { name: /Abrir/ }).click()
    await expect(lines).toContainText("101")
    await expect(save).toBeDisabled()
    approved = true
    await secondTab.getByRole("button", { name: /Desfijar/ }).click()
    await expect(secondTab).toHaveCount(0)
    await open(page, second)
    await expect(lines).toContainText("77")
    await expect(save).toBeDisabled()
    expect(writes()).toHaveLength(1)
    expect(await readFile(file(first), "utf8")).toBe(edited)
    expect(await readFile(file(second), "utf8")).toBe(incoming)
    expect(state.errors).toEqual([])
    expect(await ide.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  })
}
