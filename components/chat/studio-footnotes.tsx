"use client"

import { useId, useMemo, useRef, useState } from "react"
import { ArrowUpRight, Check, Pencil, Search, Superscript, Trash2, X } from "lucide-react"
import { useTranslations } from "next-intl"
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { changeFootnote, type Review } from "@/lib/documents/history"
import { insertReaderNote } from "@/lib/documents/word-bibliography"
import { boundary } from "@/lib/documents/marks"
import { NOTE_CHARS } from "@/lib/documents/footnote-draft"
import type { ReaderCitations } from "@/lib/documents/reader-report"
import { DocumentProblem, type EditableCopy, type WordFootnote } from "@/lib/documents/model"
import { StudioCitationChoice } from "./studio-citation-choice"
import "./studio-footnotes.css"

type Location = { index: number; note: WordFootnote }
export type FootnoteEdit = Location & { base: Review; doc: EditableCopy }
type Props = { doc: EditableCopy; state: Review; locate: (i: number, note: WordFootnote) => void }

// Keep the paragraph ordinal independent of the search filter. A note number
// here is its position among this paragraph's marks, not Word's page numbering.
function excerpt(text: string, { start, end }: WordFootnote) {
  let left = Math.max(start - 28, 0), right = Math.min(end + 28, text.length)
  if (!boundary(text, left)) left++
  if (!boundary(text, right)) right--
  const cut = start + 160
  const anchor = end <= cut ? text.slice(start, end) : text.slice(start, boundary(text, cut) ? cut : cut - 1) + "…"
  return {
    before: (left ? "…" : "") + text.slice(left, start),
    anchor,
    after: text.slice(end, right) + (right < text.length ? "…" : ""),
  }
}

function NoteExcerpt({ sample }: { sample: ReturnType<typeof excerpt> }) {
  return <span dir="auto">{sample.before}<strong>‹{sample.anchor}›</strong>{sample.after}</span>
}

export function FootnoteIndex({ doc, state, locate }: Props) {
  const t = useTranslations("studio")
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [limit, setLimit] = useState(50)
  const target = useRef<Location | null>(null)
  const search = useRef<HTMLInputElement>(null)
  const items = useMemo(() => doc.blocks.flatMap((block, index) => {
    const records = state.design.footnotes?.get(index) ?? block.originalFootnotes
    if (!records) return []
    const value = state.value.get(index) ?? block.text
    return records.map((note, i) => ({
      index, note, anchor: value.slice(note.start, note.end), position: i + 1,
      count: records.length, sample: excerpt(value, note),
    }))
  }), [doc.blocks, state.design.footnotes, state.value])
  if (!items.length) return null
  const normalized = query.toLowerCase().trim()
  const matches = !normalized ? items : items.filter(({ note, anchor }) =>
    note.text.toLowerCase().includes(normalized) || anchor.toLowerCase().includes(normalized))
  const heading = t("footnoteIndex", { count: items.length })
  return <Dialog open={open} onOpenChange={next => {
    if (next) { setQuery(""); setLimit(50); target.current = null }
    setOpen(next)
  }}>
    <DialogTrigger asChild>
      <button type="button" className="studio-next-comment" data-testid="open-footnotes">
        <Superscript aria-hidden />{heading}
      </button>
    </DialogTrigger>
    <DialogContent className="studio-shell studio-footnote-dialog" data-testid="footnote-index" showCloseButton={false}
      onOpenAutoFocus={event => { event.preventDefault(); search.current?.focus({ preventScroll: true }) }}
      onCloseAutoFocus={event => {
        if (!target.current) return
        event.preventDefault()
        locate(target.current.index, target.current.note)
      }}
      onKeyDown={event => {
        event.stopPropagation()
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") event.preventDefault()
      }}
      onPaste={event => event.stopPropagation()} onDrop={e => { e.preventDefault(); e.stopPropagation() }}>
      <div className="studio-head">
        <DialogTitle><Superscript />{heading}</DialogTitle>
        <button type="button" className="studio-close" aria-label={t("close")} onClick={() => setOpen(false)}><X /></button>
      </div>
      <div className="footnote-editor">
        <DialogDescription className="studio-caption">{t("footnoteIndexHelp")}</DialogDescription>
        <label className="studio-search">
          <Search />
          <input ref={search} type="search" value={query} aria-label={t("footnoteSearch")} placeholder={t("footnoteSearch")} maxLength={180}
            autoComplete="off" onChange={e => { setLimit(50); setQuery(e.target.value) }} />
        </label>
        <ul className="footnote-findings">
          {matches.slice(0, limit).map(({ index, note, position, count, sample }) => <li key={index + "-" + note.end}>
            <button type="button" onClick={() => {
              target.current = { index, note }
              setOpen(false)
            }}>
              <span>{t("footnoteAt", { n: doc.blocks[index].location })} · {count > 1
                ? <>{t("footnoteOrder", { position, count })}<br /><NoteExcerpt sample={sample} /></>
                : <bdi>{sample.anchor}</bdi>}</span>
              <bdi>{note.text}</bdi>
              <ArrowUpRight aria-hidden />
            </button>
          </li>)}
        </ul>
        {!matches.length && <p role="status" className="studio-caption">{t("footnoteMissing")}</p>}
        {matches.length > limit && <button type="button" onClick={() => setLimit(n => n + 50)}>{t("more")}</button>}
      </div>
    </DialogContent>
  </Dialog>
}

