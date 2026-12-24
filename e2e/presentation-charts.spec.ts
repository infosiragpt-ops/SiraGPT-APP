import { expect, test, type Locator, type TestInfo } from "@playwright/test"
import { createHash } from "node:crypto"
import { execFile } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"
import JSZip from "jszip"
import Presentation from "pptxgenjs"
import { download, launch } from "./helpers/document-studio"

const run = promisify(execFile)
const hash = (buffer: Buffer) => createHash("sha256").update(buffer).digest("hex")
const source = "Mes,Ventas,Meta\nEnero,20.10,30\nFebrero,15,25\nMarzo,13,18\nAbril,20,25"
const title = "Ventas por mes"
const updated = "Ventas y objetivo comercial"

async function paste(input: Locator, text: string) {
  await input.focus()
  await input.evaluate((node, value) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData("text/plain", value)
    node.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }))
  }, text)
}

async function render(info: TestInfo, data: Buffer, name: string, labels: string[]) {
  const folder = info.outputPath(name)
  await mkdir(folder, { recursive: true })
  const source = join(folder, "slides.pptx")
  await writeFile(source, data)
  if (process.env.SIRA_TEST_LIBREOFFICE !== "1") return
  const profile = pathToFileURL(join(folder, "profile")).href
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", HOME: folder, LANG: "C.UTF-8", PATH: process.env.PATH, TMPDIR: folder }
  await run("soffice", ["-env:UserInstallation=" + profile, "--headless", "--norestore",
    "--convert-to", "pdf", "--outdir", folder, source], { env, timeout: 40_000 })
  const pdf = join(folder, "slides.pdf")
  const { stdout } = await run("pdftotext", [pdf, "-"], { env, timeout: 10_000 })
  const text = stdout.replace(/\s+/g, " ")
  for (const label of labels) expect(text).toContain(label)
  await run("pdftoppm", ["-png", "-scale-to", "1100", "-f", "1", "-singlefile", pdf, info.outputPath(name)], { env, timeout: 10_000 })
}

async function importedChart(pie: boolean) {
  const deck = new Presentation()
  const slide = deck.addSlide()
  slide.addText("Informe mensual", { x: 1, y: .25, w: 8, h: .7 })
  const labels = ["Enero", "Febrero", "Marzo"]
  const series = [{ name: "Ventas", labels, values: pie ? [-1, 10, 20] : [30, -10, 20] }]
  if (!pie) series.push({ name: "Meta", labels, values: [15, 19, 21] })
  slide.addChart(pie ? deck.ChartType.pie : deck.ChartType.bar, series, {
    x: 1, y: 1, w: 8, h: 4, showLegend: true, showTitle: true, title, showValue: true,
    chartColors: ["316AD4", "E06E18", "298775"],
    ...(pie ? { firstSliceAng: 45 } : { barDir: "bar" as const, barGrouping: "clustered" as const }),
  })
  const buffer = await deck.write({ outputType: "nodebuffer", compression: true }) as Buffer
  return { name: "Informe.pptx", mimeType: "application/octet-stream", buffer }
}

