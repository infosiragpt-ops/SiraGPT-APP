import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiClientMock = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  setToken: vi.fn(),
  login: vi.fn(),
  register: vi.fn(),
  logout: vi.fn(),
}))

vi.mock('@/lib/api', () => ({
  apiClient: apiClientMock,
}))

vi.mock('@/lib/dev-log', () => ({
  devLog: vi.fn(),
}))

vi.mock('@/hooks/use-chat-draft', () => ({
  clearAllChatDrafts: vi.fn(),
}))

import { AuthProvider, useAuth } from '@/lib/auth-context-integrated'
import { authSessionSignal } from '@/lib/authenticated-fetch'
import { projectsCodexApi } from '@/lib/codex/api/projects'

const COOKIE_USER = {
  id: 'user-saml-1',
  name: 'SAML User',
  email: 'saml@example.com',
  plan: 'PRO',
  isAdmin: false,
  apiUsage: 0,
  monthlyLimit: 100,
  createdAt: '2026-07-11T00:00:00.000Z',
  updatedAt: '2026-07-11T00:00:00.000Z',
}

function AuthProbe() {
  const auth = useAuth() as ReturnType<typeof useAuth> & {
    isAuthenticated?: boolean
    sessionStatus?: string
  }

  return (
    <dl>
      <button onClick={() => void auth.refreshUser()}>refresh</button>
      <button onClick={() => void auth.logout()}>logout</button>
      <dt>loading</dt>
      <dd data-testid="loading">{String(auth.isLoading)}</dd>
      <dt>status</dt>
      <dd data-testid="status">{auth.sessionStatus || 'missing'}</dd>
      <dt>authenticated</dt>
      <dd data-testid="authenticated">{String(auth.isAuthenticated)}</dd>
      <dt>user</dt>
      <dd data-testid="user">{auth.user?.email || 'none'}</dd>
      <dt>token</dt>
      <dd data-testid="token">{auth.token || 'none'}</dd>
    </dl>
  )
}

function renderAuth() {
  return render(
    <AuthProvider>
      <AuthProbe />
    </AuthProvider>,
  )
}

