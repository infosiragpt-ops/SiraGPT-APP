"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { INDEX_MINIMUM, promptInView, readingLine, samePrompts, type ConversationPrompt } from "@/lib/chat/conversation-index"
import "./conversation-index.css"

type Props = {
  prompts: readonly ConversationPrompt[]
  viewport: HTMLElement
  onJump: (id: string) => void
}

/**
 * The questions of a long conversation, one mark each, in the free margin at
 * the right of the transcript. The pointer, a click or the keyboard opens the
 * list; a question of the list takes the reader to it.
 */
export const ConversationIndex = React.memo(function ConversationIndex({ prompts, viewport, onJump }: Props) {
  const t = useTranslations("chat")
  const [open, setOpen] = React.useState(false)
  const [current, setCurrent] = React.useState<string | null>(null)
  const root = React.useRef<HTMLElement>(null)
  const trigger = React.useRef<HTMLButtonElement>(null)
  const active = React.useRef<HTMLButtonElement>(null)
  const listId = React.useId()
  const shown = prompts.length >= INDEX_MINIMUM

  // One look at the mounted questions a frame, however many scroll events come.
  React.useEffect(() => {
    if (!shown) return
    let frame = 0
    const read = () => {
      frame = 0
      const box = viewport.getBoundingClientRect()
      const rows = Array.from(viewport.querySelectorAll<HTMLElement>("article.msg--user[data-message-id]"), node => ({
        id: node.dataset.messageId!, top: node.getBoundingClientRect().top,
      }))
      if (rows.length) setCurrent(promptInView(rows, box.top + readingLine(box.height, viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight)))
    }
    const onScroll = () => { frame ||= requestAnimationFrame(read) }
    onScroll()
    viewport.addEventListener("scroll", onScroll, { passive: true })
    return () => {
      viewport.removeEventListener("scroll", onScroll)
      cancelAnimationFrame(frame)
    }
  }, [prompts, shown, viewport])

  React.useEffect(() => {
    if (open) active.current?.scrollIntoView?.({ block: "nearest" })
  }, [open])

  if (!shown) return null
  return (
    <nav ref={root} className="conversation-index" aria-label={t("index")} data-testid="conversation-index" data-open={open}
      onPointerEnter={event => { if (event.pointerType === "mouse") setOpen(true) }}
      onPointerLeave={event => {
        if (event.pointerType === "mouse" && !root.current?.contains(document.activeElement)) setOpen(false)
      }}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false) }}
      onKeyDown={event => {
        if (event.key !== "Escape" || !open) return
        event.stopPropagation()
        setOpen(false)
        trigger.current?.focus()
      }}>
      <button ref={trigger} type="button" className="conversation-index-marks no-tap-target" aria-label={t("index")}
        aria-expanded={open} aria-controls={open ? listId : undefined} onClick={() => setOpen(true)}>
        {prompts.map(prompt => <span key={prompt.id} data-current={prompt.id === current || undefined} />)}
      </button>
      {open && (
        <ol id={listId} className="conversation-index-list">
          {prompts.map(prompt => (
            <li key={prompt.id}>
              <button type="button" ref={prompt.id === current ? active : undefined}
                aria-current={prompt.id === current ? "true" : undefined} title={prompt.text}
                onClick={() => {
                  setCurrent(prompt.id)
                  setOpen(false)
                  trigger.current?.focus({ preventScroll: true })
                  onJump(prompt.id)
                }}>{prompt.text}</button>
            </li>
          ))}
        </ol>
      )}
    </nav>
  )
}, (before, after) => before.viewport === after.viewport && before.onJump === after.onJump && samePrompts(before.prompts, after.prompts))
