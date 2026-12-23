import { expect, test, type Page } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"

// Real Next /apps UI and its fetch/SSE code. All identities, project receipts,
// effects and event streams below are synthetic and local to this browser test.
const alpha = { id: "app-alpha", name: "Alfa privada", status: "ready", previewUrl: null }
const planId = "plan-alpha"
const buildId = "build-alpha"
const runsPath = "/projects/" + alpha.id + "/runs"
const cancelPath = "/runs/" + planId + "/cancel-family"
const permissionPath = "/runs/" + buildId + "/tool-permission"
const otherToken = "workspace-apps-fixture-b"
const scenarioText = "Diseña una bitácora para datos de ejemplo"
type Scenario = "recover" | "reject" | "unmatched" | "switch" | "conflict"
type Run = {
  id: string; projectId: string; mode: "plan" | "build"; status: string
  autoExecute?: boolean; clientRequestId?: string; planRunId?: string; prompt?: string
}
type EventData = [type: string, data: Record<string, unknown>]

async function openBuilder(page: Page, scenario: Scenario) {
  const { errors } = await fixture(page)
  const posts: { path: string; body: Record<string, unknown> }[] = []
  const effects: string[] = []
  const recoveries: string[] = []
  const streams: { id: string; after: number; last: string | undefined }[] = []
  const foreign: string[] = []
  const unknown: string[] = []
  const release = Promise.withResolvers<void>()
  let delayedReadDone = false
  let recovery: "plan" | "build" | "stop" | null = null
  let ticket: string | undefined
  let prompt: string | undefined
  let cut = true
  let reviewed = false
  let resolved = false
  let plan: Run | undefined
  let build: Run | undefined = scenario === "conflict" ? {
    id: buildId, projectId: alpha.id, mode: "build", status: "waiting_approval", planRunId: planId,
  } : undefined

  const eventsFor = (row: Run): EventData[] => {
    if (row.mode === "plan") return [
      ["run_status", { status: "running" }],
      ["plan_proposed", { architecture: "Arquitectura de Alfa", tasks: ["Revisar el esquema"] }],
      ["run_status", { status: row.status }],
    ]
    const events: EventData[] = []
    if (scenario === "conflict") {
      const permission = {
        permissionId: "legacy-1", toolName: "write_file", humanDescription: "NO_MOSTRAR_TEXTO",
        argsPreview: { content: "NO_MOSTRAR_CONTENIDO", token: "NO_MOSTRAR_CABECERA" },
      }
      events.push(
        ["tool_permission_required", permission],
        ["run_status", { status: "waiting_approval" }],
        ["tool_permission_resolved", { permissionId: "legacy-1", decision: "deny" }],
        ["tool_permission_resolved", { permissionId: "legacy-1", decision: "allow" }],
      )
      if (reviewed) events.push(["tool_permission_required", {
        permissionId: "fresh-2", toolName: "write_file", argsPreview: { path: "src/registro.ts" },
      }])
      if (resolved) events.push(["tool_permission_resolved", { permissionId: "fresh-2", decision: "deny" }])
      else return events
    }
    events.push(["run_status", { status: "running" }], ["narrative_delta", { text: "Construcción Alfa en curso" }])
    if (row.status === "cancelled") events.push(["run_status", { status: row.status }])
    return events
  }

  await page.route(/\/api\/(?:auth\/me|codex\/)/, async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (!["127.0.0.1", "localhost"].includes(url.hostname)) return route.abort()
    const isSecond = req.headers().authorization === "Bearer " + otherToken
    const json = (data: unknown, status = 200) => route.fulfill({ status, json: data })
    if (url.pathname === "/api/auth/me") {
      if (!isSecond) return route.fallback()
      return json({ user: { id: "account-b", name: "Berta QA", email: "berta@example.test", plan: "PRO" } })
    }
    const path = url.pathname.slice("/api/codex".length)
    const method = req.method()
    if (method === "GET" && path === "/access") {
      return json({ ok: true, enabled: true, canRun: true, planReceipts: true, toolPermissionReview: true })
    }
    if (method === "GET" && path === "/projects") return json({ projects: isSecond ? [] : [alpha] })
    if (isSecond) {
      foreign.push(method + " " + path)
      return json({ error: "no_project" }, 404)
    }
    if (method === "POST") {
      const body = req.postData() ? req.postDataJSON() : {}
      posts.push({ path, body })
      if (path === runsPath && body.mode === "plan") {
        if (scenario === "reject") {
          await release.promise
          return json({ error: "validation_failed" }, 422)
        }
        ticket = body.clientRequestId
        prompt = body.prompt
        if (scenario !== "unmatched") {
          plan = { id: planId, projectId: alpha.id, mode: "plan", status: "waiting_approval",
            autoExecute: body.autoExecute, clientRequestId: ticket, prompt }
          effects.push("plan")
        }
        recovery = "plan"
        // The provider has already recorded its result. Only its ACK is lost.
        return route.abort("connectionreset")
      }
      if (path === runsPath && body.mode === "build" && plan && body.planRunId === plan.id) {
        plan.status = "done"
        build = { id: buildId, mode: "build", status: "running", projectId: alpha.id, planRunId: plan.id }
        effects.push("build")
        recovery = "build"
        return route.abort("connectionreset")
      }
      if (path === cancelPath && build) {
        build.status = "cancelled"
        effects.push("stop")
        recovery = "stop"
        return route.abort("connectionreset")
      }
      if (path === permissionPath + "/review" && build && body.permissionId === "legacy-1") {
        reviewed = true
        effects.push("review")
        return json({ run: build })
      }
      if (path === permissionPath && build && reviewed && body.permissionId === "fresh-2" && body.decision === "deny") {
        resolved = true
        build.status = "running"
        effects.push("deny")
        return route.abort("connectionreset")
      }
    }
    if (method === "GET") {
      if (path === "/projects/" + alpha.id) return json({ project: alpha })
      if (path === "/projects/" + alpha.id + "/files") return json({ files: ["registro.js"] })
      if (path === "/projects/" + alpha.id + "/file") return json({ content: "Código privado de Alfa" })
      if (path === runsPath + "/" + buildId && build) {
        recoveries.push("decision")
        return json({ run: build })
      }
      if (path === runsPath) {
        const rows = [build, plan].filter((row): row is Run => Boolean(row))
        const pending = recovery
        recovery = null
        if (pending) recoveries.push(pending)
        if (pending === "plan") {
          // Neither another plan with the same prompt nor the right ticket
          // bound to a different project is a valid acknowledgement.
          rows.unshift(
            { id: "wrong-ticket", projectId: alpha.id, mode: "plan", status: "running",
              prompt, clientRequestId: "fea041d1-6a63-4677-851a-dc8d08c22320" },
            { id: "wrong-project", projectId: "other", mode: "plan", status: "running", clientRequestId: ticket, prompt },
          )
          if (scenario === "switch") {
            await release.promise
            try { return await json({ runs: rows }) } finally { delayedReadDone = true }
          }
        }
        if (pending === "build" && build) rows.unshift({ ...build, id: "unrelated-build", planRunId: "other" })
        return json({ runs: rows })
      }
      const stream = path.match(/^\/runs\/([^/]+)\/stream$/)
      if (stream) {
        const id = stream[1]
        const row = [plan, build].find(item => item?.id === id)
        const after = Number(url.searchParams.get("afterSeq"))
        streams.push({ id, after, last: req.headers()["last-event-id"] })
        if (!row) return json({ error: "unknown_run" }, 404)
        const frames = eventsFor(row).map(([type, data], index) =>
          "data: " + JSON.stringify({ runId: id, seq: index + 1, type, data }) + "\n\n")
        const interrupt = scenario === "recover" && row.mode === "plan" && cut
        if (interrupt) cut = false
        return route.fulfill({
          contentType: "text/event-stream",
          body: frames.slice(after, interrupt ? 1 : undefined).join("") || ": idle\n\n",
        })
      }
    }
    if (method === "GET") return route.fallback()
    unknown.push(method + " " + path)
    return json({ error: "unexpected_mutation" }, 400)
  })

  await page.goto("/apps", { waitUntil: "domcontentloaded" })
  const shell = page.locator("[data-apps-shell]")
  const project = shell.getByRole("combobox")
  const editor = shell.locator("textarea[data-codex-composer]")
  const button = (name: string) => shell.getByRole("button", { name, exact: true })
  const startPlan = async () => {
    await button("Plan").click()
    await editor.fill(scenarioText)
    await button("Enviar").click()
  }
  const clean = () => {
    expect(errors).toEqual([])
    expect(unknown).toEqual([])
    expect(foreign).toEqual([])
  }
  await expect(project).toHaveValue(alpha.id)
  return { shell, editor, project, button, startPlan, clean, posts, recoveries, effects, streams,
    release: release.resolve, delayedReadDone: () => delayedReadDone }
}

