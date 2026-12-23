import { afterEach, describe, it, expect, vi } from 'vitest'
import { createSSEParser, openRunStream } from '@/lib/codex/run-stream'

describe('createSSEParser', () => {
  it('parses complete data frames', () => {
    const p = createSSEParser()
    const out = p.push('data: {"seq":1,"type":"run_status","data":{"status":"running"}}\n\n')
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ seq: 1, type: 'run_status' })
  })

  it('buffers partial frames across chunks', () => {
    const p = createSSEParser()
    expect(p.push('data: {"seq":1,')).toHaveLength(0) // incomplete
    const out = p.push('"type":"narrative_delta","data":{"text":"hi"}}\n\n')
    expect(out).toHaveLength(1)
    expect(out[0].type).toBe('narrative_delta')
  })

  it('parses multiple frames in one chunk and skips malformed JSON', () => {
    const p = createSSEParser()
    const out = p.push('data: {"seq":1,"type":"a"}\n\ndata: not-json\n\ndata: {"seq":2,"type":"b"}\n\n')
    expect(out.map((e) => e.type)).toEqual(['a', 'b'])
  })

  it('tolerates CRLF line endings', () => {
    const p = createSSEParser()
    const out = p.push('data: {"seq":1,"type":"x"}\r\n\r\n')
    expect(out).toHaveLength(1)
  })

  it('parses a CRLF separator split at every byte boundary', () => {
    const raw = 'data: {"seq":1,"type":"run_status"}\r\n\r\n'
    for (let i = 0; i <= raw.length; i++) {
      const parser = createSSEParser()
      expect([...parser.push(raw.slice(0, i)), ...parser.push(raw.slice(i))]).toEqual([{ seq: 1, type: 'run_status' }])
    }
  })
})

function streamResponse(frames: string[]) {
  const enc = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(ctrl) {
      for (const f of frames) ctrl.enqueue(enc.encode(f))
      ctrl.close()
    },
  })
  return { ok: true, status: 200, body } as unknown as Response
}

