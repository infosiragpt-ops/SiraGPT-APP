import { authenticatedFetch } from "@/lib/authenticated-fetch"
import { getSameOriginApiBaseUrl } from "@/lib/api-base-url"
import { sanitizeNavigateUrl } from "@/lib/computer-navigate"
import { browserSourceAddress } from "@/lib/chat/browser-reader"

export { browserUrlFromPrompt, DEFAULT_BROWSER_HOME } from "@/lib/computer-navigate"

function apiRoot() {
  return getSameOriginApiBaseUrl().replace(/\/+$/, "")
}

function authHeaders(): Record<string, string> {
  const token = typeof window !== "undefined" ? localStorage.getItem("auth-token") : null
  return {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }
}

export async function ensureComputerSession(conversationId?: string | null): Promise<void> {
  const chatId = String(conversationId || "").trim()
  const qs = chatId ? `?conversationId=${encodeURIComponent(chatId)}` : ""
  const res = await authenticatedFetch(`${apiRoot()}/agent-computer/sessions${qs}`, {
    method: "POST",
    credentials: "include",
    headers: authHeaders(),
    body: chatId ? JSON.stringify({ conversationId: chatId }) : undefined,
    signal: AbortSignal.timeout(60_000),
  })
  if (res.status === 409 && !chatId) return
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { message?: string; error?: string }
    throw new Error(body.message || body.error || "No se pudo abrir el navegador.")
  }
}

export async function postComputerNavigate(
  conversationId: string | null | undefined,
  rawUrl: string,
  tabId?: string,
  sessionId?: string,
): Promise<string> {
  const parsed = sanitizeNavigateUrl(rawUrl)
  if (!parsed.ok) throw new Error(parsed.error)
  const chatId = String(conversationId || "").trim()
  if (!sessionId) await ensureComputerSession(chatId || null)
  const res = await authenticatedFetch(`${apiRoot()}/agent-computer/navigate`, {
    method: "POST",
    credentials: "include",
    headers: authHeaders(),
    body: JSON.stringify({
      url: parsed.url,
      ...(tabId ? { tabId } : {}),
      ...(sessionId ? { sessionId } : {}),
      ...(chatId ? { conversationId: chatId } : {}),
    }),
    signal: AbortSignal.timeout(30_000),
  })
  const body = await res.json().catch(() => ({})) as { message?: string; error?: string; ok?: boolean; url?: unknown; sessionId?: unknown; conversationId?: unknown; conversationBound?: unknown } | null
  if (!res.ok || body?.ok !== true) {
    throw new Error(body?.message || body?.error || "No se pudo abrir la página")
  }
  if (sessionId && (body.sessionId !== sessionId || body.conversationId !== (chatId || null) || body.conversationBound !== Boolean(chatId))) {
    throw new Error("No se pudo confirmar la página en esta computadora.")
  }
  const actual = sanitizeNavigateUrl(body.url)
  if (!actual.ok || typeof body.url !== "string" || !/^https?:\/\//i.test(body.url)) {
    throw new Error("No se pudo confirmar la página abierta. Inténtalo de nuevo.")
  }
  // The navigation service already brought the selected page to the front.
  // Focusing the first browser window here can hide that page with an old tab.
  return actual.url
}

export type ComputerBrowserTab = { id: string; title: string; url: string }
export type ComputerBrowserState = {
  tabs: ComputerBrowserTab[]
  activeTabId: string | null
  canCreateTab?: boolean
  canGoBack: boolean
  canGoForward: boolean
  presentation: "embedded" | "desktop"
  viewport: { width: number; height: number } | null
}
export type ComputerBrowserAction = {
  type: "browser_tab_create" | "browser_tab_select" | "browser_tab_close" | "browser_back" | "browser_forward" | "browser_reload" | "browser_present" | "browser_restore" | "browser_resize"
  tabId?: string
  width?: number
  height?: number
}

function confirmedBrowser(body: unknown, chatId: string, sessionId: string): ComputerBrowserState {
  const value = body as Record<string, any> | null
  const state = value?.browser
  if (value?.ok !== true || value.sessionId !== sessionId || value.conversationId !== (chatId || null)
    || value.conversationBound !== Boolean(chatId) || !state || !Array.isArray(state.tabs)
    || !state.tabs.every((tab: any) => typeof tab?.id === "string" && tab.id.length > 0 && typeof tab.title === "string" && typeof tab.url === "string")
    || new Set(state.tabs.map((tab: ComputerBrowserTab) => tab.id)).size !== state.tabs.length
    || !(state.activeTabId === null || typeof state.activeTabId === "string")
    || (state.activeTabId !== null && !state.tabs.some((tab: ComputerBrowserTab) => tab.id === state.activeTabId))
    || (state.canCreateTab !== undefined && typeof state.canCreateTab !== "boolean")
    || typeof state.canGoBack !== "boolean" || typeof state.canGoForward !== "boolean"
    || !["embedded", "desktop"].includes(state.presentation)
    || !(state.viewport === null || (Number.isInteger(state.viewport?.width) && Number.isInteger(state.viewport?.height)
      && state.viewport.width > 0 && state.viewport.height > 0))) {
    throw new Error("No se pudo confirmar el estado del navegador. Inténtalo de nuevo.")
  }
  // Older servers had a 128-target viewport but did not announce capacity.
  // Newer deployments own their limit and may report it before 128 visible tabs.
  if (state.canCreateTab === undefined && state.tabs.length >= 128) return { ...state, canCreateTab: false }
  return state as ComputerBrowserState
}

