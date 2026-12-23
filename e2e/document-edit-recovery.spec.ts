import { test, expect, type TestInfo } from "@playwright/test"
import { execFileSync } from "node:child_process"
import { readFile } from "node:fs/promises"
import JSZip from "jszip"
import ExcelJS from "exceljs"
import { checkSlideChat, connect, endpoint, filename, halt, mimeType, pdf, prompt, receipt } from "./helpers/document-edit-chat"

test.describe.configure({ timeout: 105000 })
test.use({ locale: "es-PE", serviceWorkers: "block" })

for (const mode of ["disconnect", "reload", "stop"] as const) {
  test("Word direct edit via loopback recovers on " + mode + " without relaunch", async ({ page, request }, info) => {
    const s = await connect(page, info)
    try {
      await s.launch()
      const posts = () => s.requests.filter(c => c.path === endpoint)
      const receipts = () => s.requests.filter(c => c.path === receipt)
      const stop = mode === "stop"
      expect(posts()).toHaveLength(1)
      const body = posts()[0].body!
      const fileId = s.events.find(e => e.editing)!.fileIds![0]
      expect(body).toMatchObject({ prompt, fileIds: [fileId], chatId: "workspace-chat" })
      await expect(s.stop).toBeVisible()
      if (mode === "disconnect") s.child.send("cut")
      else await s.reloadHistory()
      await expect.poll(() => s.events.find(e => e.path === receipt)?.status, { timeout: 20000 }).toBe(202)
      await expect(s.stop).toBeVisible()
      const user = page.getByTestId("user-message").filter({ hasText: "Validar los hitos" })
      await expect(user).toHaveCount(1)
      await expect(page.getByText("Esperando la confirmación de la edición", { exact: false }).first()).toBeVisible()
      await page.screenshot({ path: info.outputPath("word-active-" + mode + ".png"), animations: "disabled" })
      if (stop) {
        await s.stop.click()
        await expect.poll(() => s.events.find(e => e.path === halt)?.status).toBe(200)
        expect(s.requests.filter(c => c.path === halt).map(c => c.body))
          .toEqual([{ scope: "document", streamId: body.streamId, chatId: "workspace-chat" }])
      }
      s.child.send("release")
      await expect.poll(() => s.events.find(e => e.path === receipt && e.status === 200), { timeout: 35000 }).toBeTruthy()
      await expect(s.stop).toHaveCount(0, { timeout: 15000 })
      await expect(user).toHaveCount(1)
      expect(receipts().every(c => c.method === "GET" && c.key === body.idempotencyKey)).toBe(true)
      const card = page.getByTestId("generated-document-card")
      if (stop) {
        await expect(page.getByText(/Edición detenida/).first()).toBeVisible()
        await expect(card).toHaveCount(0)
      } else {
        await expect(card).toHaveCount(1)
        const pending = page.waitForEvent("download", { timeout: 15000 })
        await card.getByRole("button", { name: /Descargar documento/ }).click()
        const zip = await JSZip.loadAsync(await readFile(await (await pending).path()), { checkCRC32: true })
        const xml = await zip.file("word/document.xml")!.async("string")
        expect(xml).toContain("Completado")
        expect(xml).toMatch(/>20</)
        expect(xml).toMatch(/<\/w:tbl>[\s\S]*Validar los hitos/)
      }
      const stored = await request.get(s.host + "/api/files/" + fileId + "/original", { headers: { "x-sira-fixture": "loopback" } })
      expect(stored.status()).toBe(200)
      expect((await stored.body()).equals(s.original)).toBe(true)
      await s.reloadHistory()
      await expect(user).toHaveCount(1)
      await expect(card).toHaveCount(stop ? 0 : 1)
      if (stop) await expect(page.getByText(/Edición detenida/).first()).toBeVisible()
      await page.screenshot({ path: info.outputPath("word-finished-" + mode + ".png"), animations: "disabled" })
      s.child.send("snapshot")
      await expect.poll(() => s.events.some(e => e.snapshot)).toBe(true)
      const final = s.events.find(e => e.snapshot)!
      expect(final.rows?.map(r => r.role)).toEqual(["USER", "ASSISTANT"])
      expect(final.rows?.[0]).toMatchObject({ state: "closed", source: "document-editor" })
      expect(final.rows?.[1]).toMatchObject({ ok: !stop, files: stop ? 0 : 1, source: "document-editor" })
      if (stop) expect(final.rows![1].code).toBe("CANCELLED")
      else expect(final.rows![1].steps).toBeGreaterThan(4)
      expect(final.counts).toMatchObject({ quota: 1, engine: 1, usage: stop ? 0 : 1 })
      expect(posts()).toHaveLength(1)
      expect(s.sent("/ai/generate")).toEqual([])
      expect(s.sent("/doc/generate")).toEqual([])
      expect(s.events.filter(e => (e.status ?? 0) >= 400).map(e => [e.path, e.status])).toEqual([])
      expect(s.errors).toEqual([])
    } finally { await s.close() }
  })
}

