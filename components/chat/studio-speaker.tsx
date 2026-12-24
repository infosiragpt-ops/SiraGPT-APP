"use client"

import { useId, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { Check, ChevronDown, NotebookPen, Quote, RotateCcw, Trash2 } from "lucide-react"
import { MAX_SPEAKER_CHARS, type Changes } from "@/lib/documents/model"
import { changeSpeaker, type Review } from "@/lib/documents/history"
import { speakerCitation } from "@/lib/documents/presenter"
import type { ReaderCitations } from "@/lib/documents/reader-report"
import { StudioCitationChoice } from "./studio-citation-choice"

/** Remount on slide identity, not its position. Notes never appear in the
 * body search, thumbnails or the projected-text editor. */
export function StudioSpeaker({ index, notes, review, onChange, onError, notebook }: {
  index: number
  notes: Changes
  review: Review
  notebook?: { page: number; citations: ReaderCitations }
  onChange: (next: Review) => void
  onError: (error: unknown) => void
}) {
  const t = useTranslations("studio")
  const cite = useTranslations("readerCitation")
  const id = useId()
  const input = useRef<HTMLTextAreaElement>(null)
  const [number, setNumber] = useState(notebook?.citations.initial.number)
  const [open, setOpen] = useState(false)
  const original = notes.get(index)!
  const text = review.design.speakerNotes?.get(index) ?? original
  const choice = notebook?.citations.options.find(option => option.number === number)
  const plan = open && choice ? speakerCitation(text, choice.text) : undefined
  function edit(next: string, typing = false) {
    try { onChange(changeSpeaker(review, notes, index, next, typing ? Date.now() : undefined)) }
    catch (error) { onError(error) }
  }
  function append() {
    if (plan?.status !== "ready") return
    edit(plan.text)
    // The source range and prior notes stay untouched. Reveal the addition
    // only if the same editor still contains the exact reviewed update.
    requestAnimationFrame(() => {
      const area = input.current
      if (!area || area.value !== plan.text) return
      area.focus()
      area.setSelectionRange(plan.text.length, plan.text.length)
      area.scrollTop = area.scrollHeight
    })
  }
  return <section className="studio-speaker">
    <div className="studio-speaker-head">
      <button type="button" className="studio-speaker-toggle" data-testid="speaker-toggle" aria-expanded={open}
        aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
        <NotebookPen aria-hidden /><span>{t("speakerTitle")}</span>
        {original !== text ? <Check aria-label={t("speakerChanged")} /> : !!text && <i role="img" aria-label={t("speakerPresent")} />}
        <ChevronDown aria-hidden />
      </button>
      {open && <>
        <button type="button" disabled={text === original} data-testid="speaker-revert" title={t("speakerRevert")}
          aria-label={t("speakerRevert")} onClick={() => edit(original)}><RotateCcw aria-hidden /></button>
        <button type="button" disabled={!text} data-testid="speaker-clear" title={t("speakerClear")}
          aria-label={t("speakerClear")} onClick={() => edit("")}><Trash2 aria-hidden /></button>
      </>}
    </div>
    {open && <div id={id}>
      <textarea ref={input} data-testid="speaker-text" data-note-editor="" aria-label={t("speakerEdit")} dir="auto" value={text}
        rows={4} maxLength={MAX_SPEAKER_CHARS} placeholder={t("speakerPlaceholder")} onChange={e => edit(e.currentTarget.value, true)} />
      <div className="studio-caption"><span>{t("speakerHint")}</span><span>{text.length} / {MAX_SPEAKER_CHARS}</span></div>
      {notebook && <div className="studio-citation-choice">
        <StudioCitationChoice citations={notebook.citations} choice={choice} onSelect={setNumber} target="speaker" />
        <button type="button" className="studio-use-citation" data-testid="speaker-use-citation"
          disabled={plan?.status !== "ready"} onClick={append}>
          <Quote aria-hidden />{cite("appendSlide", { n: notebook.page })}
        </button>
        {plan && plan.status !== "ready" && <p className="studio-caption" role="status">
          {cite(plan.status === "present" ? "alreadyInSlide" : "slideFull")}
        </p>}
      </div>}
    </div>}
  </section>
}
