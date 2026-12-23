import { createHash } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import JSZip from "jszip"
import { expect, test } from "@playwright/test"
import { database, postgresMode } from "./helpers/text-versions"
import { fixture } from "./helpers/workspace-app"

// Next renders a synthetic authenticated chat. Only file history crosses the
// IPC bridge to the actual Express router, Prisma and private PostgreSQL.
test.use({ locale: "es-PE", serviceWorkers: "block", viewport: { width: 1440, height: 900 } })
test.describe.configure({ timeout: 165_000 })

type Row = {
  id: string; version: number; filename: string; artifactId: string; digest: string
}
type Snapshot = {
  card: { filename: string; artifactId: string }
  firstBytes: string
  versions: Row[]
  original: string
  intact: boolean
}
type Call = {
  method: string; url: string; status: number; result: unknown
  request?: { expectedVersion: number; requestId: string }; header?: string
}
const versions = "/api/files/notes/versions"
const pattern = /\/api\/files\/notes\/versions(?:[/?].*)?$/
const local = (address: string) => ["127.0.0.1", "localhost"].includes(new URL(address).hostname)

if (postgresMode) test("a lost 201 restores exactly one DOCX version and returns focus to the unchanged card", async ({ page }, info) => {
  const title = "Ediciones del informe"
  const id = "mine"
  const state = await fixture(page, "PRO", "owner", [{ id, title }])
  const db = await database(info, "restore")
  const inspect = async () => {
    const reply = await db.call({ inspect: true })
    expect(reply.status).toBe(200)
    return reply.body as Snapshot
  }
  const calls: Call[] = []
  const attempts: string[] = []
  const failures: string[] = []
  const pending: Promise<void>[] = []
  try {
    const before = await inspect()
    expect(before.versions.map(row => row.version)).toEqual([1, 2])
    const [first, second] = before.versions
    expect(before.card.artifactId).toEqual(second.artifactId)
    expect(first.artifactId).not.toEqual(second.artifactId)
    const timestamp = new Date().toISOString()
    await page.route("**/api/chats/mine", route => {
      if (!local(route.request().url())) return route.abort()
      if (route.request().method() !== "GET") return route.fallback()
      return route.fulfill({ json: { chat: {
        id, userId: "owner", title, model: "deepseek-v4-flash", createdAt: timestamp, updatedAt: timestamp,
        messages: [
          { id: "user-1", chatId: id, role: "USER", content: "Revisa mis notas.", timestamp },
          { id: "answer-1", chatId: id, role: "ASSISTANT", content: "Aquí tienes la copia.", timestamp, files: [before.card] },
        ],
      } } })
    })
    const restore = versions + "/" + first.id + "/restore"
    page.on("request", req => {
      const { pathname } = new URL(req.url())
      if (req.method() === "POST" && /^\/api\/files\/[^/]+\/versions\//.test(pathname)) attempts.push(pathname)
    })
    page.on("requestfailed", req => {
      if (pattern.test(req.url())) failures.push(req.method() + " " + new URL(req.url()).pathname)
    })
    let dropped = false
    await page.route(pattern, route => {
      const handler = (async () => {
        const req = route.request()
        if (!local(req.url())) return route.abort()
        const { pathname, search } = new URL(req.url())
        const url = pathname + search
        const method = req.method()
        const body = method === "POST" ? req.postDataJSON() : undefined
        const reply = await db.call({ url, method, body })
        calls.push({ url, method, status: reply.status, result: reply.body, request: body,
          header: req.headers()["idempotency-key"] })
        // The response is lost only after the real transaction has committed.
        if (!dropped && method === "POST" && url === restore && reply.status === 201) {
          dropped = true
          return route.abort("connectionreset")
        }
        await route.fulfill({ status: reply.status, json: reply.body })
      })()
      pending.push(handler)
      return handler
    })

    await page.getByTestId("workspace-search-chats").click()
    await page.locator('[data-chat-search-dialog="1"]').getByText(title, { exact: true }).click()
    const card = page.getByTestId("generated-document-card")
    await expect(card).toContainText(second.filename)
    await page.setViewportSize({ width: 390, height: 844 })
    const trigger = card.getByRole("button", { name: "Historial de versiones de " + second.filename, exact: true })
    await expect(trigger).toBeVisible()
    expect(await card.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await trigger.press("Enter")
    const dialog = page.getByRole("dialog", { name: "Historial de versiones" })
    const action = (n: number) => dialog.getByRole("button", { name: "Restaurar versión " + n, exact: true })
    const row = (n: number) => dialog.getByRole("listitem").filter({
      has: page.getByRole("button", { name: "Restaurar versión " + n, exact: true }),
    })
    await expect(row(2)).toContainText("Última guardada")
    await expect(row(1)).toContainText(first.filename)
    await expect(dialog).toBeInViewport({ ratio: 0.98 })
    expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await action(1).click()
    await expect(action(3)).toBeEnabled({ timeout: 25_000 })
    await expect(row(3)).toContainText("Última guardada")
    await expect(row(3)).toContainText(first.filename)
    await expect(row(2)).not.toContainText("Última guardada")
    await expect(row(2)).toContainText("Mismo contenido que esta tarjeta")
    await expect(dialog.getByRole("listitem")).toHaveCount(3)
    expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath("saved-history-390.png"), animations: "disabled" })
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
    await expect(trigger).toBeFocused()
    await expect(card).toContainText(second.filename)

    // A duplicate POST is a failure even if it reuses the first SQL result.
    const posts = calls.filter(call => call.method === "POST")
    expect(posts).toHaveLength(1)
    const requestId = posts[0].request?.requestId
    expect(requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
    expect(posts[0].request).toEqual({ expectedVersion: 2, requestId })
    expect(posts[0].header).toBe(requestId)
    expect(failures).toEqual(["POST " + restore])
    const receiptUrl = versions + "?restoreRequestId=" + requestId
    expect(calls.map(c => [c.method, c.url, c.status])).toEqual([
      ["GET", versions, 200], ["POST", restore, 201], ["GET", receiptUrl, 200],
    ])

    const after = await inspect()
    expect(attempts).toEqual([restore])
    expect(after.intact).toBe(true)
    expect(after.original).toBe("Original")
    expect(after.versions).toHaveLength(3)
    expect(after.versions.slice(0, 2)).toEqual(before.versions)
    const restored = after.versions[2]
    expect(restored).toMatchObject({ version: 3, userId: "owner", createdByChatId: id, validationPassed: true,
      source: first.id, artifactId: first.artifactId, filename: first.filename, digest: first.digest })
    expect(posts[0].result).toMatchObject({ sourceVersion: 1, version: { id: restored.id, version: 3 } })
    expect(calls[2].result).toMatchObject({ fileId: "notes", latestVersion: 3,
      restoreReceipt: { versionId: restored.id, sourceVersionId: first.id } })
    expect((await db.call({ method: "GET", url: receiptUrl, actor: "peer" })).status).toBe(404)
    // Reopen the selected revision for LOCAL work. The version API and SQL
    // above are real. The artifact route below serves the bytes read from
    // the fixture directory, without an Office conversion server.
    const prior = Buffer.from(before.firstBytes, "base64")
    expect(createHash("sha256").update(prior).digest("hex")).toBe(first.digest)
    const path = "/api/agent/artifact/" + first.artifactId
    const reads: string[] = []
    await page.route(/\/api\/agent\/artifact\//, async route => {
      const req = route.request()
      const { pathname } = new URL(req.url())
      if (!local(req.url()) || req.method() !== "GET") return route.abort()
      if (pathname === path + "/preview.pdf") return route.fulfill({ status: 503, json: { error: "conversion unavailable" } })
      reads.push(pathname)
      if (pathname !== path) return route.abort()
      return route.fulfill({ contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", body: prior })
    })
    await page.setViewportSize({ width: 1366, height: 900 })
    await trigger.click()
    await expect(row(3)).toContainText(first.filename)
    await page.screenshot({ path: info.outputPath("saved-history-1366.png"), animations: "disabled" })
    await dialog.getByRole("button", { name: "Abrir versión 1", exact: true }).click()
    await expect(dialog).toHaveCount(0)
    const header = page.getByTestId("document-preview-header")
    await expect(header).toContainText(first.filename)
    await header.getByTestId("preview-edit-copy").click()
    const studio = page.getByTestId("document-studio")
    const edit = studio.getByTestId("studio-revision")
    // The synthetic DOCX has a shared heading followed by the version body.
    await expect(edit).toHaveValue("Proyecto Atlas", { timeout: 25_000 })
    const paragraphs = studio.locator("[data-block-index] strong")
    await expect(paragraphs).toHaveText(["Proyecto Atlas", "Primero", "Registro sintético · Proyecto Atlas"])
    await paragraphs.filter({ hasText: /^Primero$/ }).click()
    await expect(edit).toHaveValue("Primero")
    await edit.fill("Copia de trabajo local")
    const pendingDownload = page.waitForEvent("download")
    await studio.getByTestId("studio-download").click()
    const copy = await pendingDownload
    const changed = await readFile(await copy.path())
    const zip = await JSZip.loadAsync(changed)
    const xml = await zip.file("word/document.xml")!.async("string")
    const original = await JSZip.loadAsync(prior)
    expect(xml).toContain(">Proyecto Atlas<")
    expect(xml).toContain(">Copia de trabajo local<")
    for (const part of ["word/header1.xml", "word/footer1.xml", "word/media/sello.png"]) {
      expect(await zip.file(part)!.async("nodebuffer")).toEqual(await original.file(part)!.async("nodebuffer"))
    }
    expect(xml).not.toMatch(/>(Primero|Segundo)</)
    expect(reads.length).toBeGreaterThan(0)
    expect(new Set(reads)).toEqual(new Set([path]))
    expect(calls.slice(3).map(c => [c.method, c.url, c.status])).toEqual([["GET", versions, 200]])
    expect(attempts).toEqual([restore])
    expect(await inspect()).toEqual(after)
    await writeFile(info.outputPath("Version-1.docx"), prior)
    await writeFile(info.outputPath("Copia-local.docx"), changed)
    for (const path of ["/ai/generate", "/agent/task", "/doc/generate", "/files/upload"]) expect(state.sent(path)).toHaveLength(0)
    expect(state.errors).toEqual([])
  } finally {
    await page.unroute(pattern)
    await Promise.allSettled(pending)
    await db.close()
  }
})
