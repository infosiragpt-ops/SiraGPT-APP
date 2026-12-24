import type { ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { fireEvent, renderWithIntl, screen } from '@/tests/lib/codex/intl-test-utils'
import AppsPage from '@/app/apps/page'
import { CodexAgentPanel } from '@/components/codex/codex-agent-panel'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CodeWorkspaceProvider,
  getActiveCodexProject,
  setActiveCodexProject,
  useCodeWorkspace,
} from '@/lib/code-workspace-context'
import * as auth from '@/lib/authenticated-fetch'
import { readCodeChatStore } from '@/lib/code-chat-sessions'
import { workspaceStorageKey } from '@/lib/codex-workspace-identity'
import { readWorkspaceCodexProject } from '@/lib/codex/codex-project-link'
import { listCodexProjects, upsertCodexProject } from '@/lib/codex-projects'

// Real AppsPage, workspace state and builder panel with synthetic accounts and I/O.
const mock = vi.hoisted(() => ({
  owner: 'account-a', status: 'authenticated', getRegularProject: vi.fn(),
  access: vi.fn(), listProjects: vi.fn(), listRuns: vi.fn(),
  listFiles: vi.fn(), getProject: vi.fn(), readFileContent: vi.fn(),
}))
vi.mock('next/dynamic', () => ({
  default: () => (props: { surface: 'apps' }) => <CodexAgentPanel {...props} />,
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }))
vi.mock('@/lib/auth-context-integrated', () => ({
  useAuth: () => ({ user: { id: mock.owner }, sessionStatus: mock.status, isLoading: false }),
}))
vi.mock('@/lib/codex/codex-api', () => ({ codexApi: mock }))
vi.mock('@/components/enterprise/agents-list', () => ({ AgentsList: () => null }))
vi.mock('@/components/enterprise/api-keys-card', () => ({ ApiKeysCard: () => null }))
vi.mock('@/components/enterprise/usage-dashboard', () => ({ UsageDashboard: () => null }))
vi.mock('@/components/settings/McpServersCard', () => ({ McpServersCard: () => null }))
vi.mock('@/components/codex/web-tab', () => ({ WebTab: () => null }))
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }))
vi.mock('@/lib/projects-service', () => ({ projectsService: { get: mock.getRegularProject } }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

const first = { id: 'codex:alpha', name: 'Aplicación ficticia', kind: 'project' as const, projectId: 'alpha' }
const second = { id: 'codex:beta', name: 'Otra aplicación', kind: 'project' as const, projectId: 'beta' }
const mount = (ownerId = 'account-a') => renderHook(() => useCodeWorkspace(), {
  wrapper: ({ children }: { children: ReactNode }) => (
    <CodeWorkspaceProvider ownerId={ownerId}>{children}</CodeWorkspaceProvider>
  ),
})

beforeEach(() => {
  vi.restoreAllMocks()
  vi.resetAllMocks()
  localStorage.clear()
  mock.owner = 'account-a'
  mock.status = 'authenticated'
  mock.access.mockResolvedValue({ enabled: true, canRun: true })
  mock.listProjects.mockResolvedValue([first, second].map(row => ({ id: row.projectId, name: row.name })))
  mock.listRuns.mockResolvedValue([])
  mock.listFiles.mockResolvedValue(['main.js'])
  mock.readFileContent.mockImplementation(async (id: string) => ({ content: 'project ' + id }))
  mock.getProject.mockImplementation(async (id: string) => ({ id, name: id === 'alpha' ? first.name : second.name }))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setActiveCodexProject(null)
  localStorage.clear()
})

describe('Codex workspace ownership', () => {
  it('does not activate a stale Codex project after a later switch', async () => {
    const delayed = Promise.withResolvers<{ id: string, name: string }>()
    mock.getProject.mockReturnValueOnce(delayed.promise)
    const { result } = mount()
    const controller = new AbortController()
    const earlier = result.current.switchCodexWorkspace({ ...first, signal: controller.signal })
    controller.abort()
    await act(async () => {
      await result.current.switchCodexWorkspace(second)
      result.current.hydrateFiles([{ path: 'readme.md', content: 'beta files' }])
    })
    await act(async () => {
      delayed.resolve({ id: 'alpha', name: first.name })
      await earlier
    })
    expect(result.current.activeFolder?.id).toBe(second.id)
    expect(result.current.files['readme.md'].content).toBe('beta files')
    expect(getActiveCodexProject()).toBe('beta')
    expect(mock.getRegularProject).not.toHaveBeenCalled()
  })

  it('rejects the wrong project instead of hydrating another folder', async () => {
    mock.getProject.mockResolvedValueOnce({ id: 'beta', name: second.name })
    const { result } = mount()
    await expect(result.current.switchCodexWorkspace({ ...first, signal: new AbortController().signal })).rejects.toThrow()
    expect(result.current.activeFolder).toBeNull()
    expect(getActiveCodexProject()).toBeNull()
  })

  it('isolates files, recent projects, sessions and the active project while preserving owner data on return', async () => {
    const alpha = mount()
    await act(async () => {
      await alpha.result.current.switchCodexWorkspace(first)
      alpha.result.current.hydrateFiles([{ path: 'app.ts', content: 'account alpha only' }], first.id)
    })
    const chat = alpha.result.current.activeCodeChatSessionId!
    act(() => alpha.result.current.patchCodeChatSessionTurns(chat, () => [
      { id: 'turn-a', role: 'user', content: 'solo de Alfa' },
    ]))
    expect(alpha.result.current.files['app.ts'].content).toBe('account alpha only')
    expect(alpha.result.current.activeCodeChatSession?.turns[0]?.content).toBe('solo de Alfa')
    expect(listCodexProjects('account-a').map(row => row.id)).toEqual([first.id])
    expect(readWorkspaceCodexProject(workspaceStorageKey(first.id, 'account-a'))).toBe('alpha')
    expect(readWorkspaceCodexProject(workspaceStorageKey(first.id, 'account-b'))).toBeNull()
    expect(readWorkspaceCodexProject(first.id)).toBeNull()
    expect(getActiveCodexProject()).toBe(first.projectId)
    alpha.unmount()
    act(() => auth.invalidateAuthSession())

    const beta = mount('account-b')
    expect(getActiveCodexProject()).toBeNull()
    expect(beta.result.current.activeFolder).toBeNull()
    expect(beta.result.current.files).toEqual({})
    expect(listCodexProjects('account-b')).toEqual([])
    expect(listCodexProjects()).toEqual([])
    expect(readCodeChatStore('account-b').sessions.some(row => row.id === chat)).toBe(false)
    expect(readCodeChatStore().sessions.some(row => row.id === chat)).toBe(false)
    mock.getProject.mockRejectedValueOnce(new Error('not found'))
    const signal = new AbortController().signal
    await expect(beta.result.current.switchCodexWorkspace({ ...first, signal })).rejects.toThrow()
    expect(beta.result.current.activeFolder).toBeNull()
    expect(beta.result.current.files).toEqual({})
    expect(listCodexProjects('account-b')).toEqual([])

    await act(async () => {
      await beta.result.current.switchCodexWorkspace(second)
      beta.result.current.hydrateFiles([{ path: 'app.ts', content: 'beta only' }], second.id)
    })
    expect(beta.result.current.files['app.ts'].content).toBe('beta only')
    expect(listCodexProjects('account-b').map(row => row.id)).toEqual([second.id])
    beta.unmount()
    act(() => auth.invalidateAuthSession())

    const back = mount('account-a')
    expect(back.result.current.activeFolder?.id).toBe(first.id)
    expect(back.result.current.files['app.ts'].content).toBe('account alpha only')
    expect(back.result.current.activeCodeChatSession?.turns[0]?.content).toBe('solo de Alfa')
    expect(listCodexProjects('account-a').map(row => row.id)).toEqual([first.id])
    // A cached id alone is insufficient to publish the active workspace.
    expect(getActiveCodexProject()).toBeNull()
    await act(async () => back.result.current.switchCodexWorkspace(first))
    expect(getActiveCodexProject()).toBe(first.projectId)
  })

  it('does not import or overwrite unowned files and recents from standalone workspaces', async () => {
    const local = { id: 'local:example', name: 'Example' }
    const old = renderHook(() => useCodeWorkspace(), { wrapper: CodeWorkspaceProvider })
    act(() => {
      old.result.current.setActiveFolder(local)
      old.result.current.hydrateFiles([{ path: 'notes.txt', content: 'unowned' }])
      upsertCodexProject({ ...local, kind: 'local-folder' })
    })
    old.unmount()
    const a = mount()
    expect(a.result.current.activeFolder).toBeNull()
    expect(a.result.current.files).toEqual({})
    expect(listCodexProjects('account-a')).toEqual([])
    act(() => {
      a.result.current.setActiveFolder(local)
      a.result.current.hydrateFiles([{ path: 'notes.txt', content: 'alpha local file' }], local.id)
      a.result.current.hydrateFiles([{ path: 'other.ts', content: 'a stale remote response' }], first.id)
    })
    expect(a.result.current.files['notes.txt'].content).toBe('alpha local file')
    a.unmount()
    act(() => auth.invalidateAuthSession())
    const b = mount('account-b')
    act(() => b.result.current.setActiveFolder(local))
    expect(b.result.current.files).toEqual({})
    b.unmount()
    const back = mount()
    expect(back.result.current.files['notes.txt'].content).toBe('alpha local file')
    back.unmount()
    const original = renderHook(() => useCodeWorkspace(), { wrapper: CodeWorkspaceProvider })
    expect(original.result.current.files['notes.txt'].content).toBe('unowned')
    expect(listCodexProjects().map(row => row.id)).toEqual([local.id])
  })

  it('blocks late project activation after invalidation without relying on a caller signal', async () => {
    const delayed = Promise.withResolvers<{ id: string, name: string }>()
    mock.getProject.mockReturnValueOnce(delayed.promise)
    const { result } = mount()
    const earlier = result.current.switchCodexWorkspace(first)
    act(() => auth.invalidateAuthSession())
    await act(async () => {
      delayed.resolve({ id: first.projectId, name: first.name })
      await earlier
    })
    expect(getActiveCodexProject()).toBeNull()
    expect(listCodexProjects('account-a')).toEqual([])
    expect(mount('account-b').result.current.activeFolder).toBeNull()
  })

  it('never initializes a provider or creates a chat for an already revoked identity', () => {
    const controller = new AbortController()
    controller.abort()
    vi.spyOn(auth, 'authSessionSignal').mockReturnValue(controller.signal)
    expect(mount().result.current).toBeNull()
    expect(readCodeChatStore('account-a').sessions).toEqual([])
    expect(localStorage.length).toBe(0)
  })

  it('never loads global keys for a blank account', () => {
    expect(mount(' ').result.current).toBeNull()
    expect(localStorage.length).toBe(0)
  })

  it('continues with the confirmed project in memory when the browser denies storage', async () => {
    const blocked = () => { throw new DOMException('Unavailable', 'SecurityError') }
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked })
    const { result } = mount()
    await act(async () => {
      await result.current.switchCodexWorkspace({ ...first, signal: new AbortController().signal })
      result.current.hydrateFiles([{ path: 'app.ts', content: 'temporary' }], first.id)
    })
    expect(result.current.files['app.ts'].content).toBe('temporary')
    expect(getActiveCodexProject()).toBe(first.projectId)
    expect(listCodexProjects('account-a')).toEqual([])
  })
})

