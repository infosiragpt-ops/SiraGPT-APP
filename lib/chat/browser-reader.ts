export const READER_FRESHNESS = ["day", "week", "month", "year"] as const
export type ReaderFilters = { site?: string; freshness?: typeof READER_FRESHNESS[number] }
export type ReaderSearch = { kind: "search"; value: string } & ReaderFilters
export type ReaderRequest = ReaderSearch | { kind: "page"; value: string }
export type SourceLink = { url: string; title: string; domain: string }
type ReaderResults = { kind: "search"; query: string; results: Array<SourceLink & { snippet: string; date?: string }> } & ReaderFilters
export type ReaderResponse =
  | ReaderResults
  | ({ kind: "page"; text: string; truncated: boolean } & SourceLink)
// Navigation uses the final public URL. An offline tab can refer back to
// a selected origin, but never stores its own copy of the original URL.
export type ReaderEntry = {
  request: ReaderRequest; data: ReaderResponse; readAt?: number; savedAt?: number
  redirectedFrom?: string
  unlinkedRedirect?: true
}
export type BrowserHistory = { entries: ReaderEntry[]; index: number }

export const initialHistory: BrowserHistory = { entries: [], index: -1 }

// The server is the security boundary (including DNS and each redirect).
// Prevent unsafe or secret-bearing links from becoming clickable in the UI.
export function publicLink(value: string, base?: string): string | null {
  if (typeof value !== "string" || !value.trim() || value.length > 2048 || /[\u0000-\u001f]/.test(value)) return null
  try {
    const url = new URL(value, base)
    const host = url.hostname
    if (url.protocol !== "https:" && url.protocol !== "http:") return null
    if (url.username || url.password || url.port || !host.includes(".") || host.startsWith("[")
      || /^\d+(\.\d+){3}$/.test(host) || /(?:\.local|\.internal|\.lan|\.localhost|\.)$/.test(host)) return null
    for (const key of url.searchParams.keys()) {
      if (/token|secret|password|api[-_]?key|signature|^(?:key|code|sig|auth|authorization|sas|sv)$/i.test(key)) return null
    }
    url.hash = ""
    return url.href.length <= 2048 ? url.href : null
  } catch { return null }
}

// Match the public reader before handing an address to the live browser.
// The backend also checks the configured secret redactor and resolves DNS.
export function canSearch(value: string) {
  const terms = value.normalize("NFKC").replace(/^[¿¡\s]+/, "").replace(/[?!.\s]+$/, "")
  return Boolean(terms) && publicTerms(value) && (terms === value || publicTerms(terms))
}

