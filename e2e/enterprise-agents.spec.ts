import { test, expect, type Page } from "@playwright/test"
import { fork, type ChildProcess } from "node:child_process"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { resolve, join } from "node:path"
import JSZip from "jszip"
import { fixture } from "./helpers/workspace-app"

type Report = { port?: number; step?: boolean; first?: boolean; recorded?: number; stopped?: boolean; plan?: boolean; canWrite?: boolean }
let child: ChildProcess
let home: string
let origin: string
const events: Report[] = []
const file = "informe/datos.txt"

test.beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "sira-apps-qa-"))
  child = fork(resolve("backend/tests/helpers/enterprise-browser.cjs"), [], {
    env: { NODE_ENV: "production", LANG: "C.UTF-8", PATH: process.env.PATH, HOME: home, TMPDIR: home, NEXT_TELEMETRY_DISABLED: "1" },
    execArgv: ["--require", resolve("scripts/workspace-qa/loopback.cjs")],
  })
  child.on("message", (report: Report) => {
    if (report.port) origin = "http://127.0.0.1:" + report.port
    else events.push(report)
  })
  await expect.poll(() => origin, { timeout: 30_000 }).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
})

test.afterAll(async () => {
  if (child?.connected) child.disconnect()
  if (child) await expect.poll(() => child.exitCode, { timeout: 8000 }).toBe(0).catch(() => child.kill())
  if (home) await rm(home, { recursive: true, force: true })
})

async function open(page: Page, width = 1440) {
  events.length = 0
  await page.setViewportSize({ width, height: width > 500 ? 940 : 820 })
  const { errors } = await fixture(page)
  const posts: Record<string, unknown>[] = []
  const lists: Record<string, unknown>[] = []
  await page.route(/\/api\/agents\/(?:run|files)$/, async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin || request.method() !== "POST") return route.abort()
    const body = request.postDataJSON()
    if (url.pathname.endsWith("/run")) posts.push(body)
    else if (body.action === "list") lists.push(body)
    await route.continue()
  })
  await page.goto(origin + "/apps", { waitUntil: "domcontentloaded" })
  const tab = page.getByRole("button", { name: "Agents SDK", exact: true })
  await tab.click()
  const editor = page.getByRole("textbox", { name: "Instrucción para el especialista" })
  await expect(editor).toBeVisible()
  const shell = page.locator("[data-apps-shell]")
  await expect.poll(() => shell.evaluate(el => Math.abs(el.getBoundingClientRect().height - innerHeight))).toBeLessThan(2)
  if (width < 700) {
    const contrast = await page.getByLabel("Elige un especialista").evaluate(select => {
      function luminance(rgb: string) {
        const channels = (rgb.match(/\d+/g) || []).slice(0, 3).map(value => {
          const c = Number(value) / 255
          return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
        })
        return .2126 * channels[0] + .7152 * channels[1] + .0722 * channels[2]
      }
      const style = getComputedStyle(select)
      return (luminance(style.color) + .05) / (luminance(style.backgroundColor) + .05)
    })
    expect(contrast).toBeGreaterThanOrEqual(4.5)
  }
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  async function ask(prompt: string) {
    await editor.fill(prompt)
    await button("Iniciar").click()
  }
  const records = () => events.filter(x => x.recorded)
  async function download() {
    const [saved] = await Promise.all([page.waitForEvent("download"), button("Descargar ZIP").click()])
    expect(saved.suggestedFilename()).toMatch(/^sira-proyecto-[\da-f]{10}\.zip$/)
    const zip = await JSZip.loadAsync(await readFile(await saved.path()), { checkCRC32: true })
    expect(Object.keys(zip.files)).toEqual([file])
    return zip.file(file)!.async("string")
  }
  return { errors, posts, lists, tab, editor, button, ask, records, download }
}

test("desktop specialist builds, edits and exports the selected revision through Next and Express", async ({ page }, info) => {
  const h = await open(page)
  await page.screenshot({ path: info.outputPath("specialists.png") })
  await h.button("Pedidos y entregas").click()
  await expect(h.editor).toHaveValue(/clientes ficticios/)
  expect(h.posts).toHaveLength(0)
  await h.button("Construir").click()
  await h.editor.fill("Proyecto")
  await h.editor.evaluate(el => {
    const form = (el as HTMLTextAreaElement).form!
    form.requestSubmit()
    form.requestSubmit()
  })
  await expect(page.getByText("Respuesta completa", { exact: true })).toBeVisible()
  await expect(page.getByText("Guardar archivo", { exact: true })).toBeVisible()
  await expect(page.getByText("Paso 2", { exact: true })).toBeVisible()
  await expect(page.getByText("Documento listo para revisar.", { exact: true })).toBeVisible()
  expect(h.posts).toHaveLength(1)
  expect(h.posts[0]).toEqual({ agent: "enterprise-builder", prompt: "Proyecto", mode: "build" })
  expect(h.records()).toHaveLength(2)
  await page.locator("summary").filter({ hasText: "1 archivo" }).click()
  await expect(page.getByText(file)).toBeVisible()
  await expect(page.locator("summary").filter({ hasText: "1 archivo" })).toContainText(Buffer.byteLength("Marzo · Nimbo 🌊") + " B")
  await page.screenshot({ path: info.outputPath("specialists-result.png") })
  expect(await h.download()).toBe("Marzo · Nimbo 🌊")
  await h.ask("Edición")
  await expect(page.getByText("Texto corregido", { exact: true })).toBeVisible()
  await expect(page.getByText("Paso 3", { exact: true })).toBeVisible()
  await expect(page.getByText("Editar texto", { exact: true })).toBeVisible()
  expect(h.posts[1].expected_revision).toMatch(/^[a-f0-9]{64}$/)
  expect(await h.download()).toBe("Abril $& · Nimbo 🌊")
  expect(h.records()).toHaveLength(5)
  await h.ask("Sin cambios")
  await expect(page.getByText("Sin cambios en los archivos")).toBeVisible()
  expect(h.records()).toHaveLength(6)
  await h.button("Nuevo proyecto").click()
  await page.getByRole("alertdialog").getByRole("button", { name: "Empezar de cero" }).click()
  await expect(h.button("Descargar ZIP")).toHaveCount(0)
  await expect(page.getByText("Sin archivos nuevos")).toHaveCount(0)
  expect(h.errors).toEqual([])
})

