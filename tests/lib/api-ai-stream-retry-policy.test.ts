import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { apiClient as api } from '@/lib/api'
import { clearAuthenticatedFetchCsrfCache } from '@/lib/authenticated-fetch'
import {
  CONTEXT_OVERFLOW_MESSAGE,
  GENERATE_ERROR_COPY,
  GENERATE_FOLLOWER_CONNECT_MS,
  GENERATE_TOTAL_CONNECT_BUDGET_MS,
  RESTARTING_ACTIVITY,
  RESTART_MAX_WAIT_MS,
  TURN_IN_PROGRESS_ACTIVITY,
  TURN_IN_PROGRESS_MAX_WAIT_MS,
} from '@/lib/generate-retry-policy'
import { GENERATE_STREAM_CONNECT_MS } from '@/lib/sse-idle'
import { reportClientLog } from '@/lib/client-logs'
import { confirmedTurnPair } from '@/lib/chat/turn-review'
import { pendingTurnReplayState } from '@/lib/pending-messages'

vi.mock('@/lib/client-logs', () => ({
  reportClientLog: vi.fn(),
}))

const mockFetch = vi.fn()
globalThis.fetch = mockFetch as unknown as typeof fetch

const streamData = {
  provider: 'test-provider',
  model: 'test-model',
  prompt: 'hola',
  streamId: 'stream-policy',
}

function sseBody(payload: string) {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(payload))
      controller.close()
    },
  })
}

function sseResponse(content: string) {
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    body: sseBody(`data: ${JSON.stringify({ content })}\n\ndata: [DONE]\n\n`),
  }
}

function sseFrames(frames: Array<Record<string, unknown>>) {
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    body: sseBody(`${frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('')}data: [DONE]\n\n`),
  }
}

function interruptedAgent(type = 'tool_executing', cursor = '') {
  let sent = false
  return {
    ok: true, status: 200, headers: new Headers(cursor ? { 'X-Stream-Cursor': cursor } : {}),
    body: new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) { controller.error(new TypeError('socket closed')); return }
        sent = true
        const frame = { type, seq: 1, id: 'one', blockIndex: 1, name: 'write_file', permissionId: 'prompt' }
        controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(frame) + '\n\n'))
      },
    }),
  }
}

// A replica with a durable prefix but no live owner replays inclusively
// before closing with this frame. It deliberately sends no [DONE].
function replicaPending(prefix = '', details: Record<string, unknown> = {}) {
  const frame = { type: 'error', error: 'stream_resume_pending', ...details }
  return {
    ok: true, status: 200, headers: new Headers(),
    body: sseBody(`${prefix}data: ${JSON.stringify(frame)}\n\nevent: close\ndata: end\n\n`),
  }
}

const capPrefix = 'id: stream-a:4000\ndata: {"content":"borrador largo"}\n\n'
const capWarning = 'data: {"type":"stream_resume_degraded","reason":"chunk_cap"}\n\n'
const capTurn = { chatId: 'chat-a', idempotencyKey: 'turn-a' }
function persistedReply(chatId = 'chat-a', key = 'turn-a') {
  return {
    chat: { id: chatId, messages: [
      { role: 'USER', content: 'hola', metadata: { idempotencyKey: key } },
      { role: 'ASSISTANT', content: 'final', metadata: JSON.stringify({ idempotencyKey: key }) },
    ] },
  }
}

function jsonError(status: number, payload: Record<string, unknown> | null, headers: Record<string, string> = {}) {
  return new Response(payload ? JSON.stringify(payload) : '', {
    status,
    headers: { ...(payload ? { 'Content-Type': 'application/json' } : {}), ...headers },
  })
}

const isHealth = (url: unknown) => String(url).includes('/health/')
const generateCalls = () => mockFetch.mock.calls.filter(([url]) => !isHealth(url))
const healthCalls = () => mockFetch.mock.calls.filter(([url]) => isHealth(url))

async function run(options: Record<string, unknown> = {}, data: Record<string, unknown> = {}) {
  const chunks: string[] = []
  const onClose = vi.fn()
  const onError = vi.fn()
  const promise = api.generateAIStream(
    { ...streamData, ...data } as typeof streamData,
    (chunk) => chunks.push(chunk),
    onClose,
    onError,
    undefined,
    options,
  )
  await vi.runAllTimersAsync()
  await promise
  return { chunks, onClose, onError }
}

