import { expect, test, type Locator } from "@playwright/test"
import { numbersFixture } from "../tests/fixtures/worksheet-numbers"
import { launch } from "./helpers/document-studio"

test.use({ locale: "es-PE" })

async function readable(cell: Locator) {
  // Intersection alone misses a sticky row header or the download bar
  // sitting on top of the cell. Check both edges in the visible viewport.
  await expect(cell).toBeInViewport({ ratio: 0.94 })
  await expect.poll(() => cell.evaluate(el => {
    const { left, right, top, bottom } = el.getBoundingClientRect()
    return [top + 4, bottom - 4].every(y => [left + 4, right - 4].every(x =>
      el.contains(document.elementFromPoint(x, y))))
  })).toBe(true)
}

for (const [width, height] of [[1366, 870], [1024, 768], [768, 1024], [844, 390], [568, 320], [390, 844], [320, 640]]) {
  test("spreadsheet keeps real data rows and the current cell readable at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height })
    const { dialog, errors, sent } = await launch(page, true)
    if (width === 390) await page.evaluate(() => document.documentElement.classList.add("dark"))
    await dialog.getByTestId("studio-picker").setInputFiles({
      name: "Costes.xlsx", mimeType: "application/octet-stream", buffer: Buffer.from(await numbersFixture()),
    })
    const grid = dialog.getByTestId("studio-sheet")
    const cell = (address: string) => grid.locator('[data-cell="' + address + '"]')
    await expect(cell("A2")).toHaveText("Norte")
    await page.screenshot({ path: info.outputPath("opened-" + width + ".png"), animations: "disabled" })
    await readable(cell("A1"))
    await readable(cell("A2"))
    if (height > 700) await readable(cell("A3"))
    const go = grid.locator(".sheet-nav input[type=text]")
    await expect(go).toBeInViewport({ ratio: 0.95 })
    await go.fill("C4")
    await go.press("Enter")
    await expect(cell("C4")).toBeFocused()
    await expect(grid.getByTestId("number-raw")).toHaveText("-0.12555")
    await readable(cell("C4"))
    await page.keyboard.press("ArrowRight")
    await readable(cell("D4"))
    await page.keyboard.press("ArrowRight")
    await readable(cell("E4"))
    await page.keyboard.press("Control+ArrowUp")
    await page.keyboard.press("Home")
    await expect(cell("A1")).toBeFocused()
    await readable(cell("A1"))
    // A wide worksheet may scroll inside the grid only. Include the actual
    // offending boxes in failures so even a small toolbar overflow is visible.
    const overflow = await dialog.evaluate(panel => {
      const items = [panel, ...panel.querySelectorAll(".studio-body, .studio-page, .studio-sheet, .sheet-nav, .sheet-location, .sheet-go, .sheet-controls")]
      return items.filter(el => el.scrollWidth - el.clientWidth > 1).map(el => ({
        name: el.className, client: el.clientWidth, scroll: el.scrollWidth,
        children: Array.from(el.children, child => [child.tagName, child.className, child.getBoundingClientRect().width]),
      }))
    })
    expect(overflow).toEqual([])
    expect(sent("/files/upload")).toEqual([])
    expect(sent("/ai/generate")).toEqual([])
    expect(errors).toEqual([])
  })
}