test("mobile stop interrupts the real stream, restores the index after reload and never relaunches a step", async ({ page }, info) => {
  const h = await open(page, 390)
  await page.screenshot({ path: info.outputPath("specialists-mobile.png") })
  await h.ask("Pausa")
  await expect(page.getByText("Archivo guardado, revisando")).toBeVisible()
  await h.button("Detener").click()
  await expect(page.getByText("Ejecución detenida")).toBeVisible()
  await expect.poll(() => events.filter(e => e.stopped).length).toBe(1)
  await expect(h.button("Descargar ZIP")).toBeEnabled()
  expect(await h.download()).toBe("Marzo · Nimbo 🌊")
  await page.screenshot({ path: info.outputPath("specialists-stopped.png") })
  expect(h.lists).toHaveLength(1)
  await page.reload({ waitUntil: "domcontentloaded" })
  await h.tab.click()
  await expect(h.button("Descargar ZIP")).toBeEnabled()
  expect(h.posts).toHaveLength(1)
  expect(h.lists).toHaveLength(2)
  expect(h.lists[1]).toEqual(h.lists[0])
  expect(h.records()).toHaveLength(1)
  expect(await h.download()).toBe("Marzo · Nimbo 🌊")
  await expect(page.getByText("Archivo guardado, revisando")).toHaveCount(0)
  const pointer = await page.evaluate(() => Object.keys(sessionStorage).filter(k => k.startsWith("sira.apps.project.")).map(k => sessionStorage[k]))
  expect(pointer).toEqual([h.lists[0].session_id])
  expect(h.errors).toEqual([])
})

test("narrow view plans without tools and switches to a read-only profile", async ({ page }, info) => {
  const h = await open(page, 320)
  const fits = () => page.evaluate(() => [document.documentElement, ...document.querySelectorAll("header, form")].every(el => el.scrollWidth <= el.clientWidth + 1))
  expect(await fits()).toBe(true)
  await h.button("Planificar").click()
  await h.editor.fill("Plan")
  await h.editor.press("Control+Enter")
  await expect(page.getByText("Plan para Nimbo")).toBeVisible()
  expect(events.filter(e => e.step)).toEqual([{ step: true, first: true, plan: true, canWrite: false }])
  await page.getByLabel("Elige un especialista").selectOption("code-reviewer")
  await expect(h.button("Construir")).toHaveCount(0)
  await h.button("Auto").click()
  await h.ask("Lectura")
  await expect(page.getByText("Revisión de Nimbo")).toBeVisible()
  await expect(h.button("Descargar ZIP")).toHaveCount(0)
  expect(h.posts).toHaveLength(2)
  expect(events.filter(e => e.step).at(-1)).toEqual({ step: true, first: true, plan: false, canWrite: false })
  expect(await fits()).toBe(true)
  await page.screenshot({ path: info.outputPath("specialists-320.png") })
  expect(h.errors).toEqual([])
})

test("fault injection at the browser rejects a damaged archive and a stream missing its receipt", async ({ page }) => {
  const h = await open(page)
  await h.ask("Proyecto")
  await expect(h.button("Descargar ZIP")).toBeEnabled()
  const downloads: string[] = []
  page.on("download", d => downloads.push(d.suggestedFilename()))
  await page.route(origin + "/api/agents/files", async route => {
    const response = await route.fetch()
    expect(response.status()).toBe(200)
    const bytes = await response.body()
    bytes[8] ^= 1
    await route.fulfill({ response, body: bytes })
  }, { times: 1 })
  await h.button("Descargar ZIP").click()
  await expect(page.getByRole("alert").filter({ hasText: "No se pudo confirmar" })).toBeVisible()
  expect(downloads).toEqual([])
  let intercepted = 0
  await page.route(origin + "/api/agents/run", async route => {
    intercepted++
    const response = await route.fetch()
    const text = await response.text()
    expect(text).toContain("event: done")
    await route.fulfill({ status: 200, contentType: "text/event-stream", body: text.split("event: done")[0] })
  }, { times: 1 })
  await h.ask("Edición")
  await expect(page.getByText("Ejecución incompleta", { exact: true })).toBeVisible()
  await expect(page.getByText("Respuesta completa", { exact: true })).toHaveCount(0)
  await expect(h.button("Iniciar")).toBeDisabled()
  await expect(h.button("Descargar ZIP")).toHaveCount(0)
  await h.button("Actualizar archivos").click()
  await expect(h.button("Descargar ZIP")).toBeEnabled()
  expect(await h.download()).toBe("Abril $& · Nimbo 🌊")
  expect(intercepted).toBe(1)
  expect(h.posts).toHaveLength(1)
  expect(h.lists).toHaveLength(1)
  expect(h.records()).toHaveLength(5)
  expect(downloads).toHaveLength(1)
  expect(h.errors).toEqual([])
})
