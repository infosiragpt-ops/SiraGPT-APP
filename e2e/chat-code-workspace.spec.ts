import { expect, test } from '@playwright/test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { diskTest, openFile, replaceEditor, setup } from './helpers/coding-ide'

test.describe.configure({ timeout: 120_000 })
// The project, diff and picker checks below assert Spanish labels.
test.use({ locale: 'es-PE', viewport: { width: 1440, height: 900 } })

test('opens beside the chat, edits real Monaco, saves and reopens the same persisted project', async ({ page }, info) => {
  const state = await setup(page)
  const panel = page.getByTestId('agentes-coding-ide')
  await expect(panel).toBeVisible()
  await expect(page.getByTestId('agentes-coding-new-session')).toHaveCount(0)
  await openFile(page)
  await replaceEditor(page, 'module.exports = 7;\n')
  await page.getByTestId('agentes-coding-save').click()
  await expect.poll(() => state.files['app.js']).toBe('module.exports = 7;\n')
  await expect(page.getByTestId('agentes-coding-save')).toBeDisabled()
  expect(state.requests).toContain('PUT /codex/projects/code-project/file')
  const composer = page.locator('[data-testid=chat-composer-surface]:visible').last()
  expect((await composer.boundingBox())!.x + (await composer.boundingBox())!.width).toBeLessThanOrEqual((await panel.boundingBox())!.x)
  await page.screenshot({ path: info.outputPath('coding-desktop.png') })
  await page.getByTestId('agentes-coding-ide-collapse').click()
  await expect(panel).toBeHidden()
  await page.goto('/agentes?id=code-chat&code=1', { waitUntil: 'domcontentloaded' })
  // A full navigation must hydrate the chat and reopen the project first.
  await expect(panel.getByTestId('agentes-coding-file-tree')).toBeVisible({ timeout: 90_000 })
  await openFile(page)
  await expect(page.locator('.monaco-editor').first()).toContainText('7')
  expect(state.requests.some(r => r.includes('/agentes-coding/sessions'))).toBe(false)
  expect(state.errors).toEqual([])
})

test('Coding keeps a Monaco draft local through an interrupted project check and saves once after confirmation', async ({ page }, info) => {
  const state = await setup(page, { open: false })
  const trigger = page.getByTestId('chat-code-button')
  await expect(trigger).toBeVisible({ timeout: 90_000 })
  const release = Promise.withResolvers<void>()
  let shellLookup = false
  let interrupted = 0
  let confirmed = 0
  let retry = false
  // The chat knows the project. The IDE loads its own file list, then
  // asks the chat to validate the binding again. Hold only that last GET.
  await page.route('**/api/codex/projects/by-chat/code-chat', async route => {
    if (route.request().method() !== 'GET') return route.fallback()
    if (!shellLookup) { shellLookup = true; return route.fallback() }
    if (retry) { confirmed++; return route.fallback() }
    interrupted++
    await release.promise
    return route.fulfill({ status: 503, json: { error: 'temporary_unavailable' } })
  })
  const ide = page.getByTestId('agentes-coding-ide')
  const save = ide.getByTestId('agentes-coding-save')
  const recheck = ide.getByRole('button', { name: 'Volver a comprobar el proyecto', exact: true })
  const writes = () => state.requests.filter(r => /^(PUT|POST|PATCH|DELETE) \/codex\//.test(r))
  try {
    await trigger.click()
    await expect(ide).toBeVisible({ timeout: 30_000 })
    await openFile(page)
    await expect.poll(() => interrupted).toBeGreaterThan(0)
    await replaceEditor(page, 'module.exports = 37;\n')
    await expect(ide.locator('.monaco-editor').first()).toContainText('37')
  } finally {
    release.resolve()
  }
  await expect(recheck).toBeEnabled({ timeout: 30_000 })
  await expect(save).toBeDisabled()
  await expect(ide.getByRole('button', { name: 'app.js', exact: true }).first()).toBeDisabled()
  await replaceEditor(page, 'module.exports = 41;\n')
  await expect(ide.locator('.monaco-editor').first()).toContainText('41')
  await page.keyboard.press('Control+s')
  expect(state.files['app.js']).toBe('module.exports = 1;\n')
  expect(writes()).toEqual([])
  await page.screenshot({ path: info.outputPath('coding-interrupted-project.png'), animations: 'disabled' })
  retry = true
  await recheck.click()
  await expect(recheck).toHaveCount(0)
  await expect(save).toBeEnabled()
  await expect(ide.locator('.monaco-editor').first()).toContainText('41')
  expect(confirmed).toBe(1)
  expect(writes()).toEqual([])
  await save.click()
  await expect.poll(() => state.files['app.js']).toBe('module.exports = 41;\n')
  await expect(save).toBeDisabled()
  expect(writes()).toEqual(['PUT /codex/projects/code-project/file'])
  expect(state.errors).toEqual([])
})

test('terminal uses the project and displays a failed exit instead of reporting success', async ({ page }) => {
  const state = await setup(page)
  await page.getByTestId('agentes-coding-pane-terminal').click()
  await page.getByTestId('agentes-coding-terminal-input').fill('npm test')
  await page.getByRole('button', { name: 'Ejecutar', exact: true }).click()
  await expect(page.getByTestId('agentes-coding-terminal-output')).toContainText('Código de salida: 1')
  expect(state.requests).toContain('POST /codex/projects/code-project/exec')
  expect(state.errors).toEqual([])
})

test('short chat follow-up targets the same project and preserves selected model; editor refreshes its result', async ({ page }) => {
  const state = await setup(page)
  await openFile(page)
  const composer = page.locator('[data-testid=chat-composer-surface]:visible').last().locator('textarea')
  await composer.fill('Cambia el valor a 2')
  await composer.press('Enter')
  await expect.poll(() => state.generated.length).toBe(1)
  expect(state.generated[0]).toMatchObject({ chatId: 'code-chat', codingWorkspace: true, model: 'grok-4.6' })
  expect(state.generated[0].disableAgentic).not.toBe(true)
  await page.getByTestId('agentes-coding-refresh-files').click()
  await expect(page.locator('.monaco-editor').first()).toContainText('2')
  expect(state.requests.some(r => r.includes('/generate-webdev') || r.includes('/agent-task'))).toBe(false)
  expect(state.errors).toEqual([])
})

test('continuation forbidding a new project stays on the bound coding route without opening the editor', async ({ page }) => {
  const state = await setup(page, { open: false })
  await expect(page.getByTestId('chat-code-button')).toBeVisible()
  await expect(page.getByTestId('agentes-coding-ide')).toHaveCount(0)
  const composer = page.locator('[data-testid=chat-composer-surface]:visible').last().locator('textarea')
  const prompt = 'Continúa en este mismo proyecto. Conserva lo ya creado, comprueba el backend y termina la validación. npm run build ya compiló correctamente. La vista previa está iniciada. No crees otro proyecto ni uses servicios de pago.'
  await composer.fill(prompt)
  await composer.press('Enter')
  await expect.poll(() => state.generated.length).toBe(1)
  expect(state.generated[0]).toMatchObject({ chatId: 'code-chat', codingWorkspace: true, model: 'grok-4.6', prompt })
  expect(state.generated[0].disableAgentic).not.toBe(true)
  expect(state.requests.some(request => /\/(?:generate-webdev|generate-artifact|generate-viz|agent-task|classify-intent)/.test(request))).toBe(false)
  expect(state.requests.some(request => request.startsWith('POST /codex/projects'))).toBe(false)
  expect(state.requests).not.toContain('POST /chats')
  await page.getByTestId('chat-code-button').click()
  await openFile(page)
  await expect(page.locator('.monaco-editor').first()).toContainText('2')
  expect(state.requests).toContain('GET /codex/projects/code-project/file')
  expect(state.errors).toEqual([])
})

test('fresh mobile chat prepares its cloud project from the first ordinary message without opening the editor', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const state = await setup(page, { fresh: true, bound: false })
  await expect(page.getByTestId('chat-code-button')).toHaveCount(0)
  const composer = page.locator('[data-testid=chat-composer-surface]:visible').last().locator('textarea')
  await composer.fill('Créame una web llamada "Café Aurora"')
  await composer.press('Enter')
  await expect.poll(() => state.generated.length).toBe(1)
  expect(state.generated[0]).toMatchObject({ chatId: 'code-chat', codingWorkspace: true, model: 'grok-4.6' })
  expect(state.generated[0].disableAgentic).not.toBe(true)
  await expect(page.getByTestId('chat-code-button')).toBeVisible()
  await expect(page.getByTestId('agentes-coding-ide')).toHaveCount(0)
  await page.getByTestId('chat-code-button').click()
  await expect(page.getByRole('button', { name: 'app.js', exact: true })).toBeVisible()
  await expect(page.getByTestId('agentes-coding-project-select')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('coding-mobile.png') })
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
  expect(overflow).toBe(false)
  await page.getByTestId('agentes-coding-ide-collapse').click()
  await expect(page.locator('[data-testid=chat-composer-surface]:visible').last()).toBeVisible()
  await composer.fill('Cambia el valor a 2')
  await composer.press('Enter')
  await expect.poll(() => state.generated.length).toBe(2)
  expect(state.generated[1].codingWorkspace).toBe(true)
  expect(state.requests).toContain('POST /chats')
  expect(state.requests).not.toContain('POST /codex/projects/by-chat/code-chat')
  expect(state.errors).toEqual([])
})

