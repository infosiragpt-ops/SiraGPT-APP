import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, act, screen, fireEvent } from '@testing-library/react'
import { ChatSearchDialog, matchingActions } from '@/components/ChatSearchDialog'

// next/navigation — the dialog reads useRouter/usePathname.
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/chat',
}))

// next-intl — return the key plus interpolated values so assertions can
// target stable strings without loading real locale bundles.
vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) => {
    if (!values) return `chatSearch.${key}`
    const suffix = Object.values(values).join(',')
    return `chatSearch.${key}[${suffix}]`
  },
}))

// lucide-react icons — keep the tree light.
vi.mock('lucide-react', () => ({
  Search: IconStub('search'),
  History: IconStub('history'),
  Clock: IconStub('clock'),
  MessageSquare: IconStub('message-square'),
  MessageCircle: IconStub('message-circle'),
  CornerDownLeft: IconStub('corner-down-left'),
  ArrowUp: IconStub('arrow-up'),
  ArrowDown: IconStub('arrow-down'),
  X: IconStub('x'),
  List: IconStub('list'),
}))

function IconStub(name: string) {
  const Icon = (props: any) => <svg data-testid={`icon-${name}`} {...props} />
  Icon.displayName = `IconStub(${name})`
  return Icon
}

// UI primitives — minimal pass-throughs.
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ children }: any) => <div>{children}</div>,
  DialogContent: ({ children, position, className, ...props }: any) => (
    <div data-position={position || 'center'} className={className} data-chat-search-dialog={props['data-chat-search-dialog']}>
      {children}
    </div>
  ),
  DialogHeader: ({ children }: any) => <div>{children}</div>,
  DialogTitle: ({ children }: any) => <div>{children}</div>,
}))
vi.mock('@/components/ui/thinking-indicator', () => ({
  ThinkingIndicator: (props: any) => <span data-testid="thinking" {...props} />,
}))

const searchChatsMock = vi.fn()
vi.mock('@/lib/auth-context-integrated', () => ({
  useAuth: () => ({ user: { id: 'owner' }, isAuthenticated: true }),
}))
const listProjectsMock = vi.fn()
const { selectChatMock } = vi.hoisted(() => ({ selectChatMock: vi.fn() }))
vi.mock('@/lib/api', () => ({
  apiClient: {
    searchChats: (...args: any[]) => searchChatsMock(...args),
  },
}))
vi.mock('@/lib/projects-service', () => ({
  projectsService: {
    list: (...args: any[]) => listProjectsMock(...args),
  },
}))

vi.mock('@/lib/chat-context-integrated', () => {
  // Stable identity across renders: the dialog's result effect depends on
  // `chats`, so a fresh array per render would loop forever.
  const CHATS = [
    { id: 'c-local', userId: 'owner', title: 'Plan de tesis local', updatedAt: '2026-08-20T10:00:00Z', messages: [] },
  ]
  // The dialog reads the list-only context (useChatList) so token flushes
  // of the open chat never re-render it; useChat stays mocked for parity.
  const api = () => ({
    chats: CHATS,
    selectChat: selectChatMock,
    loadMoreChats: vi.fn(),
    hasMoreChats: false,
    isLoadingMore: false,
  })
  return {
    useChat: api,
    useChatList: api,
  }
})