test("revising a Word instruction starts once on the initial file and retains the first answer and draft", async ({ page }, info) => {
  const s = await connect(page, info)
  const mutations: string[] = []
  page.on("request", req => {
    const path = new URL(req.url()).pathname
    if (["PUT", "DELETE"].includes(req.method()) && path.includes("/chats/messages/")) mutations.push(req.method())
  })
  try {
    await s.launch()
    s.child.send("release")
    const cards = page.getByTestId("generated-document-card")
    await expect(cards).toHaveCount(1, { timeout: 30000 })
    await s.reloadHistory()
    await expect(cards).toHaveCount(1)
    const download = async (index: number) => {
      const pending = page.waitForEvent("download")
      await cards.nth(index).getByRole("button", { name: /Descargar documento/ }).click()
      const download = await pending
      expect(download.suggestedFilename()).toBe(index ? "Plan-copia-2.docx" : "Plan-editado.docx")
      return readFile(await download.path())
    }
    const first = await download(0)
    const draft = "No envíes este borrador de otra tarea"
    await s.editor.fill(draft)
    const row = page.getByRole("article", { name: "Mensaje del usuario" }).first()
    await expect(row).toContainText("Validar los hitos")
    await row.hover()
    await row.getByRole("button", { name: "Editar", exact: true }).click()
    const input = row.locator("textarea")
    const correction = "Agrega a Lucía Sol como segunda autora de este documento."
    await input.fill(correction)
    await expect(row).toContainText("Partiremos del adjunto original")
    await expect(row).toContainText(filename)
    await page.screenshot({ path: info.outputPath("word-revise.png"), animations: "disabled" })
    await row.getByRole("button", { name: "Crear otra copia", exact: true }).click({ clickCount: 2 })
    const edits = () => s.requests.filter(r => r.path === endpoint)
    await expect.poll(() => ({ mutations, docPosts: s.sent("/doc/generate").length, count: edits().length }), { timeout: 12000 })
      .toEqual({ mutations: [], docPosts: 0, count: 2 })
    expect(mutations).toEqual([])
    expect(s.sent("/doc/generate")).toEqual([])
    expect(s.sent("/ai/generate")).toEqual([])
    await expect(cards).toHaveCount(2, { timeout: 30000 })
    await expect(s.editor).toHaveValue(draft)
    const [one, two] = edits()
    expect(two.body).toMatchObject({ prompt: correction, sourceVersion: "attached", fileIds: one.body?.fileIds, chatId: "workspace-chat" })
    expect(two.body?.idempotencyKey).not.toBe(one.body?.idempotencyKey)
    expect(two.body?.streamId).not.toBe(one.body?.streamId)
    await s.reloadHistory()
    await expect(cards).toHaveCount(2)
    await expect(page.getByTestId("user-message").filter({ hasText: "Validar los hitos" })).toHaveCount(1)
    await expect(page.getByTestId("user-message").filter({ hasText: correction })).toHaveCount(1)
    await expect(cards.first()).toContainText("Plan-editado.docx")
    await expect(cards.last()).toContainText("Plan-copia-2.docx")
    await expect(page.getByText(/1 página\(s\)/)).toHaveCount(0)
    await expect(page.getByText(/conserva 1 página, igual que el original/)).toHaveCount(2)
    expect((await download(0)).equals(first)).toBe(true)
    const zip = await JSZip.loadAsync(await download(1), { checkCRC32: true })
    const body = await zip.file("word/document.xml")!.async("string")
    expect(body).toContain("Lucía Sol")
    expect(body).not.toContain("Validar los hitos")
    expect(body).not.toContain("Completado")
    expect(body).toMatch(/>15</)
    const comparison = page.getByRole("dialog", { name: "Cambios del documento" })
    const results = comparison.getByTestId("comparison-results")
    const compare = (i: number) => cards.nth(i).getByRole("button", { name: "Comparar cambios" }).click()
    const originalReads = () => s.requests.filter(c => c.path.endsWith("/original")).length
    const reads = originalReads()
    await compare(0)
    await expect(results).toContainText("Validar los hitos")
    await expect(results).toContainText("Pendiente")
    await expect(results).toContainText("Completado")
    await expect(results).not.toContainText("Lucía Sol")
    await expect(results.locator("ins").first()).toBeVisible()
    await expect(results.locator("del").first()).toBeVisible()
    expect(originalReads()).toBe(reads + 1)
    await page.screenshot({ path: info.outputPath("word-comparison.png"), animations: "disabled" })
    const box = (await comparison.boundingBox())!
    expect(box.width).toBeLessThanOrEqual(900)
    expect(box.height).toBeLessThanOrEqual(page.viewportSize()!.height * 0.91)
    await expect(results).toContainText("Comparación parcial")
    await comparison.getByRole("button", { name: /Añadidos/ }).click()
    await expect(results).toContainText("Validar los hitos")
    await expect(results).not.toContainText("Completado")
    await page.keyboard.press("Escape")
    await expect(comparison).toHaveCount(0)

    const desktop = page.viewportSize()!
    await page.setViewportSize({ width: 390, height: 844 })
    await compare(1)
    await expect(results).toContainText("Lucía Sol")
    await expect(results).not.toContainText("Validar los hitos")
    await expect(results).not.toContainText("Completado")
    expect(originalReads()).toBe(reads + 2)
    await page.screenshot({ path: info.outputPath("word-comparison-mobile.png"), animations: "disabled" })
    expect(await comparison.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= window.innerWidth)).toBe(true)
    await comparison.getByRole("button", { name: "Cerrar comparación" }).click()
    await page.setViewportSize(desktop)
    await expect(comparison).toHaveCount(0)

    // Substitute a perfectly valid DOCX for the original. Parsing it or
    // requesting the output would silently compare two different versions.
    const artifacts = () => s.requests.filter(c => c.path.includes("/agent/artifact/")).length
    const prior = artifacts()
    await page.route("**/api/files/*/original", route => route.fulfill({ status: 200, contentType: mimeType, body: first }), { times: 1 })
    await compare(0)
    await expect(comparison.getByRole("alert")).toContainText("no coincide")
    await expect(results).toHaveCount(0)
    expect(artifacts()).toBe(prior)
    await comparison.getByRole("button", { name: "Volver a comparar" }).click()
    await expect(results).toContainText("Completado")
    expect(artifacts()).toBe(prior + 1)
    await page.keyboard.press("Escape")
    await expect(comparison).toHaveCount(0)
    const review = page.getByRole("button", { name: "Revisar instrucción", exact: true })
    await expect(page.getByRole("button", { name: /Reintentar respuesta/ })).toHaveCount(0)
    await expect(review).toHaveCount(2)
    await review.first().click()
    await expect(input).toBeFocused()
    await expect(input).toHaveValue(/Validar los hitos/)
    await input.press("Escape")
    await expect(input).toHaveCount(0)
    await review.last().click()
    const secondInput = page.getByRole("textbox", { name: "Editar instrucción" })
    await expect(secondInput).toBeFocused()
    await expect(secondInput).toHaveValue(correction)
    await secondInput.press("Escape")
    await expect(cards).toHaveCount(2)
    expect(s.sent("/ai/generate")).toEqual([])
    s.child.send("snapshot")
    await expect.poll(() => s.events.some(e => e.snapshot)).toBe(true)
    const final = s.events.find(e => e.snapshot)!
    expect(final.rows?.map(item => item.role)).toEqual(["USER", "ASSISTANT", "USER", "ASSISTANT"])
    expect(final.counts).toEqual({ engine: 2, quota: 2, usage: 2 })
    expect(edits()).toHaveLength(2)
    expect(mutations).toEqual([])
    expect(s.errors).toEqual([])
  } finally { await s.close() }
})

