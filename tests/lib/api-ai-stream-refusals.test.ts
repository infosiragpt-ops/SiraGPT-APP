import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { apiClient as api } from '@/lib/api'
import { clearAuthenticatedFetchCsrfCache } from '@/lib/authenticated-fetch'
import { reportClientLog } from '@/lib/client-logs'
import { STOPPED_ON_THE_WAY_MESSAGE, TOO_LONG_MESSAGE } from '@/lib/generate-retry-policy'

// Prod, 2026-12-27: two long analyses were refused in under 400 ms. The person
// read «No se pudo procesar la solicitud» and the row in Admin → Logs had no
// status, no code and no request. Every refusal says why, and is told whole.

vi.mock('@/lib/client-logs', () => ({ reportClientLog: vi.fn() }))

const mockFetch = vi.fn()
const REQUEST = 'req-7f31'

async function refusal(response: Response) {
  mockFetch.mockResolvedValueOnce(response)
  const onError = vi.fn()
  const promise = api.generateAIStream(
    { provider: 'OpenAI', model: 'gpt-6-luna', prompt: 'Analiza la paradoja', streamId: 's-1', chatId: 'chat-1', idempotencyKey: 'k-1' } as never,
    vi.fn(), vi.fn(), onError,
  )
  await vi.runAllTimersAsync()
  await promise
  const told = vi.mocked(reportClientLog).mock.calls.at(-1)?.[0] as Record<string, any>
  return { message: onError.mock.calls[0][0].message as string, status: told?.status, code: told?.turn?.code, reason: told?.turn?.reason, requestId: told?.requestId, sends: mockFetch.mock.calls.length }
}
const answer = (status: number, body: string, type: string) => new Response(body, { status, headers: { 'Content-Type': type, 'X-Request-Id': REQUEST } })
const json = (status: number, body: object) => answer(status, JSON.stringify(body), 'application/json')

describe('a refused message says why, and its row in the logs can be followed', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    globalThis.fetch = mockFetch as unknown as typeof fetch
    mockFetch.mockReset()
    vi.clearAllMocks()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    api.setToken('bearer-refusals')
    clearAuthenticatedFetchCsrfCache()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    api.setToken(null)
  })

  it('the sentence of SiraGPT reaches the person as it is', async () => {
    const sentence = 'Comparte la URL del repositorio o pega el código que quieres revisar en este chat.'
    expect(await refusal(json(409, { error: 'repository_required', code: 'repository_required', message: sentence }))).toEqual({
      message: sentence, status: 409, code: 'repository_required', reason: 'http_error', requestId: REQUEST, sends: 1,
    })
  })

  it('a refusal that SiraGPT did not write is told as such', async () => {
    const page = '<html><head><title>Attention Required!</title></head><body>Sorry, you have been blocked</body></html>'
    expect(await refusal(answer(403, page, 'text/html'))).toEqual({
      message: STOPPED_ON_THE_WAY_MESSAGE, status: 403, code: 'answer_unreadable', reason: 'http_error', requestId: REQUEST, sends: 1,
    })
    expect(STOPPED_ON_THE_WAY_MESSAGE).toMatch(/antes de llegar a SiraGPT/)
  })

  it('a message that is too long is told as too long', async () => {
    expect((await refusal(answer(413, '<h1>413 Payload Too Large</h1>', 'text/html'))).message).toBe(TOO_LONG_MESSAGE)
    expect((await refusal(json(413, { error: 'payload_too_large' }))).message).toBe(TOO_LONG_MESSAGE)
  })

  it('a refusal by rule says what to change', async () => {
    const sentence = 'El mensaje pide saltarse las reglas de seguridad y no se envió al modelo. Quita esa parte y vuelve a intentarlo.'
    expect(await refusal(json(400, { error: 'injection', code: 'security.prompt_injection', message: sentence }))).toMatchObject({
      message: sentence, status: 400, code: 'security.prompt_injection', sends: 1,
    })
  })
})
