"use client"

import * as React from "react"
import { ArrowUp, AudioLines, Mic, MicOff, Square, Volume2, VolumeX, X } from "lucide-react"
import { ThinkingIndicator } from "@/components/ui/thinking-indicator"
import type { VoiceConversation, VoiceConversationPhase } from "@/lib/chat/voice-conversation"
import { cn } from "@/lib/utils"

const BAR = 2
const STEP = 4

function VoiceWave({ session, still }: { session: VoiceConversation; still: boolean }) {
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
      const { levels } = session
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
  }, [session, still])
  return (
    <canvas
      ref={canvas}
      aria-hidden
      className={cn("h-7 min-w-0 flex-1 text-foreground transition-opacity duration-300", still && "opacity-30")}
    />
  )
}

function phaseText(phase: VoiceConversationPhase, hearing: boolean): string {
  switch (phase) {
    case "listening":
      return hearing ? "Te escucho…" : "Escuchando…"
    case "muted":
      return "Micrófono silenciado"
    case "transcribing":
      return "Entendiendo…"
    case "thinking":
      return "Pensando…"
    case "speaking":
      return "Hablando…"
    case "error":
      return "Revisar micrófono"
  }
}

const round = "flex h-9 w-9 shrink-0 md:h-8 md:w-8 items-center justify-center rounded-full transition active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"

/**
 * Hands-free voice conversation dock inside the composer capsule: keeps the
 * live conversation visible above while listening, transcribing, thinking, and
 * speaking turns in a continuous loop.
 */
export function VoiceModePanel({
  session,
  onClose,
}: {
  session: VoiceConversation
  onClose: () => void
}) {
  const view = React.useSyncExternalStore(session.subscribe, session.current, session.current)
  const { phase, hearing, micMuted, speakerMuted, caption, error, canRetry } = view
  const stillWave = phase !== "listening" && phase !== "speaking"
  const status = phaseText(phase, hearing)
  const hint = phase === "listening" && !hearing && !caption
    ? (session.canMeasure ? "Habla con naturalidad; responde en este chat." : "Habla y toca Enviar cuando termines.")
    : caption

  return (
    <div
      role="group"
      aria-label="Modo de voz"
      data-testid="voice-mode-panel"
      data-phase={phase}
      className="composer-input-row"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault()
          onClose()
        }
      }}
    >
      <div className="composer-textarea-shell">
        <div className="composer-textarea min-h-[33px] overflow-hidden">
          <div className="flex min-w-0 items-center gap-2.5 text-[14px] leading-[1.45]">
            <span className="inline-flex shrink-0 items-center gap-1.5 font-medium text-foreground" role="status" aria-live="polite">
              {phase === "transcribing" || phase === "thinking" ? (
                <ThinkingIndicator size="sm" className="h-3.5 w-3.5" />
              ) : phase === "speaking" ? (
                <AudioLines className="h-3.5 w-3.5 text-foreground" strokeWidth={2.2} aria-hidden />
              ) : (
                <span
                  aria-hidden
                  className={cn(
                    "h-2 w-2 rounded-full transition-colors",
                    phase === "listening" && (hearing ? "bg-foreground animate-pulse" : "bg-foreground/60 animate-pulse"),
                    phase === "muted" && "bg-muted-foreground/45",
                    phase === "error" && "bg-destructive",
                  )}
                />
              )}
              <span>{status}</span>
            </span>
            {hint ? (
              <span className="min-w-0 flex-1 truncate text-[13.5px] text-muted-foreground">
                {hint}
              </span>
            ) : null}
          </div>
        </div>
      </div>

      <div className="flex h-9 items-center gap-2 md:h-8" style={{ gridColumn: "1 / -1" }}>
        <button
          type="button"
          onClick={session.toggleMicMute}
          aria-pressed={micMuted}
          aria-label={micMuted ? "Activar micrófono" : "Silenciar micrófono"}
          title={micMuted ? "Activar micrófono" : "Silenciar micrófono"}
          className={cn(
            round,
            micMuted
              ? "bg-foreground/[0.08] text-foreground dark:bg-white/10"
              : "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground",
          )}
        >
          {micMuted ? <MicOff className="h-4 w-4" strokeWidth={1.9} /> : <Mic className="h-4 w-4" strokeWidth={1.9} />}
        </button>

        <button
          type="button"
          onClick={session.toggleSpeakerMute}
          aria-pressed={speakerMuted}
          aria-label={speakerMuted ? "Activar voz" : "Silenciar voz"}
          title={speakerMuted ? "Activar voz" : "Silenciar voz"}
          className={cn(
            round,
            speakerMuted
              ? "bg-foreground/[0.08] text-foreground dark:bg-white/10"
              : "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground",
          )}
        >
          {speakerMuted ? <VolumeX className="h-4 w-4" strokeWidth={1.9} /> : <Volume2 className="h-4 w-4" strokeWidth={1.9} />}
        </button>

        {phase === "error" ? (
          <span role="alert" className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">
            {error || "No se pudo continuar con la voz."}
          </span>
        ) : (
          <VoiceWave session={session} still={stillWave} />
        )}

        {phase === "error" && canRetry ? (
          <button
            type="button"
            onClick={session.retry}
            className="h-full shrink-0 rounded-full bg-foreground px-3.5 text-[13px] font-medium text-background transition active:scale-95"
          >
            Reintentar
          </button>
        ) : null}

        {phase === "error" && canRetry ? (
          <button
            type="button"
            onClick={session.resumeListening}
            aria-label="Seguir escuchando"
            title="Seguir escuchando"
            className={cn(round, "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground")}
          >
            <Mic className="h-4 w-4" strokeWidth={1.9} />
          </button>
        ) : null}

        {phase === "listening" && (hearing || !session.canMeasure) ? (
          <button
            type="button"
            onClick={session.sendNow}
            aria-label="Enviar ahora"
            title="Enviar ahora"
            className={cn(round, "bg-foreground text-background")}
          >
            <ArrowUp className="h-4 w-4" strokeWidth={2.2} />
          </button>
        ) : null}

        {phase === "thinking" || phase === "speaking" || phase === "transcribing" ? (
          <button
            type="button"
            onClick={session.interrupt}
            aria-label={phase === "speaking" ? "Interrumpir" : "Detener"}
            title={phase === "speaking" ? "Interrumpir" : "Detener"}
            className={cn(round, "bg-foreground/[0.08] text-foreground hover:bg-foreground/[0.14] dark:bg-white/12")}
          >
            <Square className="h-3 w-3 fill-current" />
          </button>
        ) : null}

        <button
          type="button"
          autoFocus
          onClick={onClose}
          aria-label="Terminar modo de voz"
          title="Finalizar (Esc)"
          className={cn(round, "bg-foreground text-background")}
        >
          <X className="h-4 w-4" strokeWidth={2.2} />
        </button>
      </div>
    </div>
  )
}
