"use client"

import * as React from "react"
import {
  Search,
  History,
  MessageSquare,
  CornerDownLeft,
  ArrowUp,
  ArrowDown,
  X,
  List,
  MessageCircle,
} from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { useChatList } from "@/lib/chat-context-integrated"
import { useAuth } from "@/lib/auth-context-integrated"
import { authSessionSignal } from "@/lib/authenticated-fetch"
import { apiClient } from "@/lib/api"
import { useTranslations } from "next-intl"
import { useRouter, usePathname } from "next/navigation"
import { isAgentsHomePath, agentsHomeHref, syncAgentsConversationUrl } from "@/lib/agents-home-path"
import { cn } from "@/lib/utils"
import { ThinkingIndicator } from "@/components/ui/thinking-indicator"
import { projectsService, type Project } from "@/lib/projects-service"
import { filterProjects } from "@/lib/projects-logic"
import { ChatHistoryRetry } from "./chat/chat-history-retry"

/** Something ⌘K does besides opening a chat. */
export interface SearchAction {
  id: string
  label: string
  icon: React.ReactNode
  /** Offered before anything is written. The others appear by name. */
  quick?: boolean
  run: () => void
}

interface ChatSearchDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  actions?: readonly SearchAction[]
}

const plain = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()

/** The actions with a word that starts like the query: «conf» is Configuración. */
export function matchingActions(actions: readonly SearchAction[], query: string): SearchAction[] {
  const needle = plain(query.trim())
  if (needle.length < 2) return []
  return actions.filter(({ label }) => {
    const name = plain(label)
    return name.startsWith(needle) || name.split(/\s+/).some(word => word.startsWith(needle))
  })
}

interface SearchResult {
  id: string
  title: string
  updatedAt: string
  kind: "chat" | "project"
  messageCount?: number
  /** Present when the hit comes from server-side full-text search. */
  snippet?: string
  /** Present when the hit comes from server-side full-text search. */
  messageId?: string
}

type FullTextHit = NonNullable<
  Awaited<ReturnType<typeof apiClient.searchChats>>["results"]
>[number]

const SEARCH_LIMIT = 30
const PROJECT_LIMIT = 20

const DAY_MS = 24 * 60 * 60 * 1000

function formatRelativeChip(dateString: string): string {
  const date = new Date(dateString)
  const ts = date.getTime()
  if (!Number.isFinite(ts)) return ""
  const now = Date.now()
  const diffInMinutes = Math.max(0, Math.floor((now - ts) / (1000 * 60)))
  if (diffInMinutes < 60) return "Última hora"
  const startOfToday = new Date(now)
  startOfToday.setHours(0, 0, 0, 0)
  if (ts >= startOfToday.getTime()) return "Hoy"
  if (ts >= startOfToday.getTime() - DAY_MS) return "Ayer"
  const diffInDays = Math.floor(diffInMinutes / (60 * 24))
  if (diffInDays < 30) return `hace ${diffInDays} d`
  return date.toLocaleDateString("es", { day: "numeric", month: "short" })
}

// The backend builds snippets with ts_headline using <mark>/</mark> and
// may include ellipses. Message content is user/model text that can
// contain angle brackets, so strip every tag except our highlight pair
// and escape the rest before the snippet is handed to
// dangerouslySetInnerHTML.
function sanitizeSnippetHtml(rawSnippet: string): string {
  const escaped = rawSnippet
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
  return escaped
    .replace(/&lt;mark&gt;/g, "<mark>")
    .replace(/&lt;\/mark&gt;/g, "</mark>")
}

function mapProjectResults(projects: Project[], query: string): SearchResult[] {
  return filterProjects(
    projects.filter((project) => project?.id && !project.deletedAt),
    query,
  )
    .slice(0, PROJECT_LIMIT)
    .map((project) => ({
      id: project.id,
      title: project.name || "Proyecto sin título",
      updatedAt: project.updatedAt || project.createdAt,
      kind: "project" as const,
    }))
}

