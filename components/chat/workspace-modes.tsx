"use client"

import { Code2, MessageCircle } from "lucide-react"
import { useTranslations } from "next-intl"
import type { WorkspaceMode } from "@/lib/chat/use-workspace-mode"
import { cn } from "@/lib/utils"

const MODE =
  "no-tap-target flex h-6 w-7 items-center [@media(pointer:coarse)]:h-8 [@media(pointer:coarse)]:w-9 justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm dark:aria-pressed:bg-white/[0.14]"

/**
 * «Chat agéntico» and «Coding», on the row of «Contraer barra lateral». The
 * chat header shows the same pair while the sidebar is closed. On other pages
 * no mode is pressed and either one returns to /agentes.
 */
export function WorkspaceModes({ mode, onSelect, className }: {
  mode: WorkspaceMode | null
  onSelect: (mode: WorkspaceMode) => void
  className?: string
}) {
  const t = useTranslations("composer")
  return (
    <div role="group" aria-label={t("workspace")}
      className={cn("inline-flex shrink-0 items-center rounded-lg bg-foreground/[0.06] p-0.5 dark:bg-white/[0.08]", className)}>
      <button type="button" className={MODE} data-testid="workspace-chat" aria-label={t("agentChat")} title={t("agentChat")}
        aria-pressed={mode === "chat"} onClick={() => onSelect("chat")}><MessageCircle className="h-3.5 w-3.5" aria-hidden /></button>
      <button type="button" className={MODE} data-testid="workspace-coding" aria-label="Coding" title="Coding"
        aria-pressed={mode === "coding"} onClick={() => onSelect("coding")}><Code2 className="h-3.5 w-3.5" aria-hidden /></button>
    </div>
  )
}
