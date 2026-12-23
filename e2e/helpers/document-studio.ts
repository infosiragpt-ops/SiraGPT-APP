import { expect, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { fixture } from "./workspace-app"

export async function launch(page: Page, edit = false) {
  const state = await fixture(page)
  await state.editor.fill("Borrador del chat")
  // Dismiss the on-screen keyboard before using the quick actions on mobile.
  if ((page.viewportSize()?.width ?? 1024) < 768) await state.editor.blur()
  await page.getByTestId(edit ? "workspace-edit" : "workspace-create").click()
  await page.getByTestId(edit ? "studio-edit" : "studio-create").click()
  const dialog = page.getByTestId("document-studio")
  await expect(dialog).toBeVisible({ timeout: 20_000 })
  return { ...state, dialog }
}

export async function download(page: Page, transfer = false) {
  const dialog = page.getByTestId(transfer ? "studio-transfer" : "document-studio")
  const event = page.waitForEvent("download", { timeout: 20_000 })
  await dialog.getByTestId(transfer ? "transfer-download" : "studio-download").click()
  const file = await event
  expect(await file.failure()).toBeNull()
  const buffer = await readFile(await file.path())
  return { name: file.suggestedFilename(), buffer, mimeType: "application/octet-stream" }
}