test("Plan, explicit build, and Stop each survive a lost receipt without repeating their POST", async ({ page }) => {
  const h = await openBuilder(page, "recover")
  await h.startPlan()
  await expect(h.shell.getByText("Arquitectura de Alfa", { exact: true })).toBeVisible()
  await expect(h.button("Aprobar y construir")).toBeEnabled()
  expect(h.streams.slice(0, 2)).toMatchObject([{ id: planId, after: 0 }, { id: planId, after: 1, last: "1" }])
  expect(h.posts).toHaveLength(1)
  expect(h.posts[0].body).toMatchObject({
    mode: "plan", autoExecute: false, prompt: expect.stringContaining(scenarioText),
    clientRequestId: expect.stringMatching(/^[a-f0-9-]{36}$/i),
  })
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect(h.button("Aprobar y construir")).toBeEnabled()
  expect(h.effects).toEqual(["plan"])
  await h.button("Aprobar y construir").click()
  await expect(h.shell.getByText("Construcción Alfa en curso")).toBeVisible()
  expect(h.posts[1].body).toMatchObject({ mode: "build", planRunId: planId })
  await h.button("Detener").click()
  await expect(h.button("Detener")).toHaveCount(0)
  await expect(h.shell.getByText("cancelled", { exact: true })).toBeVisible()
  expect(h.posts.map(call => call.path)).toEqual([runsPath, runsPath, cancelPath])
  expect(h.effects).toEqual(["plan", "build", "stop"])
  expect(h.recoveries).toEqual(h.effects)
  expect(h.streams.every(row => row.id === planId || row.id === buildId)).toBe(true)
  h.clean()
})