for (const kind of ["bar", "pie"]) {
  test("imported PPTX " + kind + " preserves the original and previews the exact edited values", async ({ page }, info) => {
    test.setTimeout(120_000)
    const pie = kind === "pie"
    await page.setViewportSize(pie ? { width: 390, height: 844 } : { width: 1440, height: 950 })
    const { dialog, editor, sent, errors } = await launch(page, true)
    const original = await importedChart(pie)
    const before = hash(original.buffer)
    const sourceZip = await JSZip.loadAsync(original.buffer)
    const picker = dialog.getByTestId("studio-picker")
    const input = dialog.getByTestId("studio-revision")
    const trigger = dialog.getByTestId("slide-plot-trigger")
    const warning = dialog.getByTestId("slide-pie-preserved")
    const graph = page.getByTestId("slide-plot-dialog")
    const plot = graph.getByRole("img", { name: title })
    const apply = graph.getByTestId("slide-plot-apply")
    const value = graph.locator('[data-ref="B2"]')
    await picker.setInputFiles(original)
    await expect(input).toHaveValue("Informe mensual")
    if (pie) {
      await expect(warning).toContainText("no tiene vista previa")
      await input.fill("Informe actualizado")
      const preserved = await download(page)
      const zip = await JSZip.loadAsync(preserved.buffer, { checkCRC32: true })
      expect(await zip.file("ppt/slides/slide1.xml")!.async("string")).toContain("Informe actualizado")
      const untouched = sourceZip.file(/^ppt\/(?:charts\/chart\d+\.xml|embeddings\/.+\.xlsx)$/)
      expect(untouched).toHaveLength(2)
      for (const file of untouched) {
        expect(hash(await zip.file(file.name)!.async("nodebuffer"))).toEqual(hash(await file.async("nodebuffer")))
      }
    } else {
      // Editing a single block bypasses the chart dialog. The same checks
      // must still protect the global download action.
      await dialog.locator("[data-block-index]").filter({ hasText: "B2" }).click()
      await expect(input).toHaveValue("30")
      await input.fill("sin cifra")
      await expect(dialog.getByTestId("studio-download")).toBeDisabled()
      await expect(dialog.getByText(/Introduce un número con punto decimal/)).toBeVisible()
      await input.fill("30")
    }
    await trigger.click()
    if (pie) {
      await expect(graph.getByRole("alert")).toContainText("al menos un valor positivo")
      await expect(plot).toHaveCount(0)
      await paste(value, "0\n0\n0")
      await expect(apply).toBeDisabled()
      await expect(plot).toHaveCount(0)
      await paste(value, "0\n0\n10")
      await expect(plot.locator("circle[data-value='10']")).toHaveCount(1)
      await expect(plot.locator("path")).toHaveCount(0)
    }
    await value.fill("n/a")
    await expect(apply).toBeDisabled()
    await expect(graph.getByRole("alert")).toContainText("decimal")
    await paste(value, pie ? "20\n60\n0" : "24\n-12\n9")
    await expect(plot).toHaveAttribute("data-kind", kind)
    if (pie) {
      await expect(plot.locator("path")).toHaveCount(2)
      await expect(plot.locator("path[data-value='20'] title")).toContainText(/25\s*%/)
      await expect(plot.locator("path[data-value='60'] title")).toContainText(/75\s*%/)
      await expect(graph.getByRole("listitem")).toHaveCount(3)
    } else {
      await expect(plot.locator("rect")).toHaveCount(6)
      const gain = await plot.locator("rect[data-value='24']").boundingBox()
      const loss = await plot.locator("rect[data-value='-12']").boundingBox()
      expect(loss!.x + loss!.width).toBeCloseTo(gain!.x, 2)
      expect(gain!.width / loss!.width).toBeCloseTo(2, 2)
      expect(gain!.y).toBeGreaterThan(loss!.y)
    }
    await plot.scrollIntoViewIfNeeded()
    expect(await graph.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ animations: "disabled", path: info.outputPath("preview-" + kind + ".png") })
    await apply.click()
    await expect(graph).toBeHidden()
    await expect(warning).toHaveCount(0)
    const edited = await download(page)
    const copy = await JSZip.loadAsync(edited.buffer, { checkCRC32: true })
    const originals = sourceZip.file(/^ppt\/charts\/chart\d+\.xml$/)
    expect(originals).toHaveLength(1)
    const charts = copy.file(/^ppt\/charts\/chart\d+\.xml$/)
    expect(charts.map(file => file.name)).toEqual([originals[0].name])
    const xml = await charts[0].async("string")
    expect(xml).toContain(pie ? "<c:pieChart>" : '<c:barDir val="bar"')
    expect(xml).toContain(pie ? "<c:v>60</c:v>" : "<c:v>-12</c:v>")
    await picker.setInputFiles(edited)
    await trigger.click()
    await expect(value).toHaveValue(pie ? "20" : "24")
    await expect(graph.locator('[data-ref="B3"]')).toHaveValue(pie ? "60" : "-12")
    await expect(graph.locator('[data-ref="B4"]')).toHaveValue(pie ? "0" : "9")
    await expect(plot).toHaveAttribute("data-kind", kind)
    await page.keyboard.press("Escape")
    await expect(editor).toHaveValue("Borrador del chat")
    expect(sent("/files/upload")).toEqual([])
    expect(sent("/ai/generate")).toEqual([])
    expect(errors).toEqual([])
    expect(hash(original.buffer)).toBe(before)
    await render(info, edited.buffer, "imported-" + kind, [title, pie ? "Informe actualizado" : "Informe mensual", "Enero", "Marzo"])
  })
}

