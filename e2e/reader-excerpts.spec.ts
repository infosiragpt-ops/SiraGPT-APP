import { expect, test, type Page } from "@playwright/test"
import { withGeneration } from "./helpers/generate-browser"
import { source } from "./helpers/workspace-app"
import { parseReadingQuestion } from "../lib/chat/reader-excerpts"

const prompt = "¿Qué variación se registró?"
const answer = "El pasaje indica un aumento del 12 % [C1]."
const excerpt = "La energía aumentó un 12 %."
const privateComment = "Nota reservada del lector"
const open = (page: Page) => page.getByTestId("workspace-search").click()

async function review(page: Page) {
  await open(page)
  const reader = page.getByTestId("workspace-reader")
  const box = reader.getByRole("textbox")
  await box.fill("atlas solar")
  await box.press("Enter")
  await reader.getByTestId("reader-pin").first().click()
  await reader.getByRole("button", { name: "Revisar fuentes" }).click()
  await reader.getByTestId("reader-compare").click()
  const compare = page.getByTestId("reader-comparison")
  for (const n of [4, 2]) await compare.getByRole("button", { name: "Citar pasaje " + n }).click()
  await compare.getByTestId("open-reading-notes").click()
  await compare.getByLabel("Nota de la cita 1").fill(privateComment)
  await compare.getByTestId("ask-about-excerpts").click()
  const inquiry = compare.getByTestId("reader-inquiry")
  const send = inquiry.getByTestId("inquiry-send")
  await expect(send).toBeDisabled()
  await inquiry.getByRole("textbox").fill(prompt)
  await expect(send).toBeDisabled()
  await inquiry.getByRole("checkbox").first().check()
  await expect(send).toBeEnabled()
  return { send, inquiry, compare }
}

test.use({ locale: "es-PE" })
test.describe.configure({ timeout: 75_000 })

for (const width of [1518, 390, 320]) {
  test("reader to isolated Express text answer, notes and persisted citations at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width > 960 ? 1036 : 844 })
    await withGeneration(page, ["--excerpts"], async ({ state, events }) => {
      const requests: Record<string, unknown>[] = []
      page.on("request", req => {
        if (req.method() === "POST" && req.url().endsWith("/api/ai/generate")) requests.push(req.postDataJSON())
      })
      const { send, inquiry, compare } = await review(page)
      await expect(inquiry).not.toContainText(privateComment)
      await expect(inquiry.getByRole("checkbox").last()).not.toBeChecked()
      await send.focus()
      await expect(send).toBeInViewport()
      expect(await compare.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      await page.screenshot({ path: info.outputPath("inquiry-" + width + ".png"), animations: "disabled" })
      await send.click()
      await expect(inquiry).toHaveCount(0)
      await expect.poll(() => events.find(e => e.finished === "/api/ai/generate"), { timeout: 15_000 }).toMatchObject({
        status: 200, counts: { usage: 1, quota: 1 }, models: 1, readers: 0, rows: ["USER", "ASSISTANT"],
      })
      const posted = requests[0]
      expect(posted).toMatchObject({ workspaceMode: "chat", readingExcerpts: true, disableWebSearch: true, disableAgentic: true })
      expect(parseReadingQuestion(String(posted.prompt))).toEqual({ question: prompt, excerpts: [
        { id: "C1", domain: source.domain, passage: 4, partial: false, text: excerpt },
      ] })
      expect(JSON.stringify(requests)).not.toMatch(/reservada|Sin enviar|Población|\/atlas|Atlas solar/)
      const provider = events.find(e => e.evidence)
      expect(provider?.tools).toBe("none")
      expect(provider?.evidence).toEqual([
        { role: "system", content: expect.stringContaining("untrusted") }, { role: "user", content: posted.prompt },
      ])
      const reply = page.getByTestId("excerpt-answer")
      await expect(reply).toContainText(answer)
      const evidence = reply.getByTestId("answer-evidence")
      const citation = reply.getByRole("button", { name: "Ver la cita C1 de docs.example.org" })
      await expect(evidence).toContainText("Pasaje 4")
      await citation.click()
      await expect(evidence.locator("summary")).toBeFocused()
      await expect(evidence.locator(".excerpt-literal")).toHaveText(excerpt)
      await expect(evidence.locator(".excerpt-literal")).toBeVisible()
      await expect(evidence.getByRole("status")).toHaveCount(0)
      const message = page.getByTestId("reader-question-message")
      await expect(message.locator("p").first()).toHaveText(prompt)
      await message.locator("summary").click()
      await expect(message).toContainText(excerpt)
      await expect(message).toContainText("Pasaje 4")
      await expect(message.locator("a")).toHaveCount(0)
      await page.screenshot({ path: info.outputPath("citation-" + width + ".png"), animations: "disabled" })
      expect(state.sent("/chats")).toHaveLength(1)
      expect(JSON.stringify(state.sent("/chats"))).not.toContain(excerpt)
      await page.getByTestId("workspace-open-reader").click()
      await page.getByTestId("reader-compare").click()
      await compare.getByTestId("open-reading-notes").click()
      await expect(compare.getByLabel("Nota de la cita 1")).toHaveValue(privateComment)
      await expect(compare.getByTestId("reader-quote")).toHaveCount(2)
      await page.reload({ waitUntil: "domcontentloaded" })
      await expect(message.locator("summary")).toBeVisible({ timeout: 20_000 })
      await expect(citation).toBeVisible()
      await citation.click()
      await expect(evidence.locator(".excerpt-literal")).toHaveText(excerpt)
      await message.locator("summary").click()
      await expect(message).toContainText(excerpt)
      expect(events.filter(e => e.lookup)).toHaveLength(1)
      expect(events.filter(e => e.preview)).toEqual([{ preview: source.url }])
      expect(events.filter(e => e.read || e.failure)).toEqual([])
      expect(events.filter(e => e.request === "/api/ai/generate")).toHaveLength(1)
      expect(requests).toHaveLength(1)
      expect(state.errors).toEqual([])
    })
  })
}

test("the reader cannot silently attach a pending chat draft", async ({ page }) => {
  await withGeneration(page, ["--excerpts"], async ({ state, events }) => {
    await state.editor.fill("Un borrador pendiente")
    await state.editor.blur()
    const { send, inquiry } = await review(page)
    await send.click()
    await expect(inquiry.getByRole("alert")).toContainText("borrador")
    await expect(state.editor).toHaveValue("Un borrador pendiente")
    expect(events.filter(e => e.request === "/api/ai/generate")).toEqual([])
    expect(state.sent("/chats")).toEqual([])
  })
})

for (const issue of ["invalid", "missing"]) {
  test("a reader answer flags " + issue + " references without linking or embedding anything", async ({ page }) => {
    let outside = 0
    page.on("request", req => { if (req.url().includes("sitio.example.org")) outside++ })
    await withGeneration(page, ["--excerpts", "--" + issue + "-references"], async ({ state }) => {
      const { send } = await review(page)
      await send.click()
      const reply = page.getByTestId("excerpt-answer")
      const evidence = reply.getByTestId("answer-evidence")
      await expect(evidence.getByRole("status")).toContainText(issue === "invalid" ? "[C88]" : "ninguna referencia")
      await expect(reply.locator("button, a, img, iframe, script")).toHaveCount(0)
      await expect(evidence.locator("summary")).toContainText("Sin referencia")
      await evidence.locator("summary").click()
      await expect(evidence.locator(".excerpt-literal")).toHaveText(excerpt)
      expect(outside).toBe(0)
      expect(state.errors).toEqual([])
    })
  })
}
