import { expect, test, type Page } from "@playwright/test"
import JSZip from "jszip"
import { wordWithRepeats } from "../tests/fixtures/word-changes"
import { download, launch } from "./helpers/document-studio"

test.use({ locale: "es-PE" })

async function inspect(page: Page, bytes: Buffer) {
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true })
  const raw = await zip.file("word/document.xml")!.async("string")
  return page.evaluate(xml => {
    const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    const doc = new DOMParser().parseFromString(xml, "application/xml")
    const [p, control] = Array.from(doc.getElementsByTagNameNS(ns, "p"))
    const revisions = Array.from(p.children).filter(n => ["ins", "del"].includes(n.localName))
    return {
      pending: revisions.map(n => ({ kind: n.localName, id: n.getAttributeNS(ns, "id"), text: n.textContent,
        author: n.getAttributeNS(ns, "author"), date: n.getAttributeNS(ns, "date") })),
      text: Array.from(p.getElementsByTagNameNS(ns, "t"), n => n.textContent).join(""),
      control: control.textContent,
    }
  }, raw)
}

for (const width of [1366, 390, 320]) {
  test("Revisa solo la segunda corrección repetida en un párrafo a " + width + " px", async ({ page }, info) => {
    test.setTimeout(130_000)
    await page.setViewportSize({ width, height: width === 320 ? 670 : 870 })
    const { dialog, editor, errors, sent } = await launch(page, true)
    if (width === 390) await page.evaluate(() => {
      document.documentElement.classList.remove("light")
      document.documentElement.classList.add("dark")
    })
    const buffer = await wordWithRepeats(), snapshot = Buffer.from(buffer)
    const before = await inspect(page, buffer)
    expect(before.pending.map(p => p.id)).toEqual(["7", "8", "9", "10"])
    const picker = dialog.getByTestId("studio-picker")
    await picker.setInputFiles({ name: "ventas.docx", buffer, mimeType: "application/octet-stream" })
    const review = dialog.getByTestId("word-changes")
    const proof = dialog.getByTestId("word-context")
    const number = dialog.getByTestId("word-position")
    const field = dialog.getByTestId("studio-revision")
    const pending = dialog.getByTestId("word-next")
    const accept = dialog.getByTestId("word-part-accept"), reject = dialog.getByTestId("word-part-reject")
    const undo = dialog.getByRole("button", { name: "Deshacer", exact: true })
    const redo = dialog.getByRole("button", { name: "Rehacer", exact: true })
    await expect(review).toHaveAccessibleName("Revisar un cambio")
    await expect(number).toHaveText("Cambio 1 de 2")
    await expect(proof).toContainText("Venta Norte")
    await expect(pending).toContainText("2 pendientes")
    await expect(dialog.getByTestId("studio-download")).toBeDisabled()
    const next = review.getByRole("button", { name: "Cambio siguiente en el párrafo" })
    await next.focus()
    await page.keyboard.press("Enter")
    await expect(number).toHaveText("Cambio 2 de 2")
    await expect(proof).toContainText("venta Sur")
    await expect(proof).toContainText("unidades.")
    await expect(proof).not.toContainText("Venta Norte")
    await expect(proof.locator("del")).toContainText("10")
    await expect(proof.locator("ins")).toContainText("20")
    await expect(review).not.toContainText("Equipo de prueba")
    await expect(reject).toHaveAccessibleName("Rechazar cambio")
    await reject.click()
    await expect(reject).toHaveAttribute("aria-pressed", "true")
    await expect(review.getByTestId("word-part-status")).toContainText("Rechazado")
    await expect(field).toHaveValue("Venta Norte 20 y venta Sur 10 unidades.")
    await expect(field).toHaveAttribute("readonly", "")
    await expect(pending).toContainText("1 pendiente")
    await review.scrollIntoViewIfNeeded()
    for (const target of [dialog, review]) {
      expect(await target.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
    }
    if (width < 768) {
      const minimum = await review.locator("button:visible").evaluateAll(items => Math.min(...items.flatMap(item => {
        const rect = item.getBoundingClientRect()
        return [rect.width, rect.height]
      })))
      expect(minimum).toBeGreaterThanOrEqual(44)
    }
    await page.screenshot({ path: info.outputPath("word-change-" + width + ".png"), animations: "disabled" })
    await undo.click()
    await expect(pending).toContainText("2 pendientes")
    await expect(field).toHaveValue(before.text)
    await redo.click()
    await expect(reject).toHaveAttribute("aria-pressed", "true")
    await review.getByTestId("word-part-restore").click()
    await expect(pending).toContainText("2 pendientes")
    await expect(dialog.getByTestId("studio-download")).toBeDisabled()
    await reject.click()
    const warnings: string[] = []
    page.once("dialog", async modal => {
      warnings.push(modal.message())
      await modal.dismiss()
    })
    await dialog.getByTestId("studio-attach").click()
    expect(warnings).toEqual([expect.stringContaining("ver texto eliminado")])
    const partial = await download(page)
    const text = "Venta Norte 20 y venta Sur 10 unidades."
    expect(await inspect(page, partial.buffer)).toEqual({ text, control: before.control, pending: before.pending.slice(0, 2) })
    await pending.click()
    await expect(accept).toBeFocused()
    await expect(number).toHaveText("Cambio 1 de 2")
    await expect(accept).toHaveAttribute("aria-pressed", "false")
    await accept.click()
    await expect(pending).toHaveCount(0)
    await expect(field).toHaveValue(text)
    await expect(review.getByTestId("word-part-status")).toContainText("Párrafo revisado")
    const resolved = await download(page)
    expect(await inspect(page, resolved.buffer)).toEqual({ text, control: before.control, pending: [] })
    await picker.setInputFiles(partial)
    await expect(pending).toContainText("1 pendiente")
    await expect(review).toHaveCount(0)
    await expect(dialog.getByTestId("word-diff").locator("del")).toHaveText("10")
    await dialog.getByTestId("word-reject").click()
    await expect(field).toHaveValue("Venta Norte 10 y venta Sur 10 unidades.")
    expect(snapshot.equals(buffer)).toBe(true)
    expect(errors).toEqual([])
    await expect(editor).toHaveValue("Borrador del chat")
    for (const url of ["/files/upload", "/ai/generate", "/memory", "/chats"]) expect(sent(url)).toHaveLength(0)
  })
}
