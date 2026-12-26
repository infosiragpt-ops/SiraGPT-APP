"use client"

import * as React from "react"
import { Check, X } from "lucide-react"
import { ThinkingIndicator } from "@/components/ui/thinking-indicator"
import type { Dictation } from "@/lib/chat/dictation"
import { cn } from "@/lib/utils"

const BAR = 2
const STEP = 4

/** The voice as it comes in, from the right: proof that the microphone hears. */
function Wave({ dictation, still }: { dictation: Dictation; still: boolean }) {
  const canvas = React.useRef<HTMLCanvasElement>(null)
  React.useEffect(() => {
    const element = canvas.current
    const pen = element?.getContext("2d")
    if (!element || !pen) return
    let frame = 0
    const draw = () => {
      const { clientWidth: width, clientHeight: height } = element
      const scale = window.devicePixelRatio || 1
      if (element.width !== Math.round(width * scale) || element.height !== Math.round(height * scale)) {
        element.width = Math.round(width * scale)
        element.height = Math.round(height * scale)
      }
      pen.setTransform(scale, 0, 0, scale, 0, 0)
      pen.clearRect(0, 0, width, height)
      pen.fillStyle = getComputedStyle(element).color
      const { levels } = dictation
      for (let bar = 1; bar * STEP <= width; bar += 1) {
        const tall = Math.max(BAR, (levels[levels.length - bar] ?? 0) * height)
        pen.beginPath()
        pen.roundRect(width - bar * STEP, (height - tall) / 2, BAR, tall, BAR / 2)
        pen.fill()
      }
      if (!still) frame = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(frame)
  }, [dictation, still])
  return <canvas ref={canvas} aria-hidden className={cn("h-7 min-w-0 flex-1 text-foreground transition-opacity duration-300", still && "opacity-30")} />
}

function Clock({ since }: { since: number }) {
  const [now, setNow] = React.useState(since)
  React.useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - since) / 1000))
  return <span role="timer" className="w-10 shrink-0 text-right text-[13px] tabular-nums text-muted-foreground">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>
}

// The size of the buttons it takes the place of: the box never changes its height.
const round = "flex h-9 w-9 shrink-0 md:h-8 md:w-8 items-center justify-center rounded-full transition active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"

/**
 * The message box while it is dictated: the text with the words that are being
 * said where they will go, and two ways out, neither of which sends it.
 */
export function DictationPanel({ dictation, before, after, onCancel }: { dictation: Dictation; before: string; after: string; onCancel: () => void }) {
  const { phase, words } = React.useSyncExternalStore(dictation.subscribe, dictation.current, dictation.current)
  const text = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => { if (text.current) text.current.scrollTop = text.current.scrollHeight }, [words])
  const gap = before && !/\s$/.test(before) ? " " : ""
  return (
    <div
      role="group" aria-label="Dictado" data-testid="dictation" data-phase={phase}
      className="composer-input-row"
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); onCancel() } }}
    >
      <div className="composer-textarea-shell">
        <div ref={text} className="composer-textarea textarea-scrollbar min-h-[33px] overflow-y-auto whitespace-pre-wrap break-words text-[15px] leading-[1.5]" style={{ maxHeight: "min(12.5rem, 42vh)" }}>
          {before}
          <span aria-live="polite" className={words ? "text-foreground/60" : "text-muted-foreground/65"}>{gap}{words || (phase === "recording" ? "Escuchando…" : "")}</span>
          {after && ` ${after}`}
        </div>
      </div>
      <div className="flex h-9 items-center gap-2.5 md:h-8" style={{ gridColumn: "1 / -1" }}>
        <button type="button" onClick={onCancel} aria-label="Cancelar dictado" title="Cancelar (Esc)" className={cn(round, "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground")}>
          <X className="h-[18px] w-[18px]" strokeWidth={1.9} />
        </button>
        {phase === "failed"
          ? <span role="alert" className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">No se pudo transcribir. Tu grabación sigue aquí.</span>
          : <Wave dictation={dictation} still={phase !== "recording"} />}
        {phase === "recording" && <Clock since={dictation.since} />}
        {phase === "reading" && <span role="status" className="shrink-0 text-[13px] text-muted-foreground">Transcribiendo…</span>}
        {phase === "failed"
          ? <button type="button" autoFocus onClick={() => void dictation.retry()} className="h-full shrink-0 rounded-full bg-foreground px-4 text-[13px] font-medium text-background transition active:scale-95">Reintentar</button>
          : (
            <button
              type="button" autoFocus disabled={phase === "reading"} aria-busy={phase === "reading"}
              onClick={() => void dictation.finish()} aria-label="Terminar dictado" title="Listo (⏎)"
              className={cn(round, phase === "reading" ? "bg-foreground/[0.07]" : "bg-foreground text-background")}
            >
              {phase === "reading" ? <ThinkingIndicator size="sm" className="h-4 w-4" /> : <Check className="h-[18px] w-[18px]" strokeWidth={2.4} />}
            </button>
          )}
      </div>
    </div>
  )
}
