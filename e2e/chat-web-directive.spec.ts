import { expect, test } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"

test.use({ locale: "es-PE", viewport: { width: 1520, height: 930 } })

for (const { label, manual, prompt, dedicated } of [
  { label: "an edited draft", manual: false, prompt: "Escribe una adivinanza sobre el sol", dedicated: false },
  { label: "an explicit search", manual: false, prompt: "Busca en web el atlas solar", dedicated: true },
  { label: "a manual choice", manual: true, prompt: "Explica qué es un atlas solar", dedicated: true },
  { label: "a refusal despite a manual selection", manual: true, prompt: "Redacta dos frases sobre el sol sin buscar en la web", dedicated: false },
]) {
  test("routes only the submitted message in /agentes for " + label, async ({ page }) => {
    test.setTimeout(90_000)
    const { editor, sent, errors } = await fixture(page)
    await editor.fill("Busca en la web el atlas solar")
    const trigger = page.getByRole("button", { name: /Adjuntar archivos y herramientas|attach files & tools/i })
    await trigger.click()
    const item = page.getByRole("menuitem", { name: /Web Search|Búsqueda web/i })
    await expect(item).toBeVisible()
    await expect(item).not.toContainText("activa")
    if (manual) await item.click()
    else await page.keyboard.press("Escape")
    // Radix restores focus when the exit animation completes. Submitting
    // earlier can deliver Enter to the trigger and reopen the tools menu.
    await expect(item).toHaveCount(0)
    await expect(trigger).toHaveAttribute("aria-expanded", "false")
    await expect(trigger).toBeFocused()
    const chip = page.locator('[aria-label^="Búsqueda web activa"]')
    await expect(chip).toHaveCount(manual ? 1 : 0)
    await editor.click()
    await expect(editor).toBeFocused()
    await editor.fill(prompt)
    await expect(editor).toHaveValue(prompt)
    await expect(editor).toBeFocused()
    await expect(chip).toHaveCount(manual ? 1 : 0)
    expect(sent("/ai/generate")).toEqual([])
    await page.keyboard.press("Enter")
    await expect.poll(() => sent("/ai/generate").length).toBe(1)
    const [turn] = sent("/ai/generate")
    expect(turn.body.prompt).toBe(prompt)
    expect(turn.body.webSearchMode).toBe(dedicated ? "dedicated" : undefined)
    expect(sent("/agent/task")).toEqual([])
    expect(sent("/search/reader")).toEqual([])
    expect(errors).toEqual([])
  })
}
