import { expect, test, type Page } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"

const chats = [{ id: "source-chat", title: "Borrador del Sur" }, { id: "other-chat", title: "Informe del Norte" }]
const source = "codigo-origen.ts"
const target = "cuadro-propio.txt"
type DeferredRead = Window & { testRead?: { started: boolean; release: () => Promise<void> } }

async function holdRead(page: Page) {
  await page.evaluate(name => {
    const gate = Promise.withResolvers<void>()
    const read = Promise.withResolvers<void>()
    const previous = File.prototype.arrayBuffer
    const testRead = {
      started: false,
      async release() {
        gate.resolve()
        await read.promise
        // Allow pending state updates and rendering to run before checking
        // the active composer and preparing a new file.
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
      },
    }
    ;(window as DeferredRead).testRead = testRead
    File.prototype.arrayBuffer = async function () {
      if (this.name !== name) return previous.call(this)
      File.prototype.arrayBuffer = previous
      testRead.started = true
      await gate.promise
      try { return await previous.call(this) } finally { read.resolve() }
    }
  }, source)
}

async function pick(page: Page, name: string) {
  await page.getByRole("button", { name: "Adjuntar archivos y herramientas", exact: true }).click()
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("menuitem", { name: /Subir documento/ }).click(),
  ])
  await chooser.setFiles({ name, mimeType: "text/plain", buffer: Buffer.from("Archivo ficticio " + name) })
}
const release = (page: Page) => page.evaluate(() => (window as DeferredRead).testRead!.release())

for (const mode of ["same", "switch", "loading", "return"] as const) {
  test("a pending file belongs to the chat it was chosen in · " + mode, async ({ page }, info) => {
    test.setTimeout(90_000)
    await page.setViewportSize({ width: 1440, height: 920 })
    const { errors, sent, uploads, editor } = await fixture(page, "PRO", "workspace-owner", chats)
    const rail = page.locator(".composer-attachment-rail")
    const row = (i: number) => page.locator('[data-chat-row-id="' + chats[i].id + '"]:visible').first()
    const active = (i: number) => expect(row(i)).toHaveAttribute("data-active", "true", { timeout: 25_000 })
    await row(0).click()
    await active(0)
    await page.getByTestId("workspace-coding").click()
    await expect(page.getByTestId("workspace-coding")).toHaveAttribute("aria-pressed", "true")
    await holdRead(page)
    await pick(page, source)
    await expect.poll(() => page.evaluate(() => (window as DeferredRead).testRead?.started)).toBe(true)
    expect(uploads).toEqual([])
    if (mode === "same") {
      await page.getByTestId("workspace-chat").click()
      await release(page)
      await expect(rail).toContainText(source)
      await expect.poll(() => uploads.length).toBe(1)
      expect(uploads[0]).toContain(source)
    } else {
      const waiting = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      if (mode === "loading") await page.route(/\/api\/chats\/other-chat(?:\?.*)?$/, async route => {
        waiting.resolve()
        await resume.promise
        await route.fallback()
      })
      await row(1).click()
      if (mode === "loading") {
        await waiting.promise
        await release(page)
        resume.resolve()
      }
      await active(1)
      if (mode === "return") {
        await row(0).click()
        await active(0)
      }
      await editor.fill("Revisar solo el adjunto actual")
      await pick(page, target)
      await expect(rail).toContainText(target)
      await expect.poll(() => uploads.some(body => body.includes(target))).toBe(true)
      if (mode !== "loading") await release(page)
      await editor.press("End")
      await expect(editor).toHaveValue("Revisar solo el adjunto actual")
      await expect.poll(() => uploads.map(body => /filename="([^"]+)"/.exec(body)?.[1]).sort()).toEqual([source, target])
      await expect(rail).toContainText(target)
      await page.screenshot({ path: info.outputPath("visit-" + mode + ".png"), animations: "disabled" })
      if (mode !== "return") {
        await expect(rail).not.toContainText(source)
        await row(0).click()
        await active(0)
        await expect(rail).not.toContainText(target)
      }
      await expect(rail).toContainText(source)
    }
    expect(sent("/ai/generate")).toEqual([])
    expect(sent("/agent/task")).toEqual([])
    expect(errors).toEqual([])
  })
}
