"use client"
import * as React from "react"
import dynamic from "next/dynamic"
import { useTranslations } from "next-intl"
import { useBackgroundStreams } from "@/lib/background-streams-context"
import {
  MessageCircle,
  MessageSquare,
  Plus,
  Settings,
  User,
  LogOut,
  Crown,
  CreditCard,
  History,
  Sparkles,
  ImageIcon,
  Mic,
  Video,
  Trash2,
  MoreHorizontal,
  ChevronDown,
  ChevronRight,
  Search,
  SlidersHorizontal,
  ListChecks,
  Library,
  Images,
  LayoutGrid,
  Pin,
  Folder,
  Send,
  Download,
  Archive,
  EyeOff,
  CalendarDays,
  FolderKanban,
  Plug,
  Shield,
  Edit2,
  Check,
  X,
  Hand,
} from "lucide-react"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar"
import { Button } from "@/components/ui/button"
import { SidebarOvalIcon } from "@/components/icons/sidebar-oval-icon"
import { SiraMark } from "@/components/brand"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { planDisplayName, isPaidPlanCode } from "@/lib/plans-catalog"
import { Badge } from "@/components/ui/badge"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useAuth } from "@/lib/auth-context-integrated"
import { useChatList, useModelsAndFiles } from "@/lib/chat-context-integrated"
import {
  PINNED_CHATS_CHANGED_EVENT,
  readPinnedChatIds,
  removePinnedChatId,
  setChatPinned,
  type PinnedChatsChangedDetail,
} from "@/lib/chat/pinned-chats"
import { useRouter, usePathname } from "next/navigation"
import { isAgentsHomePath, agentsHomeHref, conversationIdFromLocation, markAgentsNewChatHistoryState, syncAgentsConversationUrl } from "@/lib/agents-home-path"
import { cn, downloadBlob } from "@/lib/utils"
import Link from "next/link"
import UpgradeModal from "./UpgradeModal"
import { ChatSearchDialog, useChatSearchOpen } from "./ChatSearchDialog"
import { ChatHistoryRetry } from "./chat/chat-history-retry"
import type { SectionKey } from "@/components/settings/settings-panel"
import { OPEN_SETTINGS_EVENT, type OpenSettingsDetail } from "@/lib/chat/open-settings"
import { SKILL_NEW_CHAT_EVENT } from "@/lib/chat/skills-events"
import { CHAT_ACTION_EVENT, NAVIGATE_EVENT, type ChatActionDetail } from "@/lib/chat/chat-actions"
import { useCloudCodingProjects } from "@/hooks/use-chat-coding-workspace"
import { SidebarMoreMedia } from "./sidebar/sidebar-more-media"
import { CodingSidebar, CodingSidebarHeaderToggle } from "./sidebar/coding-sidebar"
import { requestWorkspaceMode, useSyncedWorkspaceMode } from "@/lib/chat/workspace-mode-sync"
import { announceMediaModeLaunch, storeMediaModeLaunch } from "@/lib/chat/media-mode-launch"
import type { MediaMode } from "@/lib/chat/media-mode-chips"
import { registerAgentCompanySlot } from "@/lib/agent-company-slot"
import {
  normalizeNavigationHref,
  useNavigationTransition,
} from "@/components/navigation-transition-context"
import { apiClient } from "@/lib/api"
import { authenticatedFetch } from "@/lib/authenticated-fetch"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "sonner"
import { ThinkingIndicator } from "@/components/ui/thinking-indicator"
import {
  lastAssistantMessage,
  lastMessageRole,
  resolveChatWorkStatus,
} from "@/lib/chat-work-status"
import { normalizeDisplayChatTitle } from "@/lib/chat/smart-chat-title"
import { brandModelLabel } from "@/lib/chat/brand-label"
import { CreditsBadge } from "@/components/CreditsBadge"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  RECENT_CHAT_ACTIVITY_LABELS,
  RECENT_CHAT_GROUP_LABELS,
  RECENT_CHAT_STATUS_LABELS,
  RECENT_CHAT_TYPE_LABELS,
  filterRecentChats,
  groupRecentChatsByDate,
  sortChatsNewestFirst,
  type RecentChatActivityFilter,
  type RecentChatGroupBy,
  type RecentChatStatusFilter,
  type RecentChatTypeFilter,
} from "@/lib/sidebar-recent-chats-filters"
import {
  CHAT_FOLDER_NAMES_STORAGE_KEY,
  CHAT_FOLDERS_STORAGE_KEY,
  SUGGESTED_CHAT_FOLDERS,
  chatsAvailableToSendToFolder,
  countChatsInFolder,
  decodeChatFolderDragId,
  deleteChatFolder,
  encodeChatFolderDragId,
  filterChatsByFolder,
  isSameChatFolder,
  listChatFolderNames,
  normalizeChatFolderName,
  parseChatFolderAssignments,
  parseChatFolderNameList,
  renameChatFolder,
} from "@/lib/sidebar-chat-folders"

// The settings modal (~1.6k lines plus its cards) only opens from the user
// menu / ⌘, — keep it out of the render-blocking root chunk.
const loadSettingsDialog = () => import("@/components/settings/settings-dialog")
const ChatWorkSummary = dynamic(() => import("@/components/chat/chat-work-summary"), { ssr: false })
const SettingsDialog = dynamic(() => loadSettingsDialog().then((m) => m.SettingsDialog), { ssr: false })
// The chat sidebar never mounts the optional Coding folder picker.
const SidebarFoldersDropdown = dynamic(
  () => import("./sidebar/sidebar-folders-dropdown").then(m => m.SidebarFoldersDropdown),
  { ssr: false },
)

// Shared liquid-glass styles for the user menu dropdown. Keeping them
// as module constants avoids allocating a new string on every render
// and lets both normal and destructive variants compose via cn().
const LG_ITEM = cn(
  "relative isolate cursor-pointer rounded-xl px-2.5 py-2 text-sm font-medium",
  "text-foreground/85 transition-all duration-200",
  "focus:bg-muted/80 focus:text-foreground focus:backdrop-blur-md",
  "data-[highlighted]:bg-muted/80 data-[highlighted]:text-foreground",
)
const LG_SEP = "my-1 bg-border/60"

const CHAT_ACTION_MENU = cn(
  "relative isolate w-[214px] overflow-y-auto overflow-x-hidden overscroll-contain rounded-[18px] p-1.5",
  "border border-white/65 bg-white/[0.72] text-zinc-800",
  "shadow-[inset_0_1px_0_rgba(255,255,255,0.86),0_18px_50px_rgba(23,23,23,0.16)]",
  "backdrop-blur-2xl backdrop-saturate-150 supports-[backdrop-filter]:bg-white/[0.58]",
  "dark:border-white/10 dark:bg-zinc-950/70 dark:text-zinc-100",
  "dark:shadow-[0_20px_54px_rgba(0,0,0,0.42),inset_0_1px_0_rgba(255,255,255,0.08)]",
  // Solid where the user asked the system for less transparency.
  "[@media(prefers-reduced-transparency:reduce)]:bg-popover [@media(prefers-reduced-transparency:reduce)]:backdrop-blur-none",
)
const CHAT_ACTION_ITEM = cn(
  "h-8 cursor-pointer rounded-[10px] px-2 text-[13px] font-medium leading-none",
  "text-zinc-700 transition-all duration-150",
  "focus:bg-white/[0.72] focus:text-zinc-950 focus:shadow-[inset_0_1px_0_rgba(255,255,255,0.76),0_8px_18px_rgba(23,23,23,0.08)]",
  "data-[highlighted]:bg-white/[0.72] data-[highlighted]:text-zinc-950",
  "dark:text-zinc-300 dark:focus:bg-white/[0.12] dark:focus:text-white dark:data-[highlighted]:bg-white/[0.12] dark:data-[highlighted]:text-white",
)
const CHAT_ACTION_ICON = "mr-2 h-3.5 w-3.5 shrink-0 stroke-[1.9]"
const CHAT_ACTION_SEP = "mx-1 my-1 bg-zinc-950/[0.08] dark:bg-white/10"
const CHAT_ACTION_SUBMENU = cn(
  "w-[196px] rounded-[16px] border border-white/65 bg-white/[0.72] p-1.5",
  "shadow-[inset_0_1px_0_rgba(255,255,255,0.84),0_16px_42px_rgba(23,23,23,0.14)]",
  "backdrop-blur-2xl backdrop-saturate-150 supports-[backdrop-filter]:bg-white/[0.58]",
  "dark:border-white/10 dark:bg-zinc-950/[0.72] dark:shadow-[0_18px_46px_rgba(0,0,0,0.38),inset_0_1px_0_rgba(255,255,255,0.08)]",
  "[@media(prefers-reduced-transparency:reduce)]:bg-popover [@media(prefers-reduced-transparency:reduce)]:backdrop-blur-none",
)

const LEADING_CHAT_EMOJI_RE =
  /^((?:[\u2600-\u27BF]|[\uD83C-\uDBFF][\uDC00-\uDFFF])(?:\uFE0F|\uFE0E)?)\s*/

const CHAT_EMOJI_RULES: Array<[RegExp, string]> = [
  [/\b(tesis|metodolog|investig|art[ií]culo|apa|cita|fuente|acad[eé]mic|marco te[oó]rico)\b/i, "⚖️"],
  [/\b(estrateg|metacog|gesti[oó]n|formativa|educaci[oó]n|docente|clase|aprendizaje)\b/i, "📚"],
  [/\b(hola|saludo|greeting|bienvenida|hello)\b/i, "👋"],
  [/\b(codex|c[oó]digo|api|deploy|producci[oó]n|software|bug|error|admin|panel)\b/i, "💻"],
  [/\b(imagen|foto|dise[ñn]o|logo|visual|mockup|ui|ux)\b/i, "🎨"],
  [/\b(video|audio|voz|m[uú]sica|transcripci[oó]n|transcribir)\b/i, "🎬"],
  [/\b(pago|factura|cr[eé]dito|billing|stripe|mercado ?pago)\b/i, "💳"],
  [/\b(calendario|agenda|reuni[oó]n|evento|fecha)\b/i, "🗓️"],
  [/\b(pdf|documento|docx|excel|archivo|informe|reporte)\b/i, "📄"],
  [/\b(web|internet|buscar|b[uú]squeda|noticias|fuente)\b/i, "🔎"],
]

const CHAT_EMOJI_FALLBACKS = ["💬", "✨", "🧠", "📌", "📝", "🔹"]

const normalizeSidebarChatTitle = (value: unknown) => {
  return normalizeDisplayChatTitle(value, "Nuevo chat")
}

const inferSidebarChatEmoji = (title: string) => {
  for (const [pattern, emoji] of CHAT_EMOJI_RULES) {
    if (pattern.test(title)) return emoji
  }

  const seed = Array.from(title).reduce((acc, char) => acc + char.charCodeAt(0), 0)
  return CHAT_EMOJI_FALLBACKS[seed % CHAT_EMOJI_FALLBACKS.length]
}

const getSidebarChatTitleParts = (value: unknown) => {
  const title = normalizeSidebarChatTitle(value)
  const leadingEmoji = title.match(LEADING_CHAT_EMOJI_RE)

  if (leadingEmoji?.[1]) {
    const cleanTitle = title.slice(leadingEmoji[0].length).trim()
    return {
      emoji: leadingEmoji[1],
      title: cleanTitle || title,
    }
  }

  return {
    emoji: inferSidebarChatEmoji(title),
    title,
  }
}

/** Neutral nav chrome with fast visual feedback and no decorative color. */
const NAV_ROW =
  "group/nav sidebar-nav-row flex h-9 w-full items-center justify-start gap-3 rounded-lg px-2.5 text-left text-[13px] font-normal leading-none text-muted-foreground transition-[background-color,color,transform] duration-150 hover:bg-foreground/[0.045] hover:text-foreground active:scale-[0.992] dark:hover:bg-white/[0.07]"
const NAV_ROW_ACTIVE =
  "bg-foreground/[0.055] text-foreground ring-1 ring-border/45 dark:bg-white/[0.08] dark:ring-white/10"
const NAV_ICON = "sidebar-nav-icon h-5 w-5 shrink-0 stroke-[1.85]"
// The header's collapse toggle: a real 32px hit target (Notion/Linear size)
// with a 20px glyph, flush with the rail's right edge.
const HEADER_TOGGLE_BTN =
  "-mr-0.5 h-8 w-8 shrink-0 rounded-lg text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground active:bg-muted focus-visible:ring-1 focus-visible:ring-ring"
const SIDEBAR_TIP =
  "rounded-lg border-0 bg-zinc-950 px-2.5 py-1.5 text-[12px] font-medium text-white shadow-[0_8px_20px_rgba(0,0,0,0.28)] dark:bg-zinc-100 dark:text-zinc-950"
const RECENT_TOOLBAR_ICON =
  "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
const CHAT_ROW_SLOT =
  "flex h-8 w-8 shrink-0 items-center justify-center p-0"
const FOLDER_ADD_ICON = cn(
  CHAT_ROW_SLOT,
  "rounded-md text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground",
)
const FILTER_POPOVER =
  "w-[220px] rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-[0_12px_40px_rgba(23,23,23,0.14)] dark:shadow-[0_12px_40px_rgba(0,0,0,0.5)]"
const FILTER_ROW =
  "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] font-medium text-foreground transition-colors hover:bg-muted"
const FILTER_OPTION =
  "flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-[13px] text-foreground transition-colors hover:bg-muted"