test('account without coding access cannot create or execute a project', async ({ page }) => {
  const state = await setup(page, { access: false })
  await expect(page.getByTestId('chat-coding-panel-status')).toContainText('Solicita acceso al administrador')
  await expect(page.getByTestId('agentes-coding-ide')).toHaveCount(0)
  expect(state.requests.some(r => r.startsWith('POST /codex/'))).toBe(false)
})

test('preview opens inside the coding panel without leaving the chat', async ({ page }) => {
  await setup(page)
  await page.getByTestId('agentes-coding-pane-preview').click()
  await page.getByTestId('agentes-preview-start').click()
  await expect(page.getByTestId('agentes-preview-iframe')).toBeVisible()
  await expect(page.frameLocator('[data-testid=agentes-preview-iframe]').getByRole('heading')).toHaveText('Mi aplicación')
  expect(new URL(page.url()).pathname).toBe('/agentes')
})


for (const [locale, conflict] of [
  ['es-PE', 'El archivo cambió en el proyecto. Tu borrador sigue intacto.'],
  ['en-US', 'The project file changed. Your draft is intact.'],
] as const) {
  test.describe(locale, () => {
    test.use({ locale })
    test('save conflict preserves the unsaved editor and the remote file', async ({ page }) => {
      const state = await setup(page)
      await openFile(page)
      await replaceEditor(page, 'module.exports = 7;\n')
      state.files['app.js'] = 'module.exports = 9;\n'
      await page.getByTestId('agentes-coding-save').click()
      await expect(page.getByTestId('agentes-coding-ide').getByRole('alert').filter({ hasText: conflict })).toContainText(conflict)
      await expect(page.locator('.monaco-editor').first()).toContainText('7')
      expect(state.files['app.js']).toBe('module.exports = 9;\n')
      expect(state.requests.filter(r => r.startsWith('PUT '))).toEqual(['PUT /codex/projects/code-project/file'])
      expect(state.errors).toEqual([])
    })
  })
}

