import { expect, test, type Page } from '@playwright/test'

test.use({
  launchOptions: {
    ...(process.env.SIRA_TEST_CHROMIUM ? { executablePath: process.env.SIRA_TEST_CHROMIUM } : {}),
    args: [
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
      '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    ],
  },
  locale: 'es-PE', viewport: { width: 1200, height: 698 },
})
test.describe.configure({ timeout: 120_000 })

function wav(seconds: number) {
  const data = Buffer.alloc(44 + seconds * 16000 * 2)
  data.write('RIFF'); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8)
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22)
  data.writeUInt32LE(16000, 24); data.writeUInt32LE(32000, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34)
  data.write('data', 36); data.writeUInt32LE(data.length - 44, 40)
  return { name: 'muestra.wav', mimeType: 'audio/wav', buffer: data }
}

async function setup(page: Page, ready = true) {
  const errors: string[] = []
  const clones: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => { if(m.type() === 'error') errors.push(m.text()) })
  await page.addInitScript(() => {
    localStorage.setItem('auth-token', 'voice-layout-test')
    localStorage.setItem('sira:composer:voice:model', 'ElevenLabs')
  })
  const user = { id: 'voice-test', name: 'Valeria', email: 'qa@example.com', plan: 'PRO', isAdmin: false }
  const chat = { id: 'voice-chat', title: 'Voz', model: 'deepseek-v4-flash', messages: [], createdAt: '2026-09-20T00:00:00Z', updatedAt: '2026-09-20T00:00:00Z' }
  let voices: unknown[] = []
  await page.route('**/api/**', async route => {
    const req = route.request(), path = new URL(req.url()).pathname.replace(/^\/api/, '')
    let body: unknown = {}
    if (path === '/auth/me') body = { user }
    else if (path === '/users/me/notifications') body = { items: [], unreadCount: 0 }
    else if (path === '/cowork/approvals') body = { approvals: [] }
    else if (path === '/health') body = { status: 'healthy' }
    else if (path === '/ai/models') body = { models: [{ id: 'm1', name: 'deepseek-v4-flash', displayName: 'DeepSeek V4 Flash', provider: 'DeepSeek', type: 'TEXT', isActive: true }, { id: 'a2', name: 'ElevenLabs', displayName: 'ElevenLabs', provider: 'ElevenLabs', type: 'AUDIO', isActive: true }, { id: 'a1', name: 'sira-voz', displayName: 'Sira Voz', provider: 'VoiceStudio', type: 'AUDIO', isActive: true }] }
    else if (path === '/payments/subscription') body = { plan: 'PRO', status: 'active', apiUsage: 0, monthlyLimit: 100000 }
    else if (path === '/chats') body = req.method() === 'POST' ? { chat } : { chats: [], pagination: { page: 1, total: 0, pages: 0 } }
    else if (path === '/voice-studio/status') body = { ok: ready, configured: true, status: ready ? 'ready' : 'unreachable', limits: { maxVoices: 30 } }
    else if (path === '/voice-studio/voices') body = { voices }
    else if (path === '/voice-studio/jobs') body = { jobs: [] }
    else if (path === '/voice-studio/voices/clone') {
      clones.push(req.postData() || '')
      const voice = { id: 'cloned-1', name: 'Mi muestra', language: 'Spanish' }
      voices = [voice]; body = { voice }
    }
    else if (path === '/elevenlabs/voices') body = { voices: ['Valor', 'Jane', 'Will', 'Elariel X', 'Hannibal'].map((name, i) => ({ voiceId: `catalog-${i}`, name, category: 'Narración', description: 'Voz natural y clara' })) }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  })
  await page.goto('/agentes', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-testid="chat-composer-surface"]:visible').last()).toBeVisible({ timeout: 90_000 })
  if ((page.viewportSize()?.width || 0) >= 768) await page.keyboard.press('Control+b')
  const plus = page.getByRole('button', { name: 'Adjuntar archivos y herramientas' })
  // Next's development indicator overlaps the bottom-left composer on small screens.
  // Exercise the real keyboard path (no forced click / hidden app overlay).
  if ((page.viewportSize()?.width || 0) < 768) { await plus.focus(); await plus.press('Enter') }
  else await plus.click({ timeout: 10000 })
  await page.getByRole('menuitem', { name: /Texto a voz/ }).click()
  await expect(page.getByTestId('voice-create-panel')).toBeVisible()
  return { errors, clones }
}

