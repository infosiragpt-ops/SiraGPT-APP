import {
  initialHistory, publicLink, readerError, readerFilters, recordNavigation, sameReaderRequest, validateSearchResults,
  type BrowserHistory, type ReaderEntry, type ReaderFilters, type ReaderRequest, type ReaderResponse,
} from "./browser-reader"

export const MAX_READER_TABS = 6
type Problem = { key: ReturnType<typeof readerError>; retry?: ReaderRequest; refresh?: boolean }
export type ReaderTab = Readonly<{
  id: number
  history: BrowserHistory
  address: string
  draft: ReaderFilters | null
  filtersHidden: boolean
  siteError: boolean
  pending: ReaderRequest | null
  error: Problem | null
  editsKept: boolean
  revision: number
}>
export type ReaderSession = Readonly<{ tabs: readonly ReaderTab[]; active: number; next: number }>
const settled = { pending: null, error: null, draft: null, filtersHidden: false, siteError: false, editsKept: false }
const blank = (id: number): ReaderTab => ({ id, history: initialHistory, address: "", revision: 0, ...settled })

/** Start clean on an explicit close, new chat or account change. */
export function newReaderSession(): ReaderSession {
  return { tabs: [blank(1)], active: 1, next: 2 }
}

/** A same-chat view switch retains only completed, already bounded histories.
 * An abandoned request, error, draft or filter must never become the address
 * of the page beneath it. No replay or transport state crosses the switch. */
export function pauseReaderSession(session: ReaderSession): ReaderSession {
  const tabs = session.tabs.map(({ id, history, revision }) => ({
    ...blank(id), history, revision: revision + 1,
    address: history.entries[history.index]?.request.value ?? "",
  }))
  return { ...session, tabs }
}

// Restored tabs are passive. Unique IDs ensure that a delayed action from
// the replaced session cannot address one of them, even on the same URL.
export function resumeReading(state: ReaderSession, entries: ReaderEntry[], active: number): ReaderSession {
  if (entries.length > MAX_READER_TABS || !Number.isInteger(active) || active < 0 || active >= Math.max(entries.length, 1)) return state
  const tabs = entries.length ? entries.map((entry, i) => ({
    ...blank(state.next + i), address: entry.request.value, history: { entries: [entry], index: 0 },
  })) : [blank(state.next)]
  return { tabs, active: tabs[active].id, next: state.next + tabs.length }
}

export function appendTab(state: ReaderSession): ReaderSession {
  if (state.tabs.length >= MAX_READER_TABS) return state
  return { active: state.next, next: state.next + 1, tabs: [...state.tabs, blank(state.next)] }
}

export function activateTab(state: ReaderSession, id: number): ReaderSession {
  if (state.active === id || !state.tabs.some(tab => tab.id === id)) return state
  return { ...state, active: id }
}

export function removeTab(state: ReaderSession, id: number): ReaderSession {
  const at = state.tabs.findIndex(tab => tab.id === id)
  if (at < 0 || state.tabs.length < 2) return state
  const tabs = state.tabs.filter(tab => tab.id !== id)
  const next = tabs[Math.min(at, tabs.length - 1)]
  return { ...state, active: state.active === id ? next.id : state.active, tabs }
}

export type ReaderUpdate =
  | { type: "input"; address: string }
  | { type: "edit"; draft: ReaderFilters | null }
  | { type: "hideFilters" }
  | { type: "invalidSite" }
  | { type: "stop"; discardDraft?: boolean }
  | { type: "visit"; index: number }
  | { type: "open"; request: ReaderRequest | null; recover?: boolean }
  | { type: "received"; revision: number; response: ReaderResponse; readAt: number; refresh?: boolean }
  | { type: "failed"; revision: number; key: Problem["key"]; refresh?: boolean }

export function hasReaderEdits(tab: ReaderTab, request?: ReaderRequest): boolean {
  if (!request) return false
  if (tab.address !== request.value) return true
  const applied = readerFilters(request)
  return Boolean(tab.draft && ((tab.draft.site ?? "") !== (applied.site ?? "") || tab.draft.freshness !== applied.freshness))
}