test('reload restores the draft with its original revision and rejects remote changes', async ({ page }) => {
  const state = await setup(page)
  await openFile(page)
  await replaceEditor(page, 'module.exports = 7;\n')
  state.files['app.js'] = 'module.exports = 9;\n'
  page.on('dialog', dialog => void dialog.accept())
  await page.goto('/agentes?id=code-chat&code=1', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('agentes-coding-ide')).toBeVisible({ timeout: 90_000 })
  await openFile(page)
  const warning = page.getByTestId('agentes-coding-ide').getByRole('alert').filter({ hasText: 'Recuperé tu borrador' })
  await expect(warning).toContainText('El archivo cambió en el proyecto')
  await expect(page.locator('.monaco-editor').first()).toContainText('7')
  await page.getByTestId('agentes-coding-save').click()
  // Recovery already knows the revision is stale. Save must open a
  // comparison using another read, without attempting a conflicting PUT.
  const review = page.getByTestId('coding-file-review')
  await expect(review).toBeVisible()
  await expect(review.locator('.monaco-diff-editor').first()).toBeVisible({ timeout: 30_000 })
  await expect(review).toContainText('revisión manual')
  await expect(review).toContainText('9')
  await expect(review).toContainText('7')
  await expect(page.getByTestId('agentes-coding-save')).toBeDisabled()
  expect(state.requests.filter(s => s.startsWith('PUT '))).toEqual([])
  await review.getByRole('button', { name: 'Volver sin cambios' }).click()
  await expect(page.locator('.monaco-editor').first()).toContainText('7')
  expect(state.files['app.js']).toBe('module.exports = 9;\n')
  expect(state.requests.filter(s => s.startsWith('PUT '))).toEqual([])
  expect(state.errors).toEqual([])
})

test('the existing code link stays compatible', async ({ page }) => {
  await setup(page, { menu: false })
  await openFile(page)
  await expect(page.locator('.monaco-editor').first()).toContainText('1')
  expect(new URL(page.url()).pathname).toBe('/agentes')
})

test('explicit Coding waits for a real project and a single first turn before opening the editor', async ({ page }) => {
  const state = await setup(page, { fresh: true, bound: false })
  await page.getByTestId('workspace-coding').click()
  await expect(page.getByTestId('workspace-coding')).toHaveAttribute('aria-pressed', 'true')
  expect(state.requests.filter(request => request.startsWith("POST ") && /chats|projects/.test(request))).toHaveLength(0)
  const input = page.locator('[data-testid=chat-composer-surface]:visible textarea').last()
  await input.fill('Créame una web llamada "Café Aurora"')
  await input.press('Enter')
  await expect.poll(() => state.generated.length).toBe(1)
  expect(state.generated[0]).toMatchObject({ chatId: 'code-chat', workspaceMode: 'coding', codingWorkspace: true })
  await expect(page.getByTestId('agentes-coding-ide')).toBeVisible()
  await input.fill('Conservar mi borrador')
  await page.getByTestId('workspace-chat').click()
  await expect(page.getByTestId('agentes-coding-ide')).toHaveCount(0)
  await expect(input).toHaveValue('Conservar mi borrador')
  expect(state.requests.filter(request => request === 'POST /chats')).toHaveLength(1)
  expect(state.generated).toHaveLength(1)
})

test('a natural first desktop request creates one named cloud project; reload restores the button and folder with the panel closed', async ({ page }, info) => {
  const state = await setup(page, { fresh: true, bound: false, open: false })
  const composer = page.locator('[data-testid=chat-composer-surface]:visible').last()
  await composer.locator('textarea').fill('Créame una web llamada "Café Aurora"')
  await composer.locator('textarea').press('Enter')
  await expect.poll(() => state.generated.length).toBe(1)
  expect(state.generated[0]).toMatchObject({ chatId: 'code-chat', codingWorkspace: true, model: 'grok-4.6' })
  expect(state.requests.filter((request) => request === 'POST /chats')).toHaveLength(1)
  expect(state.requests.some((request) => /\/agent-task|\/doc\/generate|\/artifact\/generate|\/generate-webdev/.test(request))).toBe(false)
  await expect(page.getByTestId('chat-code-button')).toHaveAttribute('title', 'Código · Café Aurora')
  await expect(page.locator('[data-sidebar-cloud-project="code-project"]:visible')).toContainText('Café Aurora')
  await expect(page.getByTestId('agentes-coding-ide')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('coding-chat-native.png') })
  await composer.getByRole('button', { name: 'Adjuntar archivos y herramientas', exact: true }).click()
  await expect(page.getByTestId('composer-open-code')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('chat-code-button')).toHaveAttribute('title', 'Código · Café Aurora', { timeout: 90_000 })
  await expect(page.getByTestId('agentes-coding-ide')).toHaveCount(0)
  await page.getByTestId('chat-code-button').click()
  await openFile(page)
  await expect(page.locator('.monaco-editor').first()).toContainText('module.exports = 2;')
  expect(state.generated).toHaveLength(1)
  expect(state.errors).toEqual([])
})

test('a greeting inside a coding chat remains ordinary conversation without workspace tools', async ({ page }) => {
  const state = await setup(page, { open: false })
  await expect(page.getByTestId('chat-code-button')).toBeVisible()
  const composer = page.locator('[data-testid=chat-composer-surface]:visible').last().locator('textarea')
  await composer.fill('hola')
  await composer.press('Enter')
  await expect.poll(() => state.generated.length).toBe(1)
  expect(state.generated[0].codingWorkspace).not.toBe(true)
  // A greeting needs no tools: the server says it, which has the conversation.
  expect(state.generated[0]).not.toHaveProperty('disableAgentic')
  expect(state.files['app.js']).toBe('module.exports = 1;\n')
  await expect(page.getByTestId('agentes-coding-ide')).toHaveCount(0)
  expect(state.errors).toEqual([])
})

