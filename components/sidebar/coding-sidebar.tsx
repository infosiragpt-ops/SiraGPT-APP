"use client"

import * as React from "react"
import Link from "next/link"
import {
  ChevronDown,
  Code2,
  FolderKanban,
  Images,
  LayoutGrid,
  MessageCircle,
  Plug,
  Plus,
  Search,
} from "lucide-react"

import { cn } from "@/lib/utils"
import { SidebarMoreMedia } from "@/components/sidebar/sidebar-more-media"
import { requestWorkspaceMode } from "@/lib/chat/workspace-mode-sync"
import type { MediaLaunchMode } from "@/lib/chat/media-mode-launch"

export interface CodingSidebarProject {
  id: string
  name: string
  chatId?: string | null
  updatedAt?: string | null
}

export interface CodingSidebarChat {
  id: string
  title?: string | null
  updatedAt?: string | null
  createdAt?: string | null
  isPinned?: boolean
}

export interface CodingSidebarProps {
  sidebarState: "open" | "closed"
  isMobile: boolean
  activePathname: string
  currentChatId: string | null
  chats: CodingSidebarChat[]
  cloudCodingProjects: CodingSidebarProject[]
  chatFolders: Record<string, string>
  namedChatFolders: string[]
  isChatPinned: (chat: CodingSidebarChat) => boolean
  isChatRunning?: (chatId: string) => boolean
  onNewSession: () => void
  onOpenSearch: () => void
  onSelectChat: (chatId: string) => void
  onNavigate: (href: string, label?: string) => void
  onPrefetch: (href: string) => void
  onMarkIntent: (href: string, label?: string) => void
  onCloseMobile: () => void
  onSelectMedia: (mode: MediaLaunchMode) => void
}

const COMPACT_ROW =
  "group/coding-nav flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] font-normal text-foreground/80 transition-colors hover:bg-foreground/[0.05] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 dark:hover:bg-white/[0.07]"

const COMPACT_ROW_ACTIVE =
  "bg-foreground/[0.07] font-medium text-foreground dark:bg-white/[0.1]"

const COMPACT_ICON = "h-4 w-4 shrink-0 text-muted-foreground group-hover/coding-nav:text-foreground/85 stroke-[1.75]"

function formatTitle(title: unknown): string {
  const clean = typeof title === "string" ? title.trim() : ""
  return clean || "Sesión sin título"
}

export function CodingSidebarHeaderToggle() {
  return (
    <div
      className="inline-flex items-center rounded-lg bg-foreground/[0.06] p-0.5 dark:bg-white/[0.08]"
      role="group"
      aria-label="Cambiar modo del espacio"
      data-testid="coding-sidebar-mode-toggle"
    >
      <button
        type="button"
        data-testid="sidebar-mode-chat"
        aria-label="Chat agéntico"
        title="Chat agéntico"
        aria-pressed={false}
        onClick={() => requestWorkspaceMode("chat")}
        className="flex h-6 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground"
      >
        <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        data-testid="sidebar-mode-coding"
        aria-label="Coding"
        title="Coding"
        aria-pressed={true}
        onClick={() => requestWorkspaceMode("coding")}
        className="flex h-6 w-7 items-center justify-center rounded-md bg-background text-foreground shadow-sm"
      >
        <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  )
}

