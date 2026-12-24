import { test, expect } from "@playwright/test"
import { readFile, writeFile } from "node:fs/promises"
import JSZip from "jszip"
import { connect, endpoint, receipt } from "./helpers/document-edit-chat"

test.describe.configure({ timeout: 120000 })
test.use({ locale: "es-PE", serviceWorkers: "block" })

const prompt = "En el Word, agrega un comentario nativo de revisión en el párrafo 4 que diga «Confirmar con el equipo». No cambies el texto."

for (const width of [1440, 390]) {
  test("a comment on the second identical Word paragraph survives lost acknowledgement at " + width, async ({ page, request }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    const s = await connect(page, info, "repeated-word", prompt)
    try {
      await s.launch()
      const edits = () => s.requests.filter(c => c.path === endpoint)
      const receipts = () => s.requests.filter(c => c.path === receipt)
      expect(edits()).toHaveLength(1)
      const first = edits()[0]
      const id = s.events.find(e => e.editing)!.fileIds![0]
      expect(first.method).toBe("POST")
      expect(first.body).toMatchObject({ prompt, fileIds: [id], idempotencyKey: expect.any(String), chatId: "workspace-chat" })
      await expect(s.stop).toBeVisible()
      if (width === 390) await s.reloadHistory()
      else s.child.send("cut")
      await expect.poll(() => s.events.some(e => e.path === receipt && e.status === 202), { timeout: 30_000 }).toBe(true)
      s.child.send("release")
      await expect.poll(() => s.events.some(e => e.path === receipt && e.status === 200), { timeout: 35_000 }).toBe(true)
      const card = page.getByTestId("generated-document-card")
      await expect(card).toHaveCount(1)
      await expect(s.stop).toBeHidden()
      const pending = page.waitForEvent("download")
      await card.getByRole("button", { name: /Descargar documento/ }).click()
      const bytes = await readFile(await (await pending).path())
      const original = await JSZip.loadAsync(s.original, { checkCRC32: true })
      const copy = await JSZip.loadAsync(bytes, { checkCRC32: true })
      const oldBody = await original.file("word/document.xml")!.async("string")
      const body = await copy.file("word/document.xml")!.async("string")
      const paras = [...body.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)].map(m => m[0])
      expect(paras).toHaveLength(4)
      expect(paras[1]).toContain("Plazo: 15 días")
      expect(paras[3]).toContain("Plazo: 15 días")
      expect(paras.map(p => p.includes("commentRangeStart"))).toEqual([false, false, false, true])
      expect(paras[3]).toMatch(/commentRangeStart[\s\S]*Plazo: 15 días[\s\S]*commentRangeEnd[\s\S]*commentReference/)
      expect(body.match(/<w:t(?:\s[^>]*)?>[^<]*/g)).toEqual(oldBody.match(/<w:t(?:\s[^>]*)?>[^<]*/g))
      expect(original.file("word/comments.xml")).toBeNull()
      const comments = await copy.file("word/comments.xml")!.async("string")
      expect(comments.match(/Confirmar con el equipo/g)).toHaveLength(1)
      expect(comments).not.toContain("Plazo: 15 días")
      const stored = await request.get(s.host + "/api/files/" + id + "/original", { headers: { "x-sira-fixture": "loopback" } })
      expect(stored.status()).toBe(200)
      expect((await stored.body()).equals(s.original)).toBe(true)
      await writeFile(info.outputPath("Antes.docx"), s.original)
      await writeFile(info.outputPath("Revisado.docx"), bytes)
      await page.screenshot({ path: info.outputPath("comentario-" + width + ".png"), animations: "disabled" })
      await s.reloadHistory()
      await expect(card).toHaveCount(1, { timeout: 30_000 })
      await expect(page.getByTestId("user-message").filter({ hasText: "Confirmar con el equipo" })).toHaveCount(1)
      s.child.send("snapshot")
      await expect.poll(() => s.events.find(e => e.snapshot)?.counts).toMatchObject({ quota: 1, engine: 1, usage: 1 })
      const saved = s.events.find(e => e.snapshot)!
      expect(saved.rows?.map(r => r.role)).toEqual(["USER", "ASSISTANT"])
      expect(saved.rows![1]).toMatchObject({ files: 1, ok: true, source: "document-editor" })
      expect(saved.rows![1].steps).toBeGreaterThan(0)
      expect(edits()).toHaveLength(1)
      expect(receipts().every(c => c.method === "GET" && c.key === first.body!.idempotencyKey)).toBe(true)
      expect(s.sent("/ai/generate")).toEqual([])
      expect(s.sent("/doc/generate")).toEqual([])
      expect(s.errors).toEqual([])
    } finally { await s.close() }
  })
}
