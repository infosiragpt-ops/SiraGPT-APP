import { expect } from "@playwright/test"
import { createHash } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import { diskTest as test, openFile, replaceEditor, setup } from "./helpers/coding-ide"

test.use({ locale: "es-PE", viewport: { width: 1518, height: 960 }, serviceWorkers: "block" })
test.describe.configure({ timeout: 100_000 })

test("A → B → A conserva el texto deshecho mientras el primer guardado sigue pendiente", async ({ page, disk }, info) => {
  const original = "const valor = 1;"
  const sent = "const valor = 2;"
  const revision = (text: string) => createHash("sha256").update(text).digest("hex")
  const endpoint = "/api/codex/projects/code-project/file"
  const key = "siragpt:editor-draft:v2:code-user:code-chat:code-project:app.js"
  const draft = () => page.evaluate(id => JSON.parse(sessionStorage.getItem(id) || "null"), key)
  const file = () => readFile(disk.file, "utf8")
  await writeFile(disk.file, original)
  await page.route("**/*", route => ["127.0.0.1", "localhost", "[::1]"].includes(new URL(route.request().url()).hostname)
    ? route.fallback() : route.abort())

  const state = await setup(page, { editorApi: disk.api, twoProjects: true, otherUnbound: true })
  const ide = page.getByTestId("agentes-coding-ide")
  const code = page.getByTestId("chat-code-button")
  const save = ide.getByTestId("agentes-coding-save")
  const pending = ide.getByTestId("coding-save-pending")
  const compare = ide.getByRole("button", { name: "Comparar versiones", exact: true })
  const reads = () => state.requests.filter(path => path === "GET /codex/projects/code-project/file").length
  const writes: string[] = []
  const payloads: unknown[] = []
  const gate = Promise.withResolvers<void>()
  // Count requests before the barrier, including any accidental replay.
  // Only the first PUT can reach the real loopback route and temporary file.
  await page.route("**/api/**", async route => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method())) {
      writes.push(req.method() + " " + path)
      if (req.method() === "PUT" && path === endpoint) {
        payloads.push(req.postDataJSON())
        if (payloads.length > 1) return route.fulfill({ status: 409, json: { error: "duplicate_put" } })
        await gate.promise
      }
    }
    return route.fallback()
  })
  const mutations = () => writes.filter(value => / \/api\/(?:codex|agentes-coding|agent|chats|ai)(?:\/|$)/.test(value))
  try {
    await openFile(page)
    await replaceEditor(page, sent)
    await save.click()
    await expect.poll(() => payloads.length).toBe(1)
    expect(payloads[0]).toMatchObject({ path: "app.js", content: sent, expectedRevision: revision(original) })
    await replaceEditor(page, original)
    const reverted = { original, draft: original, revision: revision(original), reviewRequired: true }
    await expect.poll(draft).toMatchObject(reverted)
    await page.getByText("Otra aplicación", { exact: true }).click()
    await expect(ide).toHaveCount(0)
    await expect(code).toHaveCount(0)
    await expect.poll(() => state.requests.includes("GET /codex/projects/by-chat/other-chat")).toBe(true)
    await page.getByText("Mi aplicación", { exact: true }).first().click()
    await expect(code).toBeVisible()
    await code.click()
    await openFile(page)

    const before = reads()
    await ide.locator(".monaco-editor .view-lines").first().click()
    await page.keyboard.press("Control+s")
    await page.keyboard.press("Meta+s")
    await expect(pending).toHaveAttribute("role", "status")
    await expect(pending).toContainText("Aún se está guardando")
    await expect(save).toBeDisabled()
    await expect(compare).toHaveCount(0)
    expect(await draft()).toMatchObject(reverted)
    expect(await file()).toBe(original)
    expect(reads()).toBe(before)
    expect(mutations()).toEqual(["PUT " + endpoint])

    const receipt = page.waitForResponse(res => res.request().method() === "PUT" && new URL(res.url()).pathname === endpoint)
    gate.resolve()
    expect((await receipt).status()).toBe(200)
    await expect(pending).toHaveCount(0)
    await expect(ide).toContainText("No pude confirmar el contenido guardado")
    await expect(compare).toBeEnabled()
    expect(await file()).toBe(sent)
    expect(await draft()).toMatchObject(reverted)
    expect(reads()).toBe(before)

    await page.setViewportSize({ width: 320, height: 780 })
    await expect(compare).toBeInViewport({ ratio: 0.98 })
    expect(await compare.evaluate(node => node.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
    await compare.click()
    const review = ide.getByTestId("coding-file-review")
    await review.getByRole("button", { name: "Seguir con mi borrador" }).click()
    await expect(ide).toContainText("Borrador preparado")
    await expect.poll(draft).toMatchObject({ original: sent, draft: original, revision: revision(sent) })
    expect((await draft()).reviewRequired).toBeUndefined()
    expect(await file()).toBe(sent)
    expect(reads()).toBe(before + 1)
    expect(mutations()).toEqual(["PUT " + endpoint])
    expect(state.requests.filter(path => path.startsWith("PUT "))).toEqual(["PUT /codex/projects/code-project/file"])
    expect(state.generated).toEqual([])
    expect(state.errors).toEqual([])
  } finally {
    gate.resolve()
    await info.attach("solicitudes-de-escritura", { body: JSON.stringify(writes), contentType: "application/json" })
  }
})
