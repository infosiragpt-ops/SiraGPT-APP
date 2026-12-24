"use client"

import { useTranslations } from "next-intl"
import type { WorkspaceMode } from "@/lib/chat/use-workspace-mode"
import { cn } from "@/lib/utils"

const MODE =
  "flex h-7 shrink-0 items-center rounded-md px-2 text-[13px] leading-none text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-foreground/[0.07] aria-pressed:font-medium aria-pressed:text-foreground dark:aria-pressed:bg-white/[0.1]"

/**
 * «Chat agéntico · Coding», beside «Contraer barra lateral». The chat header
 * shows the same pair while the sidebar is closed. On other pages no mode is
 * pressed and either one returns to /agentes.
 */
export function WorkspaceModes({ mode, onSelect, className }: {
  mode: WorkspaceMode | null
  onSelect: (mode: WorkspaceMode) => void
  className?: string
}) {
  const t = useTranslations("composer")
  return (
    <div role="group" aria-label={t("workspace")} className={cn("flex min-w-0 items-center gap-0.5", className)}>
      <button type="button" className={MODE} data-testid="workspace-chat" aria-pressed={mode === "chat"}
        onClick={() => onSelect("chat")}>{t("agentChat")}</button>
      <button type="button" className={MODE} data-testid="workspace-coding" aria-pressed={mode === "coding"}
        onClick={() => onSelect("coding")}>Coding</button>
    </div>
  )
}
