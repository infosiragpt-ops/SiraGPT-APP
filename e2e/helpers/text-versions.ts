import { fork } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { resolve } from "node:path"
import { expect, type Page, type TestInfo } from "@playwright/test"
import { fixture } from "./workspace-app"

const fileId = "file-fixture"
const path = "/api/files/" + fileId + "/"
export const original = "# Informe\r\n\r\nNorte y sur.\r\n"
export const initial = original.replace(/\r/g, "")
export const changed = "# Informe\n\nNorte y sur.\n\n**Añadido** en agosto.  \n"
export const submitted = changed.replace(/\n/g, "\r\n")
export const postgresMode = process.env.SIRA_QA_TEXT === "1"

type Write = { requestId: string; expectedVersion: number; content: string }
type Action = { method: string; url: string; body?: Write | Omit<Write, "content">; actor?: "peer" | "owner" } | { inspect: true }
type Reply = { status: number; body: unknown }
type Store = { call: (request: Action) => Promise<Reply>; close: () => Promise<void> }

function mock(name: string): Store {
  const versions: { requestId: string; version: number; id: string; content: string; filename: string; createdAt: string }[] = []
  const meta = ({ id, version, filename, createdAt }: typeof versions[number]) => ({ id, version, filename, createdAt })
  return {
    async call(action) {
      if ("inspect" in action) {
        return { status: 200, body: { versions: versions.map(({ version, content }) => ({ version, content })) } }
      }
      const { url, actor, body } = action
      const missing = { status: 404, body: {} }
      if (!url.startsWith(path) || actor === "peer") return missing
      const suffix = url.slice(path.length)
      if (suffix === "edit" && body && "content" in body) {
        const { expectedVersion, requestId, content } = body
        if (expectedVersion !== versions.length) return { status: 409, body: { error: "version_conflict", latestVersion: versions.length } }
        const row = {
          id: "text-" + createHash("sha256").update(requestId).digest("hex"),
          filename: name, version: versions.length + 1, createdAt: new Date().toISOString(), content, requestId,
        }
        versions.push(row)
        return { status: 201, body: { fileId, requestId, version: meta(row) } }
      }
      if (suffix.startsWith("text-versions")) {
        const requestId = new URL(url, "http://localhost").searchParams.get("requestId")
        const found = versions.find(v => v.requestId === requestId)
        return { status: 200, body: {
          fileId, latestVersion: versions.length, versions: versions.map(meta).reverse(), truncated: false,
          ...(requestId && { requestId, receipt: found ? meta(found) : null }),
        } }
      }
      const row = versions.find(v => suffix === "versions/" + v.id + "/content")
      return row ? { status: 200, body: { fileId, version: { ...meta(row), content: row.content } } } : missing
    },
    async close() {},
  }
}

/** Bridge the isolated browser to the actual Express file routes via
 * Supertest. Only the custom text-ui group can start temporary PostgreSQL. */
export async function database(info: TestInfo, profile: "text" | "restore" = "text"): Promise<Store> {
  if (!postgresMode || !process.env.SIRA_QA_OUTPUT || process.env.NODE_ENV !== "test") throw Error("Use check.cjs text-ui")
  const child = fork(resolve("scripts/workspace-qa/file-text-browser.cjs"), [profile], {
    execArgv: ["--require", resolve("scripts/workspace-qa/loopback.cjs")],
    env: {
      NODE_ENV: "test", PATH: process.env.PATH, LANG: "C.UTF-8", HOME: info.outputPath("private-home"),
      TMPDIR: process.env.TMPDIR, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH,
      SIRA_QA_PRISMA_DIR: process.env.SIRA_QA_PRISMA_DIR, SIRA_QA_OUTPUT: process.env.SIRA_QA_OUTPUT,
    },
  })
  const finished = once(child, "exit")
  const close = async () => {
    if (child.connected) child.send({ stop: true })
    const deadline = setTimeout(() => child.kill("SIGTERM"), 10_000)
    try { expect(await finished).toEqual([0, null]) }
    finally { clearTimeout(deadline) }
  }
  let id = 0
  function listen(seq?: number, action?: Action) {
    return new Promise<Reply>((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer)
        child.off("message", onMessage)
        child.off("exit", fail)
      }
      const fail = () => { finish(); reject(Error("No local text history reply")) }
      function onMessage(msg: Reply & { id?: number; ready?: boolean }) {
        if (msg.id !== seq) return
        finish()
        if (seq === undefined && msg.ready !== true) reject(Error("Local cluster not ready"))
        else resolve(msg)
      }
      const timer = setTimeout(fail, 30_000)
      child.on("message", onMessage)
      child.once("exit", fail)
      if (action) child.send({ id: seq, ...action })
    })
  }
  try { await listen() } catch (e) { await close(); throw e }
  return { call: action => listen(++id, action), close }
}

