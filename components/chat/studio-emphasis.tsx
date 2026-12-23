"use client"

import type { RefObject } from "react"
import { useTextareaSelection } from "@/lib/chat/use-textarea-selection"
import { Bold, Highlighter, Italic, MessageSquarePlus, Superscript, Underline } from "lucide-react"
import { useTranslations } from "next-intl"
import { segments } from "@/lib/documents/marks"
import { MAX_CHARS, type Mark, type Emphasis } from "@/lib/documents/model"

const icons = { bold: Bold, italic: Italic, underline: Underline, highlight: Highlighter }
const keys = new Map<string, Emphasis>([["b", "bold"], ["i", "italic"], ["u", "underline"]])

type Props = {
  editor: RefObject<HTMLTextAreaElement>
  text: string
  marks?: readonly Mark[]
  highlight: boolean
  onChange: (text: string) => void
  onFootnote?: (start: number, end: number) => void
  onComment?: (start: number, end: number) => void
  onStyle: (start: number, end: number, style: Emphasis) => void
}

export function StudioEmphasis({ editor, text, marks = [], highlight, onChange, onStyle, onComment, onFootnote }: Props) {
  const t = useTranslations("studio")
  const { bind, selection, selected } = useTextareaSelection(editor)
  function comment() {
    const node = editor.current
    if (node?.value === text && node.selectionStart !== node.selectionEnd) onComment?.(node.selectionStart, node.selectionEnd)
  }
  function footnote() {
    const node = editor.current
    if (node?.value === text && node.selectionStart !== node.selectionEnd) onFootnote?.(node.selectionStart, node.selectionEnd)
  }
  function apply(style: Emphasis) {
    const node = editor.current
    if (!node || node.value !== text || node.selectionStart === node.selectionEnd) return
    const { selectionStart: start, selectionEnd: end, selectionDirection } = node
    onStyle(start, end, style)
    node.focus({ preventScroll: true })
    node.setSelectionRange(start, end, selectionDirection)
  }
  return <>
    <div className="studio-mark-tools" role="group" aria-label={t("styleSelection")}>
      {(Object.keys(icons) as Emphasis[]).map(style => {
        if (style === "highlight" && !highlight) return null
        const Icon = icons[style]
        return <button key={style} type="button" title={t(style)} aria-label={t(style)}
          aria-pressed={marks.some(mark => mark.style === style && mark.start === selection.start && mark.end === selection.end)}
          data-testid={"style-" + style} disabled={selection.start === selection.end}
          onMouseDown={event => event.preventDefault()} onClick={() => apply(style)}><Icon /></button>
      })}
      {onComment && <button type="button" data-testid="studio-add-comment" title={t("addComment")}
        aria-label={t("addComment")} aria-keyshortcuts="Control+Alt+m Meta+Alt+m" disabled={selection.start === selection.end}
        onMouseDown={event => event.preventDefault()} onClick={comment}><MessageSquarePlus />{t("comment")}</button>}
      {onFootnote && <button type="button" data-testid="add-footnote" title={t("footnoteAdd")}
        aria-label={t("footnoteAdd")} aria-keyshortcuts="Control+Alt+f Meta+Alt+f"
        disabled={selection.start === selection.end} onMouseDown={e => e.preventDefault()} onClick={footnote}>
        <Superscript />{t("footnoteShort")}
      </button>}
      <span className="studio-caption">{t(selection.start === selection.end ? "styleSelection" : "markedText")}</span>
    </div>
    <textarea id="studio-revision" data-testid="studio-revision" ref={bind}
      dir="auto" spellCheck={false} maxLength={MAX_CHARS} value={text}
      onChange={e => { selected(e.currentTarget); onChange(e.currentTarget.value) }}
      onSelect={e => selected(e.currentTarget)}
      onKeyDown={e => {
        if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.nativeEvent.isComposing) return
        if (e.altKey) {
          if (onFootnote && e.code === "KeyF") { e.preventDefault(); e.stopPropagation(); footnote() }
          if (onComment && e.code === "KeyM") { e.preventDefault(); e.stopPropagation(); comment() }
          return
        }
        const style = keys.get(e.key.toLowerCase())
        if (style) { e.preventDefault(); e.stopPropagation(); apply(style) }
      }} />
    {marks.length > 0 && (
      <div className="studio-mark-preview" data-testid="mark-preview">
        <span className="studio-caption">{t("styleHint")}</span>
        <p dir="auto">{segments(text.length, marks).map(({start, end, styles}) =>
          <span key={start} style={{
            fontWeight: styles.has("bold") ? 700 : undefined,
            fontStyle: styles.has("italic") ? "italic" : undefined,
            textDecoration: styles.has("underline") ? "underline" : undefined,
            backgroundColor: styles.has("highlight") ? "#fff37d" : undefined,
            color: styles.has("highlight") ? "#1c2330" : undefined,
          }}>{text.slice(start, end)}</span>)}</p>
      </div>
    )}
  </>
}
