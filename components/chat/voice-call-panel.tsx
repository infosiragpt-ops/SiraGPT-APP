"use client"

import * as React from "react"
import { Mic, MicOff, PhoneOff, Square } from "lucide-react"
import { ThinkingCore } from "@/components/brand"
import type { CallPhase, VoiceCall } from "@/lib/chat/voice-call"
import { cn } from "@/lib/utils"

const STATE: Record<CallPhase, string> = {
  listening: "Te escucho",
  hearing: "Escuchando…",
  thinking: "Pensando…",
  speaking: "Hablando",
}

/** The mark of SiraGPT as the face of the call: it grows with the voice of whoever is talking. */
function Presence({ call, phase, muted }: { call: VoiceCall; phase: CallPhase; muted: boolean }) {
  const halo = React.useRef<HTMLSpanElement>(null)
  const mark = React.useRef<HTMLSpanElement>(null)
  React.useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return
    let frame = 0
    let shown = 0
    const draw = () => {
      const { level } = call
      shown += (level - shown) * (level > shown ? 0.45 : 0.12)
      if (halo.current) {
        halo.current.style.transform = `scale(${1 + shown * 0.37})`
        halo.current.style.opacity = String(0.07 + shown * 0.12)
      }
      if (mark.current) mark.current.style.transform = `scale(${1 + shown * 0.16})`
      frame = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(frame)
  }, [call])
  return (
    <span className="relative flex h-11 w-11 shrink-0 items-center justify-center" aria-hidden>
      <span ref={halo} className="absolute inset-1.5 rounded-full bg-foreground opacity-[0.07]" />
      <span ref={mark} className={cn("relative flex text-foreground transition-opacity", muted && phase === "listening" && "opacity-30")}>
        <ThinkingCore size={22} active={phase === "thinking"} />
      </span>
    </span>
  )
}

function Clock({ since }: { since: number }) {
  const [now, setNow] = React.useState(since)
  React.useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - since) / 1000))
  return (
    <span role="timer" aria-label="Duración de la llamada" className="ml-auto shrink-0 pl-2 text-[13px] tabular-nums text-muted-foreground">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </span>
  )
}

const pill = "flex h-9 items-center justify-center gap-2 rounded-full text-[13px] font-medium transition active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"

/** The message box during a voice call. The conversation goes on being written above it. */
export function VoiceCallPanel({ call }: { call: VoiceCall }) {
  const { phase, muted, caption, notice } = React.useSyncExternalStore(call.subscribe, call.current, call.current)
  const answering = phase === "thinking" || phase === "speaking"
  return (
    <div role="group" aria-label="Llamada por voz" data-testid="voice-call" data-phase={phase} className="composer-input-row">
      <div className="composer-textarea-shell">
        <div className="flex min-h-[44px] items-center gap-3 px-1">
          <Presence call={call} phase={phase} muted={muted} />
          <div className="min-w-0 flex-1">
            <p role="status" className="text-[15px] font-medium leading-5 text-foreground">
              {muted && phase === "listening" ? "Micrófono silenciado" : STATE[phase]}
            </p>
            <p data-testid="voice-call-caption" className="line-clamp-2 break-words text-[13px] leading-[1.35] text-muted-foreground">
              {notice || caption || "Habla cuando quieras. Puedes interrumpirme."}
            </p>
          </div>
        </div>
      </div>
      <div className="flex h-9 items-center gap-2 px-1" style={{ gridColumn: "1 / -1" }}>
        <button
          type="button" onClick={call.mute} aria-pressed={muted}
          aria-label={muted ? "Activar micrófono" : "Silenciar micrófono"} title={muted ? "Activar micrófono" : "Silenciar micrófono"}
          className={cn(pill, "w-9 shrink-0", muted ? "bg-foreground text-background" : "bg-foreground/[0.06] text-foreground hover:bg-foreground/[0.1]")}
        >
          {muted ? <MicOff className="h-[17px] w-[17px]" strokeWidth={1.9} /> : <Mic className="h-[17px] w-[17px]" strokeWidth={1.9} />}
        </button>
        {answering && (
          <button type="button" onClick={call.interrupt} className={cn(pill, "bg-foreground/[0.06] px-3.5 text-foreground hover:bg-foreground/[0.1]")}>
            <Square className="h-3 w-3 fill-current" aria-hidden />
            Interrumpir
          </button>
        )}
        <Clock since={call.since} />
        <button type="button" onClick={call.hangUp} aria-label="Terminar llamada" className={cn(pill, "shrink-0 bg-foreground px-4 text-background hover:opacity-90")}>
          <PhoneOff className="h-[15px] w-[15px]" strokeWidth={2} aria-hidden />
          Terminar
        </button>
      </div>
    </div>
  )
}
