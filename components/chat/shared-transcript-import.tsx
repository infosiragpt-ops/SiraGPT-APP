"use client"

import { useLayoutEffect, useRef, useState } from "react"
import { useParams, useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { ThinkingIndicator } from "@/components/ui/thinking-indicator"
import { agentsHomeHref } from "@/lib/agents-home-path"
import { apiClient } from "@/lib/api"
import { useAuth } from "@/lib/auth-context-integrated"
import { authSessionSignal, captureAuthSession, isAuthSessionCurrent } from "@/lib/authenticated-fetch"
import { useSharedTranscriptVisit } from "./shared-transcript-visit"

type ShareType = "complete" | "message"
type Phase = "reading" | "saving" | "signIn" | "session" | "unavailable" | "changed" | "failed"
const validId = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value)

export function SharedTranscriptImport({ type }: { type: ShareType }) {
  const id = useParams()?.shareId
  const shareId = validId(id) ? id : ""
  return <ImportVisit key={type + "/" + shareId} type={type} shareId={shareId} />
}

function ImportVisit({ type, shareId }: { type: ShareType; shareId: string }) {
  const { user, isLoading, sessionStatus } = useAuth()
  const owner = user?.id
  const waiting = isLoading || sessionStatus === "loading"
  const router = useRouter()
  const t = useTranslations("sharedImport")
  const [phase, setPhase] = useState<Phase>("reading")
  const visit = useSharedTranscriptVisit()
  const view = useRef({ router, t })
  useLayoutEffect(() => { view.current = { router, t } }, [router, t])

  useLayoutEffect(() => {
    // A second account must open the link itself. Never auto-import from a
    // read or save that began in a previous session, even after logging back in.
    if (!visit || !shareId) { setPhase("unavailable"); return }
    const recipient = !waiting && sessionStatus === "authenticated" && owner ? owner : null
    const previous = visit.current
    if (previous && (previous.started || previous.owner !== recipient || previous.lifetime.aborted)) {
      setPhase("session")
      return
    }
    if (waiting) return
    // Only the initial identity check can defer the decision. After showing
    // the sign-in notice, a login elsewhere is not a new visit to this link.
    const intent = previous ?? { owner: recipient, lifetime: authSessionSignal(), started: false }
    visit.current = intent
    if (!recipient) { setPhase(sessionStatus === "error" ? "failed" : "signIn"); return }
    const { lifetime } = intent
    const session = captureAuthSession()
    const request = new AbortController()
    const signal = request.signal
    const expired = () => {
      request.abort()
      setPhase("session")
    }
    const current = () => {
      if (signal.aborted) return false
      if (lifetime.aborted || !isAuthSessionCurrent(session)) { expired(); return false }
      return true
    }
    lifetime.addEventListener("abort", expired, { once: true })
    // Let React finish the mount/cleanup cycle before issuing even the GET.
    queueMicrotask(async () => {
      if (!current()) return
      intent.started = true
      try {
        const data = type === "message"
          ? await apiClient.shareMessageIdLink(shareId, signal)
          : await apiClient.shareChatIdLink(shareId, signal)
        if (!current()) return
        const grant = type === "message" ? data?.shareId : data?.chat?.originalShareId
        // Legacy servers returned unfiltered fields. Never re-send that body.
        if (grant !== shareId || data?.type !== type || !validId(data?.copyIntentId)) {
          setPhase("unavailable")
          return
        }
        setPhase("saving")
        const result = await apiClient.saveSharedContent(type, data, undefined, { signal, recipientId: recipient })
        if (!current()) return
        if (!result?.success || !validId(result.chatId) || result.chatId === "pending") {
          setPhase("failed")
          return
        }
        // The canonical path selects this exact conversation. No delayed
        // callback or shared localStorage slot can select it for another user.
        view.current.router.replace(agentsHomeHref(null, null, result.chatId))
        toast.success(view.current.t(result.reused ? "reused" : "saved"))
      } catch (error) {
        if (!current()) return
        const status = (error as { status?: number } | null)?.status
        setPhase(status === 409 ? "changed" : status === 401 || status === 403 ? "session"
          : status === 404 ? "unavailable" : "failed")
      }
    })
    return () => {
      lifetime.removeEventListener("abort", expired)
      request.abort()
    }
  }, [owner, waiting, sessionStatus, type, shareId, visit])

  const pending = phase === "reading" || phase === "saving"
  return (
    <div className="flex min-h-screen items-center justify-center p-5">
      <div className="max-w-md space-y-4 text-center">
        {pending && <ThinkingIndicator size="lg" className="mx-auto" />}
        <p role={pending ? "status" : "alert"} className="text-muted-foreground">{t(phase)}</p>
        {!pending && (
          <button type="button" onClick={() => router.replace(agentsHomeHref())}
            className="rounded-md bg-primary px-4 py-2 text-primary-foreground hover:opacity-90">
            {t("goToChat")}
          </button>
        )}
      </div>
    </div>
  )
}
