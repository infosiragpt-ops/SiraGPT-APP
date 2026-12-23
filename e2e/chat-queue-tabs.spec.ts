import { expect, test, type Page } from "@playwright/test"
import { writeFile } from "node:fs/promises"
import { setup, open, bubble, chatId, ownerId, otherId, queueKey, type Call } from "./helpers/followup-queue"

// Each tab has an independent simulated server connection, shared browser
// storage and a real composer. Count POSTs across both transports. The
// server double deliberately accepts duplicates, so it cannot mask a race.
test.describe.configure({ timeout: 105_000 })
test.use({ locale: "es-PE", viewport: { width: 1366, height: 853 } })

const next = "Revisa las conclusiones del presupuesto."
const key = "followup-recovered-1"
const nextElsewhere = "Compara el consumo de energía de dos meses."
const entries = (page: Page) => page.evaluate(key => JSON.parse(localStorage.getItem(key) || "[]") as
  Array<{ id: string; chatId: string; msg: string; idempotencyKey: string; paused?: boolean }>, queueKey)
const sends = (rows: Call[], prompt: string) => rows.filter(row => (row.body.prompt || row.body.goal) === prompt)

async function seed(page: Page, dispatching = false, launch?: Record<string, unknown>) {
  await page.addInitScript(({ queueKey, ownerId, chatId, next, key, dispatching, launch }) => {
    if (window !== window.top || localStorage.getItem("seeded")) return
    localStorage.setItem("seeded", "1")
    localStorage.setItem(queueKey, JSON.stringify([{
      id: "queued-restored", ownerId, chatId, msg: next, files: [],
      ...(dispatching ? { dispatching: true, paused: true, launch } : {}),
      idempotencyKey: key, createdAt: "2026-10-24T16:01:00.000Z",
    }]))
  }, { queueKey, ownerId, chatId, next, key, dispatching, launch })
}

async function queueBehind(page: Page, calls: Call[], pending: string, selected = chatId) {
  const input = (await open(page, selected)).locator("textarea")
  await input.fill("Explica el concepto de presupuesto anual.")
  await input.press("Enter")
  await expect.poll(() => calls.length, { timeout: 20_000 }).toBe(1)
  await input.fill(pending)
  await input.press("Enter")
  await expect(bubble(page, pending)).toBeVisible()
  await expect.poll(async () => (await entries(page)).some(item => item.msg === pending)).toBe(true)
}

test("a second new chat sends its first message while the first new chat is still answering", async ({ page }) => {
  const state = await setup(page, "text", true, "")
  const first = "Explica el concepto de presupuesto anual."
  const second = "Explica el concepto de energía solar."
  const created: string[] = []
  const chats = [state.chat, state.other]
  for (const chat of chats) chat.messages.length = 0
  await page.route("**/*", async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return route.abort()
    if (url.pathname.replace(/^\/api(?=\/|$)/, "") !== "/chats") return route.fallback()
    if (req.method() === "POST") {
      const chat = chats[created.length]
      created.push(req.postDataJSON().idempotencyKey)
      return chat ? route.fulfill({ status: 201, json: { chat } })
        : route.fulfill({ status: 409, json: { error: "unexpected_create" } })
    }
    if (req.method() !== "GET") return route.fallback()
    return route.fulfill({ json: { chats: chats.slice(0, created.length),
      pagination: { page: 1, total: created.length, pages: 1 } } })
  })
  const input = page.locator('[data-testid="chat-composer-surface"]:visible textarea').last()
  const active = () => page.evaluate(() => localStorage.getItem("currentChatId"))
  const start = async (text: string) => {
    await input.fill(text)
    await input.press("Enter")
  }
  try {
    await page.goto("/agentes", { waitUntil: "domcontentloaded" })
    const fresh = page.locator('[data-sidebar-new-agent="true"]:visible').first()
    await expect(fresh).toBeVisible({ timeout: 30_000 })
    await start(first)
    await expect.poll(() => state.calls.length, { timeout: 20_000 }).toBe(1)
    await expect.poll(active).toBe(chatId)
    await fresh.click()
    await expect.poll(active).toBeNull()
    await expect(bubble(page, first)).toHaveCount(0)
    await expect(input).toHaveValue("")
    await start(second)
    // Do not release A to let B proceed. A global home latch strands B
    // under a provisional ID for which no creation was ever requested.
    await expect.poll(async () => state.calls.length === 2 || (await entries(page)).some(row => row.msg === second),
      { timeout: 20_000 }).toBe(true)
    expect(await entries(page)).toEqual([])
    expect(created).toHaveLength(2)
    expect(created[0]).toBeTruthy()
    expect(created[1]).toBeTruthy()
    expect(created[0]).not.toBe(created[1])
    await expect(page.getByText("Seguimiento 2 completado con el contexto anterior.", { exact: true })).toBeVisible()
    expect(state.messages).toEqual([])
    await input.fill("Borrador propio de la segunda conversación")
    state.releaseFirst()
    await expect.poll(() => state.messages.length).toBe(2)
    await expect(input).toHaveValue("Borrador propio de la segunda conversación")
    expect(await active()).toBe(otherId)
    await expect(bubble(page, first)).toHaveCount(0)
    await expect(bubble(page, second)).toHaveCount(1)
    expect(state.calls.map(row => [row.path, row.body.chatId, row.body.prompt, row.body.idempotencyKey])).toEqual([
      ["/ai/generate", chatId, first, created[0]],
      ["/ai/generate", otherId, second, created[1]],
    ])
    expect(await entries(page)).toEqual([])
  } finally {
    state.releaseFirst()
  }
})