describe('openRunStream', () => {
  it('emits events, tracks status, and ends on a terminal run_status', async () => {
    const events: string[] = []
    let finalStatus = ''
    const fetchImpl = (async () => streamResponse([
      'data: {"seq":1,"type":"run_status","data":{"status":"running"}}\n\n',
      'data: {"seq":2,"type":"narrative_delta","data":{"text":"hola"}}\n\n',
      'data: {"seq":3,"type":"run_status","data":{"status":"done"}}\n\n',
    ])) as unknown as typeof fetch

    const handle = openRunStream({
      runId: 'run-1',
      onEvent: (e) => events.push(e.type),
      onStatus: (s) => { finalStatus = s },
      fetchImpl,
      token: 't',
    })
    await handle.done
    expect(events).toContain('narrative_delta')
    expect(finalStatus).toBe('done')
  })

  it('custom terminalStatuses: waiting_approval resolves done (auto-approve engine); default reconnects', async () => {
    // Mirror the REAL server: after the waiting_approval frame the connection
    // STAYS OPEN (the server only closes on its own hard-terminal set) — the
    // client must break out of read() itself, not wait for socket close.
    let calls = 0
    const openBody = () =>
      ({ ok: true, status: 200, body: new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.enqueue(new TextEncoder().encode('data: {"seq":1,"type":"run_status","data":{"status":"waiting_approval"}}\n\n'))
          // never close — heartbeats would keep trickling in production
        },
      }) }) as unknown as Response
    const fetchImpl = (async () => {
      calls += 1
      return openBody()
    }) as unknown as typeof fetch
    let status = ''
    const handle = openRunStream({
      runId: 'plan-1',
      onEvent: () => {},
      onStatus: (s) => { status = s },
      fetchImpl,
      token: 't',
      terminalStatuses: ['done', 'error', 'cancelled', 'waiting_approval'],
    })
    await handle.done
    expect(status).toBe('waiting_approval')
    expect(calls).toBe(1) // resolved on the parked status — no reconnect loop

    // Default behavior unchanged: waiting_approval is NOT terminal → it
    // reconnects (human-gated panel keeps streaming); close() ends it.
    let calls2 = 0
    const fetch2 = (async () => {
      calls2 += 1
      return streamResponse(['data: {"seq":1,"type":"run_status","data":{"status":"waiting_approval"}}\n\n'])
    }) as unknown as typeof fetch
    const h2 = openRunStream({ runId: 'plan-2', onEvent: () => {}, fetchImpl: fetch2, token: 't' })
    await new Promise((r) => setTimeout(r, 600))
    h2.close()
    await h2.done
    expect(calls2).toBeGreaterThan(1)
  })

  it('rejects done and stops (no reconnect storm) on a permanent client error like 404', async () => {
    let calls = 0
    let errored: unknown = null
    const fetchImpl = (async () => { calls += 1; return { ok: false, status: 404, body: null } as unknown as Response }) as unknown as typeof fetch
    const handle = openRunStream({ runId: 'gone', onEvent: () => {}, onError: (e) => { errored = e }, fetchImpl, token: 't' })
    await expect(handle.done).rejects.toThrow('stream http 404')
    expect(calls).toBe(1) // did not reconnect against a dead URL
    expect(errored).toBeInstanceOf(Error)
  })

  it('reconnects on a transient error (503) then succeeds', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls += 1
      if (calls === 1) return { ok: false, status: 503, body: null } as unknown as Response
      return streamResponse(['data: {"seq":1,"type":"run_status","data":{"status":"done"}}\n\n'])
    }) as unknown as typeof fetch
    const events: string[] = []
    const handle = openRunStream({ runId: 'r', onEvent: (e) => events.push(e.type), fetchImpl, token: 't', maxBackoffMs: 1 })
    await handle.done
    expect(calls).toBe(2) // retried the transient failure
    expect(events).toContain('run_status')
  })

  it('does not advance past an out-of-order seq and recovers the gap by replay', async () => {
    let calls = 0
    const urls: string[] = []
    const events: number[] = []
    const opens: boolean[] = []
    const reconnects: number[] = []
    const fetchImpl = (async (url: string) => {
      urls.push(url)
      calls += 1
      if (calls === 1) {
        return streamResponse(['data: {"seq":2,"type":"narrative_delta","data":{"text":"two"}}\n\n'])
      }
      return streamResponse([
        'data: {"seq":1,"type":"narrative_delta","data":{"text":"one"}}\n\n',
        'data: {"seq":2,"type":"narrative_delta","data":{"text":"two"}}\n\n',
        'data: {"seq":3,"type":"run_status","data":{"status":"done"}}\n\n',
      ])
    }) as unknown as typeof fetch

    const handle = openRunStream({
      runId: 'gap-run',
      onEvent: (e) => { if (typeof e.seq === 'number') events.push(e.seq) },
      onOpen: ({ reconnecting }) => opens.push(reconnecting),
      onReconnect: ({ attempt }) => reconnects.push(attempt),
      fetchImpl,
      token: 't',
      maxBackoffMs: 1,
    })
    await handle.done

    expect(events).toEqual([1, 2, 3])
    expect(opens).toEqual([false, true])
    expect(reconnects).toEqual([1])
    expect(new URL(urls[0]).searchParams.get('afterSeq')).toBe('0')
    expect(new URL(urls[1]).searchParams.get('afterSeq')).toBe('0')
  })

  it('backs off and fails with an actionable error when a gap never converges', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls += 1
      return streamResponse(['data: {"seq":2,"type":"narrative_delta","data":{"text":"orphan"}}\n\n'])
    }) as unknown as typeof fetch
    let error: unknown = null
    const handle = openRunStream({
      runId: 'permanent-gap',
      onEvent: () => {},
      onError: (value) => { error = value },
      fetchImpl,
      token: 't',
      maxGapRecoveries: 2,
      gapBackoffMs: 1,
      maxGapBackoffMs: 2,
    })

    await expect(handle.done).rejects.toThrow(/seq gap unresolved after 2 recoveries/)
    expect(calls).toBe(3)
    expect(error).toBeInstanceOf(Error)
    expect(String((error as Error).message)).toMatch(/last contiguous seq 0/)
  })

  it('passes afterSeq in the URL and the token only in the Authorization header', async () => {
    let calledUrl = ''
    let calledInit: RequestInit | undefined
    const fetchImpl = (async (url: string, init?: RequestInit) => { calledUrl = url; calledInit = init; return streamResponse(['data: {"seq":6,"type":"run_status","data":{"status":"done"}}\n\n']) }) as unknown as typeof fetch
    const handle = openRunStream({ runId: 'run-1', afterSeq: 5, onEvent: () => {}, fetchImpl, token: 'tok' })
    await handle.done
    expect(calledUrl).toContain('afterSeq=5')
    expect(calledUrl).not.toContain('token=tok')
    expect(calledUrl).toContain('/codex/runs/run-1/stream')
    expect(new Headers(calledInit?.headers).get('Authorization')).toBe('Bearer tok')
  })
})

