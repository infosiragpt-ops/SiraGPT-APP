"use client"

import * as React from "react"
import { AudioLines } from "lucide-react"
import { ThinkingIndicator } from "@/components/ui/thinking-indicator"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

/**
 * Toolbar button on /agentes to start or exit hands-free conversational voice
 * mode in the current chat. Occupies the compact monochrome chip slot between
 * the model selector and the dictation microphone.
 */
export function ComposerVoiceModeButton({
  active = false,
  starting = false,
  onToggle,
}: {
  active?: boolean
  starting?: boolean
  onToggle: () => void
}) {
  const label = active ? "Salir del modo de voz" : "Usar el modo de voz"
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-testid="composer-voice-mode-trigger"
          aria-pressed={active}
          aria-busy={starting}
          aria-label={label}
          className={cn("composer-effort-chip composer-voice-mode-toggle", active && "is-on")}
          onClick={onToggle}
        >
          {starting ? (
            <ThinkingIndicator size="sm" className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <AudioLines
              className="h-3.5 w-3.5 shrink-0"
              strokeWidth={2.2}
              aria-hidden
            />
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={8} className="max-w-[15rem] text-center">
        <span className="block font-medium">Usar el modo de voz</span>
        <span className="block text-[11.5px] opacity-80">
          {active ? "Conversación por voz activa en este chat." : "Conversa con voz en este chat."}
        </span>
      </TooltipContent>
    </Tooltip>
  )
}