type Linked = { text: string; list: readonly WordFootnote[]; onSelect: (note: WordFootnote) => void; onEdit: (note: WordFootnote) => void }

export function FootnoteRows({ text, list, onSelect, onEdit }: Linked) {
  const t = useTranslations("studio")
  const group = useId()
  return <section className="studio-footnotes" aria-label={t("footnoteList")} data-testid="footnote-list">
    <h4><Superscript />{t("footnoteList")}</h4>
    {list.map((note, i) => {
      const order = list.length > 1 ? t("footnoteOrder", { position: i + 1, count: list.length }) : undefined
      const context = order ? group + "-" + note.end : undefined
      const sample = excerpt(text, note)
      return <div key={note.end}>
        <button type="button" data-testid="footnote-locate" title={t("footnoteLocate")} onClick={() => onSelect(note)}
          aria-label={order && sample.anchor + " · " + t("footnoteLocate") + " · " + order} aria-describedby={context}>
          <bdi>{text.slice(note.start, note.end)}</bdi>
          <ArrowUpRight />
        </button>
        <button type="button" data-testid="footnote-change" title={t("footnoteChange")} onClick={() => onEdit(note)}
          aria-label={order ? t("footnoteChange") + " · " + order : t("footnoteChange")} aria-describedby={context}>
          <Pencil />
        </button>
        {order && <span className="studio-caption col-span-full px-2.5 [overflow-wrap:anywhere]">
          {order} · <span id={context}><NoteExcerpt sample={sample} /></span>
        </span>}
        <p dir="auto">{note.text}</p>
      </div>
    })}
  </section>
}

type EditorProps = Props & { entry: FootnoteEdit; save: (next: Review) => void; close: () => void; readerCitation?: string | ReaderCitations }