test("a large combined request stays editable and one valid UTF-8 file reaches the plan intact", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const h = await openBuilder(page, "recover")
  const upload = h.shell.locator('input[type="file"][accept*=".tsx"]').last()
  const file = (name: string, text: string) => ({ name, mimeType: "text/plain", buffer: Buffer.from(text) })
  const note = "const ciudad = 'Piura'\nconst capítulo = 'Año 2027 🌊'"
  await upload.setInputFiles(file("ejemplo.ts", note))
  await expect(h.button("Quitar ejemplo.ts")).toBeVisible()
  await upload.setInputFiles([file("nuevo.txt", "Este texto no debe salir"), file("grande.txt", "A".repeat(21_000))])
  await expect(page.getByText(/La selección supera el límite/).first()).toBeVisible()
  await expect(h.button("Quitar nuevo.txt")).toHaveCount(0)
  await h.button("Plan").click()
  const original = "Notas del proyecto. ".repeat(930) + "Esta instrucción es la última."
  await h.editor.fill(original)
  await h.button("Enviar").click()
  await expect(page.getByText(/Reduce el pedido y sus adjuntos/).first()).toBeVisible()
  expect((await h.editor.inputValue()) === original).toBe(true)
  await expect(h.button("Quitar ejemplo.ts")).toBeVisible()
  expect(h.posts).toEqual([])
  await page.screenshot({ path: info.outputPath("apps-rejected-input.png") })
  await h.editor.fill(scenarioText)
  await h.button("Enviar").click()
  await expect(h.button("Aprobar y construir")).toBeEnabled()
  expect(h.posts).toHaveLength(1)
  expect(h.posts[0].body.prompt).toContain(note)
  expect(String(h.posts[0].body.prompt).split("SOLICITUD DEL USUARIO:").at(-1)).toEqual("\n" + scenarioText)
  expect(h.posts[0].body.prompt).not.toContain("Este texto no debe salir")
  await expect(h.button("Quitar ejemplo.ts")).toHaveCount(0)
  h.clean()
})