test('switching to an ordinary chat drops the prior workspace and ignores the prior chat ready event', async ({ page }) => {
  const state = await setup(page, { twoProjects: true, otherUnbound: true })
  await page.getByText('Otra aplicación', { exact: true }).click()
  await expect(page.getByTestId('chat-code-button')).toHaveCount(0)
  await expect(page.getByTestId('agentes-coding-ide')).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('siragpt:coding-workspace-ready', {
    detail: { userId: 'code-user', chatId: 'code-chat', projectId: 'code-project', projectName: 'Mi aplicación' },
  })))
  await expect(page.getByTestId('chat-code-button')).toHaveCount(0)
  const composer = page.locator('[data-testid=chat-composer-surface]:visible').last().locator('textarea')
  await composer.fill('hola')
  await composer.press('Enter')
  await expect.poll(() => state.generated.length).toBe(1)
  expect(state.generated[0]).toMatchObject({ chatId: 'other-chat' })
  expect(state.generated[0].codingWorkspace).not.toBe(true)
  expect(state.files['app.js']).toBe('module.exports = 1;\n')
  expect(state.errors).toEqual([])
})


test('switching projects never reuses a discarded draft from a cached Monaco model', async ({ page }) => {
  const state = await setup(page, { twoProjects: true })
  state.files['b.js'] = 'module.exports = "archivo b";\n'
  await page.getByTestId('agentes-coding-refresh-files').click()
  await openFile(page)
  await replaceEditor(page, 'module.exports = 7;\n')
  page.on('dialog', dialog => void dialog.accept())
  await page.getByRole('button', { name: 'b.js', exact: true }).click()
  await expect(page.locator('.monaco-editor').first()).toContainText('archivo b')
  await page.locator('[data-sidebar-cloud-project="other-project"]:visible').click()
  await expect(page.getByTestId('agentes-coding-ide')).toHaveCount(0)
  await page.getByTestId('chat-code-button').click()
  await expect(page.getByTestId('agentes-coding-session-label')).toContainText('Otra aplicación')
  await openFile(page)
  await expect(page.locator('.monaco-editor').first()).toContainText('module.exports = 9;')
  await expect(page.locator('.monaco-editor').first()).not.toContainText('module.exports = 7;')
  expect(state.files['app.js']).toBe('module.exports = 1;\n')
  expect(state.otherFiles['app.js']).toBe('module.exports = 9;\n')
  expect(state.errors).toEqual([])
})


test('a completed app opens in the integrated browser, stays closed when dismissed, and recovers after reload', async ({ page }, testInfo) => {
  const state = await setup(page, { fresh: true, bound: false, autoPreview: true })
  const composer = page.locator('[data-testid=chat-composer-surface]:visible').last().locator('textarea')
  await composer.fill('Créame una web para Café Aurora con catálogo y formulario de contacto')
  await composer.press('Enter')
  await expect(page.getByTestId('agentes-preview-iframe')).toBeVisible()
  await expect(page.frameLocator('[data-testid=agentes-preview-iframe]').getByRole('heading')).toHaveText('Mi aplicación')
  await expect(page.getByRole('region', { name: 'Navegador del proyecto', exact: true })).toBeVisible()
  await expect(page.getByTestId('chat-project-browser')).toBeVisible()
  await expect(page.getByTestId('agentes-coding-ide')).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Dirección del proyecto', exact: true })).toHaveValue('Café Aurora · Vista local')
  await page.screenshot({ path: testInfo.outputPath('chat-automatic-preview.png') })
  expect(state.requests.some(r => r.includes('/preview/start'))).toBe(false)
  await page.getByRole('button', { name: 'Cerrar navegador', exact: true }).click()
  await expect(page.getByTestId('chat-project-browser')).toHaveCount(0)
  await expect(page.getByTestId('agentes-preview-iframe')).toHaveCount(0)
  const oldReads = state.requests.filter(r => r.includes('/preview/status')).length
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('siragpt:coding-preview-ready', {
    detail: { userId: 'code-user', chatId: 'code-chat', projectId: 'code-project' },
  })))
  await expect.poll(() => state.requests.filter(r => r.includes('/preview/status')).length).toBeGreaterThan(oldReads)
  await expect(page.getByTestId('chat-project-browser')).toHaveCount(0)
  await expect(page.getByTestId('agentes-coding-ide')).toHaveCount(0)
  expect(state.requests.some(r => r.includes('/preview/stop'))).toBe(false)
  await page.getByTestId('chat-browser-button').click()
  await expect(page.getByTestId('chat-project-browser')).toBeVisible()
  await expect(page.frameLocator('[data-testid=agentes-preview-iframe]').getByRole('heading')).toHaveText('Mi aplicación')
  await page.getByRole('button', { name: 'Cerrar navegador', exact: true }).click()
  await page.reload()
  await expect(page.getByTestId('agentes-preview-iframe')).toBeVisible()
  await expect(page.frameLocator('[data-testid=agentes-preview-iframe]').getByRole('heading')).toHaveText('Mi aplicación')
  expect(state.requests.some(r => r.includes('/preview/start'))).toBe(false)
  await expect(page.getByTestId('agentes-coding-ide')).toHaveCount(0)
  await page.getByTestId('chat-code-button').click()
  await expect(page.getByTestId('chat-project-browser')).toHaveCount(0)
  await openFile(page)
  await expect(page.locator('.monaco-editor').first()).toContainText('module.exports = 2;')
  await page.getByTestId('chat-browser-button').click()
  await expect(page.getByTestId('agentes-coding-ide')).toHaveCount(0)
  await expect(page.getByTestId('chat-project-browser')).toBeVisible()
  await expect(page.frameLocator('[data-testid=agentes-preview-iframe]').getByRole('heading')).toHaveText('Mi aplicación')
  expect(state.requests.some(r => /^POST \/agent-computer(?:\/|$)/.test(r))).toBe(false)
  expect(state.loginHandoffRequests.some(r => /[?&]probe=1(?:&|$)/.test(r))).toBe(false)
  // Creating a fresh chat from /agentes syncs the canonical /agentes/<id> route without leaving /agentes.
  expect(new URL(page.url()).pathname).toBe('/agentes/code-chat')
  expect(state.errors).toEqual([])
})

