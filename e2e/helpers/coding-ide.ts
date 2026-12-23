import { expect, test, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { fork } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// Chat and account are simulated. Supplying editorApi routes only editor
// operations to Express. projectLookup adds the real project and chat lookup.
export async function setup(page: Page, opts: { editorApi?: string; projectLookup?: boolean; bound?: boolean; access?: boolean; fresh?: boolean; menu?: boolean; twoProjects?: boolean; open?: boolean; otherUnbound?: boolean; autoPreview?: boolean; previewReady?: boolean } = {}) {
  const user = { id: 'code-user', name: 'Valeria', email: 'qa@example.com', plan: 'PRO', isAdmin: true }
  const chat = { userId: user.id, id: 'code-chat', title: 'Mi aplicación', model: 'grok-4.6', messages: [], createdAt: '2026-09-21T00:00:00Z', updatedAt: '2026-09-21T00:00:00Z' }
  const otherChat = { ...chat, id: 'other-chat', title: 'Otra aplicación' }
  const project = { id: 'code-project', name: 'Mi aplicación', status: 'ready', chatId: chat.id, workspacePath: null, previewUrl: null, error: null }
  const otherProject = { ...project, id: 'other-project', chatId: otherChat.id, name: otherChat.title }
  const revisionOf = (content: string) => createHash('sha256').update(content, 'utf8').digest('hex')
  const files: Record<string, string> = { 'app.js': 'module.exports = 1;\n' }
  const otherFiles: Record<string, string> = { 'app.js': 'module.exports = 9;\n' }
  const generated: any[] = [], requests: string[] = [], errors: string[] = [], loginHandoffRequests: string[] = []
  let bound = opts.bound !== false, createdChat = !opts.fresh
  let previewReady = Boolean(opts.previewReady)
  const previewDocument = { title: "Mi aplicación" }
  const previewPath = "/api/codex/projects/code-project/preview/qa-token/app/"
  const previewState = () => ({ project: project.id, ready: previewReady, running: previewReady, basePath: previewPath })
  page.on('pageerror', e => errors.push(e.stack || e.message))
  await page.addInitScript(() => {
    if (window.self !== window.top) return
    localStorage.setItem('auth-token', 'coding-test')
    localStorage.setItem('selectedModel', 'grok-4.6')
  })
  await page.route('**/api/**', async route => {
    const req = route.request(), url = new URL(req.url()), p = url.pathname.replace(/^\/api/, '')
    requests.push(`${req.method()} ${p}`)
    if (p === '/agent-computer/login-handoff') loginHandoffRequests.push(`${req.method()} ${p}${url.search}`)
    const projectRead = opts.projectLookup && req.method() === "GET" &&
      (p === "/codex/projects/by-chat/code-chat" || p === "/codex/projects")
    if (opts.editorApi && (projectRead || /^\/codex\/projects\/code-project\/(file|files|exec|editor\/search)$/.test(p))) {
      if (!['localhost', '127.0.0.1'].includes(url.hostname)) return route.abort()
      return route.continue({
        url: opts.editorApi + p + url.search,
        headers: { 'x-editor-fixture': user.id, 'content-type': 'application/json', origin: url.origin },
      })
    }
    const workspaceFiles = p.includes('/other-project/') ? otherFiles : files
    let body: unknown = {}, status = 200
    if (p === '/auth/me') body = { user }
    else if (p === '/health') body = { status: 'healthy' }
    else if (p === '/users/me/notifications') body = { items: [], unreadCount: 0 }
    else if (p === '/cowork/approvals') body = { approvals: [] }
    else if (p === '/ai/models') body = { models: [{ id: 'grok-test', name: 'grok-4.6', displayName: 'Grok 4.6', provider: 'xAI', type: 'TEXT', isActive: true }] }
    else if (p === '/payments/subscription') body = { plan: 'PRO', status: 'active', apiUsage: 0, monthlyLimit: 100000 }
    else if (p === '/chats') { if (req.method() === 'POST') { createdChat = true; body = { chat } } else { const chats = createdChat ? (opts.twoProjects ? [chat, otherChat] : [chat]) : []; body = { chats, pagination: { page: 1, total: chats.length, pages: 1 } } } }
    else if (p === `/chats/${chat.id}`) body = { chat }
    else if (opts.twoProjects && p === `/chats/${otherChat.id}`) body = { chat: otherChat }
    else if (p.endsWith('/messages') && req.method() === 'POST') body = { message: { ...req.postDataJSON(), id: `msg-${requests.length}`, chatId: chat.id, timestamp: new Date().toISOString() } }
    else if (p === '/codex/health') body = { ok: true, enabled: true }
    else if (p === '/codex/access') body = { ok: true, enabled: true, canRun: opts.access !== false }
    else if (p === '/codex/projects') body = { projects: bound ? (opts.twoProjects && !opts.otherUnbound ? [project, otherProject] : [project]) : [] }
    else if (p === `/codex/projects/by-chat/${chat.id}`) {
      if (req.method() === 'POST') bound = true
      body = { project: bound ? project : null, chatId: chat.id }
    }
    else if (opts.twoProjects && p === `/codex/projects/by-chat/${otherChat.id}`) body = { project: opts.otherUnbound ? null : otherProject, chatId: otherChat.id }
    else if (p === '/codex/projects/code-project/files' || (opts.twoProjects && p === '/codex/projects/other-project/files')) {
      if (req.method() === 'POST') { for (const f of req.postDataJSON().files) workspaceFiles[f.path] = f.content; body = { ok: true, written: req.postDataJSON().files.length } }
      else body = { files: Object.keys(workspaceFiles) }
    }
    else if (p === '/codex/projects/code-project/file' || (opts.twoProjects && p === '/codex/projects/other-project/file')) {
      if (req.method() === 'PUT') {
        const input = req.postDataJSON(), prior = workspaceFiles[input.path]
        const actualRevision = prior === undefined ? null : revisionOf(prior)
        if (input.expectedRevision !== actualRevision) {
          status = 409; body = { error: 'file_conflict' }
        } else {
          workspaceFiles[input.path] = input.content
          body = { ok: true, path: input.path, revision: revisionOf(input.content), sizeBytes: Buffer.byteLength(input.content), written: 1, truncated: false, readOnly: false }
        }
      } else {
        const path = url.searchParams.get('path')!, content = workspaceFiles[path]
        body = { ok: true, path, content, revision: revisionOf(content), sizeBytes: Buffer.byteLength(content), truncated: false, readOnly: false }
      }
    }
    else if (p === '/codex/projects/code-project/exec') body = { ok: false, exitCode: 1, stdout: '', stderr: 'Prueba fallida: esperado 2' }
    else if (p === '/codex/projects/code-project/preview/start') { previewReady = true; body = { basePath: previewPath, devUrl: previewPath, previewUrl: previewPath, previewStatus: previewState() } }
    else if (p === '/codex/projects/code-project/preview/status') body = previewState()
    else if (p === '/codex/projects/code-project/preview/stop') { previewReady = false; body = { ok: true } }
    else if (p === '/codex/projects/code-project/preview/qa-token/app/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<h1>${previewDocument.title}</h1>` })
    else if (p === '/ai/generate') {
      const input = req.postDataJSON()
      generated.push(input)
      let workspaceFrame = ''
      if (input.codingWorkspace) {
        bound = true
        if (opts.fresh) project.name = 'Café Aurora'
        files['app.js'] = 'module.exports = 2;\n'
        workspaceFrame = `data: ${JSON.stringify({ type: 'coding_workspace', chatId: input.chatId, projectId: project.id, projectName: project.name })}\n\n`
        if (opts.autoPreview) {
          previewReady = true
          workspaceFrame += `data: ${JSON.stringify({ type: 'coding_preview_ready', chatId: input.chatId, projectId: project.id })}\n\n`
        }
      }
      const content = input.codeReviewProjectId
        ? 'La expresión asigna 31 a la constante suma. El comentario no afecta a su valor.'
        : 'Actualicé app.js y comprobé el resultado.'
      return route.fulfill({ contentType: 'text/event-stream', body: `${workspaceFrame}data: ${JSON.stringify({ content })}\n\ndata: [DONE]\n\n` })
    }
    return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
  })
  await page.route('**/qa-code-preview', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<h1>Mi aplicación</h1>' }))
  const legacyLink = opts.menu === false
  await page.goto(opts.fresh ? '/agentes' : `/agentes?id=code-chat${legacyLink ? '&code=1' : ''}`, { waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-testid=chat-composer-surface]:visible').last()).toBeVisible({ timeout: 90_000 })
  if (opts.open === false || opts.fresh) return { files, otherFiles, generated, requests, errors, previewDocument, loginHandoffRequests }
  if (!legacyLink) {
    await expect(page.getByTestId('chat-code-button')).toBeVisible({ timeout: 90_000 })
    await page.getByTestId('chat-code-button').click()
  }
  if (opts.access === false) {
    await expect(page.getByTestId('chat-coding-panel-status')).toContainText('Solicita acceso al administrador', { timeout: 90_000 })
  } else {
    // Wait for the requested surface, not the composer briefly painted before
    // the query-string effect opens the full-screen workspace on mobile.
    await expect(page.getByTestId('agentes-coding-ide')).toBeVisible({ timeout: 90_000 })
  }
  if ((page.viewportSize()?.width ?? 1440) < 768) {
    await expect(page.getByTestId('chat-composer-surface')).toBeHidden()
  } else {
    await expect(page.locator('[data-testid=chat-composer-surface]:visible').last()).toBeVisible({ timeout: 90_000 })
  }
  return { files, otherFiles, generated, requests, errors, previewDocument, loginHandoffRequests }
}

export async function openFile(page: Page) {
  await page.getByRole('button', { name: 'app.js', exact: true }).click()
  await expect(page.locator('.monaco-editor').first()).toBeVisible({ timeout: 30_000 })
}

export async function replaceEditor(page: Page, text: string) {
  await page.locator('.monaco-editor .view-lines').first().click()
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText(text)
}

type EditorDisk = { api: string; file: string }
export const diskTest = test.extend<{ disk: EditorDisk }>({
  disk: async ({}, run) => {
    // The Git fixture deliberately contains filenames that are invalid artifact
    // paths. Keep the disposable repository out of the Playwright report.
    const dir = await mkdtemp(join(await realpath(tmpdir()), 'sira-editor-e2e-'))
    const child = fork(resolve('backend/tests/helpers/workspace-editor.cjs'), [], {
      cwd: dir, env: { NODE_ENV: 'test', CODEX_AGENT_V2: '1' }, execArgv: ['--require', resolve('scripts/workspace-qa/loopback.cjs')],
    })
    try {
      const { port, root } = await new Promise<{ port: number; root: string }>((ready, reject) => {
        child.once('message', (data: { port: number; root: string }) => ready(data))
        child.once('error', reject)
        child.once('exit', () => reject(new Error('El servidor local de archivos terminó antes de tiempo')))
      })
      expect(root.startsWith(join(dir, 'workspace-'))).toBe(true)
      await run({ api: 'http://127.0.0.1:' + port + '/api', file: join(root, 'app.js') })
    } finally {
      if (child.connected) child.disconnect()
      if (child.exitCode == null) child.kill()
      await rm(dir, { recursive: true, force: true, maxRetries: 3 })
    }
  },
})