for (const mode of ["immediate goal", "delayed CSV classification"] as const) {
  test("agent first turn from home via " + mode, async ({ page }) => {
    const state = await setup(page, "text", false, "")
    state.messages.length = 0
    const csv = mode === "delayed CSV classification"
    const goal = csv
      ? "En el primer barrio las familias esperan la llegada de las cajas por la mañana. En el segundo las esperan por la tarde. En el tercero prefieren el fin de semana. Para el próximo recorrido nos interesa conocer las diferencias entre los tres barrios y tener una idea de los horarios más convenientes durante la semana. Indica dos posibles alternativas en pocas palabras para el equipo de reparto."
      : "/goal Comprueba los cálculos del presupuesto y explica las diferencias"
    const followUp = "Explica el concepto de presupuesto anual."
    const csvBody = Buffer.from("barrio,horario\n1,mañana\n2,tarde\n3,sábado\n")
    const csvFile = { id: "horarios-csv", name: "horarios.csv", originalName: "horarios.csv",
      type: "text/csv", mimeType: "text/csv", size: csvBody.length, url: "/api/files/horarios-csv",
      processingStage: "ready", success: true }
    const classification = Promise.withResolvers<void>()
    const creation = Promise.withResolvers<void>()
    const classifications: string[] = []
    let creates = 0
    let uploads = 0
    await page.route("**/*", async route => {
      const req = route.request()
      const url = new URL(req.url())
      if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return route.abort()
      const path = url.pathname.replace(/^\/api(?=\/|$)/, "")
      if (path === "/files/upload" && req.method() === "POST") {
        uploads++
        return route.fulfill({ status: 202, json: { files: [csvFile] } })
      }
      if (path === "/ai/intent/semantic" && req.method() === "POST") {
        classifications.push(req.postDataJSON().prompt)
        if (csv) await classification.promise
        return route.fulfill({ json: { ok: true, intent: "text", confidence: 1 } })
      }
      if (path === "/chats" && req.method() === "POST") {
        creates++
        if (creates > 1) return route.fulfill({ status: 409, json: { error: "duplicate_creation" } })
        if (!csv) await creation.promise
        return route.fulfill({ status: 201, json: { chat: state.chat } })
      }
      if (path === "/chats" && req.method() === "GET" && !creates) {
        return route.fulfill({ json: { chats: [], pagination: { page: 1, total: 0, pages: 1 } } })
      }
      if (path === "/chats/" + chatId + "/pending-stream" && req.method() === "GET") {
        return route.fulfill({ json: { ok: true, pending: null, documentEdit: null, activeTasks: [] } })
      }
      return route.fallback()
    })
    try {
      await page.goto("/agentes", { waitUntil: "domcontentloaded" })
      const composer = page.locator('[data-testid="chat-composer-surface"]:visible').last()
      const input = composer.locator("textarea")
      // The sidebar and the lazy composer can mount independently. Check
      // both in the same readiness window before interacting with either.
      const attach = page.getByRole("button", { name: "Adjuntar archivos y herramientas", exact: true })
      await Promise.all([
        expect(page.locator('[data-sidebar-new-agent="true"]:visible').first()).toBeVisible({ timeout: 30_000 }),
        expect(input).toBeEditable({ timeout: 30_000 }),
        ...(csv ? [expect(attach).toBeVisible({ timeout: 30_000 })] : []),
      ])
      if (csv) {
        await attach.click()
        await page.locator('input[type="file"][data-accepts-any-format="true"]').setInputFiles({
          name: csvFile.name, mimeType: csvFile.mimeType, buffer: csvBody,
        })
        await page.keyboard.press("Escape")
        await expect.poll(() => uploads).toBe(1)
        await expect(page.getByLabel("horarios.csv, adjunto 1 de 1", { exact: true })).toBeVisible()
      }
      await input.fill(goal)
      await composer.locator("button.composer-send-button").click()
      let nextKey: string | undefined
      if (csv) {
        // The classifier may finish only after React has rendered the
        // provisional chat. It still belongs to this exact first turn.
        await expect(bubble(page, goal)).toBeVisible()
        await expect.poll(() => classifications).toEqual([goal])
        classification.resolve()
      } else {
        // The second request arrives before the first creation receipt.
        // It belongs to the same provisional chat and must stay behind A.
        await expect.poll(() => creates).toBe(1)
        await input.fill(followUp)
        await input.press("Enter")
        await expect.poll(async () => creates > 1 || (await entries(page)).length === 1).toBe(true)
        expect(creates).toBe(1)
        const pending = await entries(page)
        expect(pending).toMatchObject([{ chatId: expect.stringMatching(/^temp-chat-/), msg: followUp, ownerId }])
        nextKey = pending[0].idempotencyKey
        expect(nextKey).toBeTruthy()
        expect(state.calls).toEqual([])
        creation.resolve()
      }
      await expect.poll(() => state.calls.length, { timeout: 15_000 }).toBe(1)
      expect(state.calls[0].path).toBe("/agent/task")
      expect(state.calls[0].body).toMatchObject({ goal, chatId, files: csv ? [csvFile.id] : [] })
      expect(state.calls[0].body.idempotencyKey).toBeTruthy()
      if (!csv) {
        await expect.poll(() => entries(page)).toMatchObject([{ chatId, msg: followUp, idempotencyKey: nextKey }])
        expect(state.calls[0].body.idempotencyKey).not.toBe(nextKey)
      }
      await input.fill("Nota para un envío posterior")
      state.releaseFirst()
      if (!csv) {
        await expect.poll(() => state.calls.length, { timeout: 20_000 }).toBe(2)
        expect(state.calls[1].body).toMatchObject({ chatId, prompt: followUp, idempotencyKey: nextKey })
        expect(state.calls[1].history).toContain("Primer resultado: la reunión trata sobre el presupuesto.")
      }
      await expect.poll(() => state.messages.length).toBe(csv ? 2 : 4)
      await expect.poll(() => entries(page)).toEqual([])
      await expect(input).toHaveValue("Nota para un envío posterior")
      expect(creates).toBe(1)
      expect(uploads).toBe(csv ? 1 : 0)
      expect(state.calls.map(row => row.path)).toEqual(csv ? ["/agent/task"] : ["/agent/task", "/ai/generate"])
    } finally {
      classification.resolve()
      creation.resolve()
      state.releaseFirst()
    }
  })
}