function publicTerms(value: string) {
  if (/[\u0000-\u001f]|[a-z][\w+.-]{0,40}:\/\/|(?:^|\s)(?:localhost\b|\/\/|file:|javascript:|data:)|\S@\S+\.\S/i.test(value)) return false
  if (/(?:^|\s)(?:\d+\.){3}\d+(?:[/:?#\s]|$)|(?:^|\s)[^\s/]+\.[^\s/]+[/?#][^\s]+/i.test(value)) return false
  if (/\.(?:lan|local|internal|localhost)\b|\b(?:access[-_]?token|token|secret|password|contrase[ñn]a|clave|api[-_]?key|authorization)\s*[:=]\s*\S/i.test(value)) return false
  return true
}

export function parseReaderAddress(input: string): ReaderRequest | null {
  const value = input.trim()
  if (!value || /[\u0000-\u001f]/.test(value)) return null
  // Schemes, private addresses and credentials must never fall through to
  // the external search provider just because an address was rejected.
  const operator = /^(?:site|filetype|intitle|inurl):\S+/i.test(value)
  const address = !operator && (/^[a-z][\w+.-]*:/i.test(value) || /^(?:localhost\b|\/\/|[\[\\/])/i.test(value)
    || /^[^\s/?#]+[.@][^\s/?#]+(?:[/?#]\S*)?$/.test(value))
  if (address) {
    const url = publicLink(/^https?:\/\//i.test(value) ? value : "https://" + value)
    if (!url || (/^[a-z][\w+.-]*:/i.test(value) && !/^https?:\/\//i.test(value))) return null
    return { kind: "page", value: url }
  }
  if (value.length < 2 || value.length > 400 || !canSearch(value)) return null
  return { kind: "search", value }
}

export function readerSite(input: string): string | null {
  const host = input.trim()
  if (!host || host.length > 253 || /[^\p{L}\p{M}0-9.-]/u.test(host)) return null
  const url = publicLink("https://" + host)
  if (!url) return null
  const name = new URL(url).hostname
  if (name.length > 253 || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(name)) return null
  if (name.split(".").some(part => part.length > 63 || part.startsWith("-") || part.endsWith("-"))) return null
  return name
}

export function readerFilters(request?: ReaderRequest): ReaderFilters {
  if (request?.kind !== "search") return {}
  return { ...(request.site && { site: request.site }), ...(request.freshness && { freshness: request.freshness }) }
}

export function readWithFilters(address: string, filters: ReaderFilters): ReaderRequest | null {
  const request = parseReaderAddress(address)
  if (request?.kind !== "search") return request
  const site = filters.site?.trim() && readerSite(filters.site)
  if (filters.site?.trim() && !site) return null
  return { ...request, ...(site && { site }), ...(filters.freshness && { freshness: filters.freshness }) }
}

export function sameReaderRequest(current: ReaderRequest | undefined, next: ReaderRequest) {
  if (!current || current.kind !== next.kind || current.value !== next.value) return false
  return current.kind === "page" || (next.kind === "search" &&
    next.site === current.site && next.freshness === current.freshness)
}

// An old server or an intercepted response may ignore a filter. Require
// the applied scope and derive each visible host from its destination.
export function validateSearchResults(request: ReaderSearch, response: unknown): ReaderResults | null {
  if (!response || typeof response !== "object") return null
  const data = response as Partial<ReaderResults>
  if (data.kind !== "search" || data.query !== request.value || data.site !== request.site ||
    data.freshness !== request.freshness || !Array.isArray(data.results)) return null
  const seen = new Set<string>()
  const results: ReaderResults["results"] = []
  for (const row of data.results.slice(0, 20)) {
    const url = publicLink(row?.url)
    if (!url || seen.has(url)) continue
    const host = new URL(url).hostname
    if (request.site && host !== request.site && !host.endsWith("." + request.site)) continue
    const domain = host.replace(/^www\./, "")
    const date = typeof row.date === "string" ? row.date.slice(0, 40).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ").trim() : ""
    seen.add(url)
    results.push({
      url, domain, title: typeof row.title === "string" && row.title ? row.title.slice(0, 240) : domain,
      snippet: typeof row.snippet === "string" ? row.snippet.slice(0, 600) : "", ...(date && { date }),
    })
    if (results.length >= 10) break
  }
  return { kind: "search", query: request.value, ...readerFilters(request), results }
}

export function recordNavigation(history: BrowserHistory, entry: ReaderEntry, reload = false): BrowserHistory {
  if (reload && history.index >= 0) {
    const entries = history.entries.slice()
    entries[history.index] = entry
    return { ...history, entries }
  }
  const entries = [...history.entries.slice(0, history.index + 1), entry].slice(-20)
  return { entries, index: entries.length - 1 }
}

export function readerError(error: unknown) {
  const status = Number((error as { status?: number })?.status)
  if (status === 400) return "invalid"
  if (status === 401 || status === 403) return "auth"
  if (status === 415) return "unsupported"
  if (status === 429) return "limited"
  if (status === 408 || status === 504 || (error as Error)?.name === "TimeoutError") return "timeout"
  return "failure"
}

// Sharing an interactive tab exports a link beyond the desktop. Keep this
// early UI check aligned with the server's stricter browserSourceAddress.
export function browserSourceAddress(value: string): string | null {
  const address = publicLink(value)
  if (!address) return null
  try {
    const url = new URL(address)
    if (/(?:^|[./_-])(?:oauth2?|sso|login|log-in|sign-in|signin|reset|password|auth|activate|verify|recover|invite|magic-link|checkout|billing)(?:[./_-]|$)/i.test(url.hostname + decodeURIComponent(url.pathname))) return null
    for (const [key, param] of url.searchParams) {
      if (/session|passcode|ticket|credential|password|^state$|^sid$|email|redirect|callback/i.test(key) ||
          (param && !canSearch(param))) return null
    }
    return address
  } catch { return null }
}
