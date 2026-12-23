"use client"

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { ChevronLeft, ChevronRight, Download, Files, Search, X } from "lucide-react"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { DRAFT_MAX_AGE_MS, DraftReadUnavailable, draftKey, draftPaths, editorReadOnly, readDraft, type EditorDraft } from "@/lib/agentes-coding/editor-files"
import { supportedDraftText, validDraftPath } from "@/lib/agentes-coding/draft-patch"
import { pinScope } from "@/lib/agentes-coding/editor-pins"
import type { ReplaceWorkspace } from "@/lib/agentes-coding/replace-buffers"
import { authSessionSignal } from "@/lib/authenticated-fetch"
import { coreCodexApi } from "@/lib/codex/api/core"
import { projectsCodexApi } from "@/lib/codex/api/projects"
import { downloadBlob } from "@/lib/utils"

type Owner = { userId: string; projectId: string; chatId: string }
type Entry = { path: string; savedAt: number; reviewRequired?: true }
type Copy = Entry & { snapshot: EditorDraft; state: "missing" | "changed" | "current" }
type Listing = { query: string; starts: number[] }
const PAGE_SIZE = 32

async function checkProject({ chatId, projectId }: Owner) {
  const [access, binding] = await Promise.all([coreCodexApi.access(), projectsCodexApi.getProjectByChat(chatId)])
  if (access?.ok !== true || access.enabled !== true || access.canRun !== true ||
    binding?.status !== "ready" || binding.id !== projectId || binding.chatId !== chatId) throw Error("access")
}

// A missing project, a generic 404 or a partial read is not evidence of a moved file.
async function checkPath(projectId: string, path: string, signal: AbortSignal) {
  try {
    const remote = await projectsCodexApi.readEditorFile(projectId, path, signal)
    if (editorReadOnly(remote, path)) throw Error("incomplete")
    return remote.revision
  } catch (error) {
    const response = error as { status?: number; body?: { error?: string } }
    if (response?.status === 404 && response.body?.error === "file_not_found") return null
    throw error
  }
}

function copies({ userId, projectId, chatId }: Owner, visible: string, first = false) {
  const excluded = new Set<string>(JSON.parse(visible))
  return draftPaths(userId, projectId, chatId, { first, matches: path => !excluded.has(path) && validDraftPath(path) })
}

function local({ userId, projectId, chatId }: Owner, path: string) {
  const snapshot = readDraft(draftKey(userId, projectId, path, chatId))
  return snapshot && supportedDraftText(snapshot.draft) ? snapshot : null
}

// Keep the index limited to names. Validate only the current page and
// one lookahead, skipping expired and unsupported copies before display.
function readPage(owner: Owner, paths: string[], { query, starts }: Listing) {
  const found: Entry[] = []
  const needle = query.normalize("NFC").toLowerCase()
  for (let i = starts[starts.length - 1]; i < paths.length; i++) {
    const path = paths[i]
    if (needle && !path.normalize("NFC").toLowerCase().includes(needle)) continue
    const value = local(owner, path)
    if (!value) continue
    if (found.length === PAGE_SIZE) return { found, next: i }
    found.push({ path, savedAt: value.savedAt, reviewRequired: value.reviewRequired })
  }
  return { found, next: null }
}

const action = "flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-ring"