test("a second tab cannot send a queued follow-up before the preceding answer arrives", async ({ page, context }) => {
  const a = await setup(page, "text")
  const sibling = await context.newPage()
  const b = await setup(sibling, "text")
  try {
    await queueBehind(page, a.calls, next)
    const id = (await entries(page))[0].idempotencyKey
    await open(sibling)
    await expect.poll(() => b.calls.length || sibling.getByTestId("peer-queue").count()).toBe(1)
    expect(b.calls).toHaveLength(0)
    await expect(sibling.getByTestId("peer-queue")).toContainText("Otra pestaña gestiona la cola de este chat")
    a.releaseFirst()
    await expect.poll(async () => (await entries(page)).length, { timeout: 20_000 }).toBe(0)
    await expect(sibling.getByTestId("peer-queue")).toHaveCount(0)
    const posted = sends([...a.calls, ...b.calls], next)
    expect(posted).toHaveLength(1)
    expect(posted[0].body.idempotencyKey).toBe(id)
    expect(posted[0].history).toContain("Primer resultado: la reunión trata sobre el presupuesto.")
  } finally {
    a.releaseFirst()
    b.releaseFirst()
    await sibling.close()
  }
})

test("two tabs restoring one entry dispatch once even when the owner loses its acknowledgement", async ({ page, context }) => {
  const a = await setup(page, "text")
  const sibling = await context.newPage()
  const b = await setup(sibling, "text")
  await seed(page)
  const count = () => sends([...a.calls, ...b.calls], next).length
  try {
    await open(page)
    await expect.poll(count).toBe(1)
    await open(sibling)
    await expect.poll(() => b.calls.length || sibling.getByTestId("peer-queue").count()).toBe(1)
    expect(count()).toBe(1)
    expect(a.calls[0].body.idempotencyKey).toBe(key)
    await page.close()
    a.releaseFirst()
    await sibling.reload({ waitUntil: "domcontentloaded" })
    await expect(sibling.getByTestId("queue-unconfirmed")).toBeVisible({ timeout: 20_000 })
    await expect(sibling.getByText("Revisar pendiente", { exact: true })).toBeVisible()
    expect(count()).toBe(1)
    const item = (await entries(sibling))[0]
    expect(item).toMatchObject({ msg: next, idempotencyKey: key })
  } finally {
    a.releaseFirst()
    b.releaseFirst()
    await sibling.close()
  }
})

