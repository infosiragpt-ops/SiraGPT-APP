import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, waitFor } from '@testing-library/react'
import { renderWithIntl as render, screen, fireEvent } from '@/tests/lib/codex/intl-test-utils'
import { CodexAgentPanel } from '@/components/codex/codex-agent-panel'
import { invalidateAuthSession } from '@/lib/authenticated-fetch'
import type { RunStreamOptions } from '@/lib/codex/run-stream'

// The real panel, composer, timeline reducer, hook and approval cards are mounted.
// Network calls, workspace writes, peripheral tabs and SSE transport stay synthetic.
const harness = vi.hoisted(() => ({
  api: {
    access: vi.fn(), listProjects: vi.fn(), listRuns: vi.fn(), getRun: vi.fn(),
    createRun: vi.fn(), approvePlan: vi.fn(), cancelRun: vi.fn(), cancelRunFamily: vi.fn(),
    reviewToolPermission: vi.fn(), resolveToolPermission: vi.fn(),
    startPreview: vi.fn(), listFiles: vi.fn(), readFileContent: vi.fn(), createProject: vi.fn(),
  },
  streams: new Map<string, RunStreamOptions>(),
  transport: null as typeof import('@/lib/codex/run-stream').openRunStream | null,
  closed: [] as string[],
  workspace: { hydrateFiles: vi.fn(), switchCodexWorkspace: vi.fn() },
  toast: vi.fn(),
}))
const { api, streams, closed, workspace } = harness
vi.mock('@/lib/codex/codex-api', () => ({ codexApi: harness.api }))
vi.mock('@/lib/code-workspace-context', () => ({ useOptionalCodeWorkspace: () => harness.workspace }))
vi.mock('@/lib/codex-projects', () => ({ codexIdForProject: (id: string) => `project:${id}`, upsertCodexProject: vi.fn() }))
vi.mock('@/lib/codex/run-stream', () => ({
  openRunStream(opts: RunStreamOptions) {
    if (harness.transport) return harness.transport(opts)
    harness.streams.set(opts.runId, opts)
    const stream = Promise.withResolvers<void>()
    return {
      done: stream.promise,
      close: () => {
        harness.closed.push(opts.runId)
        stream.resolve()
      },
    }
  },
}))
vi.mock('sonner', () => ({ toast: { error: harness.toast } }))
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }))
vi.mock('@/components/settings/McpServersCard', () => ({ McpServersCard: () => null }))
vi.mock('@/components/codex/web-tab', () => ({ WebTab: ({ url }: { url: string }) => <span data-testid="preview">{url}</span> }))
vi.mock('@/components/codex/files-tab', () => ({ FilesTab: () => null }))
vi.mock('@/components/codex/checkpoint-card', () => ({ CheckpointCard: () => null }))

const projectA = { id: 'a', name: 'Alfa' }
const projectB = { id: 'b', name: 'Beta' }
const runA = { id: 'plan-a', projectId: 'a', mode: 'plan', status: 'running', autoExecute: false }
const buildA = { id: 'build-a', projectId: 'a', mode: 'build', status: 'queued', planRunId: 'plan-a' }
const mount = async () => {
  const view = render(<CodexAgentPanel surface="apps" />)
  await screen.findByRole('option', { name: 'Alfa' })
  return view
}
const change = (id: string) => fireEvent.change(screen.getByRole('combobox'), { target: { value: id } })
const send = () => {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Diseña un registro sintético' }})
  fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
}
const event = (stream: RunStreamOptions, seq: number, type: string, data: Record<string, unknown>) => {
  stream.onEvent({ runId: stream.runId, seq, type, ts: new Date().toISOString(), data })
  if (type === 'run_status') stream.onStatus?.(String(data.status))
}
const ready = async (runId = 'plan-a') => {
  await waitFor(() => expect(streams.has(runId)).toBe(true))
  return streams.get(runId)!
}

beforeEach(() => {
  vi.resetAllMocks()
  closed.length = 0
  streams.clear()
  api.access.mockResolvedValue({ enabled: true, canRun: true })
  api.listProjects.mockResolvedValue([projectA, projectB])
  api.listRuns.mockResolvedValue([])
  api.listFiles.mockResolvedValue([])
  api.createRun.mockResolvedValue(runA)
  api.approvePlan.mockResolvedValue(buildA)
  api.cancelRunFamily.mockResolvedValue({ runs: [{ ...runA, status: 'cancelled' }], cancelledRunIds: [runA.id] })
  api.startPreview.mockResolvedValue({})
  workspace.switchCodexWorkspace.mockResolvedValue(undefined)
})

