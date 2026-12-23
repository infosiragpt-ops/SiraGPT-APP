"use client"

import { useTranslations } from "next-intl"
import { ChevronDown, ChevronUp, Search, X } from "lucide-react"
import * as React from "react"
import { findComputerText, type BrowserSource, type BrowserTextMatch } from "@/lib/computer-navigate-client"
import { useBrowserCanvas } from "./use-browser-canvas"

type Props = {
  viewport: React.RefObject<HTMLDivElement | null>
  source: BrowserSource
}
export type FindHandle = { open: () => void }
const button = "grid size-8 shrink-0 place-items-center rounded-lg hover:bg-black/5 focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-35 dark:hover:bg-white/10"

export const BrowserTextFinder = React.forwardRef<FindHandle, Props>(function BrowserTextFinder({ viewport, source }, ref) {
  const t = useTranslations("reader")
  const [open, setOpen] = React.useState(false)
  const [term, setTerm] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState(false)
  const [match, setMatch] = React.useState<BrowserTextMatch | null>(null)
  const [marked, setMarked] = React.useState(false)
  const request = React.useRef<AbortController | null>(null)
  const input = React.useRef<HTMLInputElement>(null)
  const form = React.useRef<HTMLFormElement>(null)
  const canvas = useBrowserCanvas(viewport, marked ? match?.viewport : undefined)
  const highlight = canvas && match?.viewport
  const focus = React.useCallback(() => {
    setOpen(true)
    input.current?.focus({ preventScroll: true })
    input.current?.select()
  }, [])
  React.useLayoutEffect(() => {
    if (open) input.current?.focus({ preventScroll: true })
  }, [open])
  React.useImperativeHandle(ref, () => ({ open: focus }), [focus])
  React.useLayoutEffect(() => {
    const shell = viewport.current?.closest("[data-agent-computer-shell]")
    function shortcut(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "f" ||
          !(event.target instanceof Node) || !shell?.contains(event.target)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      focus()
    }
    window.addEventListener("keydown", shortcut, true)
    return () => {
      window.removeEventListener("keydown", shortcut, true)
      request.current?.abort()
      request.current = null
    }
  }, [focus, viewport])

  function reset(next = "") {
    request.current?.abort()
    request.current = null
    setBusy(false)
    setTerm(next)
    setMatch(null)
    setError(false)
    setMarked(false)
  }
  function close() {
    reset()
    setOpen(false)
    viewport.current?.closest("[data-agent-computer-shell]")?.querySelector<HTMLButtonElement>("[data-browser-menu]")?.focus()
  }

  // noVNC frames do not describe document scroll or layout changes. An
  // old rectangle cannot be a persistent annotation or an input target.
  React.useEffect(() => {
    if (!open) return
    const host = viewport.current
    const invalidate = (event: Event) => {
      if (form.current?.contains(event.target as Node)) return
      request.current?.abort()
      request.current = null
      setBusy(false)
      setMarked(false)
    }
    host?.addEventListener("wheel", invalidate, true)
    host?.addEventListener("pointerdown", invalidate, true)
    host?.addEventListener("keydown", invalidate, true)
    return () => {
      host?.removeEventListener("wheel", invalidate, true)
      host?.removeEventListener("pointerdown", invalidate, true)
      host?.removeEventListener("keydown", invalidate, true)
    }
  }, [open, viewport])
  React.useEffect(() => {
    if (!marked || !match) return
    const timeout = window.setTimeout(() => setMarked(false), 4000)
    return () => clearTimeout(timeout)
  }, [marked, match])

  async function run(step: -1 | 1) {
    if (!term.trim() || request.current) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setMarked(false)
    setError(false)
    try {
      const index = match?.count ? match.index + step : step < 0 ? -1 : 0
      const found = await findComputerText(source, term, index, controller.signal)
      if (request.current !== controller) return
      setMatch(found)
      setMarked(Boolean(found.boxes.length))
    } catch {
      if (request.current === controller) { setError(true); setMatch(null) }
    } finally {
      if (request.current === controller) {
        request.current = null
        setBusy(false)
      }
    }
  }
  if (!open) return null
  const label = busy ? t("findWorking") : match ?
    match.count ? t("matchCount", { index: match.index + 1, count: match.count }) : t("noMatch") : ""
  const warning = error ? t("findMoved") : match?.truncated ? t("findMore") :
    match?.count && !match.boxes.length ? t("findOffscreen") : ""
  const below = !!match?.boxes.length && match.boxes[0].y < match.viewport.height * 0.4
  return <>
    {highlight && match.boxes.map((rect, i) =>
      <span key={i} data-testid="browser-text-match" aria-hidden="true"
        className="pointer-events-none absolute z-10 rounded-[3px]"
        style={{
          backgroundColor: "rgb(255 205 35 / 22%)",
          boxShadow: "0 0 0 2px #ffbf19, 0 0 0 3px rgb(80 50 0 / 64%)",
          left: canvas.left + rect.x * canvas.width / match.viewport.width,
          top: canvas.top + rect.y * canvas.height / match.viewport.height,
          width: rect.width * canvas.width / match.viewport.width,
          height: rect.height * canvas.height / match.viewport.height,
        }} />)}
    <form ref={form} role="search" aria-label={t("find")} data-testid="live-browser-find"
      onSubmit={event => { event.preventDefault(); event.stopPropagation(); void run(1) }}
      onKeyDown={event => {
        event.stopPropagation()
        if (event.nativeEvent.isComposing) return
        if (event.key === "Escape") { event.preventDefault(); close() }
        if (event.target === input.current && event.key === "Enter" && event.shiftKey) {
          event.preventDefault()
          void run(-1)
        }
      }}
      className={"absolute right-2 z-20 w-[calc(100%-1rem)] max-w-[27rem] rounded-2xl border border-black/10 bg-white p-1.5 text-zinc-800 shadow-lg dark:border-white/15 dark:bg-zinc-900 dark:text-white " + (below ? "bottom-2" : "top-2")}>
      <div className="flex flex-wrap items-center gap-0.5">
        <input ref={input} type="text" value={term} maxLength={160} spellCheck={false} autoComplete="off"
          className="h-9 min-w-24 flex-1 rounded-xl bg-zinc-100 pl-2.5 pr-1 text-base outline-none focus-visible:ring-2 focus-visible:ring-blue-500 sm:text-sm dark:bg-white/10"
          placeholder={t("findPrompt")} aria-label={t("find")} onChange={event => reset(event.target.value)} />
        <output className="ml-auto whitespace-nowrap px-1 text-xs tabular-nums" aria-live="polite">{label}</output>
        <div className="ml-auto flex">
          {match?.count ? <>
            <button type="button" className={button} aria-label={t("prevMatch")} disabled={busy} onClick={() => void run(-1)}>
              <ChevronUp size={17} aria-hidden />
            </button>
            <button type="button" className={button} aria-label={t("nextMatch")} disabled={busy} onClick={() => void run(1)}>
              <ChevronDown size={17} aria-hidden />
            </button>
          </> : <button type="submit" className={button} aria-label={t("findRun")} disabled={busy || !term.trim()}>
            <Search size={16} aria-hidden />
          </button>}
          <button type="button" className={button} aria-label={t("closeFind")} onClick={close}><X size={16} aria-hidden /></button>
        </div>
      </div>
      {warning && <p role="status" className="px-2 py-1 text-xs">{warning}</p>}
    </form>
  </>
})