test("a busy document response after launch reservation pauses immediately and checks only the original receipt", async ({ page }) => {
  const state = await setup(page, "text")
  const prompt = "Resalta en azul la segunda aparición de «Meta de ventas» en la página 2 del PDF con el comentario «Revisión de julio»."
  const item = {
    id: "queued-pdf", ownerId, chatId, msg: prompt, idempotencyKey: "pdf-followup-request",
    createdAt: "2026-10-24T16:01:00.000Z",
    files: [{ id: "pdf-owner", name: "ventas.pdf", originalName: "ventas.pdf", type: "application/pdf",
      mimeType: "application/pdf", size: 2048, processingStage: "ready" }],
  }
  await page.addInitScript(({ queueKey, item }) => {
    if (window !== window.top || !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) return
    if (!localStorage.getItem(queueKey)) localStorage.setItem(queueKey, JSON.stringify([item]))
  }, { queueKey, item })
  const posts: { chatId: string; streamId: string; idempotencyKey: string; fileIds: string[] }[] = []
  const receipts: string[] = []
  let checking = false
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route("**/*", async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return route.abort()
    const path = url.pathname.replace(/^\/api(?=\/|$)/, "")
    if (path === "/ai/document-edit" && req.method() === "POST") {
      posts.push(req.postDataJSON())
      return route.fulfill({ status: 409, json: {
        code: "DOCUMENT_EDIT_BUSY", error: "DOCUMENT_EDIT_BUSY", message: "Hay una edición en curso.", retryable: false,
      } })
    }
    if (path === "/chats/" + chatId + "/pending-stream" && req.method() === "GET") {
      if (posts.length) {
        checking = true
        await pending
      }
      return route.fulfill({ json: { ok: true, pending: null, documentEdit: null, activeTasks: [] } })
    }
    if (path === "/chats/" + chatId + "/document-edit/receipt" && req.method() === "GET") {
      receipts.push(req.headers()["idempotency-key"])
      return route.fulfill({ status: 404, json: { code: "DOCUMENT_EDIT_UNCONFIRMED" } })
    }
    return route.fallback()
  })
  try {
    await open(page)
    await expect.poll(() => checking, { timeout: 20_000 }).toBe(true)
    expect(posts).toHaveLength(1)
    expect(posts[0]).toMatchObject({ chatId, prompt, fileIds: ["pdf-owner"], idempotencyKey: item.idempotencyKey })
    expect(posts[0].streamId).toBeTruthy()
    // A failed reservation lookup may hang. The submitted row must stop
    // offering automatic delivery before the lookup can settle.
    await expect(page.getByTestId("queue-unconfirmed")).toBeVisible()
    const reserved = { id: item.id, chatId, ownerId, idempotencyKey: item.idempotencyKey,
      dispatching: true, paused: true, launch: { kind: "document-edit", chatId, streamId: posts[0].streamId } }
    await expect.poll(() => entries(page)).toMatchObject([reserved])
    expect(receipts).toEqual([])
    release()
    await checkButton(page).click()
    await expect(page.getByText(/Aún no hay una entrega verificable/)).toBeVisible()
    expect(receipts).toEqual([item.idempotencyKey])
    expect(await entries(page)).toMatchObject([reserved])
    expect(posts).toHaveLength(1)
    expect(state.calls).toEqual([])
  } finally {
    release()
    state.releaseFirst()
  }
})

test("a legacy queued Word edit waits for explicit review in its own chat and never launches on restore", async ({ page }) => {
  const state = await setup(page, "text", true)
  const prompt = "Agrega las conclusiones al final del informe Word."
  const file = {
    id: "word-original", name: "Informe-ficticio.docx", url: "/api/files/word-original/content",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  }
  // Published v1 retained the selected document, but recorded neither an
  // in-flight claim nor a receipt before handing it to the edit transport.
  const row = {
    id: "word-legacy", ownerId, chatId, msg: prompt, files: [file], idempotencyKey: "word-original-turn",
    createdAt: "2026-10-24T16:01:00.000Z",
    documentEditTarget: { fileIds: [file.id], followLatest: false, attachmentIds: [file.id] },
  }
  await page.addInitScript(({ queueKey, row }) => {
    if (window !== window.top || !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) return
    if (sessionStorage.getItem("word-queue-seeded")) return
    sessionStorage.setItem("word-queue-seeded", "1")
    localStorage.setItem(queueKey, JSON.stringify([row]))
  }, { queueKey, row })

  const writes: string[] = []
  const peer = "followup-word-peer"
  const originalTitle = state.chat.title
  let viewer = ownerId
  await page.route("**/*", async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return route.abort()
    const path = url.pathname.replace(/^\/api(?=\/|$)/, "")
    if (request.method() === "POST" && /^\/(?:docs|files|agent\/task|ai\/(?:generate|document-edit)|chats)(?:\/|$)/.test(path)) {
      writes.push(path)
      return route.fulfill({ status: 409, json: { error: "unexpected_write" } })
    }
    if (viewer === peer && path === "/auth/me") {
      return route.fulfill({ json: { user: { id: peer, name: "Otra cuenta", email: "peer@example.test", plan: "PRO" } } })
    }
    return route.fallback()
  })

  const review = page.getByRole("button", { name: "Revisar pendiente", exact: true })
  const saved = async () => {
    const rows = await entries(page)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ ...row, paused: true })
    expect(rows[0]).not.toHaveProperty("dispatching")
    expect(rows[0]).not.toHaveProperty("launch")
    expect(writes).toEqual([])
  }
  const ownerView = async () => {
    const composer = await open(page)
    await expect(page.getByText("1 tarea en pausa", { exact: true })).toBeVisible()
    await expect(bubble(page, prompt)).toBeVisible()
    await expect(review).toBeVisible()
    await expect(composer.locator("textarea")).toHaveValue("")
    await saved()
    return composer
  }
  try {
    await ownerView()
    await page.locator('[data-chat-row-id="' + otherId + '"]:visible').first().click()
    await expect(page.getByText("Chat de energía listo.", { exact: true })).toBeVisible()
    await expect(bubble(page, prompt)).toHaveCount(0)
    await expect(review).toHaveCount(0)
    await saved()

    // Even a reused synthetic chat ID under another account must not expose
    // the owner's prompt or consume the original local record.
    viewer = peer
    state.chat.userId = state.other.userId = peer
    state.chat.title = "Conversación de la segunda cuenta"
    await open(page)
    await expect(page.locator('[data-chat-row-id="' + chatId + '"]:visible').first()).toContainText(state.chat.title)
    await expect(bubble(page, prompt)).toHaveCount(0)
    await expect(review).toHaveCount(0)
    await saved()

    viewer = ownerId
    state.chat.userId = state.other.userId = ownerId
    state.chat.title = originalTitle
    const composer = await ownerView()
    await review.click()
    await expect(composer.locator("textarea")).toHaveValue(prompt)
    await expect(review).toHaveCount(0)
    await expect.poll(() => entries(page)).toEqual([])
    expect(writes).toEqual([])
    expect(state.calls).toEqual([])
  } finally {
    state.releaseFirst()
  }
})

