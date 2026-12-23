import { expect, test, type Page, type TestInfo, type Locator } from "@playwright/test"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import JSZip from "jszip"
import { download, launch } from "./helpers/document-studio"

const run = promisify(execFile)
const input = "# Cuentas de junio\nBalance\nBalance\n:::notes\nComprobar la fuente\n---\n# Conclusiones\nPróximos pasos"
test.use({ locale: "es-PE" })

async function render(source: Buffer, revised: Buffer, info: TestInfo) {
  const folder = info.outputPath("position")
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, "original.pptx"), source)
  await writeFile(join(folder, "revised.pptx"), revised)
  if (process.env.SIRA_TEST_LIBREOFFICE !== "1") return
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: process.env.PATH, HOME: folder, TMPDIR: folder, LANG: "C.UTF-8" }
  const profile = pathToFileURL(join(folder, "profile")).href
  await run("soffice", ["-env:UserInstallation=" + profile, "--headless", "--norestore", "--convert-to", "pdf",
    "--outdir", folder, join(folder, "revised.pptx")], { env, timeout: 45_000 })
  const result = await run("python3", ["-I", "-B", "scripts/workspace-qa/check-slide-position.py", folder], { env, timeout: 18_000 })
  expect(result.stdout.trim()).toBe("OK")
}

async function start(page: Page, portrait = false) {
  const state = await launch(page)
  const dialog = state.dialog
  await dialog.getByTestId("studio-format").selectOption("pptx")
  await dialog.getByTestId("studio-source").fill(input)
  const original = await download(page)
  if (portrait) {
    const zip = await JSZip.loadAsync(original.buffer)
    const data = await zip.file("ppt/presentation.xml")!.async("string")
    const taller = data.replace(/(<p:sldSz\b[^>]*?cy=")6858000"/, "$1" + '36576000"')
    expect(taller).not.toBe(data)
    zip.file("ppt/presentation.xml", taller)
    original.buffer = Buffer.from(await zip.generateAsync({ type: "uint8array" }))
  }
  const pristine = Buffer.from(original.buffer)
  await dialog.getByRole("button", { name: "Editar copia" }).click()
  await dialog.getByTestId("studio-picker").setInputFiles(original)
  await dialog.locator('[data-block-index="2"]').click()
  const trigger = dialog.getByTestId("slide-box-open")
  await trigger.click()
  const panel = page.getByTestId("slide-box-dialog")
  const list = panel.getByTestId("slide-box-list")
  await expect(list).toHaveValue("2")
  return {
    ...state, original, pristine, trigger, panel, list, apply: panel.getByTestId("slide-box-apply"),
    board: panel.getByTestId("slide-box-board"),
    measure: (field: string) => panel.getByTestId("slide-box-" + field),
    action: (name: string) => panel.getByRole("button", { name, exact: true }),
  }
}

async function typeValue(field: Locator, text: string) {
  await field.fill(text)
  await field.press("Enter")
}

for (const width of [1440, 390, 320]) {
  test("positions only the second PowerPoint box, reorders and preserves its notes at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width > 1024 ? 960 : 850 })
    const { panel, dialog, trigger, original, pristine, apply, measure, action, board, errors, sent } = await start(page)
    await expect(board.locator("[data-anchor]")).toHaveCount(3)
    await expect(apply).toBeDisabled()
    await measure("x").fill("-1")
    await expect(panel.getByRole("alert")).toContainText("dentro de la diapositiva")
    await expect(apply).toBeDisabled()
    await page.keyboard.press("Escape")
    await expect(panel).toBeVisible()
    await expect(measure("x")).not.toHaveValue("-1")
    await typeValue(measure("w"), "19,5")
    await typeValue(measure("h"), "2.4")
    await typeValue(measure("x"), "4")
    await typeValue(measure("y"), "13,2")
    await panel.getByTestId("slide-align-right").click()
    await expect(measure("x")).not.toHaveValue("4")
    await action("Deshacer").click()
    await expect(measure("x")).toHaveValue("4")
    await action("Rehacer").click()
    await action("Deshacer").click()
    await expect(measure("x")).toHaveValue("4")
    await expect(measure("y")).toHaveValue("13.2")
    await expect(measure("w")).toHaveValue("19.5")
    await expect(measure("h")).toHaveValue("2.4")
    await expect(board.locator("[aria-pressed=true]")).toHaveAttribute("data-anchor", "2")
    expect(await panel.evaluate(root => [root, ...root.querySelectorAll(".slide-box-body,.slide-box-columns,.slide-box-settings,.studio-bottom")]
      .filter(el => el.scrollWidth > el.clientWidth + 2).map(el => el.className))).toEqual([])
    await board.scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath("positions-" + width + ".png"), animations: "disabled" })
    await apply.click()
    await expect(panel).toBeHidden()
    await expect(trigger).toContainText("Posición modificada")
    await dialog.getByRole("button", { name: "Deshacer", exact: true }).click()
    await expect(trigger).not.toContainText("Posición modificada")
    await dialog.getByRole("button", { name: "Rehacer", exact: true }).click()
    await expect(trigger).toContainText("Posición modificada")
    await dialog.getByTestId("studio-revision").fill("Balance revisado")
    await dialog.getByTestId("slide-later").click()
    const changed = await download(page)
    expect(original.buffer.equals(pristine)).toBe(true)
    const zipped = await JSZip.loadAsync(changed.buffer, { checkCRC32: true })
    const xml = await zipped.file("ppt/slides/slide1.xml")!.async("string")
    expect(xml).toContain('x="1440000" y="4752000"')
    expect(xml).toContain('cx="7020000" cy="864000"')
    expect(xml).toContain(">Balance revisado<")
    expect(xml).toContain(">Balance<")
    expect(sent("/files/upload")).toEqual([])
    expect(sent("/ai/generate")).toEqual([])
    expect(errors).toEqual([])
    if (width === 1440) await render(pristine, changed.buffer, info)
  })
}