test("a rejected plan preserves the next draft and restores only on explicit request", async ({ page }, info) => {
  const h = await openBuilder(page, "reject")
  await h.startPlan()
  try {
    await expect.poll(() => h.posts.length).toBe(1)
    await h.editor.fill("Otra instrucción independiente")
  } finally {
    h.release()
  }
  const recover = h.button("Recuperar borrador")
  const swap = h.button("Intercambiar borradores")
  await expect(swap).toBeEnabled()
  await expect(recover).toHaveCount(0)
  await expect(h.editor).toHaveValue("Otra instrucción independiente")
  await page.screenshot({ path: info.outputPath("apps-independent-draft.png") })
  await swap.click()
  await expect(h.editor).toHaveValue(scenarioText)
  await swap.click()
  await expect(h.editor).toHaveValue("Otra instrucción independiente")
  await h.editor.fill("")
  await recover.click()
  await expect(h.editor).toHaveValue(scenarioText)
  await expect(recover).toHaveCount(0)
  expect(h.effects).toEqual([])
  expect(h.recoveries).toEqual([])
  expect(h.posts).toHaveLength(1)
  h.clean()
})

test("a lost response without a matching ticket never repeats the POST or adopts another plan", async ({ page }) => {
  const h = await openBuilder(page, "unmatched")
  await h.startPlan()
  await expect(page.getByText(/No se confirmó el envío/)).toBeVisible()
  await expect(h.editor).toHaveValue("")
  await expect(h.shell.getByText(/Envío sin confirmar/)).toBeVisible()
  await h.button("Recuperar borrador").click()
  await expect(h.editor).toHaveValue(scenarioText)
  await expect(h.shell.getByTestId("codex-run-timeline")).toHaveCount(0)
  await expect(h.button("Detener")).toHaveCount(0)
  expect(h.posts).toHaveLength(1)
  expect(h.effects).toEqual([])
  expect(h.recoveries).toEqual(["plan"])
  expect(h.streams).toEqual([])
  h.clean()
})

test("changing account in another tab discards the old read and restores only the returning owner", async ({ page, context }) => {
  const h = await openBuilder(page, "switch")
  const peer = await context.newPage()
  try {
    await peer.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<p>Cuenta de prueba</p>" }))
    await peer.goto("/switch-apps-owner")
    await h.button("Archivos").click()
    await expect(h.shell.getByText("Código privado de Alfa")).toBeVisible()
    await h.startPlan()
    await expect.poll(() => h.recoveries).toEqual(["plan"])
    await h.editor.fill("Borrador privado de Alfa")
    await peer.evaluate(value => localStorage.setItem("auth-token", value), otherToken)
    await expect(h.project).toHaveValue("")
    await expect(h.editor).toHaveValue("")
    await expect(h.project.getByRole("option", { name: alpha.name })).toHaveCount(0)
    await h.button("Archivos").click()
    await expect(h.shell.getByText("Código privado de Alfa")).toHaveCount(0)
    await expect(h.shell.getByText("registro.js")).toHaveCount(0)
    h.release()
    await expect.poll(h.delayedReadDone).toBe(true)
    await expect(h.shell.getByTestId("codex-run-timeline")).toHaveCount(0)
    expect(h.streams).toEqual([])
    await peer.evaluate(() => localStorage.setItem("auth-token", "workspace-fixture"))
    await expect(h.project).toHaveValue(alpha.id)
    await expect(h.button("Aprobar y construir")).toBeEnabled()
    expect(h.posts).toHaveLength(1)
    expect(h.effects).toEqual(["plan"])
    expect(h.streams.every(row => row.id === planId)).toBe(true)
    h.clean()
  } finally {
    h.release()
    await peer.close()
  }
})

test("a conflicting tool receipt requires a fresh prompt and a separate decision", async ({ page }) => {
  const h = await openBuilder(page, "conflict")
  await expect(h.shell.getByText(/decisiones incompatibles/)).toBeVisible()
  await expect(h.button("Permitir una vez")).toHaveCount(0)
  await expect(h.shell.getByText(/NO_MOSTRAR/)).toHaveCount(0)
  await h.button("Solicitar autorización de nuevo").click()
  await expect(h.shell.getByText("src/registro.ts", { exact: true })).toBeVisible()
  expect(h.posts).toEqual([{ path: permissionPath + "/review", body: { permissionId: "legacy-1" } }])
  await h.button("Denegar").click()
  await expect(h.shell.getByText("Construcción Alfa en curso")).toBeVisible()
  await expect(h.shell.getByText("Denegada", { exact: true })).toBeVisible()
  expect(h.posts[1]).toEqual({ path: permissionPath, body: { permissionId: "fresh-2", decision: "deny" } })
  expect(h.posts).toHaveLength(2)
  expect(h.effects).toEqual(["review", "deny"])
  expect(h.recoveries).toEqual(["decision"])
  h.clean()
})