for (const width of [1440, 390]) {
  test("native PPTX creation and atomic data editing at " + width, async ({ page }, info) => {
    test.setTimeout(170_000)
    const line = width < 600
    await page.setViewportSize({ width, height: line ? 844 : 950 })
    const { dialog, editor, sent, errors } = await launch(page)
    await dialog.getByTestId("studio-format").selectOption("csv")
    await dialog.getByTestId("studio-source").fill(source)
    await dialog.getByTestId("transfer-open").click()
    const transfer = page.getByTestId("studio-transfer")
    await transfer.getByTestId("transfer-target").selectOption("pptx")
    await transfer.getByTestId("transfer-name").fill(title)
    if (line) await transfer.getByRole("button", { name: "Líneas" }).click()
    await expect(transfer.getByRole("img", { name: title })).toBeVisible()
    await page.screenshot({ animations: "disabled", path: info.outputPath("chart-create-" + width + ".png") })
    const original = await download(page, true)
    const before = hash(original.buffer)
    expect(original.name).toBe(title + ".pptx")
    await page.keyboard.press("Escape")
    await expect(transfer).toBeHidden()
    await expect(dialog.getByTestId("studio-source")).toHaveValue(source)
    page.once("dialog", prompt => prompt.accept())
    await dialog.getByRole("button", { name: "Editar copia" }).click()
    await dialog.getByTestId("studio-picker").setInputFiles(original)
    const trigger = dialog.getByTestId("slide-plot-trigger")
    await trigger.click()
    const graph = page.getByTestId("slide-plot-dialog")
    const cell = (ref: string) => graph.locator('[data-ref="' + ref + '"]')
    const apply = graph.getByTestId("slide-plot-apply")
    await expect(cell("A1")).toHaveValue("Mes")
    await expect(cell("B2")).toHaveValue("20.10")
    await expect(apply).toBeDisabled()
    await paste(cell("C5"), "80\t90")
    await expect(graph.getByRole("alert")).toContainText("no cabe")
    await expect(cell("C5")).toHaveValue("25")
    await cell("B3").fill("=B2")
    await expect(apply).toBeDisabled()
    await expect(graph.getByRole("alert")).toContainText("decimal")
    await paste(cell("B3"), "42\t33\r\n-8\t27\r\n")
    await expect(cell("B4")).toHaveValue("-8")
    await cell("C1").fill("Objetivo")
    await graph.getByTestId("slide-plot-title").fill(updated)
    await expect(graph.getByRole("img", { name: updated })).toBeVisible()
    await expect(apply).toBeEnabled()
    expect(await graph.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ animations: "disabled", path: info.outputPath("chart-edit-" + width + ".png") })
    await apply.click()
    await expect(graph).toBeHidden()
    await expect(trigger).toContainText(updated)
    await dialog.getByRole("button", { name: "Deshacer" }).click()
    await expect(trigger).toContainText(title)
    await expect(dialog.getByTestId("studio-download")).toBeDisabled()
    await dialog.getByRole("button", { name: "Rehacer" }).click()
    await trigger.click()
    await expect(cell("C3")).toHaveValue("33")
    await expect(cell("C4")).toHaveValue("27")
    await expect(cell("C5")).toHaveValue("25")
    await page.keyboard.press("Escape")
    await expect(graph).toBeHidden()
    const edited = await download(page)
    expect(hash(original.buffer)).toBe(before)
    expect(hash(edited.buffer)).not.toBe(before)
    expect(edited.name).toBe(title + "-v2.pptx")
    const zip = await JSZip.loadAsync(edited.buffer, { checkCRC32: true })
    const [chart] = zip.file(/^ppt\/charts\/chart\d+\.xml$/)
    const [book] = zip.file(/^ppt\/embeddings\/.+\.xlsx$/)
    const xml = await chart.async("string")
    expect(xml).toContain(line ? "<c:lineChart>" : "<c:barChart>")
    expect(xml).toContain(updated)
    expect(xml).toContain("<c:v>-8</c:v>")
    expect(xml).toContain("<c:v>42</c:v>")
    expect(xml).toContain("<c:v>Objetivo</c:v>")
    const xlsx = await JSZip.loadAsync(await book.async("nodebuffer"), { checkCRC32: true })
    const worksheet = await xlsx.file("xl/worksheets/sheet1.xml")!.async("string")
    expect(worksheet).toContain("Objetivo")
    expect(worksheet).toMatch(/r="B3"[^>]*><v>42<\/v>/)
    expect(worksheet).toMatch(/r="B4"[^>]*><v>-8<\/v>/)
    expect(worksheet).toMatch(/r="C4"[^>]*><v>27<\/v>/)
    expect(worksheet).not.toContain("<f>")
    await expect(editor).toHaveValue("Borrador del chat")
    expect(sent("/files/upload")).toEqual([])
    expect(sent("/ai/generate")).toEqual([])
    expect(errors).toEqual([])
    await render(info, original.buffer, "original-" + width, [title, "Ventas", "Meta", "Enero", "Abril"])
    await render(info, edited.buffer, "edited-" + width, [updated, "Ventas", "Objetivo", "Enero", "Abril"])
    expect(hash(original.buffer)).toBe(before)
  })
}