export async function readComputerBrowser(conversationId: string, sessionId: string, signal?: AbortSignal): Promise<ComputerBrowserState> {
  if (!sessionId.trim()) throw new Error("La computadora aún no está disponible.")
  const qs = new URLSearchParams({ ...(conversationId ? { conversationId } : {}), sessionId, browser: "1" })
  const response = await authenticatedFetch(`${apiRoot()}/agent-computer/activity?${qs}`, {
    credentials: "include", headers: authHeaders(), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error("No se pudo consultar el navegador. Inténtalo de nuevo.")
  return confirmedBrowser(await response.json().catch(() => null), conversationId, sessionId)
}

export async function actComputerBrowser(conversationId: string, sessionId: string, action: ComputerBrowserAction, signal?: AbortSignal): Promise<ComputerBrowserState> {
  if (!sessionId.trim()) throw new Error("La computadora aún no está disponible.")
  const response = await authenticatedFetch(`${apiRoot()}/agent-computer/action`, {
    method: "POST", credentials: "include", headers: authHeaders(),
    body: JSON.stringify({ ...(conversationId ? { conversationId } : {}), sessionId, action }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
  })
  if (!response.ok) throw new Error("No se pudo completar la acción del navegador. Inténtalo de nuevo.")
  return confirmedBrowser(await response.json().catch(() => null), conversationId, sessionId)
}

export type BrowserSource = {
  userId: string
  conversationId: string | null
  sessionId: string
  tabId: string
  url: string
}

/** The server reads a single active link. The URL and owner never ride in the request. */
export async function confirmBrowserSource(expected: BrowserSource, signal: AbortSignal): Promise<boolean> {
  const { userId, conversationId, sessionId, tabId, url } = expected
  if (signal.aborted || !userId || !sessionId || !tabId || !url || browserSourceAddress(url) !== url) return false
  const qs = new URLSearchParams({ ...(conversationId ? { conversationId } : {}), sessionId, tabId })
  const response = await authenticatedFetch(apiRoot() + "/agent-computer/browser-source?" + qs, {
    credentials: "include", headers: authHeaders(), cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  })
  if (!response.ok) return false
  const actual = await response.json().catch(() => null)
  return !signal.aborted && actual?.ok === true && actual.userId === userId &&
    actual.conversationId === conversationId && actual.sessionId === sessionId &&
    actual.tabId === tabId && actual.url === url
}

export type BrowserTextMatch = {
  index: number
  count: number
  truncated: boolean
  viewport: { width: number; height: number }
  boxes: Array<{ x: number; y: number; width: number; height: number }>
}

function validTextMatch(result: any): result is BrowserTextMatch {
  const { count, index, truncated, viewport, boxes } = result ?? {}
  return Number.isInteger(count) && count >= 0 && count <= 500 && typeof truncated === "boolean" &&
    Number.isInteger(index) && (count ? index >= 0 && index < count : index === -1) &&
    Number.isInteger(viewport?.width) && viewport.width > 0 && viewport.width <= 1920 &&
    Number.isInteger(viewport.height) && viewport.height > 0 && viewport.height <= 1080 &&
    Array.isArray(boxes) && boxes.length <= (count ? 24 : 0) && boxes.every((r: BrowserTextMatch["boxes"][number]) =>
      r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.x >= 0 && r.y >= 0 && r.width > 0 && r.height > 0 &&
      r.x + r.width <= viewport.width && r.y + r.height <= viewport.height)
}

export async function findComputerText(expected: BrowserSource, query: string, index: number, signal: AbortSignal) {
  const { userId, conversationId, sessionId, tabId, url } = expected
  const unavailable = () => new Error("browser_find_unavailable")
  if (!userId || !sessionId || !tabId || !url || browserSourceAddress(url) !== url || !query.trim() || query.length > 160 ||
      /[\x00-\x1f\x7f]/.test(query) || !Number.isInteger(index) || index < -1 || index > 500) throw unavailable()
  signal.throwIfAborted()
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url))
  const addressHash = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("")
  signal.throwIfAborted()
  const response = await authenticatedFetch(apiRoot() + "/agent-computer/browser-find", {
    method: "POST", credentials: "include", headers: authHeaders(), cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    body: JSON.stringify({ conversationId, sessionId, tabId, query, index, addressHash }),
  })
  if (!response.ok) throw unavailable()
  const actual = await response.json().catch(() => null)
  signal.throwIfAborted()
  if (actual?.ok !== true || actual.userId !== userId || actual.conversationId !== conversationId ||
      actual.sessionId !== sessionId || actual.tabId !== tabId || !validTextMatch(actual.result)) throw unavailable()
  return actual.result as BrowserTextMatch
}