for (const width of [1366, 390]) test("Excel formula via active composer saves one verified copy at " + width, async ({ page, request }, info) => {
  const mobile = width === 390
  const line = mobile
    ? "En la hoja «Ventas Perú», rellena C2:C20 con =($A2*B$1)+$F$1, ajusta las referencias por fila"
    : "rellena C2:C20 con =A2*B2, ajusta las referencias por fila"
  await page.setViewportSize({ width, height: mobile ? 844 : 946 })
  const s = await connect(page, info, "xlsx", line)
  try {
    await s.launch()
    const edits = () => s.requests.filter(c => c.path === endpoint)
    const reserved = s.events.find(e => e.editing)!
    const id = reserved.fileIds![0]
    expect(reserved).toMatchObject({ localFormula: true, modelClient: false, counts: { engine: 1, quota: 1, usage: 0 } })
    expect(reserved.rows).toMatchObject([{ role: "USER", state: "active", files: 1 }])
    expect(s.requests.filter(c => c.path === "/api/files/upload" && c.method === "POST")).toHaveLength(1)
    expect(edits()).toHaveLength(1)
    const body = edits()[0].body!
    expect(edits()[0].method).toBe("POST")
    expect(body).toMatchObject({ prompt: line, fileIds: [id], chatId: "workspace-chat", idempotencyKey: expect.any(String) })
    if (mobile) {
      // Interrupt the first SSE response while the server holds the reservation.
      // The recovery path must poll that receipt, never relaunch the edit.
      s.child.send("cut")
      await expect.poll(() => s.events.find(e => e.path === receipt)?.status, { timeout: 20000 }).toBe(202)
    }
    s.child.send("release")
    if (mobile) await expect.poll(() => s.events.some(e => e.path === receipt && e.status === 200), { timeout: 35000 }).toBe(true)
    const card = page.getByTestId("generated-document-card")
    const user = page.getByTestId("user-message").filter({ hasText: "ajusta las referencias por fila" })
    await expect(card).toHaveCount(1, { timeout: 35000 })
    await expect(user).toHaveCount(1)
    await expect(s.stop).toHaveCount(0)
    await expect(page.getByText(/Las fórmulas se recalcularán al abrirla/i).first()).toBeVisible()
    await page.screenshot({ path: info.outputPath("formula-chat-" + width + ".png"), animations: "disabled" })
    const pending = page.waitForEvent("download", { timeout: 15000 })
    await card.getByRole("button", { name: /Descargar documento/ }).click()
    const download = await pending
    expect(download.suggestedFilename()).toMatch(/editado.*\.xlsx$/i)
    const bytes = await readFile(await download.path())
    const saved = new ExcelJS.Workbook()
    await saved.xlsx.load(Uint8Array.from(bytes).buffer)
    expect(saved.worksheets.map(sheet => sheet.name)).toEqual(["Ventas Perú"])
    const sheet = saved.worksheets[0]
    for (let row = 2; row <= 20; row++) {
      expect(sheet.getCell("A" + row).value).toBe(row)
      expect(sheet.getCell("B" + row).value).toBe(21 - row)
      const destination = sheet.getCell("C" + row)
      expect(destination.formula).toBe(mobile ? "($A" + row + "*B$1)+$F$1" : "A" + row + "*B" + row)
      expect(destination.numFmt).toBe("#,##0.00")
      expect(destination.font.bold).toBe(true)
      expect(sheet.getCell("D" + row).formula).toBe("C" + row + "+2")
      expect(sheet.getCell("D" + row).result).toBeUndefined()
    }
    const zip = await JSZip.loadAsync(bytes, { checkCRC32: true })
    expect(await zip.file("xl/workbook.xml")!.async("string")).toContain('fullCalcOnLoad="1"')
    const src = await request.get(s.host + "/api/files/" + id + "/original", { headers: { "x-sira-fixture": "loopback" } })
    expect(src.status()).toBe(200)
    expect((await src.body()).equals(s.original)).toBe(true)
    await s.reloadHistory()
    await expect(user).toHaveCount(1)
    await expect(card).toHaveCount(1)
    await expect(s.stop).toHaveCount(0)
    const progress = page.locator("[data-activity-rail]")
    await expect(progress).toContainText("Editando las celdas")
    await expect(progress).toContainText("Verificando la copia")
    await expect(progress).not.toContainText(/C2:C20|Ventas Perú|A2\*B2/)
    s.child.send("snapshot")
    await expect.poll(() => s.events.some(e => e.snapshot)).toBe(true)
    const final = s.events.find(e => e.snapshot)!
    expect(final.counts).toEqual({ engine: 1, quota: 1, usage: 1 })
    expect(final.rows).toMatchObject([{ role: "USER" }, { role: "ASSISTANT", ok: true, files: 1 }])
    expect(edits()).toHaveLength(1)
    expect(s.requests.filter(c => c.path === receipt).every(c => c.method === "GET" && c.key === body.idempotencyKey)).toBe(true)
    expect(s.sent("/ai/generate")).toEqual([])
    expect(s.sent("/doc/generate")).toEqual([])
    expect(s.errors).toEqual([])
  } finally { await s.close() }
})

