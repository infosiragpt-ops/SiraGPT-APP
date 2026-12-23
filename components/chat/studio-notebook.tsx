"use client"

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { useTranslations } from "next-intl"
import {
  ArrowDown, ArrowUp, Check, Code2, FileText, NotebookText, Plus, Redo2, Replace, RotateCcw, Search, Trash2, Undo2,
} from "lucide-react"
import { DocumentProblem, MAX_CHARS, type Notebook, type NotebookDraft, type NotebookKind } from "@/lib/documents/model"
import { notebookReview, replaceMatches, revision, type Review } from "@/lib/documents/history"
import { initialNotebook, insertNotebookCell, notebookHasResults, notebookKinds, NOTEBOOK_CELLS } from "@/lib/documents/notebook-draft"
import "./studio-notebook.css"

type Props = {
  book: Notebook
  review: Review
  onChange: (next: Review) => void
  onFailure: (key: string) => void
}
const labels = { code: "nbCode", markdown: "nbMarkdown", raw: "nbRaw" } as const
const icons = { code: Code2, markdown: NotebookText, raw: FileText } as const

/** Only source strings enter the DOM. Outputs, widgets, rich attachments and
 * metadata are opaque and are never rendered, executed or fetched. */
export function StudioNotebook({ book, review, onChange, onFailure }: Props) {
  const t = useTranslations("studio")
  const draft = review.design.notebook ?? initialNotebook(book)
  const { cells, clearOutputs } = draft
  const originals = useMemo(() => new Map(book.cells.map(cell => [cell.id, cell])), [book])
  const [selected, setSelected] = useState(book.cells[0]?.id)
  const [query, setQuery] = useState("")
  const [replacement, setReplacement] = useState("")
  const editor = useRef<HTMLTextAreaElement>(null)
  const filter = useRef<HTMLInputElement>(null)
  const results = useRef<HTMLDivElement>(null)
  const index = Math.max(0, cells.findIndex(cell => cell.id === selected))
  const cell = cells[index]
  const origin = cell && originals.get(cell.id)
  const changed = origin && cell.source !== origin.source
  const label = (i: number) => (i + 1) + " · " + t(labels[cells[i].kind])
  const matches = useMemo(() => cells.flatMap((item, i) => item.source.includes(query) ? [i] : []), [cells, query])
  const canReplace = !!query && replacement !== query
  const removed = cell?.kind === "code" && origin && (changed || clearOutputs)
  const selectedId = cell?.id
  useEffect(() => {
    results.current?.querySelector("button[aria-pressed=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [selectedId, index])

  function fail(cause: unknown) {
    onFailure(cause instanceof DocumentProblem && cause.code === "limit" ? "errorLimit" :
      cause instanceof DocumentProblem && cause.code === "encoding" ? "errorEncoding" : "errorInvalidNotebook")
  }
  function update(next: NotebookDraft, typing = false) {
    try {
      onChange(notebookReview(review, book, next, typing ? { id: cell.id, at: Date.now() } : undefined))
      return true
    } catch (cause) { fail(cause); return false }
  }
  function source(value: string, typing = false) {
    return update({ ...draft, cells: cells.map(item => item === cell ? { ...cell, source: value } : item) }, typing)
  }
  function select(i: number, from = 0, length = 0) {
    setSelected(cells[i]?.id)
    requestAnimationFrame(() => {
      const input = editor.current
      if (input?.dataset.cellId !== cells[i]?.id || !input) return
      input.focus()
      input.setSelectionRange(from, from + length)
    })
  }
  function add(kind: NotebookKind) {
    try {
      const next = insertNotebookCell(book, draft, cell ? index : -1, kind)
      if (update(next)) {
        setQuery("")
        setSelected(next.cells[cell ? index + 1 : 0].id)
        requestAnimationFrame(() => editor.current?.focus())
      }
    } catch (cause) { fail(cause) }
  }
  function move(offset: number) {
    const next = [...cells]
    next.splice(index, 1)
    next.splice(index + offset, 0, cell)
    if (update({ ...draft, cells: next })) setSelected(cell.id)
  }
  function remove() {
    if (!window.confirm(t("nbDeleteConfirm", { n: index + 1 }))) return
    const next = cells.filter(item => item !== cell)
    if (update({ ...draft, cells: next })) setSelected(next[Math.min(next.length - 1, index)]?.id)
  }
  function navigate(direction: "undo" | "redo") {
    const next = revision(review, direction)
    if (next === review) return
    const nextCells = next.design.notebook?.cells ?? book.cells
    const affected = nextCells.find(item => !cells.some(before => before.id === item.id)) ??
      nextCells.find((item, i) => cells[i]?.id === item.id && item.source !== cells[i].source)
    if (affected) setSelected(affected.id)
    else if (!nextCells.some(item => item.id === selectedId)) setSelected(nextCells[Math.min(index, nextCells.length - 1)]?.id)
    onChange(next)
  }
  function findNext() {
    if (!query || !matches.length) return
    const offset = cell?.source.indexOf(query, editor.current?.selectionEnd ?? 0) ?? -1
    if (offset >= 0) return select(index, offset, query.length)
    const i = matches.find(k => k > index) ?? matches[0]
    select(i, cells[i].source.indexOf(query), query.length)
  }
  function replaceOne() {
    const input = editor.current
    if (!canReplace || !input || input.value !== cell.source) return
    const current = cell.source.slice(input.selectionStart, input.selectionEnd)
    let at = current === query ? input.selectionStart : cell.source.indexOf(query, input.selectionEnd)
    if (at < 0) at = cell.source.indexOf(query)
    if (at < 0) return
    if (source(cell.source.slice(0, at) + replacement + cell.source.slice(at + query.length))) {
      select(index, at, replacement.length)
    }
  }
  function replaceAll() {
    if (!canReplace || !matches.length || !window.confirm(t("confirmAll", { count: matches.length }))) return
    try {
      const blocks = cells.map(item => ({ kind: "text" as const, location: item.id, text: item.source }))
      const edits = replaceMatches(blocks, new Map(), query, replacement)
      update({ ...draft, cells: cells.map((item, i) => edits.has(i) ? { ...item, source: edits.get(i)! } : item) })
    } catch (cause) { fail(cause) }
  }
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || (!event.metaKey && !event.ctrlKey) || event.altKey) return
    const key = event.key.toLowerCase()
    if (key === "f") {
      event.preventDefault()
      filter.current?.focus()
      filter.current?.select()
    } else if (!(event.target instanceof HTMLInputElement) && (key === "z" || key === "y")) {
      event.preventDefault()
      navigate(key === "y" || event.shiftKey ? "redo" : "undo")
    }
  }

  return <div className="studio-work studio-review studio-notebook" data-testid="studio-notebook" onKeyDown={keyboard}>
    <aside>
      <div className="studio-search">
        <Search />
        <input ref={filter} type="search" aria-label={t("nbFind")} placeholder={t("nbFind")} value={query} maxLength={200}
          onChange={e => setQuery(e.target.value)} onKeyDown={e => {
            if (e.key === "Enter") { e.preventDefault(); findNext() }
          }} />
      </div>
      <div className="studio-meta">
        <span>{t("nbCount", { n: matches.length })}</span>
        <span>Jupyter 4.{book.minor}</span>
      </div>
      <div ref={results} className="studio-results">
        {!matches.length && <p>{t(cells.length ? "nothing" : "nbEmpty")}</p>}
        {matches.map(i => {
          const item = cells[i]
          return <button type="button" key={item.id} data-block-index={i} aria-pressed={i === index}
            onClick={() => select(i, item.source.indexOf(query), query.length)}>
            <span>{label(i)}{item.source !== originals.get(item.id)?.source && <Check />}</span>
            <strong dir="auto">{item.source.slice(0, 95) || t("empty")}</strong>
          </button>
        })}
      </div>
    </aside>
    <div className="studio-page">
      <div className="studio-tools">
        <h3>{cell ? label(index) : t("tplNotebook")}</h3>
        <button type="button" title={t("undo")} aria-label={t("undo")} disabled={!review.undo.length} onClick={() => navigate("undo")}><Undo2 /></button>
        <button type="button" title={t("redo")} aria-label={t("redo")} disabled={!review.redo.length} onClick={() => navigate("redo")}><Redo2 /></button>
        {cell && <>
          <button type="button" disabled={index === 0} title={t("nbUp")} aria-label={t("nbUp")} onClick={() => move(-1)}><ArrowUp /></button>
          <button type="button" disabled={index === cells.length - 1} title={t("nbDown")} aria-label={t("nbDown")} onClick={() => move(1)}><ArrowDown /></button>
          <button type="button" disabled={!changed} title={t("reset")} aria-label={t("reset")} onClick={() => origin && source(origin.source)}><RotateCcw /></button>
          <button type="button" title={t("nbDelete")} aria-label={t("nbDelete")} onClick={remove}><Trash2 /></button>
        </>}
      </div>
      <div className="studio-nb-insert" role="group" aria-label={t("nbInsert")}>
        {notebookKinds.map(kind => {
          const Icon = icons[kind]
          return <button type="button" key={kind} data-testid={"nb-add-" + kind} disabled={cells.length >= NOTEBOOK_CELLS}
            onClick={() => add(kind)}><Plus /><Icon />{t(labels[kind])}</button>
        })}
      </div>
      {query && <div className="studio-replace">
        <input aria-label={t("replacement")} placeholder={t("replacement")} value={replacement} maxLength={2000}
          onChange={e => setReplacement(e.target.value)} />
        <button type="button" title={t("nextMatch")} aria-label={t("nextMatch")} disabled={!matches.length} onClick={findNext}><Search /></button>
        <button type="button" title={t("replaceOne")} aria-label={t("replaceOne")} disabled={!canReplace || !cell?.source.includes(query)} onClick={replaceOne}><Replace /></button>
        <button type="button" disabled={!canReplace || !matches.length} onClick={replaceAll}>{t("replaceAll")}</button>
      </div>}
      {cell ? <>
        <textarea key={cell.id} ref={editor} id="studio-revision" data-testid="studio-revision"
          data-cell-id={cell.id} data-source="true" spellCheck={false} autoCapitalize="off" autoCorrect="off"
          aria-label={label(index)} value={cell.source} maxLength={MAX_CHARS}
          onChange={e => source(e.target.value, true)} />
        <div className="studio-meta" aria-live="polite">
          <span>{t("nbChars", { n: cell.source.length })}</span>
          {cell.kind === "code" ? <span>{removed ? t("nbRemoved") :
            t("nbSaved", { n: origin?.outputCount ?? 0 })}</span> :
            origin?.attachments ? <span>{t("nbAttachments", { n: origin.attachments })}</span> : null}
        </div>
      </> : <div className="studio-nb-empty"><NotebookText />{t("nbEmpty")}</div>}
      {notebookHasResults(book) && <label className="studio-checkbox">
        <input type="checkbox" checked={clearOutputs} onChange={e => update({ ...draft, clearOutputs: e.target.checked })} />
        {t("nbClear")}
      </label>}
      <p className="studio-caption">{t("nbPrivacy")}</p>
    </div>
  </div>
}