function ReviewCopies({ owner, visible, session }: { owner: Owner; visible: string; session: AbortSignal }) {
  const t = useTranslations("editorRecovery")
  const request = useRef<AbortController | null>(null)
  const [pending, setPending] = useState(true)
  const [error, setError] = useState<"unavailable" | "denied" | "failed" | "stale" | null>(null)
  const [entries, setEntries] = useState<Entry[]>([])
  const [copy, setCopy] = useState<Copy | null>(null)
  const paths = useRef<string[] | null>(null)
  const [searchable, setSearchable] = useState(false)
  const [filter, setFilter] = useState("")
  const [page, setPage] = useState<Listing>({ query: "", starts: [0] })
  const [next, setNext] = useState<number | null>(null)

  function browse(listing: Listing) {
    if (pending || session.aborted) return
    setEntries([])
    setCopy(null)
    setError(null)
    setPending(true)
    setNext(null)
    setFilter(listing.query)
    setPage(listing)
  }

  const rejected = useCallback((error: unknown) => {
    paths.current = null
    setSearchable(false)
    setNext(null)
    setFilter("")
    setEntries([])
    setCopy(null)
    setError(error instanceof DraftReadUnavailable ? "unavailable" : "denied")
  }, [])

  useLayoutEffect(() => {
    if (session.aborted) return
    const cancel = () => request.current?.abort()
    session.addEventListener("abort", cancel)
    const task = new AbortController()
    request.current = task
    void checkProject(owner).then(() => {
      if (task.signal.aborted) return
      paths.current ??= copies(owner, visible).sort()
      const result = readPage(owner, paths.current, page)
      setSearchable(paths.current.length > PAGE_SIZE)
      setEntries(result.found)
      setNext(result.next)
    }).catch(error => { if (!task.signal.aborted) rejected(error) })
      .finally(() => { if (!task.signal.aborted) setPending(false) })
    return () => { session.removeEventListener("abort", cancel); cancel() }
  }, [owner, visible, session, rejected, page])

  useEffect(() => {
    if (!entries.length) return
    const next = Math.min(...entries.map(entry => entry.savedAt)) + DRAFT_MAX_AGE_MS
    const timer = window.setTimeout(() => {
      const valid = (entry: Entry) => Date.now() - entry.savedAt <= DRAFT_MAX_AGE_MS
      setEntries(current => current.filter(valid))
      setCopy(current => current && valid(current) ? current : null)
    }, Math.max(1, next - Date.now() + 1))
    return () => window.clearTimeout(timer)
  }, [entries])

  async function review(entry: Entry, download?: Copy) {
    if (pending || session.aborted) return
    request.current?.abort()
    const task = new AbortController()
    request.current = task
    setPending(true)
    setError(null)
    if (!download) setCopy(null)
    try {
      const revision = await checkPath(owner.projectId, entry.path, task.signal)
      if (task.signal.aborted) return
      // Access can change while a read is in flight, including while the
      // dialog is open. Recheck before revealing text and before downloading.
      await checkProject(owner)
      if (task.signal.aborted) return
      const snapshot = local(owner, entry.path)
      if (!snapshot || snapshot.savedAt !== entry.savedAt || snapshot.reviewRequired !== entry.reviewRequired || (download &&
        (download.snapshot.draft !== snapshot.draft || download.snapshot.original !== snapshot.original ||
         download.snapshot.revision !== snapshot.revision))) {
        setCopy(null)
        setError("stale")
        return
      }
      const state = !revision ? "missing" : revision !== snapshot.revision ? "changed" : "current"
      if (!download) setCopy({ ...entry, state, snapshot })
      else {
        const name = Array.from(entry.path.split("/").pop() || "sira").slice(0, 60).join("")
        try { downloadBlob(new Blob([snapshot.draft], { type: "text/plain;charset=utf-8" }), name + ".draft.txt") }
        catch { setError("failed") }
      }
    } catch (error) {
      if (!task.signal.aborted) rejected(error)
    } finally {
      if (!task.signal.aborted) setPending(false)
    }
  }

  return <DialogContent data-coding-recovery className="max-h-[90dvh] w-[calc(100vw-1.5rem)] max-w-2xl overflow-y-auto p-4" showCloseButton={false}
    onKeyDown={event => {
      event.stopPropagation()
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") event.preventDefault()
    }}>
    <div className="flex items-center justify-between gap-2">
      <DialogTitle>{t("title")}</DialogTitle>
      <DialogClose className={action} aria-label={t("close")}><X size={16} aria-hidden /></DialogClose>
    </div>
    <DialogDescription>{t("hint")}</DialogDescription>
    {searchable && <form className="flex min-w-0 items-center gap-1"
      onSubmit={event => {
        event.preventDefault()
        event.stopPropagation()
        browse({ query: filter.trim(), starts: [0] })
      }}>
      <input className="min-w-0 flex-1 rounded-md border bg-background p-2 text-sm" aria-label={t("filter")}
        type="search" placeholder={t("filter")} value={filter} maxLength={500} disabled={pending}
        onChange={event => setFilter(event.target.value)} />
      <button type="submit" className={action} disabled={pending} aria-label={t("search")}><Search size={16} aria-hidden /></button>
      {page.query && <button type="button" className={action} disabled={pending} onClick={() => browse({ query: "", starts: [0] })}>
        {t("clear")}
      </button>}
    </form>}
    {entries.length > 0 && <div className="max-h-36 overflow-y-auto">
      {entries.map(entry => <button key={entry.path} type="button" disabled={pending} aria-pressed={copy?.path === entry.path}
        className={action + " w-full flex-wrap justify-between text-left aria-pressed:bg-muted"} onClick={() => void review(entry)}>
        <bdi className="break-all font-mono">{entry.path}</bdi>
        {entry.reviewRequired && <span>{t("unconfirmed")}</span>}
      </button>)}
    </div>}
    {searchable && (next !== null || page.starts.length > 1) && <div className="flex items-center justify-center gap-3">
      <button type="button" className={action} aria-label={t("previous")} disabled={pending || page.starts.length === 1 || filter.trim() !== page.query}
        onClick={() => browse({ query: page.query, starts: page.starts.slice(0, -1) })}><ChevronLeft size={16} aria-hidden /></button>
      <span className="text-xs" aria-live="polite">{t("page", { n: page.starts.length })}</span>
      <button type="button" className={action} aria-label={t("next")} disabled={pending || next === null || filter.trim() !== page.query}
        onClick={() => { if (next !== null) browse({ query: page.query, starts: [...page.starts, next] }) }}>
        <ChevronRight size={16} aria-hidden />
      </button>
    </div>}
    {pending ? <p role="status" className="text-sm">{t("checking")}</p>
      : error ? <p role="alert" className="text-sm">{t(error)}</p>
      : !entries.length && <p role="status" className="text-sm">{t(page.query ? "noMatch" : "empty")}</p>}
    {copy && <div className="grid min-w-0 gap-2">
      <p role="status" className="text-sm">{t(copy.state)}</p>
      <pre tabIndex={0} className="max-h-[34dvh] overflow-auto rounded-lg bg-muted p-3 text-xs" dir="ltr"
        aria-label={t("preview", { path: copy.path })} data-testid="coding-recovery-text">{copy.snapshot.draft}</pre>
      <button type="button" className={action + " justify-self-start"} data-testid="coding-recovery-download"
        disabled={pending} onClick={() => void review(copy, copy)}><Download size={16} aria-hidden />{t("download")}</button>
    </div>}
  </DialogContent>
}

