import { readFile } from "node:fs/promises"
import { expect, test } from "@playwright/test"
import ExcelJS from "exceljs"
import { connect, halt, receipt } from "./helpers/document-edit-chat"

/**
 * A new document belongs to its chat. Real /agentes page and real document,
 * chat, Stop and download handlers on loopback; only the agent that writes the
 * workbook, the account and the database are local doubles.
 */
test.describe.configure({ timeout: 180_000 })
test.use({ locale: "es-PE", serviceWorkers: "block" })

const ask = "Crea un Excel que mida mis gastos"
const generate = "/api/doc/generate"
const direct = "/api/doc/receipt"

for (const mode of ["reload", "disconnect", "stop", "stop after a reload"] as const) {
  test(`a new Excel follows its chat: ${mode}`, async ({ page }, info) => {
    const s = await connect(page, info, "create")
    const stops = mode.startsWith("stop")
    const reloads = mode.includes("reload")
    try {
      await s.editor.fill(ask)
      await page.getByTestId("chat-composer-surface").locator("button.composer-send-button").click()
      await expect.poll(() => s.events.some(e => e.creating), { timeout: 30_000 }).toBe(true)
      const posts = () => s.requests.filter(c => c.path === generate)
      expect(posts()).toHaveLength(1)
      const body = posts()[0].body!
      expect(body).toMatchObject({ prompt: ask, chatId: "workspace-chat", streamId: expect.any(String), idempotencyKey: expect.any(String) })
      const question = page.getByTestId("user-message").filter({ hasText: ask })
      await expect(question).toHaveCount(1)
      await expect(s.stop).toBeVisible()

      if (mode === "disconnect") s.child.send("cut")
      if (reloads) await s.reloadHistory()
      if (reloads || mode === "disconnect") {
        // The same steps go on, read from the server, with nothing sent again.
        const read = reloads ? receipt : direct
        await expect.poll(() => s.events.find(e => e.path === read)?.status, { timeout: 30_000 }).toBe(202)
        await expect(page.getByText("Escribiendo las hojas de gastos").first()).toBeVisible()
        await expect(question).toHaveCount(1)
        await expect(s.stop).toBeVisible()
        await expect(s.editor).toHaveValue("")
        await expect(page.getByText(/Aún falta confirmar/)).toHaveCount(0)
      }
      await page.screenshot({ path: info.outputPath("active.png"), animations: "disabled" })

      if (stops) {
        await s.stop.click()
        await expect.poll(() => s.events.find(e => e.path === halt)?.status).toBe(200)
        expect(s.requests.filter(c => c.path === halt).map(c => c.body))
          .toEqual([{ scope: "document", streamId: body.streamId, chatId: "workspace-chat" }])
        await expect.poll(() => s.events.some(e => e.aborted)).toBe(true)
        await expect(s.stop).toHaveCount(0, { timeout: 15_000 })
      }
      s.child.send("release")

      const card = page.getByTestId("generated-document-card")
      if (stops) {
        await expect(card).toHaveCount(0)
      } else {
        await expect(card).toHaveCount(1, { timeout: 30_000 })
        await expect(page.getByText("Tu Excel de gastos está listo.")).toHaveCount(1)
        const download = page.waitForEvent("download", { timeout: 15_000 })
        await card.getByRole("button", { name: /Descargar documento/ }).click()
        const book = new ExcelJS.Workbook()
        await book.xlsx.load(await readFile(await (await download).path()) as unknown as ArrayBuffer)
        expect(book.worksheets[0].name).toBe("Ventas Perú")
      }
      await expect(s.stop).toHaveCount(0)
      await page.screenshot({ path: info.outputPath("finished.png"), animations: "disabled" })

      // What the chat shows after a reload is one question and one reply.
      await s.reloadHistory()
      await expect(question).toHaveCount(1)
      await expect(card).toHaveCount(stops ? 0 : 1)
      if (stops) await expect(page.getByText(/Creación detenida/)).toHaveCount(1)
      await expect(page.getByText(/Aún falta confirmar/)).toHaveCount(0)
      await page.screenshot({ path: info.outputPath("reopened.png"), animations: "disabled" })
      s.child.send("snapshot")
      await expect.poll(() => s.events.some(e => e.snapshot)).toBe(true)
      const final = s.events.find(e => e.snapshot)!
      expect(final.rows).toMatchObject([
        { role: "USER", source: "doc.generate", state: stops ? "interrupted" : "closed", files: 0 },
        { role: "ASSISTANT", source: "doc.generate", ok: !stops, files: stops ? 0 : 1 },
      ])
      expect(final.counts).toMatchObject({ engine: 1 })
      expect(posts()).toHaveLength(1)
      expect(s.sent("/ai/generate")).toEqual([])
      expect(s.events.filter(e => (e.status ?? 0) >= 400).map(e => [e.path, e.status])).toEqual([])
      expect(s.errors).toEqual([])
    } finally { await s.close() }
  })
}
