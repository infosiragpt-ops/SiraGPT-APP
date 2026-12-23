"use client"

import { useEffect, useId, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { ArrowLeft, ArrowRight, CaseSensitive, Replace, Search, Square, WholeWord } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { PensandoBars } from "@/components/pensando-bars"
import { projectsCodexApi } from "@/lib/codex/api/projects"
import { mergeResults, validSearch, type LocalSource, type SearchHit, type SearchPage } from "@/lib/agentes-coding/editor-search"
import { CodeFileMark } from "./coding-quick-open"
import { CodingReplace, type ReplaceProps } from "./coding-replace"
import { canReplace } from "@/lib/agentes-coding/editor-replace"
import "./coding-project-search.css"

type Props = {
  id: string
  initial: string
  local: readonly LocalSource[]
  busy: boolean
  replace?: ReplaceProps
  onOpen: (hit: SearchHit) => void
  onNames: () => void
  onDismiss: () => void
}

export function CodingProjectSearch({ id, initial, local, busy, replace, onOpen, onNames, onDismiss }: Props) {
  const t = useTranslations("projectSearch")
  const tr = useTranslations("projectReplace")
  const [replacing, setReplacing] = useState(false)
  const [query, setQuery] = useState(initial)
  const [filter, setFilter] = useState("")
  const [matchCase, setCase] = useState(false)
  const [wholeWord, setWord] = useState(false)
  const [draftsOnly, setDraftsOnly] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const [page, setPage] = useState<SearchPage | null>(null)
  const [index, setIndex] = useState(0)
  const active = useRef<AbortController | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useId()
  const results = page?.hits || []
  const selected = results[index] ? list + "-" + index : undefined
  useEffect(() => () => {
    active.current?.abort()
    active.current = null
  }, [])
  useEffect(() => {
    if (selected) document.getElementById(selected)?.scrollIntoView?.({ block: "nearest" })
  }, [selected])

  function reset() {
    active.current?.abort()
    active.current = null
    setPending(false)
    setPage(null)
    setError("")
    setIndex(0)
  }
  async function run() {
    if (active.current) return
    reset()
    const params = { query, filter, matchCase, wholeWord }
    if (!validSearch(params)) { setError("invalid"); return }
    input.current?.focus()
    if (draftsOnly) {
      setPage(mergeResults(params, local))
      return
    }
    const controller = new AbortController()
    active.current = controller
    setPending(true)
    try {
      const result = await projectsCodexApi.searchEditorFiles(id, params, controller.signal)
      if (active.current === controller) setPage(mergeResults(params, local, result))
    } catch (e) {
      if (active.current !== controller || controller.signal.aborted) return
      setError((e as { status?: number })?.status === 409 ? "busy" : "older")
      if (local.length) setPage(mergeResults(params, local))
    } finally {
      if (active.current === controller) {
        setPending(false)
        active.current = null
      }
    }
  }

  function choose(hit?: SearchHit) {
    if (busy || !hit) return
    onOpen(hit)
  }
  return <Dialog open onOpenChange={visible => { if (!visible) onDismiss() }}>
    {replacing && replace && page ? <CodingReplace id={id} page={page} busy={busy} {...replace}
      query={{ query, filter, matchCase, wholeWord }} back={() => setReplacing(false)} /> :
    <DialogContent className="code-quick-open code-text-search" data-testid="coding-search"
      onKeyDown={e => e.stopPropagation()}
      onOpenAutoFocus={e => { e.preventDefault(); input.current?.select() }}>
      <div className="code-text-title">
        <button type="button" title={t("back")} aria-label={t("back")} onClick={onNames}><ArrowLeft size={18} /></button>
        <DialogTitle>{t("title")}</DialogTitle>
        {replace && page && results.some(canReplace) && <button type="button"
          className="code-open-contents code-replace-open" data-testid="replace-open" disabled={busy}
          onClick={() => setReplacing(true)} aria-label={tr("open")} title={tr("open")}>
          <Replace size={17} /><span>{tr("open")}</span>
        </button>}
      </div>
      <DialogDescription className="sr-only">{t("detail")}</DialogDescription>
      <form onSubmit={e => { e.preventDefault(); if (pending) reset(); else void run() }}>
        <div className="code-path-search">
          <Search aria-hidden size={18} />
          <input ref={input} role="combobox" aria-autocomplete="none" aria-activedescendant={selected}
            aria-controls={list} aria-expanded={!!results.length} aria-label={t("input")} placeholder={t("input")}
            autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={128}
            onChange={e => { reset(); setQuery(e.target.value) }} value={query} onKeyDown={e => {
              if (e.nativeEvent.isComposing) return
              if (e.key === "Enter" && (results.length || pending || e.repeat)) {
                e.preventDefault()
                if (!e.repeat) choose(results[index])
              } else if (results.length && ["ArrowDown", "ArrowUp"].includes(e.key)) {
                e.preventDefault()
                setIndex((index + results.length + (e.key === "ArrowDown" ? 1 : -1)) % results.length)
              }
            }} />
          <button type="button" title={t("matchCase")} aria-label={t("matchCase")} aria-pressed={matchCase}
            onClick={() => { reset(); setCase(!matchCase) }}><CaseSensitive size={20} /></button>
          <button type="button" title={t("wholeWord")} aria-label={t("wholeWord")} aria-pressed={wholeWord}
            onClick={() => { reset(); setWord(!wholeWord) }}><WholeWord size={18} /></button>
        </div>
        <div className="code-text-options">
          <input type="text" aria-label={t("filter")} placeholder={t("hint")} maxLength={128}
            value={filter} autoComplete="off" spellCheck={false} autoCapitalize="off" autoCorrect="off"
            onChange={e => { reset(); setFilter(e.target.value) }} />
          <label><input type="checkbox" checked={draftsOnly}
            onChange={e => { reset(); setDraftsOnly(e.target.checked) }} />{t("local")}</label>
          <button type="submit" disabled={!query.trim()} title={t(pending ? "pause" : "run")} aria-label={t(pending ? "pause" : "run")}>
            {pending ? <Square size={15} /> : <ArrowRight size={16} />}<span>{t(pending ? "pause" : "run")}</span>
          </button>
        </div>
      </form>

      {error && <p role="alert">{t(error)}</p>}
      <div role="status" className="code-text-summary">
        {pending ? <span><PensandoBars size={16} />{t("loading")}</span> : page ? <>
          <span>{t("total", { n: results.length, files: page.scanned, drafts: page.drafts })}</span>
          {page.truncated && <span>{t("limit")}</span>}
          {page.skipped > 0 && <span>{t("skip", { count: page.skipped })}</span>}
          {!error && !results.length && <span>{t("none")}</span>}
        </> : error ? null : t("detail")}
      </div>
      <ul id={list} role="listbox" aria-label={t("results")} aria-busy={pending}>
        {results.map((item, i) => <li key={i} id={list + "-" + i} role="option" aria-selected={index === i}
          aria-disabled={busy} data-testid="code-result" onClick={() => choose(item)}>
          <div>
            <CodeFileMark path={item.path} /><bdi title={item.path}>{item.path}</bdi>
            {item.snapshot !== undefined && <small>{t("draft")}</small>}
            <span title={t("where", { row: item.row, col: item.column })}>{item.row}:{item.column}</span>
          </div>
          <code dir="ltr">{item.before}<mark>{item.match}</mark>{item.after}
            {item.before === undefined && <small>{t("hidden")}</small>}</code>
        </li>)}
      </ul>
    </DialogContent>}
  </Dialog>
}
