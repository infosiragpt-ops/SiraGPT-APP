import { test, expect, type Page, type TestInfo } from "@playwright/test"
import { createHash, randomUUID } from "node:crypto"
import { utimes, writeFile } from "node:fs/promises"
import { fixture } from "./helpers/workspace-app"

const block = 8 * 1024 * 1024
const tail = Buffer.from("último registro\n")
const bytes = Buffer.concat([Buffer.alloc(block, 65), tail])
const name = "Informe.txt"
const stamp = 1700000000000
const uploadPath = /\/api\/files\/upload(?:\/[^?]*)?(?:\?.*)?$/
const sha = (part: Buffer) => createHash("sha256").update(part).digest("hex")
const draft = "Revisar el trimestre"

async function openDraft(page: Page, info: TestInfo) {
  await page.setViewportSize({ width: 1366, height: 864 })
  const workspace = await fixture(page, "PRO", "qa-stages", [{ id: "stages", title: "Avance" }])
  const chat = page.locator('[data-chat-row-id="stages"]:visible').first()
  await chat.click()
  await expect(chat).toHaveAttribute("data-active", "true")
  await workspace.editor.fill(draft)
  const local = info.outputPath(name)
  await writeFile(local, bytes)
  const date = new Date(stamp)
  await utimes(local, date, date)
  const attach = async () => {
    await page.getByRole("button", { name: "Adjuntar archivos y herramientas", exact: true }).click()
    const [picker] = await Promise.all([page.waitForEvent("filechooser"),
      page.getByRole("menuitem", { name: /Subir documento/ }).click()])
    await picker.setFiles(local, { timeout: 35_000 })
  }
  const rail = page.locator(".composer-attachment-rail")
  return { ...workspace, attach, rail, meta: rail.getByTestId("composer-document-meta") }
}

test("local preparation stays visible and cancellable before any upload", async ({ page }, info) => {
  test.setTimeout(100_000)
  const { editor, attach, errors, rail, meta, sent } = await openDraft(page, info)
  const urls: string[] = []
  await page.route(uploadPath, route => { urls.push(route.request().url()); return route.abort() })
  const gate = Promise.withResolvers<void>()
  let held = false
  await page.exposeFunction("holdSyntheticBlock", () => { held = true; return gate.promise })
  // Delay one real local read. Do not use a timer to guess how long the
  // browser needs, and do not replace any bytes or digest results.
  await page.evaluate(block => {
    const read = Blob.prototype.arrayBuffer
    Blob.prototype.arrayBuffer = async function () {
      if (this.size === block) await (window as any).holdSyntheticBlock()
      return read.call(this)
    }
  }, block)
  try {
    await attach()
    await expect.poll(() => held, { timeout: 15_000 }).toBe(true)
    await expect(meta).toHaveText("Leyendo archivo · 0%")
    await expect(rail.getByRole("button", { name: "Abrir " + name })).toHaveAccessibleDescription("Leyendo archivo · 0%")
    await page.screenshot({ path: info.outputPath("preparando.png"), animations: "disabled" })
    await rail.getByRole("button", { name: "Cancelar subida de " + name }).click()
    await expect(rail).toHaveCount(0)
  } finally { gate.resolve() }
  await expect(editor).toHaveValue(draft)
  await expect(editor).toBeEnabled()
  expect(urls).toEqual([])
  expect(sent("/ai/generate")).toEqual([])
  expect(errors).toEqual([])
})

test("a restored document distinguishes verification and acknowledgement from completion", async ({ page }, info) => {
  test.setTimeout(100_000)
  const { editor, attach, errors, rail, meta, sent } = await openDraft(page, info)
  const uploadId = randomUUID().replace(/-/g, "")
  const root = "/api/files/upload/chunked/" + uploadId
  const record = { uploadId, size: bytes.length, chunkSize: block, totalChunks: 2 }
  await page.evaluate(({ record, key }) => {
    localStorage.setItem("siragpt:chunked-uploads:v1", JSON.stringify({ [key]: { ...record, savedAt: Date.now() } }))
  }, { record, key: name + "|" + bytes.length + "|" + stamp })
  const look = Promise.withResolvers<void>(), close = Promise.withResolvers<void>()
  const calls: string[] = []
  let digests: string[] = [], part = ""
  await page.route(uploadPath, async route => {
    const req = route.request()
    const url = new URL(req.url())
    calls.push(req.method() + " " + url.pathname + url.search)
    if (url.pathname === root && req.method() === "GET") {
      await look.promise
      return route.fulfill({ json: { ...record, name, received: [1], completed: false, contentProof: {
        version: 1, ranges: [{ offset: block, length: tail.length, sha256: sha(tail) }],
      } } })
    }
    if (req.method() === "PUT") {
      part = sha(req.postDataBuffer() ?? Buffer.alloc(0))
      return route.fulfill({ json: { uploadId, index: 0 } })
    }
    if (url.pathname === root + "/complete-verified") {
      digests = req.postDataJSON().expectedSha256
      await close.promise
      return route.fulfill({ json: { contentVerified: true, chunked: true, files: [{
        id: "file-confirmed", name, originalName: name, type: "text/plain", success: true,
        size: bytes.length, processingStage: "ready", status: "ready", url: "/api/files/file-confirmed",
      }] } })
    }
    return route.fulfill({ status: 400, json: { error: "Unexpected operation" } })
  })
  const open = rail.getByRole("button", { name: "Abrir " + name })
  try {
    await attach()
    await expect(meta).toHaveText("Verificando la copia anterior…", { timeout: 20_000 })
    await expect(open).toHaveAttribute("aria-disabled", "true")
    expect(calls).toEqual(["GET " + root + "?verifyContent=1"])
    look.resolve()
    await expect(meta).toHaveText("Confirmando entrega…", { timeout: 30_000 })
    await expect(open).toHaveAttribute("aria-disabled", "true")
    await page.screenshot({ path: info.outputPath("confirmando.png"), animations: "disabled" })
  } finally { look.resolve(); close.resolve() }
  await expect(open).not.toHaveAttribute("aria-disabled", "true")
  await expect(meta).not.toHaveText("Confirmando entrega…")
  const first = sha(bytes.subarray(0, block))
  expect(part).toBe(first)
  expect(digests).toEqual([first, sha(tail)])
  expect(calls).toEqual(["GET " + root + "?verifyContent=1", "PUT " + root + "/0", "POST " + root + "/complete-verified"])
  await expect(editor).toHaveValue(draft)
  expect(sent("/ai/generate")).toEqual([])
  expect(sent("/agent/task")).toEqual([])
  expect(errors).toEqual([])
})
