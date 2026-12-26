"use client"

import * as React from "react"
import { openSettingsSection } from "@/lib/chat/open-settings"

function read(metadata: unknown): { title: string; notes: string } | null {
  try {
    const { styleNoted } = (typeof metadata === "string" ? JSON.parse(metadata) : metadata) || {}
    return styleNoted?.title && styleNoted.notes?.length ? { title: styleNoted.title, notes: styleNoted.notes.join(" ") } : null
  } catch {
    return null
  }
}

/** What SiraGPT kept of how the person likes these works while it made this one. A click opens it in Settings. */
export function StyleNotedLine({ metadata }: { metadata: unknown }) {
  const noted = React.useMemo(() => read(metadata), [metadata])
  if (!noted) return null
  return (
    <button
      type="button"
      data-testid="style-noted-line"
      onClick={() => openSettingsSection("skills", { skillsTab: "mine" })}
      className="mt-2 block max-w-full rounded-sm text-left text-[12px] leading-5 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="font-medium text-foreground/80">Anotado en «{noted.title}»:</span> {noted.notes}
    </button>
  )
}