async function verifySlideCopy(source: Buffer, copy: Buffer, info: TestInfo) {
  const before = await JSZip.loadAsync(source, { checkCRC32: true })
  const after = await JSZip.loadAsync(copy, { checkCRC32: true })
  const target = "ppt/slides/slide3.xml"
  expect(Object.keys(after.files).sort()).toEqual(Object.keys(before.files).sort())
  for (const [name, part] of Object.entries(before.files)) {
    if (part.dir || name === target) continue
    expect((await after.file(name)!.async("nodebuffer")).equals(await part.async("nodebuffer")), name).toBe(true)
  }
  const original = await before.file(target)!.async("string")
  const revised = await after.file(target)!.async("string")
  const runs = (xml: string) => Array.from(xml.matchAll(/<a:t>([^<]*)<\/a:t>/g), match => match[1])
  expect(runs(original)).toEqual(["Antes: Lima · ", "Li", "ma", " · Lima. Después."])
  expect(runs(revised)).toEqual(["Antes: Lima · ", "Qui", "to", " · Lima. Después."])
  expect(revised.match(/<a:rPr\b[^>]*>[\s\S]*?<\/a:rPr>/g)).toEqual(original.match(/<a:rPr\b[^>]*>[\s\S]*?<\/a:rPr>/g))
  expect(await after.file("ppt/notesSlides/notesSlide3.xml")!.async("string")).toContain("Nota 3: Lima / Lima.")
  if (process.env.SIRA_TEST_LIBREOFFICE !== "1") return
  execFileSync("python3", ["-I", "-B", "-c", `import collections.abc, io, sys
from pptx import Presentation
p=Presentation(io.BytesIO(sys.stdin.buffer.read()))
assert len(p.slides)==3
for i,slide in enumerate(p.slides, 1):
    assert slide.notes_slide.notes_text_frame.text==f'Nota {i}: Lima / Lima.'
    body=slide.shapes[0].text_frame
    city='Quito' if i==3 else 'Lima'
    assert body.text==f'Antes: Lima · {city} · Lima. Después.'
    runs=body.paragraphs[0].runs
    assert len(runs)==4 and runs[1].font.bold and runs[2].font.italic
    assert str(runs[1].font.color.rgb)=='005599' and str(runs[2].font.color.rgb)=='A34322'`],
  { input: copy, timeout: 18000, env: { NODE_ENV: "test", PATH: process.env.PATH, HOME: info.outputPath("home"), LANG: "C.UTF-8" } })
}