export function CodingSidebar({
  sidebarState,
  isMobile,
  activePathname,
  currentChatId,
  chats,
  cloudCodingProjects,
  chatFolders,
  namedChatFolders,
  isChatPinned,
  isChatRunning,
  onNewSession,
  onOpenSearch,
  onSelectChat,
  onNavigate,
  onPrefetch,
  onMarkIntent,
  onCloseMobile,
  onSelectMedia,
}: CodingSidebarProps) {
  const [pinnedOpen, setPinnedOpen] = React.useState(true)
  const [collapsedGroups, setCollapsedGroups] = React.useState<Record<string, boolean>>({})

  const toggleGroup = React.useCallback((key: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }))
  }, [])

  const pinnedChats = React.useMemo(
    () => chats.filter((chat) => isChatPinned(chat)).slice(0, 8),
    [chats, isChatPinned],
  )

  const projectChatIds = React.useMemo(() => {
    const ids = new Set<string>()
    for (const p of cloudCodingProjects) {
      if (p.chatId) ids.add(p.chatId)
    }
    return ids
  }, [cloudCodingProjects])

  const folderGroups = React.useMemo(() => {
    const byFolder = new Map<string, CodingSidebarChat[]>()
    for (const name of namedChatFolders) {
      if (name && !byFolder.has(name)) byFolder.set(name, [])
    }
    for (const chat of chats) {
      const folder = chatFolders[chat.id]
      if (!folder) continue
      const existing = byFolder.get(folder) || []
      existing.push(chat)
      byFolder.set(folder, existing)
    }
    return Array.from(byFolder.entries())
      .filter(([, list]) => list.length > 0)
      .slice(0, 8)
  }, [chats, chatFolders, namedChatFolders])

  const ungroupedChats = React.useMemo(() => {
    const pinnedSet = new Set(pinnedChats.map((c) => c.id))
    return chats
      .filter((chat) => !pinnedSet.has(chat.id) && !chatFolders[chat.id] && !projectChatIds.has(chat.id))
      .slice(0, 18)
  }, [chats, pinnedChats, chatFolders, projectChatIds])

  const isOnProjects = activePathname.startsWith("/projects")
  const isOnLibrary = activePathname.startsWith("/library")
  const isOnApps = activePathname === "/conexiones" || activePathname.startsWith("/conexiones/")
  const isOnGpts = activePathname.startsWith("/gpts")
  const isFreshSession = !currentChatId

  if (sidebarState === "closed") {
    return (
      <div className="flex flex-col items-center gap-1.5 px-1.5 py-2" data-testid="coding-sidebar-collapsed">
        <button
          type="button"
          onClick={onNewSession}
          aria-label="Nueva sesión"
          title="Nueva sesión"
          className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
        >
          <Plus className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={onOpenSearch}
          aria-label="Buscar"
          title="Buscar ⌘K"
          className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
        >
          <Search className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => requestWorkspaceMode("chat")}
          aria-label="Cambiar a Chat agéntico"
          title="Chat agéntico"
          className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
        >
          <MessageCircle className="h-4 w-4" />
        </button>
      </div>
    )
  }

  return (
    <div className="coding-sidebar flex min-h-0 flex-1 flex-col" data-testid="coding-sidebar">
      {/* Primary actions — quiet, desktop-first coding ergonomics */}
      <nav aria-label="Navegación de Coding" className="flex flex-col gap-0.5 px-2 pb-2 pt-1">
        <button
          type="button"
          onClick={onNewSession}
          data-testid="coding-sidebar-new-session"
          data-sidebar-new-agent="true"
          className={cn(COMPACT_ROW, isFreshSession && COMPACT_ROW_ACTIVE)}
        >
          <Plus className={cn(COMPACT_ICON, isFreshSession && "text-foreground")} />
          <span className="truncate">Crear</span>
        </button>

        <button
          type="button"
          onClick={onOpenSearch}
          data-testid="workspace-search-chats"
          aria-keyshortcuts="Control+k Meta+k"
          className={COMPACT_ROW}
        >
          <Search className={COMPACT_ICON} />
          <span className="truncate">Buscar</span>
          <kbd aria-hidden="true" className="ml-auto text-[11px] text-muted-foreground/70">⌘K</kbd>
        </button>

        <Link
          href="/projects"
          prefetch={false}
          scroll={false}
          onPointerDown={() => onMarkIntent("/projects", "Proyectos")}
          onPointerEnter={() => onPrefetch("/projects")}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
            event.preventDefault()
            onNavigate("/projects", "Proyectos")
            onCloseMobile()
          }}
          className={cn(COMPACT_ROW, isOnProjects && COMPACT_ROW_ACTIVE)}
        >
          <FolderKanban className={COMPACT_ICON} />
          <span className="truncate">Proyectos</span>
        </Link>

        <Link
          href="/library"
          prefetch={false}
          scroll={false}
          onPointerDown={() => onMarkIntent("/library", "Tu biblioteca")}
          onPointerEnter={() => onPrefetch("/library")}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
            event.preventDefault()
            onNavigate("/library", "Tu biblioteca")
            onCloseMobile()
          }}
          className={cn(COMPACT_ROW, isOnLibrary && COMPACT_ROW_ACTIVE)}
        >
          <Images className={COMPACT_ICON} />
          <span className="truncate">Tu biblioteca</span>
        </Link>

        <Link
          href="/gpts"
          prefetch={false}
          scroll={false}
          onPointerDown={() => onMarkIntent("/gpts", "GPTs")}
          onPointerEnter={() => onPrefetch("/gpts")}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
            event.preventDefault()
            onNavigate("/gpts", "GPTs")
            onCloseMobile()
          }}
          className={cn(COMPACT_ROW, isOnGpts && COMPACT_ROW_ACTIVE)}
        >
          <LayoutGrid className={COMPACT_ICON} />
          <span className="truncate">GPTs</span>
        </Link>

        <Link
          href="/conexiones"
          prefetch={false}
          scroll={false}
          onPointerDown={() => onMarkIntent("/conexiones", "Apps")}
          onPointerEnter={() => onPrefetch("/conexiones")}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
            event.preventDefault()
            onNavigate("/conexiones", "Apps")
            onCloseMobile()
          }}
          className={cn(COMPACT_ROW, isOnApps && COMPACT_ROW_ACTIVE)}
        >
          <Plug className={COMPACT_ICON} />
          <span className="truncate">Apps</span>
        </Link>

        <SidebarMoreMedia
          rowClassName={COMPACT_ROW}
          activeRowClassName={COMPACT_ROW_ACTIVE}
          iconClassName={COMPACT_ICON}
          sidebarState={sidebarState}
          isMobile={isMobile}
          onSelect={onSelectMedia}
        />
      </nav>

      {/* Scrollable workspace & session list */}
      <div className="custom-scrollbar flex-1 space-y-3 overflow-y-auto px-2 pb-3 pt-1">
        {/* Fijados: pinned coding projects & pinned sessions */}
        {(cloudCodingProjects.length > 0 || pinnedChats.length > 0) && (
          <section aria-label="Fijados">
            <button
              type="button"
              onClick={() => setPinnedOpen((v) => !v)}
              aria-expanded={pinnedOpen}
              className="flex h-6 w-full items-center gap-1 px-2 text-[11.5px] font-medium text-muted-foreground/80 transition-colors hover:text-foreground"
            >
              <span>Fijados</span>
              <ChevronDown
                className={cn("h-3 w-3 transition-transform duration-150", !pinnedOpen && "-rotate-90")}
                aria-hidden="true"
              />
            </button>
            {pinnedOpen && (
              <div className="mt-0.5 space-y-0.5">
                {cloudCodingProjects.slice(0, 6).map((project) => {
                  const active = Boolean(project.chatId && currentChatId === project.chatId)
                  const running = Boolean(project.chatId && isChatRunning?.(project.chatId))
                  return (
                    <button
                      key={`coding-pin-project:${project.id}`}
                      type="button"
                      data-sidebar-cloud-project={project.id}
                      onClick={() => {
                        if (project.chatId) {
                          onSelectChat(project.chatId)
                          onCloseMobile()
                        }
                      }}
                      className={cn(
                        "flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] text-foreground/85 transition-colors hover:bg-foreground/[0.05]",
                        active && "bg-foreground/[0.07] font-medium text-foreground",
                      )}
                      title={project.name}
                    >
                      <Code2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate">{project.name}</span>
                      <span
                        className={cn(
                          "h-1.5 w-1.5 shrink-0 rounded-full",
                          running ? "bg-sky-500 animate-pulse" : "bg-muted-foreground/35",
                        )}
                        aria-hidden="true"
                      />
                    </button>
                  )
                })}
                {pinnedChats.map((chat) => {
                  const active = currentChatId === chat.id
                  const running = Boolean(isChatRunning?.(chat.id))
                  return (
                    <button
                      key={`coding-pin-chat:${chat.id}`}
                      type="button"
                      data-chat-row-id={chat.id}
                      onClick={() => {
                        onSelectChat(chat.id)
                        onCloseMobile()
                      }}
                      className={cn(
                        "flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] text-foreground/85 transition-colors hover:bg-foreground/[0.05]",
                        active && "bg-foreground/[0.07] font-medium text-foreground",
                      )}
                      title={formatTitle(chat.title)}
                    >
                      <Code2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate">{formatTitle(chat.title)}</span>
                      <span
                        className={cn(
                          "h-1.5 w-1.5 shrink-0 rounded-full",
                          running ? "bg-sky-500 animate-pulse" : "bg-amber-500/75",
                        )}
                        aria-hidden="true"
                      />
                    </button>
                  )
                })}
              </div>
            )}
          </section>
        )}

        {/* Sessions grouped by user folders / repos */}
        {folderGroups.map(([folderName, items]) => {
          const isCollapsed = Boolean(collapsedGroups[`folder:${folderName}`])
          return (
            <section key={`coding-folder:${folderName}`} aria-label={folderName}>
              <button
                type="button"
                onClick={() => toggleGroup(`folder:${folderName}`)}
                aria-expanded={!isCollapsed}
                className="flex h-6 w-full items-center gap-1 px-2 text-[11.5px] font-medium text-muted-foreground/80 transition-colors hover:text-foreground"
              >
                <span className="truncate">{folderName}</span>
                <ChevronDown
                  className={cn("h-3 w-3 shrink-0 transition-transform duration-150", isCollapsed && "-rotate-90")}
                  aria-hidden="true"
                />
              </button>
              {!isCollapsed && (
                <div className="mt-0.5 space-y-0.5">
                  {items.map((chat) => {
                    const active = currentChatId === chat.id
                    const running = Boolean(isChatRunning?.(chat.id))
                    return (
                      <button
                        key={chat.id}
                        type="button"
                        data-chat-row-id={chat.id}
                        onClick={() => {
                          onSelectChat(chat.id)
                          onCloseMobile()
                        }}
                        className={cn(
                          "flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] text-foreground/85 transition-colors hover:bg-foreground/[0.05]",
                          active && "bg-foreground/[0.07] font-medium text-foreground",
                        )}
                        title={formatTitle(chat.title)}
                      >
                        <span className="min-w-0 flex-1 truncate">{formatTitle(chat.title)}</span>
                        {running && (
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-sky-500 animate-pulse" aria-hidden="true" />
                        )}
                      </button>
                    )
                  })}
                </div>
              )}
            </section>
          )
        })}

        {/* Recent sessions */}
        {ungroupedChats.length > 0 && (
          <section aria-label="Sesiones recientes">
            <button
              type="button"
              onClick={() => toggleGroup("recent")}
              aria-expanded={!collapsedGroups.recent}
              className="flex h-6 w-full items-center gap-1 px-2 text-[11.5px] font-medium text-muted-foreground/80 transition-colors hover:text-foreground"
            >
              <span>Sesiones recientes</span>
              <ChevronDown
                className={cn("h-3 w-3 shrink-0 transition-transform duration-150", collapsedGroups.recent && "-rotate-90")}
                aria-hidden="true"
              />
            </button>
            {!collapsedGroups.recent && (
              <div className="mt-0.5 space-y-0.5">
                {ungroupedChats.map((chat) => {
                  const active = currentChatId === chat.id
                  const running = Boolean(isChatRunning?.(chat.id))
                  return (
                    <button
                      key={chat.id}
                      type="button"
                      data-chat-row-id={chat.id}
                      onClick={() => {
                        onSelectChat(chat.id)
                        onCloseMobile()
                      }}
                      className={cn(
                        "flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] text-foreground/85 transition-colors hover:bg-foreground/[0.05]",
                        active && "bg-foreground/[0.07] font-medium text-foreground",
                      )}
                      title={formatTitle(chat.title)}
                    >
                      <span className="min-w-0 flex-1 truncate">{formatTitle(chat.title)}</span>
                      {running && (
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-sky-500 animate-pulse" aria-hidden="true" />
                      )}
                    </button>
                  )
                })}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  )
}