describe('AuthProvider cookie-session hydration', () => {
  beforeEach(() => {
    cleanup()
    localStorage.clear()
    vi.clearAllMocks()
    apiClientMock.getCurrentUser.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('hydrates a cookie-authenticated user without creating or storing a JWT', async () => {
    apiClientMock.getCurrentUser.mockResolvedValueOnce({ user: COOKIE_USER })

    renderAuth()

    await waitFor(() => {
      expect(screen.getByTestId('status')).toHaveTextContent('authenticated')
    })

    expect(apiClientMock.getCurrentUser).toHaveBeenCalledTimes(1)
    expect(apiClientMock.setToken).toHaveBeenCalledWith(null)
    expect(screen.getByTestId('authenticated')).toHaveTextContent('true')
    expect(screen.getByTestId('user')).toHaveTextContent(COOKIE_USER.email)
    expect(screen.getByTestId('token')).toHaveTextContent('none')
    expect(localStorage.getItem('auth-token')).toBeNull()
    expect(screen.getByTestId('loading')).toHaveTextContent('false')
  })

  const otherUser = { ...COOKIE_USER, id: 'second', email: 'second@example.test' }

  it('supports an unchanged numeric profile id without conflating it with a text id', async () => {
    apiClientMock.getCurrentUser.mockResolvedValueOnce({ user: { ...COOKIE_USER, id: 42 } })
      .mockResolvedValueOnce({ user: { ...COOKIE_USER, id: 42, email: 'updated@example.test' } })
      .mockResolvedValueOnce({ user: { ...otherUser, id: '42' } })
    renderAuth()
    await screen.findByText(COOKIE_USER.email)
    const initial = authSessionSignal()
    await act(async () => { fireEvent.click(screen.getByText('refresh')) })
    expect(screen.getByTestId('user')).toHaveTextContent('updated@example.test')
    expect(initial.aborted).toBe(false)
    await act(async () => { fireEvent.click(screen.getByText('refresh')) })
    expect(screen.getByTestId('user')).toHaveTextContent(otherUser.email)
    expect(initial.aborted).toBe(true)
  })

  it('does not let a refresh callback kept by an old view invalidate the new owner', async () => {
    let deferred: (() => Promise<void>) | undefined
    function PreviousAction() {
      const { user, refreshUser } = useAuth()
      React.useEffect(() => {
        if (user) deferred ??= refreshUser
      }, [user, refreshUser])
      return <AuthProbe />
    }
    apiClientMock.getCurrentUser.mockResolvedValueOnce({ user: COOKIE_USER })
      .mockResolvedValue({ user: otherUser })
    render(<AuthProvider><PreviousAction /></AuthProvider>)
    await screen.findByText(COOKIE_USER.email)
    expect(deferred).toBeDefined()
    fireEvent.click(screen.getByText('refresh'))
    await screen.findByText(otherUser.email)
    const current = authSessionSignal()
    await act(async () => { await deferred!() })
    expect(screen.getByTestId('user')).toHaveTextContent(otherUser.email)
    expect(current.aborted).toBe(false)
    expect(apiClientMock.getCurrentUser).toHaveBeenCalledTimes(2)
    apiClientMock.getCurrentUser.mockResolvedValueOnce({ user: COOKIE_USER })
    fireEvent.click(screen.getByText('refresh'))
    await screen.findByText(COOKIE_USER.email)
    const returned = authSessionSignal()
    await act(async () => { await deferred!() })
    expect(apiClientMock.getCurrentUser).toHaveBeenCalledTimes(3)
    expect(returned.aborted).toBe(false)
  })

  it.each(['same', 'switch', 'return'])('retains a prepared editor save only for uninterrupted ownership (%s)', async mode => {
    const refreshed = mode === 'same' ? { ...COOKIE_USER, email: 'updated@example.test' } : otherUser
    apiClientMock.getCurrentUser.mockResolvedValueOnce({ user: COOKIE_USER })
      .mockResolvedValueOnce({ user: refreshed })
      .mockResolvedValueOnce({ user: COOKIE_USER })
    renderAuth()
    await screen.findByText(COOKIE_USER.email)

    // Pause before the editor dispatches a PUT. No storage event or new
    // token identifies a cookie-only profile change reported by refreshUser.
    const ready = Promise.withResolvers<Response>()
    const requests: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const path = new URL(String(url), window.location.origin).pathname
      requests.push(init?.method + ' ' + path)
      if (init?.method === 'GET') return ready.promise
      return Response.json({ ok: true })
    })
    const initial = authSessionSignal()
    const save = projectsCodexApi.saveWorkspaceFile('fixture-project', {
      path: 'src/example.ts', content: 'example', expectedRevision: 'a'.repeat(64),
    }).then(() => 'sent', (error: Error) => error.name)
    await waitFor(() => expect(requests).toEqual(['GET /api/auth/csrf-token']))
    fireEvent.click(screen.getByText('refresh'))
    await screen.findByText(refreshed.email)
    const next = authSessionSignal()
    if (mode === 'return') {
      fireEvent.click(screen.getByText('refresh'))
      await screen.findByText(COOKIE_USER.email)
    }
    await act(async () => { ready.resolve(Response.json({})) })
    const sameOwner = mode === 'same'
    expect(await save).toBe(sameOwner ? 'sent' : 'AbortError')
    expect(requests).toEqual(sameOwner
      ? ['GET /api/auth/csrf-token', 'PUT /api/codex/projects/fixture-project/file']
      : ['GET /api/auth/csrf-token'])
    expect(initial.aborted).toBe(!sameOwner)
    expect(next.aborted).toBe(mode === 'return')
    expect(authSessionSignal().aborted).toBe(false)
    expect(apiClientMock.setToken).toHaveBeenCalledExactlyOnceWith(null)
    expect(apiClientMock.logout).not.toHaveBeenCalled()
  })

  it.each(['old owner', 'late rejection', 'same owner confirmed'])('ignores an older refresh after a newer confirmation (%s)', async mode => {
    const late = Promise.withResolvers<unknown>()
    const keep = mode === 'same owner confirmed'
    const confirmed = keep ? { ...COOKIE_USER, email: 'updated@example.test' } : otherUser
    apiClientMock.getCurrentUser.mockResolvedValueOnce({ user: COOKIE_USER })
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce({ user: confirmed })
    renderAuth()
    await screen.findByText(COOKIE_USER.email)
    const original = authSessionSignal()
    fireEvent.click(screen.getByText('refresh'))
    fireEvent.click(screen.getByText('refresh'))
    await screen.findByText(confirmed.email)
    const current = authSessionSignal()
    await act(async () => {
      if (mode === 'late rejection') late.reject({ status: 401 })
      else late.resolve({ user: keep ? otherUser : COOKIE_USER })
    })
    expect(screen.getByTestId('user')).toHaveTextContent(confirmed.email)
    expect(screen.getByTestId('authenticated')).toHaveTextContent('true')
    expect(original.aborted).toBe(!keep)
    expect(current.aborted).toBe(false)
    expect(apiClientMock.setToken).toHaveBeenCalledExactlyOnceWith(null)
  })

  it('invalidates the original owner upon confirmed change even if a second refresh is still pending', async () => {
    const first = Promise.withResolvers<unknown>()
    const second = Promise.withResolvers<unknown>()
    apiClientMock.getCurrentUser.mockResolvedValueOnce({ user: COOKIE_USER })
      .mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    renderAuth()
    await screen.findByText(COOKIE_USER.email)
    const initial = authSessionSignal()
    fireEvent.click(screen.getByText('refresh'))
    fireEvent.click(screen.getByText('refresh'))
    await act(async () => first.resolve({ user: otherUser }))
    expect(screen.getByTestId('user')).toHaveTextContent(otherUser.email)
    const current = authSessionSignal()
    await act(async () => second.resolve({ user: COOKIE_USER }))
    expect(screen.getByTestId('user')).toHaveTextContent(otherUser.email)
    expect(initial.aborted).toBe(true)
    expect(current.aborted).toBe(false)
  })

  it('does not infer a different owner from an incomplete refresh', async () => {
    apiClientMock.getCurrentUser.mockResolvedValueOnce({ user: COOKIE_USER })
      .mockResolvedValueOnce({ user: { ...otherUser, id: ' ' } })
      .mockResolvedValueOnce({ user: { email: otherUser.email } })
    renderAuth()
    await screen.findByText(COOKIE_USER.email)
    const initial = authSessionSignal()
    await act(async () => { fireEvent.click(screen.getByText('refresh')) })
    await act(async () => { fireEvent.click(screen.getByText('refresh')) })
    expect(screen.getByTestId('user')).toHaveTextContent(COOKIE_USER.email)
    expect(initial.aborted).toBe(false)
    expect(apiClientMock.setToken).toHaveBeenCalledExactlyOnceWith(null)
  })

  it('keeps transient refresh errors separate from a current 401', async () => {
    apiClientMock.getCurrentUser.mockResolvedValueOnce({ user: COOKIE_USER })
      .mockRejectedValueOnce({ status: 503 }).mockRejectedValueOnce({ status: 401 })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    renderAuth()
    await screen.findByText(COOKIE_USER.email)
    const initial = authSessionSignal()
    await act(async () => { fireEvent.click(screen.getByText('refresh')) })
    expect(screen.getByTestId('user')).toHaveTextContent(COOKIE_USER.email)
    expect(initial.aborted).toBe(false)
    expect(apiClientMock.setToken).toHaveBeenCalledTimes(1)
    await act(async () => { fireEvent.click(screen.getByText('refresh')) })
    expect(screen.getByTestId('status')).toHaveTextContent('unauthenticated')
    expect(screen.getByTestId('user')).toHaveTextContent('none')
    expect(apiClientMock.setToken).toHaveBeenCalledTimes(2)
    expect(apiClientMock.setToken).toHaveBeenLastCalledWith(null)
  })

  function remoteToken(value: string | null) {
    const oldValue = localStorage.getItem('auth-token')
    if (value == null) localStorage.removeItem('auth-token')
    else localStorage.setItem('auth-token', value)
    window.dispatchEvent(new StorageEvent('storage', {
      key: 'auth-token', oldValue, newValue: value, storageArea: localStorage,
    }))
  }

  it('hides the old account while checking a remote login and ignores an older refresh result', async () => {
    let old!: (result: unknown) => void
    let next!: (result: unknown) => void
    apiClientMock.getCurrentUser.mockResolvedValueOnce({ user: COOKIE_USER })
      .mockImplementationOnce(() => new Promise(resolve => { old = resolve }))
      .mockImplementationOnce(() => new Promise(resolve => { next = resolve }))
    renderAuth()
    await screen.findByText(COOKIE_USER.email)
    fireEvent.click(screen.getByText('refresh'))
    act(() => remoteToken('second-fixture'))
    expect(screen.getByTestId('user')).toHaveTextContent('none')
    expect(screen.getByTestId('loading')).toHaveTextContent('true')
    await act(async () => next({ user: otherUser }))
    await screen.findByText(otherUser.email)
    await act(async () => old({ user: COOKIE_USER }))
    expect(screen.getByTestId('user')).toHaveTextContent(otherUser.email)
    expect(screen.getByTestId('token')).toHaveTextContent('second-fixture')
    expect(apiClientMock.setToken).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('auth-token')).toBe('second-fixture')
  })

  it('ignores a late cookie response after session expiry', async () => {
    let finish!: (result: unknown) => void
    apiClientMock.getCurrentUser.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    renderAuth()
    act(() => { window.dispatchEvent(new CustomEvent('siragpt:session-expired')) })
    await act(async () => finish({ user: COOKIE_USER }))
    expect(screen.getByTestId('authenticated')).toHaveTextContent('false')
    expect(screen.getByTestId('user')).toHaveTextContent('none')
    expect(screen.getByTestId('loading')).toHaveTextContent('false')
  })

  it('a remote logout clears the visible session without asking for a new one', async () => {
    localStorage.setItem('auth-token', 'local-fixture')
    apiClientMock.getCurrentUser.mockResolvedValueOnce({ user: COOKIE_USER })
    renderAuth()
    await screen.findByText(COOKIE_USER.email)
    act(() => remoteToken(null))
    expect(screen.getByTestId('user')).toHaveTextContent('none')
    expect(screen.getByTestId('authenticated')).toHaveTextContent('false')
    expect(apiClientMock.getCurrentUser).toHaveBeenCalledOnce()
    expect(apiClientMock.logout).not.toHaveBeenCalled()
  })

  it('recognizes cookie-only tab changes without trusting profile data from storage', async () => {
    apiClientMock.getCurrentUser.mockResolvedValueOnce({ user: COOKIE_USER })
      .mockResolvedValueOnce({ user: otherUser })
    renderAuth()
    await screen.findByText(COOKIE_USER.email)
    const notice = (newValue: string) => {
      const key = "siragpt:cookie-session-change"
      localStorage.setItem(key, newValue)
      window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea: localStorage }))
    }
    act(() => notice("recheck:1"))
    await screen.findByText(otherUser.email)
    expect(apiClientMock.getCurrentUser).toHaveBeenCalledTimes(2)
    expect(localStorage.getItem("auth-token")).toBeNull()
    act(() => notice("logout:2"))
    expect(screen.getByTestId('user')).toHaveTextContent("none")
    expect(apiClientMock.getCurrentUser).toHaveBeenCalledTimes(2)
  })

  it('preserves a newer login when the prior account logs out slowly', async () => {
    let finish!: () => void
    apiClientMock.logout.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    apiClientMock.getCurrentUser.mockResolvedValueOnce({ user: COOKIE_USER })
      .mockResolvedValueOnce({ user: otherUser })
    renderAuth()
    await screen.findByText(COOKIE_USER.email)
    fireEvent.click(screen.getByText("logout"))
    expect(screen.getByTestId('user')).toHaveTextContent('none')
    act(() => remoteToken('later-fixture'))
    await screen.findByText(otherUser.email)
    await act(async () => finish())
    expect(screen.getByTestId('user')).toHaveTextContent(otherUser.email)
    expect(screen.getByTestId('token')).toHaveTextContent('later-fixture')
    expect(apiClientMock.setToken).toHaveBeenCalledTimes(1)
  })

  it('classifies a 401 cookie check as unauthenticated', async () => {
    const unauthorized = Object.assign(new Error('Access token required'), {
      status: 401,
      statusCode: 401,
    })
    apiClientMock.getCurrentUser.mockRejectedValueOnce(unauthorized)
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    renderAuth()

    await waitFor(() => {
      expect(screen.getByTestId('status')).toHaveTextContent('unauthenticated')
    })

    expect(screen.getByTestId('user')).toHaveTextContent('none')
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('classifies a transient cookie check failure separately from a 401', async () => {
    const unavailable = Object.assign(new Error('Service unavailable'), {
      status: 503,
      statusCode: 503,
    })
    apiClientMock.getCurrentUser.mockRejectedValueOnce(unavailable)
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    renderAuth()

    await waitFor(() => {
      expect(screen.getByTestId('status')).toHaveTextContent('error')
    })

    expect(screen.getByTestId('status')).not.toHaveTextContent('unauthenticated')
    expect(screen.getByTestId('user')).toHaveTextContent('none')
    expect(errorSpy).toHaveBeenCalledWith('Cookie session hydration failed:', unavailable)
  })
})
