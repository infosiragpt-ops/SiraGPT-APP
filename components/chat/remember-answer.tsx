"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { Brain } from "lucide-react"
import { toast } from "sonner"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { TopicSelect } from "@/components/settings/memory-topic-select"
import { useTextareaSelection } from "@/lib/chat/use-textarea-selection"
import { useAuth } from "@/lib/auth-context-integrated"
import { MEMORY_NOTE_LIMIT, noteText, saveReviewedNote, withinNoteLimit, type NoteSaveOutcome } from "@/lib/chat/review-memory"
import "./remember-answer.css"

type ReviewProps = {
  owner: string
  content: string
  track: (save: () => Promise<NoteSaveOutcome>) => Promise<NoteSaveOutcome | undefined>
  dismiss: () => void
  returnFocus: () => void
}

export function RememberAnswer({ owner, content, track, dismiss, returnFocus }: ReviewProps) {
  const t = useTranslations("memorySettings")
  const { user } = useAuth()
  const current = Boolean(owner && owner === user?.id)
  const original = React.useMemo(() => noteText(content), [content])
  const long = original.length > MEMORY_NOTE_LIMIT
  const [value, setValue] = React.useState(long ? "" : original)
  const sourceText = React.useMemo(() => content.replace(/\r\n?/g, "\n"), [content])
  const [topic, setTopic] = React.useState("knowledge")
  const [error, setError] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const sending = React.useRef(false)
  const active = React.useRef(false)
  const field = React.useRef<HTMLTextAreaElement>(null)
  const source = React.useRef<HTMLTextAreaElement>(null)
  const { bind, selection, selected } = useTextareaSelection(source, true)
  const snippet = noteText(sourceText.slice(selection.start, selection.end))
  const id = React.useId()
  const text = noteText(value)
  const valid = withinNoteLimit(text)
  const invalid = !valid && value.length > 0
  const validSelection = withinNoteLimit(snippet)

  React.useEffect(() => {
    active.current = current
    if (!current) dismiss()
    return () => { active.current = false }
  }, [current, dismiss])

  const replace = (next: string) => {
    setValue(next)
    setError("")
  }
  const save = async () => {
    if (sending.current || !active.current || !current || !valid) return
    sending.current = true
    setError("")
    setBusy(true)
    try {
      const outcome = await track(() => saveReviewedNote(owner, text, topic))
      if (!active.current) return
      if (!outcome) throw new Error("missing_receipt")
      toast.success(t(outcome))
      dismiss()
    } catch (failure) {
      if (!active.current) return
      const code = (failure as { code?: string })?.code
      setError(code === "memory_account_changed" ? t("accountChanged")
        : code === "memory_write_rate_limited" ? t("limited")
        : code === "memory_text_looks_like_secret" ? t("sensitive")
        : code === "memory_clear_in_progress" || code === "memory_write_pending" ? t("pending")
        : t("saveError"))
      sending.current = false
      setBusy(false)
    }
  }

  if (!current) return null
  return (
    <Dialog open onOpenChange={open => { if (!open && !sending.current) dismiss() }}>
      <DialogContent className="remember-answer" overlayClassName="remember-backdrop" showCloseButton={false}
        onPaste={event => event.stopPropagation()}
        onDragOver={event => { event.stopPropagation(); event.preventDefault() }}
        onDrop={event => { event.stopPropagation(); event.preventDefault() }}
        onOpenAutoFocus={event => {
          event.preventDefault()
          const initial = long ? source : field
          initial.current?.focus({ preventScroll: true })
        }}
        onCloseAutoFocus={event => {
          event.preventDefault()
          returnFocus()
        }}>
        <DialogTitle className="note-title"><Brain aria-hidden />{t("rememberTitle")}</DialogTitle>
        <DialogDescription className="note-help">{t("rememberSummary")}</DialogDescription>
        {long && <div className="note-source">
          <label htmlFor={id + "-original"}>{t("rememberSource")}</label>
          <span className="note-help" id={id + "-hint"}>{t("rememberLong")}</span>
          <textarea ref={bind} id={id + "-original"} aria-describedby={id + "-hint"} rows={5}
            aria-readonly="true" inputMode="none" spellCheck={false} autoComplete="off"
            onCut={event => event.preventDefault()} onPaste={event => event.preventDefault()}
            onChange={event => { event.currentTarget.value = sourceText; selected(event.currentTarget) }}
            value={sourceText} dir="auto" disabled={busy} onSelect={event => selected(event.currentTarget)} />
          <div className="note-line">
            <button type="button" disabled={busy || !validSelection} onClick={() => {
              const node = source.current
              if (!node || node.value !== sourceText) return
              const chosen = noteText(node.value.slice(node.selectionStart, node.selectionEnd))
              if (!withinNoteLimit(chosen) || snippet !== chosen) return
              replace(chosen)
              field.current?.focus()
            }}>{t("rememberUse")}</button>
            <span className="note-help" role="status">{snippet.length > MEMORY_NOTE_LIMIT ? t("rememberTooLong") : ""}</span>
          </div>
        </div>}
        <div className="note-draft">
          <div className="note-line">
            <label htmlFor={id}>{t("rememberText")}</label>
            <span id={id + "-count"} className="note-count" data-invalid={invalid}>{text.length}/{MEMORY_NOTE_LIMIT}</span>
          </div>
          <textarea ref={field} id={id} dir="auto" rows={4} value={value} disabled={busy}
            placeholder={t("rememberPrompt")} aria-invalid={invalid || !!error}
            aria-describedby={id + "-count " + id + "-validation"} onChange={event => replace(event.currentTarget.value)} />
          <div id={id + "-validation"} className="note-help" aria-live="polite">
            {invalid ? t("rememberLimit") : text !== value ? t("rememberLine") : ""}
          </div>
        </div>
        <div className="note-line note-topic">
          <span>{t("category")}</span>
          <TopicSelect value={topic} onChange={setTopic} disabled={busy} />
        </div>
        {error && <div role="alert">{error}</div>}
        <div className="note-actions">
          <button type="button" disabled={busy} onClick={dismiss}>{t("rememberCancel")}</button>
          <button type="button" className="note-save" disabled={!valid || busy} onClick={save}>
            {busy ? t("rememberBusy") : t("rememberTitle")}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