test('an edit in the same chat refreshes the open app at the same preview URL', async ({ page }, testInfo) => {
  const state = await setup(page, { autoPreview: true, previewReady: true, open: false })
  const iframe = page.getByTestId('agentes-preview-iframe')
  await expect(iframe).toBeVisible()
  await expect(page.getByTestId('chat-project-browser')).toBeVisible()
  await expect(page.getByTestId('agentes-coding-ide')).toHaveCount(0)
  const previewUrl = await iframe.getAttribute('src')
  await expect(page.frameLocator('[data-testid=agentes-preview-iframe]').getByRole('heading')).toHaveText('Mi aplicación')
  // The agent changes content in an existing file: the file-tree paths and
  // capability URL stay identical, so neither poll can serve as an edit signal.
  state.previewDocument.title = 'Bici Nube Verificada'
  const composer = page.locator('[data-testid=chat-composer-surface]:visible').last().locator('textarea')
  await composer.fill('En esta misma app, cambia el título a Bici Nube Verificada, ejecuta las pruebas y actualiza la vista previa. No crees otro proyecto.')
  await composer.press('Enter')
  await expect.poll(() => state.generated.length).toBe(1)
  await expect(page.frameLocator('[data-testid=agentes-preview-iframe]').getByRole('heading')).toHaveText('Bici Nube Verificada')
  expect(await iframe.getAttribute('src')).toBe(previewUrl)
  expect(Object.keys(state.files)).toEqual(['app.js'])
  expect(state.requests.some(r => r.includes('/preview/start') || r.includes('/preview/stop'))).toBe(false)
  await page.screenshot({ path: testInfo.outputPath('chat-followup-preview-refreshed.png') })
  state.previewDocument.title = 'Recarga manual verificada'
  await page.getByRole('button', { name: 'Recargar aplicación', exact: true }).click()
  await expect(page.frameLocator('[data-testid=agentes-preview-iframe]').getByRole('heading')).toHaveText('Recarga manual verificada')
  expect(await iframe.getAttribute('src')).toBe(previewUrl)
  expect(state.requests.some(r => r.includes('/preview/start') || r.includes('/preview/stop'))).toBe(false)
  expect(state.requests.some(r => /^POST \/agent-computer(?:\/|$)/.test(r))).toBe(false)
  expect(state.loginHandoffRequests.some(r => /[?&]probe=1(?:&|$)/.test(r))).toBe(false)
  expect(state.errors).toEqual([])
})

test('a ready app never replaces an editor draft already open', async ({ page }) => {
  const state = await setup(page, { autoPreview: true })
  await openFile(page)
  await replaceEditor(page, 'module.exports = 77;\n')
  const composer = page.locator('[data-testid=chat-composer-surface]:visible').last().locator('textarea')
  await composer.fill('Verifica el código de la app y abre su vista previa')
  await composer.press('Enter')
  await expect.poll(() => state.generated.length).toBe(1)
  await expect(page.locator('.monaco-editor').first()).toContainText('77')
  await expect(page.getByTestId('chat-project-browser')).toHaveCount(0)
  await expect(page.getByTestId('agentes-preview-iframe')).toHaveCount(0)
  expect(state.requests.some(r => r.includes('/preview/start'))).toBe(false)
  expect(state.requests.some(r => /^POST \/agent-computer(?:\/|$)/.test(r))).toBe(false)
  expect(state.loginHandoffRequests.some(r => /[?&]probe=1(?:&|$)/.test(r))).toBe(false)
  expect(state.errors).toEqual([])
})


test('switching chats closes the project browser and ignores another chat ready event', async ({ page }) => {
  const state = await setup(page, { previewReady: true, open: false, twoProjects: true, otherUnbound: true })
  await expect(page.getByTestId('chat-project-browser')).toBeVisible()
  await expect(page.frameLocator('[data-testid=agentes-preview-iframe]').getByRole('heading')).toHaveText('Mi aplicación')
  await page.getByText('Otra aplicación', { exact: true }).click()
  await expect(page.getByTestId('chat-code-button')).toHaveCount(0)
  await expect(page.getByTestId('chat-project-browser')).toHaveCount(0)
  await expect(page.getByTestId('agentes-preview-iframe')).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('siragpt:coding-preview-ready', {
    detail: { userId: 'code-user', chatId: 'code-chat', projectId: 'code-project' },
  })))
  const composer = page.locator('[data-testid=chat-composer-surface]:visible').last().locator('textarea')
  await composer.fill('hola')
  await composer.press('Enter')
  await expect.poll(() => state.generated.length).toBe(1)
  expect(state.generated[0]).toMatchObject({ chatId: 'other-chat' })
  expect(state.generated[0].codingWorkspace).not.toBe(true)
  await expect(page.getByTestId('chat-project-browser')).toHaveCount(0)
  await expect(page.getByTestId('agentes-coding-ide')).toHaveCount(0)
  expect(state.requests.some(r => /^POST \/agent-computer(?:\/|$)/.test(r))).toBe(false)
  expect(state.loginHandoffRequests.some(r => /[?&]probe=1(?:&|$)/.test(r))).toBe(false)
  expect(state.errors).toEqual([])
})