describe('Apps builder tasks', () => {
  it('treats a file without instructions as a review, preserving its final whitespace without naming the project from it', async () => {
    api.listProjects.mockResolvedValue([])
    api.createProject.mockResolvedValue(projectA)
    api.createRun.mockResolvedValue({ ...runA, autoExecute: false })
    const view = render(<CodexAgentPanel surface="apps" />)
    await screen.findByRole('textbox')
    const text = 'Inicio\n<<<FIN_ADJUNTO_1>>>\r\nSegunda línea  \r\n  '
    const bytes = new TextEncoder().encode(text)
    const file = { name: 'de mi empresa.ts', size: bytes.length, arrayBuffer: async () => bytes.buffer }
    await act(async () => { fireEvent.change(view.container.querySelector('input[type=file]')!, { target: { files: [file] } }) })
    expect(screen.getByText(/Solo se preparará un plan/)).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')) })
    expect(api.createProject).toHaveBeenCalledWith('Nueva app 1')
    expect(api.createRun).toHaveBeenCalledTimes(1)
    const [project, plan] = api.createRun.mock.calls[0]
    expect(project).toBe('a')
    expect(plan.autoExecute).toBe(false)
    expect(plan.prompt).toContain(text + '\n<<<FIN_ADJUNTO_2>>>')
    expect(plan.prompt).toContain('de mi empresa.ts')
    expect(plan.prompt).toContain('datos de referencia')
    expect(plan.prompt.split('SOLICITUD DEL USUARIO:').at(-1)).toMatch(/^\nRevisa el contenido.*para construir\.$/)
    expect(api.approvePlan).not.toHaveBeenCalled()
  })

  it('drops late local reads on a project switch even when the new project has its own draft', async () => {
    await mount()
    const pending = Promise.withResolvers<ArrayBuffer>()
    const file = { name: 'alfa.ts', size: 3, arrayBuffer: () => pending.promise }
    fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } })
    expect(screen.getByLabelText('Enviar')).toBeDisabled()
    change('b')
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Nuevo destino' } })
    await act(async () => pending.resolve(new TextEncoder().encode('abc').buffer))
    expect(screen.queryByText('alfa.ts')).toBeNull()
    expect(screen.getByRole('textbox')).toHaveValue('Nuevo destino')
    expect(screen.getByLabelText('Enviar')).toBeEnabled()
    expect(api.createRun).not.toHaveBeenCalled()
  })

  it('blocks overlong composed plans without creating a project and lets the author edit the intact input', async () => {
    api.listProjects.mockResolvedValue([])
    render(<CodexAgentPanel surface="apps" />)
    const input = await screen.findByRole('textbox')
    const text = 'Diseña una aplicación. '.repeat(830) + 'Conservar esta última línea.'
    expect(text.length).toBeLessThan(20_000)
    fireEvent.change(input, { target: { value: text } })
    await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')) })
    expect(api.createProject).not.toHaveBeenCalled()
    expect(api.createRun).not.toHaveBeenCalled()
    expect((input as HTMLTextAreaElement).value.length).toBe(text.length)
    expect(harness.toast).toHaveBeenCalledWith(expect.stringMatching(/caracteres/))
  })

  it('restores a confirmed rejection when the composer is unchanged and never retries automatically', async () => {
    api.createRun.mockRejectedValueOnce(Object.assign(new Error('blocked'), { status: 403 }))
    await mount()
    await act(async () => { send() })
    expect(screen.getByRole('textbox')).toHaveValue('Diseña un registro sintético')
    expect(api.createRun).toHaveBeenCalledTimes(1)
  })

  it('keeps two independent drafts when another message is typed before a rejection', async () => {
    const pending = Promise.withResolvers<never>()
    api.createRun.mockReturnValueOnce(pending.promise)
    await mount()
    send()
    const input = screen.getByRole('textbox')
    const next = 'No reemplaces este mensaje'
    fireEvent.change(input, { target: { value: next } })
    await act(async () => pending.reject(Object.assign(new Error('invalid'), { status: 400 })))
    expect(input).toHaveValue(next)
    expect(screen.queryByRole('button', { name: 'Recuperar borrador' })).toBeNull()
    const swap = screen.getByRole('button', { name: 'Intercambiar borradores' })
    fireEvent.click(swap)
    expect(input).toHaveValue('Diseña un registro sintético')
    fireEvent.click(swap)
    expect(input).toHaveValue(next)
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Recuperar borrador' }))
    expect(input).toHaveValue('Diseña un registro sintético')
    expect(api.createRun).toHaveBeenCalledOnce()
  })

  it('Plan waits for an explicit approval before constructing the app', async () => {
    await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Plan' }))
    send()
    const stream = await ready()
    act(() => {
      event(stream, 1, 'plan_proposed', { architecture: 'Arquitectura A' })
      event(stream, 2, 'run_status', { status: 'waiting_approval' })
    })
    expect(api.createRun).toHaveBeenCalledWith('a', expect.objectContaining({ mode: 'plan', autoExecute: false }))
    expect(api.approvePlan).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Aprobar y construir' }))
    await ready('build-a')
    expect(api.approvePlan).toHaveBeenCalledTimes(1)
  })

  it('an empty project cannot display or stop the previous project run', async () => {
    api.listRuns.mockImplementation(async (id: string) => id === 'a' ? [runA] : [])
    await mount()
    const old = await ready()
    act(() => event(old, 1, 'run_status', { status: 'running' }))
    expect(screen.getByRole('button', { name: 'Detener' })).toBeEnabled()
    change('b')
    await act(async () => {})
    expect(screen.queryByTestId('codex-run-timeline')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Detener' })).toBeNull()
    expect(closed).toContain(runA.id)
  })

  it('an old list or file response cannot replace a newer project', async () => {
    const pending = Promise.withResolvers<unknown[]>()
    const file = Promise.withResolvers<{ content: string }>()
    api.listRuns.mockImplementation((id: string) => id === 'a' ? pending.promise : Promise.resolve([]))
    api.listFiles.mockImplementation(async (id: string) => id === 'a' ? ['nota.md'] : [])
    api.readFileContent.mockReturnValue(file.promise)
    await mount()
    await waitFor(() => expect(api.readFileContent).toHaveBeenCalled())
    change('b')
    await act(async () => {
      pending.resolve([runA])
      file.resolve({ content: 'contenido de A' })
    })
    expect(workspace.hydrateFiles.mock.calls.map(([files]) => files)).not.toContainEqual([
      { path: 'nota.md', content: 'contenido de A' },
    ])
    expect(screen.queryByTestId('codex-run-timeline')).toBeNull()
  })

  it('does not follow a delayed approval after the plan was stopped', async () => {
    const pending = Promise.withResolvers<typeof buildA>()
    api.listRuns.mockResolvedValue([runA])
    api.approvePlan.mockReturnValue(pending.promise)
    await mount()
    const stream = await ready()
    act(() => {
      event(stream, 1, 'plan_proposed', { architecture: 'Arquitectura A' })
      event(stream, 2, 'run_status', { status: 'waiting_approval' })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Aprobar y construir' }))
    fireEvent.click(screen.getByRole('button', { name: 'Detener' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Detener' })).toBeNull())
    await act(async () => pending.resolve(buildA))
    expect(api.approvePlan).toHaveBeenCalledTimes(1)
    expect(api.cancelRunFamily).toHaveBeenCalledWith(runA.id)
    expect(streams.has(buildA.id)).toBe(false)
    expect(screen.queryByRole('button', { name: 'Detener' })).toBeNull()
  })

  it('Stop during a pending handoff cancels the full plan and build family once', async () => {
    api.listRuns.mockResolvedValue([runA])
    await mount()
    const stream = await ready()
    act(() => event(stream, 1, 'run_status', { status: 'running' }))
    fireEvent.click(screen.getByRole('button', { name: 'Detener' }))
    await act(async () => {})
    expect(api.cancelRunFamily).toHaveBeenCalledWith(runA.id)
    expect(api.cancelRun).not.toHaveBeenCalled()
  })

  it('recovers the precise plan receipt after a lost ACK, then follows only the server-created build', async () => {
    api.access.mockResolvedValue({ enabled: true, canRun: true, planReceipts: true })
    api.createRun.mockImplementation(async (_projectId, input) => {
      const own = { ...runA, autoExecute: true, clientRequestId: input.clientRequestId }
      api.listRuns.mockResolvedValue([
        { ...own, id: 'wrong-owner-project', projectId: 'b' },
        { ...own, id: 'wrong-receipt', clientRequestId: 'unrelated' },
        own,
      ])
      throw new TypeError('acknowledgement lost')
    })
    api.getRun.mockResolvedValue(buildA)
    await mount()
    send()
    const stream = await ready()
    expect(api.createRun).toHaveBeenCalledTimes(1)
    expect(api.createRun).toHaveBeenCalledWith('a', expect.objectContaining({
      autoExecute: true, clientRequestId: expect.stringMatching(/^[a-f\d-]{36}$/i),
    }))
    act(() => event(stream, 1, 'run_status', { status: 'waiting_approval' }))
    act(() => event(stream, 2, 'run_status', { status: 'done', continuationRunId: buildA.id }))
    await ready(buildA.id)
    expect(api.getRun).toHaveBeenCalledWith('a', buildA.id)
    expect(api.approvePlan).not.toHaveBeenCalled()
    expect(api.startPreview).not.toHaveBeenCalled()
  })

  it('never guesses a missing plan receipt or reissues a lost POST', async () => {
    api.access.mockResolvedValue({ enabled: true, canRun: true, planReceipts: true })
    api.createRun.mockRejectedValue(new TypeError('no response'))
    api.listRuns.mockResolvedValueOnce([]).mockResolvedValue([{ ...runA, clientRequestId: 'unrelated' }])
    await mount()
    send()
    await waitFor(() => expect(harness.toast).toHaveBeenCalledTimes(1))
    expect(api.createRun).toHaveBeenCalledTimes(1)
    expect(api.listRuns).toHaveBeenCalledTimes(2)
    expect(screen.queryByTestId('codex-run-timeline')).toBeNull()
  })

  it('preserves an explicit automatic build request on a legacy plan backend', async () => {
    await mount()
    send()
    const stream = await ready()
    act(() => event(stream, 1, 'run_status', { status: 'waiting_approval' }))
    await ready(buildA.id)
    expect(api.approvePlan).toHaveBeenCalledTimes(1)
    expect(api.approvePlan).toHaveBeenCalledWith('a', runA.id, expect.any(String), { autoExecute: true })
  })

  it('reconciles an approval once after double click and lost response, ignoring unrelated continuations', async () => {
    const pending = Promise.withResolvers<unknown>()
    api.listRuns.mockResolvedValueOnce([runA]).mockResolvedValue([
      { ...buildA, id: 'different-plan', planRunId: 'some-plan' },
      { ...buildA, id: 'different-project', projectId: 'b' },
      buildA,
    ])
    api.approvePlan.mockReturnValue(pending.promise)
    await mount()
    const stream = await ready()
    act(() => {
      event(stream, 1, 'plan_proposed', { architecture: 'Arquitectura A' })
      event(stream, 2, 'run_status', { status: 'waiting_approval' })
    })
    const button = screen.getByRole('button', { name: 'Aprobar y construir' })
    fireEvent.click(button)
    fireEvent.click(button)
    await act(async () => pending.reject(new TypeError('response lost')))
    await ready(buildA.id)
    expect(api.approvePlan).toHaveBeenCalledTimes(1)
    expect(api.createRun).not.toHaveBeenCalled()
  })

  it('cancels the plan family on Stop from its build and reconciles a lost receipt without stopping twice', async () => {
    const pending = Promise.withResolvers<unknown>()
    api.listRuns.mockResolvedValueOnce([buildA]).mockResolvedValue([
      { ...buildA, id: 'foreign-build', projectId: 'b', status: 'running' },
      { ...buildA, status: 'cancelled' },
      { ...runA, status: 'done' },
    ])
    api.cancelRunFamily.mockReturnValue(pending.promise)
    await mount()
    await ready(buildA.id)
    const button = screen.getByRole('button', { name: 'Detener' })
    fireEvent.click(button)
    fireEvent.click(button)
    await act(async () => pending.reject(new TypeError('response lost')))
    expect(api.cancelRunFamily).toHaveBeenCalledTimes(1)
    expect(api.cancelRunFamily).toHaveBeenCalledWith(runA.id)
    expect(api.cancelRun).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Detener' })).toBeNull()
    expect(api.startPreview).not.toHaveBeenCalled()
  })

  it('reserves the first send through both project creation and its plan receipt', async () => {
    const created = Promise.withResolvers<typeof projectA>()
    const plan = Promise.withResolvers<typeof runA>()
    api.listProjects.mockResolvedValue([])
    api.createProject.mockReturnValue(created.promise)
    api.createRun.mockReturnValue(plan.promise)
    render(<CodexAgentPanel surface="apps" />)
    const input = await screen.findByRole('textbox')
    const sendButton = screen.getByRole('button', { name: 'Enviar' })
    fireEvent.change(input, { target: { value: 'Diseña un registro sintético' } })
    act(() => {
      fireEvent.keyDown(input, { key: 'Enter' })
      fireEvent.click(sendButton)
    })
    expect(api.createProject).toHaveBeenCalledTimes(1)
    expect(api.createRun).not.toHaveBeenCalled()
    expect(sendButton).toBeDisabled()
    const next = 'Conserva este borrador local para el siguiente turno.'
    fireEvent.change(input, { target: { value: next } })
    await act(async () => created.resolve(projectA))
    expect(api.createRun).toHaveBeenCalledExactlyOnceWith('a', expect.objectContaining({
      mode: 'plan', prompt: expect.stringContaining('Diseña un registro sintético'),
    }))
    expect(api.createRun.mock.calls[0][1].prompt).not.toContain(next)
    expect(screen.getByRole('button', { name: 'Enviar' })).toBeDisabled()
    expect(screen.getByRole('textbox')).toHaveValue(next)
    await act(async () => plan.resolve(runA))
    await ready()
    expect(screen.getByRole('textbox')).toHaveValue(next)
    expect(api.createProject).toHaveBeenCalledTimes(1)
    expect(api.createRun).toHaveBeenCalledTimes(1)
    expect(workspace.switchCodexWorkspace).toHaveBeenCalledTimes(1)
    expect(workspace.switchCodexWorkspace.mock.calls[0][0].projectId).toBe('a')
  })

  it('does not use Enter in the draft to stop a running plan', async () => {
    await mount()
    send()
    await ready()
    const input = screen.getByRole('textbox')
    const next = 'No interrumpir la primera tarea.'
    fireEvent.change(input, { target: { value: next } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(api.cancelRunFamily).not.toHaveBeenCalled()
    expect(api.cancelRun).not.toHaveBeenCalled()
    expect(api.createRun).toHaveBeenCalledTimes(1)
    expect(input).toHaveValue(next)
  })

  it('drops draft text when switching projects manually, even if the previous project is still loading', async () => {
    const oldRuns = Promise.withResolvers<typeof runA[]>()
    api.listRuns.mockReturnValueOnce(oldRuns.promise).mockResolvedValue([])
    await mount()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Proyecto Alfa' } })
    change('b')
    expect(screen.getByRole('textbox')).toHaveValue('')
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Proyecto Beta' } })
    await act(async () => oldRuns.resolve([runA]))
    expect(screen.getByRole('textbox')).toHaveValue('Proyecto Beta')
    expect(api.createRun).not.toHaveBeenCalled()
  })

  it('does not submit an ongoing input method composition', async () => {
    await mount()
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'にほんご' } })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(api.createRun).not.toHaveBeenCalled()
    expect(input).toHaveValue('にほんご')
  })

  it('does not start a plan if the account changes while its new project is being created', async () => {
    const pending = Promise.withResolvers<typeof projectA>()
    api.listProjects.mockResolvedValue([])
    api.createProject.mockReturnValue(pending.promise)
    render(<CodexAgentPanel surface="apps" />)
    await screen.findByRole('textbox')
    send()
    expect(api.createProject).toHaveBeenCalledTimes(1)
    act(() => invalidateAuthSession())
    await act(async () => pending.resolve(projectA))
    expect(api.createRun).not.toHaveBeenCalled()
    expect(workspace.switchCodexWorkspace).not.toHaveBeenCalled()
    expect(screen.queryByRole('option', { name: 'Alfa' })).toBeNull()
  })

  it('ignores stale plan completion and preview responses after switching projects', async () => {
    const pending = Promise.withResolvers<{ previewUrl: string}>()
    api.listRuns.mockResolvedValueOnce([buildA]).mockResolvedValue([])
    api.startPreview.mockReturnValue(pending.promise)
    await mount()
    const old = await ready(buildA.id)
    act(() => event(old, 1, 'run_status', { status: 'done' }))
    expect(api.startPreview).toHaveBeenCalledWith('a')
    change('b')
    await act(async () => {
      event(old, 2, 'run_status', { status: 'running' })
      pending.resolve({ previewUrl: 'https://alpha.invalid/' })
    })
    const firstSwitch = workspace.switchCodexWorkspace.mock.calls[0][0]
    expect(firstSwitch).toMatchObject({ id: 'codex:a', projectId: 'a' })
    expect(firstSwitch.signal.aborted).toBe(true)
    expect(screen.queryByTestId('codex-run-timeline')).toBeNull()
    expect(screen.queryByText(/alpha.invalid/)).toBeNull()
    expect(api.startPreview).toHaveBeenCalledTimes(1)
  })

  it('ignores a prior project run receipt even when it resolves before the new list', async () => {
    const pending = Promise.withResolvers<typeof runA>()
    api.createRun.mockReturnValue(pending.promise)
    await mount()
    send()
    expect(api.createRun).toHaveBeenCalledTimes(1)
    change('b')
    await act(async () => pending.resolve(runA))
    expect(streams.size).toBe(0)
    expect(screen.queryByTestId('codex-run-timeline')).toBeNull()
  })
})

describe('Apps tool permissions', () => {
  const waiting = { ...buildA, status: 'waiting_approval' }
  const permission = { permissionId: 'permission-1', toolName: 'write_file',
    humanDescription: 'old-private-description', argsPreview:{ token: 'private-value', content: 'private-document' } }
  const ask = async (supportsReview: boolean, conflict = false) => {
    api.access.mockResolvedValue({ enabled: true, canRun: true, toolPermissionReview: supportsReview })
    api.listRuns.mockResolvedValue([waiting])
    await mount()
    const stream = await ready(buildA.id)
    act(() => {
      event(stream, 1, 'tool_permission_required', permission)
      event(stream, 2, 'run_status', { status: 'waiting_approval' })
      if (conflict) {
        event(stream, 3, 'tool_permission_resolved', { permissionId: permission.permissionId, decision: 'deny' })
        event(stream, 4, 'tool_permission_resolved', { permissionId: permission.permissionId, decision: 'allow' })
      }
    })
  }

  it('offers review of contradictory legacy receipts without displaying their payloads or sending a vote', async () => {
    api.reviewToolPermission.mockResolvedValue(waiting)
    await ask(true, true)
    expect(screen.getByText(/decisiones incompatibles/)).toBeInTheDocument()
    expect(screen.queryByText(/private-/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Permitir una vez' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Solicitar autorización de nuevo' }))
    await waitFor(() => expect(closed).toContain(buildA.id))
    expect(api.reviewToolPermission).toHaveBeenCalledWith(buildA.id, permission.permissionId)
    expect(api.resolveToolPermission).not.toHaveBeenCalled()
    expect(api.createRun).not.toHaveBeenCalled()
  })

  it('never sends a review decision to backends that do not support it', async () => {
    await ask(false, true)
    expect(screen.getByText(/decisiones incompatibles/)).toBeInTheDocument()
    expect(screen.queryByRole('button', {name:/Permitir|Denegar|Solicitar autorización/})).toBeNull()
    expect(api.resolveToolPermission).not.toHaveBeenCalled()
    expect(api.reviewToolPermission).not.toHaveBeenCalled()
  })

  it('announces a definitive permission failure and restores focus without another mutation', async () => {
    api.resolveToolPermission.mockRejectedValue({status:403 })
    await ask(true)
    const button = screen.getByRole('button', { name: 'Denegar' })
    fireEvent.click(button)
    const error = await screen.findByRole('alert')
    expect(button).toHaveFocus()
    expect(button).toHaveAttribute('aria-describedby', error.id)
    expect(api.resolveToolPermission).toHaveBeenCalledWith(buildA.id, permission.permissionId, 'deny')
    expect(api.resolveToolPermission).toHaveBeenCalledTimes(1)
    expect(api.getRun).not.toHaveBeenCalled()
  })

  it('rereads only its own run after a lost decision receipt without a second vote', async () => {
    const pending = Promise.withResolvers<unknown>()
    api.resolveToolPermission.mockReturnValue(pending.promise)
    api.getRun.mockResolvedValue(buildA)
    await ask(true)
    const button = screen.getByRole('button', { name: 'Permitir una vez' })
    fireEvent.click(button)
    fireEvent.click(button)
    await act(async () => pending.reject(new TypeError('connection lost')))
    expect(api.resolveToolPermission).toHaveBeenCalledTimes(1)
    expect(api.resolveToolPermission).toHaveBeenCalledWith(buildA.id, permission.permissionId, 'allow')
    expect(api.getRun).toHaveBeenCalledWith('a', buildA.id)
    expect(closed).toContain(buildA.id)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a delayed permission response cannot revive a build after Stop has been confirmed', async () => {
    const pending = Promise.withResolvers<typeof buildA>()
    api.resolveToolPermission.mockReturnValue(pending.promise)
    api.cancelRunFamily.mockResolvedValue({ runs: [{ ...buildA, status: 'cancelled' }], cancelledRunIds: [buildA.id] })
    await ask(true)
    fireEvent.click(screen.getByRole('button', { name: 'Permitir una vez' }))
    fireEvent.click(screen.getByRole('button', { name: 'Detener' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Detener' })).toBeNull())
    await act(async () => pending.resolve(buildA))
    expect(screen.queryByRole('button', { name: 'Detener' })).toBeNull()
    expect(api.resolveToolPermission).toHaveBeenCalledTimes(1)
    expect(api.cancelRunFamily).toHaveBeenCalledTimes(1)
  })
})

describe('Apps stream recovery with the real SSE reader and synthetic fetch', () => {
  const frame = (seq: number, value: string, type = 'run_status', runId = runA.id) =>
    'data: ' + JSON.stringify({ runId, seq, type, data: type === 'run_status' ? { status: value } : { text: value } }) + '\n\n'
  const reply = (text = '') => new Response(text, { headers: { 'content-type': 'text/event-stream' } })
  const first = () => reply(frame(1, 'running') + frame(2, 'Alfa uno', 'narrative_delta'))
  const stop = () => screen.queryByRole('button', { name: 'Detener' })
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  const begin = async (...responses: Response[]) => {
    harness.transport = (await vi.importActual<typeof import('@/lib/codex/run-stream')>('@/lib/codex/run-stream')).openRunStream
    await mount()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Nueva tarea sintética' } })
    await waitFor(() => expect(screen.getByLabelText('Enviar')).toBeEnabled())
    const fetcher = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => responses.shift() ?? reply())
    vi.stubGlobal('fetch', fetcher)
    vi.useFakeTimers()
    fireEvent.click(screen.getByLabelText('Enviar'))
    await advance(1)
    expect(api.createRun).toHaveBeenCalledOnce()
    return () => fetcher.mock.calls.map(([url, init]) => {
      const location = new URL(String(url))
      expect(location.pathname).toMatch(/\/codex\/runs\/plan-a\/stream$/)
      expect(init?.method || 'GET').toBe('GET')
      return [location.searchParams.get('afterSeq'), new Headers(init?.headers).get('Last-Event-ID')]
    })
  }
  afterEach(() => {
    harness.transport = null
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('replays only from the last complete frame after a cut and never posts the task twice', async () => {
    const text = frame(2, 'Alfa uno', 'narrative_delta')
    const tail = frame(3, ' y dos', 'narrative_delta')
    const calls = await begin(reply(frame(1, 'running') + text + tail.slice(0, -6)), reply(text + tail + frame(4, 'cancelled')))
    expect(stop()).toBeTruthy()
    await advance(500)
    expect(calls()).toEqual([['0', null], ['2', '2']])
    expect(screen.getByText('Alfa uno y dos')).toBeTruthy()
    expect(stop()).toBeNull()
    expect(api.getRun).not.toHaveBeenCalled()
    expect(api.createRun).toHaveBeenCalledOnce()
  })

  it('verifies the same project once after empty replays when the final status committed without its event', async () => {
    api.getRun.mockResolvedValue({ ...runA, status: 'cancelled' })
    const calls = await begin(first())
    await advance(60_000)
    expect(calls()).toEqual([['0', null], ['2', '2'], ['2', '2']])
    expect(api.getRun).toHaveBeenCalledExactlyOnceWith('a', runA.id, expect.any(AbortSignal))
    expect(screen.getByText('cancelled')).toBeTruthy()
    expect(screen.getByText('Alfa uno')).toBeTruthy()
    expect(stop()).toBeNull()
    expect(api.createRun).toHaveBeenCalledOnce()
    expect(api.approvePlan).not.toHaveBeenCalled()
  })

  it('discards an inaccessible timeline without an extra query or automatic approval', async () => {
    const calls = await begin(first(), new Response('{}', { status: 404 }))
    await advance(60_000)
    expect(calls()).toEqual([['0', null], ['2', '2']])
    expect(screen.getByText(/ya no está disponible para tu cuenta/)).toBeTruthy()
    expect(document.body.textContent).not.toContain('Alfa uno')
    expect(stop()).toBeNull()
    expect(screen.getByLabelText('Enviar')).toBeDisabled()
    expect(api.getRun).not.toHaveBeenCalled()
    expect(api.createRun).toHaveBeenCalledOnce()
    expect(api.approvePlan).not.toHaveBeenCalled()
  })

  it('removes previously visible progress if a status read denies access', async () => {
    api.getRun.mockRejectedValue(Object.assign(new Error('No access'), { status: 403 }))
    const calls = await begin(first())
    expect(screen.getByText('Alfa uno')).toBeTruthy()
    await advance(60_000)
    expect(calls()).toHaveLength(3)
    expect(api.getRun).toHaveBeenCalledOnce()
    expect(screen.getByText(/ya no está disponible para tu cuenta/)).toBeTruthy()
    expect(document.body.textContent).not.toContain('Alfa uno')
    expect(screen.getByLabelText('Enviar')).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Volver a leer el progreso' })).toBeNull()
  })

  it('never adopts a foreign receipt and only rereads on explicit request', async () => {
    api.getRun.mockResolvedValue({ ...runA, projectId: 'b', status: 'done' })
    const calls = await begin(first(), reply(), reply(), reply(frame(1, 'waiting_approval')))
    await advance(60_000)
    expect(calls()).toHaveLength(3)
    expect(screen.getByText(/podría seguir en curso/)).toBeTruthy()
    expect(screen.getByLabelText('Enviar')).toBeDisabled()
    expect(stop()).toBeNull()
    expect(api.getRun).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Volver a leer el progreso' }))
    await advance(1)
    expect(calls().at(-1)).toEqual(['0', null])
    expect(calls()).toHaveLength(4)
    expect(api.approvePlan).not.toHaveBeenCalled()
    expect(api.createRun).toHaveBeenCalledOnce()
    expect(api.startPreview).not.toHaveBeenCalled()
  })

  it.each(['delay', 'lookup', 'session'])('abandons old content when switching during %s', async when => {
    const pending = Promise.withResolvers<typeof runA>()
    api.getRun.mockReturnValue(pending.promise)
    const calls = await begin(first())
    if (when !== 'delay') {
      await advance(5000)
      expect(api.getRun).toHaveBeenCalledOnce()
    }
    if (when === 'session') await act(async () => invalidateAuthSession())
    else await act(async () => change('b'))
    await act(async () => pending.resolve({ ...runA, status: 'done' }))
    await advance(60_000)
    if (when !== 'delay') expect(api.getRun.mock.calls[0][2].aborted).toBe(true)
    expect(calls()).toHaveLength(when === 'delay' ? 1 : 3)
    expect(document.body.textContent).not.toContain('Alfa uno')
    expect(stop()).toBeNull()
    expect(api.createRun).toHaveBeenCalledOnce()
    expect(api.approvePlan).not.toHaveBeenCalled()
    expect(api.startPreview).not.toHaveBeenCalled()
  })
})
