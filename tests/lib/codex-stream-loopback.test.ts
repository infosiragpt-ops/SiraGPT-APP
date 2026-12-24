// @vitest-environment jsdom
// Real SSE route, wire, client and React hook. No account, Redis, database,
// project writes or provider. The fixture injects only synthetic rows.
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { createRequire } from 'node:module'
import { once } from 'node:events'
import { performance } from 'node:perf_hooks'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'

const load = createRequire(path.resolve(__dirname, '../../backend/package.json'))
const root = path.dirname(path.dirname(load.resolve('./src/routes/codex'))) + path.sep
const saved = Object.entries(load.cache).filter(([name]) => name.startsWith(root))
const userId = 'stream-owner', projectId = 'stream-project'
const events = [1, 2, 3, 4].map(seq => ({
  seq, type: seq === 1 || seq === 4 ? 'run_status' : 'narrative_delta',
  payload: seq === 1 || seq === 4 ? { status: seq === 1 ? 'running' : 'done' } : { text: seq === 2 ? 'Uno ' : 'dos' },
}))
const requests: { url: string; method: string; cursor: string; at: number }[] = []
const writes: (number | string)[] = []
const reads: number[] = []
let server: Server
let useCodexRun: typeof import('@/lib/codex/use-codex-run').useCodexRun

function stub(mod: string, exports: unknown) {
  const id = load.resolve(mod)
  load.cache[id] = { id, filename: id, loaded: true, exports } as NodeJS.Module
}

beforeAll(async () => {
  for (const [name] of saved) delete load.cache[name]
  vi.stubEnv('CODEX_AGENT_V2', '1')
  stub('./src/middleware/auth', {
    authenticateToken(req: any, _res: unknown, next: () => void) { req.user = { id: userId }; next() },
  })
  stub('./src/services/codex/redis-pubsub', { createRunSubscriber: async () => null })
  stub('./src/config/database', {
    codexProject: {},
    codexRun: {
      async findFirst({ where }: any) {
        if (where.userId !== userId || (where.id === 'revoked' && requests.length > 1)) return null
        return { id: where.id, userId, projectId, mode: 'build', status: where.id === 'resume' ? 'done' : 'cancelled' }
      },
    },
    codexEvent: {
      async findMany({ where, take }: any) {
        if (where.run?.userId !== userId) throw new Error('Expected an owner-scoped page')
        reads.push(where.seq.gt)
        const rows = where.runId === 'resume' ? events : events.slice(0, 2)
        return rows.filter(e => e.seq > where.seq.gt).slice(0, take)
      },
    },
  })
  const app = load('express')()
  app.use((req: any, res: any, next: () => void) => {
    requests.push({ method: req.method, url: req.url, cursor: req.get('Last-Event-ID') || '', at: performance.now() })
    if (req.method !== 'GET') return res.sendStatus(405)
    if (req.path.endsWith('/resume/stream') && requests.length === 1) {
      return res.set('Retry-After', '1').sendStatus(503)
    }
    if (req.path.endsWith('/runs/uncertain')) return res.sendStatus(503)
    const write = res.write.bind(res)
    res.write = (line: string) => {
      const { seq } = JSON.parse(line.slice(6))
      // Clip the third SSE frame after two confirmed frames, just like an
      // intermediary closing a response in the middle of a JSON document.
      if (req.path.endsWith('/resume/stream') && seq === 3 && !req.get('Last-Event-ID')) {
        writes.push('partial 3')
        res.end(line.slice(0, 19))
        return true
      }
      writes.push(seq)
      return write(line)
    }
    next()
  })
  app.use('/api/codex', load('./src/routes/codex'))
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const local = globalThis.fetch
  vi.stubGlobal('fetch', (url: RequestInfo | URL, init: RequestInit) => {
    if (new URL(String(url)).origin !== origin) throw new Error('Unexpected stream origin')
    return local(url, init)
  })
  vi.stubEnv('NEXT_PUBLIC_API_URL', origin + '/api')
  useCodexRun = (await import('@/lib/codex/use-codex-run')).useCodexRun
})

afterEach(() => {
  cleanup()
  requests.length = writes.length = reads.length = 0
})
afterAll(async () => {
  if (server) await new Promise<void>(resolve => {
    server.close(() => resolve())
    server.closeAllConnections()
  })
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  for (const name of Object.keys(load.cache)) if (name.startsWith(root)) delete load.cache[name]
  for (const [name, mod] of saved) load.cache[name] = mod
})

const stream = (id: string, after: number) => 'GET /api/codex/runs/' + id + '/stream?afterSeq=' + after +
  (after ? ' Last-Event-ID=' + after : '')
const trace = () => requests.map(r => r.method + ' ' + r.url + (r.cursor ? ' Last-Event-ID=' + r.cursor : ''))

it('follows Retry-After once, recovers a clipped frame by cursor and renders each event once', async () => {
  const { result } = renderHook(() => useCodexRun('resume', projectId, 'build'))
  await waitFor(() => expect(result.current.status).toBe('done'), { timeout: 12_000 })
  expect(trace()).toEqual([stream('resume', 0), stream('resume', 0), stream('resume', 2)])
  expect(requests[1].at - requests[0].at).toBeGreaterThanOrEqual(950)
  expect(writes).toEqual([1, 2, 'partial 3', 3, 4])
  expect(reads).toEqual([0, 2])
  expect([...result.current.state.seen]).toEqual([1, 2, 3, 4])
  expect(result.current.state.items).toEqual([expect.objectContaining({ kind: 'narrative', text: 'Uno dos' })])
  expect(result.current.active).toBe(false)
}, 15_000)

it.each(['receipt', 'uncertain', 'revoked'])('recovers a missing terminal frame only with the correct receipt (%s)', async id => {
  const { result } = renderHook(() => useCodexRun(id, projectId, 'build'))
  await waitFor(() => expect(result.current.issue ?? result.current.status)
    .toBe(id === 'receipt' ? 'cancelled' : id === 'revoked' ? 'unavailable' : 'uncertain'), { timeout: 12_000 })
  const expected = [stream(id, 0), stream(id, 2)]
  if (id !== 'revoked') expected.push(stream(id, 2), 'GET /api/codex/projects/' + projectId + '/runs/' + id)
  expect(trace()).toEqual(expected)
  expect(writes).toEqual([1, 2])
  expect(reads).toEqual(id === 'revoked' ? [0] : [0, 2, 2])
  expect([...result.current.state.seen]).toEqual(id === 'revoked' ? [] : [1, 2])
  expect(result.current.active).toBe(false)
}, 15_000)