test('stopping the integrated app does not restart it until the user asks', async ({ page }) => {
  const state = await setup(page, { previewReady: true, open: false })
  await expect(page.getByTestId('chat-project-browser')).toBeVisible()
  await expect(page.getByTestId('agentes-preview-iframe')).toBeVisible()
  await page.getByRole('button', { name: 'Detener aplicación', exact: true }).click()
  await expect(page.getByTestId('agentes-preview-iframe')).toHaveCount(0)
  await expect(page.getByTestId('agentes-preview-start')).toBeVisible()
  expect(state.requests).toContain('POST /codex/projects/code-project/preview/stop')
  const oldReads = state.requests.filter(r => r.includes('/preview/status')).length
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('siragpt:coding-preview-ready', {
    detail: { userId: 'code-user', chatId: 'code-chat', projectId: 'code-project' },
  })))
  await expect.poll(() => state.requests.filter(r => r.includes('/preview/status')).length).toBeGreaterThan(oldReads)
  await expect(page.getByTestId('agentes-preview-iframe')).toHaveCount(0)
  expect(state.requests.some(r => r.includes('/preview/start'))).toBe(false)
  await page.getByTestId('agentes-preview-start').click()
  await expect(page.frameLocator('[data-testid=agentes-preview-iframe]').getByRole('heading')).toHaveText('Mi aplicación')
  expect(state.requests.filter(r => r === 'POST /codex/projects/code-project/preview/start')).toHaveLength(1)
  expect(state.requests.some(r => /^POST \/agent-computer(?:\/|$)/.test(r))).toBe(false)
  expect(state.loginHandoffRequests.some(r => /[?&]probe=1(?:&|$)/.test(r))).toBe(false)
  expect(state.errors).toEqual([])
})

// These checks cross a private Express server with the production routes and
// runner filesystem helper. See workspace-editor.cjs for the fake boundaries.

diskTest('disk editor reads and verifies the bytes, reports real syntax results and rejects a stale write', async ({ page, request, disk }) => {
  await writeFile(disk.file, 'module.exports = 1;\n')
  const url = disk.api + '/codex/projects/code-project/file?path=app.js&editor=true'
  expect((await request.get(url)).status()).toBe(401)
  expect((await request.get(url, { headers: { 'x-editor-fixture': 'elsewhere' } })).status()).toBe(404)
  const state = await setup(page, { editorApi: disk.api })
  const save = page.getByTestId('agentes-coding-save')
  const inspect = async (exit: number) => {
    await page.getByTestId('agentes-coding-pane-terminal').click()
    await page.getByTestId('agentes-coding-terminal-input').fill('node --check app.js')
    await page.getByRole('button', { name: 'Ejecutar', exact: true }).click()
    await expect(page.getByTestId('agentes-coding-terminal-output')).toContainText('Código de salida: ' + exit)
    await page.getByTestId('agentes-coding-pane-editor').click()
    await expect(page.locator('.monaco-editor').first()).toBeVisible()
  }
  await openFile(page)
  for (const [content, result] of [['module.exports = ;\n', 1], ['module.exports = "Perú";\n', 0]] as const) {
    await replaceEditor(page, content)
    await save.click()
    await expect.poll(() => readFile(disk.file, 'utf8')).toBe(content)
    await expect(save).toBeDisabled()
    await inspect(result)
  }
  await replaceEditor(page, 'module.exports = 42;\n')
  await writeFile(disk.file, 'module.exports = 9;\n')
  await save.click()
  await expect(page.getByTestId('agentes-coding-ide').getByRole('alert')).toContainText('El archivo cambió en el proyecto')
  expect(await readFile(disk.file, 'utf8')).toBe('module.exports = 9;\n')
  await expect(page.locator('.monaco-editor').first()).toContainText('42')
  expect(state.requests.filter(req => req.startsWith('PUT '))).toHaveLength(3)
  expect(state.errors).toEqual([])
})

diskTest('disk editor stages a three-way suggestion without writing and rechecks a second conflicting revision', async ({ page, disk }, info) => {
  const base = '\uFEFFconst luz = 1;\r\nconst río = 2;\r\nmodule.exports = luz + río;\r\n'
  const project = base.replace('río = 2', 'río = 23')
  const later = project.replace('luz + río', 'luz * río')
  const local = (v: string) => v.replace('luz = 1', 'luz = 12')
  await writeFile(disk.file, base)
  const state = await setup(page, { editorApi: disk.api })
  const panel = page.getByTestId('agentes-coding-ide')
  const review = page.getByTestId('coding-file-review')
  const save = panel.getByTestId('agentes-coding-save')
  const compare = panel.getByRole('button', { name: 'Comparar versiones' })
  const writes = () => state.requests.filter(req => req.startsWith('PUT ')).length
  await openFile(page)
  await replaceEditor(page, local(base).slice(1))
  await writeFile(disk.file, project)
  await page.keyboard.press('Control+s')
  await expect(compare).toBeVisible()
  expect(writes()).toBe(1)
  await compare.click()
  await expect(review).toBeVisible()
  await expect(review.locator('.monaco-diff-editor').first()).toBeVisible({ timeout: 30_000 })
  await expect(review).toContainText('12')
  await expect(review).toContainText('23')
  await expect(save).toBeDisabled()
  await page.screenshot({ path: info.outputPath('editor-compare.png') })
  await review.getByRole('button', { name: 'Combinar en borrador' }).click()
  expect(await readFile(disk.file, 'utf8')).toBe(project)
  expect(writes()).toBe(1)
  await expect(panel).toContainText('Borrador preparado')
  await writeFile(disk.file, later)
  await save.click()
  await expect(compare).toBeVisible()
  expect(writes()).toBe(2)
  expect(await readFile(disk.file, 'utf8')).toBe(later)
  await compare.click()
  await review.getByRole('button', { name: 'Combinar en borrador' }).click()
  await save.click()
  await expect(panel).toContainText('Guardado y comprobado')
  expect(await readFile(disk.file, 'utf8')).toBe(local(later))
  expect(writes()).toBe(3)
  expect(state.errors).toEqual([])
})

