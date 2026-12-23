"use client"

import { createContext, useContext, useMemo, type MutableRefObject, type ReactNode } from "react"
import { usePathname } from "next/navigation"

type Visit = MutableRefObject<{ owner: string | null; lifetime: AbortSignal; started: boolean } | null>
const SharedVisit = createContext<Visit | null>(null)

// The settings subtree remounts for each account. Keep just this visit's
// claim above that boundary, without a transcript, token or persistent key.
// Other pages share a null value. Leaving a link releases its claim.
export function SharedTranscriptVisitProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const link = pathname?.startsWith("/share/") ? pathname : null
  const visit = useMemo<Visit | null>(() => link ? { current: null } : null, [link])
  return <SharedVisit.Provider value={visit}>{children}</SharedVisit.Provider>
}

export function useSharedTranscriptVisit() {
  return useContext(SharedVisit)
}
