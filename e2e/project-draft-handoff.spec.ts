import { expect, test, type Page } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"

test.use({ locale: "es-PE", viewport: { width: 1440, height: 900 } })
test.describe.configure({ timeout: 120_000 })

const owner = "workspace-owner"
const projectId = "atlas-project"
const thread = "atlas-thread"
const localKey = "sira:chat-draft:" + owner + ":" + thread
const url = "/agentes?id=" + thread
const draft = "Revisa el atlas solar\nFuente https://example.org/atlas"
const edit = "Solo mi revisión del atlas"

async function projectFixture(page: Page, existing = false) {
  const state = await fixture(page)
  const now = new Date().toISOString()
  const project = {
    id: projectId, userId: owner, name: "Atlas", description: "Proyecto de prueba", instructions: "Utiliza el atlas",
    files: [{ id: "file-test", filename: "qa.pdf", originalName: "Fichero del proyecto.pdf", mimeType: "application/pdf", size: 100, createdAt: now }],
    chats: [], createdAt: now, updatedAt: now, _count: { files: 1, memories: 1, documents: 0, chats: 0 },
  }
  const chat = { id: thread, userId: owner, projectId, project, title: "Atlas", model: "deepseek-v4-flash", messages: [], createdAt: now, updatedAt: now }
  const other = { ...chat, id: "workspace-chat", project: null, projectId: null, title: "Otra conversación" }
  const creations: unknown[] = [], turns: string[] = []
  let created = existing
  page.on("request", request => {
    const path = new URL(request.url()).pathname
    if (request.method() === "POST" && /\/(?:generate|task|messages|memory|reader|chats|sessions)$/.test(path)) turns.push(path)
  })
  await page.route(/\/api\/projects\/atlas-project(?:\/(?:chat|chats|memory))?(?:\?.*)?$/, async route => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path.endsWith("/memory")) return route.fulfill({ json: { memories: [{ id: "fact", fact: "Dato de prueba", createdAt: now }] } })
    if (path.endsWith("/chats")) return route.fulfill({ json: { chats: created ? [chat] : [] } })
    if (path.endsWith("/chat")) {
      expect(req.method()).toBe("POST")
      creations.push(req.postDataJSON())
      created = true
      return route.fulfill({ status: 201, json: { chat } })
    }
    return route.fulfill({ json: { project } })
  })
  await page.route(/\/api\/chats(?:\/(?:atlas-thread|workspace-chat))?(?:\?.*)?$/, route => {
    if (route.request().method() !== "GET") return route.fallback()
    const path = new URL(route.request().url()).pathname
    const chats = created ? [chat, other] : [other]
    if (path.endsWith("/chats")) return route.fulfill({ json: { chats, pagination: { page: 1, total: chats.length, pages: 1 } } })
    return route.fulfill({ json: { chat: path.endsWith(thread) ? chat : other } })
  })
  const opener = page.getByTestId("project-chat-draft")
  if (!existing) {
    await page.goto("/projects/" + projectId, { waitUntil: "domcontentloaded" })
    await expect(opener).toBeVisible({ timeout: 50_000 })
    await opener.fill(draft)
  }
  return { ...state, opener, creations, turns }
}

test("a project draft survives reload and switching chats, remains editable and never sends automatically", async ({ page }) => {
  const { editor, opener, creations, turns, errors } = await projectFixture(page)
  await opener.press("Enter")
  await expect(editor).toHaveValue(draft, { timeout: 50_000 })
  expect(await page.evaluate(key => localStorage.getItem(key), localKey)).toBe(draft)
  expect(await page.evaluate(() => Object.keys(sessionStorage).filter(k => k.startsWith("project-prefill")))).toEqual([])
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect(editor).toHaveValue(draft, { timeout: 50_000 })
  await editor.fill(edit)
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key), localKey)).toBe(edit)
  await page.goto("/agentes?id=workspace-chat", { waitUntil: "domcontentloaded" })
  await expect(editor).toBeVisible({ timeout: 50_000 })
  await expect(page.getByText("Otra conversación", { exact: true }).first()).toBeVisible()
  await expect(editor).toHaveValue("")
  await page.goto(url, { waitUntil: "domcontentloaded" })
  await expect(editor).toHaveValue(edit, { timeout: 50_000 })
  expect(creations).toEqual([{ title: draft.split("\n")[0] }])
  expect(turns).toEqual([])
  expect(errors).toEqual([])
})

test("a failed local write retains the project text and reuses the created chat after correcting it", async ({ page }) => {
  const { editor, opener, creations, turns, errors } = await projectFixture(page)
  await page.evaluate(key => {
    const native = Storage.prototype.setItem
    Storage.prototype.setItem = function(this: Storage, name, text) {
      if (name === key) {
        Storage.prototype.setItem = native
        throw new DOMException("fixture", "QuotaExceededError")
      }
      native.call(this, name, text)
    }
  }, localKey)
  await page.getByTestId("project-open-chat").click()
  await expect(page.getByRole("alert").filter({ hasText: "No pude guardar el borrador" })).toBeVisible()
  await expect(opener).toHaveValue(draft)
  expect(creations).toHaveLength(1)
  await opener.fill(edit)
  await page.getByTestId("project-open-chat").click()
  await expect(editor).toHaveValue(edit, { timeout: 50_000 })
  expect(creations).toHaveLength(1)
  expect(turns).toEqual([])
  expect(errors).toEqual([])
})

test("a verified project chat imports its legacy handoff only once and drops filenames", async ({ page }) => {
  const { editor, creations, turns, errors } = await projectFixture(page, true)
  await page.evaluate(({ thread, projectId, draft }) => {
    sessionStorage.setItem("project-prefill-context:" + thread, JSON.stringify({ projectId, files: [{ name: "Fichero del proyecto.pdf" }] }))
    sessionStorage.setItem("project-prefill:" + thread, draft)
  }, { thread, projectId, draft })
  await page.goto(url, { waitUntil: "domcontentloaded" })
  await expect(editor).toHaveValue(draft, { timeout: 50_000 })
  expect(await page.evaluate(() => Object.keys(sessionStorage).filter(k => k.startsWith("project-prefill")))).toEqual([])
  expect(await page.evaluate(key => localStorage.getItem(key), localKey)).toBe(draft)
  expect(creations).toEqual([])
  expect(turns).toEqual([])
  expect(errors).toEqual([])
})
