import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { invalidateAuthSession } from '@/lib/authenticated-fetch'
import { useCodexRun } from '@/lib/codex/use-codex-run'
import { reduceEvents } from '@/lib/codex/timeline-reducer'
import type { RunStreamOptions } from '@/lib/codex/run-stream'

const fixture = vi.hoisted(() => ({ stream: null as RunStreamOptions | null, close: vi.fn() }))
vi.mock('@/lib/codex/run-stream', () => ({
  openRunStream(opts: RunStreamOptions) {
    fixture.stream = opts
    const done = Promise.withResolvers<void>()
    return { done: done.promise, close() { fixture.close(); done.resolve() } }
  },
}))
vi.mock('@/lib/codex/timeline-reducer', async original => {
  const reducer = await original<typeof import('@/lib/codex/timeline-reducer')>()
  return { ...reducer, reduceEvents: vi.fn(reducer.reduceEvents) }
})

const batches = () => vi.mocked(reduceEvents).mock.calls.map(([batch]) => batch.map(event => event.seq))
const mount = () => renderHook(({ id }) => useCodexRun(id, 'project', 'build'), { initialProps: { id: 'a' } })
const delta = (seq?: number, text = 'x', stream = fixture.stream!) =>
  stream.onEvent({ runId: stream.runId, seq, type: 'narrative_delta', data: { text } })

afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('Codex run timeline delivery', () => {
  it('bounds consecutive deltas, renders partial progress and leaves prior render snapshots untouched', async () => {
    const { result } = mount()
    await act(async () => { for (let i = 1; i <= 265; i++) delta(i) })
    expect(batches().map(b => b.length)).toEqual([128, 128, 9])
    expect(batches().flat()).toEqual(Array.from({ length: 265 }, (_, i) => i + 1))
    const before = result.current.state
    expect(before.items[0]).toMatchObject({ text: 'x'.repeat(265) })
    await act(async () => delta(266, 'z'))
    expect(before.seen.has(266)).toBe(false)
    expect(result.current.state.items[0]).toMatchObject({ text: 'x'.repeat(265) + 'z' })
  })

  it('flushes on gaps and unnumbered legacy frames, filtering duplicates and unrelated runs', async () => {
    const { result } = mount()
    await act(async () => {
      delta(1, 'A')
      delta(2, 'B')
      delta(4, 'D')
      delta(4, 'duplicate')
      fixture.stream!.onEvent({ runId: 'other', seq: 3, type: 'narrative_delta', data: { text: 'other' } })
      delta(3, 'C')
      delta(undefined, '!')
    })
    expect(batches()).toEqual([[1, 2], [4], [4], [3], [undefined]])
    expect([...result.current.state.seen]).toEqual([1, 2, 4, 3])
    expect(result.current.state.lastSeq).toBe(4)
    expect(result.current.state.items[0]).toMatchObject({ text: 'ABDC!' })
  })

  it('renders control events immediately with the preceding text and preserves the continuation', async () => {
    const { result } = mount()
    const event = fixture.stream!.onEvent
    act(() => {
      event({ seq: 1, type: 'reasoning_start', data: { blockId: 'block' } })
      for (const seq of [2, 3]) event({ seq, type: 'reasoning_delta', data: { blockId: 'block', text: String(seq) } })
      event({ seq: 4, type: 'run_status', data: { status: 'waiting_approval' } })
    })
    expect(result.current.status).toBe('waiting_approval')
    expect(result.current.state.items[0]).toMatchObject({ text: '23' })
    act(() => {
      delta(5, 'ready')
      event({ seq: 6, type: 'run_status', data: { status: 'done', continuationRunId: 'next' } })
    })
    expect(result.current.continuationId).toBe('next')
    expect(result.current.status).toBe('done')
    await act(async () => {})
    expect(result.current.state.items[1]).toMatchObject({ text: 'ready' })
    expect(batches().flat()).toEqual([1, 2, 3, 4, 5, 6])
    act(() => event({ seq: 6, type: 'run_status', data: { status: 'done', continuationRunId: 'duplicate' } }))
    expect(result.current.continuationId).toBe('next')
  })

  it('renders the latest file fragment before a permission card without waiting for the next tick', () => {
    const { result } = mount()
    const event = fixture.stream!.onEvent
    act(() => {
      event({ seq: 1, type: 'file_delta', data: { path: 'demo.ts', hunk: 'old' } })
      event({ seq: 2, type: 'file_delta', data: { path: 'demo.ts', hunk: 'new' } })
      event({ seq: 3, type: 'tool_permission_required', data: { permissionId: 'check', toolName: 'read_file' } })
    })
    expect(result.current.state.items).toMatchObject([
      { kind: 'file_patch', path: 'demo.ts', patch: 'new' },
      { kind: 'tool_permission', permissionId: 'check' },
    ])
  })

  it.each(['switch', 'unmount', 'session'])('discards pending delivery on %s', async action => {
    const view = mount()
    const old = fixture.stream!
    act(() => {
      delta(1, 'abandoned')
      if (action === 'switch') view.rerender({ id: 'b' })
      else if (action === 'session') invalidateAuthSession()
      else view.unmount()
    })
    await act(async () => delta(2, 'late', old))
    expect(fixture.close).toHaveBeenCalledOnce()
    expect(batches()).toEqual([])
    if (action === 'switch') {
      await act(async () => delta(1, 'fresh'))
      expect(view.result.current.state.items).toEqual([expect.objectContaining({ text: 'fresh' })])
    }
  })
})
