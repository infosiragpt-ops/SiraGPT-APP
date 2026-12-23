"use client"

import React from "react"
import { useLocale, useTranslations } from "next-intl"
import { Card } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Brain, Plus, Trash2, Search as SearchIcon, Check, X, Pencil, Moon, Undo2 } from "lucide-react"
import { TopicSelect, isTopic } from "./memory-topic-select"
import { useAuth } from "@/lib/auth-context-integrated"
import { useSettings } from "@/lib/settings-context"
import { markMemoryStatusUnavailable, setMemoryStatusCount } from "@/lib/chat/use-memory-status"
import { reviewedSaveOutcome } from "@/lib/chat/review-memory"
import { toast } from "sonner"
import { apiClient, type MemoryConsolidationReport } from "@/lib/api"

type MemoryEntry = {
  id: string
  text: string
  category: string
  source?: string
  mentions?: number
  revision?: string
  updatedAt?: number
}

const searchKey = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()

function sourceLabel(source?: string) {
  if (!source) return null
  if (source === "auto") return "learned"
  if (source === "consolidation") return "consolidated"
  if (source === "legacy-import") return "imported"
  if (source.startsWith("tool:") || source === "tool") return "chat"
  if (source.startsWith("compaction:")) return "compacted"
  return null
}

function formatWhen(iso: string, locale: string): string {
  try { return new Date(iso).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }) } catch { return iso }
}

function differs(a: MemoryEntry, b: MemoryEntry) {
  return a.revision !== b.revision || a.text !== b.text || a.category !== b.category
}

export function MemorySettingsCard() {
  const { user } = useAuth()
  return user?.id ? <AccountMemory key={user.id} owner={user.id} /> : null
}

