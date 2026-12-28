"use client"

/**
 * Shared chat composer surface.
 *
 * Both the empty-state hero composer and the in-conversation dock used to
 * duplicate ~350 lines of markup. This shell owns the capsule, the context
 * tray (attachments live inside the same rounded border) and the control
 * grid that pins the model picker to the footer once the prompt stacks.
 */

import * as React from "react"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { ThinkingIndicator } from "@/components/ui/thinking-indicator"
import { cn } from "@/lib/utils"

/** White stroke send arrow — one professional line, not a filled glyph. */
export function ComposerSendArrow({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        d="M12 19.25V5.75M12 5.75 6.4 11.35M12 5.75l5.6 5.6"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function ChatComposerSurface({
  overlayVisible = false,
  overlay = null,
  slashMenu = null,
  mentionMenu = null,
  contextTray,
  leading,
  textarea,
  toolbar,
  footer = null,
  dictation = null,
  voiceMode = null,
  agentToggle = null,
  layout = "row",
  expanded = false,
}: {
  overlayVisible?: boolean
  overlay?: React.ReactNode
  slashMenu?: React.ReactNode
  mentionMenu?: React.ReactNode
  contextTray: React.ReactNode
  leading: React.ReactNode
  textarea: React.ReactNode
  toolbar: React.ReactNode
  footer?: React.ReactNode
  /** While it is dictated, in place of the box and its buttons: nothing there can send. */
  dictation?: React.ReactNode
  /** While hands-free voice conversation is active, replaces the box and toolbar in place. */
  voiceMode?: React.ReactNode
  agentToggle?: React.ReactNode
  layout?: "row" | "stacked"
  expanded?: boolean
}) {
  const activeVoiceDock = dictation || voiceMode
  return (
    <div className="relative">
      {overlay}
      {slashMenu}
      {mentionMenu}
      <div
        data-testid="chat-composer-surface"
        data-composer-layout={layout}
        data-expand-composer={expanded ? "1" : "0"}
        className={cn(
          "composer-surface group/composer relative",
          overlayVisible ? "overflow-visible" : "overflow-hidden",
          expanded && "is-expanded",
        )}
      >
        <div className="composer-context-tray">
          {contextTray}
        </div>
        <TooltipProvider>
          {activeVoiceDock}
          <div className="composer-input-row" hidden={Boolean(activeVoiceDock)}>
            <div className="composer-leading-controls">
              {leading}
            </div>
            {textarea}
            {toolbar}
          </div>
        </TooltipProvider>
        {agentToggle ? (
          <div className="composer-sira-code-toggle flex items-center px-3 pb-2 pt-0" data-testid="composer-sira-code-toggle">
            {agentToggle}
          </div>
        ) : null}
        {footer}
      </div>
    </div>
  )
}

// The Send button can become Stop at the same pointer coordinates before
// the second click lands. Ignore only continuations of that click sequence.
// Keyboard activation (detail 0) and a new click (detail 1) have no delay.
function primaryClick(action: () => void) {
  return (event: React.MouseEvent<HTMLButtonElement>) => {
    if (event.detail <= 1) action()
  }
}

export function ChatComposerPrimaryAction({
  input,
  hasAttachment,
  requiresPromptBeforePrimarySend,
  busy,
  holdLabel,
  isStopButtonVisible,
  pendingStop,
  isCurrentChatStreaming,
  onSend,
  onStop,
}: {
  input: string
  hasAttachment: boolean
  requiresPromptBeforePrimarySend: boolean
  busy: boolean
  holdLabel?: string
  isStopButtonVisible: boolean
  pendingStop: boolean
  isCurrentChatStreaming: boolean
  onSend: () => void
  onStop: () => void
}) {
  const blocked = busy || Boolean(holdLabel)
  const followUp = holdLabel || "Enviar mensaje · se procesa en orden"
  const hasText = input.trim().length > 0
  const needsPrompt = requiresPromptBeforePrimarySend && !hasText
  const canSend = requiresPromptBeforePrimarySend ? hasText : (hasText || hasAttachment)

  // The primary disc is always Send. Dictation stays on the dedicated mic
  // button and hands-free voice mode has its own dedicated waveform trigger.
  if (!isStopButtonVisible) {
    const label = holdLabel || (canSend
      ? "Enviar (⏎)"
      : needsPrompt
        ? "Describe lo que quieres crear"
        : "Escribe un mensaje para enviar")
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            onClick={primaryClick(onSend)}
            disabled={!canSend || blocked}
            size="icon"
            aria-label={label}
            className={cn(
              "composer-send-button h-9 w-9 rounded-full p-0 transition-all duration-base ease-smooth",
              "active:scale-[0.94] active:translate-y-0",
              "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2",
              "disabled:cursor-not-allowed disabled:active:scale-100 disabled:translate-y-0",
            )}
            aria-busy={busy}
          >
            {busy ? (
              <ThinkingIndicator size="sm" className="h-[15px] w-[15px]" />
            ) : (
              <ComposerSendArrow className="h-[16px] w-[16px]" />
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top">
          <p>{label}</p>
        </TooltipContent>
      </Tooltip>
    )
  }

  return (
    <>
      <Button
        onClick={primaryClick(onStop)}
        size="icon"
        aria-label="Detener generación"
        title="Detener"
        disabled={pendingStop && isCurrentChatStreaming}
        className={cn(
          "composer-stop-button h-9 w-9 rounded-full p-0 transition-all duration-200",
          "active:scale-[0.96]",
          "disabled:opacity-70 disabled:cursor-not-allowed disabled:active:scale-100",
        )}
      >
        {pendingStop ? (
          <ThinkingIndicator size="sm" className="relative z-[1] h-[15px] w-[15px]" />
        ) : (
          <span
            aria-hidden
            className="composer-stop-icon relative z-[1] block h-2.5 w-2.5 shrink-0 rounded-[2px]"
          />
        )}
      </Button>
      {canSend && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              onClick={primaryClick(onSend)}
              size="icon"
              disabled={blocked}
              aria-busy={busy}
              aria-label={followUp}
              className={cn(
                "composer-send-button h-9 w-9 rounded-full p-0 transition-all duration-200",
                "active:scale-[0.96]",
              )}
            >
              {busy ? <ThinkingIndicator size="sm" className="h-[15px] w-[15px]" /> : <ComposerSendArrow className="h-[16px] w-[16px]" />}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top"><p>{followUp}</p></TooltipContent>
        </Tooltip>
      )}
    </>
  )
}
