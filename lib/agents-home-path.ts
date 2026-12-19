/**
 * Product noun is «agentes», not «chat». Canonical home is `/agentes`
 * (same chrome as the former /chat surface). `/chat` and authenticated
 * `/` only redirect here.
 */

export const AGENTS_HOME_PATH = "/agentes"

const HOME_ALIASES = new Set(["/agentes", "/chat"])

export function normalizePathname(pathname: string | null | undefined): string {
  if (!pathname) return AGENTS_HOME_PATH
  const clean = String(pathname).split("?")[0].split("#")[0]
  if (clean.length > 1 && clean.endsWith("/")) return clean.slice(0, -1)
  return clean || AGENTS_HOME_PATH
}

export function isAgentsHomePath(pathname: string | null | undefined): boolean {
  const clean = normalizePathname(pathname)
  if (HOME_ALIASES.has(clean)) return true
  return clean.startsWith("/agentes/") || clean.startsWith("/chat/")
}

function firstSearchValue(
  search: string | URLSearchParams | null | undefined,
  key: string,
): string {
  if (search instanceof URLSearchParams) return String(search.get(key) || "").trim()
  const raw = String(search || "").replace(/^\?/, "")
  if (!raw) return ""
  return String(new URLSearchParams(raw).get(key) || "").trim()
}

export function conversationIdFromPath(pathname: string | null | undefined): string {
  const clean = normalizePathname(pathname)
  for (const prefix of ["/agentes/", "/chat/"] as const) {
    if (!clean.startsWith(prefix)) continue
    const rest = clean.slice(prefix.length)
    const id = rest.split("/")[0]
    if (!id || id === "pending") return ""
    try {
      return decodeURIComponent(id)
    } catch {
      return id
    }
  }
  return ""
}

export function conversationIdFromLocation(
  pathname?: string | null,
  search?: string | URLSearchParams | null,
): string {
  const fromQuery = firstSearchValue(search, "id")
  if (fromQuery && fromQuery !== "pending") return fromQuery
  return conversationIdFromPath(pathname)
}

export function agentsHomeHref(
  query?: string | URLSearchParams | null,
  hash?: string | null,
  conversationId?: string | null,
): string {
  const params = query instanceof URLSearchParams
    ? new URLSearchParams(query.toString())
    : new URLSearchParams(String(query || "").replace(/^\?/, ""))
  const pathId = String(conversationId || "").trim()
  if (pathId && pathId !== "pending") {
    params.delete("id")
    const qs = params.toString()
    const rawHash = String(hash || "")
    const h = !rawHash ? "" : rawHash.startsWith("#") ? rawHash : `#${rawHash}`
    return `${AGENTS_HOME_PATH}/${encodeURIComponent(pathId)}${qs ? `?${qs}` : ""}${h}`
  }
  const qs = params.toString()
  const rawHash = String(hash || "")
  const h = !rawHash ? "" : rawHash.startsWith("#") ? rawHash : `#${rawHash}`
  return `${qs ? `${AGENTS_HOME_PATH}?${qs}` : AGENTS_HOME_PATH}${h}`
}

export function isPersistableConversationId(chatId: string | null | undefined): boolean {
  const id = String(chatId || "").trim()
  return Boolean(id && id !== "pending" && !id.startsWith("temp-chat-"))
}

/**
 * Compute the canonical `/agentes/<id>` (or `/agentes`) URL when already on an
 * agents-home route. Returns `null` outside `/agentes*` or when the address bar
 * already matches the target conversation, avoiding redundant history writes.
 */
export function resolveAgentsConversationUrl(
  pathname: string | null | undefined,
  search: string | URLSearchParams | null | undefined,
  hash: string | null | undefined,
  chatId: string | null | undefined,
): string | null {
  if (!isAgentsHomePath(pathname)) return null
  const currentId = conversationIdFromLocation(pathname, search)
  const targetId = isPersistableConversationId(chatId) ? String(chatId).trim() : ""

  const params = search instanceof URLSearchParams
    ? new URLSearchParams(search.toString())
    : new URLSearchParams(String(search || "").replace(/^\?/, ""))
  const hadQueryId = params.has("id")
  params.delete("id")

  const cleanPath = normalizePathname(pathname)
  const rawSearch = search instanceof URLSearchParams
    ? (search.toString() ? `?${search.toString()}` : "")
    : String(search || "")
  const rawHash = String(hash || "")

  if (!targetId) {
    if (!currentId && !hadQueryId && cleanPath === AGENTS_HOME_PATH) return null
    return agentsHomeHref(params, rawHash || null, null)
  }

  const targetHref = agentsHomeHref(params, rawHash || null, targetId)
  const currentHref = `${cleanPath}${rawSearch}${rawHash}`
  if (currentId === targetId && !hadQueryId && currentHref === targetHref) return null
  return targetHref
}

export const AGENTS_NEW_CHAT_HISTORY_FLAG = "__siraAgentsNewChat"

export function isAgentsNewChatHistoryState(state: unknown): boolean {
  return Boolean(
    state
    && typeof state === "object"
    && !Array.isArray(state)
    && (state as Record<string, unknown>)[AGENTS_NEW_CHAT_HISTORY_FLAG] === true,
  )
}

function buildAgentsHistoryState(baseState: unknown, targetChatId: string | null | undefined): unknown {
  const isNewChat = !isPersistableConversationId(targetChatId)
  if (baseState && typeof baseState === "object" && !Array.isArray(baseState)) {
    const next = { ...(baseState as Record<string, unknown>) }
    if (isNewChat) {
      next[AGENTS_NEW_CHAT_HISTORY_FLAG] = true
    } else {
      delete next[AGENTS_NEW_CHAT_HISTORY_FLAG]
    }
    return next
  }
  return isNewChat ? { [AGENTS_NEW_CHAT_HISTORY_FLAG]: true } : baseState
}