export function FootnoteEditor({ doc, state, entry, save, close, locate, readerCitation }: EditorProps) {
  const t = useTranslations("studio")
  const cite = useTranslations("readerCitation")
  const { index, note } = entry
  const citations = typeof readerCitation === "string" ? undefined : readerCitation
  const [number, setNumber] = useState(citations?.initial.number)
  const choice = citations?.options.find(option => option.number === number)
  const citationText = typeof readerCitation === "string" ? readerCitation : choice?.text
  const picked = useRef<ReaderCitations["initial"] | undefined>(undefined)
  const [value, setValue] = useState(note.text)
  const [error, setError] = useState("")
  const input = useRef<HTMLTextAreaElement>(null)
  const applied = useRef(false)
  const stale = entry.base !== state || entry.doc !== doc
  const body = entry.base.value.get(index) ?? entry.doc.blocks[index].text
  const { start, end } = note
  const invalid = value.length > NOTE_CHARS || /[\r\n\t]/.test(value)
  const dirty = value !== note.text
  const canSave = !invalid && !stale && !!value.trim() && dirty
  function commit(text: string | null) {
    if (stale || applied.current || (text !== null && !canSave)) return
    try {
      const next = citations && picked.current?.reference && picked.current.text === text
        ? insertReaderNote(state, doc, index, note, citations, picked.current)
        : changeFootnote(state, doc.blocks, index, note, text)
      applied.current = true
      save(next)
      close()
    } catch (error) {
      const issue = error instanceof DocumentProblem && error.code
      setError(t(issue === "footnoteText" || issue === "encoding" ? "errorFootnoteText" :
        issue === "limit" ? "errorLimit" : "errorFootnoteAnchor"))
    }
  }
  return <Dialog open onOpenChange={open => { if (!open) close() }}>
    <DialogContent className="studio-shell studio-footnote-dialog" data-testid="footnote-editor" showCloseButton={false}
      onInteractOutside={e => { if (dirty) e.preventDefault() }}
      onOpenAutoFocus={e => { e.preventDefault(); input.current?.focus({ preventScroll: true }) }}
      onCloseAutoFocus={e => { if (!stale) { e.preventDefault(); locate(index, note) } }}
      onKeyDown={event => {
        event.stopPropagation()
        if (event.nativeEvent.isComposing) return
        if ((event.ctrlKey || event.metaKey) && (event.key.toLowerCase() === "s" || event.key === "Enter")) {
          event.preventDefault()
          commit(value)
        }
      }}
      onDrop={e => { e.stopPropagation(); e.preventDefault() }} onPaste={e => e.stopPropagation()}>

      <div className="studio-head">
        <DialogTitle><Superscript />{t(note.text ? "footnoteChange" : "footnoteAdd")}</DialogTitle>
        <button type="button" className="studio-close" aria-label={t("close")} onClick={close}><X /></button>
      </div>
      <div className="footnote-editor">
        <DialogDescription className="studio-caption">{t("footnoteHelp")}</DialogDescription>
        <blockquote dir="auto" data-testid="footnote-context">
          {start > 90 && "…"}{body.slice(Math.max(0, start - 90), start)}
          <mark>{body.slice(start, end)}</mark><sup aria-hidden>✱</sup>
          {body.slice(end, end + 90)}{body.length > end + 90 && "…"}
        </blockquote>
        {readerCitation && !stale && !note.text && !value && <div className="studio-citation-choice">
          {citations && <StudioCitationChoice citations={citations} choice={choice} onSelect={setNumber} target="footnote" />}
          <button type="button" className="studio-use-citation" data-testid="footnote-use-citation"
            disabled={!citationText} onClick={() => {
              if (!citationText) return
              setError("")
              picked.current = choice
              setValue(citationText)
              input.current?.focus()
            }}>
            <Superscript aria-hidden />{cite("use")}
          </button>
        </div>}
        <label>{t("footnoteBody")}
          <textarea ref={input} autoComplete="off" dir="auto" placeholder={t("footnotePlaceholder")}
            data-testid="footnote-body" value={value} aria-invalid={invalid}
            onChange={e => { picked.current = undefined; setError(""); setValue(e.target.value) }} />
        </label>
        <div className="studio-meta">
          <span>{t("footnoteHint")}</span>
          <span>{value.length} / {NOTE_CHARS}</span>
        </div>
        {(error || stale || invalid) && <p role="alert" className="studio-error">
          {stale ? t("footnoteStale") : invalid ? t("errorFootnoteText") : error}
        </p>}
      </div>

      <div className="studio-bottom">
        {note.id === undefined && !!note.text && <button type="button" aria-label={t("footnoteRemove")}
          className="footnote-remove" title={t("footnoteRemove")} disabled={stale} onClick={() => commit(null)}><Trash2 /></button>}
        <button type="button" onClick={close}>{t("chartCancel")}</button>
        <button type="button" className="studio-primary" data-testid="footnote-save" disabled={!canSave}
          onClick={() => commit(value)}><Check />{t("footnoteSave")}</button>
      </div>
    </DialogContent>
  </Dialog>
}
