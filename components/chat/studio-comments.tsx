"use client"

import { MessageSquareText, Trash2 } from "lucide-react"
import { useTranslations } from "next-intl"
import { MAX_COMMENT_CHARS } from "@/lib/documents/comments"
import type { WordNote } from "@/lib/documents/model"

export function commentId(index: number, start: number) {
  return "studio-note-" + index + "-" + start
}

type Props = {
  index: number
  text: string
  notes: readonly WordNote[]
  onSelect: (note: WordNote) => void
  onChange?: (note: WordNote, text: string | null) => void
}

export function StudioComments({ index, text, notes, onSelect, onChange }: Props) {
  const t = useTranslations("studio")
  if (!notes.length) return null
  return <section className="studio-comments" aria-label={t("comments")}>
    <h4><MessageSquareText aria-hidden="true" />{t("comments")} · {notes.length}</h4>
    {notes.map((note, i) => {
      const quote = text.slice(note.start, note.end)
      const id = commentId(index, note.start)
      return <div key={note.start + "-" + note.end + "-" + i} data-testid="studio-note" className="studio-comment">
        <div>
          <button type="button" onClick={() => onSelect(note)} title={t("locateComment")} aria-label={t("locateComment")}>
            <span dir="auto">{quote}</span>
          </button>
          {onChange && <button type="button" onClick={() => onChange(note, null)}
            title={t("removeComment")} aria-label={t("removeComment")}><Trash2 /></button>}
        </div>
        {onChange ? <textarea id={id} data-note-editor aria-label={t("commentBody", { count: i + 1 })}
          rows={2} maxLength={MAX_COMMENT_CHARS} placeholder={t("commentPlaceholder")}
          value={note.text} onChange={event => onChange(note, event.target.value)} dir="auto" /> :
          <p dir="auto">{note.text}</p>}
      </div>
    })}
    {onChange && <p className="studio-caption">{t("commentAuthor")}</p>}
  </section>
}