/**
 * Tag the current `/agentes` base history entry as an explicit empty new-chat
 * entry without pushing a duplicate history record. Preserves Next.js internal
 * history state fields so Back/Forward returns cleanly to `/agentes`.
 */
export function markAgentsNewChatHistoryState(
  options: { win?: Pick<Window, "location" | "history"> } = {},
): boolean {
  const win = options.win ?? (typeof window !== "undefined" ? window : undefined)
  if (!win?.location || !win?.history) return false
  if (!isAgentsHomePath(win.location.pathname)) return false
  if (conversationIdFromLocation(win.location.pathname, win.location.search)) return false
  if (isAgentsNewChatHistoryState(win.history.state)) return false
  try {
    const currentHref = `${win.location.pathname}${win.location.search || ""}${win.location.hash || ""}`
    win.history.replaceState(buildAgentsHistoryState(win.history.state, null), "", currentHref)
    return true
  } catch {
    return false
  }
}

export type AgentsBaseRouteDecision =
  | "clear_to_new"
  | "restore_saved"
  | "sync_open_chat"
  | "noop"

/**
 * Pure routing decision for the base `/agentes` route (no conversation id in
 * pathname or `?id=`). Guarantees Back/Forward or remount onto an explicit new-
 * chat `/agentes` entry stays on an empty new chat instead of bouncing back to
 * the previous conversation, while preserving pending sends and cold-open
 * restoration.
 */
export function resolveAgentsBaseRouteDecision(input: {
  pathname: string | null | undefined
  search?: string | URLSearchParams | null
  historyState: unknown
  openChatId: string | null | undefined
  savedChatId: string | null | undefined
  pendingUrlChatId: string | null | undefined
  chatCreationInitiated: boolean
  isNewChatPending?: boolean
  isInitialMount?: boolean
  fromPopState?: boolean
  suppressSavedRestore?: boolean
}): AgentsBaseRouteDecision {
  if (!isAgentsHomePath(input.pathname)) return "noop"
  if (conversationIdFromLocation(input.pathname, input.search)) return "noop"
  if (input.pendingUrlChatId || input.chatCreationInitiated || input.isNewChatPending) {
    return "noop"
  }
  const openId = String(input.openChatId || "").trim()
  if (openId.startsWith("temp-chat-")) {
    return "noop"
  }
  const explicitNewHistoryEntry = isAgentsNewChatHistoryState(input.historyState)
  if (input.fromPopState) {
    return "clear_to_new"
  }
  if (explicitNewHistoryEntry) {
    // On remount (e.g. Next.js switching from /agentes/[id] back to /agentes on
    // Forward/Back), ChatProvider may still hold the previous conversation id.
    // Clear it back to an empty new chat instead of bouncing the URL.
    if (input.isInitialMount && isPersistableConversationId(openId)) {
      return "clear_to_new"
    }
    if (!openId) {
      return "noop"
    }
  }
  if (isPersistableConversationId(openId)) {
    return "sync_open_chat"
  }
  if (input.suppressSavedRestore) {
    return "noop"
  }
  if (isPersistableConversationId(input.savedChatId)) {
    return "restore_saved"
  }
  return "noop"
}

/**
 * Keep the browser address bar aligned with the active conversation on
 * `/agentes*` without remounting the chat surface or interrupting active runs.
 */
export function syncAgentsConversationUrl(
  chatId: string | null | undefined,
  options: { replace?: boolean; win?: Pick<Window, "location" | "history"> } = {},
): string | null {
  const win = options.win ?? (typeof window !== "undefined" ? window : undefined)
  if (!win?.location || !win?.history) return null
  const nextHref = resolveAgentsConversationUrl(
    win.location.pathname,
    win.location.search,
    win.location.hash,
    chatId,
  )
  if (!nextHref) {
    if (!isPersistableConversationId(chatId)) {
      markAgentsNewChatHistoryState({ win })
    }
    return null
  }
  const nextState = buildAgentsHistoryState(win.history.state, chatId)
  try {
    if (options.replace) {
      win.history.replaceState(nextState, "", nextHref)
    } else {
      win.history.pushState(nextState, "", nextHref)
    }
    return nextHref
  } catch {
    return null
  }
}

export function chatSearchToAgentsHome(
  search: string | URLSearchParams | null | undefined,
  hash?: string | null,
  pathname?: string | null,
): string {
  const pathId = conversationIdFromPath(pathname)
  const queryId = firstSearchValue(search, "id")
  return agentsHomeHref(search, hash, queryId ? null : pathId || null)
}

/** Post-login destination. Authenticated `/` is not a second chat copy. */
export function postAuthAgentsHref(next?: string | null): string {
  const value = String(next || "").trim()
  if (!value || !value.startsWith("/") || value.startsWith("//")) return AGENTS_HOME_PATH
  try {
    const url = new URL(value, "https://siragpt.local")
    if (url.pathname.startsWith("/api") || url.pathname.startsWith("/auth")) return AGENTS_HOME_PATH
    if (url.pathname === "/code" || url.pathname.startsWith("/code/")) {
      return chatSearchToAgentsHome(url.search, url.hash)
    }
    if (url.pathname === "/" || isAgentsHomePath(url.pathname)) {
      return chatSearchToAgentsHome(url.search, url.hash, url.pathname)
    }
    return `${url.pathname}${url.search}${url.hash}` || AGENTS_HOME_PATH
  } catch {
    return AGENTS_HOME_PATH
  }
}