describe('interrupted Codex transport', () => {
  afterEach(() => vi.useRealTimers())

  it('ignores a foreign terminal frame before the cursor or callback can observe it', async () => {
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => streamResponse([]))
      .mockResolvedValueOnce(streamResponse([
        'data: {"seq":1,"type":"run_status","data":{"status":"running"}}\n\n',
        'data: {"runId":"b","seq":2,"type":"run_status","data":{"status":"done"}}\n\n',
      ]))
      .mockResolvedValueOnce(streamResponse([
        'data: {"runId":"a","seq":2,"type":"run_status","data":{"status":"cancelled"}}\n\n',
        'data: {"runId":"a","seq":3,"type":"run_status","data":{"status":"done"}}\n\n',
      ]))
    const statuses: string[] = []
    const handle = openRunStream({
      runId: 'a', fetchImpl, onEvent: () => {}, onStatus: s => statuses.push(s), maxBackoffMs: 1,
    })
    await handle.done
    expect(statuses).toEqual(['running', 'cancelled'])
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(String(fetchImpl.mock.calls[1][0])).toContain('afterSeq=1')
    expect(new Headers(fetchImpl.mock.calls[1][1]?.headers).get('Last-Event-ID')).toBe('1')
  })

  it('backs off across transport failures and yields when the service stays unavailable', async () => {
    vi.useFakeTimers()
    const attempts: number[] = []
    const start = Date.now()
    const fetchImpl = vi.fn(async () => {
      attempts.push(Date.now() - start)
      return new Response('', { status: 503 })
    })
    const handle = openRunStream({ runId: 'a', fetchImpl, onEvent: () => {} })
    const done = expect(handle.done).rejects.toThrow('unavailable after repeated reconnects')
    await vi.advanceTimersByTimeAsync(120_000)
    await done
    expect(attempts).toEqual([0, 500, 1500, 3500, 7500, 15500])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels an in-progress reconnect delay right away', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi.fn(async () => streamResponse([]))
    const handle = openRunStream({ runId: 'a', fetchImpl, onEvent: () => {} })
    await vi.advanceTimersByTimeAsync(1)
    expect(vi.getTimerCount()).toBe(1)
    handle.close()
    await handle.done
    expect(vi.getTimerCount()).toBe(0)
    expect(fetchImpl).toHaveBeenCalledOnce()
  })

  it('uses the server delay for a rate limit without an extra transport retry', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi.fn(async () => streamResponse(['data: {"seq":1,"type":"run_status","data":{"status":"done"}}\n\n']))
      .mockResolvedValueOnce(new Response('', { status: 429, headers: { 'Retry-After': '7' } }))
    const handle = openRunStream({ runId: 'a', fetchImpl, onEvent: () => {} })
    await vi.advanceTimersByTimeAsync(6999)
    expect(fetchImpl).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    await handle.done
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps a healthy heartbeat alive but releases a stalled reader and its watchdog', async () => {
    vi.useFakeTimers()
    const cancel = vi.fn()
    let source!: ReadableStreamDefaultController<Uint8Array>
    const fetchImpl = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
      start(ctrl) { source = ctrl }, cancel,
    })))
    const handle = openRunStream({ runId: 'a', fetchImpl, onEvent: () => {} })
    const done = expect(handle.done).rejects.toThrow('idle beyond three heartbeats')
    await vi.advanceTimersByTimeAsync(25_000)
    source.enqueue(new TextEncoder().encode('data: {"type":"heartbeat"}\n\n'))
    await vi.advanceTimersByTimeAsync(74_999)
    expect(cancel).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await done
    expect(cancel).toHaveBeenCalledOnce()
    expect(fetchImpl).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('closes an uncooperative reader and skips a response arriving after close', async () => {
    const cancel = vi.fn()
    const stream = () => new Response(new ReadableStream<Uint8Array>({ cancel }))
    const blocked = Promise.withResolvers<void>()
    const onEvent = vi.fn()
    const handle = openRunStream({ runId: 'a', fetchImpl: async () => stream(), onOpen: () => blocked.resolve(), onEvent })
    await blocked.promise
    handle.close()
    await handle.done
    expect(cancel).toHaveBeenCalledOnce()
    const late = Promise.withResolvers<Response>()
    const started = Promise.withResolvers<void>()
    const onOpen = vi.fn()
    const second = openRunStream({ runId: 'b', onOpen, onEvent, fetchImpl: async () => { started.resolve(); return late.promise } })
    await started.promise
    second.close()
    late.resolve(stream())
    await second.done
    expect(cancel).toHaveBeenCalledTimes(2)
    expect(onEvent).not.toHaveBeenCalled()
    expect(onOpen).not.toHaveBeenCalled()
  })
})