test("finishing a turn in one chat cannot remove a different tab's pending message", async ({ page, context }) => {
  const a = await setup(page, "text", true)
  const sibling = await context.newPage()
  const b = await setup(sibling, "text", true, otherId)
  try {
    await queueBehind(page, a.calls, next)
    await queueBehind(sibling, b.calls, nextElsewhere, otherId)
    expect((await entries(page)).map(x => x.msg)).toEqual([next, nextElsewhere])
    a.releaseFirst()
    await expect.poll(() => sends(a.calls, next).length).toBe(1)
    await expect.poll(async () => (await entries(sibling)).map(x => x.msg)).toEqual([nextElsewhere])
    expect(b.calls).toHaveLength(1)
    b.releaseFirst()
    await expect.poll(async () => (await entries(page)).length).toBe(0)
    expect(sends([...a.calls, ...b.calls], next)).toHaveLength(1)
    const peer = sends([...a.calls, ...b.calls], nextElsewhere)
    expect(peer).toHaveLength(1)
    expect(peer[0].body.chatId).toBe(otherId)
  } finally {
    a.releaseFirst()
    b.releaseFirst()
    await sibling.close()
  }
})

const reply = "El contrato se actualizó por única vez en junio."
const checkButton = (page: Page) => page.getByRole("button", { name: "Comprobar entrega", exact: true })
const savedPair = (idempotencyKey: string, suffix: string, content = reply) => {
  const shared = { chatId, metadata: JSON.stringify({ idempotencyKey }), timestamp: "2026-10-24T16:02:01.000Z" }
  return [
    { ...shared, id: "question-" + suffix, role: "USER", content: next },
    { ...shared, id: "answer-" + suffix, role: "ASSISTANT", content },
  ]
}

test("a live queue confirms a lost reply without reloading or sending a second POST", async ({ page }) => {
  const state = await setup(page, "text")
  const posts: { prompt: string; chatId: string; idempotencyKey: string }[] = []
  let published = false
  let reviewReads = 0
  await seed(page)
  await page.route("**/*", async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return route.abort()
    const path = url.pathname.replace(/^\/api(?=\/|$)/, "")
    if (path === "/ai/generate" && req.method() === "POST") {
      posts.push(req.postDataJSON())
      // The service accepted the request, but the response was lost and
      // the completed answer is not visible in history until later.
      return route.abort("connectionreset")
    }
    if (path === "/chats/" + chatId + "/pending-stream" && req.method() === "GET") {
      return route.fulfill({ json: { ok: true, pending: null, documentEdit: null, activeTasks: [] } })
    }
    if (published && path === "/chats/" + chatId && req.method() === "GET") reviewReads++
    return route.fallback()
  })
  try {
    const input = (await open(page)).locator("textarea")
    const review = page.getByTestId("queue-unconfirmed")
    await expect(review).toBeVisible({ timeout: 35_000 })
    expect(posts).toMatchObject([{ chatId, prompt: next, idempotencyKey: key }])
    expect(await entries(page)).toMatchObject([{ chatId, paused: true, dispatching: true, idempotencyKey: key }])
    const draft = "Notas para una pregunta posterior"
    await input.fill(draft)
    state.messages.push(...savedPair(key, "live"))
    published = true
    await review.getByRole("button", { name: "Comprobar entrega", exact: true }).click()
    await expect.poll(() => reviewReads).toBe(1)
    await expect(page.getByText(reply, { exact: true })).toBeVisible()
    await expect(review).toHaveCount(0)
    await expect(bubble(page, next)).toHaveCount(1)
    await expect(input).toHaveValue(draft)
    expect(await entries(page)).toEqual([])
    expect(posts).toHaveLength(1)
    expect(state.calls).toEqual([])
    expect(reviewReads).toBe(1)
  } finally {
    state.releaseFirst()
  }
})