function SidebarChromeTooltip({
  label,
  children,
  side = "bottom",
  hidden,
}: {
  label: string
  children: React.ReactNode
  side?: "top" | "bottom" | "left" | "right"
  hidden?: boolean
}) {
  return (
    <Tooltip delayDuration={250}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={side} className={cn(SIDEBAR_TIP, hidden && "hidden")}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

type SidebarNavItemProps = {
  href: string
  label: React.ReactNode
  tooltip: React.ReactNode
  icon: React.ComponentType<{ className?: string }>
  iconClassName?: string
  active: boolean
  pending: boolean
  sidebarState: "open" | "closed"
  navigationLabel?: string
  markNavigationIntent: (href: string, label?: string) => void
  prefetchOnHover: (href: string) => void
  navigate: (href: string, label?: string) => void
  onNavigate?: () => void
}

function SidebarNavItem({
  href,
  label,
  tooltip,
  icon: Icon,
  iconClassName,
  active,
  pending,
  sidebarState,
  navigationLabel,
  markNavigationIntent,
  prefetchOnHover,
  navigate,
  onNavigate,
}: SidebarNavItemProps) {
  const intentLabel = navigationLabel ?? (typeof label === "string" ? label : undefined)
  const markIntent = React.useCallback(() => {
    markNavigationIntent(href, intentLabel)
  }, [href, intentLabel, markNavigationIntent])

  return (
    <Tooltip delayDuration={300}>
      <TooltipTrigger asChild>
        <SidebarMenuButton
          asChild
          isActive={active}
          className={cn(NAV_ROW, active && NAV_ROW_ACTIVE, pending && "opacity-60")}
          variant="default"
        >
          <Link
            href={href}
            prefetch={false}
            scroll={false}
            aria-current={active ? "page" : undefined}
            className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:ring-offset-0 dark:focus-visible:ring-sidebar-ring"
            onPointerDown={(event) => {
              // Only a plain primary press navigates in this tab; modified,
              // middle or right presses open a new tab / context menu.
              if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
              markIntent()
            }}
            onPointerEnter={() => prefetchOnHover(href)}
            onFocus={() => prefetchOnHover(href)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault()
                markIntent()
                navigate(href, intentLabel)
                onNavigate?.()
              }
            }}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
              event.preventDefault()
              markIntent()
              navigate(href, intentLabel)
              onNavigate?.()
            }}
          >
            <Icon className={cn(NAV_ICON, active ? "text-foreground" : "text-muted-foreground", iconClassName)} />
            <span className="group-data-[state=closed]:hidden truncate">{label}</span>
          </Link>
        </SidebarMenuButton>
      </TooltipTrigger>
      <TooltipContent side="right" className={sidebarState === "open" ? "hidden" : ""}>
        <p>{tooltip}</p>
      </TooltipContent>
    </Tooltip>
  )
}

// Generation Types with enhanced functionality
const generationTypes = [
  {
    name: "Text Chat",
    icon: MessageSquare,
    description: "Chat with AI models",
    available: true,
  },
  {
    name: "Image Generation",
    icon: ImageIcon,
    description: "Generate images with DALL-E",
    available: false,
    badge: "Soon",
  },
  {
    name: "Audio Generation",
    icon: Mic,
    description: "Generate speech and music",
    available: false,
    badge: "Soon",
  },
  {
    name: "Video Generation",
    icon: Video,
    description: "Create videos with AI",
    available: false,
    badge: "Soon",
  },
]

function AgentCompanyAppsSlot() {
  const slotRef = React.useRef<HTMLDivElement | null>(null)

  React.useLayoutEffect(() => {
    registerAgentCompanySlot(slotRef.current)
    return () => registerAgentCompanySlot(null)
  }, [])

  return (
    <div
      ref={slotRef}
      id="siragpt-agent-company-slot"
      data-sidebar="agent-company-slot"
      className="relative -mx-2 flex min-h-0 flex-1 flex-col overflow-hidden"
      aria-label="Empresa de agentes"
    />
  )
}