function mergeSearchResults(
  chats: SearchResult[],
  projectItems: SearchResult[],
  mode: "rank" | "recency",
): SearchResult[] {
  if (mode === "rank") return [...chats, ...projectItems]
  return [...chats, ...projectItems].sort(
    (a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime(),
  )
}

// The sidebar can stay mounted through refreshUser(). An old open flag
// must not reopen the search for another profile, even after A → B → A.
export function useChatSearchOpen(owner?: string) {
  const scope = React.useMemo(() => owner ? Symbol() : null, [owner])
  const [active, setActive] = React.useState<symbol | null>(null)
  const setOpen = React.useCallback((next: React.SetStateAction<boolean>) => {
    if (!scope) return
    setActive(previous => {
      const show = typeof next === "function" ? next(previous === scope) : next
      return show ? scope : previous === scope ? null : previous
    })
  }, [scope])
  return [!!scope && active === scope, setOpen] as const
}

export function ChatSearchDialog(props: ChatSearchDialogProps) {
  const { user, isAuthenticated } = useAuth()
  if (!props.open || !isAuthenticated || !user?.id) return null
  return <AccountSearch key={user.id} {...props} owner={user.id} />
}

const NO_ACTIONS: readonly SearchAction[] = []

function AccountSearch({ open, onOpenChange, owner, actions = NO_ACTIONS }: ChatSearchDialogProps & { owner: string }) {
  const t = useTranslations("chatSearch")
  const [searchQuery, setSearchQuery] = React.useState("")
  const query = open ? searchQuery.trim() : ""
  const [answer, setAnswer] = React.useState<{ query: string; hits: FullTextHit[] | null } | null>(null)
  const isSearching = Boolean(query && answer?.query !== query)
  const serverSearchFailed = Boolean(query && answer?.query === query && answer.hits === null)
  const [activeIndex, setActiveIndex] = React.useState(0)
  const {
    chats,
    selectChat,
    loadMoreChats,
    hasMoreChats,
    isLoadingMore,
    isLoadingChats,
    retryChatList,
  } = useChatList()
  const router = useRouter()
  const pathname = usePathname()
  const inputRef = React.useRef<HTMLInputElement>(null)
  const itemRefs = React.useRef<Map<number, HTMLButtonElement | null>>(new Map())
  const [projects, setProjects] = React.useState<Project[]>([])
  const [identity] = React.useState(authSessionSignal)
  const live = React.useRef(false)
  React.useLayoutEffect(() => {
    live.current = !identity.aborted
    const close = () => { live.current = false; onOpenChange(false) }
    if (identity.aborted) return close()
    identity.addEventListener("abort", close, { once: true })
    return () => {
      live.current = false
      identity.removeEventListener("abort", close)
    }
  }, [identity, onOpenChange])

  // Tie both stages to this exact query. Closing, erasing or typing aborts
  // the previous request even if the provider ignores cancellation.
  React.useLayoutEffect(() => {
    setAnswer(null)
    if (!query || !live.current) return
    const controller = new AbortController()
    const { signal } = controller
    const session = authSessionSignal()
    const cancel = () => controller.abort()
    session.addEventListener("abort", cancel, { once: true })
    const timer = setTimeout(async () => {
      if (signal.aborted || !live.current) return
      try {
        const response = await apiClient.searchChats(query, { limit: SEARCH_LIMIT, signal })
        if (!signal.aborted) setAnswer({ query, hits: Array.isArray(response?.results) ? response.results : null })
      } catch {
        if (!signal.aborted) setAnswer({ query, hits: null })
      }
    }, 250)
    return () => {
      session.removeEventListener("abort", cancel)
      clearTimeout(timer)
      controller.abort()
    }
  }, [query])

  React.useEffect(() => {
    if (!live.current) return
    let cancelled = false
    projectsService
      .list({ sort: "activity" })
      .then((list) => {
        if (live.current && !cancelled) setProjects(Array.isArray(list) ? list : [])
      })
      .catch(() => {
        if (live.current && !cancelled) setProjects([])
      })
    return () => {
      cancelled = true
    }
  }, [])

  // A chat stream or a late project response must not issue another full
  // text search. Neither clicks nor Enter can navigate stale results.
  const searchResults = React.useMemo<SearchResult[]>(() => {
    if (!open || isSearching) return []
    const projectItems = mapProjectResults(projects, query)
    if (!query || !answer?.hits) {
      const needle = query.toLowerCase()
      const local = chats
        .filter((chat) => chat?.id && chat.userId === owner && (!needle || chat.title?.toLowerCase().includes(needle) || chat.id.toLowerCase().includes(needle)))
        .map((chat) => ({
          id: chat.id,
          title: chat.title || "Chat sin título",
          updatedAt: chat.updatedAt,
          kind: "chat" as const,
          messageCount: chat.messages?.length || 0,
        }))
      return mergeSearchResults(local, projectItems, query ? "rank" : "recency")
    }
    const byChat = new Map<string, FullTextHit>()
    for (const hit of answer.hits) {
      if (hit?.chatId && !byChat.has(hit.chatId)) byChat.set(hit.chatId, hit)
    }
    return mergeSearchResults(
      Array.from(byChat.values(), (hit) => ({
        id: hit.chatId,
        title: hit.chatTitle || "Chat sin título",
        updatedAt: hit.timestamp,
        kind: "chat" as const,
        snippet: hit.snippet || "",
        messageId: hit.messageId,
      })),
      projectItems,
      "rank",
    )
  }, [answer, chats, isSearching, open, owner, projects, query])

  // Actions need no server, so they are ready while the chats are searched.
  const found = matchingActions(actions, query)
  const quick = query ? [] : actions.filter(action => action.quick)
  const rowCount = found.length + searchResults.length
  const runAction = (action: SearchAction) => {
    if (!live.current) return
    onOpenChange(false)
    setSearchQuery("")
    // After the dialog gives the focus back: the action may open another one.
    window.setTimeout(action.run, 0)
  }

  // Reset keyboard cursor whenever the result set or query changes.
  React.useEffect(() => {
    setActiveIndex(0)
  }, [query, open])

  React.useEffect(() => {
    if (activeIndex > rowCount - 1) setActiveIndex(0)
  }, [rowCount, activeIndex])

  // Keep the active item visible during keyboard navigation.
  React.useEffect(() => {
    const el = itemRefs.current.get(activeIndex)
    el?.scrollIntoView({ block: "nearest" })
  }, [activeIndex, searchResults])

  // Infinite scroll handler for recent chats (only when not actively searching).
  const handleScroll = React.useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      if (query || !live.current) return
      const target = e.target as HTMLDivElement
      const nearBottom =
        target.scrollHeight - target.scrollTop - target.clientHeight < 48
      if (nearBottom && hasMoreChats && !isLoadingMore) loadMoreChats()
    },
    [query, hasMoreChats, isLoadingMore, loadMoreChats]
  )

  const handleChatSelect = React.useCallback(
    (item: SearchResult) => {
      if (!live.current) return
      if (item.kind === "project") {
        router.push(`/projects/${item.id}`)
        onOpenChange(false)
        setSearchQuery("")
        return
      }
      selectChat(item.id)
      if (!isAgentsHomePath(pathname)) {
        router.push(agentsHomeHref(null, null, item.id))
      } else {
        syncAgentsConversationUrl(item.id)
      }
      onOpenChange(false)
      setSearchQuery("")
    },
    [selectChat, pathname, router, onOpenChange]
  )

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault()
      setActiveIndex((i) => (rowCount ? Math.min(i + 1, rowCount - 1) : 0))
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      setActiveIndex((i) => Math.max(i - 1, 0))
    } else if (e.key === "Enter") {
      // Enter that commits an IME composition must not open a row.
      if (e.nativeEvent.isComposing || e.keyCode === 229) return
      e.preventDefault()
      if (found[activeIndex]) return runAction(found[activeIndex])
      // Stale rows belong to the previous query: never open one of them.
      if (isSearching) return
      const chat = searchResults[activeIndex - found.length]
      if (chat) handleChatSelect(chat)
    }
  }

  const highlightSearchTerm = (text: string, query: string) => {
    if (!query) return text
    const regex = new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi")
    const parts = text.split(regex)
    return parts.map((part, index) =>
      index % 2 === 1 ? (
        <mark
          key={index}
          className="rounded-[3px] bg-primary/15 px-0.5 font-semibold text-foreground"
        >
          {part}
        </mark>
      ) : (
        <React.Fragment key={index}>{part}</React.Fragment>
      )
    )
  }

  const resultCount = searchResults.length

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-chat-search-dialog="1"
        aria-describedby={undefined}
        overlayClassName="bg-black/40"
        className="flex max-h-[min(72vh,640px)] w-[min(100vw-2rem,620px)] flex-col gap-0 overflow-hidden rounded-2xl border-border bg-popover p-0 text-popover-foreground shadow-xl sm:max-w-[620px]"
        showCloseButton={false}
      >
        <DialogHeader className="shrink-0 space-y-0 border-b border-border px-4 py-3">
          <DialogTitle className="sr-only">Buscar chats y proyectos</DialogTitle>
          <div className="flex items-center gap-3">
            <Search className="h-[18px] w-[18px] shrink-0 text-zinc-400 dark:text-zinc-500" />
            <Input
              ref={inputRef}
              aria-label="Buscar chats y proyectos"
              placeholder="Buscar chats y proyectos"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={handleKeyDown}
              className="no-default-focus-ring h-9 flex-1 border-0 bg-transparent px-0 text-[15px] text-zinc-900 shadow-none placeholder:text-zinc-400 focus-visible:ring-0 focus-visible:ring-offset-0 dark:text-zinc-100 dark:placeholder:text-zinc-500"
              autoFocus
            />
            {isSearching ? (
              <ThinkingIndicator size="sm" className="text-zinc-400 dark:text-zinc-500" />
            ) : null}
            <button
              type="button"
              aria-label="Cerrar"
              data-chat-search-close="1"
              onClick={() => onOpenChange(false)}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-500 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" onScroll={handleScroll}>
          <div className="px-2 py-2">
            {quick.length > 0 && (
              <div role="group" aria-label={t("actions")} data-testid="search-quick-actions"
                className="mb-2 flex flex-wrap gap-1.5 border-b border-border/70 px-1 pb-3 pt-1">
                {quick.map(action => (
                  <button key={action.id} type="button" onClick={() => runAction(action)}
                    className="inline-flex h-8 items-center gap-2 rounded-lg border border-border/80 px-2.5 text-[13px] text-foreground/80 transition-colors hover:bg-foreground/[0.05] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45 [@media(pointer:coarse)]:h-10 [&_svg]:h-4 [&_svg]:w-4 [&_svg]:text-muted-foreground">
                    {action.icon}{action.label}
                  </button>
                ))}
              </div>
            )}
            {found.length > 0 && (
              <div role="group" aria-label={t("actions")} className="mb-0.5 space-y-0.5">
                {found.map((action, index) => (
                  <button key={action.id} type="button" data-search-action={action.id}
                    ref={(el) => { itemRefs.current.set(index, el) }}
                    onMouseMove={() => setActiveIndex(index)} onClick={() => runAction(action)}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium transition-colors [&_svg]:h-4 [&_svg]:w-4",
                      index === activeIndex && "bg-foreground/[0.06]",
                    )}>
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border/80 text-muted-foreground">{action.icon}</span>
                    <span className="min-w-0 flex-1 truncate">{highlightSearchTerm(action.label, query)}</span>
                    <CornerDownLeft className={cn("h-3.5 w-3.5 shrink-0 text-muted-foreground transition-opacity", index === activeIndex ? "opacity-100" : "opacity-0")} />
                  </button>
                ))}
              </div>
            )}
            {!query && retryChatList && <ChatHistoryRetry onRetry={() => {
              inputRef.current?.focus()
              retryChatList()
            }} />}
            {isSearching || (!query && isLoadingChats && !resultCount) ? (
              <div aria-busy="true" className="h-16" />
            ) : resultCount === 0 && (found.length > 0 || (!query && retryChatList)) ? null : resultCount === 0 ? (
              <div className="flex flex-col items-center justify-center px-6 py-14 text-center text-zinc-500 dark:text-zinc-400">
                {query ? (
                  <>
                    <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-zinc-100 dark:bg-zinc-800/50">
                      <MessageSquare className="h-5 w-5 opacity-70" />
                    </div>
                    <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">{t("noResults")}</p>
                    <p className="mt-1 text-xs">
                      {serverSearchFailed
                        ? t("serverFallback")
                        : t("noResultsFor", { query })}
                    </p>
                  </>
                ) : (
                  <>
                    <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-zinc-100 dark:bg-zinc-800/50">
                      <History className="h-5 w-5 opacity-70" />
                    </div>
                    <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">{t("emptyHistory")}</p>
                    <p className="mt-1 text-xs">{t("emptyHistoryHint")}</p>
                  </>
                )}
              </div>
            ) : (
              <div className="space-y-0.5">
                {searchResults.map((chat, at) => {
                  const flatIndex = found.length + at
                  const isActive = flatIndex === activeIndex
                  const isProject = chat.kind === "project"
                  return (
                    <button
                      key={`${chat.kind}:${chat.id}`}
                      type="button"
                      ref={(el) => {
                        itemRefs.current.set(flatIndex, el)
                      }}
                      onMouseMove={() => setActiveIndex(flatIndex)}
                      onClick={() => handleChatSelect(chat)}
                      className={cn(
                        "group flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors",
                        isActive
                          ? "bg-zinc-100 text-zinc-900 dark:bg-zinc-800/60 dark:text-zinc-100"
                          : "text-zinc-700 hover:bg-zinc-50 dark:text-zinc-300 dark:hover:bg-zinc-800/30",
                      )}
                    >
                      <div
                        className={cn(
                          "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-zinc-200/60 bg-zinc-50 transition-colors dark:border-zinc-800/50 dark:bg-zinc-800/40",
                          isActive && "border-zinc-300 bg-white dark:border-zinc-700 dark:bg-zinc-900",
                        )}
                      >
                        {isProject ? (
                          <List className="h-4 w-4 text-zinc-400 dark:text-zinc-500" />
                        ) : (
                          <MessageCircle className="h-4 w-4 text-zinc-400 dark:text-zinc-500" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium text-zinc-950 dark:text-zinc-50">
                          {query
                            ? highlightSearchTerm(chat.title, query)
                            : chat.title}
                        </div>
                        {chat.snippet ? (
                          <div
                            className="mt-0.5 line-clamp-2 text-xs leading-snug text-zinc-500 dark:text-zinc-400 [&_mark]:rounded-[3px] [&_mark]:bg-primary/15 [&_mark]:px-0.5 [&_mark]:font-semibold [&_mark]:text-foreground"
                            dangerouslySetInnerHTML={{ __html: sanitizeSnippetHtml(chat.snippet) }}
                          />
                        ) : null}
                      </div>
                      <span className="shrink-0 text-xs text-zinc-400 dark:text-zinc-500">
                        {formatRelativeChip(chat.updatedAt)}
                      </span>
                      <CornerDownLeft
                        className={cn(
                          "h-3.5 w-3.5 shrink-0 text-zinc-400 transition-opacity dark:text-zinc-500",
                          isActive ? "opacity-100" : "opacity-0",
                        )}
                      />
                    </button>
                  )
                })}

                {isLoadingMore && !searchQuery && (
                  <div className="flex items-center justify-center gap-2 py-3 text-sm text-zinc-500 dark:text-zinc-400">
                    <ThinkingIndicator size="sm" />
                    <span>Cargando más chats…</span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center justify-between border-t border-border px-4 py-2 text-[11px] text-muted-foreground">
          <span className="tabular-nums">
            {resultCount > 0
              ? resultCount === 1
                ? "1 resultado"
                : `${resultCount} resultados`
              : ""}
          </span>
          <div className="hidden items-center gap-3 sm:flex">
            <span className="inline-flex items-center gap-1">
              <kbd className="inline-flex h-4 w-4 items-center justify-center rounded border border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-800/40">
                <ArrowUp className="h-2.5 w-2.5" />
              </kbd>
              <kbd className="inline-flex h-4 w-4 items-center justify-center rounded border border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-800/40">
                <ArrowDown className="h-2.5 w-2.5" />
              </kbd>
              navegar
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="inline-flex h-4 items-center justify-center rounded border border-zinc-200 bg-zinc-50 px-1 dark:border-zinc-800 dark:bg-zinc-800/40">
                <CornerDownLeft className="h-2.5 w-2.5" />
              </kbd>
              abrir
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="inline-flex h-4 items-center justify-center rounded border border-zinc-200 bg-zinc-50 px-1 font-mono text-[9px] dark:border-zinc-800 dark:bg-zinc-800/40">
                esc
              </kbd>
              cerrar
            </span>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