describe('Authenticated AppsPage', () => {
  it('restores the owner selection from the confirmed list without exposing it to a new account', async () => {
    const view = renderWithIntl(<AppsPage />)
    await waitFor(() => expect(getActiveCodexProject()).toBe('alpha'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: second.projectId } })
    await waitFor(() => expect(getActiveCodexProject()).toBe('beta'))
    expect(listCodexProjects()).toEqual([])
    expect(listCodexProjects(mock.owner).map(row => row.id)).toEqual([second.id, first.id])
    act(() => auth.invalidateAuthSession())
    expect(getActiveCodexProject()).toBeNull()
    expect(screen.queryByRole('combobox')).toBeNull()
    mock.owner = 'account-b'
    mock.listProjects.mockResolvedValueOnce([])
    view.rerender(<AppsPage />)
    expect(await screen.findByRole('combobox')).toHaveValue('')
    expect(screen.queryByRole('option', { name: second.name })).toBeNull()
    expect(getActiveCodexProject()).toBeNull()
    expect(listCodexProjects(mock.owner)).toEqual([])
    expect(mock.getProject).toHaveBeenCalledTimes(2)

    act(() => auth.invalidateAuthSession())
    mock.owner = 'account-a'
    view.rerender(<AppsPage />)
    await waitFor(() => expect(getActiveCodexProject()).toBe('beta'))
    expect(screen.getByRole('combobox')).toHaveValue('beta')
    expect(mock.getProject).toHaveBeenCalledTimes(3)
    expect(mock.getRegularProject).not.toHaveBeenCalled()
  })

  it('does not reopen an unavailable cached project or hydrate files before the server confirms it', async () => {
    const previous = mount()
    await act(async () => previous.result.current.switchCodexWorkspace(second))
    previous.unmount()
    act(() => auth.invalidateAuthSession())
    mock.getProject.mockClear()
    const gate = Promise.withResolvers<{ id: string, name: string }>()
    mock.listProjects.mockResolvedValue([{ id: first.projectId, name: first.name }])
    mock.getProject.mockReturnValueOnce(gate.promise)
    renderWithIntl(<AppsPage />)
    expect(await screen.findByRole('combobox')).toHaveValue('alpha')
    expect(mock.getProject).toHaveBeenCalledTimes(1)
    expect(mock.getProject).toHaveBeenCalledWith('alpha')
    expect(mock.listFiles).not.toHaveBeenCalled()
    expect(getActiveCodexProject()).toBeNull()
    await act(async () => gate.resolve({ id: first.projectId, name: first.name }))
    expect(mock.listFiles).toHaveBeenCalledWith('alpha')
    expect(getActiveCodexProject()).toBe('alpha')
  })

  it('does not bootstrap the builder with an already invalidated session, even outside the provider', () => {
    const controller = new AbortController()
    controller.abort()
    vi.spyOn(auth, 'authSessionSignal').mockReturnValue(controller.signal)
    renderWithIntl(<CodexAgentPanel surface="apps" />)
    expect(mock.access).not.toHaveBeenCalled()
    expect(mock.listProjects).not.toHaveBeenCalled()
  })

  it('requires an authenticated identity before loading workspace or projects', () => {
    mock.status = 'loading'
    const view = renderWithIntl(<AppsPage />)
    mock.status = 'error'
    view.rerender(<AppsPage />)
    mock.status = 'authenticated'
    mock.owner = ''
    view.rerender(<AppsPage />)
    expect(mock.access).not.toHaveBeenCalled()
    expect(localStorage.length).toBe(0)
  })
})
