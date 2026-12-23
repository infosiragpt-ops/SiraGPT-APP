import { test, expect } from "@playwright/test"
import { readFile } from "node:fs/promises"
import ExcelJS from "exceljs"
import JSZip from "jszip"
import { connect, endpoint, receipt } from "./helpers/document-edit-chat"

test.describe.configure({ timeout: 105000 })
test.use({ locale: "es-PE", serviceWorkers: "block" })

async function inspectDownload(bytes: Buffer, minimum: boolean) {
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true })
  expect(await zip.file("xl/workbook.xml")!.async("string")).toContain('fullCalcOnLoad="1"')
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(Uint8Array.from(bytes).buffer)
  expect(workbook.worksheets.map(s => s.name)).toEqual(["Ventas Perú"])
  const sheet = workbook.worksheets[0]
  for (let row = 2; row <= 20; row++) {
    const target = sheet.getCell("C" + row)
    expect(sheet.getCell("A" + row).value).toBe(row)
    expect(sheet.getCell("B" + row).value).toBe(21 - row)
    expect(target.formula).toBe((minimum ? "MIN($A" : "SUM(A") + row + ":B" + row + ")")
    expect(target.result).toBe(minimum ? Math.min(row, 21 - row) : 21)
    expect(target.numFmt).toBe("#,##0.00")
    expect(target.font.bold).toBe(true)
    const dependent = sheet.getCell("D" + row)
    expect(dependent.formula).toBe("C" + row + "+2")
    expect(dependent.result).toBeUndefined()
  }
}

for (const width of [1366, 390]) test("Excel row aggregates in chat save a verified numeric cache at " + width, async ({ page, request }, info) => {
  const mobile = width === 390
  const formula = mobile ? "MIN($A2:B2)" : "SUMA(A2:B2)"
  const prompt = "En la hoja «Ventas Perú», rellena C2:C20 con =" + formula + ", ajusta las referencias por fila"
  await page.setViewportSize({ width, height: mobile ? 844 : 946 })
  const chat = await connect(page, info, "xlsx", prompt)
  try {
    await chat.launch()
    const reserved = chat.events.find(event => event.editing)!
    const id = reserved.fileIds![0]
    const edits = () => chat.requests.filter(r => r.path === endpoint)
    expect(reserved).toMatchObject({ localFormula: true, modelClient: false, counts: { engine: 1, quota: 1, usage: 0 } })
    expect(chat.requests.filter(r => r.path === "/api/files/upload" && r.method === "POST")).toHaveLength(1)
    expect(edits()).toHaveLength(1)
    const post = edits()[0]
    expect(post.method).toBe("POST")
    expect(post.body).toMatchObject({ prompt, fileIds: [id], chatId: "workspace-chat", idempotencyKey: expect.any(String) })
    if (mobile) {
      chat.child.send("cut")
      await expect.poll(() => chat.events.find(e => e.path === receipt)?.status, { timeout: 20000 }).toBe(202)
    }
    chat.child.send("release")
    if (mobile) await expect.poll(() => chat.events.some(e => e.path === receipt && e.status === 200), { timeout: 35000 }).toBe(true)
    const card = page.getByTestId("generated-document-card")
    const user = page.getByTestId("user-message").filter({ hasText: formula })
    await expect(card).toHaveCount(1, { timeout: 35000 })
    await expect(user).toHaveCount(1)
    await expect(chat.stop).toHaveCount(0)
    await page.screenshot({ path: info.outputPath("aggregate-chat-" + width + ".png"), animations: "disabled" })
    const pending = page.waitForEvent("download", { timeout: 15000 })
    await card.getByRole("button", { name: /Descargar documento/ }).click()
    const download = await pending
    expect(download.suggestedFilename()).toMatch(/editado.*\.xlsx$/i)
    await inspectDownload(await readFile(await download.path()), mobile)
    const original = await request.get(chat.host + "/api/files/" + id + "/original", { headers: { "x-sira-fixture": "loopback" } })
    expect(original.status()).toBe(200)
    expect((await original.body()).equals(chat.original)).toBe(true)
    await chat.reloadHistory()
    await expect(card).toHaveCount(1)
    await expect(user).toHaveCount(1)
    await expect(chat.stop).toHaveCount(0)
    const rail = page.locator("[data-activity-rail]")
    await expect(rail).toContainText("Editando las celdas")
    await expect(rail).toContainText("Verificando la copia")
    await expect(rail).not.toContainText(/C2:C20|Ventas Perú|SUMA?\(|MIN\(/)
    chat.child.send("snapshot")
    await expect.poll(() => chat.events.find(e => e.snapshot)?.counts).toEqual({ engine: 1, quota: 1, usage: 1 })
    expect(edits()).toHaveLength(1)
    const receipts = chat.requests.filter(r => r.path === receipt)
    if (mobile) expect(receipts.length).toBeGreaterThanOrEqual(2)
    expect(receipts.every(r => r.method === "GET" && r.key === post.body!.idempotencyKey)).toBe(true)
    expect(chat.sent("/ai/generate")).toEqual([])
    expect(chat.sent("/doc/generate")).toEqual([])
    expect(chat.errors).toEqual([])
  } finally { await chat.close() }
})
