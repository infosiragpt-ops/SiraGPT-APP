"use client"

import * as React from "react"
import { Zap } from "lucide-react"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { useAuth } from "@/lib/auth-context-integrated"
import { readComposerFastMode, writeComposerFastMode, subscribeComposerSession } from "@/lib/chat/composer-session"

function useFastMode() {
  const { user } = useAuth()
  const fast = React.useSyncExternalStore(subscribeComposerSession,
    () => readComposerFastMode(user?.id), () => false)
  return { fast, toggle: () => writeComposerFastMode(!fast, user?.id) }
}

/**
 * "Modo rápido" answers with the plain stream (no agentic loop). It is a row
 * at the foot of the model menu, beside the reasoning effort: both say how the
 * model answers. Its old place on the toolbar starts a voice call.
 */
export function ComposerFastModeToggle() {
  const { fast, toggle } = useFastMode()
  return (
    <DropdownMenuItem
      role="menuitemcheckbox"
      aria-checked={fast}
      data-testid="composer-fast-toggle"
      title="Responde directo, sin herramientas"
      className="model-picker-effort-trigger composer-fast-toggle no-default-focus-ring"
      // The switch stays in sight: its new state is the answer to the tap.
      onSelect={(event) => { event.preventDefault(); toggle() }}
    >
      <Zap className="model-picker-effort-trigger-icon" strokeWidth={1.9} fill={fast ? "currentColor" : "none"} aria-hidden />
      <span className="flex-1 text-left">Modo rápido</span>
      <span className="model-picker-effort-trigger-value">{fast ? "Activado" : "Desactivado"}</span>
    </DropdownMenuItem>
  )
}

/** The answers are fast now: said on the model button, because the switch is inside its menu. */
export function ComposerFastModeSign() {
  const { fast } = useFastMode()
  return fast
    ? <Zap className="composer-fast-sign h-3 w-3 shrink-0" fill="currentColor" strokeWidth={2} role="img" aria-label="Modo rápido activado" />
    : null
}
