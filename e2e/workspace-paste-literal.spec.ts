import { expect, test, type Locator, type Request } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"

test.use({ serviceWorkers: "block" })

const draft = "Revisar después sin enviar"
const tsv = Array.from({ length: 111 }, (_, i) => "\tRegistro ficticio " + i + "\t").join("\r\n")
const json = "  " + JSON.stringify({ region: "Costa\u00a0Norte", notas: "información ficticia ".repeat(90) }) + "\r\n"
const html = "<p><strong>Nota\u00a0ilustrativa</strong> de prueba</p>".repeat(80)
const markdown = Array(80).fill("**Nota ilustrativa** de prueba").join("\n\n")

async function paste(editor: Locator, text: string, rich = "") {
  return editor.evaluate((target, value) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData("text/plain", value.text)
    if (value.rich) clipboardData.setData("text/html", value.rich)
    const event = new ClipboardEvent("paste", { clipboardData, cancelable: true, bubbles: true })
    // Measure the flavor available to the composer separately from the
    // fixture string. This does not read or write the system clipboard.
    const raw = event.clipboardData!.getData("text/plain")
    target.focus()
    target.dispatchEvent(event)
    return { raw, handled: event.defaultPrevented }
  }, { text, rich })
}

async function uploadedFile(request: Request) {
  const mime = await request.headerValue("content-type")
  const body = request.postDataBuffer()
  if (!mime?.startsWith("multipart/form-data;") || !body?.length) throw new Error("Missing multipart body")
  // Use the actual boundary and file bytes. Splitting, trimming or reading
  // a text field here could hide damage to the first or last TSV cell.
  const parts = await new Response(Uint8Array.from(body), { headers: { "Content-Type": mime } }).formData()
  expect(parts.get("sourceChannel")).toBe("paste-long-text")
  expect(parts.has("rawText")).toBe(false)
  const files = parts.getAll("files")
  expect(files).toHaveLength(1)
  const file = files[0]
  if (typeof file === "string") throw new Error("Expected a file part")
  return { name: file.name, bytes: Buffer.from(await file.arrayBuffer()) }
}

for (const kind of ["tsv", "json", "html"] as const) {
  const check = kind === "html" ? "converts rich HTML to Markdown" : "preserves pasted " + kind.toUpperCase() + " bytes"
  test("composer multipart upload " + check, async ({ page }, info) => {
    test.setTimeout(90_000)
    await page.setViewportSize({ width: 1440, height: 920 })
    const chat = { id: "paste-chat", title: "Material de prueba" }
    const { editor, errors, sent } = await fixture(page, "PRO", "workspace-owner", [chat])
    const row = page.locator('[data-chat-row-id="paste-chat"]:visible').first()
    await row.click()
    await expect(row).toHaveAttribute("data-active", "true", { timeout: 25_000 })
    await editor.fill(draft)

    // An untrusted synthetic paste does not perform native text insertion.
    // The short case must be left to the browser, with no upload.
    const short = "\tTexto\u00a0breve\t"
    expect(await paste(editor, short)).toEqual({ raw: short, handled: false })
    expect(sent("/files/upload")).toHaveLength(0)
    await expect(editor).toHaveValue(draft)

    const input = kind === "tsv" ? tsv : kind === "json" ? json : "Espejo alternativo ".repeat(100)
    const [request, event] = await Promise.all([
      page.waitForRequest(req => req.method() === "POST" && new URL(req.url()).pathname === "/api/files/upload"),
      paste(editor, input, kind === "html" ? html : ""),
    ])
    expect(event.handled).toBe(true)
    const { name, bytes } = await uploadedFile(request)
    info.annotations.push({
      type: "paste",
      description: "multipart bytes " + bytes.length + ", synthetic text/plain unchanged " + (event.raw === input),
    })
    expect(event.raw, "DataTransfer changed the synthetic input before the composer read it").toBe(input)
    const expected = kind === "html" ? markdown : event.raw
    expect(bytes.equals(Buffer.from(expected, "utf8")), "multipart file differs from expected UTF-8").toBe(true)
    if (kind === "tsv") {
      expect(name).toMatch(/\.tsv$/)
      const rows = bytes.toString("utf8").split("\r\n")
      expect(rows).toHaveLength(111)
      expect(rows.every(row => row.split("\t").length === 3 && row.startsWith("\t") && row.endsWith("\t"))).toBe(true)
    } else if (kind === "json") {
      expect(name).toMatch(/\.json$/)
      expect(JSON.parse(bytes.toString("utf8")).region).toBe("Costa\u00a0Norte")
    }

    const rail = page.locator(".composer-attachment-rail")
    const preview = rail.getByRole("button", { name: "Expandir vista previa del texto pegado" })
    await preview.click()
    const normalized = expected.replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ").trim()
    await expect(rail.locator("pre")).toBeVisible()
    expect((await rail.locator("pre").textContent())?.startsWith(normalized.slice(0, 700))).toBe(true)
    await expect(editor).toHaveValue(draft)
    expect(sent("/files/upload")).toHaveLength(1)
    expect(sent("/ai/generate")).toEqual([])
    expect(sent("/agent/task")).toEqual([])
    expect(errors).toEqual([])
  })
}