describe('generateAIStream retry policy', () => {
  let dispatchSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.useFakeTimers()
    mockFetch.mockReset()
    vi.clearAllMocks()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    // Bearer session: no CSRF preflight in these transport tests.
    api.setToken('bearer-policy')
    clearAuthenticatedFetchCsrfCache()
    dispatchSpy = vi.spyOn(window, 'dispatchEvent')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    api.setToken(null)
  })

  it('a receipt check with no body stays a single GET even on a successful status', async () => {
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(jsonError(200, { chat: { id: 'unexpected' } }))
    const check = api.getChat('chat-a', { cache: 'no-store', readOnly: true }).catch(() => null)
    await vi.runAllTimersAsync()
    expect((await check)?.chat).toBeUndefined()
    expect(mockFetch).toHaveBeenCalledOnce()
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toMatch(/\/chats\/chat-a$/)
    expect(init.method || 'GET').toBe('GET')
    expect(init.body).toBeUndefined()
  })

  it.each([401, 403, 503])('a receipt check cannot post a refresh or retry after %s', async status => {
    mockFetch.mockResolvedValueOnce(jsonError(status, { code: 'session_expired' }))
      .mockResolvedValueOnce(jsonError(200, { chat: { id: 'unexpected' } }))
    const failed = expect(api.getChat('chat-a', { readOnly: true })).rejects.toThrow()
    await vi.runAllTimersAsync()
    await failed
    expect(mockFetch).toHaveBeenCalledOnce()
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toMatch(/\/chats\/chat-a$/)
    expect(init.method || 'GET').toBe('GET')
    expect(init).toMatchObject({ cache: 'no-store', redirect: 'error' })
    expect(init.body).toBeUndefined()
  })

  it.each(['', '..', '../elsewhere', 'other#chat', 'chat?x=1', 'other%2fchat', 'other\\chat'])(
    'does not construct a lookup from a persisted path segment %s', async value => {
      await expect(api.getChat(value, { readOnly: true })).rejects.toThrow()
      expect(mockFetch).not.toHaveBeenCalled()
    })

  it.each([401, 429, 502, 503, 'network'])('submits a queued chat creation only once on %s', async failure => {
    const input = { title: 'Hola', model: streamData.model, idempotencyKey: 'chat-send-create' }
    if (failure === 'network') mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    else mockFetch.mockResolvedValueOnce(jsonError(Number(failure), { error: 'unavailable' }))
    mockFetch.mockResolvedValueOnce(jsonError(201, { chat: { id: 'duplicate' } }))
    const failed = expect(api.createChat(input, { fromComposerQueue: true })).rejects.toBeInstanceOf(Error)
    await vi.runAllTimersAsync()
    await failed
    expect(mockFetch).toHaveBeenCalledOnce()
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toMatch(/\/chats$/)
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
    expect(new Headers(init.headers).get('Idempotency-Key')).toBe(input.idempotencyKey)
    expect(JSON.parse(init.body)).toEqual(input)
  })

  it('does not synthesize a key to create a queued chat', async () => {
    await expect(api.createChat({ title: 'Hola', model: streamData.model }, { fromComposerQueue: true }))
      .rejects.toBeInstanceOf(Error)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('retains normal create-chat retry with a stable key outside the queue', async () => {
    const input = { title: 'Hola', model: streamData.model, idempotencyKey: 'chat-send-direct' }
    mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(jsonError(201, { chat: { id: 'chat-a' } }))
    const result = api.createChat(input)
    await vi.runAllTimersAsync()
    expect(await result).toMatchObject({ chat: { id: 'chat-a' } })
    expect(mockFetch.mock.calls.map(([, init]) => new Headers(init.headers).get('Idempotency-Key')))
      .toEqual([input.idempotencyKey, input.idempotencyKey])
  })

  it.each(['network', 'gateway', 'capacity', 'retryable-frame', 'invalid-cursor', 'no-answer', 'session-expired'])(
    'never repeats a fresh queued generation on %s', async failure => {
      if (failure === 'network') mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      if (failure === 'gateway') mockFetch.mockResolvedValueOnce(jsonError(502, null))
      if (failure === 'capacity') mockFetch.mockResolvedValueOnce(jsonError(429, { code: 'rate_limited' }))
      if (failure === 'no-answer') mockFetch.mockResolvedValueOnce(sseResponse(''))
      if (failure === 'session-expired') mockFetch.mockResolvedValueOnce(jsonError(401, { code: 'session_expired' }))
      if (failure === 'retryable-frame') mockFetch.mockResolvedValueOnce(sseFrames([
        { type: 'error', retryable: true, code: 'server_restarting', error: 'server_restarting' },
      ]))
      if (failure === 'invalid-cursor') mockFetch.mockResolvedValueOnce({
        ...sseResponse(''), body: sseBody('id: invalid\ndata: {"content":"Prefijo"}\n\n'),
      })
      mockFetch.mockImplementation(async () => sseResponse('DUPLICATE'))
      const tryRecoverPersistedTurn = vi.fn(async () => false)
      const { chunks, onClose, onError } = await run({ fromComposerQueue: true, tryRecoverPersistedTurn }, capTurn)
      expect(generateCalls()).toHaveLength(1)
      const [, init] = generateCalls()[0]
      expect(init.method).toBe('POST')
      expect(new Headers(init.headers).has('Last-Event-ID')).toBe(false)
      expect(JSON.parse(init.body)).toMatchObject(capTurn)
      expect(JSON.parse(init.body)).not.toHaveProperty('fromComposerQueue')
      expect(chunks.join('')).not.toContain('DUPLICATE')
      expect(onError.mock.calls[0][0]).toMatchObject({ retryable: false })
      expect(onClose).not.toHaveBeenCalled()
      if (failure === 'network') expect(tryRecoverPersistedTurn).toHaveBeenCalled()
    },
  )

  it('uses a history read after losing the initial queued ACK and never opens another generation', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(sseResponse('DUPLICATE'))
    const tryRecoverPersistedTurn = vi.fn(async () => true)
    const { chunks, onClose, onError } = await run({ fromComposerQueue: true, tryRecoverPersistedTurn }, capTurn)
    expect(tryRecoverPersistedTurn).toHaveBeenCalledOnce()
    expect(generateCalls()).toHaveLength(1)
    expect(chunks).toEqual([])
    expect(onClose).toHaveBeenCalledOnce()
    expect(onError).not.toHaveBeenCalled()
  })

  it('only POSTs a queued follow-up with its existing cursor, same chat, key and wire body', async () => {
    const first = 'id: claimed-stream:1\ndata: {"content":"inicio"}\n\n'
    mockFetch.mockResolvedValueOnce({ ...sseResponse(''), body: sseBody(first) })
      .mockResolvedValueOnce(replicaPending(first))
      .mockResolvedValueOnce({ ...sseResponse(''), body: sseBody(first + 'id: claimed-stream:2\ndata: {"content":" fin"}\n\ndata: [DONE]\n\n') })
    const { chunks, onClose, onError } = await run({ fromComposerQueue: true }, capTurn)
    const requests = generateCalls().map(([, init]) => init)
    expect(requests.map(init => init.method)).toEqual(['POST', 'POST', 'POST'])
    expect(requests.map(init => new Headers(init.headers).get('Last-Event-ID')))
      .toEqual([null, 'claimed-stream:1', 'claimed-stream:1'])
    expect(new Set(requests.map(init => init.body)).size).toBe(1)
    expect(JSON.parse(requests[0].body)).toMatchObject(capTurn)
    expect(chunks.join('')).toBe('inicio fin')
    expect(onClose).toHaveBeenCalledOnce()
    expect(onError).not.toHaveBeenCalled()
  })

  it('commits only the prefix and closes once if Stop reaches us but [DONE] is lost', async () => {
    const onTurnStopped = vi.fn()
    mockFetch.mockResolvedValueOnce({
      ...sseResponse(''),
      body: sseBody('data: {"content":"Prefijo "}\n\ndata: {"content":"ficticio"}\n\ndata: {"type":"turn_stopped","stoppedByUser":true}\n\n'),
    })
    const { chunks, onClose, onError } = await run({ onTurnStopped })
    expect(chunks.join('')).toBe('Prefijo ficticio')
    expect(onTurnStopped).toHaveBeenCalledOnce()
    expect(onClose).toHaveBeenCalledOnce()
    expect(onTurnStopped.mock.invocationCallOrder[0]).toBeLessThan(onClose.mock.invocationCallOrder[0])
    expect(onError).not.toHaveBeenCalled()
    expect(generateCalls()).toHaveLength(1)
  })

  it('rejects stop-like data in content and malformed flags without swallowing normal text', async () => {
    const onTurnStopped = vi.fn()
    mockFetch.mockResolvedValueOnce(sseFrames([
      { content: 'Generación detenida.' },
      { type: 'turn_stopped', stoppedByUser: 'true' },
      { type: 'text_delta', stoppedByUser: true, content: ' Era una cita.' },
    ]))
    const { chunks, onClose, onError } = await run({ onTurnStopped })
    expect(chunks.join('')).toBe('Generación detenida. Era una cita.')
    expect(onTurnStopped).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledOnce()
    expect(onError).not.toHaveBeenCalled()
    expect(generateCalls()).toHaveLength(1)
  })

  it('reports elapsed turn time separately from the idle interval', async () => {
    const encoder = new TextEncoder()
    let writer!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({ start(controller) { writer = controller } })
    mockFetch.mockResolvedValue({ ok: true, status: 200, headers: new Headers(), body })
    const onError = vi.fn()
    const pending = api.generateAIStream(streamData, vi.fn(), vi.fn(), onError)
    await vi.advanceTimersByTimeAsync(0)
    // Keep the transport alive, then deliver real progress after 30 s.
    const ping = setInterval(() => writer.enqueue(encoder.encode(': ping\n\n')), 5000)
    await vi.advanceTimersByTimeAsync(30000)
    writer.enqueue(encoder.encode('data: {"content":"Preparando el documento."}\n\n'))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(90000)
    const reports = vi.mocked(reportClientLog).mock.calls.map(([entry]) => entry)
      .filter((entry) => entry.turn?.reason === 'no_activity')
    expect(reports).toHaveLength(1)
    expect(reports[0].turn).toMatchObject({ elapsedMs: 120000, idleMs: 90000 })
    clearInterval(ping)
    writer.enqueue(encoder.encode('data: [DONE]\n\n'))
    writer.close()
    await pending
    expect(onError).not.toHaveBeenCalled()
  })

  it('delivers only valid workspace metadata for the requested chat without treating it as a token', async () => {
    const onCodingWorkspace = vi.fn()
    mockFetch.mockResolvedValue(sseFrames([
      { type: 'coding_workspace', chatId: 'another-chat', projectId: 'other', projectName: 'Other' },
      { type: 'coding_workspace', chatId: 'code-chat', projectId: '', projectName: 'Invalid' },
      { type: 'coding_workspace', chatId: 'code-chat', projectId: 'project-1', projectName: 'Bicicletas', brief: { internal: true }, workspacePath: '/private/path' },
      { content: 'Proyecto preparado.' },
    ]))
    const result = await run({ onCodingWorkspace }, { chatId: 'code-chat' })
    expect(onCodingWorkspace).toHaveBeenCalledExactlyOnceWith({ chatId: 'code-chat', projectId: 'project-1', projectName: 'Bicicletas' })
    expect(result.chunks.join('')).toBe('Proyecto preparado.')
    expect(result.onError).not.toHaveBeenCalled()
  })

  it('passes verified-preview identity only for the originating stream chat', async () => {
    const onCodingPreviewReady = vi.fn()
    mockFetch.mockResolvedValue(sseFrames([
      { type: 'coding_preview_ready', chatId: 'another-chat', projectId: 'other' },
      { type: 'coding_preview_ready', chatId: 'code-chat', projectId: '' },
      { type: 'coding_preview_ready', chatId: 'code-chat', projectId: 'project-1', previewUrl: 'https://evil.test' },
      { content: 'Aplicación preparada.' },
    ]))
    const result = await run({ onCodingPreviewReady }, { chatId: 'code-chat' })
    expect(onCodingPreviewReady).toHaveBeenCalledExactlyOnceWith({ chatId: 'code-chat', projectId: 'project-1' })
    expect(result.chunks.join('')).toBe('Aplicación preparada.')
  })

  it('stops a 429 rate limit after 4 retries with Spanish copy and no upgrade prompt', async () => {
    mockFetch.mockImplementation(async () => jsonError(429, {
      error: 'rate_limited',
      code: 'rate_limited',
      retryable: true,
      message: 'Demasiados generate en esta sesión. Espera un momento.',
    }, { 'Retry-After': '2' }))

    const { onClose, onError } = await run()

    expect(generateCalls()).toHaveLength(5)
    expect(onClose).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledOnce()
    const error = onError.mock.calls[0][0]
    expect(error.kind).toBe('rate_limited')
    expect(error.retryable).toBe(true)
    expect(error.status).toBe(429)
    expect(error.message).toBe(GENERATE_ERROR_COPY.rate_limited)
    expect(error.message).not.toMatch(/HTTP|generate|Monthly/i)
    const upgradeEvents = dispatchSpy.mock.calls.filter(([event]) => (event as Event).type === 'open-upgrade-modal')
    expect(upgradeEvents).toHaveLength(0)
  })

  it('does not retry the plan quota (429 quota_exceeded): one fetch, kind quota', async () => {
    mockFetch.mockImplementation(async () => jsonError(429, { error: 'quota_exceeded', reason: 'monthly' }))

    const { onError } = await run()

    expect(generateCalls()).toHaveLength(1)
    expect(onError).toHaveBeenCalledOnce()
    const error = onError.mock.calls[0][0]
    expect(error.kind).toBe('quota')
    expect(error.retryable).toBe(false)
    expect(error.message).toBe(GENERATE_ERROR_COPY.quota)
  })

  it('shows a picked model provider failure verbatim and never retries it', async () => {
    const message = 'DeepSeek V4 Pro no pudo responder: su proveedor no tiene saldo ahora. No cambié de modelo; elige otro en el selector o inténtalo más tarde.'
    mockFetch.mockImplementationOnce(async () => sseFrames([
      { type: 'error', error: message, code: 'E_PROVIDER', message, recovered: false },
    ]))

    const { onError } = await run()

    expect(generateCalls()).toHaveLength(1)
    expect(onError).toHaveBeenCalledOnce()
    const error = onError.mock.calls[0][0]
    expect(error.message).toBe(message)
    expect(error.kind).toBe('provider')
    expect(error.retryable).toBe(false)
  })

  it('waits on turn_in_progress, polls the persisted reply between tries and keeps the transport budget', async () => {
    const tryRecoverPersistedTurn = vi.fn().mockResolvedValue(false)
    const onActivity = vi.fn()
    const inProgress = () => jsonError(409, { error: 'turn_in_progress', code: 'turn_in_progress', retryable: true }, { 'Retry-After': '1' })
    mockFetch
      .mockResolvedValueOnce(inProgress())
      .mockResolvedValueOnce(inProgress())
      .mockResolvedValueOnce(inProgress())
      .mockResolvedValueOnce(jsonError(500, { error: 'provider unavailable 1' }))
      .mockResolvedValueOnce(jsonError(500, { error: 'provider unavailable 2' }))
      .mockResolvedValueOnce(jsonError(500, { error: 'provider unavailable 3' }))
      .mockResolvedValueOnce(jsonError(500, { error: 'provider unavailable 4' }))
      .mockResolvedValueOnce(sseResponse('respuesta final'))

    const { chunks, onClose, onError } = await run({ tryRecoverPersistedTurn, onActivity })

    expect(generateCalls()).toHaveLength(8)
    expect(tryRecoverPersistedTurn).toHaveBeenCalledTimes(3)
    expect(onActivity.mock.calls.filter(([text]) => text === TURN_IN_PROGRESS_ACTIVITY)).toHaveLength(1)
    expect(chunks).toEqual(['respuesta final'])
    expect(onClose).toHaveBeenCalledOnce()
    expect(onError).not.toHaveBeenCalled()
  })

  it('closes with the persisted reply found while the turn was still in progress', async () => {
    const tryRecoverPersistedTurn = vi.fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
    mockFetch.mockImplementation(async () => jsonError(409, { error: 'turn_in_progress', code: 'turn_in_progress', retryable: true }))

    const { onClose, onError } = await run({ tryRecoverPersistedTurn })

    expect(generateCalls()).toHaveLength(2)
    expect(onClose).toHaveBeenCalledOnce()
    expect(onError).not.toHaveBeenCalled()
    // One chat read per wait, never a burst of reads.
    for (const call of tryRecoverPersistedTurn.mock.calls) expect(call[0]).toEqual({ attempts: 1 })
  })

  it('delivers an exhausted 10-min turn_in_progress wait as non-retryable (never started again)', async () => {
    const tryRecoverPersistedTurn = vi.fn().mockResolvedValue(false)
    mockFetch.mockImplementation(async () => jsonError(409, { error: 'turn_in_progress', code: 'turn_in_progress', retryable: true }))

    const startedAt = Date.now()
    const { onClose, onError } = await run({ tryRecoverPersistedTurn })

    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(TURN_IN_PROGRESS_MAX_WAIT_MS)
    expect(onClose).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledOnce()
    const error = onError.mock.calls[0][0]
    expect(error.kind).toBe('turn_in_progress')
    expect(error.retryable).toBe(false)
    expect(error.message).toBe(GENERATE_ERROR_COPY.turn_in_progress)
    // Each try reads the chat once (not four back-to-back reads).
    expect(tryRecoverPersistedTurn.mock.calls.length).toBe(generateCalls().length - 1)
    for (const call of tryRecoverPersistedTurn.mock.calls) expect(call[0]).toEqual({ attempts: 1 })
  })

  it.each([
    ['turn_lookup_unavailable', 503, 'unconfirmed'],
    ['turn_unconfirmed', 409, 'unconfirmed'],
    ['turn_unconfirmed', 200, 'unconfirmed'],
    ['idempotency_conflict', 409, 'conflict'],
    ['stream_in_progress', 409, 'turn_in_progress'],
  ] as const)('recognizes %s on %d even with an ambiguous failure message', async (code, status, kind) => {
    const body = { code, error: code, message: 'Fallo del servidor', retryable: code !== 'stream_in_progress' }
    mockFetch.mockResolvedValueOnce(status === 200 ? sseFrames([{ type: 'error', ...body }]) : jsonError(status, body))
    const { onError, onClose } = await run()
    expect(generateCalls()).toHaveLength(1)
    expect(onClose).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0][0]).toMatchObject({ kind, retryable: false, message: GENERATE_ERROR_COPY[kind] })
  })

  it('classifies an SSE error frame with its own status: 402 quota_exhausted is the plan quota', async () => {
    mockFetch.mockResolvedValueOnce(sseFrames([{ type: 'error', code: 'quota_exhausted', status: 402, remainingQuota: 0 }]))

    const { onError } = await run()

    expect(generateCalls()).toHaveLength(1)
    const error = onError.mock.calls[0][0]
    expect(error.kind).toBe('quota')
    expect(error.retryable).toBe(false)
    expect(error.status).toBe(402)
    expect(error.message).toBe(GENERATE_ERROR_COPY.quota)
  })

  it('explains a 413 context_overflow frame instead of blaming the model', async () => {
    mockFetch.mockResolvedValueOnce(sseFrames([{ type: 'error', code: 'context_overflow', status: 413, suggestedModel: 'some-raw-model-id' }]))

    const { onError } = await run()

    expect(generateCalls()).toHaveLength(1)
    const error = onError.mock.calls[0][0]
    expect(error.kind).toBe('invalid')
    expect(error.retryable).toBe(false)
    expect(error.message).toBe(CONTEXT_OVERFLOW_MESSAGE)
    expect(error.message).not.toContain('some-raw-model-id')
  })

  it.each(['tool_call_start', 'permission_request', 'tool_executing', 'tool_result', 'agent_done'])(
    'never replays after a %s and a connection loss with no text or cursor', async type => {
      mockFetch.mockResolvedValueOnce(interruptedAgent(type)).mockResolvedValueOnce(sseResponse('duplicada'))
      const options = { onAgentEvent: vi.fn(), onAgentEnd: vi.fn(), onAgentActivity: vi.fn(), tryRecoverPersistedTurn: vi.fn(async () => false) }
      const { chunks, onClose, onError } = await run(options)
      expect(generateCalls()).toHaveLength(1)
      expect(chunks).toEqual([])
      expect(onClose).not.toHaveBeenCalled()
      expect(options.onAgentEvent).toHaveBeenCalledOnce()
      expect(options.onAgentActivity).toHaveBeenCalledOnce()
      expect(options.tryRecoverPersistedTurn).toHaveBeenCalledOnce()
      expect(options.onAgentEnd).toHaveBeenCalledOnce()
      expect(onError).toHaveBeenCalledOnce()
      expect(onError.mock.calls[0][0]).toMatchObject({ agentActivity: true, retryable: false })
    })

  it('recovers a persisted agent turn using a read without a second POST', async () => {
    mockFetch.mockResolvedValueOnce(interruptedAgent())
    const tryRecoverPersistedTurn = vi.fn(async () => true)
    const { onClose, onError } = await run({ tryRecoverPersistedTurn })
    expect(generateCalls()).toHaveLength(1)
    expect(tryRecoverPersistedTurn).toHaveBeenCalledOnce()
    expect(onClose).toHaveBeenCalledOnce()
    expect(onError).not.toHaveBeenCalled()
  })

  it('resumes with the original cursor and key even after an uncharged restart retry', async () => {
    const cursor = 'fake-scope:2'
    mockFetch.mockResolvedValueOnce(interruptedAgent('tool_executing', cursor))
      .mockResolvedValueOnce(jsonError(503, { error: 'server_restarting', code: 'server_restarting', retryable: true }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(sseResponse('recuperada'))
    const { chunks, onError, onClose } = await run({}, { idempotencyKey: 'test-resume-agent' })
    expect(chunks).toEqual(['recuperada'])
    expect(onError).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledOnce()
    expect(generateCalls().map(([, init]) => new Headers(init.headers).get('Last-Event-ID'))).toEqual([null, cursor, cursor])
    for (const [, init] of generateCalls()) expect(JSON.parse(init.body).idempotencyKey).toBe('test-resume-agent')
  })

  describe('server-advertised read-only replay', () => {
    const owner = 'sr1.c3RyZWFtLWE.' + 'a'.repeat(43)
    const turn = { chatId: 'chat_0-9', idempotencyKey: 'one-question' }
    const replay = (body: string, position = 0) => ({
      ok: true, status: 200,
      headers: new Headers({
        'Content-Type': 'text/event-stream; charset=utf-8',
        'X-Stream-Id': owner,
        'X-Stream-Cursor': owner + ':' + position,
        'X-Stream-Replay': 'get',
      }),
      body: sseBody(body),
    })
    const token = (index: number) => 'id: ' + owner + ':' + index + '\ndata: {"content":"ha"}\n\n'
    const done = 'data: [DONE]\n\n'
    const failed = 'data: {"type":"error","code":"sandbox_at_capacity","retryable":true}\n\n'
    function expectReplayOnly(positions: number[]) {
      const calls = generateCalls()
      expect(calls.map(([, init]) => init.method)).toEqual(['POST', ...positions.map(() => 'GET')])
      expect(JSON.parse(calls[0][1].body)).toMatchObject(turn)
      for (const [index, [url, init]] of calls.slice(1).entries()) {
        expect(String(url)).toMatch(/\/ai\/generate\/replay\?chatId=chat_0-9$/)
        expect(init).toMatchObject({ cache: 'no-store', redirect: 'error' })
        expect(init.body).toBeUndefined()
        const headers = new Headers(init.headers)
        expect(headers.get('Last-Event-ID')).toBe(owner + ':' + positions[index])
        expect(headers.has('Content-Type')).toBe(false)
        expect(headers.has('Idempotency-Key')).toBe(false)
      }
    }

    it.each([false, true])('replays inclusive positions without resending the prompt, queued=%s', async queued => {
      const onTurnAccepted = vi.fn()
      mockFetch.mockResolvedValueOnce(replay(token(1)))
        .mockResolvedValueOnce(replay(token(1) + token(2) + 'id: ' + owner + ':3\ndata: {"content":"h', 8))
        .mockResolvedValueOnce(replay(token(2) + token(3) + done, 9))
      const { chunks, onClose, onError } = await run({ fromComposerQueue: queued, onTurnAccepted }, turn)
      expect(onTurnAccepted).toHaveBeenCalledTimes(queued ? 0 : 1)
      expect(chunks.join('')).toBe('hahaha')
      expect(onError).not.toHaveBeenCalled()
      expect(onClose).toHaveBeenCalledOnce()
      expectReplayOnly([1, 2])
    })

    it('signals acceptance while the first token is still pending', async () => {
      const onTurnAccepted = vi.fn()
      const onData = vi.fn()
      const onError = vi.fn()
      const onClose = vi.fn()
      let stream!: ReadableStreamDefaultController<Uint8Array>
      mockFetch.mockResolvedValueOnce({
        ...replay(''), body: new ReadableStream<Uint8Array>({ start(controller) { stream = controller } }),
      })
      const sending = api.generateAIStream({ ...streamData, ...turn }, onData, onClose, onError, undefined, { onTurnAccepted })
      await vi.advanceTimersByTimeAsync(50)
      expect(onTurnAccepted).toHaveBeenCalledOnce()
      expect(onData).not.toHaveBeenCalled()
      expect(onClose).not.toHaveBeenCalled()
      stream.enqueue(new TextEncoder().encode(token(1) + done))
      stream.close()
      await vi.runAllTimersAsync()
      await sending
      expect(onTurnAccepted).toHaveBeenCalledOnce()
      expect(onError).not.toHaveBeenCalled()
      expect(onClose).toHaveBeenCalledOnce()
      expectReplayOnly([])
    })

    it('retains a zero cursor across restart and pending replica reads', async () => {
      const onTurnAccepted = vi.fn()
      mockFetch.mockResolvedValueOnce(replay(''))
        .mockResolvedValueOnce(jsonError(503, { code: 'server_restarting', error: 'server_restarting', retryable: true }))
        .mockResolvedValueOnce(new Response(null, { status: 200 }))
        .mockResolvedValueOnce(replay('data: {"type":"error","error":"stream_resume_pending"}\n\n'))
        .mockResolvedValueOnce(replay(token(1) + done, 1))
      const { chunks, onClose, onError } = await run({ onTurnAccepted }, turn)
      expect(onTurnAccepted).toHaveBeenCalledOnce()
      expect(chunks.join('')).toBe('ha')
      expect(onError).not.toHaveBeenCalled()
      expect(onClose).toHaveBeenCalledOnce()
      expectReplayOnly([0, 0, 0])
    })

    it('never sends another POST after history confirms an accepted question without a cursor', async () => {
      let accepted = false
      const onTurnAccepted = vi.fn()
      const tryRecoverPersistedTurn = vi.fn(async () => { accepted = true; return false })
      mockFetch.mockRejectedValueOnce(new TypeError('socket closed')).mockResolvedValue(sseResponse('duplicada'))
      const { chunks, onClose, onError } = await run({
        tryRecoverPersistedTurn, onTurnAccepted, isTurnAccepted: () => accepted,
      }, turn)
      expect(tryRecoverPersistedTurn).toHaveBeenCalledOnce()
      expect(onTurnAccepted).toHaveBeenCalledOnce()
      expect(chunks).toEqual([])
      expect(onClose).not.toHaveBeenCalled()
      expect(onError.mock.calls[0][0]).toMatchObject({ retryable: false })
      expectReplayOnly([])
    })

    it.each([400, 401, 403, 404, 410])('stops at GET status %s without a refresh or another dispatch', async status => {
      mockFetch.mockResolvedValueOnce(replay('')).mockResolvedValueOnce(jsonError(status, {}))
        .mockResolvedValue(sseResponse('duplicada'))
      const { chunks, onClose, onError } = await run({}, turn)
      expect(chunks).toEqual([])
      expect(onClose).not.toHaveBeenCalled()
      expect(onError).toHaveBeenCalledOnce()
      expect(onError.mock.calls[0][0]).toMatchObject({ retryable: false })
      expectReplayOnly([0])
    })

    it.each(['X-Stream-Replay', 'X-Stream-Id', 'X-Stream-Cursor', 'Content-Type'])(
      'never consumes a replay missing %s', async header => {
        const unconfirmed = replay(token(1) + done, 1)
        unconfirmed.headers.delete(header)
        mockFetch.mockResolvedValueOnce(replay('')).mockResolvedValueOnce(unconfirmed)
        const { chunks, onClose, onError } = await run({}, turn)
        expect(chunks).toEqual([])
        expect(onClose).not.toHaveBeenCalled()
        expect(onError).toHaveBeenCalledOnce()
        expect(onError.mock.calls[0][0]).toMatchObject({ retryable: false })
        expectReplayOnly([0])
      })

    it.each([':01', ':-1', ':9007199254740992', ':1z', ':1:0'])(
      'does not use malformed read-back position %s', async suffix => {
        mockFetch.mockResolvedValueOnce(replay('id: ' + owner + suffix + '\ndata: {"content":"mal"}\n\n'))
          .mockResolvedValue(sseResponse('duplicada'))
        const { chunks, onClose, onError } = await run({}, turn)
        expect(chunks).toEqual([])
        expect(onClose).not.toHaveBeenCalled()
        expect(onError).toHaveBeenCalledOnce()
        expect(onError.mock.calls[0][0]).toMatchObject({ retryable: false })
        expectReplayOnly([])
      })

    it.each(['missing', 'foreign', 'bad owner', 'malformed', 'invalid chat', 'bad mime'])(
      'rejects an invalid replay offer (%s) without a second POST', async variant => {
        const offer = replay(token(1) + done)
        if (variant === 'missing') offer.headers.delete('X-Stream-Cursor')
        if (variant === 'foreign') offer.headers.set('X-Stream-Cursor', owner.replace('c3', 'b3') + ':0')
        if (variant === 'bad owner') {
          offer.headers.set('X-Stream-Id', 'invalid')
          offer.headers.set('X-Stream-Cursor', 'invalid:0')
        }
        if (variant === 'malformed') offer.headers.set('X-Stream-Cursor', owner + ':00')
        if (variant === 'bad mime') offer.headers.set('Content-Type', 'text/html')
        mockFetch.mockResolvedValueOnce(offer).mockResolvedValue(sseResponse('duplicada'))
        const { chunks, onClose, onError } = await run({}, variant === 'invalid chat' ? { ...turn, chatId: 'chat&next=b' } : turn)
        expect(chunks).toEqual([])
        expect(onClose).not.toHaveBeenCalled()
        expect(onError).toHaveBeenCalledOnce()
        expect(onError.mock.calls[0][0]).toMatchObject({ retryable: false })
        expect(generateCalls()).toHaveLength(1)
      })

    it('cannot reset the cursor on a retryable frame after an accepted turn', async () => {
      mockFetch.mockResolvedValueOnce(replay(failed)).mockResolvedValue(sseResponse('duplicada'))
      const { chunks, onError } = await run({}, turn)
      expect(chunks).toEqual([])
      expect(onError).toHaveBeenCalledOnce()
      expect(onError.mock.calls[0][0]).toMatchObject({ retryable: false })
      expectReplayOnly([])
    })

    // A page that opens the chat while its answer is being written.
    const sent = { ...turn, prompt: 'hola', streamId: 'stream-policy' }
    const story = (text: string, position: number) => 'data: {"type":"tool_call_start","seq":1,"id":"one","blockIndex":1,"name":"web_search"}\n\n' +
      'id: ' + owner + ':' + position + '\ndata: ' + JSON.stringify({ replace: true, content: text }) + '\n\n'
    const views = () => generateCalls().map(([, init]) => {
      const headers = new Headers(init.headers)
      return [init.method, headers.get('X-Stream-View'), headers.get('Last-Event-ID')]
    })

    it('arrives at an answer in progress from its start and asks nothing again', async () => {
      const onAgentEvent = vi.fn()
      const onReplace = vi.fn()
      mockFetch.mockResolvedValueOnce(replay(story('haha', 2), 2))
        .mockResolvedValueOnce(replay(token(3) + done, 3))
      const { chunks, onClose, onError } = await run({
        follow: { cursor: owner + ':0', replay: 'get' }, onAgentEvent, onReplace,
      }, sent)
      expect(onAgentEvent).toHaveBeenCalledOnce()
      expect(onReplace.mock.calls.map(([text]) => text)).toEqual(['haha'])
      expect(chunks.join('')).toBe('ha')
      expect(onError).not.toHaveBeenCalled()
      expect(onClose).toHaveBeenCalledOnce()
      // Only the first read asks for everything so far.
      expect(views()).toEqual([['GET', 'arrive', owner + ':0'], ['GET', null, owner + ':2']])
      for (const [url, init] of generateCalls()) {
        expect(String(url)).toMatch(/\/ai\/generate\/replay\?chatId=chat_0-9$/)
        expect(init.body).toBeUndefined()
      }
    })

    it('asks for everything again while no answer has come from the server', async () => {
      mockFetch.mockRejectedValueOnce(new TypeError('socket closed'))
        .mockResolvedValueOnce(replay(story('haha', 2) + done, 2))
      const { onClose, onError } = await run({ follow: { cursor: owner + ':0', replay: 'get' }, onReplace: vi.fn() }, sent)
      expect(onError).not.toHaveBeenCalled()
      expect(onClose).toHaveBeenCalledOnce()
      expect(views()).toEqual([['GET', 'arrive', owner + ':0'], ['GET', 'arrive', owner + ':0']])
    })

    it('arrives at an answer of Coding with the request of its own page', async () => {
      const request = { ...sent, codexProjectId: 'project-a' }
      const body = story('haha', 2)
      mockFetch.mockResolvedValueOnce({ ...replay(body + done, 2), headers: new Headers({
        'Content-Type': 'text/event-stream', 'X-Stream-Id': owner, 'X-Stream-Cursor': owner + ':2',
      }) })
      const { onClose, onError } = await run({ follow: { cursor: owner + ':0', replay: 'post' }, onReplace: vi.fn() }, request)
      expect(onError).not.toHaveBeenCalled()
      expect(onClose).toHaveBeenCalledOnce()
      expect(views()).toEqual([['POST', 'arrive', owner + ':0']])
      expect(JSON.parse(generateCalls()[0][1].body)).toMatchObject(request)
    })

    it.each([
      ['its server no longer knows it', { cursor: owner + ':0', replay: 'get' }, 1],
      ['its server no longer knows it in Coding', { cursor: owner + ':0', replay: 'post' }, 1],
      ['the start of the stream is not readable', { cursor: 'other:0', replay: 'get' }, 0],
      ['the start of the stream is missing', { cursor: '', replay: 'post' }, 0],
    ])('never sends the question when %s', async (_name, follow, requests) => {
      mockFetch.mockResolvedValueOnce(jsonError(404, {})).mockResolvedValue(sseResponse('duplicada'))
      const { chunks, onClose, onError } = await run({ follow }, sent)
      expect(chunks).toEqual([])
      expect(onClose).not.toHaveBeenCalled()
      expect(onError).toHaveBeenCalledOnce()
      expect(generateCalls()).toHaveLength(requests)
      for (const [, , cursor] of views()) expect(cursor).toBe(owner + ':0')
    })

    it('never carries a replay into another account', async () => {
      mockFetch.mockResolvedValueOnce(replay('')).mockResolvedValue(replay(token(1) + done, 1))
      const paint = vi.fn()
      const failed = vi.fn()
      const pending = api.generateAIStream({ ...streamData, ...turn }, paint, vi.fn(), failed)
      await vi.advanceTimersByTimeAsync(0)
      expect(generateCalls()).toHaveLength(1)
      api.setToken(null)
      api.setToken('session-b')
      await vi.runAllTimersAsync()
      await pending
      expect(paint).not.toHaveBeenCalled()
      expect(failed).toHaveBeenCalledOnce()
      expect(failed.mock.calls[0][0]).toMatchObject({ name: 'AbortError', retryable: false })
      expectReplayOnly([])
    })
  })

  it('waits on a pending replica with the same cursor, chat and body, without replaying tool events', async () => {
    const cursor = 'fake-owner-a:0'
    const onAgentEvent = vi.fn()
    const onAgentActivity = vi.fn()
    const tryRecoverPersistedTurn = vi.fn(async () => false)
    const pending = replicaPending()
    pending.headers.set('X-Stream-Cursor', 'fake-owner-a:90')
    mockFetch.mockResolvedValueOnce(interruptedAgent('tool_executing', cursor))
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(sseResponse('terminado'))
    const { chunks, onClose, onError } = await run(
      { onAgentEvent, onAgentActivity, tryRecoverPersistedTurn },
      { chatId: 'chat-a', idempotencyKey: 'turn-a' },
    )
    expect(chunks).toEqual(['terminado'])
    expect(onClose).toHaveBeenCalledOnce()
    expect(onError).not.toHaveBeenCalled()
    expect(onAgentEvent).toHaveBeenCalledOnce()
    expect(onAgentActivity).toHaveBeenCalledOnce()
    expect(tryRecoverPersistedTurn).toHaveBeenCalledWith({ attempts: 1 })
    const requests = generateCalls().map(([, init]) => init)
    expect(requests.map(init => new Headers(init.headers).get('Last-Event-ID'))).toEqual([null, cursor, cursor])
    expect(new Set(requests.map(init => init.body)).size).toBe(1)
    expect(JSON.parse(requests[0].body)).toMatchObject({ chatId: 'chat-a', idempotencyKey: 'turn-a' })
  })

  it('keeps a live-only tail when the owner finishes normally', async () => {
    const getChat = vi.spyOn(api, 'getChat')
    const body = sseBody(capPrefix + capWarning + 'data: {"content":" completo"}\n\ndata: [DONE]\n\n')
    mockFetch.mockResolvedValueOnce({ ...sseResponse(''), body })
    const { chunks, onClose, onError } = await run({}, capTurn)
    expect(chunks.join('')).toBe('borrador largo completo')
    expect(onClose).toHaveBeenCalledOnce()
    expect(onError).not.toHaveBeenCalled()
    expect(getChat).not.toHaveBeenCalled()
    expect(generateCalls()).toHaveLength(1)
  })

  it.each(['exact', 'foreign', 'ambiguous', 'unknown-owner', 'stopped', 'different-prompt', 'failed'])(
    'a truncated queued stream can only install the exact confirmed answer (%s)', async variant => {
      const original = persistedReply().chat
      const [question, answer] = original.messages
      const reply = {
        ...original, userId: variant === 'foreign' ? 'another' : 'owner', messages: [
          { ...question, id: 'u1', chatId: original.id, content: variant === 'different-prompt' ? 'otra' : 'hola' },
          { ...answer, id: 'a1', chatId: original.id,
            metadata: { idempotencyKey: 'turn-a', stoppedByUser: variant === 'stopped' },
            agentMetadata: { status: variant === 'failed' ? 'failed' : 'completed' } },
          ...(variant === 'ambiguous' ? [{ ...answer, id: 'a2', chatId: original.id }] : []),
        ],
      }
      const getChat = vi.spyOn(api, 'getChat').mockResolvedValue({ chat: reply })
      const onReplace = vi.fn()
      mockFetch.mockResolvedValueOnce({ ...sseResponse(''), body: sseBody(capPrefix + capWarning) })
        .mockResolvedValue(sseResponse('duplicada'))
      const { chunks, onClose, onError } = await run({
        onReplace, fromComposerQueue: true, queuedOwnerId: variant === 'unknown-owner' ? undefined : 'owner',
      }, capTurn)
      expect(getChat).toHaveBeenCalledExactlyOnceWith('chat-a', expect.objectContaining({ cache: 'no-store' }))
      expect(chunks.join('')).toBe('borrador largo')
      if (variant === 'exact') expect(onReplace).toHaveBeenCalledExactlyOnceWith('final')
      else expect(onReplace).not.toHaveBeenCalled()
      expect(onClose).toHaveBeenCalledTimes(variant === 'exact' ? 1 : 0)
      expect(onError).toHaveBeenCalledTimes(variant === 'exact' ? 0 : 1)
      expect(generateCalls()).toHaveLength(1)
      expect(JSON.parse(generateCalls()[0][1].body)).not.toHaveProperty('queuedOwnerId')
    })

  it('holds the queue flight until the receipt check has settled', async () => {
    let finish!: () => void
    const done = new Promise<void>(resolve => { finish = resolve })
    const onClose = vi.fn(() => done)
    const onError = vi.fn()
    mockFetch.mockResolvedValue(sseResponse('respuesta'))
    const turn = { ...streamData, ...capTurn }
    const first = api.generateAIStream(turn, vi.fn(), onClose, onError, undefined, { fromComposerQueue: true })
    await vi.advanceTimersByTimeAsync(5)
    expect(onClose).toHaveBeenCalledOnce()
    const read = vi.fn(async () => true)
    const second = api.generateAIStream(turn, vi.fn(), vi.fn(), onError, undefined, {
      fromComposerQueue: true, tryRecoverPersistedTurn: read,
    })
    await vi.advanceTimersByTimeAsync(5)
    expect(read).not.toHaveBeenCalled()
    expect(generateCalls()).toHaveLength(1)
    finish()
    await vi.runAllTimersAsync()
    await Promise.all([first, second])
    expect(read).toHaveBeenCalledOnce()
    expect(onError).not.toHaveBeenCalled()
    expect(generateCalls()).toHaveLength(1)
  })

  it.each(['eof', 'socket', 'warning lost'])('recovers a shorter correction by exact history read after %s', async loss => {
    const getChat = vi.spyOn(api, 'getChat').mockResolvedValue(persistedReply())
    const onReplace = vi.fn()
    const head = capPrefix + (loss === 'warning lost' ? '' : capWarning)
    let sent = false
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sent) { sent = true; controller.enqueue(new TextEncoder().encode(head)); return }
        if (loss === 'socket') controller.error(new TypeError('socket closed'))
        else controller.close()
      },
    })
    mockFetch.mockResolvedValueOnce({ ...sseResponse(''), body })
      .mockResolvedValueOnce(sseFrames([{ type: 'error', error: 'stream_resume_degraded', retryable: false }]))
      .mockResolvedValueOnce(sseResponse('duplicada'))
    const { chunks, onClose, onError } = await run({ onReplace }, capTurn)
    expect(getChat).toHaveBeenCalledExactlyOnceWith('chat-a', expect.objectContaining({ signal: expect.anything() }))
    expect(chunks.join('')).toBe('borrador largo')
    expect(onReplace).toHaveBeenCalledExactlyOnceWith('final')
    expect(onClose).toHaveBeenCalledOnce()
    expect(onError).not.toHaveBeenCalled()
    expect(generateCalls().map(([, init]) => new Headers(init.headers).get('Last-Event-ID')))
      .toEqual(loss === 'warning lost' ? [null, 'stream-a:4000'] : [null])
  })

  it.each(['wrong key', 'wrong chat', 'wrong user row', 'stopped', 'failed agent', 'unavailable'])(
    'preserves the partial and reports a terminal failure for degraded history with %s', async failure => {
      const reply = persistedReply(failure === 'wrong chat' ? 'chat-b' : 'chat-a', failure === 'wrong key' ? 'turn-b' : 'turn-a')
      if (failure === 'wrong user row') reply.chat.messages[0].metadata = { idempotencyKey: 'turn-b' }
      if (failure === 'stopped') reply.chat.messages[1].metadata = JSON.stringify({ idempotencyKey: 'turn-a', stoppedByUser: true })
      if (failure === 'failed agent') Object.assign(reply.chat.messages[1], { agentMetadata: { status: 'failed' } })
      const getChat = vi.spyOn(api, 'getChat')
      if (failure === 'unavailable') getChat.mockRejectedValue(new TypeError('offline'))
      else getChat.mockResolvedValue(reply)
      const onReplace = vi.fn()
      mockFetch.mockResolvedValueOnce({ ...sseResponse(''), body: sseBody(capPrefix + capWarning) })
        .mockResolvedValueOnce(sseResponse('duplicada'))
      const { chunks, onClose, onError } = await run({ onReplace }, capTurn)
      expect(generateCalls()).toHaveLength(1)
      expect(getChat).toHaveBeenCalledOnce()
      expect(onReplace).not.toHaveBeenCalled()
      expect(chunks.join('')).toBe('borrador largo')
      expect(onClose).not.toHaveBeenCalled()
      expect(onError).toHaveBeenCalledOnce()
      expect(onError.mock.calls[0][0]).toMatchObject({ retryable: false, contentDelivered: true, code: 'stream_resume_degraded' })
    },
  )

  it('never appends a replacement to partial content when the caller cannot replace it', async () => {
    const getChat = vi.spyOn(api, 'getChat').mockResolvedValue(persistedReply())
    mockFetch.mockResolvedValueOnce({ ...sseResponse(''), body: sseBody(capPrefix + capWarning) })
    const { chunks, onClose, onError } = await run({}, capTurn)
    expect(getChat).not.toHaveBeenCalled()
    expect(chunks.join('')).toBe('borrador largo')
    expect(onClose).not.toHaveBeenCalled()
    expect(onError.mock.calls[0][0]).toMatchObject({ retryable: false, code: 'stream_resume_degraded' })
  })

  it('a late degraded history read cannot publish to a different session', async () => {
    const onReplace = vi.fn()
    vi.spyOn(api, 'getChat').mockImplementation(async () => {
      api.setToken('fictional-next-session')
      return persistedReply()
    })
    mockFetch.mockResolvedValueOnce({ ...sseResponse(''), body: sseBody(capPrefix + capWarning) })
    const { onClose, onError } = await run({ onReplace }, capTurn)
    expect(generateCalls()).toHaveLength(1)
    expect(onReplace).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(onError.mock.calls[0][0]).toMatchObject({ code: 'session_changed', retryable: false })
  })

  it('keeps the visible prefix and consumes each id once when a pending replica advances', async () => {
    const token = (n: number, content: string) => `id: fake-owner:${n}\ndata: ${JSON.stringify({ content })}\n\n`
    const first = token(1, 'uno')
    const second = token(2, ' dos')
    const tryRecoverPersistedTurn = vi.fn(async () => true)
    mockFetch.mockResolvedValueOnce({ ...sseResponse(''), body: sseBody(first) })
      .mockResolvedValueOnce(replicaPending(first + second))
      .mockResolvedValueOnce({ ...sseResponse(''), body: sseBody(second + token(3, ' dos') + 'data: [DONE]\n\n') })
    const { chunks, onError, onClose } = await run({ tryRecoverPersistedTurn })
    expect(chunks.join('')).toBe('uno dos dos')
    expect(tryRecoverPersistedTurn).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledOnce()
    expect(generateCalls().map(([, init]) => new Headers(init.headers).get('Last-Event-ID')))
      .toEqual([null, 'fake-owner:1', 'fake-owner:2'])
  })

  it('stops polling as soon as the same turn can be recovered by a read', async () => {
    const tryRecoverPersistedTurn = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    mockFetch.mockResolvedValueOnce(interruptedAgent('tool_executing', 'fake-owner:2'))
      .mockResolvedValueOnce(replicaPending())
      .mockResolvedValueOnce(sseResponse('duplicada'))
    const { onError, onClose, chunks } = await run({ tryRecoverPersistedTurn })
    expect(tryRecoverPersistedTurn).toHaveBeenLastCalledWith({ attempts: 1 })
    expect(generateCalls()).toHaveLength(2)
    expect(chunks).toEqual([])
    expect(onError).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('never starts a turn after the pending cursor expires', async () => {
    const cursor = 'fake-owner:0'
    mockFetch.mockResolvedValueOnce(interruptedAgent('tool_executing', cursor))
      .mockResolvedValueOnce(replicaPending())
      .mockResolvedValueOnce(jsonError(410, { error: 'stream_resume_expired' }))
      .mockResolvedValueOnce(sseResponse('duplicada'))
    const { onClose, onError } = await run()
    expect(generateCalls().map(([, init]) => new Headers(init.headers).get('Last-Event-ID'))).toEqual([null, cursor, cursor])
    expect(onClose).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledOnce()
    expect(onError.mock.calls[0][0]).toMatchObject({ status: 410, retryable: false, agentActivity: true })
  })

  it('bounds an unresolved replica wait even before the first token and blocks durable replay', async () => {
    const cursor = 'fake-owner:0'
    const initial = { ...sseResponse(''), body: sseBody(''), headers: new Headers({ 'X-Stream-Cursor': cursor }) }
    const started = Date.now()
    mockFetch.mockResolvedValueOnce(initial).mockImplementation(async () => replicaPending())
    const { onClose, onError } = await run()
    expect(generateCalls().length).toBeGreaterThan(2)
    expect(generateCalls().length).toBeLessThan(60)
    expect(Date.now() - started).toBeGreaterThanOrEqual(TURN_IN_PROGRESS_MAX_WAIT_MS)
    for (const [, init] of generateCalls().slice(1)) expect(new Headers(init.headers).get('Last-Event-ID')).toBe(cursor)
    expect(onClose).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledOnce()
    expect(onError.mock.calls[0][0]).toMatchObject({ code: 'stream_resume_pending', retryable: false })
  })

  it.each(['Stop', 'sign-out'])('cancels a pending wait on %s without another request', async stop => {
    const controller = new AbortController()
    const onClose = vi.fn()
    const onError = vi.fn()
    const onActivity = vi.fn(() => {
      setTimeout(() => stop === 'Stop' ? controller.abort() : api.setToken(null), 50)
    })
    mockFetch.mockResolvedValueOnce(interruptedAgent('tool_executing', 'fake-owner:0'))
      .mockResolvedValueOnce(replicaPending())
      .mockResolvedValueOnce(sseResponse('duplicada'))
    const promise = api.generateAIStream(streamData, vi.fn(), onClose, onError, controller.signal, { onActivity })
    await vi.runAllTimersAsync()
    await promise
    expect(onActivity).toHaveBeenCalledOnce()
    expect(generateCalls()).toHaveLength(2)
    expect(onClose).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledOnce()
    expect(onError.mock.calls[0][0].name).toBe('AbortError')
    if (stop === 'sign-out') expect(onError.mock.calls[0][0].code).toBe('session_changed')
  })

  it.each([false, true])('rejects an unsolicited pending frame on the initial POST even with response cursor %s', async withCursor => {
    const pending = replicaPending('', { retryable: true })
    if (withCursor) pending.headers.set('X-Stream-Cursor', 'fake-owner:0')
    mockFetch.mockResolvedValueOnce(pending).mockResolvedValueOnce(sseResponse('duplicada'))
    const { onError, onClose } = await run()
    expect(generateCalls()).toHaveLength(1)
    expect(onClose).not.toHaveBeenCalled()
    expect(onError.mock.calls[0][0].retryable).toBe(false)
  })

  it.each([{ retryable: false }, { retryable: 'false' }, { code: 'turn_unconfirmed' }, { chatId: 'otro-chat' }, { status: 410 }])(
    'rejects a conflicting pending frame %j', async details => {
      mockFetch.mockResolvedValueOnce(interruptedAgent('tool_executing', 'fake-owner:1'))
        .mockResolvedValueOnce(replicaPending('', details))
        .mockResolvedValueOnce(sseResponse('duplicada'))
      const { onError, onClose } = await run({}, { chatId: 'chat-a' })
      expect(generateCalls()).toHaveLength(2)
      expect(onClose).not.toHaveBeenCalled()
      expect(onError.mock.calls[0][0].retryable).toBe(false)
    },
  )

  it.each(['header', 'event'])('rejects a changed stream id in a resumed %s before showing content', async source => {
    const wrong = source === 'header' ? sseResponse('ajena') : {
      ...sseResponse(''), body: sseBody('id: other:1\ndata: {"content":"ajena"}\n\ndata: [DONE]\n\n'),
    }
    if (source === 'header') wrong.headers.set('X-Stream-Id', 'other')
    mockFetch.mockResolvedValueOnce(interruptedAgent('tool_executing', 'fake-owner:0'))
      .mockResolvedValueOnce(replicaPending())
      .mockResolvedValueOnce(wrong)
    const { chunks, onClose, onError } = await run()
    expect(chunks).toEqual([])
    expect(onClose).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledOnce()
    expect(onError.mock.calls[0][0].retryable).toBe(false)
    expect(generateCalls()).toHaveLength(3)
  })

  it('a simultaneous caller checks only its own receipt when history recovers a lost acknowledgement', async () => {
    const data = { ...streamData, chatId: 'chat-a', idempotencyKey: 'restored-same-turn' }
    const onClose = vi.fn()
    const onError = vi.fn()
    const onData = vi.fn()
    const onTurnAccepted = vi.fn()
    const follower = vi.fn(async () => true)
    let accepted = false
    mockFetch.mockRejectedValueOnce(new TypeError('socket closed')).mockResolvedValue(sseResponse('duplicada'))
    const first = api.generateAIStream(data, onData, onClose, onError, undefined, {
      tryRecoverPersistedTurn: async () => { accepted = true; return true }, isTurnAccepted: () => accepted,
    })
    const second = api.generateAIStream(data, onData, onClose, onError, undefined, {
      tryRecoverPersistedTurn: follower, onTurnAccepted,
    })
    await vi.runAllTimersAsync()
    await Promise.all([first, second])
    expect(generateCalls()).toHaveLength(1)
    expect(onTurnAccepted).toHaveBeenCalledOnce()
    expect(follower).toHaveBeenCalledOnce()
    expect(onData).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('keeps the original USER and regenerated ASSISTANT as different keys without confirming either ordinary pair', async () => {
    const owner = 'owner'
    const chatId = 'chat-a'
    const prompt = 'Hola'
    const original = 'original-key'
    const question = { id: 'q', chatId, role: 'USER', content: prompt,
      metadata: JSON.stringify({ idempotencyKey: original, streamId: 'previous' }) }
    mockFetch.mockResolvedValueOnce(sseResponse('Otra respuesta'))
    const { onClose, onError } = await run({}, { chatId, prompt, regenerate: true, regenerationAttempt: 1 })
    expect(onClose).toHaveBeenCalledOnce()
    expect(onError).not.toHaveBeenCalled()
    const request = JSON.parse(mockFetch.mock.calls[0][1].body)
    expect(request).toMatchObject({ chatId, prompt, regenerate: true, regenerationAttempt: 1 })
    expect(request.idempotencyKey).toEqual(expect.any(String))
    expect(request.idempotencyKey).not.toBe(original)
    // Simulate saveChatAndTrackUsage(regenerate=true): only a new answer is
    // persisted; the prior question retains its original request identity.
    const answer = { id: 'a', chatId, role: 'ASSISTANT', content: 'Otra respuesta',
      metadata: JSON.stringify({ idempotencyKey: request.idempotencyKey, streamId: request.streamId, regeneration: { attempt: 1 } }) }
    mockFetch.mockResolvedValueOnce(jsonError(200, { chat: { id: chatId, userId: owner, messages: [question, answer] } }))
    const { chat } = await api.getChat(chatId, { readOnly: true, cache: 'no-store' })
    expect(chat.messages).toEqual([question, answer])
    for (const key of [original, request.idempotencyKey]) {
      expect(confirmedTurnPair(chat, { owner, chatId, key, prompt })).toBeUndefined()
    }
    expect(pendingTurnReplayState(chat.messages, { idempotencyKey: original })).toBe('superseded')
    expect(mockFetch).toHaveBeenCalledTimes(2)
    const [url, init] = mockFetch.mock.calls[1]
    expect(url).toMatch(/\/chats\/chat-a$/)
    expect(init.method || 'GET').toBe('GET')
    expect(init.body).toBeUndefined()
  })

  it('keeps a simultaneous caller read-only after pending without a tool or text frame', async () => {
    const initial = { ...sseResponse(''), body: sseBody(''), headers: new Headers({ 'X-Stream-Cursor': 'fake-owner:0' }) }
    mockFetch.mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(replicaPending())
      .mockResolvedValueOnce(sseFrames([{ type: 'error', code: 'sandbox_at_capacity', retryable: true }]))
      .mockResolvedValueOnce(sseResponse('duplicada'))
    const data = { ...streamData, chatId: 'chat-a', idempotencyKey: 'same-turn' }
    const onClose = vi.fn()
    const onError = vi.fn()
    const onData = vi.fn()
    const onAgentActivity = vi.fn()
    const tryRecoverPersistedTurn = vi.fn(async () => false)
    const first = api.generateAIStream(data, onData, onClose, onError)
    const second = api.generateAIStream(data, onData, onClose, onError, undefined, { tryRecoverPersistedTurn, onAgentActivity })
    await vi.runAllTimersAsync()
    await Promise.all([first, second])
    expect(tryRecoverPersistedTurn).toHaveBeenCalledExactlyOnceWith({ attempts: 1 })
    expect(generateCalls().map(([, init]) => new Headers(init.headers).get('Last-Event-ID')))
      .toEqual([null, 'fake-owner:0', 'fake-owner:0'])
    expect(onData).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(onAgentActivity).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledTimes(2)
    for (const [error] of onError.mock.calls) expect(error.retryable).toBe(false)
  })

  it('honours Stop even while the pending history read has not returned', async () => {
    const controller = new AbortController()
    const onClose = vi.fn()
    const onError = vi.fn()
    let resolve!: (value: boolean) => void
    const tryRecoverPersistedTurn = vi.fn().mockResolvedValueOnce(false)
      .mockImplementationOnce(() => new Promise<boolean>(finish => {
        resolve = finish
        controller.abort()
      }))
    mockFetch.mockResolvedValueOnce(interruptedAgent('tool_executing', 'fake-owner:0'))
      .mockResolvedValueOnce(replicaPending())
    const promise = api.generateAIStream(streamData, vi.fn(), onClose, onError, controller.signal, { tryRecoverPersistedTurn })
    await vi.runAllTimersAsync()
    expect(onError).toHaveBeenCalledOnce()
    resolve(true)
    await promise
    expect(onClose).not.toHaveBeenCalled()
    expect(onError.mock.calls[0][0].name).toBe('AbortError')
    expect(generateCalls()).toHaveLength(2)
  })

  it('never resets the cursor and starts fresh after execution and an explicitly retryable SSE error', async () => {
    const response = sseFrames([
      { type: 'tool_executing', seq: 2, blockIndex: 1, id: 'one', name: 'write_file' },
      { type: 'tool_result', seq: 3, blockIndex: 1, id: 'one', name: 'write_file' },
      { type: 'error', code: 'sandbox_at_capacity', retryable: true, status: 503 },
    ])
    response.headers.set('X-Stream-Cursor', 'test:1')
    mockFetch.mockResolvedValueOnce(response).mockResolvedValueOnce(sseResponse('duplicada'))
    const onAgentActivity = vi.fn()
    const { chunks, onError } = await run({ onAgentActivity })
    expect(generateCalls()).toHaveLength(1)
    expect(chunks).toEqual([])
    expect(onAgentActivity).toHaveBeenCalledOnce()
    expect(onError.mock.calls[0][0]).toMatchObject({ agentActivity: true, retryable: false })
  })

  it.each([true, false])('a racing draft after an action only reads its persisted turn, found=%s', async found => {
    mockFetch.mockResolvedValueOnce(sseFrames([
      { type: 'tool_executing', seq: 2, blockIndex: 1, id: 'one', name: 'write_file' },
      { content: 'original' },
    ])).mockResolvedValueOnce(sseResponse('duplicada'))
    const input = { ...streamData, idempotencyKey: 'test-racing-agent' }
    const first = vi.fn()
    const second = vi.fn()
    const error = vi.fn()
    const close = vi.fn()
    const tryRecoverPersistedTurn = vi.fn(async () => found)
    const a = api.generateAIStream(input, first, vi.fn(), vi.fn())
    const b = api.generateAIStream(input, second, close, error, undefined, { tryRecoverPersistedTurn })
    await vi.runAllTimersAsync()
    await Promise.all([a, b])
    expect(generateCalls()).toHaveLength(1)
    expect(tryRecoverPersistedTurn).toHaveBeenCalledExactlyOnceWith({ attempts: 1 })
    expect(first).toHaveBeenCalledExactlyOnceWith('original')
    expect(second).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledTimes(found ? 1 : 0)
    expect(error).toHaveBeenCalledTimes(found ? 0 : 1)
    if (!found) expect(error.mock.calls[0][0]).toMatchObject({ agentActivity: true, retryable: false })
  })

  it('re-POSTs after a retryable SSE error frame that arrives before any content', async () => {
    mockFetch
      .mockResolvedValueOnce(sseFrames([{
        type: 'error',
        code: 'sandbox_at_capacity',
        retryable: true,
        retryAfterSeconds: 1,
        message: 'Los entornos de ejecución están ocupados. Reintento en unos segundos.',
      }]))
      .mockResolvedValueOnce(sseResponse('ya hay entorno'))

    const { chunks, onClose, onError } = await run()

    expect(generateCalls()).toHaveLength(2)
    expect(chunks).toEqual(['ya hay entorno'])
    expect(onClose).toHaveBeenCalledOnce()
    expect(onError).not.toHaveBeenCalled()
    const secondHeaders = new Headers(generateCalls()[1][1].headers)
    expect(secondHeaders.has('Last-Event-ID')).toBe(false)
  })

  it('treats a retryable SSE error frame after content as terminal', async () => {
    mockFetch.mockResolvedValueOnce(sseFrames([
      { content: 'parte de la respuesta' },
      { type: 'error', code: 'sandbox_at_capacity', retryable: true, message: 'Los entornos de ejecución están ocupados.' },
    ]))

    const { chunks, onClose, onError } = await run()

    expect(generateCalls()).toHaveLength(1)
    expect(chunks).toEqual(['parte de la respuesta'])
    expect(onClose).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledOnce()
    const error = onError.mock.calls[0][0]
    expect(error.kind).toBe('rate_limited')
    // Terminal for the caller too: a durable replay would wipe the partial
    // answer the user is reading.
    expect(error.contentDelivered).toBe(true)
    expect(error.retryable).toBe(false)
  })

  it('waits out a restart (502 with an empty body) on HEAD /api/health/ready without spending attempts', async () => {
    // Down for the first probe of each wait, then up.
    let healthDownCalls = 0
    const generateResponses = [
      () => jsonError(502, null),
      () => jsonError(502, null),
      () => jsonError(500, { error: 'provider unavailable 1' }),
      () => jsonError(500, { error: 'provider unavailable 2' }),
      () => jsonError(500, { error: 'provider unavailable 3' }),
      () => jsonError(500, { error: 'provider unavailable 4' }),
      () => sseResponse('de vuelta'),
    ]
    mockFetch.mockImplementation(async (url: unknown) => {
      if (isHealth(url)) {
        if (healthDownCalls > 0) {
          healthDownCalls -= 1
          return jsonError(502, null)
        }
        return new Response('{"status":"ok"}', { status: 200 })
      }
      const next = generateResponses.shift()
      if (!next) throw new Error('unexpected generate call')
      const response = next()
      if (response.status === 502) healthDownCalls = 1
      return response
    })
    const onActivity = vi.fn()

    const { chunks, onClose, onError } = await run({ onActivity })

    expect(generateCalls()).toHaveLength(7)
    // Per wait: one failed probe and one good probe.
    expect(healthCalls()).toHaveLength(4)
    for (const [url, init] of healthCalls()) {
      expect(String(url)).toMatch(/\/health\/ready$/)
      expect((init as RequestInit).method).toBe('HEAD')
    }
    expect(onActivity.mock.calls.filter(([text]) => text === RESTARTING_ACTIVITY)).toHaveLength(1)
    expect(chunks).toEqual(['de vuelta'])
    expect(onClose).toHaveBeenCalledOnce()
    expect(onError).not.toHaveBeenCalled()
  })

  it('never shows «HTTP 502» when a restart outlasts the budgets', async () => {
    mockFetch.mockImplementation(async (url: unknown) => (
      isHealth(url) ? jsonError(502, null) : jsonError(502, null)
    ))

    const { onError } = await run()

    expect(onError).toHaveBeenCalledOnce()
    const error = onError.mock.calls[0][0]
    expect(error.message).not.toMatch(/HTTP\s*\d{3}/)
    expect(error.message).toMatch(/actualiz/i)
    // Nothing retries any more: the terminal line must not say it does.
    expect(error.message).not.toMatch(/Reintentando/i)
    expect(error.message).toBe(GENERATE_ERROR_COPY.restarting)
    expect(error.kind).toBe('restarting')
  })

  it('waits out an explicit server_restarting drain without spending attempts, even while health stays up', async () => {
    // During a graceful drain the old process still answers health: the
    // explicit code alone keeps the wait free, within the restart budget.
    const drains = 6 // more than the 5 transport attempts
    let served = 0
    mockFetch.mockImplementation(async (url: unknown) => {
      if (isHealth(url)) return new Response(null, { status: 204 })
      served += 1
      if (served <= drains) {
        return jsonError(503, { error: 'server_restarting', code: 'server_restarting', retryable: true }, { 'Retry-After': '5' })
      }
      return sseResponse('servidor nuevo')
    })
    const onActivity = vi.fn()

    const startedAt = Date.now()
    const { chunks, onClose, onError } = await run({ onActivity })

    expect(generateCalls()).toHaveLength(drains + 1)
    expect(chunks).toEqual(['servidor nuevo'])
    expect(onClose).toHaveBeenCalledOnce()
    expect(onError).not.toHaveBeenCalled()
    expect(onActivity.mock.calls.filter(([text]) => text === RESTARTING_ACTIVITY)).toHaveLength(1)
    // Never sooner than Retry-After, backing off, and within the 120 s budget.
    const elapsed = Date.now() - startedAt
    expect(elapsed).toBeGreaterThanOrEqual(drains * 5_000)
    expect(elapsed).toBeLessThanOrEqual(RESTART_MAX_WAIT_MS + 20_000)
  })

  it('stops waiting for an explicit drain after the restart budget, then uses the transport budget', async () => {
    mockFetch.mockImplementation(async (url: unknown) => {
      if (isHealth(url)) return new Response(null, { status: 204 })
      return jsonError(503, { error: 'server_restarting', code: 'server_restarting', retryable: true }, { 'Retry-After': '5' })
    })

    const { onClose, onError } = await run()

    expect(onClose).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledOnce()
    const error = onError.mock.calls[0][0]
    expect(error.kind).toBe('restarting')
    expect(error.message).toBe(GENERATE_ERROR_COPY.restarting)
    // Bounded: the free drain retries plus at most the transport budget.
    expect(generateCalls().length).toBeLessThanOrEqual(30)
  })

  it('uses the follower connect timeout right after a connect timeout and enforces the total budget', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const startedAt: number[] = []
    mockFetch.mockImplementation((_url: unknown, init: RequestInit) => {
      startedAt.push(Date.now())
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
      })
    })

    const { onClose, onError } = await run()

    // 20 s, then 65 s (follower), then what is left of the 150 s budget.
    expect(startedAt).toHaveLength(3)
    const connectMs = [
      startedAt[1] - startedAt[0],
      startedAt[2] - startedAt[1],
    ]
    expect(connectMs[0]).toBeGreaterThanOrEqual(GENERATE_STREAM_CONNECT_MS)
    expect(connectMs[0]).toBeLessThan(GENERATE_STREAM_CONNECT_MS + 1_000)
    expect(connectMs[1]).toBeGreaterThanOrEqual(GENERATE_FOLLOWER_CONNECT_MS)
    expect(connectMs[1]).toBeLessThan(GENERATE_FOLLOWER_CONNECT_MS + 1_000)
    expect(GENERATE_STREAM_CONNECT_MS + GENERATE_FOLLOWER_CONNECT_MS * 2).toBe(GENERATE_TOTAL_CONNECT_BUDGET_MS)
    expect(onClose).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledOnce()
    const error = onError.mock.calls[0][0]
    expect(error.kind).toBe('transport')
    expect(error.message).not.toMatch(/timeout|HTTP/i)
  })

  it('goes back to the normal connect timeout once an attempt did not time out', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const startedAt: number[] = []
    let call = 0
    mockFetch.mockImplementation((_url: unknown, init: RequestInit) => {
      startedAt.push(Date.now())
      call += 1
      if (call === 2) return Promise.resolve(jsonError(500, { error: 'provider unavailable' }))
      if (call === 4) return Promise.resolve(sseResponse('conectado'))
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
      })
    })

    const { chunks, onError } = await run()

    expect(startedAt).toHaveLength(4)
    // Attempt 3 follows a 500 (not a connect timeout): plain 20 s timeout.
    const thirdConnectMs = startedAt[3] - startedAt[2]
    expect(thirdConnectMs).toBeGreaterThanOrEqual(GENERATE_STREAM_CONNECT_MS)
    expect(thirdConnectMs).toBeLessThan(GENERATE_STREAM_CONNECT_MS + 5_000)
    expect(chunks).toEqual(['conectado'])
    expect(onError).not.toHaveBeenCalled()
  })

  it('stops the live reader and its pending duplicate when a different account starts', async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({ start(c) { controller = c }, cancel })
    mockFetch
      .mockResolvedValueOnce({ ok: true, status: 200, headers: new Headers(), body })
      .mockResolvedValue(sseResponse('Cuenta nueva'))
    const prior = { onData: vi.fn(), onClose: vi.fn(), onError: vi.fn() }
    const data = { ...streamData, chatId: 'old', idempotencyKey: 'stable-turn' }
    const first = api.generateAIStream(data, prior.onData, prior.onClose, prior.onError)
    const duplicate = api.generateAIStream(data, prior.onData, prior.onClose, prior.onError)
    await vi.advanceTimersByTimeAsync(0)
    expect(generateCalls()).toHaveLength(1)
    api.setToken('fictional-user-two')
    await vi.advanceTimersByTimeAsync(0)
    if (!cancel.mock.calls.length) {
      controller.enqueue(new TextEncoder().encode('data: {"content":"Tardío"}\n\ndata: [DONE]\n\n'))
      controller.close()
    }
    await Promise.all([first, duplicate])
    expect(cancel).toHaveBeenCalledOnce()
    expect(prior.onData).not.toHaveBeenCalled()
    expect(prior.onClose).not.toHaveBeenCalled()
    expect(prior.onError).toHaveBeenCalledTimes(2)
    for (const [err] of prior.onError.mock.calls) expect(err).toMatchObject({ name: 'AbortError', retryable: false })
    expect(generateCalls()).toHaveLength(1)
    const fresh = await run({}, { chatId: 'new', idempotencyKey: 'stable-turn' })
    expect(fresh.chunks).toEqual(['Cuenta nueva'])
    expect(generateCalls()).toHaveLength(2)
  })

  it('cannot finish the old session with a late history recovery', async () => {
    const done = vi.fn()
    const fail = vi.fn()
    const cleanup = vi.fn()
    let resolve!: (ok: boolean) => void
    const recover = vi.fn(() => new Promise<boolean>(finish => { resolve = finish }))
    mockFetch.mockResolvedValueOnce(new Response('data: [DONE]\n\n', { status: 200 }))
    const pending = api.generateAIStream(streamData, vi.fn(), done, fail, undefined, {
      tryRecoverPersistedTurn: recover, finish: cleanup,
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(recover).toHaveBeenCalledOnce()
    api.setToken('another-account')
    resolve(true)
    await vi.runAllTimersAsync()
    await pending
    expect(done).not.toHaveBeenCalled()
    expect(fail).toHaveBeenCalledOnce()
    expect(fail.mock.calls[0][0]).toMatchObject({ name: 'AbortError', retryable: false })
    expect(cleanup).toHaveBeenCalledOnce()
    expect(generateCalls()).toHaveLength(1)
  })

  it('does not resend an earlier user’s prompt if the session changes during backoff', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('socket closed')).mockResolvedValue(sseResponse('Obsoleto'))
    const fail = vi.fn()
    const paint = vi.fn()
    const pending = api.generateAIStream(streamData, paint, vi.fn(), fail)
    await vi.advanceTimersByTimeAsync(0)
    expect(generateCalls()).toHaveLength(1)
    api.setToken(null)
    api.setToken('after-switch')
    await vi.runAllTimersAsync()
    await pending
    expect(generateCalls()).toHaveLength(1)
    expect(paint).not.toHaveBeenCalled()
    expect(fail).toHaveBeenCalledOnce()
    expect(fail.mock.calls[0][0]).toMatchObject({ name: 'AbortError', retryable: false })
  })

  it('lets two different chats with a coincident turn key progress independently', async () => {
    let release!: () => void
    mockFetch.mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve(sseResponse('Primero'))
    })).mockResolvedValueOnce(sseResponse('Segundo'))
    const data = { ...streamData, idempotencyKey: 'same-turn' }
    const one = vi.fn()
    const two = vi.fn()
    const first = api.generateAIStream({ ...data, chatId: 'first' }, one, vi.fn(), vi.fn())
    const second = api.generateAIStream({ ...data, chatId: 'second' }, two, vi.fn(), vi.fn())
    await vi.advanceTimersByTimeAsync(0)
    const beforeRelease = two.mock.calls.length
    release()
    await Promise.all([first, second])
    expect(beforeRelease).toBe(1)
    expect(one).toHaveBeenCalledExactlyOnceWith('Primero')
    expect(two).toHaveBeenCalledExactlyOnceWith('Segundo')
  })

  it.each([[true, false], [false, true], [true, true]])(
    'a concurrent follower of a queued turn only reads the receipt (queue flags %s/%s)', async (firstQueued, secondQueued) => {
      let release!: () => void
      mockFetch.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(sseResponse('primera')) }))
        .mockImplementationOnce(async () => sseResponse('duplicada'))
      const data = { ...streamData, ...capTurn }
      const tryRecoverPersistedTurn = vi.fn(async () => true)
      const onClose = vi.fn(), onError = vi.fn(), onData = vi.fn()
      const first = api.generateAIStream(data, onData, onClose, onError, undefined, { fromComposerQueue: firstQueued })
      const second = api.generateAIStream(data, onData, onClose, onError, undefined, { fromComposerQueue: secondQueued, tryRecoverPersistedTurn })
      await vi.advanceTimersByTimeAsync(10)
      release()
      await vi.runAllTimersAsync()
      await Promise.all([first, second])
      expect(generateCalls()).toHaveLength(1)
      expect(onData.mock.calls).toEqual([['primera']])
      expect(tryRecoverPersistedTurn).toHaveBeenCalledOnce()
      expect(onClose).toHaveBeenCalledTimes(2)
      expect(onError).not.toHaveBeenCalled()
    },
  )

  it('runs one network loop per turn key in a tab (second caller waits)', async () => {
    let releaseFirst!: () => void
    mockFetch
      .mockImplementationOnce(() => new Promise((resolve) => {
        releaseFirst = () => resolve(sseResponse('primera'))
      }))
      .mockImplementationOnce(async () => sseResponse('segunda'))

    const first = { chunks: [] as string[], onClose: vi.fn(), onError: vi.fn() }
    const second = { chunks: [] as string[], onClose: vi.fn(), onError: vi.fn() }
    const data = { ...streamData, idempotencyKey: 'turn-single-flight' }
    const p1 = api.generateAIStream(data, (c) => first.chunks.push(c), first.onClose, first.onError)
    const p2 = api.generateAIStream(data, (c) => second.chunks.push(c), second.onClose, second.onError)
    await vi.advanceTimersByTimeAsync(10)

    expect(api.isGenerateTurnInFlight('turn-single-flight')).toBe(true)
    expect(generateCalls()).toHaveLength(1)

    releaseFirst()
    await vi.runAllTimersAsync()
    await Promise.all([p1, p2])

    expect(generateCalls()).toHaveLength(2)
    expect(first.chunks).toEqual(['primera'])
    expect(second.chunks).toEqual(['segunda'])
    expect(first.onClose).toHaveBeenCalledOnce()
    expect(second.onClose).toHaveBeenCalledOnce()
    expect(api.isGenerateTurnInFlight('turn-single-flight')).toBe(false)
  })
})