test("two tabs with and without Web Locks confirm only the reviewed turn and reserve new work once", async ({ page, context }, info) => {
  const a = await setup(page, "text", true)
  const sibling = await context.newPage()
  const b = await setup(sibling, "text", true, otherId)
  const posts: string[] = []
  context.on("request", request => {
    const path = new URL(request.url()).pathname
    if (request.method() === "POST" && /\/(?:agent\/task|ai\/generate)$/.test(path)) posts.push(path)
  })
  // Count actual transitions in each document, independently of the server
  // double. Rewriting an already dispatching row is not a second claim.
  type Claim = { chatId: string; idempotencyKey: string }
  const observe = (target: Page, unsupported: boolean) => target.addInitScript(({ queueKey, unsupported }) => {
    if (window !== window.top) return
    if (unsupported) Object.defineProperty(navigator, "locks", { value: undefined })
    const claims: Claim[] = []
    Object.defineProperty(window, "__queueClaims", { value: claims })
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function(name, value) {
      if (this !== localStorage || name !== queueKey) return write.call(this, name, value)
      type Row = Claim & { id: string; tabLease?: string; dispatching?: boolean }
      const before: Row[] = JSON.parse(this.getItem(name) || "[]")
      write.call(this, name, value)
      const after: Row[] = JSON.parse(this.getItem(name) || "[]")
      for (const row of after) {
        if (!row.tabLease || !row.dispatching || before.some(other => other.id === row.id && other.dispatching)) continue
        claims.push({ chatId: row.chatId, idempotencyKey: row.idempotencyKey })
      }
    }
  }, { queueKey, unsupported })
  const reservations = (target: Page) => target.evaluate(() => (window as Window & { __queueClaims?: Claim[] }).__queueClaims!)
  await observe(page, true)
  await observe(sibling, false)
  const old = [
    { id: "queued-lost", ownerId, chatId, msg: next, files: [], idempotencyKey: key,
      createdAt: "2026-10-24T16:01:00.000Z", paused: true, dispatching: true },
    { id: "queued-following", ownerId, chatId, msg: nextElsewhere, files: [], idempotencyKey: "keep-this-paused",
      createdAt: "2026-10-24T16:01:01.000Z" },
  ]
  await page.addInitScript(({ queueKey, old }) => {
    if (window === window.top && !localStorage.getItem(queueKey)) localStorage.setItem(queueKey, JSON.stringify(old))
  }, { queueKey, old })
  try {
    const draft = "Una nota sin enviar para la siguiente pregunta."
    const input = (await open(page)).locator("textarea")
    expect(await page.evaluate(() => typeof navigator.locks)).toBe("undefined")
    await expect(checkButton(page)).toBeVisible()
    await expect(page.getByTestId("queue-local-review")).toHaveCount(0)
    await input.fill(draft)
    const reads: string[] = []
    page.on("request", request => {
      if (new URL(request.url()).pathname.endsWith("/chats/" + chatId)) reads.push(request.method())
    })
    a.messages.push(...savedPair(key, "existing"))
    await checkButton(page).click()
    await expect(page.getByText(reply, { exact: true })).toBeVisible()
    await expect(checkButton(page)).toHaveCount(0)
    await expect(bubble(page, nextElsewhere)).toBeVisible()
    await expect(page.getByTestId("queue-local-review")).toContainText("«Revisar pendiente» para recuperar el texto sin enviarlo")
    await expect(page.getByTestId("peer-queue")).toHaveCount(0)
    await expect(input).toHaveValue(draft)
    expect(await entries(page)).toEqual(old)
    expect(reads).toEqual(["GET"])
    expect(posts).toEqual([])
    // The real lock owner can now commit the reviewed removal. Its own
    // follow-up uses the same text in another chat with a different key.
    await queueBehind(sibling, b.calls, next, otherId)
    expect(await sibling.evaluate(() => typeof navigator.locks.request)).toBe("function")
    await expect(page.getByTestId("queue-local-review")).toHaveCount(0)
    const guidance = page.getByTestId("peer-queue")
    await expect(guidance).toContainText("Revisa el historial antes de reenviar")
    await expect(guidance).toContainText("tu navegador debe poder coordinar pestañas")
    await expect(guidance).not.toContainText("ciérrala")
    await input.press("Enter")
    await expect(page.locator("[data-sonner-toast]").filter({ hasText: "tu navegador debe poder coordinar pestañas" })).toBeVisible()
    await expect(input).toHaveValue(draft)
    const [paused, queued] = await entries(sibling)
    expect(paused).toMatchObject({ ...old[1], paused: true })
    expect(queued).toMatchObject({ chatId: otherId, msg: next })
    expect(queued.idempotencyKey).not.toBe(key)
    expect(await reservations(sibling)).toEqual([])
    b.releaseFirst()
    await expect.poll(() => b.calls.length).toBe(2)
    await expect.poll(() => entries(sibling)).toEqual([paused])
    await expect(input).toHaveValue(draft)
    const fromReviewer = await reservations(page)
    const claims = [...fromReviewer, ...await reservations(sibling)]
    const followups = sends([...a.calls, ...b.calls], next).map(({ body }) =>
      ({ chatId: body.chatId, idempotencyKey: body.idempotencyKey }))
    const measured = { claims, followups, posts: posts.length, reviewPosts: a.calls.length }
    await writeFile(info.outputPath("queue-claims.json"), JSON.stringify(measured, null, 2))
    const expected = [{ chatId: otherId, idempotencyKey: queued.idempotencyKey }]
    expect(measured).toEqual({ claims: expected, followups: expected, posts: 2, reviewPosts: 0 })
    expect(sends([...a.calls, ...b.calls], nextElsewhere)).toEqual([])
    await page.screenshot({ path: info.outputPath("queue-reviewed.png") })
  } finally {
    a.releaseFirst()
    b.releaseFirst()
    await sibling.close()
  }
})

