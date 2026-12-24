"use client"

import { useEffect, useId, useMemo, useRef } from "react"
import { useTranslations } from "next-intl"
import { Download, Pin as Thumbtack, PinOff, X } from "lucide-react"
import { pinLabels, type Pin } from "@/lib/agentes-coding/editor-pins"
import { CodeFileMark } from "./coding-quick-open"
import "./coding-pins.css"

export function PinCurrent({ path, disabled, pinned, onClick }: {
  path: string; disabled: boolean; pinned: boolean; onClick: () => void
}) {
  const t = useTranslations("editorPins")
  const hint = useId()
  return <>
    <button type="button" data-testid="coding-pin-current" className="code-pin no-tap-expand" disabled={disabled}
      title={pinned ? t("remove", { path }) : t("pinHint")} aria-label={pinned ? t("remove", { path }) : t("pin")}
      aria-describedby={pinned ? undefined : hint} aria-pressed={pinned} onClick={onClick}>
      {pinned ? <PinOff aria-hidden /> : <Thumbtack aria-hidden />}
      <span>{pinned ? t("pinned") : t("short")}</span>
    </button>
    <span id={hint} className="sr-only">{t("pinHint")}</span>
  </>
}

type Props = {
  tabs: readonly Pin[]
  active: string
  dirty: boolean
  disabled: boolean
  onOpen: (path: string) => void
  onRemove: (path: string) => void
  onFailed: () => void
}

/** A local escape hatch when a file disappears, the project goes offline,
 * or a collaborator changes access. Never write it back automatically. */
function copyDraft(row: Pin) {
  if (!row.held) return
  const label = row.path.split("/").pop()?.replace(/[^\p{L}\p{N}_.-]/gu, "_").slice(0, 120)
  const url = URL.createObjectURL(new Blob([row.held.draft], { type: "text/plain;charset=utf-8" }))
  const a = document.createElement("a")
  try {
    a.download = (label || "draft") + ".draft.txt"
    a.href = url
    document.body.appendChild(a)
    a.click()
  } finally {
    a.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 10000)
  }
}

export function CodingPins({ tabs, active, dirty, disabled, onOpen, onRemove, onFailed }: Props) {
  const t = useTranslations("editorPins")
  const labels = useMemo(() => pinLabels(tabs), [tabs])
  const current = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLElement>(null)
  useEffect(() => {
    const row = current.current
    const view = track.current
    if (!row || !view) return
    // Move only the file strip, never the chat or the editor's scroll.
    const a = row.getBoundingClientRect()
    const b = view.getBoundingClientRect()
    if (a.left < b.left || a.right > b.right) view.scrollLeft += a.left - b.left - 6
    if (a.top < b.top || a.bottom > b.bottom) view.scrollTop += a.top - b.top - 4
  }, [active, tabs])

  return <nav ref={track} className="code-pins" aria-label={t("nav")} data-testid="coding-pins">
    {tabs.map((row, i) => {
      const { path, held } = row
      const selected = path === active
      const changed = selected ? dirty : Boolean(held)
      const open = t("open", { path }) + (changed ? " · " + t("pending") : "")
      const download = t("copy", { path })
      const remove = t("remove", { path })
      return <div key={path} ref={selected ? current : null} data-active={selected} data-dirty={changed}
        className="code-pin-item" data-testid="pinned-file" data-path={path}>
        <button type="button" className="code-pin-open no-tap-expand" disabled={disabled}
          aria-label={open} aria-current={selected ? "page" : undefined} title={path} onClick={() => onOpen(path)}>
          <CodeFileMark path={path} /><bdi dir="ltr">{labels[i]}</bdi>
          {changed && <span className="code-dirty" aria-hidden />}
        </button>
        {held && <button type="button" className="code-pin-action no-tap-expand" disabled={disabled}
          aria-label={download} title={download} onClick={() => {
            try { copyDraft(row) } catch { onFailed() }
          }}>
          <Download aria-hidden />
        </button>}
        {!selected && <button type="button" className="code-pin-action no-tap-expand" disabled={disabled}
          aria-label={remove} title={remove} onClick={() => onRemove(path)}><X aria-hidden /></button>}
      </div>
    })}
  </nav>
}