async function instant(page: Page) {
  await page.getByTestId('voice-clone-instant').click()
  await expect(page.getByTestId('voice-sample-dropzone')).toBeVisible()
}

test('reference states: sidebar + composer, central upload, close and reopen without modal', async ({ page }, info) => {
  const { errors } = await setup(page)
  const panelBox = await page.getByTestId('voice-create-panel').boundingBox()
  const composerBox = await page.locator('[data-testid=chat-composer-surface]:visible').last().boundingBox()
  expect(composerBox!.x + composerBox!.width).toBeLessThanOrEqual(panelBox!.x)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByPlaceholder('Escribe el texto que quieres convertir en voz')).toBeVisible()
  await page.mouse.move(600, 80)
  await expect(page.getByRole('menu')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('voice-panel.png') })
  await instant(page)
  await expect(page.getByTestId('voice-create-panel')).toBeVisible()
  expect((await page.getByTestId('voice-sample-dropzone').boundingBox())!.width).toBeLessThanOrEqual(560)
  await expect(page.getByRole('button', { name: 'Siguiente', exact: true })).toBeDisabled()
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('voice-upload.png') })
  await page.getByRole('button', { name: 'Cerrar creación de voz' }).click()
  await expect(page.getByTestId('voice-clone-workspace')).toHaveCount(0)
  await page.getByRole('button', { name: 'Cerrar panel de voz' }).click()
  await page.getByRole('button', { name: 'Crear voz', exact: true }).click()
  await expect(page.getByTestId('voice-create-panel')).toBeVisible()
  expect(errors).toEqual([])
})

test('decodes real WAV duration, blocks short audio, accepts 10 seconds and creates through authenticated API', async ({ page }) => {
  const { errors, clones } = await setup(page)
  await instant(page)
  const input = page.getByTestId('voice-sample-input'), next = page.getByRole('button', { name: 'Siguiente', exact: true })
  await input.setInputFiles(wav(9))
  await expect(page.getByTestId('voice-clone-workspace').getByRole('alert')).toContainText('al menos 10 segundos')
  await expect(next).toBeDisabled()
  await input.setInputFiles(wav(10))
  await expect(next).toBeEnabled()
  await next.click()
  const submit = page.getByTestId('voice-clone-details').getByRole('button', { name: 'Crear voz', exact: true })
  await expect(submit).toBeDisabled()
  await page.getByLabel('Nombre', { exact: true }).fill('Mi muestra')
  await page.getByRole('checkbox').check()
  await submit.click()
  await expect(page.getByTestId('voice-clone-workspace')).toHaveCount(0)
  await expect(page.getByTestId('voice-create-panel')).toContainText('Mi muestra')
  expect(clones).toHaveLength(1)
  expect(await page.evaluate(() => localStorage.getItem('sira:composer:voice:model'))).toBe('ElevenLabs')
  expect(clones[0]).toContain('muestra.wav')
  expect(errors).toEqual([])
})

test('rejects oversized, unsupported, undecodable and overlong samples', async ({ page }) => {
  await setup(page); await instant(page)
  const input = page.getByTestId('voice-sample-input')
  for (const [file, error] of [
    [{ name: 'large.wav', mimeType: 'audio/wav', buffer: Buffer.alloc(10 * 1024 * 1024 + 1) }, 'supera los 10 MB'],
    [{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('text') }, 'archivo de audio o video'],
    [{ name: 'invalid.wav', mimeType: 'audio/wav', buffer: Buffer.from('not audio') }, 'No se pudo leer'],
    [wav(21), 'entre 10 y 20 segundos'],
  ] as const) {
    await input.setInputFiles(file)
    await expect(page.getByTestId('voice-clone-workspace').getByRole('alert')).toContainText(error)
    await expect(page.getByRole('button', { name: 'Siguiente', exact: true })).toBeDisabled()
  }
})