for (const width of [1366, 390]) {
  test("checks the exact saved answer without resending or replacing the new draft at " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 856 })
    const state = await setup(page, "text")
    await seed(page, true)
    const composer = await open(page)
    const draft = "Siguiente mensaje, todavía sin enviar."
    const input = composer.locator("textarea")
    await input.fill(draft)
    const action = checkButton(page)
    await expect(action).toBeVisible()
    const reads: string[] = []
    page.on("request", request => {
      if (new URL(request.url()).pathname.endsWith("/chats/" + chatId)) reads.push(request.method())
    })
    // A newer answer to the same exact prompt is never a receipt.
    state.messages.push(...savedPair("newer-key", "newer", "Este resultado no corresponde."))
    const pending = page.getByText(/Aún no hay una entrega verificable/)
    await action.click()
    await expect(pending).toBeVisible()
    expect(await entries(page)).toHaveLength(1)
    expect(state.calls).toHaveLength(0)
    const candidates = savedPair(key, "expected")
    Object.assign(candidates[1], { agentMetadata: { status: "failed" } })
    state.messages.splice(2, 0, ...candidates)
    await action.click()
    await expect.poll(() => reads.length).toBe(2)
    await expect(action).toBeEnabled()
    expect(await entries(page)).toHaveLength(1)
    expect(state.calls).toHaveLength(0)
    Object.assign(candidates[1], { agentMetadata: { status: "completed" } })
    await action.click()
    await expect(page.getByTestId("queue-unconfirmed")).toHaveCount(0)
    await expect(page.getByText(reply, { exact: true })).toBeVisible()
    await expect(page.getByText("Este resultado no corresponde.", { exact: true })).toHaveCount(0)
    await expect(bubble(page, next)).toHaveCount(1)
    await expect(input).toHaveValue(draft)
    expect(await entries(page)).toHaveLength(0)
    expect(reads).toEqual(["GET", "GET", "GET"])
    expect(state.calls).toHaveLength(0)
  })
}

test("a queued delivery check cannot turn a missing or changed task pointer into a plain chat receipt", async ({ page }) => {
  const state = await setup(page, "text")
  await seed(page, true, { kind: "task", chatId, keyHash: "a".repeat(64), requestHash: "b".repeat(64) })
  await open(page)
  state.messages.push(...savedPair(key, "wrong-transport"))
  await checkButton(page).click()
  await expect(page.getByText(/Aún no hay una entrega verificable/)).toBeVisible()
  expect(await entries(page)).toHaveLength(1)
  expect(state.calls).toHaveLength(0)
})

test("clearing the queue in another document removes its bubble before the first answer completes", async ({ page, context }) => {
  const a = await setup(page, "text")
  const sibling = await context.newPage()
  const b = await setup(sibling, "text")
  try {
    await queueBehind(page, a.calls, next)
    await open(sibling)
    await expect(sibling.getByTestId("peer-queue")).toBeVisible()
    const draft = "Conserva mi borrador independiente"
    await page.locator("textarea:visible").last().fill(draft)
    await sibling.evaluate(key => localStorage.removeItem(key), queueKey)
    await expect(bubble(page, next)).toHaveCount(0)
    a.releaseFirst()
    await expect(page.getByText("Primer resultado: la reunión trata sobre el presupuesto.", { exact: true }).first()).toBeVisible()
    await expect(page.locator("textarea:visible").last()).toHaveValue(draft)
    expect(await entries(page)).toEqual([])
    expect(sends([...a.calls, ...b.calls], next)).toEqual([])
  } finally {
    a.releaseFirst()
    b.releaseFirst()
    await sibling.close()
  }
})

