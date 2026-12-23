import { expect, test, type Page } from "@playwright/test"
import { createHash } from "node:crypto"
import JSZip from "jszip"
import { nativeChartWorkbook } from "../tests/fixtures/linked-excel-chart"
import { download, launch } from "./helpers/document-studio"

test.describe.configure({ timeout: 90_000 })
test.use({ locale: "es-PE", hasTouch: true })

const hash = (buffer: Buffer) => createHash("sha256").update(buffer).digest("hex")
const sourceSheet = "D'Angelo & Sur"
const edits = [
  ["C2", "Ingresos", "Saldo"],
  ["B4", "Febrero", "Bimestre 2"],
  ["C4", "310", "947"],
] as const

// Compare every part, including colors, absolute references, relationships
// and user-defined formats. Each chart contains two copies of the category.
async function compare(page: Page, original: Buffer, copy: Buffer) {
  const before = await JSZip.loadAsync(original, { checkCRC32: true })
  const after = await JSZip.loadAsync(copy, { checkCRC32: true })
  const names = (zip: JSZip) => Object.keys(zip.files).filter(p => !zip.files[p].dir).sort()
  expect(names(after)).toEqual(names(before))
  let charts = 0
  for (const path of names(before)) {
    const old = await before.file(path)!.async("string")
    const saved = await after.file(path)!.async("string")
    if (path === "xl/worksheets/sheet1.xml" || path === "xl/sharedStrings.xml") continue
    if (path === "xl/workbook.xml") {
      expect(saved).toBe(old.replace("</workbook>", '<calcPr fullCalcOnLoad="1" forceFullCalc="1"/></workbook>'))
      continue
    }
    if (!/^xl\/charts\/chart[12]\.xml$/.test(path)) {
      expect(saved, path).toBe(old)
      continue
    }
    charts++
    let expected = old
    for (const [ref, previous, value] of edits) {
      const point = "<c:v>" + previous + "</c:v>"
      expect(old.split(point).length - 1, path + " " + ref).toBe(ref === "B4" ? 2 : 1)
      expected = expected.replaceAll(point, "<c:v>" + value + "</c:v>")
    }
    // Browser XMLSerializer may reorder namespace declarations. Compare
    // the XML trees (including styles and attributes), not prefix order.
    const exact = await page.evaluate(({ expected, saved }) => {
      const parse = (value: string) => new DOMParser().parseFromString(value, "application/xml")
      const a = parse(expected)
      const b = parse(saved)
      return !a.querySelector("parsererror") && !b.querySelector("parsererror") &&
        a.documentElement.isEqualNode(b.documentElement)
    }, { expected, saved })
    expect(exact, "every point in " + path + " reflects the edited cells").toBe(true)
  }
  expect(charts).toBe(2)
}

for (const width of [1366, 390]) {
  test("editing worksheet values updates both native charts on a second sheet at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 852 })
    const { dialog, uploads, sent, errors } = await launch(page, true)
    const original = Buffer.from(await nativeChartWorkbook())
    const digest = hash(original)
    const picker = dialog.getByTestId("studio-picker")
    await picker.setInputFiles({ name: "Panel.xlsx", mimeType: "application/octet-stream", buffer: original })
    const grid = dialog.getByTestId("studio-sheet")
    const value = dialog.getByTestId("studio-revision")
    const cell = (ref: string) => grid.locator('[data-cell="' + ref + '"]')
    await expect(grid.getByRole("grid", { name: sourceSheet })).toBeVisible()
    for (const [ref, old, next] of edits) {
      await cell(ref).click()
      await expect(value).toHaveValue(old)
      await value.fill(next)
    }
    await cell("D4").click()
    await expect(cell("C4")).toHaveText("947")
    const copy = await download(page)
    expect(copy.name).toBe("Panel-v2.xlsx")
    expect(hash(original)).toBe(digest)
    await info.attach("Panel-v2.xlsx", { body: copy.buffer, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })
    await compare(page, original, copy.buffer)
    await picker.setInputFiles(copy)
    for (const [ref, , next] of edits) {
      await cell(ref).click()
      await expect(value).toHaveValue(next)
    }
    expect(uploads).toEqual([])
    for (const path of ["/files/upload", "/ai/generate", "/ai/document-edit", "/agent/task", "/chats", "/memory"]) expect(sent(path)).toEqual([])
    expect(errors).toEqual([])
  })
}
