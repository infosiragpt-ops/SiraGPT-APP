"use client"

import { AudioLines } from "lucide-react"
import { ThinkingIndicator } from "@/components/ui/thinking-indicator"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

/** Starts a spoken conversation with the chat (lib/chat/voice-call). */
export function VoiceCallButton({ starting, onStart }: { starting: boolean; onStart: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button" data-testid="voice-call-start"
          aria-label="Iniciar llamada por voz" aria-busy={starting}
          className="composer-effort-chip composer-voice-call" onClick={onStart}
        >
          {starting
            ? <ThinkingIndicator size="xs" label="Conectando el micrófono" />
            : <AudioLines className="h-[17px] w-[17px] shrink-0" strokeWidth={1.9} aria-hidden />}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={8}>
        <p>Iniciar llamada por voz</p>
      </TooltipContent>
    </Tooltip>
  )
}