test("rejects oversize text intact and queues a long accepted instruction all the way to its last line", async ({ page }) => {
  const a = await setup(page, "text")
  const input = (await open(page)).locator("textarea")
  const long = "Texto de prueba conservado sin recortes. ".repeat(1800) + "\nTermina en una tabla de tres columnas."
  const over = long + "Este texto no debe salir. ".repeat(1300)
  try {
    await input.fill("Explica el concepto de presupuesto anual.")
    await input.press("Enter")
    await expect.poll(() => a.calls.length, { timeout: 20_000 }).toBe(1)
    await input.fill(over)
    await input.press("Enter")
    await expect(page.getByText(/Acórtalo o adjúntalo como archivo/).first()).toBeVisible()
    expect((await input.inputValue()).length).toBe(over.length)
    expect((await entries(page)).length).toBe(0)
    await input.fill(long)
    await input.press("Enter")
    await expect.poll(async () => (await entries(page))[0]?.msg?.length).toBe(long.length)
    expect((await entries(page))[0].msg === long).toBe(true)
    a.releaseFirst()
    await expect.poll(() => a.calls.length, { timeout: 20_000 }).toBe(2)
    const prompt = String(a.calls[1].body.prompt)
    expect(prompt.length).toBe(long.length)
    expect(prompt === long).toBe(true)
    await expect.poll(async () => (await entries(page)).length).toBe(0)
  } finally {
    a.releaseFirst()
  }
})

test("three failed discovery reads visibly pause a live Word queue and preserve its lease", async ({ page }) => {
  const state = await setup(page, "text")
  state.messages[0].files = [{
    id: "word-history", name: "Presupuesto.docx", url: "/api/files/word-history/content",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  }]
  const edit = "Cambia el título del documento Word por «Presupuesto de julio»."
  const later = "Explica la diferencia entre ahorro e inversión."
  const discovery = Promise.withResolvers<void>()
  const writes: string[] = []
  let reads = 0
  await page.route("**/*", async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return route.abort()
    const path = url.pathname.replace(/^\/api(?=\/|$)/, "")
    if (path === "/chats/" + chatId + "/pending-stream" && req.method() === "GET") {
      reads++
      await discovery.promise
      // Exercise the panel's three discovery attempts, not HTTP retries.
      return route.fulfill({ status: 200, json: { ok: false } })
    }
    if (req.method() === "POST" && /^\/(?:docs|files|agent\/task|ai\/document-edit|chats)(?:\/|$)/.test(path)) {
      writes.push(path)
      return route.fulfill({ status: 409, json: { error: "unexpected_write" } })
    }
    return route.fallback()
  })
  try {
    // Use a real, newly parked edit. Importing an old lease or a legacy
    // Word row would pause it on hydration, hiding the live failure.
    await queueBehind(page, state.calls, edit)
    // A first GET can hit its own deadline while the page is busy. Count
    // that failure in the same three-attempt budget verified below.
    await expect.poll(() => reads).toBeGreaterThanOrEqual(1)
    expect(reads).toBeLessThanOrEqual(3)
    const input = page.locator('[data-testid="chat-composer-surface"]:visible textarea').last()
    await input.fill(later)
    await input.press("Enter")
    await expect(page.getByText("2 tareas en cola", { exact: true })).toBeVisible()
    await expect.poll(() => entries(page)).toMatchObject([
      { ownerId, chatId, msg: edit, tabLease: expect.any(String),
        documentEditTarget: { fileIds: [], attachmentIds: [], followLatest: true } },
      { ownerId, chatId, msg: later, tabLease: expect.any(String) },
    ])
    const [word, following] = await entries(page)
    expect(word.paused).toBeUndefined()
    expect(word.idempotencyKey).toBeTruthy()
    expect(word.idempotencyKey).not.toBe(following.idempotencyKey)
    expect(word).not.toHaveProperty("dispatching")
    expect(word).not.toHaveProperty("launch")

    discovery.resolve()
    await expect.poll(() => reads, { timeout: 15_000 }).toBe(3)
    await expect(page.getByText("2 tareas en pausa", { exact: true })).toBeVisible()
    await expect.poll(() => entries(page)).toEqual([{ ...word, paused: true }, following])
    await expect(checkButton(page)).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Editar última", exact: true })).toHaveCount(0)
    state.releaseFirst()
    await expect(page.getByText("Primer resultado: la reunión trata sobre el presupuesto.", { exact: true }).first()).toBeVisible()
    await input.fill("Mi borrador")
    await page.getByRole("button", { name: "Revisar pendiente", exact: true }).click()
    await expect(input).toHaveValue(edit + "\n\nMi borrador")
    await expect(page.getByText("1 tarea en pausa", { exact: true })).toBeVisible()
    await expect.poll(() => entries(page)).toEqual([{ ...following, paused: true }])
    expect(reads).toBe(3)
    expect(writes).toEqual([])
    expect(state.calls.map(call => call.path)).toEqual(["/ai/generate"])
  } finally {
    discovery.resolve()
    state.releaseFirst()
  }
})