export async function editorCase(page: Page, info: TestInfo, width: number, run: (ctx: EditorContext) => Promise<void>,
  options: { name?: string; loseAck?: boolean; spoofRead?: boolean } = {}) {
  const { name = "Informe.md" } = options
  await page.setViewportSize({ width, height: width > 500 ? 910 : 844 })
  const state = await fixture(page, "PRO", "owner")
  const db = postgresMode ? await database(info) : mock(name)
  const calls: { method: string; url: string; status: number; body?: Write }[] = []
  let drop = options.loseAck
  let spoof = options.spoofRead
  const pattern = /\/api\/files\/file-fixture\/(?:text-versions(?:\?.+)?|edit|original|versions\/[\w-]+\/content)$/
  const routes: Promise<void>[] = []
  await page.route(pattern, route => {
    const promise = (async () => {
      const req = route.request()
      const { hostname, pathname, search } = new URL(req.url())
      if (!["127.0.0.1", "localhost"].includes(hostname)) return route.abort()
      const url = pathname + search
      const method = req.method()
      if (url === path + "original") {
        calls.push({ method, url, status: 200 })
        return route.fulfill({ contentType: "text/plain", body: Buffer.from(original) })
      }
      const body = method === "POST" ? req.postDataJSON() as Write : undefined
      const reply = await db.call({ method, url, body })
      calls.push({ method, url, status: reply.status, body })
      if (body && drop && reply.status === 201) {
        drop = false
        return route.abort("connectionreset")
      }
      if (spoof && url.endsWith("/content") && reply.status === 200) {
        spoof = false
        const copy = structuredClone(reply.body) as { version: { content: string } }
        copy.version.content = "Otra versión"
        return route.fulfill({ status: 200, json: copy })
      }
      await route.fulfill({ status: reply.status, json: reply.body })
    })()
    routes.push(promise)
    return promise
  })
  try {
    await state.editor.fill("La consulta sigue aquí")
    await state.editor.blur()
    await page.getByRole("button", { name: "Adjuntar archivos y herramientas", exact: true }).first().click()
    await page.locator('input[data-accepts-any-format="true"]').first().setInputFiles({
      name, mimeType: name.endsWith(".txt") ? "text/plain" : "text/markdown", buffer: Buffer.from(original),
    })
    await page.keyboard.press("Escape")
    const open = async () => {
      const opener = page.getByTestId("composer-document-row").getByRole("button", { name: "Abrir " + name, exact: true })
      await expect(opener).toBeEnabled({ timeout: 20000 })
      await opener.click()
      const edit = page.getByTestId("preview-edit-copy").filter({ visible: true })
      const menu = page.getByRole("button", { name: "Más opciones del documento", exact: true })
      await expect(edit.or(menu).first()).toBeVisible({ timeout: 15000 })
      if (!(await edit.count())) await menu.click()
      await edit.first().click()
      await expect(page.getByTestId("studio-revision")).toHaveValue(initial, { timeout: 25_000 })
    }
    await open()
    const studio = page.getByTestId("document-studio")
    const input = studio.getByTestId("studio-revision")
    const dialog = page.getByTestId("text-versions")
    const history = async () => {
      await studio.getByTestId("studio-versions").click()
      await expect(dialog).toBeVisible()
      await expect(dialog.getByText("Texto guardado", { exact: true })).toBeVisible()
      await expect(dialog).toBeInViewport({ ratio: 0.98 })
      expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    }
    const posts = () => calls.filter(c => c.method === "POST")
    const rows = async () => (await db.call({ inspect: true })).body
    const competing = async () => {
      const body = { expectedVersion: 0, requestId: "7c43dd04-21c5-45d2-a62b-7ce23df376ef", content: "Edición paralela" }
      const reply = await db.call({ url: path + "edit", method: "POST", body })
      expect(reply.status).toEqual(201)
    }
    const denied = async () => {
      const url = calls.find(c => c.url.endsWith("/content"))!.url
      for (const address of [url, path + "text-versions"]) {
        expect((await db.call({ url: address, method: "GET", actor: "peer" })).status).toBe(404)
      }
    }
    await run({ input, studio, dialog, open, history, calls, posts, rows, competing, denied })
    expect(state.errors).toEqual([])
  } finally {
    await page.unroute(pattern)
    await Promise.allSettled(routes)
    await db.close()
  }
}

type Call = { method: string; url: string; status: number; body?: Write }
type EditorContext = {
  input: ReturnType<Page["locator"]>
  studio: ReturnType<Page["locator"]>
  dialog: ReturnType<Page["locator"]>
  open: () => Promise<void>
  history: () => Promise<void>
  calls: Call[]
  posts: () => Call[]
  rows: () => Promise<unknown>
  competing: () => Promise<void>
  denied: () => Promise<void>
}
