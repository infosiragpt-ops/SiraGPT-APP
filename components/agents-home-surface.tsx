"use client"

/**
 * Canonical agents home surface — same ChatInterface chrome as the
 * former /chat page. Product noun is «agentes», not «chat».
 */

import * as React from "react"
import dynamic from "next/dynamic"
import { useRouter } from "next/navigation"

import { ThinkingIndicator } from "@/components/ui/thinking-indicator"
import { AGENTS_HOME_PATH } from "@/lib/agents-home-path"
import { useAuth } from "@/lib/auth-context-integrated"

function AgentsHomeLoading() {
  return (
    <div
      className="flex h-[var(--app-viewport-height,100dvh)] w-full items-center justify-center bg-background text-foreground"
      role="status"
      aria-live="polite"
      aria-label="Cargando agentes"
      data-testid="agents-home-loading"
    >
      <div className="flex flex-col items-center gap-4 px-6 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-border/60 bg-card shadow-sm">
          <ThinkingIndicator size="md" className="text-primary" />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium">Cargando Sira GPT</p>
          <p className="text-xs text-muted-foreground">Preparando tus agentes…</p>
        </div>
      </div>
    </div>
  )
}

const prefetchChatInterface = () => import("@/components/chat-interface-enhanced")
const ChatInterface = dynamic(prefetchChatInterface, { ssr: false, loading: AgentsHomeLoading })

function hasStoredSession(): boolean {
  try {
    return Boolean(window.localStorage.getItem("auth-token"))
  } catch {
    // With no session hint, defer loading to the authenticated render.
    return false
  }
}

// AppWrapper mounts before AuthGuard resolves. Fetch only the module on
// agents routes. Verification and rendering still belong to the guards.
export function useAgentsHomePrefetch(pathname: string | null, user: boolean, isLoading: boolean) {
  const agents = pathname === AGENTS_HOME_PATH || pathname?.startsWith(AGENTS_HOME_PATH + "/")
  React.useEffect(() => {
    if (!agents) return
    if (user || (isLoading && hasStoredSession())) {
      void prefetchChatInterface().catch(() => {})
    }
  }, [agents, isLoading, user])
}

export function AgentsHomeSurface() {
  const { user, isLoading } = useAuth()
  const router = useRouter()

  React.useEffect(() => {
    if (isLoading || user) return
    const next = typeof window !== "undefined"
      ? `${window.location.pathname}${window.location.search}${window.location.hash}`
      : AGENTS_HOME_PATH
    router.replace(`/auth/login?next=${encodeURIComponent(next)}`)
  }, [isLoading, user, router])

  if (isLoading) return <AgentsHomeLoading />
  if (!user) return <AgentsHomeLoading />

  return (
    <div className="relative h-full min-h-0" data-testid="agents-home">
      <ChatInterface />
    </div>
  )
}

export default AgentsHomeSurface