export function CodingDraftRecovery({ userId, projectId, chatId, workspace, busy }: Owner & { workspace: ReplaceWorkspace; busy: boolean }) {
  const t = useTranslations("editorRecovery")
  const [owner] = useState(() => ({ userId, projectId, chatId }))
  const [session] = useState(authSessionSignal)
  const [open, setOpen] = useState(false)
  const [available, setAvailable] = useState(false)
  // Check keys only when files enter or leave the editor, never per keystroke.
  const visible = JSON.stringify([workspace.active?.path, ...workspace.tabs.filter(tab => tab.held).map(tab => tab.path)])

  useLayoutEffect(() => {
    const hide = () => { setOpen(false); setAvailable(false) }
    const refresh = () => {
      if (session.aborted) return hide()
      try { setAvailable(copies(owner, visible, true).length > 0) } catch { hide() }
    }
    if (!open) refresh()
    session.addEventListener("abort", hide)
    window.addEventListener("focus", refresh)
    return () => { session.removeEventListener("abort", hide); window.removeEventListener("focus", refresh) }
  }, [owner, visible, session, open])

  if (!available || session.aborted || owner.userId !== userId || owner.projectId !== projectId ||
    owner.chatId !== chatId || workspace.scope !== pinScope(userId, chatId, projectId)) return null
  return <Dialog open={open} onOpenChange={setOpen}>
    <div className="shrink-0 border-b border-border px-1 py-0.5">
      <DialogTrigger type="button" className={action} disabled={busy} data-testid="coding-recovery-open">
        <Files size={15} aria-hidden />{t("open")}
      </DialogTrigger>
    </div>
    {open && <ReviewCopies key={visible} owner={owner} visible={visible} session={session} />}
  </Dialog>
}