function AccountMemory({ owner }: { owner: string }) {
  const { automaticMemory } = useSettings()
  const t = useTranslations("memorySettings")
  const locale = useLocale()
  const category = (key: string) => isTopic(key) ? t(key) : key
  const origin = (entry: MemoryEntry) => {
    const key = sourceLabel(entry.source)
    return key ? t(key) : null
  }
  const [unavailable, setUnavailable] = React.useState(false)
  const readVersion = React.useRef(0)
  const mounted = React.useRef(false)
  React.useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const [entries, setEntries] = React.useState<MemoryEntry[]>([])
  const [loading, setLoading] = React.useState(true)
  const [query, setQuery] = React.useState("")
  const [newText, setNewText] = React.useState("")
  const [newCategory, setNewCategory] = React.useState("personal")
  const [editing, setEditing] = React.useState<MemoryEntry | null>(null)
  const [editTopic, setEditTopic] = React.useState("personal")
  const [editText, setEditText] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const [reports, setReports] = React.useState<MemoryConsolidationReport[]>([])
  const [dreaming, setDreaming] = React.useState(false)
  const [showReport, setShowReport] = React.useState(false)

  const changing = React.useRef(false)
  const reportVersion = React.useRef(0)
  const [reportsUnavailable, setReportsUnavailable] = React.useState(false)
  const [reportsLoading, setReportsLoading] = React.useState(true)
  const [scheduled, setScheduled] = React.useState(false)
  const [actionError, setActionError] = React.useState("")
  const loadReports = React.useCallback(async () => {
    if (!mounted.current) return
    const version = ++reportVersion.current
    setReportsLoading(true)
    try {
      const data = await apiClient.getMemoryConsolidation(owner)
      if (!mounted.current || version !== reportVersion.current) return
      if (!Array.isArray(data.reports) || !data.reports.every(r => r?.id && Array.isArray(r.merged) &&
        Array.isArray(r.refiled) && Array.isArray(r.dropped))) throw new Error("invalid_reports")
      setReports(data.reports)
      setScheduled(data.enabled === true)
      setReportsUnavailable(false)
    } catch {
      if (mounted.current && version === reportVersion.current) {
        setReports([])
        setScheduled(false)
        setReportsUnavailable(true)
      }
    } finally {
      if (mounted.current && version === reportVersion.current) setReportsLoading(false)
    }
  }, [owner])

  React.useEffect(() => { void loadReports() }, [loadReports])

  const load = React.useCallback(async () => {
    if (!mounted.current) return
    const version = ++readVersion.current
    setLoading(true)
    try {
      const data = await apiClient.getMemory(owner)
      if (!mounted.current || version !== readVersion.current) return
      if (!Array.isArray(data.entries)) throw new Error("memory_unavailable")
      const list = data.entries.filter(entry => typeof entry?.id === "string" && typeof entry?.text === "string")
      if (list.length !== data.entries.length) throw new Error("invalid_entries")
      setEntries(list)
      setMemoryStatusCount(data.stats?.total ?? list.length, owner)
      setUnavailable(false)
    } catch {
      if (mounted.current && version === readVersion.current) {
        markMemoryStatusUnavailable(owner)
        setUnavailable(true)
      }
    } finally {
      if (mounted.current && version === readVersion.current) setLoading(false)
    }
  }, [owner])

  React.useEffect(() => { void load() }, [load])

  // Never retry a mutation automatically. Read the resulting state even if
  // a response was interrupted, retaining any draft until an explicit success.
  async function mutate<T>(run: () => Promise<T>, success: (value: T) => void, fallback: string, consolidate = false) {
    if (!mounted.current || changing.current) return
    changing.current = true
    setBusy(true)
    setDreaming(consolidate)
    setActionError("")
    try {
      const result = await run()
      if (mounted.current) success(result)
    } catch (error) {
      if (!mounted.current) return
      const code = (error as { code?: string })?.code
      const reasons: Record<string, string> = {
        not_found: t("changed"),
        memory_account_changed: t("accountChanged"),
        memory_clear_failed: t("incomplete"),
        memory_clear_unavailable: t("pending"),
        memory_clear_in_progress: t("pending"),
        memory_write_pending: t("pending"),
        memory_changed: t("changed"),
        memory_duplicate: t("duplicate"),
        memory_conflict: t("conflict"),
        memory_write_rate_limited: t("limited"),
        memory_text_looks_like_secret: t("sensitive"),
        unsafe_snapshot: t("noUndo"),
        already_reverted: t("undone"),
        memory_context_clear_failed: t("incomplete"),
        memory_vector_clear_failed: t("incomplete"),
      }
      setActionError(code && Object.hasOwn(reasons, code) ? reasons[code] : fallback)
    } finally {
      if (mounted.current) await Promise.all([load(), loadReports()])
      changing.current = false
      if (mounted.current) { setBusy(false); setDreaming(false) }
    }
  }

  const add = () => {
    const text = newText.trim()
    if (text.length < 3 || text.length > 400) return
    return mutate(() => apiClient.addMemoryEntry(text, newCategory, owner), result => {
      const outcome = reviewedSaveOutcome(text, newCategory, result)
      setNewText("")
      setQuery("")
      toast.success(t(outcome))
    }, t("saveError"))
  }

  const current = editing && entries.find(entry => entry.id === editing.id)
  const changed = !!editing && (!current || differs(editing, current))
  const editBlocked = busy || loading || unavailable || changed ||
    (editText.trim() === editing?.text && editTopic === editing?.category)
  const resetEdit = () => {
    setEditing(null)
    setEditText("")
    setActionError("")
  }
  const startEdit = (entry: MemoryEntry) => {
    setActionError("")
    setEditing(entry)
    setEditTopic(isTopic(entry.category) ? entry.category : "knowledge")
    setEditText(entry.text)
  }
  const saveEdit = () => {
    const text = editText.trim()
    if (!editing || editBlocked || text.length < 3 || text.length > 400) return
    const patch = {
      ...(text !== editing.text ? { text } : {}),
      ...(editTopic !== editing.category ? { category: editTopic } : {}),
    }
    return mutate(() => apiClient.updateMemoryEntry(editing.id, patch, editing.revision, owner), result => {
      if (result?.entry?.id !== editing.id) throw new Error("missing_entry")
      resetEdit()
      setQuery("")
      toast.success(t("updated"))
    }, t("editError"))
  }

  const remove = (entry: MemoryEntry) => {
    if (busy || !window.confirm(t("confirmRemove"))) return
    return mutate(() => apiClient.deleteMemoryEntry(entry.id, entry.revision, owner), result => {
      if (!result?.ok) throw new Error("delete_failed")
    }, t("removeError"))
  }

  const clearAll = () => {
    if (busy || !window.confirm(t("confirmReset"))) return
    return mutate(() => apiClient.clearMemory(owner), result => {
      if (!result?.ok) throw new Error("clear_failed")
      setReports([])
      setEntries([])
      setNewText("")
      setQuery("")
      resetEdit()
      toast.success(t("cleared"))
    }, t("clearError"))
  }

  const consolidateNow = () => mutate(() => apiClient.runMemoryConsolidation(owner), result => {
    if (!result?.ok) throw new Error("consolidation_failed")
    if (result.report) toast.success(t("reportSaved"))
    else toast.message(result.skipped === "too_few_entries" ? t("few") : t("noChanges"))
  }, t("reportError"), true)

  const revertReport = (id: string) => {
    if (busy || !window.confirm(t("confirmUndo"))) return
    return mutate(() => apiClient.revertMemoryConsolidation(id, owner), result => {
      if (!result?.ok) throw new Error("revert_failed")
      toast.success(t("restored"))
    }, t("undoError"))
  }

  const q = searchKey(query.trim())
  const visible = editing ? [] : entries.filter(e => (
    !q || searchKey(e.text).includes(q) || searchKey(category(e.category) || "").includes(q)
  ))

  return (
    <Card className="min-w-0 border-border/60 shadow-sm">
      <div className="p-4 sm:p-5 border-b border-border/60 flex flex-col sm:flex-row items-start justify-between gap-2">
        <div className="flex items-start gap-2">
          <Brain aria-hidden className="h-5 w-5 mt-0.5 shrink-0 text-muted-foreground" />
          <div>
            <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold tracking-tight">
              {t("title")}
              {!loading && !unavailable && (automaticMemory || !entries.length) && (
                entries.length > 0 ? (
                  <span className="sira-status-pill--celeste" data-testid="memory-active-pill">
                    <Check className="h-3 w-3" strokeWidth={2.75} aria-hidden="true" />
                    {t("active")}
                  </span>
                ) : (
                  <span className="rounded-full border border-border/60 px-2 py-0.5 text-[11.5px] font-medium text-muted-foreground" data-testid="memory-empty-pill">
                    {t("emptyBadge")}
                  </span>
                )
              )}
            </h2>
            <p className="text-sm text-muted-foreground mt-0.5">
              {t("overview")}
            </p>
          </div>
        </div>
        {!editing && (
          <Button variant="ghost" size="sm" onClick={clearAll} disabled={busy} className="text-destructive shrink-0 self-start">
            <Trash2 className="h-4 w-4 mr-1" /> {t("reset")}
          </Button>
        )}
      </div>

      <div className="min-w-0 p-4 sm:p-5 space-y-4">
        {actionError && <div role="alert" className="flex items-start justify-between gap-2 text-sm text-destructive">
          <p>{actionError}</p>
          <button type="button" aria-label={t("dismiss")} onClick={() => setActionError("")}><X className="h-4 w-4" /></button>
        </div>}
        {!editing && (
          <>
            {/* Search */}
            <div className="relative">
              <SearchIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                aria-label={t("find")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("find")}
                className="pl-9"
              />
            </div>

            {/* Add new */}
            <div className="flex flex-col sm:flex-row gap-2">
              <Input
                aria-invalid={newText.trim().length > 400}
                aria-label={t("addLabel")}
                disabled={busy}
                value={newText}
                onChange={(e) => setNewText(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void add() }}
                placeholder={t("addHint")}
                className="min-w-0 sm:flex-1"
              />
              <TopicSelect value={newCategory} onChange={setNewCategory} disabled={busy} />
              <Button onClick={add} disabled={busy || newText.trim().length < 3 || newText.trim().length > 400}>
                <Plus className="h-4 w-4 mr-1" /> {t("add")}
              </Button>
            </div>
          </>
        )}

        {/* List */}
        {((editing ? editText : newText).trim().length > 400) && (
          <p role="alert" className="text-sm text-destructive">{t("tooLong")}</p>
        )}

        {loading ? (
          <p className="text-sm text-muted-foreground py-4">{t("load")}</p>
        ) : unavailable ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
            {t("failure")}
            <Button variant="outline" size="sm" onClick={() => void load()}>{t("retry")}</Button>
          </div>
        ) : visible.length === 0 && !editing ? (
          <p className="text-sm text-muted-foreground py-4">
            {entries.length === 0
              ? t("empty")
              : t("nothingFound")}
          </p>
        ) : (
          <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
            {editing && (
              <li className="space-y-3 p-3" data-testid="memory-draft">
                {changed && (
                  <section className="space-y-2 rounded-md bg-muted/50 p-3 text-sm" aria-live="polite">
                    {current ? (
                      <>
                        <h3 className="font-semibold">{t("current")} · {category(current.category)}</h3>
                        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{current.text}</p>
                        <div className="flex flex-wrap gap-2">
                          <Button variant="outline" size="sm" disabled={busy} onClick={() => startEdit(current)}>
                            {t("useSaved")}
                          </Button>
                          <Button variant="outline" size="sm" disabled={busy} onClick={() => {
                            if (editTopic === editing.category && isTopic(current.category)) setEditTopic(current.category)
                            setEditing(current)
                            setActionError("")
                          }}>
                            {t("keep")}
                          </Button>
                        </div>
                      </>
                    ) : (
                      <>
                        <p>{t("deleted")}</p>
                        {!newText && (
                          <Button variant="outline" size="sm" disabled={busy} onClick={() => {
                            setNewText(editText)
                            setNewCategory(editTopic)
                            resetEdit()
                          }}>
                            {t("move")}
                          </Button>
                        )}
                      </>
                    )}
                  </section>
                )}
                <label className="block space-y-1 text-xs font-medium">
                  <span>{t("draft")}</span>
                  <textarea
                    aria-invalid={editText.trim().length > 400}
                    aria-label={t("text")}
                    disabled={busy}
                    value={editText}
                    onChange={ev => setEditText(ev.target.value)}
                    onKeyDown={ev => {
                      if (ev.key === "Enter" && !ev.shiftKey && !ev.nativeEvent.isComposing) {
                        ev.preventDefault()
                        void saveEdit()
                      }
                    }}
                    rows={3}
                    className="block w-full resize-y rounded-md border bg-background px-3 py-2 text-base font-normal sm:text-sm"
                    autoFocus
                  />
                </label>
                <div className="flex flex-wrap items-center justify-end gap-1">
                  <TopicSelect value={editTopic} onChange={setEditTopic} disabled={busy} />
                  <span className="mr-auto text-xs tabular-nums text-muted-foreground">{editText.trim().length}/400</span>
                  <Button variant="ghost" size="icon" aria-label={t("cancel")} disabled={busy} onClick={resetEdit}>
                    <X className="h-4 w-4" />
                  </Button>
                  <Button size="sm" aria-label={t("save")} onClick={saveEdit} disabled={editBlocked || editText.trim().length < 3 || editText.trim().length > 400}>
                    <Check className="mr-1 h-4 w-4" /> {t("save")}
                  </Button>
                </div>
              </li>
            )}
            {visible.map(e => (
              <li key={e.id} className="flex items-center gap-1 p-3 sm:gap-2">
                <div className="min-w-0 flex-1">
                  <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{e.text}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <Badge variant="secondary" className="text-[10px]">{category(e.category)}</Badge>
                    <span className="text-[10px] text-muted-foreground">{origin(e)}</span>
                  </div>
                </div>
                <Button variant="ghost" size="icon" aria-label={t("edit")} disabled={busy} onClick={() => startEdit(e)}>
                  <Pencil className="h-4 w-4" />
                </Button>
                <Button variant="ghost" size="icon" aria-label={t("remove")} onClick={() => remove(e)} disabled={busy} className="text-destructive">
                  <Trash2 className="h-4 w-4" />
                </Button>
              </li>
            ))}
          </ul>
        )}

        {!editing && (
          <div className="rounded-lg border border-border/60 p-3 space-y-2" data-memory-consolidation="1">
            <div className="flex flex-col sm:flex-row items-start justify-between gap-3">
              <div className="flex items-start gap-2">
                <Moon className="h-4 w-4 mt-0.5 shrink-0 text-muted-foreground" />
                <div>
                  <p className="text-sm font-medium">{scheduled ? t("nightly") : t("consolidate")}</p>
                  <p className="text-xs text-muted-foreground">
                    {t("consolidateHelp")}
                  </p>
                </div>
              </div>
              <Button variant="outline" size="sm" onClick={consolidateNow} disabled={busy || loading || reportsLoading || unavailable || reportsUnavailable || entries.length < 2} className="shrink-0">
                {dreaming ? t("running") : t("run")}
              </Button>
            </div>
            {reportsLoading ? <p role="status" className="text-xs text-muted-foreground">{t("loadingReports")}</p> :
            reportsUnavailable ? <div role="status" className="flex flex-wrap items-center gap-2 text-xs">
              {t("reportUnavailable")}
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void loadReports()}>{t("retryReports")}</Button>
            </div> : reports.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("noReports")}</p>
            ) : (
              <div className="space-y-1">
                {reports.slice(0, showReport ? reports.length : 1).map((r) => (
                  <div key={r.id} className="rounded-md bg-muted/40 p-2 text-xs space-y-1 [overflow-wrap:anywhere]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        <span className="font-medium">{formatWhen(r.at, locale)}</span> · {t("counts", { before: r.before, after: r.after })}
                        {r.reverted && <span className="ml-1 text-muted-foreground">{t("reverted")}</span>}
                      </span>
                      {!r.reverted && r.canRevert === true && (
                        <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => revertReport(r.id)} disabled={busy || loading || unavailable}>
                          <Undo2 className="h-3.5 w-3.5 mr-1" /> {t("undo")}
                        </Button>
                      )}
                    </div>
                    {r.partial && <p>{t("partial")}</p>}
                    {!r.reverted && !r.canRevert && <p className="text-muted-foreground">{t("viewOnly")}</p>}
                    {r.notes && <p className="text-muted-foreground">{r.notes}</p>}
                    {r.merged.length > 0 && (
                      <ul className="list-disc pl-4 space-y-0.5">
                        {r.merged.slice(0, 6).map((m, i) => (
                          <li key={i}><span className="text-muted-foreground">{t("merged", { count: m.from.length })}</span>{m.to.text}</li>
                        ))}
                      </ul>
                    )}
                    {r.dropped.length > 0 && (
                      <p className="text-muted-foreground">{t("dropped", { entries: r.dropped.slice(0, 4).map(d => `«${d.text}»`).join(", ") })}{r.dropped.length > 4 ? "…" : ""}</p>
                    )}
                    {r.refiled.length > 0 && (
                      <p className="text-muted-foreground">{t("refiled", { count: r.refiled.length })}</p>
                    )}
                  </div>
                ))}
                {reports.length > 1 && (
                  <button type="button" className="text-xs text-muted-foreground underline-offset-2 hover:underline" onClick={() => setShowReport((v) => !v)}>
                    {showReport ? t("less") : t("more", { count: reports.length - 1 })}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </Card>
  )
}

export default MemorySettingsCard