test('unavailable cloning service cannot submit or silently switch provider', async ({ page }) => {
  const { clones } = await setup(page, false); await instant(page)
  await page.getByTestId('voice-sample-input').setInputFiles(wav(10))
  await page.getByRole('button', { name: 'Siguiente', exact: true }).click()
  await page.getByLabel('Nombre', { exact: true }).fill('Mi muestra')
  await page.getByRole('checkbox').check()
  await expect(page.getByTestId('voice-clone-details')).toContainText('no está disponible')
  await expect(page.getByTestId('voice-clone-details').getByRole('button', { name: 'Crear voz' })).toBeDisabled()
  expect(clones).toHaveLength(0)
})

test('microphone rejection leaves file upload usable', async ({ page, context }) => {
  await context.clearPermissions()
  await page.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Micrófono denegado', 'NotAllowedError') } })
  await page.addInitScript(() => {
    const getMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); (window as any).__voiceStreams = []
    navigator.mediaDevices.getUserMedia = async constraints => { const stream = await getMedia(constraints); (window as any).__voiceStreams.push(stream); return stream }
  })
  await setup(page); await instant(page)
  await page.getByRole('button', { name: 'Grabar audio', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Grabar audio', exact: true })).toBeEnabled()
  await page.getByTestId('voice-sample-input').setInputFiles(wav(10))
  await expect(page.getByRole('button', { name: 'Siguiente', exact: true })).toBeEnabled()
})

test('professional cloning keeps 30 minute minimum and other studio tools remain reachable', async ({ page }) => {
  await setup(page)
  await page.getByTestId('voice-clone-professional').click()
  await expect(page.getByTestId('voice-clone-workspace')).toContainText('Se requieren 30 minutos')
  await expect(page.getByRole('button', { name: 'Siguiente', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Cerrar creación de voz' }).click()
  await page.getByText('Más herramientas de voz').click()
  await page.getByRole('button', { name: 'Transcribir', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.getByTestId('voice-studio-tab-voices').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByTestId('voice-create-panel')).toBeVisible()
})

test('mobile flow scrolls, has no horizontal overflow, and returns to voice choices', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const result = await setup(page); await instant(page)
  expect(result.errors).toEqual([])
  await expect(page.getByTestId('voice-create-panel')).toBeHidden()
  await page.getByRole('button', { name: 'Siguiente', exact: true }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('voice-mobile.png') })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.getByRole('button', { name: 'Cerrar creación de voz' }).click()
  await expect(page.getByTestId('voice-create-panel')).toBeVisible()
})

type VoiceFixture = Window & {
  observedTracks: MediaStreamTrack[]
  recorderStops: number
  recordedChunks: number
  rejectFirst?: () => void
}

// Chromium supplies the synthetic audio device. Observe actual recorder and
// track events, including when the dialog closes in the middle of a recording.
async function observeRecorder(page: Page, holdFirst = false) {
  await page.addInitScript(hold => {
    const state = window as unknown as VoiceFixture
    state.observedTracks = []
    state.recorderStops = 0
    state.recordedChunks = 0
    const getMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    let pending = hold
    navigator.mediaDevices.getUserMedia = async constraints => {
      if (pending) {
        pending = false
        return new Promise<MediaStream>((_, reject) => {
          state.rejectFirst = () => reject(new DOMException('Previous request denied', 'NotAllowedError'))
        })
      }
      const stream = await getMedia(constraints)
      state.observedTracks.push(...stream.getAudioTracks())
      return stream
    }
    const start = MediaRecorder.prototype.start
    MediaRecorder.prototype.start = function (interval?: number) {
      this.addEventListener('dataavailable', e => { if (e.data.size) state.recordedChunks++ })
      this.addEventListener('stop', () => state.recorderStops++, { once: true })
      start.call(this, interval)
    }
  }, holdFirst)
}

const trackStates = (page: Page) => page.evaluate(() => {
  const state = window as unknown as VoiceFixture
  return { tracks: state.observedTracks.map(t => t.readyState), stopped: state.recorderStops }
})

test('records through real MediaRecorder, then releases the microphone on close', async ({ page }) => {
  await observeRecorder(page)
  const { clones, errors } = await setup(page)
  await instant(page)
  const start = page.getByRole('button', { name: 'Grabar audio', exact: true })
  const stop = page.getByRole('button', { name: /Grabando…/ })
  const close = page.getByRole('button', { name: 'Cerrar creación de voz' })
  const next = page.getByRole('button', { name: 'Siguiente', exact: true })
  await start.click()
  await expect(stop).toBeVisible()
  expect(await trackStates(page)).toEqual({ tracks: ['live'], stopped: 0 })
  await expect(next).toBeDisabled()
  // The second counter is driven by requestAnimationFrame. Under load a
  // frame or Playwright poll may skip "10s"; insist on a valid 10–19 s.
  await expect(stop).toHaveAccessibleName(/^Grabando… 1\ds \/ 20s · Detener$/, { timeout: 20_000 })
  await expect(page.getByText('Duración válida', { exact: true })).toBeVisible()
  await stop.click()
  await expect(next).toBeEnabled()
  await expect.poll(() => trackStates(page)).toEqual({ tracks: ['ended'], stopped: 1 })
  await close.click()
  await instant(page)
  await expect(start).toBeVisible()
  const chunks = () => page.evaluate(() => (window as unknown as VoiceFixture).recordedChunks)
  const before = await chunks()
  expect(before).toBeGreaterThan(0)
  await start.click()
  await expect.poll(chunks).toBeGreaterThan(before)
  expect(await trackStates(page)).toEqual({ tracks: ['ended', 'live'], stopped: 1 })
  await close.click()
  await expect.poll(() => trackStates(page)).toEqual({ tracks: ['ended', 'ended'], stopped: 2 })
  await instant(page)
  await expect(start).toBeEnabled()
  await expect(page.getByText(/grabacion\./)).toHaveCount(0)
  await expect(page.getByTestId('voice-clone-workspace').getByRole('alert')).toHaveCount(0)
  await expect(next).toBeDisabled()
  expect(clones).toEqual([])
  expect(errors).toEqual([])
})

test('the recorder stops even while the display counter is suspended', async ({ page }) => {
  await observeRecorder(page)
  const { clones, errors } = await setup(page)
  await instant(page)
  await page.evaluate(() => {
    const start = MediaRecorder.prototype.start
    MediaRecorder.prototype.start = function (interval?: number) {
      start.call(this, interval)
      // Simulate a background tab without virtualizing timers, the audio
      // device or the recorder. Restore frame delivery on the native event.
      const frame = window.requestAnimationFrame
      window.requestAnimationFrame = () => 0
      this.addEventListener('stop', () => { window.requestAnimationFrame = frame }, { once: true })
    }
  })
  await page.getByRole('button', { name: 'Grabar audio', exact: true }).click()
  await expect.poll(() => trackStates(page)).toEqual({ tracks: ['live'], stopped: 0 })
  await expect.poll(() => trackStates(page), { timeout: 28_000 }).toEqual({ tracks: ['ended'], stopped: 1 })
  await expect(page.getByRole('button', { name: 'Grabar audio', exact: true })).toBeEnabled()
  expect(await page.evaluate(() => (window as unknown as VoiceFixture).recordedChunks)).toBeGreaterThan(0)
  expect(clones).toEqual([])
  expect(errors).toEqual([])
})

test('a denied microphone request from a closed dialog cannot stop the new recording', async ({ page }) => {
  await observeRecorder(page, true)
  const { clones, errors } = await setup(page)
  const start = page.getByRole('button', { name: 'Grabar audio', exact: true })
  const close = page.getByRole('button', { name: 'Cerrar creación de voz' })
  await instant(page)
  await start.click()
  await page.waitForFunction(() => !!(window as unknown as VoiceFixture).rejectFirst)
  await close.click()
  await instant(page)
  await start.click()
  const chunks = () => page.evaluate(() => (window as unknown as VoiceFixture).recordedChunks)
  await expect.poll(chunks).toBeGreaterThan(0)
  expect(await trackStates(page)).toEqual({ tracks: ['live'], stopped: 0 })
  const before = await chunks()
  await page.evaluate(() => (window as unknown as VoiceFixture).rejectFirst!())
  await expect.poll(chunks).toBeGreaterThan(before)
  expect(await trackStates(page)).toEqual({ tracks: ['live'], stopped: 0 })
  await expect(page.getByRole('button', { name: /Grabando…/ })).toBeVisible()
  await close.click()
  await expect.poll(() => trackStates(page)).toEqual({ tracks: ['ended'], stopped: 1 })
  expect(clones).toEqual([])
  expect(errors).toEqual([])
})
