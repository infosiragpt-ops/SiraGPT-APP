// Only the API origin and the synthetic login are substituted. The client
// sees a real broken socket before receiving any stream headers or bytes.
import { expect, it, vi } from 'vitest'
import { apiClient, type GenerateStreamRequest } from '@/lib/api'
import { clearAuthenticatedFetchCsrfCache } from '@/lib/authenticated-fetch'
import { pollPersistedAssistantTurn } from '@/lib/recover-persisted-turn'
import { confirmedTurnPair } from '@/lib/chat/turn-review'

vi.mock('@/lib/client-logs', () => ({ reportClientLog: vi.fn() }))

it('recovers only a confirmed composer turn after losing its entire response', async () => {
  const origin = String(process.env.SIRA_QA_COMPOSER_ORIGIN)
  expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  const template: GenerateStreamRequest = JSON.parse(String(process.env.SIRA_QA_COMPOSER_BODY))
  const nativeFetch = globalThis.fetch
  const calls: string[] = []
  let firstBody = ''
  apiClient.setToken('local-composer-fixture')
  clearAuthenticatedFetchCsrfCache()
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const { pathname } = new URL(String(input), origin)
    const headers = new Headers(init.headers)
    const method = init.method || 'GET'
    const cursor = headers.get('Last-Event-ID')
    calls.push([method, pathname, cursor].filter(Boolean).join(' '))
    if (!firstBody && method === 'POST') firstBody = String(init.body)
    return nativeFetch(origin + pathname, {
      ...init, redirect: 'error',
      headers: { 'content-type': 'application/json', ...(cursor ? { 'Last-Event-ID': cursor } : {}) },
    })
  })
  try {
    // Same prompt, same chat. Two real completions, one provider failure
    // after a write, then one explicit Stop. All four have assistant text.
    for (const [index, expected] of ['completed', 'completed', 'failed', 'interrupted'].entries()) {
      const key = 'chat-send-synthetic-' + index
      const request = { ...template, chatId: 'chat-1', idempotencyKey: key, streamId: 'stream-' + index }
      const receipt = { owner: 'owner', chatId: request.chatId, key, prompt: request.prompt }
      const onData = vi.fn(), onClose = vi.fn(), onError = vi.fn()
      const snapshots: { length: number; accepted: boolean }[] = []
      await apiClient.generateAIStream(request, onData, onClose, onError, undefined, {
        fromComposerQueue: true,
        tryRecoverPersistedTurn: async () => {
          const recovered = await pollPersistedAssistantTurn({
            chatId: request.chatId, pending: { idempotencyKey: key }, attempts: 2, delayMs: 10,
            getChat: async id => {
              const payload = await apiClient.getChat(id, { cache: 'no-store' })
              const pair = confirmedTurnPair(payload.chat, receipt)
              snapshots.push({ length: payload.chat.messages.length, accepted: Boolean(pair) })
              if (pair) {
                expect(pair.question.content).toBe(request.prompt)
                expect(pair.q).toBe(index * 2)
                expect(pair.a).toBe(index * 2 + 1)
                expect(confirmedTurnPair(payload.chat, { ...receipt, owner: 'other' })).toBeUndefined()
                expect(confirmedTurnPair(payload.chat, { ...receipt, chatId: 'other-chat' })).toBeUndefined()
                expect(confirmedTurnPair(payload.chat, { ...receipt, prompt: 'Otro pedido' })).toBeUndefined()
              }
              return pair ? payload : null
            },
          })
          return Boolean(recovered)
        },
      })
      expect(calls.splice(0)).toEqual(['POST /api/ai/generate', 'GET /api/chats/chat-1', 'GET /api/chats/chat-1'])
      expect(snapshots).toEqual([
        { length: index * 2, accepted: false },
        { length: index * 2 + 2, accepted: expected === 'completed' },
      ])
      expect(onData).not.toHaveBeenCalled()
      if (expected === 'completed') {
        expect(onClose).toHaveBeenCalledOnce()
        expect(onError).not.toHaveBeenCalled()
      } else {
        expect(onClose).not.toHaveBeenCalled()
        expect(onError).toHaveBeenCalledOnce()
        expect(onError.mock.calls[0][0]).toMatchObject({ retryable: false })
      }
    }

    // Positive proof that a second submission really trips the monitor.
    // Only the proxy receives this deliberate duplicate, never the API.
    const duplicate = await nativeFetch(origin + '/api/ai/generate', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: firstBody, redirect: 'error',
    })
    expect(duplicate.status).toBe(409)
    expect(await duplicate.json()).toEqual({ blocked: 'duplicate_dispatch' })
  } finally {
    apiClient.setToken(null)
    vi.unstubAllGlobals()
  }
})
