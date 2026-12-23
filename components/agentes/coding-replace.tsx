"use client"

import { useLayoutEffect, useRef, useState } from "react"
import { ArrowLeft, ArrowRight, Check, Replace, Trash2, X } from "lucide-react"
import { useTranslations } from "next-intl"
import { DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { PensandoBars } from "@/components/pensando-bars"
import { projectsCodexApi } from "@/lib/codex/api/projects"
import type { CodexEditorQuery } from "@/lib/codex/api/types"
import { canReplace, planReplacement, validReplacement } from "@/lib/agentes-coding/editor-replace"
import type { ReplacementBatch, ReplaceWorkspace } from "@/lib/agentes-coding/replace-buffers"
import type { SearchHit, SearchPage } from "@/lib/agentes-coding/editor-search"
import { CodeFileMark } from "./coding-quick-open"
import { ReplacementPreview } from "./coding-replace-preview"
import "./coding-replace.css"

export type ReplaceProps = {
  workspace: ReplaceWorkspace
  onStage: (batch: ReplacementBatch) => void
}

type Props = ReplaceProps & {
  id: string
  page: SearchPage
  query: CodexEditorQuery
  busy: boolean
  back: () => void
}

const errors = ["invalid", "stale", "protected", "limit", "capacity", "recover", "empty"]

export function CodingReplace({ id, page, query, busy, workspace, back, onStage }: Props) {
  const t = useTranslations("projectReplace")
  const [replacement, setReplacement] = useState("")
  const [erase, setErase] = useState(false)
  const [selected, select] = useState<ReadonlySet<SearchHit>>(new Set())
  const [review, setReview] = useState<ReplacementBatch | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const active = useRef<AbortController | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const stage = useRef(onStage)
  useLayoutEffect(() => { stage.current = onStage }, [onStage])
  useLayoutEffect(() => () => { active.current?.abort(); active.current = null }, [])
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
    if (review) title.current?.focus({ preventScroll: true })
    else input.current?.focus({ preventScroll: true })
  }, [review])

  const value = erase ? "" : replacement
  const available = page.hits.filter(canReplace)
  const options = available.filter(hit => hit.match !== value)
  const groups = new Map<string, SearchHit[]>()
  for (const hit of available) {
    if (!groups.has(hit.path)) groups.set(hit.path, [])
    groups.get(hit.path)!.push(hit)
  }
  const hits = options.filter(hit => selected.has(hit))
  const files = new Set(hits.map(h => h.path)).size
  const all = hits.length > 0 && hits.length === options.length
  const partial = page.truncated || page.skipped > 0 || available.length !== page.hits.length
  const valid = validReplacement(value)
  const disabled = busy || pending || !hits.length || !valid || (!erase && value.length === 0)

  function toggle(items: SearchHit[]) {
    const targets = items.filter(hit => hit.match !== value)
    const clear = targets.every(item => selected.has(item))
    const next = new Set(selected)
    for (const hit of targets) {
      if (clear) next.delete(hit)
      else next.add(hit)
    }
    setError("")
    select(next)
  }

  function cancel() {
    active.current?.abort()
    active.current = null
    setPending(false)
  }
  function previous() {
    if (active.current) { cancel(); return }
    setError("")
    if (review) setReview(null)
    else back()
  }

  async function verify() {
    if (active.current || disabled) return
    const controller = new AbortController()
    active.current = controller
    setPending(true)
    setError("")
    try {
      const fresh = await planReplacement(query, { hits, value }, workspace,
        (path, signal) => projectsCodexApi.readEditorFile(id, path, signal), controller.signal)
      if (active.current !== controller) return
      if (!review) { setReview(fresh); return }
      // The user approved these bytes. A second read may invalidate that
      // approval but must never change what is about to be staged.
      if (review.files.length !== fresh.files.length || review.scope !== fresh.scope ||
        review.files.some((f, i) => {
          const next = fresh.files[i]
          return next.path !== f.path || next.revision !== f.revision || next.before !== f.before ||
            next.after !== f.after || next.original !== f.original
        })) throw Error("stale")
      stage.current(review)
    } catch (failure) {
      if (active.current !== controller) return
      const reason = failure instanceof Error ? failure.message : ""
      setError(errors.includes(reason) ? reason : "unavailable")
    } finally {
      if (active.current === controller) { active.current = null; setPending(false) }
    }
  }

  return <DialogContent className="code-quick-open code-text-search code-replace" data-testid="coding-replace" showCloseButton={false}
    onOpenAutoFocus={e => { e.preventDefault(); input.current?.focus() }}
    onEscapeKeyDown={e => { e.preventDefault(); previous() }}
    onKeyDown={e => {
      e.stopPropagation()
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") e.preventDefault()
    }}>
    <div className="code-text-title">
      <button type="button" aria-label={t(pending ? "pause" : review ? "choose" : "back")} onClick={previous}><ArrowLeft size={18} /></button>
      <DialogTitle ref={title} tabIndex={-1}>{t(review ? "review" : "title")}</DialogTitle>
      <DialogClose type="button" aria-label={t("close")}><X size={18} /></DialogClose>
    </div>
    <DialogDescription className="code-replace-info">{t(review ? "reviewHint" : "first")}</DialogDescription>
    {!review && <div className="code-replace-value">
      <label><Replace size={17} /><input ref={input} type="text" maxLength={128} autoCorrect="off" spellCheck={false}
        autoCapitalize="off" autoComplete="off" disabled={erase || pending} value={value} dir="ltr"
        aria-label={t("value")} placeholder={t("value")} aria-invalid={!valid}
        onChange={e => { setReplacement(e.target.value); setError("") }} /></label>
      <button type="button" aria-pressed={erase} disabled={pending} onClick={() => { setError(""); setErase(!erase) }}>
        <Trash2 size={16} />{t("erase")}
      </button>
    </div>}
    <div className="code-replace-status">
      <span role="status">{t("selected", { n: hits.length, files })}</span>
      {!review && <button type="button" disabled={pending || !options.length} onClick={() => toggle(options)}>{t(all ? "none" : "all")}</button>}
    </div>
    <div ref={scroll} className="code-replace-scroll" aria-busy={pending}>
      {review ? <ReplacementPreview batch={review} hits={hits} /> : <>
        {partial && <p className="code-replace-info">{t("part")}</p>}
        {Array.from(groups, ([path, items]) => {
          const allowed = items.filter(hit => hit.match !== value)
          const count = allowed.filter(hit => selected.has(hit)).length
          return <section key={path} className="code-replace-file">
            <h3><label>
              <input type="checkbox" aria-label={path} checked={!!count && count === allowed.length} disabled={pending || !allowed.length}
                ref={el => { if (el) el.indeterminate = count > 0 && count < allowed.length }}
                onChange={() => toggle(items)} />
              <CodeFileMark path={path} /><bdi>{path}</bdi>
              {items[0].snapshot !== undefined && <small>{t("draft")}</small>}
              <small>{count}/{allowed.length}</small>
            </label></h3>
            {items.map(item => <label key={item.row + "-" + item.column} className="code-replace-hit" data-testid="replace-hit">
              <input type="checkbox" aria-label={t("match", { path, row: item.row, col: item.column })}
                checked={selected.has(item) && item.match !== value} disabled={pending || item.match === value}
                onChange={() => toggle([item])} />
              <span>{item.row}:{item.column}</span>
              <code dir="ltr">{item.before}{selected.has(item) && item.match !== value && (erase || !!value) && valid ?
                <><del>{item.match}</del>{!erase && <ins>{value}</ins>}</> : <mark>{item.match}</mark>}{item.after}</code>
            </label>)}
          </section>
        })}
      </>}
    </div>
    {(error || !valid) && <p role="alert">{t(error || "invalid")}</p>}
    <div className="code-replace-bottom">
      {pending && <span role="status"><PensandoBars size={16} />{t("checking")}</span>}
      <button type="button" data-testid="replace-check" disabled={!pending && disabled}
        onKeyDown={e => { if (e.repeat) e.preventDefault() }}
        onClick={e => { if (e.detail <= 1) { if (pending) cancel(); else void verify() } }}>
        {t(pending ? "pause" : review ? "confirm" : "check")}
        {!pending && (review ? <Check size={16} /> : <ArrowRight size={16} />)}
      </button>
    </div>
  </DialogContent>
}