export function AppSidebar() {
  const t = useTranslations("sidebar")
  const common = useTranslations("common")
  const bgStreams = useBackgroundStreams()
  const { user, logout } = useAuth()
  const cloudCodingProjects = useCloudCodingProjects(user?.id)
  // Sidebar lee únicamente del ChatList context — durante un stream
  // sólo cambia `currentChat` (que vive en CurrentChatContext) y la
  // sidebar no se re-renderiza. Para el id/título del chat activo
  // usamos los campos sintéticos `currentChatId` / `currentChatTitle`;
  // para el resto (export, rename) usamos `getCurrentChatSnapshot`
  // que NO suscribe a actualizaciones. (Task #57.)
  const {
    chats,
    currentChatId,
    createNewChat,
    setCurrentChat,
    selectChat,
    deleteChat,
    loadMoreChats,
    hasMoreChats,
    isLoadingMore,
    pagination,
    isLoadingChats,
    retryChatList,
    getCurrentChatSnapshot,
    renameChat,
  } = useChatList()
  const { selectedModel, setSelectedModel } = useModelsAndFiles()
  const router = useRouter()
  // NB: pathname is declared here (not further down like the original)
  // because the navigation helpers below depend on it. The later
  // `const pathname = usePathname()` line is intentionally removed as
  // part of the same change.
  const pathname = usePathname()

  // Keep the return to chat warm. Other destinations wait for pointer,
  // keyboard focus or navigation so they don't compete with the first turn.
  React.useEffect(() => {
    try { router.prefetch('/agentes') } catch { /* optional */ }
  }, [router])

  const [selectedType, setSelectedType] = React.useState("Text Chat")
  const { state, toggleSidebar, isMobile, setOpenMobile } = useSidebar()
  const [, startNavTransition] = React.useTransition()
  const {
    pendingHref,
    markNavigationIntent: markSharedNavigationIntent,
    clearNavigationIntent,
  } = useNavigationTransition()
  const [newChatPending, setNewChatPending] = React.useState(false)
  const normalizedPathname = normalizeNavigationHref(pathname)
  const activePathname = pendingHref ?? normalizedPathname
  const isPendingRoute = React.useCallback(
    (href: string) => pendingHref === normalizeNavigationHref(href),
    [pendingHref],
  )
  const navigate = React.useCallback((href: string, label?: string) => {
    // Mobile should close the sheet immediately after a tap. Desktop
    // stays open so the active item can change in-frame; collapsing it
    // here makes navigation feel slower and removes the feedback target.
    if (isMobile) setOpenMobile(false)

    // If we're already on the route, don't push again. Keeping the
    // current frame avoids a redundant RSC fetch.
    const targetHref = normalizeNavigationHref(href)
    if (normalizedPathname === targetHref || normalizedPathname.startsWith(`${targetHref}/`)) {
      clearNavigationIntent()
      return
    }
    markSharedNavigationIntent(targetHref, label)
    startNavTransition(() => { router.push(href, { scroll: false }) })
  }, [
    clearNavigationIntent,
    isMobile,
    markSharedNavigationIntent,
    normalizedPathname,
    router,
    setOpenMobile,
  ])
  React.useEffect(() => {
    if (!newChatPending) return
    const id = window.setTimeout(() => setNewChatPending(false), 250)
    return () => window.clearTimeout(id)
  }, [newChatPending])
  const prefetchOnHover = React.useCallback((href: string) => {
    try { router.prefetch(href) } catch { /* ignore */ }
  }, [router])
  const markNavigationIntent = React.useCallback((href: string, label?: string) => {
    const targetHref = normalizeNavigationHref(href)
    if (normalizedPathname === targetHref || normalizedPathname.startsWith(`${targetHref}/`)) return
    markSharedNavigationIntent(targetHref, label)
    try { router.prefetch(targetHref) } catch { /* ignore */ }
  }, [markSharedNavigationIntent, normalizedPathname, router])
  const closeMobileSidebar = React.useCallback(() => {
    if (isMobile) setOpenMobile(false)
  }, [isMobile, setOpenMobile])
  const markNewChatIntent = React.useCallback(() => {
    setNewChatPending(true)
    markSharedNavigationIntent("/agentes", t("newChat"))
  }, [markSharedNavigationIntent, t])
  // Pointer path: a modified/middle/right press opens a new tab or the
  // context menu, so it must not swap this tab for the pending skeleton.
  const markNewChatIntentFromPointer = React.useCallback((event: React.PointerEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    markNewChatIntent()
  }, [markNewChatIntent])
  const [upgradeOpen, setUpgradeOpen] = React.useState(false)
  const [searchOpen, setSearchOpen] = useChatSearchOpen(user?.id)
  const [workOwner, setWorkOwner] = React.useState<string>()
  const workTrigger = React.useRef<HTMLButtonElement>(null)
  const dismissWork = React.useCallback(() => setWorkOwner(undefined), [])
  React.useLayoutEffect(() => {
    if (workOwner && workOwner !== user?.id) dismissWork()
  }, [user?.id, workOwner, dismissWork])
  const [chatTypeFilter, setChatTypeFilter] = React.useState<RecentChatTypeFilter>("all")
  const [chatStatusFilter, setChatStatusFilter] = React.useState<RecentChatStatusFilter>("active")
  const [chatActivityFilter, setChatActivityFilter] = React.useState<RecentChatActivityFilter>("all")
  const [chatGroupBy, setChatGroupBy] = React.useState<RecentChatGroupBy>("date")
  const [filterMenuOpen, setFilterMenuOpen] = React.useState(false)
  const [filterOpenRow, setFilterOpenRow] = React.useState<"type" | "status" | "activity" | "group" | null>(null)
  // Settings now open as a floating Claude-style modal (the /settings
  // route still exists for deep-links / command palette).
  const [settingsOpen, setSettingsOpen] = React.useState(false)
  const [settingsSection, setSettingsSection] = React.useState<SectionKey>("general")
  // Mount the lazily loaded dialog on first open and keep it mounted so
  // the close animation still plays.
  const [settingsEverOpened, setSettingsEverOpened] = React.useState(false)
  const openSettings = React.useCallback((section: SectionKey = "general") => {
    setSettingsSection(section)
    setSettingsEverOpened(true)
    setSettingsOpen(true)
  }, [])

  // ── Global keyboard shortcut: ⌘K / Ctrl+K toggles ChatSearchDialog ──
  // Capture-phase so this wins over the global command-palette listener
  // and never expands an inline toolbar field.
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const isCmdK = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k"
      const isCmdComma = (event.metaKey || event.ctrlKey) && event.key === ","
      if (isCmdComma) {
        event.preventDefault()
        openSettings("general")
        return
      }
      if (!isCmdK) return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      setSearchOpen((current) => !current)
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [openSettings, setSearchOpen])

  React.useEffect(() => {
    const onOpenSettings = (event: Event) => {
      const section = (event as CustomEvent<OpenSettingsDetail>).detail?.section
      openSettings(section === "personalization" || section === "capabilities" || section === "skills" ? section : "general")
    }
    window.addEventListener(OPEN_SETTINGS_EVENT, onOpenSettings)
    return () => window.removeEventListener(OPEN_SETTINGS_EVENT, onOpenSettings)
  }, [openSettings])

  const [editingChatId, setEditingChatId] = React.useState<string | null>(null)
  // #44 — reemplaza window.confirm() por AlertDialog accesible.
  // Guarda {id, title} del chat pendiente; null = diálogo cerrado.
  const [chatPendingDelete, setChatPendingDelete] = React.useState<{ id: string; title: string } | null>(null)
  const [deletingChatId, setDeletingChatId] = React.useState<string | null>(null)
  const [editTitle, setEditTitle] = React.useState("")
  const [optimisticUpdates, setOptimisticUpdates] = React.useState<Record<string, string>>({})
  const [pinnedGpts, setPinnedGpts] = React.useState<Array<{ id: string; name: string; iconUrl?: string | null; modelName?: string | null }>>([])
  const [pinnedChatIds, setPinnedChatIds] = React.useState<string[]>([])
  const [pinnedChatOverrides, setPinnedChatOverrides] = React.useState<Record<string, boolean>>({})
  const [archivedChatIds, setArchivedChatIds] = React.useState<string[]>([])
  const [hiddenChatIds, setHiddenChatIds] = React.useState<string[]>([])
  const [readFailures, setReadFailures] = React.useState<string[]>([])
  const [chatFolders, setChatFolders] = React.useState<Record<string, string>>({})
  const [namedChatFolders, setNamedChatFolders] = React.useState<string[]>([])
  const [folderDialogOpen, setFolderDialogOpen] = React.useState(false)
  const [folderDialogName, setFolderDialogName] = React.useState("")
  const [folderDialogChat, setFolderDialogChat] = React.useState<any | null>(null)
  const [folderDialogRenameFrom, setFolderDialogRenameFrom] = React.useState<string | null>(null)
  const [selectedFolder, setSelectedFolder] = React.useState<string | null>(null)
  const [folderDropTarget, setFolderDropTarget] = React.useState<string | null>(null)
  const [sendChatFolder, setSendChatFolder] = React.useState<string | null>(null)
  const [sendChatQuery, setSendChatQuery] = React.useState("")
  const [scheduledChats, setScheduledChats] = React.useState<Record<string, { at: string; note?: string; title?: string }>>({})
  // Keep the standard sidebar after retiring the Empresas mode switch.
  // Discard the old preference so returning users cannot get stuck in code mode.
  const [sidebarMode] = React.useState<"chat" | "code">("chat")
  React.useEffect(() => {
    try {
      window.localStorage.removeItem("sira:sidebar:mode")
    } catch { /* ignore */ }
  }, [])
  // Lote F · #45 — Codex section collapsible with persistent state.
  // Defaults to expanded on first visit so users discover it; once
  // collapsed the choice is remembered across reloads via localStorage.
  const [codexCollapsed, setCodexCollapsed] = React.useState<boolean>(false)
  // Single collapse toggle for the whole "Recent chats" section. The
  // per-date-group toggles were replaced by this one control so the
  // entire list folds/unfolds together from the section header.
  const [recentChatsCollapsed, setRecentChatsCollapsed] = React.useState<boolean>(false)
  React.useEffect(() => {
    try {
      const raw = window.localStorage.getItem("sira:sidebar:codex-collapsed")
      if (raw === "1") setCodexCollapsed(true)
    } catch { /* ignore */ }
  }, [])
  React.useEffect(() => {
    try {
      const raw = window.localStorage.getItem("sira:sidebar:recent-collapsed")
      if (raw === "1") setRecentChatsCollapsed(true)
    } catch { /* ignore */ }
  }, [])
  const toggleCodexCollapsed = React.useCallback(() => {
    setCodexCollapsed((prev) => {
      const next = !prev
      try { window.localStorage.setItem("sira:sidebar:codex-collapsed", next ? "1" : "0") } catch { /* ignore */ }
      return next
    })
  }, [])
  const toggleRecentChatsCollapsed = React.useCallback(() => {
    setRecentChatsCollapsed((prev) => {
      const next = !prev
      try { window.localStorage.setItem("sira:sidebar:recent-collapsed", next ? "1" : "0") } catch { /* ignore */ }
      return next
    })
  }, [])
  // Carpetas folds the same way as Recent chats: one quiet header toggle.
  const [foldersCollapsed, setFoldersCollapsed] = React.useState<boolean>(false)
  React.useEffect(() => {
    try {
      const raw = window.localStorage.getItem("sira:sidebar:folders-collapsed")
      if (raw === "1") setFoldersCollapsed(true)
    } catch { /* ignore */ }
  }, [])
  const toggleFoldersCollapsed = React.useCallback(() => {
    setFoldersCollapsed((prev) => {
      const next = !prev
      try { window.localStorage.setItem("sira:sidebar:folders-collapsed", next ? "1" : "0") } catch { /* ignore */ }
      return next
    })
  }, [])
  const [scheduleTarget, setScheduleTarget] = React.useState<any | null>(null)
  const [scheduleAt, setScheduleAt] = React.useState("")
  const [scheduleNote, setScheduleNote] = React.useState("")

  // Scroll area ref for infinite scroll
  const scrollAreaRef = React.useRef<HTMLDivElement>(null)
  const editInputRef = React.useRef<HTMLInputElement>(null)
  // Synchronous mirror of editingChatId: the input's onBlur can fire after
  // Enter/Escape/cancel already closed the editor, and must not save twice
  // (or save a cancelled edit).
  const editingChatIdRef = React.useRef<string | null>(null)

  const handleLogout = () => {
    localStorage.setItem("currentChatId", "")
    logout()
    router.push("/")
  }

  React.useEffect(() => {
    const loadPinnedGpts = () => {
      try {
        const items = JSON.parse(localStorage.getItem("sira:pinned-gpt-items") || "[]")
        setPinnedGpts(Array.isArray(items) ? items.filter((item) => item?.id && item?.name).slice(0, 12) : [])
      } catch {
        setPinnedGpts([])
      }
    }
    loadPinnedGpts()
    window.addEventListener("siragpt:pinned-gpts-changed", loadPinnedGpts)
    window.addEventListener("storage", loadPinnedGpts)
    return () => {
      window.removeEventListener("siragpt:pinned-gpts-changed", loadPinnedGpts)
      window.removeEventListener("storage", loadPinnedGpts)
    }
  }, [])

  React.useEffect(() => {
    try {
      const readArray = (key: string) => {
        const value = JSON.parse(localStorage.getItem(key) || "[]")
        return Array.isArray(value) ? value.filter((id) => typeof id === "string") : []
      }
      const readRecord = (key: string) => {
        const value = JSON.parse(localStorage.getItem(key) || "{}")
        return value && typeof value === "object" && !Array.isArray(value) ? value : {}
      }
      setPinnedChatIds(readPinnedChatIds())
      setArchivedChatIds(readArray("sira:archived-chat-ids"))
      setHiddenChatIds(readArray("sira:hidden-chat-ids"))
      setReadFailures(readArray("sira:read-failures"))
      setChatFolders(parseChatFolderAssignments(readRecord(CHAT_FOLDERS_STORAGE_KEY)))
      setNamedChatFolders(parseChatFolderNameList(JSON.parse(localStorage.getItem(CHAT_FOLDER_NAMES_STORAGE_KEY) || "[]")))
      setScheduledChats(readRecord("sira:scheduled-chats"))
    } catch {
      setPinnedChatIds([])
      setArchivedChatIds([])
      setHiddenChatIds([])
      setReadFailures([])
      setChatFolders({})
      setNamedChatFolders([])
      setScheduledChats({})
    }
  }, [])

  // The /agentes header menu pins through the same storage set; stay in sync.
  React.useEffect(() => {
    const sync = (event: Event) => {
      setPinnedChatIds(readPinnedChatIds())
      const detail = (event as CustomEvent<PinnedChatsChangedDetail>).detail
      // Overrides win over the server `isPinned` flag until the list reloads.
      if (detail?.chatId) setPinnedChatOverrides((current) => ({ ...current, [detail.chatId]: detail.pinned }))
    }
    window.addEventListener(PINNED_CHATS_CHANGED_EVENT, sync)
    return () => window.removeEventListener(PINNED_CHATS_CHANGED_EVENT, sync)
  }, [])

  const persistArrayState = React.useCallback((
    key: string,
    setter: React.Dispatch<React.SetStateAction<string[]>>,
    updater: (current: string[]) => string[],
  ) => {
    setter((current) => {
      const next = updater(Array.isArray(current) ? current : [])
      try { localStorage.setItem(key, JSON.stringify(next)) } catch (err) { console.debug('storage unavailable', err) }
      return next
    })
  }, [])

  const chatWork = (chat: any) => {
    const stream = bgStreams.get(chat.id)
    const thread = (chat.id === currentChatId && getCurrentChatSnapshot()?.messages) || chat.messages
    const reply = lastAssistantMessage(thread)
    return {
      replyId: String(reply?.id || ""),
      status: resolveChatWorkStatus({
        streamStatus: stream?.status,
        streamContent: stream?.partialContent,
        activeTaskStatus: (chat as { activeTask?: { status?: string } | null }).activeTask?.status,
        lastAssistant: reply,
        lastMessageRole: lastMessageRole(thread),
      }),
    }
  }

  // Opening the chat answers the call of its red dot: the failure is in there.
  const openChat = isAgentsHomePath(pathname) ? chats.find((chat) => chat.id === currentChatId) : undefined
  const openWork = openChat && chatWork(openChat)
  const failureOnScreen = openWork?.status === "error" ? openWork.replyId : ""
  React.useEffect(() => {
    if (!failureOnScreen) return
    persistArrayState("sira:read-failures", setReadFailures, (current) =>
      current.includes(failureOnScreen) ? current : [...current, failureOnScreen].slice(-200))
  }, [failureOnScreen, persistArrayState])

  const deferChatMenuAction = React.useCallback((action: () => void) => {
    window.setTimeout(action, 0)
  }, [])

  const isChatPinned = React.useCallback((chat: any) => {
    if (!chat?.id) return false
    if (Object.prototype.hasOwnProperty.call(pinnedChatOverrides, chat.id)) {
      return Boolean(pinnedChatOverrides[chat.id])
    }
    return Boolean(chat?.isPinned) || pinnedChatIds.includes(chat.id)
  }, [pinnedChatIds, pinnedChatOverrides])

  const togglePinnedChat = React.useCallback(async (chat: any) => {
    if (!chat?.id) return
    const nextPinned = !isChatPinned(chat)
    setPinnedChatOverrides((current) => ({ ...current, [chat.id]: nextPinned }))
    toast.success(nextPinned ? "Chat fijado" : "Chat desfijado")
    const { synced } = await setChatPinned(chat.id, nextPinned)
    if (!synced) toast.warning("Guardado en este dispositivo; no se pudo sincronizar con tu cuenta.")
  }, [isChatPinned])

  const archiveChat = React.useCallback(async (chat: any) => {
    if (!chat?.id) return
    persistArrayState("sira:archived-chat-ids", setArchivedChatIds, (current) => (
      current.includes(chat.id) ? current : [chat.id, ...current]
    ))
    toast.success("Chat archivado", {
      action: {
        label: "Deshacer",
        onClick: () => {
          persistArrayState("sira:archived-chat-ids", setArchivedChatIds, (current) => current.filter((id) => id !== chat.id))
          void apiClient.archiveChat(chat.id, false).catch(() => {
            toast.warning("Restaurado en este dispositivo; no se pudo sincronizar con tu cuenta.")
          })
        },
      },
    })
    try {
      await apiClient.archiveChat(chat.id, true)
    } catch (error) {
      toast.warning("Archivado en este dispositivo; no se pudo sincronizar con tu cuenta.")
    }
  }, [persistArrayState])

  const hideChatLocally = React.useCallback((chat: any) => {
    if (!chat?.id) return
    persistArrayState("sira:hidden-chat-ids", setHiddenChatIds, (current) => (
      current.includes(chat.id) ? current : [chat.id, ...current]
    ))
    // Hidden chats have no filter or menu to bring them back, so the
    // toast is the recovery path for a mis-click.
    toast.success("Chat ocultado", {
      action: {
        label: "Deshacer",
        onClick: () => persistArrayState("sira:hidden-chat-ids", setHiddenChatIds, (current) => current.filter((id) => id !== chat.id)),
      },
    })
  }, [persistArrayState])

  const persistChatFolders = React.useCallback((
    assignments: Record<string, string>,
    named: string[],
  ) => {
    const nextAssignments = parseChatFolderAssignments(assignments)
    const nextNamed = listChatFolderNames(nextAssignments, named)
    setChatFolders(nextAssignments)
    setNamedChatFolders(nextNamed)
    try {
      localStorage.setItem(CHAT_FOLDERS_STORAGE_KEY, JSON.stringify(nextAssignments))
      localStorage.setItem(CHAT_FOLDER_NAMES_STORAGE_KEY, JSON.stringify(nextNamed))
    } catch (err) {
      console.debug('storage unavailable', err)
    }
    return { assignments: nextAssignments, named: nextNamed }
  }, [])

  const visibleChatFolders = React.useMemo(
    () => listChatFolderNames(chatFolders, namedChatFolders),
    [chatFolders, namedChatFolders],
  )

  const moveMenuFolders = React.useMemo(
    () => listChatFolderNames(chatFolders, [...SUGGESTED_CHAT_FOLDERS, ...namedChatFolders]),
    [chatFolders, namedChatFolders],
  )

  const moveChatToFolder = React.useCallback((chat: any, folder: string | null) => {
    if (!chat?.id) return
    const next = { ...(chatFolders || {}) }
    if (folder) next[chat.id] = folder
    else delete next[chat.id]
    persistChatFolders(next, folder ? [...namedChatFolders, folder] : namedChatFolders)
    toast.success(folder ? `Conversación enviada a ${folder}` : "Chat quitado de carpeta")
  }, [chatFolders, namedChatFolders, persistChatFolders])

  const toggleSelectedFolder = React.useCallback((folder: string) => {
    setSelectedFolder((current) => (current && isSameChatFolder(current, folder) ? null : folder))
  }, [])

  const openSendChatToFolderDialog = React.useCallback((folder: string) => {
    setSendChatFolder(folder)
    setSendChatQuery("")
    setSelectedFolder(folder)
  }, [])

  const closeSendChatToFolderDialog = React.useCallback(() => {
    setSendChatFolder(null)
    setSendChatQuery("")
  }, [])

  const sendableChatsForFolder = React.useMemo(() => {
    if (!sendChatFolder) return []
    const needle = sendChatQuery.trim().toLowerCase()
    return chatsAvailableToSendToFolder(chats || [], chatFolders, sendChatFolder).filter((chat) => {
      if (!needle) return true
      return String(chat.title || "").toLowerCase().includes(needle)
    })
  }, [chatFolders, chats, sendChatFolder, sendChatQuery])

  const handleFolderDrop = React.useCallback((event: React.DragEvent, folder: string) => {
    event.preventDefault()
    event.stopPropagation()
    setFolderDropTarget(null)
    const chatId = decodeChatFolderDragId(event.dataTransfer.getData("text/plain"))
    if (!chatId) return
    const chat = (chats || []).find((item: any) => item?.id === chatId)
    if (chat) moveChatToFolder(chat, folder)
  }, [chats, moveChatToFolder])

  const openCreateFolderDialog = React.useCallback((chat?: any) => {
    setFolderDialogChat(chat ?? null)
    setFolderDialogRenameFrom(null)
    setFolderDialogName("")
    setFolderDialogOpen(true)
  }, [])

  const openRenameFolderDialog = React.useCallback((folder: string) => {
    setFolderDialogChat(null)
    setFolderDialogRenameFrom(folder)
    setFolderDialogName(folder)
    setFolderDialogOpen(true)
  }, [])

  const closeFolderDialog = React.useCallback(() => {
    setFolderDialogOpen(false)
    setFolderDialogName("")
    setFolderDialogChat(null)
    setFolderDialogRenameFrom(null)
  }, [])

  const submitFolderDialog = React.useCallback(() => {
    const name = normalizeChatFolderName(folderDialogName)
    if (!name) {
      toast.error("Escribe un nombre de carpeta")
      return
    }
    if (folderDialogRenameFrom) {
      const next = renameChatFolder(chatFolders, namedChatFolders, folderDialogRenameFrom, name)
      persistChatFolders(next.assignments, next.named)
      if (selectedFolder && isSameChatFolder(selectedFolder, folderDialogRenameFrom)) {
        setSelectedFolder(name)
      }
      if (sendChatFolder && isSameChatFolder(sendChatFolder, folderDialogRenameFrom)) {
        setSendChatFolder(name)
      }
      toast.success(`Carpeta renombrada a ${name}`)
      closeFolderDialog()
      return
    }
    if (folderDialogChat?.id) {
      moveChatToFolder(folderDialogChat, name)
      setSelectedFolder(name)
    } else {
      persistChatFolders(chatFolders, [...namedChatFolders, name])
      setSelectedFolder(name)
      toast.success(`Carpeta "${name}" creada`)
    }
    closeFolderDialog()
  }, [
    chatFolders,
    closeFolderDialog,
    folderDialogChat,
    folderDialogName,
    folderDialogRenameFrom,
    moveChatToFolder,
    namedChatFolders,
    persistChatFolders,
    selectedFolder,
    sendChatFolder,
  ])

  const removeNamedFolder = React.useCallback((folder: string) => {
    const next = deleteChatFolder(chatFolders, namedChatFolders, folder)
    persistChatFolders(next.assignments, next.named)
    if (selectedFolder && isSameChatFolder(selectedFolder, folder)) setSelectedFolder(null)
    if (sendChatFolder && isSameChatFolder(sendChatFolder, folder)) closeSendChatToFolderDialog()
    toast.success(`Carpeta "${folder}" eliminada`)
  }, [chatFolders, closeSendChatToFolderDialog, namedChatFolders, persistChatFolders, selectedFolder, sendChatFolder])

  const downloadChatExport = React.useCallback(async (chat: any) => {
    try {
      const activeChat = getCurrentChatSnapshot()
      let source: any
      if (activeChat && activeChat.id === chat.id && activeChat.messages?.length) {
        source = activeChat
      } else {
        source = (await apiClient.getChat(chat.id)).chat
      }
      const messages = Array.isArray(source.messages) ? source.messages : []
      const cleanExportTitle = normalizeSidebarChatTitle(source.title || chat.title || "Chat")
      const cleanModelLabel = brandModelLabel(source.model || chat.model || "") || "SiraGPT"
      const body = [
        `# ${cleanExportTitle}`,
        "",
        `- ID: ${source.id}`,
        `- Modelo: ${cleanModelLabel}`,
        `- Actualizado: ${source.updatedAt || chat.updatedAt || ""}`,
        "",
        ...messages.flatMap((message: any) => [
          `## ${message.role || "MESSAGE"}`,
          "",
          String(message.content || "").trim(),
          "",
        ]),
      ].join("\n")
      const filename = `${String(cleanExportTitle || "chat").replace(/[^\w\s-]/g, "").trim().replace(/\s+/g, "_") || "chat"}.md`
      downloadBlob(new Blob([body], { type: "text/markdown;charset=utf-8" }), filename)
      toast.success("Descarga iniciada")
    } catch (error) {
      toast.error("No se pudo descargar el chat")
    }
  }, [getCurrentChatSnapshot])

  const openScheduleDialog = React.useCallback((chat: any) => {
    const current = scheduledChats[chat.id]
    setScheduleTarget(chat)
    setScheduleAt(current?.at || "")
    setScheduleNote(current?.note || "")
  }, [scheduledChats])

  const saveScheduledChat = React.useCallback(() => {
    if (!scheduleTarget?.id) return
    if (!scheduleAt) {
      toast.error("Elige fecha y hora")
      return
    }
    setScheduledChats((current) => {
      const next = {
        ...(current || {}),
        [scheduleTarget.id]: {
          at: scheduleAt,
          note: scheduleNote.trim(),
          title: scheduleTarget.title,
        },
      }
      try { localStorage.setItem("sira:scheduled-chats", JSON.stringify(next)) } catch (err) { console.debug('storage unavailable', err) }
      return next
    })
    setScheduleTarget(null)
    setScheduleAt("")
    setScheduleNote("")
    toast.success("Chat programado")
  }, [scheduleAt, scheduleNote, scheduleTarget])

  const removeChatLocalMetadata = React.useCallback((chatId: string) => {
    removePinnedChatId(chatId)
    persistArrayState("sira:archived-chat-ids", setArchivedChatIds, (current) => current.filter((id) => id !== chatId))
    persistArrayState("sira:hidden-chat-ids", setHiddenChatIds, (current) => current.filter((id) => id !== chatId))
    persistChatFolders(
      Object.fromEntries(Object.entries(chatFolders).filter(([id]) => id !== chatId)),
      namedChatFolders,
    )
    setScheduledChats((current) => {
      const next = { ...(current || {}) }
      delete next[chatId]
      try { localStorage.setItem("sira:scheduled-chats", JSON.stringify(next)) } catch (err) { console.debug('storage unavailable', err) }
      return next
    })
  }, [chatFolders, namedChatFolders, persistArrayState, persistChatFolders])

  const confirmDeleteChat = React.useCallback(async () => {
    const id = chatPendingDelete?.id
    if (!id || deletingChatId === id) return
    setDeletingChatId(id)
    try {
      const deleted = await deleteChat(id)
      if (!deleted) {
        toast.error("No se pudo eliminar el chat")
        return
      }
      removeChatLocalMetadata(id)
      setChatPendingDelete(null)
      toast.success("Chat eliminado")
    } catch (error) {
      toast.error("No se pudo eliminar el chat")
    } finally {
      setDeletingChatId(null)
    }
  }, [chatPendingDelete?.id, deleteChat, deletingChatId, removeChatLocalMetadata])

  const requestDeleteChat = React.useCallback((chat: any, title: string) => {
    if (!chat?.id) return
    setChatPendingDelete({ id: chat.id, title })
  }, [])

  // `mediaMode` («··· Más» → Video/Voz/Imagen/Música) opens the new chat with
  // that composer mode selected: it is stored before the reset and announced
  // after it, so the reset never wipes it (lib/chat/media-mode-launch).
  const startNewChat = (mediaMode?: MediaMode) => {
    // Guest preview (public home): starting a chat requires a session.
    if (!user) {
      router.push("/auth/login")
      return
    }
    markNewChatIntent()
    setCurrentChat(null);
    localStorage.removeItem('currentChatId');
    if (mediaMode) storeMediaModeLaunch(mediaMode)

    // Reset connector/tool state after the click frame has painted.
    // Dispatching synchronously blocks the visual "new chat" reset.
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent('resetChatState'));
      if (mediaMode) announceMediaModeLaunch(mediaMode)
    }, 0);

    const hasQuery = typeof window !== "undefined" && window.location.search.length > 0
    const hasPathChatId = typeof window !== "undefined"
      && Boolean(conversationIdFromLocation(window.location.pathname, window.location.search))
    if (!isAgentsHomePath(pathname) || hasQuery) {
      startNavTransition(() => { router.push('/agentes', { scroll: false }) })
    } else {
      // Push `/agentes` (rather than replacing `/agentes/<id>`) so browser Back
      // returns to the previous conversation and Forward returns cleanly to
      // this empty new chat entry.
      if (hasPathChatId) syncAgentsConversationUrl(null)
      else markAgentsNewChatHistoryState()
      window.setTimeout(clearNavigationIntent, 0)
    }
    if (isMobile) {
      setOpenMobile(false);
    }
  }
  const handleNewChat = () => startNewChat()

  // «Probar» / «Crear con SiraGPT» in Ajustes → Skills: close the dialog and
  // start a fresh chat; the composer picks the skill up (skills-events).
  const handleNewChatRef = React.useRef(handleNewChat)
  handleNewChatRef.current = handleNewChat
  React.useEffect(() => {
    const onSkillChat = () => {
      setSettingsOpen(false)
      handleNewChatRef.current()
    }
    window.addEventListener(SKILL_NEW_CHAT_EVENT, onSkillChat)
    return () => window.removeEventListener(SKILL_NEW_CHAT_EVENT, onSkillChat)
  }, [])

  // The /agentes header title menu (Programar · Añadir al proyecto ·
  // Archivar) asks the sidebar to act — folders, archive and schedule state
  // live here. Same for SPA navigation from components without a router.
  const chatActionRef = React.useRef({ openScheduleDialog, archiveChat, moveChatToFolder, chats })
  chatActionRef.current = { openScheduleDialog, archiveChat, moveChatToFolder, chats }
  React.useEffect(() => {
    const onAction = (event: Event) => {
      const detail = (event as CustomEvent<ChatActionDetail>).detail
      if (!detail?.chatId) return
      const current = chatActionRef.current
      const chat = (current.chats || []).find((item: any) => item?.id === detail.chatId) || { id: detail.chatId, title: detail.title || "" }
      if (detail.action === "schedule") current.openScheduleDialog(chat)
      else if (detail.action === "archive") void current.archiveChat(chat)
      else if (detail.action === "folder") current.moveChatToFolder(chat, detail.folder ?? null)
    }
    const onNavigate = (event: Event) => {
      const href = (event as CustomEvent<{ href?: string }>).detail?.href
      if (!href) return
      event.preventDefault()
      router.push(href)
    }
    window.addEventListener(CHAT_ACTION_EVENT, onAction)
    window.addEventListener(NAVIGATE_EVENT, onNavigate)
    return () => {
      window.removeEventListener(CHAT_ACTION_EVENT, onAction)
      window.removeEventListener(NAVIGATE_EVENT, onNavigate)
    }
  }, [router])

  const handleTypeChange = (typeName: string) => {
    const type = generationTypes.find((t) => t.name === typeName)
    if (type?.available) {
      setSelectedType(typeName)
    } else {
      alert(`${typeName} is not available yet. Coming soon!`)
    }
  }

  const formatChatTime = (dateString: string) => {
    const date = new Date(dateString)
    const now = new Date()
    const diffInMinutes = Math.floor(
      (now.getTime() - date.getTime()) / (1000 * 60)
    )

    if (diffInMinutes < 1) return t("justNow")
    if (diffInMinutes < 60) return `${diffInMinutes}m ago`
    const diffInHours = Math.floor(diffInMinutes / 60)
    if (diffInHours < 24) return `${diffInHours}h ago`
    if (diffInHours < 48) return t("yesterday")
    return `${Math.floor(diffInHours / 24)}d ago`
  }

  /**
   * Compact inline timestamp for the new single-line chat item — no
   * trailing "ago", no double digits cramming against the row edge.
   * Older-than-7-days renders as a localised short date (e.g. "14 mar")
   * so the timestamp stays readable without taking a full line.
   */
  const formatChatTimeCompact = (dateString: string) => {
    const date = new Date(dateString)
    const diffInMinutes = Math.floor((Date.now() - date.getTime()) / 60000)
    if (diffInMinutes < 1) return ""
    if (diffInMinutes < 60) return `${diffInMinutes}m`
    const hours = Math.floor(diffInMinutes / 60)
    if (hours < 24) return `${hours}h`
    const days = Math.floor(hours / 24)
    if (days < 7) return `${days}d`
    return date.toLocaleDateString(undefined, { day: "numeric", month: "short" })
  }

  /**
   * Partition chats into time buckets for the ChatGPT/Claude-style
   * date groupings rendered in the sidebar. Buckets returned in render
   * order; empty buckets are filtered out at the call site so we don't
   * render an empty "Today" header when there are no chats today.
   *
   * Day boundaries use the local timezone via new Date() — timestamps
   * stored in UTC still bucket correctly because both sides of the
   * subtraction are converted consistently.
   */
  const groupChatsByTime = (items: Array<{ id: string; updatedAt: string } & Record<string, any>>) => {
    return groupRecentChatsByDate(items)
  }

  const isAnon = !user
  const isFreeUser = user?.plan?.toLowerCase() === "free"

  // Show upgrade button for free users OR users approaching their monthly limit (70% or more)
  const currentUsage = user?.apiUsage || 0
  const monthlyLimit = user?.monthlyLimit || 0
  const usagePercentage = monthlyLimit > 0 ? (currentUsage / monthlyLimit) * 100 : 0
  const shouldShowUpgrade = isFreeUser || usagePercentage >= 70

  const handleUpgradeClick = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setUpgradeOpen(true)
  }

  const startPinnedGptChat = async (gptId: string) => {
    try {
      const token = typeof window !== "undefined" ? localStorage.getItem("auth-token") : null
      const response = await authenticatedFetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000/api"}/gpts/${gptId}/chat`, {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok || !data?.chat?.id) throw new Error(data?.error || "No se pudo abrir el GPT")
      localStorage.setItem("currentChatId", data.chat.id)
      markSharedNavigationIntent("/agentes", data.chat?.title || "Chat")
      router.push(agentsHomeHref(`id=${data.chat.id}`), { scroll: false })
      if (isMobile) setOpenMobile(false)
    } catch (error) {
      toast.error(
        error instanceof TypeError
          ? "Sin conexión con el servidor. Revisa tu red e inténtalo de nuevo."
          : (error instanceof Error && error.message) || "No se pudo abrir el GPT",
      )
    }
  }

  const handleChatClick = (chatId: string) => {
    markSharedNavigationIntent("/agentes", "Chat")
    selectChat(chatId)
    // Navigate to agents home if not already there; when already on /agentes*,
    // keep the browser URL synced to `/agentes/<chatId>` so reload and Back/Forward
    // stay on the selected conversation without remounting active streams.
    if (!isAgentsHomePath(pathname)) {
      startNavTransition(() => { router.push(agentsHomeHref(null, null, chatId), { scroll: false }) })
    } else {
      syncAgentsConversationUrl(chatId)
      window.setTimeout(clearNavigationIntent, 0)
    }
    if (isMobile) {
      setOpenMobile(false);
    }
  }

  const handleSearchClick = React.useCallback(() => {
    setSearchOpen(true)
  }, [setSearchOpen])



  // Handle edit chat title
  const handleEditClick = (chat: any, e?: React.MouseEvent) => {
    if (e) {
      e.stopPropagation()
      e.preventDefault()
    }
    editingChatIdRef.current = chat.id
    setEditingChatId(chat.id)
    setEditTitle(chat.title)
    // Small delay for smooth animation
    setTimeout(() => {
      editInputRef.current?.focus()
      editInputRef.current?.select()
    }, 50)
  }

  // Return keyboard focus to the chat row once the inline editor unmounts,
  // instead of letting it fall to <body>.
  const focusChatRow = (chatId: string) => {
    if (typeof window === "undefined") return
    window.requestAnimationFrame(() => {
      const escaped = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(chatId) : chatId
      document.querySelector<HTMLElement>(`[data-chat-row-id="${escaped}"]`)?.focus()
    })
  }

  // Handle save edited title
  // `restoreFocus` is false for the blur path: the user clicked or tabbed
  // somewhere else, and focus must stay there.
  const handleSaveEdit = async (chatId: string, restoreFocus = true) => {
    // Already closed (Enter/Escape/cancel ran first): nothing to save.
    if (editingChatIdRef.current !== chatId) return
    editingChatIdRef.current = null

    const newTitle = editTitle.trim()
    const originalTitle = chats.find(c => c.id === chatId)?.title || ""
    setEditingChatId(null)
    setEditTitle("")
    if (restoreFocus) focusChatRow(chatId)

    // Empty or unchanged title: close the editor without a request or toast.
    if (!newTitle || newTitle === originalTitle) return

    // renameChat patches the chat list (sidebar, ⌘K search, header) and
    // the open chat optimistically, syncs with the server and reverts on
    // failure, so the sidebar keeps no private title overlay.
    setOptimisticUpdates(prev => {
      if (!(chatId in prev)) return prev
      const updated = { ...prev }
      delete updated[chatId]
      return updated
    })
    const ok = await renameChat(chatId, newTitle)
    if (ok) toast.success("Chat renombrado")
    else toast.error("No se pudo cambiar el nombre")
  }

  // Handle cancel edit
  const handleCancelEdit = () => {
    const chatId = editingChatIdRef.current ?? editingChatId
    editingChatIdRef.current = null
    setEditingChatId(null)
    setEditTitle("")
    // Remove any optimistic updates when canceling
    if (chatId) {
      setOptimisticUpdates(prev => {
        if (!(chatId in prev)) return prev
        const updated = { ...prev }
        delete updated[chatId]
        return updated
      })
      focusChatRow(chatId)
    }
  }

  // Handle key press in edit input
  const handleEditKeyDown = (e: React.KeyboardEvent, chatId: string) => {
    // Enter / Escape that confirm or cancel an IME composition are not ours.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter') {
      e.preventDefault()
      handleSaveEdit(chatId)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      handleCancelEdit()
    }
  }

  // Chats that survive the folder + recent filters. Computed once here (not
  // only inside the render IIFE) so the auto-load effect below can see it.
  const sidebarVisibleChats = React.useMemo(() => {
    const titledChats = chats.map((chat) => ({
      ...chat,
      title: getSidebarChatTitleParts(optimisticUpdates[chat.id] || chat.title).title,
    }))
    const scopedChats = filterChatsByFolder(titledChats, chatFolders, selectedFolder)
    return filterRecentChats(scopedChats, {
      type: chatTypeFilter,
      status: chatStatusFilter,
      activity: chatActivityFilter,
      archivedIds: archivedChatIds,
      hiddenIds: hiddenChatIds,
      scheduledIds: scheduledChats,
      isPinned: isChatPinned,
    })
  }, [chats, optimisticUpdates, chatFolders, selectedFolder, chatTypeFilter, chatStatusFilter, chatActivityFilter, archivedChatIds, hiddenChatIds, scheduledChats, isChatPinned])

  // A folder / type / status view can match chats that live on pages not
  // loaded yet (only the newest page comes first). Pull a few more pages
  // automatically instead of claiming the folder is empty; the cap keeps a
  // small or stale folder from fetching the whole history.
  const SIDEBAR_AUTOLOAD_MAX_PAGES = 5
  const narrowedChatList = Boolean(selectedFolder) || chatTypeFilter !== "all" || chatStatusFilter !== "active"
  const [autoLoadedPages, setAutoLoadedPages] = React.useState(0)
  React.useEffect(() => {
    setAutoLoadedPages(0)
  }, [selectedFolder, chatTypeFilter, chatStatusFilter])
  React.useEffect(() => {
    // Wait for the first page: before it lands (or right after resetChats)
    // pagination is null and loadMoreChats is a no-op, which would burn the
    // whole page budget without fetching anything.
    if (!narrowedChatList || !hasMoreChats || isLoadingMore || isLoadingChats || !pagination || !loadMoreChats) return
    if (sidebarVisibleChats.length >= 10 || autoLoadedPages >= SIDEBAR_AUTOLOAD_MAX_PAGES) return
    setAutoLoadedPages((n) => n + 1)
    void loadMoreChats()
  }, [narrowedChatList, hasMoreChats, isLoadingMore, isLoadingChats, pagination, loadMoreChats, sidebarVisibleChats.length, autoLoadedPages, selectedFolder, chatTypeFilter, chatStatusFilter])
  const searchingOlderChats = narrowedChatList && hasMoreChats && (isLoadingMore || isLoadingChats || autoLoadedPages < SIDEBAR_AUTOLOAD_MAX_PAGES)

  // Handle load more chats
  const handleLoadMore = () => {
    if (hasMoreChats && !isLoadingMore && loadMoreChats) {
      loadMoreChats()
    }
  }

  // Infinite scroll handler
  const handleScroll = React.useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const target = e.target as HTMLDivElement
    const bottom = target.scrollHeight - target.scrollTop <= target.clientHeight + 50 // 50px threshold

    if (bottom && hasMoreChats && !isLoadingMore && loadMoreChats) {
      loadMoreChats()
    }
  }, [hasMoreChats, isLoadingMore, loadMoreChats])

  // Check if we're on GPTs page
  const isOnChatPage = isAgentsHomePath(activePathname)
  const syncedWorkspaceMode = useSyncedWorkspaceMode()
  const isCodingSidebarActive = isOnChatPage && syncedWorkspaceMode === "coding"
  const isOnLibraryPage = activePathname.startsWith('/library')
  const isOnConnectAppsPage = activePathname === '/conexiones' || activePathname.startsWith('/conexiones/')
  const isOnGPTsPage = activePathname.startsWith('/gpts')
  const isOnProjectsPage = activePathname.startsWith('/projects')
  return (
    <Sidebar role="navigation" aria-label={common("sidebarMenu")} className="w-[--sidebar-width] border-r border-border/40 bg-sidebar" collapsible="icon">
      <SidebarHeader
        className={cn(
          "border-b border-border/40 bg-sidebar/95 transition-all",
          state === "open" ? "px-2.5 py-2" : "p-2"
        )}
      >
        <div
          className={cn(
            "flex items-center justify-between gap-2",
            state === "closed" && "hidden",
          )}
        >
          {isCodingSidebarActive ? (
            <>
              <SidebarChromeTooltip label="Contraer barra lateral ⌘B">
                <SidebarTrigger
                  aria-label="Contraer barra lateral ⌘B"
                  className="h-8 w-8 shrink-0 rounded-lg text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground active:bg-muted focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <SidebarOvalIcon className="h-[18px] w-[18px]" />
                </SidebarTrigger>
              </SidebarChromeTooltip>
              <CodingSidebarHeaderToggle />
            </>
          ) : (
            <>
              {/* Brand lockup (Sira mark + «SiraGPT») on the left; the only
                  control on the right is the collapse toggle (Luis, 2026-10-01:
                  the bell and the new-chat disc left this strip — «Nuevo agente»
                  lives in the nav row below and ⌘N still works). */}
              <div
                className="sidebar-brand flex min-w-0 items-center gap-2 pl-0.5"
                data-testid="sidebar-brand"
              >
                <SiraMark
                  size={22}
                  title="SiraGPT"
                  className="h-[22px] w-[22px] shrink-0 text-[color:var(--brand)]"
                />
                <span className="sidebar-brand__wordmark truncate text-[15px] leading-none">
                  SiraGPT
                </span>
              </div>
              <SidebarChromeTooltip label="Contraer barra lateral ⌘B">
                <SidebarTrigger
                  aria-label="Contraer barra lateral ⌘B"
                  className={HEADER_TOGGLE_BTN}
                >
                  <SidebarOvalIcon className="h-5 w-5" />
                </SidebarTrigger>
              </SidebarChromeTooltip>
            </>
          )}
        </div>
        {/* Collapsed state keeps a single, predictable affordance. */}
        <div className={cn("relative", state === "open" && "hidden")}>
          <SidebarChromeTooltip label="Expandir barra lateral ⌘B" side="right">
          <button
            type="button"
            className="group flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
            onClick={toggleSidebar}
            aria-label="Expandir barra lateral ⌘B"
          >
            <SiraMark
              size={20}
              title="SiraGPT"
              className="h-5 w-5 shrink-0 text-[color:var(--brand)] transition-opacity group-hover:opacity-0"
            />
            <SidebarOvalIcon className="absolute h-4 w-4 opacity-0 transition-opacity group-hover:opacity-100" />
          </button>
          </SidebarChromeTooltip>
        </div>
      </SidebarHeader>

      {/* Dedicated Coding Mode sidebar (sessions by workspace + pinned repos).
          Chat agéntico keeps its exact standard layout below. */}
      {isCodingSidebarActive ? (
        <CodingSidebar
          sidebarState={state}
          isMobile={isMobile}
          activePathname={activePathname}
          currentChatId={currentChatId}
          chats={sidebarVisibleChats}
          cloudCodingProjects={cloudCodingProjects}
          chatFolders={chatFolders}
          namedChatFolders={namedChatFolders}
          isChatPinned={isChatPinned}
          isChatRunning={(chatId) => bgStreams.get(chatId)?.status === "streaming"}
          onNewSession={() => {
            startNewChat()
            window.setTimeout(() => requestWorkspaceMode("coding"), 0)
          }}
          onOpenSearch={handleSearchClick}
          onSelectChat={handleChatClick}
          onNavigate={navigate}
          onPrefetch={prefetchOnHover}
          onMarkIntent={markNavigationIntent}
          onCloseMobile={closeMobileSidebar}
          onSelectMedia={startNewChat}
        />
      ) : (
        <>
      {/* New Chat, Search, and Library buttons — chat mode only (the
          Code mode sidebar is the APPS workspace tree). */}
      <div
        className={cn(
          "flex flex-col transition-all",
          state === "open" ? "gap-0.5 px-2 py-2" : "p-2",
          sidebarMode === "code" && "hidden",
        )}
      >
        <TooltipProvider>
          <Tooltip delayDuration={300}>
            <TooltipTrigger asChild>
              <button
                type="button"
                onPointerDown={markNewChatIntentFromPointer}
                onClick={handleNewChat}
                data-sidebar="menu-button"
                data-sidebar-new-agent="true"
                className={cn(
                  NAV_ROW,
                  "font-medium text-foreground",
                  "group-data-[collapsible=icon]:!size-8 group-data-[collapsible=icon]:!p-2",
                )}
              >
                <Plus className={cn(NAV_ICON, "workspace-new-chat rounded-full bg-foreground p-0.5 text-background")} />
                <span className="group-data-[state=closed]:hidden truncate">{t("newChat")}</span>
              </button>
            </TooltipTrigger>
            <TooltipContent side="right" className={state === "open" ? "hidden" : ""}>
              {/* Pulido · muestra el atajo (⌘N / Ctrl+N) en el tooltip
                  para que el usuario lo descubra de paso. */}
              <p className="flex items-center gap-2">
                <span>{t("newChat")}</span>
                <kbd className="rounded border border-border/60 bg-muted px-1 text-[10px] font-medium text-muted-foreground">
                  ⌘N
                </kbd>
              </p>
            </TooltipContent>
          </Tooltip>

          {pinnedGpts.length > 0 && (
            <div className={cn("mt-1 space-y-1", state === "closed" && "hidden")}>
              {pinnedGpts.map((gpt) => (
                <button
                  key={gpt.id}
                  type="button"
                  onClick={() => startPinnedGptChat(gpt.id)}
                  className={cn(NAV_ROW, "h-8")}
                  title={gpt.name}
                >
                  {gpt.iconUrl ? (
                    gpt.iconUrl.startsWith("http") || gpt.iconUrl.startsWith("https") || gpt.iconUrl.startsWith("data:") ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={gpt.iconUrl} alt="" className="h-4 w-4 rounded-full object-cover" />
                    ) : (
                      <span className="flex h-4 w-4 items-center justify-center rounded-full bg-purple-100 dark:bg-purple-900/40 text-[10px] text-purple-700 dark:text-purple-300">
                        {gpt.iconUrl}
                      </span>
                    )
                  ) : (
                    <Sparkles className={cn(NAV_ICON, "text-muted-foreground")} />
                  )}
                  <span className="min-w-0 truncate">{gpt.name}</span>
                </button>
              ))}
            </div>
          )}

          {state === "open" && (
            <button type="button" data-testid="workspace-search-chats" aria-keyshortcuts="Control+k Meta+k" onClick={handleSearchClick} className={NAV_ROW}>
              <Search className={NAV_ICON} />
              {t("searchChats")}
              <kbd aria-hidden="true" className="ml-auto rounded-md border border-border px-1.5 py-0.5 text-xs">⌘K</kbd>
            </button>
          )}
          {state === "closed" && (
            <SidebarChromeTooltip label="Buscar ⌘K" side="right">
              <button
                type="button"
                data-sidebar-collapsed-search="1"
                aria-keyshortcuts="Control+k Meta+k"
                onClick={handleSearchClick}
                className={cn(NAV_ROW, "group-data-[collapsible=icon]:!size-8 group-data-[collapsible=icon]:!p-2")}
                aria-label="Buscar ⌘K"
              >
                <Search className={cn(NAV_ICON, "text-muted-foreground")} />
              </button>
            </SidebarChromeTooltip>
          )}

          <SidebarNavItem
            href="/library"
            label={t("library")}
            tooltip={t("library")}
            icon={Images}
            active={isOnLibraryPage}
            pending={isPendingRoute("/library")}
            sidebarState={state}
            markNavigationIntent={markNavigationIntent}
            prefetchOnHover={prefetchOnHover}
            navigate={navigate}
            onNavigate={closeMobileSidebar}
          />

          <SidebarNavItem
            href="/gpts"
            label={t("gpts")}
            tooltip={t("gpts")}
            icon={LayoutGrid}
            active={isOnGPTsPage}
            pending={isPendingRoute("/gpts")}
            sidebarState={state}
            markNavigationIntent={markNavigationIntent}
            prefetchOnHover={prefetchOnHover}
            navigate={navigate}
            onNavigate={closeMobileSidebar}
          />

          <SidebarNavItem
            href="/conexiones"
            label="Apps"
            tooltip="Apps"
            icon={Plug}
            active={isOnConnectAppsPage}
            pending={isPendingRoute("/conexiones")}
            sidebarState={state}
            markNavigationIntent={markNavigationIntent}
            prefetchOnHover={prefetchOnHover}
            navigate={navigate}
            onNavigate={closeMobileSidebar}
          />

          {/* Projects — file-bucket workspaces. Placed right after GPTs
              because both are "context-rich chat entry points": GPTs
              are reusable personas, Projects are task-scoped bundles.
              Same interaction / hover language as every other nav row
              so the sidebar reads as one coherent column. */}
          <SidebarNavItem
            href="/projects"
            label={t("projects")}
            tooltip={t("projects")}
            icon={FolderKanban}
            active={isOnProjectsPage}
            pending={isPendingRoute("/projects")}
            sidebarState={state}
            markNavigationIntent={markNavigationIntent}
            prefetchOnHover={prefetchOnHover}
            navigate={navigate}
            onNavigate={closeMobileSidebar}
          />

          <SidebarMoreMedia
            rowClassName={NAV_ROW}
            activeRowClassName={NAV_ROW_ACTIVE}
            iconClassName={NAV_ICON}
            sidebarState={state}
            isMobile={isMobile}
            onSelect={startNewChat}
          />

        </TooltipProvider>

      </div>

      <SidebarContent
        className={cn(
          "custom-scrollbar flex-1 px-2",
          sidebarMode === "code" && !isMobile && state === "open"
            ? "overflow-hidden"
            : "overflow-y-auto",
        )}
        ref={scrollAreaRef}
        onScroll={handleScroll}
      >
        {!(sidebarMode === "code" && !isMobile && state === "open") ? (
          <SidebarSeparator />
        ) : null}

        {/* Desktop docks the company navigator in APPS. Collapsed and mobile
            layouts retain the compact workspace tree. */}
        {sidebarMode === "code" && (
          !isMobile && state === "open" ? (
            <AgentCompanyAppsSlot />
          ) : (
            <SidebarGroup className="py-0">
              {state !== "closed" && (
                <button
                  type="button"
                  onClick={toggleCodexCollapsed}
                  aria-expanded={!codexCollapsed}
                  aria-controls="sidebar-codex-content"
                  className="group flex w-full items-center gap-1 px-3 pt-4 pb-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/60 hover:text-foreground/80 transition-colors select-none"
                >
                  <ChevronDown
                    className={cn(
                      "h-3 w-3 transition-transform duration-150",
                      codexCollapsed && "-rotate-90"
                    )}
                    aria-hidden="true"
                  />
                  <span>Apps</span>
                </button>
              )}
              <div
                id="sidebar-codex-content"
                hidden={codexCollapsed && state !== "closed"}
              >
                <SidebarFoldersDropdown
                  collapsed={state === "closed"}
                  onMobileNavigate={() => { if (isMobile) setOpenMobile(false) }}
                />
              </div>
            </SidebarGroup>
          )
        )}

        {/* Recent Chats - Only show for Text Chat, in chat mode */}
        {sidebarMode === "chat" && selectedType === "Text Chat" && (
          <SidebarGroup>
            <div
              id="sidebar-chat-folders-toolbar"
              data-sidebar-folders-toolbar="1"
              className={cn(
                "group flex w-full items-center gap-0.5 pt-1",
                state === "closed" && "hidden",
              )}
            >
              <button
                type="button"
                onClick={toggleFoldersCollapsed}
                aria-expanded={!foldersCollapsed}
                aria-controls="sidebar-chat-folders-list"
                className="flex h-8 min-w-0 flex-1 items-center gap-1 rounded-lg px-2 text-left text-[13px] font-medium leading-none text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                <ChevronDown
                  className={cn(
                    "h-3.5 w-3.5 shrink-0 transition-transform duration-150",
                    foldersCollapsed && "-rotate-90",
                  )}
                  aria-hidden="true"
                />
                <span className="truncate">Carpetas</span>
              </button>
              <button
                type="button"
                data-sidebar-folders-add="1"
                onClick={() => openCreateFolderDialog()}
                className={FOLDER_ADD_ICON}
                aria-label="Nueva carpeta"
                title="Nueva carpeta"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
            <div
              id="sidebar-chat-folders-list"
              data-sidebar-folders-list="1"
              className={cn("pb-1", (state === "closed" || foldersCollapsed) && "hidden")}
            >
              {cloudCodingProjects.map((project) => (
                <div key={`cloud-project:${project.id}`} className="group flex w-full items-center gap-0.5">
                  <button
                    type="button"
                    data-sidebar-cloud-project={project.id}
                    aria-pressed={currentChatId === project.chatId}
                    title={`Proyecto en la nube · ${project.name}`}
                    onClick={() => {
                      setSelectedFolder(null)
                      handleChatClick(project.chatId!)
                    }}
                    className={cn(
                      "flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left text-sm text-foreground/85 transition-colors",
                      "hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                      currentChatId === project.chatId && "bg-muted text-foreground",
                    )}
                  >
                    <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="truncate">{project.name}</span>
                    <span className="ml-auto tabular-nums text-[11px] text-muted-foreground/70">1</span>
                  </button>
                </div>
              ))}
              {visibleChatFolders.length === 0 && cloudCodingProjects.length === 0 ? (
                <p className="px-2 pb-1 text-[11px] leading-snug text-muted-foreground">
                  Crea una carpeta con + y envíale conversaciones.
                </p>
              ) : (
                visibleChatFolders.map((folder) => {
                  const isActive = Boolean(selectedFolder && isSameChatFolder(selectedFolder, folder))
                  const isDropTarget = Boolean(folderDropTarget && isSameChatFolder(folderDropTarget, folder))
                  const folderCount = countChatsInFolder(chatFolders, folder)
                  return (
                  <div key={folder} className="group flex w-full items-center gap-0.5">
                    <button
                      type="button"
                      data-sidebar-folder-row="1"
                      aria-pressed={isActive}
                      onClick={() => toggleSelectedFolder(folder)}
                      onDragOver={(event) => {
                        event.preventDefault()
                        event.dataTransfer.dropEffect = "move"
                        setFolderDropTarget(folder)
                      }}
                      onDragLeave={() => {
                        setFolderDropTarget((current) => (current && isSameChatFolder(current, folder) ? null : current))
                      }}
                      onDrop={(event) => handleFolderDrop(event, folder)}
                      className={cn(
                        "flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left text-sm text-foreground/85 transition-colors",
                        "hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                        isActive && "bg-muted text-foreground",
                        isDropTarget && "ring-2 ring-ring/50 bg-muted",
                      )}
                    >
                      <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <span className="truncate">{folder}</span>
                      <span className="ml-auto tabular-nums text-[11px] text-muted-foreground/70">{folderCount}</span>
                    </button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="sm"
                          className={cn(CHAT_ROW_SLOT, "text-muted-foreground hover:bg-muted/70 hover:text-foreground")}
                          aria-label={`Acciones de la carpeta ${folder}`}
                        >
                          <MoreHorizontal className="h-3.5 w-3.5 text-muted-foreground" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className={CHAT_ACTION_MENU}>
                        <DropdownMenuItem
                          onSelect={() => deferChatMenuAction(() => openSendChatToFolderDialog(folder))}
                          className={CHAT_ACTION_ITEM}
                        >
                          <Send className={CHAT_ACTION_ICON} />
                          Enviar conversación
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => deferChatMenuAction(() => openRenameFolderDialog(folder))}
                          className={CHAT_ACTION_ITEM}
                        >
                          <Edit2 className={CHAT_ACTION_ICON} />
                          Renombrar
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => deferChatMenuAction(() => removeNamedFolder(folder))}
                          className={cn(
                            CHAT_ACTION_ITEM,
                            "text-red-600 focus:bg-red-500/10 focus:text-red-700 data-[highlighted]:bg-red-500/10 data-[highlighted]:text-red-700",
                          )}
                        >
                          <Trash2 className={CHAT_ACTION_ICON} />
                          Eliminar
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                  )
                })
              )}
            </div>
            <div
              id="sidebar-recent-chats-toolbar"
              data-sidebar-recent-toolbar="1"
              className={cn(
                "flex items-center gap-1 px-0.5 pt-2 pb-1",
                state === "closed" && "hidden",
              )}
            >
              <button
                type="button"
                onClick={toggleRecentChatsCollapsed}
                aria-expanded={!recentChatsCollapsed}
                aria-controls="sidebar-recent-chats-content"
                className={cn(
                  "flex min-w-0 flex-1 items-center gap-1 rounded-full border border-transparent bg-muted/50 px-2.5 py-1 text-left text-[13px] font-medium text-foreground transition-colors",
                  "hover:bg-muted/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                )}
              >
                <ChevronDown
                  className={cn(
                    "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
                    recentChatsCollapsed && "-rotate-90",
                  )}
                  aria-hidden="true"
                />
                <span className={selectedFolder ? "truncate" : "min-w-0 whitespace-normal leading-tight"}>
                  {selectedFolder || t("recentChats")}
                </span>
                {isLoadingChats || isLoadingMore ? (
                  <ThinkingIndicator
                    size="xs"
                    label="Cargando historial de chats"
                    className="ml-auto text-muted-foreground/70"
                  />
                ) : null}
              </button>
              {user?.id && sidebarVisibleChats.length > 0 && chatStatusFilter !== "archived" &&
                <button type="button" ref={workTrigger} className={RECENT_TOOLBAR_ICON} aria-haspopup="dialog"
                  aria-label={t("chatTasks")} title={t("chatTasks")} data-testid="chat-work-open"
                  onClick={() => setWorkOwner(user.id)}>
                  <ListChecks className="h-4 w-4" aria-hidden />
                </button>}
              <Popover
                open={filterMenuOpen}
                onOpenChange={(open) => {
                  setFilterMenuOpen(open)
                  if (!open) setFilterOpenRow(null)
                }}
              >
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    data-sidebar-recent-filter="1"
                    className={cn(
                      RECENT_TOOLBAR_ICON,
                      filterMenuOpen && "bg-muted/80 text-foreground",
                    )}
                    aria-label="Filtrar chats"
                    title="Filtrar chats"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                  </button>
                </PopoverTrigger>
                <PopoverContent align="end" sideOffset={6} className={FILTER_POPOVER}>
                  {([
                    {
                      key: "type" as const,
                      label: "Tipo",
                      value: RECENT_CHAT_TYPE_LABELS[chatTypeFilter],
                      options: [
                        ["all", "Todo"],
                        ["chats", "Chats"],
                        ["scheduled", "Programados"],
                      ] as const,
                      set: setChatTypeFilter,
                    },
                    {
                      key: "status" as const,
                      label: "Estado",
                      value: RECENT_CHAT_STATUS_LABELS[chatStatusFilter],
                      options: [
                        ["active", "Activo"],
                        ["archived", "Archivados"],
                        ["pinned", "Fijados"],
                      ] as const,
                      set: setChatStatusFilter,
                    },
                    {
                      key: "activity" as const,
                      label: "Última actividad",
                      value: RECENT_CHAT_ACTIVITY_LABELS[chatActivityFilter],
                      options: [
                        ["all", "Todo"],
                        ["today", "Hoy"],
                        ["yesterday", "Ayer"],
                        ["last7Days", "Últimos 7 días"],
                      ] as const,
                      set: setChatActivityFilter,
                    },
                  ]).map((row) => (
                    <div key={row.key}>
                      <button
                        type="button"
                        className={FILTER_ROW}
                        aria-expanded={filterOpenRow === row.key}
                        onClick={() => setFilterOpenRow((current) => current === row.key ? null : row.key)}
                      >
                        <span>{row.label}</span>
                        <span className="ml-auto text-[12px] font-normal text-muted-foreground">{row.value}</span>
                        <ChevronRight className={cn("h-3.5 w-3.5 text-muted-foreground/70 transition-transform", filterOpenRow === row.key && "rotate-90")} />
                      </button>
                      {filterOpenRow === row.key && (
                        <div className="pb-1 pl-2">
                          {row.options.map(([id, label]) => {
                            const selected = row.value === label
                            return (
                              <button
                                key={id}
                                type="button"
                                aria-pressed={selected}
                                className={cn(FILTER_OPTION, selected && "bg-muted font-medium")}
                                onClick={() => {
                                  row.set(id as never)
                                  setFilterOpenRow(null)
                                }}
                              >
                                {label}
                                {selected && <Check className="ml-auto h-3.5 w-3.5" aria-hidden="true" />}
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  ))}
                  <div className="mx-2 my-1 h-px bg-border" />
                  <button
                    type="button"
                    className={FILTER_ROW}
                    aria-expanded={filterOpenRow === "group"}
                    onClick={() => setFilterOpenRow((current) => current === "group" ? null : "group")}
                  >
                    <span>Agrupar por</span>
                    <span className="ml-auto text-[12px] font-normal text-muted-foreground">
                      {RECENT_CHAT_GROUP_LABELS[chatGroupBy]}
                    </span>
                    <ChevronRight className={cn("h-3.5 w-3.5 text-muted-foreground/70 transition-transform", filterOpenRow === "group" && "rotate-90")} />
                  </button>
                  {filterOpenRow === "group" && (
                    <div className="pb-1 pl-2">
                      {([["date", "Fecha"], ["none", "Ninguno"]] as const).map(([id, label]) => {
                        const selected = chatGroupBy === id
                        return (
                          <button
                            key={id}
                            type="button"
                            aria-pressed={selected}
                            className={cn(FILTER_OPTION, selected && "bg-muted font-medium")}
                            onClick={() => {
                              setChatGroupBy(id)
                              setFilterOpenRow(null)
                            }}
                          >
                            {label}
                            {selected && <Check className="ml-auto h-3.5 w-3.5" aria-hidden="true" />}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </PopoverContent>
              </Popover>
            </div>
            <SidebarGroupContent
              id="sidebar-recent-chats-content"
              className={cn(state === "closed" && "hidden", recentChatsCollapsed && "hidden")}
            >
              <div className="flex w-full min-w-0 flex-col gap-1">
                {retryChatList && <ChatHistoryRetry onRetry={retryChatList} />}
                {chats.length === 0 && retryChatList ? null : chats.length === 0 && isLoadingChats ? (
                  // Pulido · skeleton placeholders mientras se carga el
                  // historial de chats. Antes mostrábamos directamente el
                  // empty state "no tienes chats", lo que parpadeaba y
                  // confundía al usuario cuando la red iba lenta. Cinco
                  // filas con anchos distintos imitan el ritmo visual del
                  // listado real.
                  <div className="space-y-1 px-2 py-2" aria-busy="true" aria-label="Cargando chats">
                    {[88, 72, 80, 64, 76].map((w, i) => (
                      <div key={i} className="flex h-9 items-center gap-2.5 rounded-lg px-2">
                        <Skeleton className="h-4 rounded-md" style={{ width: `${w}%` }} />
                      </div>
                    ))}
                  </div>
                ) : chats.length === 0 ? (
                  // Lote C · #14 — friendlier empty state with a CTA.
                  // Uses the existing t("noChats") copy as the headline
                  // and adds a soft hint pointing at the composer. No
                  // new button: we explicitly avoid duplicating the
                  // "Nuevo chat" action already in the header.
                  <div className="px-3 py-5 text-center">
                    <p className="text-sm font-medium text-foreground/80">
                      {t("noChats")}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Empieza una conversación abajo y aparecerá aquí.
                    </p>
                  </div>
                ) : (
                  <>
                    {(() => {
                      // Split the validated chats into time buckets so
                      // the sidebar reads like a journal instead of a
                      // flat wall — matches the mental model users
                      // already have from ChatGPT/Claude. Each chat's
                      // inline timestamp stays compact so the group
                      // header provides the coarse context and the row
                      // just shows the fine offset ("3h", "2d").
                      // Folder + recent filters (filterChatsByFolder →
                      // filterRecentChats), memoised above.
                      const visibleChats = sidebarVisibleChats
                      const visibleById = new Map(visibleChats.map((chat) => [chat.id, chat]))
                      const serverPinnedIds = visibleChats
                        .filter((chat) => Boolean((chat as any)?.isPinned))
                        .sort((a, b) => new Date((b as any).pinnedAt || b.updatedAt || 0).getTime() - new Date((a as any).pinnedAt || a.updatedAt || 0).getTime())
                        .map((chat) => chat.id)
                      const renderPinnedIds = Array.from(new Set([...serverPinnedIds, ...pinnedChatIds]))
                      const showPinnedSection = chatStatusFilter === "active" && chatGroupBy === "date"
                      const pinnedChats = showPinnedSection
                        ? renderPinnedIds.map((id) => visibleById.get(id)).filter(Boolean) as any[]
                        : []
                      const pinnedSet = new Set(pinnedChats.map((chat) => chat.id))
                      const validChats = sortChatsNewestFirst(
                        visibleChats.filter((chat) => !pinnedSet.has(chat.id)),
                      )
                      const buckets = groupChatsByTime(validChats)
                      const hasVisibleChats = visibleChats.length > 0
                      const groupDefs: Array<[keyof typeof buckets, string]> = [
                        ["today", t("today")],
                        ["yesterday", t("yesterday")],
                        ["last7Days", t("last7Days")],
                        ["older", t("older")],
                      ]

                      const renderChatItem = (chat: any) => {
                        const isEditing = editingChatId === chat.id
                        const { title: displayTitle } = getSidebarChatTitleParts(optimisticUpdates[chat.id] || chat.title)
                        const isTruncated = displayTitle.length > 25
                        const work = chatWork(chat)
                        const workStatus = work.status === "error" && readFailures.includes(work.replyId) ? "idle" : work.status
                        const workTitle =
                          workStatus === "working"
                            ? "Trabajo en progreso"
                            : workStatus === "done"
                              ? "Tarea terminada"
                              : workStatus === "needs_reply"
                                ? "Esperando tu respuesta en el chat"
                                : workStatus === "error"
                                  ? "Tarea con error"
                                  : undefined

                        return (
                          <SidebarMenuItem key={chat.id} className="chat-history-item">
                            <div
                              className="relative flex w-full items-center gap-0.5 group group/chat-row"
                              draggable={!isEditing}
                              onDragStart={(event) => {
                                event.dataTransfer.setData("text/plain", encodeChatFolderDragId(chat.id))
                                event.dataTransfer.effectAllowed = "move"
                              }}
                            >
                              {isEditing ? (
                                <div className="flex-1 flex items-center gap-1.5 px-2 py-1.5 animate-in fade-in-0 slide-in-from-top-1 duration-200">
                                  <Input
                                    ref={editInputRef}
                                    value={editTitle}
                                    onChange={(e) => setEditTitle(e.target.value)}
                                    onKeyDown={(e) => handleEditKeyDown(e, chat.id)}
                                    onBlur={() => handleSaveEdit(chat.id, false)}
                                    aria-label="Nombre del chat"
                                    className="h-7 text-sm flex-1 px-2 py-1"
                                    onClick={(e) => e.stopPropagation()}
                                    autoFocus
                                  />
                                  {/* preventDefault on mousedown keeps focus in the input,
                                      so its onBlur (save) does not run before the click. */}
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    aria-label="Guardar nombre"
                                    className="h-6 w-6 p-0 text-muted-foreground hover:bg-muted hover:text-foreground"
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      handleSaveEdit(chat.id)
                                    }}
                                  >
                                    <Check className="h-3.5 w-3.5" />
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    aria-label="Cancelar cambio de nombre"
                                    className="h-6 w-6 p-0 text-muted-foreground hover:bg-muted hover:text-foreground"
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      handleCancelEdit()
                                    }}
                                  >
                                    <X className="h-3.5 w-3.5" />
                                  </Button>
                                </div>
                              ) : (
                                <>
                                  <SidebarMenuButton
                                        data-chat-row-id={chat.id}
                                        isActive={currentChatId === chat.id && isAgentsHomePath(pathname)}
                                        aria-current={currentChatId === chat.id && isAgentsHomePath(pathname) ? 'page' : undefined}
                                        title={isTruncated ? displayTitle : undefined}
                                        onClick={() => !isEditing && handleChatClick(chat.id)}
                                        className={cn(
                                          "h-8 min-w-0 flex-1 justify-start py-0 pr-1 transition-all",
                                          "focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1",
                                          // On pointer devices «…» floats over this button's
                                          // time slot: the row stays highlighted while the
                                          // pointer is on it and while its menu is open.
                                          "[@media(hover:hover)]:group-hover/chat-row:bg-sidebar-accent [@media(hover:hover)]:group-hover/chat-row:text-sidebar-accent-foreground",
                                          "group-has-[[data-state=open]]/chat-row:bg-sidebar-accent group-has-[[data-state=open]]/chat-row:text-sidebar-accent-foreground",
                                        )}
                                      >
                                          <div className="flex items-center gap-2 min-w-0 flex-1">
                                            {workStatus !== "idle" ? (
                                            <span
                                              data-chat-work-status={workStatus}
                                              className="flex h-5 shrink-0 items-center justify-center"
                                              title={workTitle}
                                            >
                                              {workStatus === "working" ? (
                                                <span
                                                  className="relative flex h-2 w-2"
                                                  aria-label="Trabajo en progreso"
                                                >
                                                  <span className="absolute inline-flex h-full w-full rounded-full bg-zinc-400 motion-safe:animate-ping dark:bg-zinc-300" />
                                                  <span className="relative inline-flex h-2 w-2 rounded-full bg-zinc-900 dark:bg-white" />
                                                </span>
                                              ) : workStatus === "done" ? (
                                                <span
                                                  className="h-2 w-2 rounded-full bg-emerald-500"
                                                  aria-label="Tarea terminada"
                                                />
                                              ) : workStatus === "needs_reply" ? (
                                                <span
                                                  className="flex items-center gap-0.5"
                                                  aria-label="Esperando tu respuesta en el chat"
                                                >
                                                  <span className="h-2 w-2 rounded-full bg-amber-400" />
                                                  <Hand className="h-3.5 w-3.5 text-amber-500" strokeWidth={2.25} />
                                                </span>
                                              ) : workStatus === "error" ? (
                                                <span
                                                  className="h-2 w-2 rounded-full bg-destructive/85"
                                                  aria-label="Tarea con error"
                                                />
                                              ) : null}
                                            </span>
                                            ) : <MessageCircle aria-hidden className="workspace-chat-icon size-4 shrink-0" strokeWidth={1.7} />}
                                            <span className="text-sm flex-1 truncate">
                                              {displayTitle}
                                            </span>
                                            <span className="flex shrink-0 items-center gap-1 text-muted-foreground/55 empty:hidden">
                                              {isChatPinned(chat) && (
                                                <Pin className="h-3 w-3" aria-label="Chat fijado" />
                                              )}
                                              {chatFolders[chat.id] && (
                                                <Folder className="h-3 w-3" aria-label={`Carpeta ${chatFolders[chat.id]}`} />
                                              )}
                                              {scheduledChats[chat.id] && (
                                                <CalendarDays className="h-3 w-3" aria-label="Chat programado" />
                                              )}
                                            </span>
                                            {/* Timestamp fades on row-hover so the 3-dot menu
                                                doesn't fight it for the right slot. tabular-nums
                                                keeps widths aligned between "3h" and "12d".
                                                Lote D · #97 — native title surfaces the absolute
                                                timestamp on hover (e.g. "22/5/2026 4:38"). Using
                                                the native browser tooltip keeps it free of layout
                                                cost and works on touch via long-press. */}
                                            <span
                                              className="min-w-6 text-right text-[11px] text-muted-foreground/60 shrink-0 tabular-nums transition-opacity duration-150 group-hover/chat-row:opacity-0 group-has-[:focus-visible]/chat-row:opacity-0 group-has-[[data-state=open]]/chat-row:opacity-0"
                                              title={(() => {
                                                try {
                                                  const d = new Date(chat.updatedAt)
                                                  return Number.isNaN(d.getTime())
                                                    ? ""
                                                    : d.toLocaleString("es-ES", {
                                                        dateStyle: "medium",
                                                        timeStyle: "short",
                                                      })
                                                } catch { return "" }
                                              })()}
                                            >
                                              {formatChatTimeCompact(chat.updatedAt)}
                                            </span>
                                          </div>
                                  </SidebarMenuButton>
                                  <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                      <Button
                                        variant="ghost"
                                        size="sm"
                                        className={cn(
                                          CHAT_ROW_SLOT,
                                          // Reveal is keyed to hover capability (not width) so touch
                                          // tablets always see it; keyboard focus inside the row and
                                          // an open menu keep it visible on hover devices too.
                                          "opacity-100 text-muted-foreground transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/chat-row:opacity-100 group-has-[:focus-visible]/chat-row:opacity-100 data-[state=open]:opacity-100",
                                          // Pointer devices: float over the time slot (the time
                                          // fades out when «…» appears) so the title gets the
                                          // full row instead of a reserved, mostly empty slot.
                                          "[@media(hover:hover)]:absolute [@media(hover:hover)]:right-0 [@media(hover:hover)]:top-0",
                                        )}
                                        aria-label="Acciones del chat"
                                        onClick={(e) => e.stopPropagation()}
                                      >
                                        <MoreHorizontal className="h-3.5 w-3.5 text-muted-foreground" />
                                      </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent
                                      align="end"
                                      onClick={(e) => e.stopPropagation()}
                                      sideOffset={6}
                                      className={CHAT_ACTION_MENU}
                                    >
                                      <DropdownMenuItem
                                        onSelect={() => { void togglePinnedChat(chat) }}
                                        className={CHAT_ACTION_ITEM}
                                      >
                                        <Pin className={CHAT_ACTION_ICON} />
                                        {isChatPinned(chat) ? "Desfijar chat" : "Fijar chat"}
                                      </DropdownMenuItem>
                                      <DropdownMenuItem
                                        onSelect={() => deferChatMenuAction(() => handleEditClick(chat))}
                                        className={CHAT_ACTION_ITEM}
                                      >
                                        <Edit2 className={CHAT_ACTION_ICON} />
                                        Editar
                                      </DropdownMenuItem>
                                      <DropdownMenuSub>
                                        <DropdownMenuSubTrigger className={CHAT_ACTION_ITEM}>
                                          <Folder className={CHAT_ACTION_ICON} />
                                          Mover a carpeta
                                        </DropdownMenuSubTrigger>
                                        <DropdownMenuPortal>
                                          <DropdownMenuSubContent className={CHAT_ACTION_SUBMENU}>
                                            {moveMenuFolders.map((folder) => (
                                              <DropdownMenuItem
                                                key={folder}
                                                onSelect={() => moveChatToFolder(chat, folder)}
                                                className={CHAT_ACTION_ITEM}
                                              >
                                                <Folder className={CHAT_ACTION_ICON} />
                                                {folder}
                                                {chatFolders[chat.id] === folder && <Check className="ml-auto h-3.5 w-3.5" />}
                                              </DropdownMenuItem>
                                            ))}
                                            <DropdownMenuSeparator className={CHAT_ACTION_SEP} />
                                            <DropdownMenuItem
                                              onSelect={() => deferChatMenuAction(() => openCreateFolderDialog(chat))}
                                              className={CHAT_ACTION_ITEM}
                                            >
                                              <Plus className={CHAT_ACTION_ICON} />
                                              Nueva carpeta...
                                            </DropdownMenuItem>
                                            {chatFolders[chat.id] && (
                                              <DropdownMenuItem
                                                onSelect={() => moveChatToFolder(chat, null)}
                                                className={CHAT_ACTION_ITEM}
                                              >
                                                <X className={CHAT_ACTION_ICON} />
                                                Quitar de carpeta
                                              </DropdownMenuItem>
                                            )}
                                          </DropdownMenuSubContent>
                                        </DropdownMenuPortal>
                                      </DropdownMenuSub>
                                      <DropdownMenuItem
                                        onSelect={() => { void downloadChatExport(chat) }}
                                        className={CHAT_ACTION_ITEM}
                                      >
                                        <Download className={CHAT_ACTION_ICON} />
                                        Descargar
                                      </DropdownMenuItem>
                                      <DropdownMenuItem
                                        onSelect={() => deferChatMenuAction(() => openScheduleDialog(chat))}
                                        className={CHAT_ACTION_ITEM}
                                      >
                                        <CalendarDays className={CHAT_ACTION_ICON} />
                                        Programar
                                      </DropdownMenuItem>
                                      <DropdownMenuSeparator className={CHAT_ACTION_SEP} />
                                      <DropdownMenuItem
                                        onSelect={() => { void archiveChat(chat) }}
                                        className={CHAT_ACTION_ITEM}
                                      >
                                        <Archive className={CHAT_ACTION_ICON} />
                                        Archivar
                                      </DropdownMenuItem>
                                      <DropdownMenuItem
                                        onSelect={() => hideChatLocally(chat)}
                                        className={CHAT_ACTION_ITEM}
                                      >
                                        <EyeOff className={CHAT_ACTION_ICON} />
                                        Ocultar
                                      </DropdownMenuItem>
                                      <DropdownMenuSeparator className={CHAT_ACTION_SEP} />
                                      <DropdownMenuItem
                                        onSelect={() => deferChatMenuAction(() => requestDeleteChat(chat, displayTitle))}
                                        onClick={() => deferChatMenuAction(() => requestDeleteChat(chat, displayTitle))}
                                        className={cn(
                                          CHAT_ACTION_ITEM,
                                          "text-red-600 focus:bg-red-500/10 focus:text-red-700 data-[highlighted]:bg-red-500/10 data-[highlighted]:text-red-700 dark:text-red-400 dark:focus:text-red-300 dark:data-[highlighted]:text-red-300",
                                        )}
                                      >
                                        <Trash2 className={CHAT_ACTION_ICON} />
                                        Eliminar
                                      </DropdownMenuItem>
                                    </DropdownMenuContent>
                                  </DropdownMenu>
                                </>
                              )}
                            </div>
                          </SidebarMenuItem>
                        )
                      }

                      // Static date separators — they only label/count each
                      // bucket now. Collapsing happens once at the "Recent
                      // chats" header, so these are no longer interactive.
                      // The label starts where the chat titles start (the row
                      // button's 8px padding) and the count's right edge sits on
                      // the times column: 4px from the row edge on pointer devices
                      // (where «…» floats over the time), 38px on touch devices
                      // (where «…» keeps its own 32px slot + 2px gap).
                      const renderChatGroupHeader = (label: string, count: number) => (
                        <div className="flex w-full items-center gap-1 pl-2 pr-[38px] pt-4 pb-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-neutral-600 dark:text-neutral-300 select-none [@media(hover:hover)]:pr-1">
                          <span className="truncate">{label}</span>
                          <span className="ml-auto rounded-full bg-muted/70 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-neutral-600 dark:text-neutral-300">
                            {count}
                          </span>
                        </div>
                      )

                      if (!hasVisibleChats && searchingOlderChats) {
                        return (
                          <div className="flex items-center justify-center gap-2 px-3 py-5 text-xs text-muted-foreground">
                            <ThinkingIndicator size="xs" />
                            Buscando en chats anteriores…
                          </div>
                        )
                      }

                      if (!hasVisibleChats) {
                        return (
                          <div className="px-3 py-5 text-center">
                            <p className="text-sm font-medium text-foreground/80">
                              {selectedFolder ? "Esta carpeta está vacía" : "Ningún chat coincide"}
                            </p>
                            <p className="mt-1 text-xs text-muted-foreground">
                              {selectedFolder
                                ? "Envía una conversación o arrástrala aquí."
                                : "Prueba otro filtro o busca en todo el historial."}
                            </p>
                            {selectedFolder ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="mt-3"
                                onClick={() => openSendChatToFolderDialog(selectedFolder)}
                              >
                                Enviar conversación
                              </Button>
                            ) : null}
                          </div>
                        )
                      }

                      return (
                        <>
                          {pinnedChats.length > 0 && (
                            <React.Fragment key="pinned">
                              {renderChatGroupHeader("Fijados", pinnedChats.length)}
                              <SidebarMenu role="list" className="gap-0" aria-label="Fijados">
                                {pinnedChats.map(renderChatItem)}
                              </SidebarMenu>
                            </React.Fragment>
                          )}
                          {chatGroupBy === "none"
                            ? (
                              <SidebarMenu role="list" className="gap-0" aria-label={selectedFolder || t("recentChats")}>
                                {validChats.map(renderChatItem)}
                              </SidebarMenu>
                            )
                            : groupDefs.map(([key, label]) => {
                              const items = buckets[key]
                              if (items.length === 0) return null
                              return (
                                <React.Fragment key={key}>
                                  {renderChatGroupHeader(label, items.length)}
                                  <SidebarMenu role="list" className="gap-0" aria-label={label}>
                                    {items.map(renderChatItem)}
                                  </SidebarMenu>
                                </React.Fragment>
                              )
                            })}
                        </>
                      )
                    })()}

                    {/* Loading indicator at the bottom */}
                    {isLoadingMore && (
                      <div>
                        <div className="flex items-center justify-center py-3">
                          <ThinkingIndicator size="sm" className="mr-2" />
                          <span className="text-xs text-muted-foreground">{t("loadingMoreChats")}</span>
                        </div>
                      </div>
                    )}

                    {/* Load more button (manual trigger) */}
                    {hasMoreChats && !isLoadingMore && chats.length >= 20 && (
                      <div>
                        <Button
                          variant="ghost"
                          onClick={handleLoadMore}
                          className="w-full justify-center text-xs text-muted-foreground py-2 h-8 hover:bg-accent hover:text-accent-foreground"
                        >
                          <ChevronDown className="h-3 w-3 mr-1" />
                          {t("loadMoreChats")}
                        </Button>
                      </div>
                    )}

                    {/* End of chats indicator */}
                    {!hasMoreChats && !isLoadingMore && chats.length >= 20 && (
                      <div>
                        <div className="text-center py-2 text-xs text-muted-foreground">
                          {t("allChatsLoaded")}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>
        </>
      )}

      <SidebarFooter className="border-t border-border/40 p-2">
        {/* Guest preview (public home): the user menu makes no sense
            without a session — offer the way in instead. */}
        {!user ? (
          <div className={cn("flex flex-col gap-1.5 p-1", state === "closed" && "items-center")}>
            <Button
              size="sm"
              onClick={() => router.push("/auth/login")}
              className={cn("w-full rounded-xl text-[13px] font-semibold", state === "closed" && "h-8 w-8 p-0")}
              title="Iniciar sesión"
            >
              {state === "closed" ? <User className="h-4 w-4" /> : "Iniciar sesión"}
            </Button>
            {state === "open" && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => router.push("/auth/register")}
                className="w-full rounded-xl text-[13px] font-semibold"
              >
                Registrarse gratis
              </Button>
            )}
          </div>
        ) : (
        <SidebarMenu>
          <SidebarMenuItem>
            <div className="flex items-center w-full">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <SidebarMenuButton className="group/user flex-1 justify-start h-auto py-3">
                    <Avatar
                      className={cn(
                        "ring-2 ring-primary/0 transition-all duration-200 group-hover/user:ring-primary/40",
                        state === "closed" && "hidden" ? "h-6 w-6" : "h-9 w-9",
                      )}
                    >
                      {/* No placeholder image: without a photo Radix renders the initials. */}
                      <AvatarImage src={user?.avatar || undefined} />
                      <AvatarFallback>
                        {(user?.name || user?.email || "")
                          .split(/\s+/)
                          .filter(Boolean)
                          .slice(0, 2)
                          .map((n) => n[0])
                          .join("")
                          .toUpperCase() || "U"}
                      </AvatarFallback>
                    </Avatar>
                    <div
                      className={cn(
                        "flex flex-col items-start min-w-0 flex-1 ml-2",
                        state === "closed" && "hidden"
                      )}
                    >
                      <span className="text-sm font-medium truncate">
                        {user?.name || user?.email?.split("@")[0] || "Cuenta"}
                      </span>
                      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <span className="truncate">
                          {user?.isSuperAdmin ? t("superAdministrator") : user?.isAdmin ? t("administrator") : isPaidPlanCode(user?.plan) ? planDisplayName(user?.plan) : t("freePlan")}
                        </span>
                        <CreditsBadge />
                      </span>
                    </div>
                  </SidebarMenuButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  side="top"
                  sideOffset={12}
                  className={cn(
                    // Liquid-glass surface — CSS variables auto-switch per theme
                    "w-64 overflow-hidden rounded-2xl p-1.5",
                    "border border-border/50 bg-popover/75 backdrop-blur-2xl backdrop-saturate-150",
                    // Outer ambient shadow + inner top highlight
                    "shadow-[0_12px_48px_-12px_rgba(0,0,0,0.22),inset_0_1px_0_0_rgba(255,255,255,0.55)]",
                    "dark:shadow-[0_12px_48px_-12px_rgba(0,0,0,0.55),inset_0_1px_0_0_rgba(255,255,255,0.08)]",
                  )}
                >
                  {user?.email && (
                    <DropdownMenuLabel className="px-2.5 py-2">
                      <div className="text-[13px] font-medium text-foreground truncate">{user?.name || "Cuenta"}</div>
                      <div className="text-[12px] font-normal text-muted-foreground truncate">{user.email}</div>
                    </DropdownMenuLabel>
                  )}
                  <DropdownMenuSeparator className={LG_SEP} />
                  <DropdownMenuItem
                    onClick={() => navigate("/profile")}
                    onPointerEnter={() => prefetchOnHover("/profile")}
                    onFocus={() => prefetchOnHover("/profile")}
                    className={LG_ITEM}
                  >
                    <User className="mr-2 h-4 w-4" />
                    {t("profile")}
                  </DropdownMenuItem>

                  <DropdownMenuItem
                    onClick={() => navigate("/billing")}
                    onPointerEnter={() => prefetchOnHover("/billing")}
                    onFocus={() => prefetchOnHover("/billing")}
                    className={LG_ITEM}
                  >
                    <CreditCard className="mr-2 h-4 w-4" />
                    {t("billing")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={(e) => {
                      // Open the floating settings modal instead of navigating.
                      // Defer so the dropdown finishes closing before the dialog
                      // grabs focus (avoids a Radix focus-trap race).
                      e.preventDefault()
                      if (isMobile) setOpenMobile(false)
                      setTimeout(() => openSettings("general"), 0)
                    }}
                    onPointerEnter={() => { void loadSettingsDialog() }}
                    onFocus={() => { void loadSettingsDialog() }}
                    className={LG_ITEM}
                  >
                    <Settings className="mr-2 h-4 w-4" />
                    {t("settings")}
                    <DropdownMenuShortcut>⌘,</DropdownMenuShortcut>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => navigate("/privacy-policy")}
                    onMouseEnter={() => prefetchOnHover("/privacy-policy")}
                    className={LG_ITEM}
                  >
                    <Shield className="mr-2 h-4 w-4" />
                    {t("privacyPolicy")}
                  </DropdownMenuItem>
                  {(user?.isAdmin || user?.isSuperAdmin) && (
                    <>
                      <DropdownMenuSeparator className={LG_SEP} />
                      <DropdownMenuItem
                        onClick={() => navigate("/admin")}
                        onMouseEnter={() => prefetchOnHover("/admin")}
                        className={LG_ITEM}
                      >
                        <Settings className="mr-2 h-4 w-4" />
                        {t("adminPanel")}
                      </DropdownMenuItem>
                    </>
                  )}
                  {/* Hidden return option for super admin accessing other accounts */}
                  {typeof window !== "undefined" && localStorage.getItem('superadmin-return-data') && (
                    <>
                      <DropdownMenuSeparator className={LG_SEP} />
                      <DropdownMenuItem
                        onClick={async () => {
                          const returnData = localStorage.getItem('superadmin-return-data')
                          if (returnData) {
                            const { originalToken } = JSON.parse(returnData)
                            if (originalToken) {
                              localStorage.setItem('auth-token', originalToken)
                              localStorage.removeItem('superadmin-return-data')
                              window.location.href = '/super-admin'
                            }
                          }
                        }}
                        className={cn(LG_ITEM, "text-orange-600")}
                      >
                        <Shield className="mr-2 h-4 w-4" />
                        {t("returnToSuperAdmin")}
                      </DropdownMenuItem>
                    </>
                  )}
                  <DropdownMenuSeparator className={LG_SEP} />
                  <DropdownMenuItem
                    className={cn(LG_ITEM, "text-red-600 focus:text-red-600 data-[highlighted]:text-red-600")}
                    onClick={handleLogout}
                  >
                    <LogOut className="mr-2 h-4 w-4" />
                    {t("logout")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              {/* Upgrade button for FREE users or users approaching limit - only visible when sidebar is open */}
              {shouldShowUpgrade && state === "open" && (
                <Button
                  onClick={handleUpgradeClick}
                  size="sm"
                  variant={usagePercentage >= 90 ? "destructive" : "outline"}
                  className={`ml-2 h-7 px-2 text-xs ${usagePercentage >= 90
                    ? ""
                    : "border-primary text-primary hover:bg-primary hover:text-primary-foreground"
                    }`}
                >
                  <Crown className="h-3 w-3 mr-1" />
                  {usagePercentage >= 90 ? t("upgradeNow") : t("upgrade")}
                </Button>
              )}
            </div>
          </SidebarMenuItem>
        </SidebarMenu>
        )}
      </SidebarFooter>

      {/* Shared Upgrade modal */}
      <UpgradeModal
        open={upgradeOpen}
        onOpenChange={setUpgradeOpen}
        user={user}
      />

      {workOwner && workOwner === user?.id &&
        <ChatWorkSummary owner={workOwner} threads={sidebarVisibleChats} close={dismissWork}
          more={hasMoreChats && pagination && loadMoreChats
            ? { busy: isLoadingChats || isLoadingMore, load: loadMoreChats } : undefined}
          restoreFocus={() => workTrigger.current?.focus()} openChat={handleChatClick} />}

      {/* Chat Search Dialog */}
      <ChatSearchDialog
        open={searchOpen}
        onOpenChange={(open) => {
          setSearchOpen(open)
          if (!open && isMobile) setOpenMobile(false)
        }}
      />

      {/* Floating settings modal (Claude-style) — opened from the user menu */}
      {settingsEverOpened && (
        <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} initialSection={settingsSection} />
      )}

      {/* #44 — Confirmación accesible de borrado de chat. Sustituye al
          window.confirm() nativo: foco teclado correcto, ESC y click
          fuera para cancelar, botón rojo destacado, texto en español. */}
      <AlertDialog
        open={Boolean(chatPendingDelete)}
        onOpenChange={(open) => {
          if (!open && !deletingChatId) setChatPendingDelete(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Eliminar chat</AlertDialogTitle>
            <AlertDialogDescription>
              ¿Seguro que quieres eliminar <span className="font-medium text-foreground">“{chatPendingDelete?.title}”</span>?
              Esta acción no se puede deshacer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(deletingChatId)}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 text-white hover:bg-red-700 focus-visible:ring-red-500/50"
              disabled={Boolean(deletingChatId)}
              onClick={(event) => {
                event.preventDefault()
                void confirmDeleteChat()
              }}
            >
              {deletingChatId ? (
                <>
                  <ThinkingIndicator size="sm" className="mr-2" />
                  Eliminando
                </>
              ) : (
                "Eliminar"
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog
        open={Boolean(scheduleTarget)}
        onOpenChange={(open) => {
          if (open) return
          setScheduleTarget(null)
          setScheduleAt("")
          setScheduleNote("")
        }}
      >
        <DialogContent className="max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle>Programar chat</DialogTitle>
            <DialogDescription className="line-clamp-2">
              {scheduleTarget?.title || "Selecciona una fecha y hora para este chat."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor="schedule-chat-at">
                Fecha y hora
              </label>
              <Input
                id="schedule-chat-at"
                type="datetime-local"
                value={scheduleAt}
                onChange={(event) => setScheduleAt(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor="schedule-chat-note">
                Nota opcional
              </label>
              <Textarea
                id="schedule-chat-note"
                value={scheduleNote}
                onChange={(event) => setScheduleNote(event.target.value)}
                placeholder="Agregar una indicación o recordatorio"
                className="min-h-24 resize-none"
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setScheduleTarget(null)
                setScheduleAt("")
                setScheduleNote("")
              }}
            >
              Cancelar
            </Button>
            <Button type="button" onClick={saveScheduledChat}>
              Programar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={folderDialogOpen}
        onOpenChange={(open) => {
          if (open) setFolderDialogOpen(true)
          else closeFolderDialog()
        }}
      >
        <DialogContent className="max-w-sm rounded-2xl">
          <DialogHeader>
            <DialogTitle>{folderDialogRenameFrom ? "Renombrar carpeta" : "Nueva carpeta"}</DialogTitle>
            <DialogDescription>
              {folderDialogRenameFrom
                ? "El nombre se actualiza en todos los chats de esta carpeta."
                : folderDialogChat
                  ? `Mueve “${folderDialogChat.title || "este chat"}” a una carpeta nueva.`
                  : "Organiza chats recientes en carpetas."}
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              submitFolderDialog()
            }}
            className="space-y-3"
          >
            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor="sidebar-new-folder-name">
                Nombre de la carpeta
              </label>
              <Input
                id="sidebar-new-folder-name"
                value={folderDialogName}
                onChange={(event) => setFolderDialogName(event.target.value)}
                placeholder="Ej. Clientes"
                autoFocus
                maxLength={60}
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={closeFolderDialog}>
                Cancelar
              </Button>
              <Button type="submit">
                {folderDialogRenameFrom ? "Guardar" : "Crear"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(sendChatFolder)}
        onOpenChange={(open) => {
          if (!open) closeSendChatToFolderDialog()
        }}
      >
        <DialogContent className="max-w-sm rounded-2xl">
          <DialogHeader>
            <DialogTitle>Enviar conversación</DialogTitle>
            <DialogDescription>
              {sendChatFolder
                ? `Elige un chat para enviarlo a “${sendChatFolder}”.`
                : "Elige un chat para enviarlo a una carpeta."}
            </DialogDescription>
          </DialogHeader>
          <Input
            value={sendChatQuery}
            onChange={(event) => setSendChatQuery(event.target.value)}
            placeholder="Buscar conversación"
            aria-label="Buscar conversación"
          />
          <div className="max-h-64 overflow-y-auto rounded-lg border border-border/60">
            {sendableChatsForFolder.length === 0 ? (
              <p className="px-3 py-4 text-center text-sm text-muted-foreground">
                No hay más conversaciones para enviar.
              </p>
            ) : (
              sendableChatsForFolder.slice(0, 40).map((chat: any) => {
                const title = getSidebarChatTitleParts(optimisticUpdates[chat.id] || chat.title).title
                return (
                  <button
                    key={chat.id}
                    type="button"
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted/70"
                    onClick={() => {
                      moveChatToFolder(chat, sendChatFolder)
                      closeSendChatToFolderDialog()
                    }}
                  >
                    <MessageSquare className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">{title || "Chat"}</span>
                  </button>
                )
              })
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeSendChatToFolderDialog}>
              Cerrar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Sidebar>
  )
}