describe('ChatSearchDialog full-text search wiring', () => {
  const originalScrollIntoView = (HTMLElement.prototype as any).scrollIntoView

  beforeEach(() => {
    vi.useFakeTimers()
    searchChatsMock.mockReset()
    listProjectsMock.mockReset()
    selectChatMock.mockReset()
    listProjectsMock.mockResolvedValue([])
    ;(HTMLElement.prototype as any).scrollIntoView = vi.fn()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    ;(HTMLElement.prototype as any).scrollIntoView = originalScrollIntoView
  })

  it('queries the server FTS endpoint after the debounce and renders deduped chat hits with snippets', async () => {
    searchChatsMock.mockResolvedValue({
      query: 'metodología',
      results: [
        {
          messageId: 'm-1',
          chatId: 'c-1',
          chatTitle: 'Tesis metodología',
          role: 'USER',
          snippet: 'mi <mark>metodología</mark> es mixta',
          timestamp: '2026-08-01T10:00:00Z',
          rank: 0.9,
        },
        {
          messageId: 'm-2',
          chatId: 'c-1',
          chatTitle: 'Tesis metodología',
          role: 'ASSISTANT',
          snippet: 'segundo hit del mismo chat <mark>metodología</mark>',
          timestamp: '2026-08-01T10:05:00Z',
          rank: 0.4,
        },
        {
          messageId: 'm-3',
          chatId: 'c-2',
          chatTitle: 'Asesoría',
          role: 'USER',
          snippet: 'otra <mark>metodología</mark>',
          timestamp: '2026-07-15T09:00:00Z',
          rank: 0.2,
        },
      ],
    })

    render(<ChatSearchDialog open onOpenChange={vi.fn()} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'metodología' } })

    await act(async () => {
      vi.advanceTimersByTime(300)
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(searchChatsMock).toHaveBeenCalledTimes(1)
    expect(searchChatsMock).toHaveBeenCalledWith(
      'metodología',
      expect.objectContaining({ limit: 30 })
    )

    // One row per chat — duplicate hits for c-1 collapse to the best rank.
    // Titles render through highlightSearchTerm, so matched words are
    // wrapped in <mark>; assert on the row container text instead of a
    // single text node.
    const titleRows = screen.getAllByText((_, element) =>
      element?.textContent === 'Tesis metodología' &&
      element.tagName === 'DIV' && element.className.includes('truncate')
    )
    expect(titleRows.length).toBe(1)
    expect(screen.getByText('Asesoría')).toBeInTheDocument()

    // Snippet highlights survive via dangerouslySetInnerHTML (2 snippets +
    // 1 in the highlighted title = 3 marks total).
    const marks = document.querySelectorAll('mark')
    expect(marks.length).toBe(3)
  })

  it('falls back to local title matches when the server search fails', async () => {
    searchChatsMock.mockRejectedValue(new Error('server down'))

    render(<ChatSearchDialog open onOpenChange={vi.fn()} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'tesis' } })

    // Debounce + any client-side retry backoff must elapse inside fake
    // time before the rejection surfaces.
    await act(async () => {
      vi.advanceTimersByTime(300)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500)
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    // The locally loaded chat whose title matches is still offered
    // (title contains the query, so it renders with a <mark> inside)
    // instead of a dead end.
    expect(
      screen.getByText((_, element) =>
        element?.textContent === 'Plan de tesis local' &&
        element.tagName === 'DIV' &&
        element.className.includes('truncate')
      )
    ).toBeInTheDocument()
  })

  it('shows the fallback notice when the server search fails with no local matches', async () => {
    searchChatsMock.mockRejectedValue(new Error('server down'))

    render(<ChatSearchDialog open onOpenChange={vi.fn()} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'sin-coincidencia-zz' } })

    await act(async () => {
      vi.advanceTimersByTime(300)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500)
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(screen.getByText('chatSearch.serverFallback')).toBeInTheDocument()
  })

  it('aborts the in-flight request when a newer query replaces it', async () => {
    let resolveFirst: (value: any) => void = () => {}
    searchChatsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve
        })
    )
    searchChatsMock.mockResolvedValueOnce({ query: 'b', results: [] })

    render(<ChatSearchDialog open onOpenChange={vi.fn()} />)
    const input = screen.getByRole('textbox')

    fireEvent.change(input, { target: { value: 'primera consulta' } })
    await act(async () => {
      vi.advanceTimersByTime(300)
    })
    const firstSignal = searchChatsMock.mock.calls[0][1].signal as AbortSignal
    expect(firstSignal.aborted).toBe(false)

    fireEvent.change(input, { target: { value: 'segunda' } })
    await act(async () => {
      vi.advanceTimersByTime(300)
    })

    // The first request was aborted by the second query's effect.
    expect(firstSignal.aborted).toBe(true)
    expect(searchChatsMock).toHaveBeenCalledTimes(2)
    void resolveFirst
  })

  it('keeps the spinner up while the request is in flight and never opens a stale row on Enter', async () => {
    let resolveSearch: (value: any) => void = () => {}
    searchChatsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSearch = resolve
        })
    )

    render(<ChatSearchDialog open onOpenChange={vi.fn()} />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'metodología' } })

    // While the request is pending, neither pointer nor keyboard may
    // select the recent conversation that belonged to the empty query.
    expect(screen.queryByText('Plan de tesis local')).toBeNull()
    await act(async () => {
      vi.advanceTimersByTime(300)
    })
    expect(searchChatsMock).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('thinking')).toBeInTheDocument()

    // Enter on the stale first row (the local recent) must not open it.
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(selectChatMock).not.toHaveBeenCalled()

    await act(async () => {
      resolveSearch({
        query: 'metodología',
        results: [
          {
            messageId: 'm-1',
            chatId: 'c-1',
            chatTitle: 'Tesis metodología',
            role: 'USER',
            snippet: 'mi <mark>metodología</mark>',
            timestamp: '2026-08-01T10:00:00Z',
            rank: 0.9,
          },
        ],
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(screen.queryByTestId('thinking')).toBeNull()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(selectChatMock).toHaveBeenCalledWith('c-1')
  })

  it('cancels on close, ignores a late answer and never reissues the old query on reopen', async () => {
    let resolveSearch!: (value: unknown) => void
    searchChatsMock.mockImplementationOnce(() => new Promise(resolve => { resolveSearch = resolve }))
    const view = render(<ChatSearchDialog open onOpenChange={vi.fn()} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'demora' } })
    await act(async () => { vi.advanceTimersByTime(300) })
    const signal = searchChatsMock.mock.calls[0][1].signal as AbortSignal
    expect(signal.aborted).toBe(false)
    view.rerender(<ChatSearchDialog open={false} onOpenChange={vi.fn()} />)
    expect(signal.aborted).toBe(true)
    await act(async () => {
      resolveSearch({ query: 'demora', results: [{ chatId: 'c-old', chatTitle: 'Anterior' }] })
    })
    view.rerender(<ChatSearchDialog open onOpenChange={vi.fn()} />)
    await act(async () => { vi.advanceTimersByTime(300) })
    expect(screen.getByRole('textbox')).toHaveValue('')
    expect(screen.queryByText('Anterior')).toBeNull()
    expect(screen.getByText('Plan de tesis local')).toBeInTheDocument()
    expect(searchChatsMock).toHaveBeenCalledTimes(1)
    expect(selectChatMock).not.toHaveBeenCalled()
  })

  it('never repeats a settled query on a late projects update, and clears stale results immediately', async () => {
    let resolveProjects!: (value: unknown) => void
    listProjectsMock.mockImplementationOnce(() => new Promise(resolve => { resolveProjects = resolve }))
    searchChatsMock.mockResolvedValue({ results: [{ chatId: 'c-found', chatTitle: 'Otro chat' }] })
    render(<ChatSearchDialog open onOpenChange={vi.fn()} />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'norte' } })
    await act(async () => { vi.advanceTimersByTime(300) })
    expect(screen.getByText('Otro chat')).toBeInTheDocument()
    await act(async () => { resolveProjects([{ id: 'project-1', name: 'Empresa Norte' }]) })
    await act(async () => { vi.advanceTimersByTime(300) })
    expect(screen.getByTestId('icon-list')).toBeInTheDocument()
    expect(searchChatsMock).toHaveBeenCalledTimes(1)
    fireEvent.change(input, { target: { value: '' } })
    expect(screen.queryByText('Otro chat')).toBeNull()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(selectChatMock).toHaveBeenCalledWith('c-local')
  })

  it('offers its actions first, by any word of their name, without waiting for the server', async () => {
    searchChatsMock.mockImplementation(() => new Promise(() => {}))
    const settings = vi.fn(), library = vi.fn(), onOpenChange = vi.fn()
    const actions = [
      { id: 'library', label: 'Biblioteca', icon: null, quick: true, run: library },
      { id: 'settings', label: 'Configuración', icon: null, run: settings },
    ]
    render(<ChatSearchDialog open onOpenChange={onOpenChange} actions={actions} />)
    expect(screen.getByRole('button', { name: 'Biblioteca' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Configuración' })).toBeNull()

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'configuracion' } })
    expect(document.querySelector('[data-search-action="settings"]')).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Enter' })
    await act(async () => { vi.advanceTimersByTime(1) })
    expect(settings).toHaveBeenCalledTimes(1)
    expect(library).not.toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(selectChatMock).not.toHaveBeenCalled()
  })

  it('leaves a chat first when no action starts with what is written', () => {
    const actions = [{ id: 'apps', label: 'Apps', icon: null, run: vi.fn() }, { id: 'theme', label: 'Tema oscuro', icon: null, run: vi.fn() }]
    expect(matchingActions(actions, 'a')).toEqual([])
    expect(matchingActions(actions, 'apps de ventas')).toEqual([])
    expect(matchingActions(actions, 'osc').map(action => action.id)).toEqual(['theme'])
  })

  it('renders loaded recents without calling the server when the query is empty', async () => {
    render(<ChatSearchDialog open onOpenChange={vi.fn()} />)

    await act(async () => {
      vi.advanceTimersByTime(300)
    })

    expect(searchChatsMock).not.toHaveBeenCalled()
    expect(screen.getByText('Plan de tesis local')).toBeInTheDocument()
  })

  it('centers the command-palette dialog and always shows a close control', async () => {
    const onOpenChange = vi.fn()
    await act(async () => { render(<ChatSearchDialog open onOpenChange={onOpenChange} />) })

    const dialog = document.querySelector('[data-chat-search-dialog="1"]')
    expect(dialog).toBeTruthy()
    expect(dialog?.getAttribute('data-position')).toBe('center')
    expect(screen.getByPlaceholderText('Buscar chats y proyectos')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('includes matching local projects from the existing projects list', async () => {
    listProjectsMock.mockResolvedValue([
      {
        id: 'p-1',
        name: 'Empresa Norte',
        description: null,
        isStarred: false,
        createdAt: '2026-08-01T10:00:00Z',
        updatedAt: '2026-08-21T10:00:00Z',
      },
    ])

    render(<ChatSearchDialog open onOpenChange={vi.fn()} />)

    await act(async () => {
      vi.advanceTimersByTime(300)
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(listProjectsMock).toHaveBeenCalled()
    expect(screen.getByText('Empresa Norte')).toBeInTheDocument()
    expect(screen.getByTestId('icon-list')).toBeInTheDocument()
  })
})