diskTest('disk editor on mobile keeps overlapping edits separate and asks before dropping the draft', async ({ page, disk }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const remote = 'module.exports = 99;\n'
  await writeFile(disk.file, 'module.exports = 1;\n')
  const state = await setup(page, { editorApi: disk.api })
  const review = page.getByTestId('coding-file-review')
  const save = page.getByTestId('agentes-coding-save')
  const compare = page.getByRole('button', { name: 'Comparar versiones' })
  await openFile(page)
  await replaceEditor(page, 'module.exports = 77;\n')
  await writeFile(disk.file, remote)
  await save.click()
  await compare.click()
  await expect(review).toBeVisible()
  await expect(review.locator('.monaco-diff-editor').first()).toBeVisible({ timeout: 30_000 })
  await expect(review).toContainText('revisión manual')
  await expect(review.getByRole('button', { name: 'Combinar en borrador' })).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('editor-manual-mobile.png') })
  await review.getByRole('button', { name: 'Volver sin cambios' }).click()
  await expect(page.locator('.monaco-editor').first()).toContainText('77')
  await compare.click()
  const useProject = review.getByRole('button', { name: 'Usar proyecto' })
  page.once('dialog', dialog => dialog.dismiss())
  await useProject.click()
  await expect(review).toBeVisible()
  page.once('dialog', dialog => dialog.accept())
  await useProject.click()
  await expect(page.locator('.monaco-editor').first()).toContainText('99')
  await expect(save).toBeDisabled()
  expect(state.requests.filter(req => req.startsWith('PUT '))).toHaveLength(1)
  expect(await readFile(disk.file, 'utf8')).toBe(remote)
  expect(state.errors).toEqual([])
})

for (const [width, dark] of [[1518, false], [1280, true], [320, false]] as const) {
  test('path picker protects live drafts and distinguishes repeated file names at ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 720 : 960 })
    await page.addInitScript(theme => localStorage.setItem('theme', theme), dark ? 'dark' : 'light')
    const state = await setup(page)
    const ide = page.getByTestId('agentes-coding-ide')
    const tree = page.getByTestId('agentes-coding-file-tree')
    const toggle = ide.getByRole('button', { name: /(?:Mostrar|Ocultar) explorador de archivos/ })
    const launch = ide.getByRole('button', { name: 'Abrir archivo por nombre' })
    const quick = page.getByTestId('coding-quick-open')
    const query = quick.getByRole('combobox')
    const fileRequests = () => state.requests.filter(r => r.endsWith('/code-project/file'))
    Object.assign(state.files, {
      'src/api/index.ts': 'export const api = 71',
      'src/ui/index.ts': [
        'type Proyecto = { titulo: string, visitas: number }',
        '',
        'const proyectos: Proyecto[] = [',
        '  { titulo: "Notas", visitas: 185 },',
        '  { titulo: "Galería", visitas: 204 },',
        '  { titulo: "Clima", visitas: 122 },',
        ']',
        '',
        'export function resumen() {',
        '  return proyectos',
        '    .filter(item => item.visitas > 100)',
        '    .map(item => item.titulo)',
        '}',
        '',
      ].join('\n'),
      'src/ui/styles.css': 'body { color: #000 }',
      'index.html': '<main>Galería</main>',
      'tsconfig.json': '{}',
      'README.md': '# Prueba',
    })
    await expect(tree.getByText('app.js')).toBeVisible()
    await page.getByTestId('agentes-coding-refresh-files').click()
    await expect(tree.getByText('index.ts', { exact: true })).toHaveCount(2)
    await openFile(page)
    await replaceEditor(page, 'module.exports = 42;')
    await expect(page.getByTestId('agentes-coding-save')).toBeEnabled()
    const dialogs: string[] = []
    let switchApproved = false
    page.on('dialog', async dialog => {
      dialogs.push(dialog.message())
      if (switchApproved) await dialog.accept()
      else await dialog.dismiss()
    })
    // Start with a dirty editor to distinguish local filtering from file I/O.
    await page.keyboard.press(dark ? 'Meta+p' : 'Control+p')
    await expect(query).toBeFocused({ timeout: 5000 })
    await query.fill('app.js')
    await query.press('Enter')
    await expect(quick).toHaveCount(0)
    expect(dialogs).toEqual([])
    const before = fileRequests()
    expect(before).toHaveLength(1)
    await launch.click()
    await query.fill('archivo[.js')
    await expect(quick.getByText('Ningún archivo coincide con la búsqueda.')).toBeVisible()
    await query.press('Enter')
    await query.fill('index.ts')
    await expect(quick.getByRole('option')).toHaveText(['src/api/index.ts', 'src/ui/index.ts'])
    await query.press('ArrowDown')
    await expect(quick.getByRole('option', { selected: true })).toHaveText('src/ui/index.ts')
    await quick.evaluate(async node => Promise.allSettled(node.getAnimations().map(animation => animation.finished)))
    await page.screenshot({ path: info.outputPath('code-paths-' + width + '.png') })
    await query.press('Escape')
    await expect(quick).toHaveCount(0)
    await expect(launch).toBeFocused()
    await launch.click()
    await query.fill('api index')
    await query.press('Enter')
    await expect(quick).toHaveCount(0)
    expect(dialogs).toEqual([expect.stringContaining('cambios sin guardar')])
    await expect(ide.locator('.view-lines').first()).toContainText('42')
    expect(fileRequests()).toEqual(before)
    switchApproved = true
    await launch.click()
    await query.fill('index.ts')
    await query.press('ArrowUp')
    await query.press('Enter')
    await expect(ide.locator('.view-lines').first()).toContainText('Galería')
    expect(dialogs).toHaveLength(2)
    await expect(tree.locator('[aria-current=page]')).toHaveAttribute('title', 'src/ui/index.ts')
    await expect(ide.getByTestId('coding-path')).toHaveAttribute('title', 'src/ui/index.ts')
    await expect(ide.locator('.monaco-editor').first()).toHaveClass(dark ? /vs-dark/ : /\bvs\b(?!-dark)/)
    expect(state.files['app.js']).toBe('module.exports = 1;\n')
    expect(fileRequests()).toEqual([...before, 'GET /codex/projects/code-project/file'])
    const editorWidth = async () => (await ide.locator('.monaco-editor').first().boundingBox())!.width
    const narrow = await editorWidth()
    await toggle.click()
    await expect(tree).toBeHidden()
    await expect.poll(editorWidth).toBeGreaterThan(narrow + 50)
    await expect(ide.locator('.view-lines').first()).toContainText('Galería')
    await expect(ide.evaluate(el => el.scrollWidth - el.clientWidth)).resolves.toBeLessThanOrEqual(1)
    await expect(page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).resolves.toBeLessThanOrEqual(1)
    if (width > 500) await toggle.click()
    await page.screenshot({ path: info.outputPath('coding-editor-' + width + '.png') })
    if (width <= 500) await toggle.click()
    await expect(tree).toBeVisible()
    await tree.locator('summary').filter({ hasText: 'ui' }).click()
    await expect(tree.locator('[aria-current=page]')).toBeHidden()
    await tree.locator('summary').filter({ hasText: 'ui' }).click()
    await expect(tree.locator('[aria-current=page]')).toBeVisible()
    expect(state.errors).toEqual([])
  })
}