function reduceTab(tab: ReaderTab, action: ReaderUpdate): ReaderTab {
  const revision = tab.revision + 1
  switch (action.type) {
    case "input": return { ...tab, address: action.address }
    case "edit": return { ...tab, draft: action.draft, filtersHidden: false, siteError: false }
    // Hiding a panel keeps the draft. An empty draft explicitly overrides
    // the last result's filters, while null inherits those filters.
    case "hideFilters": return !tab.draft || tab.filtersHidden ? tab : { ...tab, filtersHidden: true }
    case "invalidSite": return { ...tab, filtersHidden: false, siteError: true }
    case "stop": {
      const current = tab.history.entries[tab.history.index]?.request
      const request = tab.pending
      const edited = !action.discardDraft && request && hasReaderEdits(tab, request)
      // A canceled destination must never become the address of the page
      // underneath. Preserve only newer input and its search scope on Stop.
      // An explicitly cleared scope must override the filters of the result
      // that reappears underneath the edited query.
      const previousScope = current?.kind === "search" && (current.site || current.freshness)
      const scope = edited && request.kind === "search" && (request.site || request.freshness || previousScope)
        ? readerFilters(request) : null
      return { ...tab, ...settled, revision, address: edited ? tab.address : current?.value ?? "",
        filtersHidden: !action.discardDraft && tab.filtersHidden,
        draft: action.discardDraft ? null : tab.draft ?? scope }
    }
    case "visit": {
      const target = tab.history.entries[action.index]
      return target ? { ...tab, ...settled, revision, address: target.request.value,
        history: { ...tab.history, index: action.index } } : tab
    }
    case "open": {
      const request = action.request
      if (!request) return { ...tab, ...settled, error: { key: "invalid" }, revision }
      const next = { ...tab, ...settled, address: request.value, revision, pending: request }
      const previous = tab.error?.retry ?? tab.history.entries[tab.history.index]?.request
      if (!action.recover || !hasReaderEdits(tab, previous)) return next
      // Reload may target a different result underneath a failed search.
      // Preserve the edited query's own scope, including an explicit clear.
      const draft = tab.draft ?? (sameReaderRequest(previous, request) ? null : readerFilters(previous))
      return { ...next, address: tab.address, draft, filtersHidden: tab.filtersHidden, siteError: tab.siteError }
    }
    case "received":
    case "failed": {
      const request = tab.pending
      if (action.revision !== tab.revision || !request) return tab
      const failed = (key: Problem["key"]): ReaderTab => ({
        ...tab, pending: null, error: { key, retry: request, ...(action.refresh ? { refresh: true } : {}) },
      })
      if (action.type === "failed") return failed(action.key)
      try {
        const result = request.kind === "search" ? validateSearchResults(request, action.response) : action.response
        if (result?.kind !== request.kind || (result.kind === "page" &&
            (!publicLink(result.url) || typeof result.text !== "string" || typeof result.title !== "string" || typeof result.domain !== "string"))) {
          return failed("failure")
        }
        const target = result.kind === "page" ? { kind: result.kind, value: result.url } : request
        const current = tab.history.entries[tab.history.index]
        // Distinct requests can lead to the same address with different
        // content. Do not replace the first observation with the second.
        const sameTarget = sameReaderRequest(current?.request, target)
        let redirectedFrom: string | undefined
        if (request.kind === "page") {
          if (request.value !== target.value) {
            if (publicLink(request.value) === request.value) redirectedFrom = request.value
          } else if (action.refresh && sameTarget) {
            // Reload fetches the displayed URL, not the original parameters.
            redirectedFrom = current?.redirectedFrom
          }
        }
        const history = recordNavigation(tab.history, {
          request: target, data: result, readAt: action.readAt, ...(redirectedFrom && { redirectedFrom }),
        }, sameTarget && current?.redirectedFrom === redirectedFrom)
        const address = tab.address === request.value ? target.value : tab.address
        return { ...tab, pending: null, history, address, editsKept: hasReaderEdits(tab, request) }
      } catch (cause) { return failed(readerError(cause)) }
    }
  }
}

/** Completions address the originating tab AND navigation. No ID reuse. */
export function updateTab(state: ReaderSession, id: number, action: ReaderUpdate): ReaderSession {
  const index = state.tabs.findIndex(tab => tab.id === id)
  if (index < 0) return state
  const next = reduceTab(state.tabs[index], action)
  if (next === state.tabs[index]) return state
  const tabs = state.tabs.slice()
  tabs[index] = next
  return { ...state, tabs }
}

/** The comparison notebook reuses the newest exact public URL already read.
 * Closed tabs and entry order never change another tab's own history. */
export function comparisonHistory(session: ReaderSession): BrowserHistory {
  // A redirect whose origin was not saved is still readable in its tab.
  // It is not evidence of a direct request to the displayed address.
  const entries = session.tabs.flatMap(tab => tab.history.entries)
    .filter(entry => entry.data.kind === "page" && !entry.unlinkedRedirect)
    .sort((a, b) => (a.readAt ?? 0) - (b.readAt ?? 0))
  return { entries, index: entries.length - 1 }
}

/** Only the article currently displayed by each tab. A pending/error page
 * masks the previous entry, even if it still exists for Back or Stop. */
export type OpenArticle = {
  id: number
  tabNumber: number
  data: Extract<ReaderResponse, { kind: "page" }>
}
export function openArticles(session: ReaderSession): OpenArticle[] {
  return session.tabs.flatMap(({ id, history, pending, error }, i) => {
    const data = history.entries[history.index]?.data
    return !pending && !error && data?.kind === "page" && data.text.length <= 36_000
      ? [{ id, tabNumber: i + 1, data }] : []
  })
}

/** An ordinal is valid only for this response, even after a same-URL reload. */
export function stillOpen(session: ReaderSession, item: OpenArticle) {
  return openArticles(session).some(({ id, data }) => id === item.id && data === item.data)
}