test("only the reviewed Excel range is sent to a new local PowerPoint, including the user's pending edit", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 775 })
  const { dialog, sent, errors } = await launch(page)
  await dialog.getByTestId("studio-format").selectOption("xlsx")
  await dialog.getByTestId("studio-source").fill(
    "Interna,Mes,Ventas,Referencia\nPrivada1,Enero,11,Nota1\nPrivada2,Febrero,30,Nota2\nPrivada3,Marzo,42,Nota3\nOtra,Abril,909,Excluida")
  const original = await download(page)
  const before = hash(original.buffer)
  await dialog.getByRole("button", { name: "Editar copia" }).click()
  await dialog.getByTestId("studio-picker").setInputFiles(original)
  await dialog.locator('[data-cell="C2"]').click()
  await expect(dialog.getByTestId("studio-revision")).toHaveValue("11")
  await dialog.getByTestId("studio-revision").fill("77")
  await dialog.getByTestId("studio-sheet").getByTestId("transfer-open").click()
  const transfer = page.getByTestId("studio-transfer")
  await transfer.getByTestId("transfer-target").selectOption("pptx")
  const range = transfer.getByTestId("transfer-range")
  await expect(transfer.getByTestId("transfer-download")).toBeDisabled()
  await range.fill("B1:C4")
  await expect(transfer.getByTestId("transfer-download")).toBeEnabled()
  const result = await download(page, true)
  const zip = await JSZip.loadAsync(result.buffer)
  const [chart] = zip.file(/^ppt\/charts\/chart\d+\.xml$/)
  const [book] = zip.file(/^ppt\/embeddings\/.+\.xlsx$/)
  const xml = await chart.async("string")
  expect(xml).toContain("<c:v>77</c:v>")
  const grid = await JSZip.loadAsync(await book.async("nodebuffer"))
  for (const archive of [zip, grid]) {
    for (const part of archive.file(/\.xml$/)) {
      expect(await part.async("string")).not.toMatch(/Privada|Nota[1-3]|Excluida|Abril|Referencia|Interna/)
    }
  }
  await page.keyboard.press("Escape")
  await expect(dialog.getByTestId("studio-revision")).toHaveValue("77")
  expect(hash(original.buffer)).toBe(before)
  expect(sent("/files/upload")).toEqual([])
  expect(errors).toEqual([])
})