for (const width of [1366, 390]) test("PowerPoint second occurrence via active composer changes one slide at " + width, async ({ page, request }, info) => {
  await checkSlideChat(page, request, info, width, {
    instruction: "En la diapositiva 3, cambia solo la segunda aparición de «Lima» por «Quito». Conserva los estilos y las notas.",
    userText: "segunda aparición",
    confirmation: /Cambié una aparición en la diapositiva/i,
    activity: "Reemplazando texto",
    privateText: /Lima|Quito|Ciudades\.pptx/,
    screenshot: "slide-chat-",
    verify: verifySlideCopy,
  })
})

for (const width of [1366, 390]) test("PDF via active document route retains the exact mark at " + width, async ({ page, request }, info) => {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 946 })
  const s = await connect(page, info, "pdf")
  try {
    await s.launch()
    const posts = () => s.requests.filter(c => c.path === endpoint)
    const id = s.events.find(e => e.editing)!.fileIds![0]
    expect(posts()).toHaveLength(1)
    expect(posts()[0].body).toMatchObject({ prompt: pdf.prompt, fileIds: [id], chatId: "workspace-chat" })
    if (width === 390) {
      s.child.send("cut")
      await expect.poll(() => s.events.find(e => e.path === receipt)?.status, { timeout: 20000 }).toBe(202)
    }
    s.child.send("release")
    const card = page.getByTestId("generated-document-card")
    await expect(card).toHaveCount(1, { timeout: 35000 })
    await expect(s.stop).toHaveCount(0)
    await expect(page.getByText(/resalté una aparición en la página 2/i).first()).toBeVisible()
    await expect(page.getByTestId("user-message").filter({ hasText: "Meta de ventas" })).toHaveCount(1)
    const progress = page.locator("[data-activity-rail]")
    await expect(progress).toContainText("Resaltando la frase en una copia")
    await expect(progress).toContainText("Verificando texto, página y resaltado")
    await expect(progress).not.toContainText(/Meta de ventas|Revisión de julio|Procesando el documento/)
    await page.screenshot({ path: info.outputPath("pdf-chat-" + width + ".png"), animations: "disabled" })
    const pending = page.waitForEvent("download", { timeout: 15000 })
    await card.getByRole("button", { name: /Descargar documento/ }).click()
    const download = await pending
    expect(download.suggestedFilename()).toMatch(/\.pdf$/i)
    await pdf.assertMarked(await readFile(await download.path()))
    const src = await request.get(s.host + "/api/files/" + id + "/original", { headers: { "x-sira-fixture": "loopback" } })
    expect(src.status()).toBe(200)
    expect((await src.body()).equals(s.original)).toBe(true)
    await s.reloadHistory()
    await expect(card).toHaveCount(1)
    await expect(s.stop).toHaveCount(0)
    await expect(progress).toContainText("Verificando texto, página y resaltado")
    s.child.send("snapshot")
    await expect.poll(() => s.events.find(e => e.snapshot)?.counts).toMatchObject({ engine: 1, quota: 1 })
    expect(s.events.find(e => e.snapshot)?.rows).toHaveLength(2)
    expect(s.events.find(e => e.snapshot)?.rows?.at(-1)).toMatchObject({ ok: true, files: 1 })
    expect(posts()).toHaveLength(1)
    expect(s.requests.filter(c => c.path === receipt).every(c => c.method === "GET" && c.key === posts()[0].body!.idempotencyKey)).toBe(true)
    expect(s.sent("/ai/generate")).toEqual([])
    expect(s.sent("/doc/generate")).toEqual([])
    expect(s.errors).toEqual([])
  } finally { await s.close() }
})