test("one drag is one change, cancelling a second gesture rolls it back, and discarding leaves no overlay", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 980 })
  const { panel, trigger, board, list, apply, measure, action, errors } = await start(page)
  const active = board.locator("[aria-pressed=true]")
  const startY = await measure("y").inputValue()
  const rectangle = await active.boundingBox()
  const x = rectangle!.x + 35, y = rectangle!.y + rectangle!.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y + 32, { steps: 9 })
  await page.mouse.up()
  const afterDrag = await measure("y").inputValue()
  expect(Number(afterDrag)).toBeGreaterThan(Number(startY))
  await action("Deshacer").click()
  await expect(measure("y")).toHaveValue(startY)
  await expect(action("Deshacer")).toBeDisabled()
  await expect(apply).toBeDisabled()
  await action("Rehacer").click()
  await expect(measure("y")).toHaveValue(afterDrag)
  const handle = panel.getByTestId("slide-box-resize")
  const edge = await handle.boundingBox()
  const width = await measure("w").inputValue()
  await page.mouse.move(edge!.x + 8, edge!.y + 8)
  await page.mouse.down()
  await page.mouse.move(edge!.x - 45, edge!.y - 5)
  await expect(measure("w")).not.toHaveValue(width)
  await page.keyboard.press("Escape")
  await page.mouse.up()
  await expect(measure("w")).toHaveValue(width)
  await expect(panel).toBeVisible()
  await handle.press("Shift+ArrowLeft")
  expect(Number(await measure("w").inputValue())).toBeCloseTo(Number(width) - .5, 4)
  await list.selectOption("0")
  await expect(board.locator("[aria-pressed=true]")).toHaveAttribute("data-anchor", "0")
  await panel.getByTestId("slide-align-top").click()
  await expect(measure("y")).toHaveValue("0")
  await list.selectOption("2")
  await expect(measure("y")).toHaveValue(afterDrag)
  page.once("dialog", prompt => prompt.dismiss())
  await action("Cancelar").click()
  await expect(panel).toBeVisible()
  page.once("dialog", prompt => prompt.accept())
  await action("Cancelar").click()
  await expect(panel).toBeHidden()
  await expect(trigger).not.toContainText("Posición modificada")
  await trigger.click()
  await expect(measure("y")).toHaveValue(startY)
  await expect(apply).toBeDisabled()
  expect(errors).toEqual([])
})

test("keeps tall imported slides within the available space and preserves the native aspect ratio", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 700 })
  const { board, panel, apply, measure, list } = await start(page, true)
  const paper = await board.boundingBox()
  expect(paper!.width / paper!.height).toBeCloseTo(1 / 3, 3)
  expect(paper!.height).toBeLessThan(470)
  await list.selectOption("1")
  await measure("y").fill("97,4")
  await expect(apply).toBeEnabled()
  await page.keyboard.press("Control+s")
  await expect(panel).toBeHidden()
})