test('mobile pane controls fit with or without the tree and creating a file is explicit', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 740 })
  const state = await setup(page)
  const ide = page.getByTestId('agentes-coding-ide')
  await openFile(page)
  const tree = page.getByTestId('agentes-coding-file-tree')
  const check = async () => {
    const first = ide.getByTestId('agentes-coding-pane-editor')
    await expect.poll(() => first.evaluate(el => el.parentElement!.scrollWidth - el.parentElement!.clientWidth),
      { timeout: 1500 }).toBeLessThanOrEqual(1)
    const { x, width } = (await ide.boundingBox())!
    for (const label of ['Editor', 'Diferencias', 'Cambios', 'Terminal', 'Vista previa']) {
      const button = ide.getByRole('button', { name: label, exact: true })
      const area = (await button.boundingBox())!
      expect(area.x).toBeGreaterThanOrEqual(x)
      expect(area.x + area.width).toBeLessThanOrEqual(x + width)
      expect(area.width).toBeGreaterThan(30)
      expect(area.height).toBeGreaterThan(32)
    }
  }
  await check()
  const add = tree.getByRole('button', { name: 'Nuevo archivo' })
  const path = tree.getByRole('textbox', { name: 'Ruta del archivo' })
  await add.click()
  await expect(path).toBeFocused()
  await path.fill('app.js')
  await path.press('Enter')
  await expect(ide.getByRole('alert')).toContainText('Ese archivo ya existe')
  expect(state.files['app.js']).toBe('module.exports = 1;\n')
  await path.press('Escape')
  await expect(add).toBeFocused()
  expect(state.requests.filter(r => r.startsWith('PUT'))).toEqual([])
  await add.click()
  await expect(path).toHaveValue('')
  await path.fill('src/entrada.ts')
  await path.press('Enter')
  await expect(page.getByTestId('coding-path')).toHaveAttribute('title', 'src/entrada.ts')
  expect(state.files['src/entrada.ts']).toBe('')
  expect(state.requests.filter(r => r === 'PUT /codex/projects/code-project/file')).toHaveLength(1)
  await expect(path).toBeHidden()
  await page.screenshot({ path: info.outputPath('coding-new-320.png') })
  await ide.getByRole('button', { name: 'Ocultar explorador de archivos' }).click()
  await check()
  await ide.getByRole('button', { name: 'Diferencias', exact: true }).click()
  await check()
  await expect(ide.locator('.monaco-diff-editor').first()).toBeVisible({ timeout: 30_000 })
  await ide.getByRole('button', { name: 'Editor', exact: true }).click()
  await expect(ide.locator('.monaco-editor').first()).toBeVisible()
  expect(state.errors).toEqual([])
})

diskTest('Git listing preserves Unicode file identity from picker through save on disk', async ({ page, request, disk }) => {
  const folder = join(disk.file, '..', 'análisis')
  await mkdir(folder)
  const target = join(folder, 'Ñandú 2026.ts')
  const other = join(folder, 'Nandu 2026.ts')
  const original = 'export const resumen = 277;\n'
  const control = 'export const resumen = 811;\n'
  await writeFile(target, original)
  await writeFile(other, control)
  // Git can also contain line breaks or invisible margins. Neither must turn
  // into a second fake path or resolve to its trimmed sibling.
  await writeFile(join(folder, 'salto\nfantasma.ts'), control)
  await writeFile(join(folder, 'invisible.ts '), control)
  const url = disk.api + '/codex/projects/code-project/files'
  const headers = { 'x-editor-fixture': 'code-user' }
  const listing = await request.get(url, { headers })
  expect(listing.status()).toBe(200)
  expect((await listing.json()).files).toEqual(['análisis/Nandu 2026.ts', 'análisis/Ñandú 2026.ts'])
  expect(listing.headers()['cache-control']).toBe('no-store')
  const state = await setup(page, { editorApi: disk.api })
  const ide = page.getByTestId('agentes-coding-ide')
  await ide.getByRole('button', { name: 'Abrir archivo por nombre' }).click()
  const filter = page.getByTestId('coding-quick-open').getByRole('combobox')
  await filter.fill('n\u0303andu\u0301')
  await expect(page.getByTestId('coding-quick-open').getByRole('option')).toHaveText('análisis/Ñandú 2026.ts')
  await filter.press('Enter')
  await expect(ide.getByTestId('coding-path')).toHaveAttribute('title', 'análisis/Ñandú 2026.ts')
  // The first file selected via the picker loads Monaco just like openFile().
  await expect(ide.locator('.monaco-editor').first()).toBeVisible({ timeout: 30_000 })
  await expect(ide.locator('.view-lines').first()).toContainText('277')
  const next = 'export const resumen = 408;\n'
  await replaceEditor(page, next)
  await page.getByTestId('agentes-coding-save').click()
  await expect.poll(() => readFile(target, 'utf8')).toBe(next)
  expect(await readFile(other, 'utf8')).toBe(control)
  expect(state.requests.filter(req => req.startsWith('PUT '))).toHaveLength(1)
  expect(state.errors).toEqual([])
})
