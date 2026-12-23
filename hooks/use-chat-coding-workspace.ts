"use client"

import * as React from "react"
import { authSessionSignal } from "@/lib/authenticated-fetch"
import { coreCodexApi } from "@/lib/codex/api/core"
import { projectsCodexApi } from "@/lib/codex/api/projects"
import type { CodexProject } from "@/lib/codex/api/types"
import { CODING_WORKSPACE_READY_EVENT, parseCodingWorkspacePayload, type CodingWorkspaceReadyDetail } from "@/lib/chat/coding-workspace-event"
import { CODING_PREVIEW_READY_EVENT, readyCodingPreviewPath, type CodingPreviewDetail } from "@/lib/chat/coding-preview-event"

function interruptedLookup(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status
  if (typeof status === "number") return [408, 429, 500, 502, 503, 504].includes(status)
  return error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError")
}

export type ProjectCheck = "interrupted" | "checking"

export function useChatCodingWorkspace(userId?: string, chatId?: string) {
  // Returning to the same chat after visiting another one must still wait
  // for its current binding. ID equality alone would resurrect the old one.
  const scope = React.useMemo(() => ({ userId, chatId, session: authSessionSignal() }), [userId, chatId])
  const [binding, setBinding] = React.useState<{ scope: typeof scope; detail: CodingWorkspaceReadyDetail; check?: ProjectCheck } | null>(null)
  const [refresh, setRefresh] = React.useState<{ scope: typeof scope; projectId?: string } | null>(null)
  const check = refresh?.scope === scope ? refresh : null
  const [settled, setSettled] = React.useState<typeof scope | null>(null)
  const awaitingConfirmation = React.useRef(false)
  React.useLayoutEffect(() => {
    awaitingConfirmation.current = binding?.scope === scope && Boolean(binding.check)
  }, [scope, binding])
  React.useEffect(() => {
    if (!userId || !chatId || chatId.startsWith("temp-chat-") || scope.session.aborted) return
    let active = true
    let announced = false
    const onReady = (event: Event) => {
      const detail = (event as CustomEvent<CodingWorkspaceReadyDetail>).detail
      // A queued event can predate the interruption. Only the current
      // binding read can enable remote actions again.
      if (!active || awaitingConfirmation.current || !detail || detail.userId !== userId || detail.chatId !== chatId) return
      const payload = parseCodingWorkspacePayload(detail)
      if (!payload) return
      announced = true
      setBinding({ scope, detail: { ...payload, userId } })
    }
    window.addEventListener(CODING_WORKSPACE_READY_EVENT, onReady)
    // Resolve ordinary chat even if the optional project lookup stalls.
    const fallback = setTimeout(() => { if (active) setSettled(scope) }, 8_000)
    const invalidate = () => {
      active = false
      clearTimeout(fallback)
      setBinding(null)
    }
    scope.session.addEventListener("abort", invalidate, { once: true })
    void projectsCodexApi.getProjectByChat(chatId).then(project => {
      if (!active || announced) return
      if (!project?.id || (project.chatId != null && project.chatId !== chatId)) {
        setBinding(null)
        return
      }
      setBinding({ scope, detail: { userId, chatId, projectId: project.id, projectName: project.name } })
    }).catch(error => {
      if (!active || announced) return
      // Only an already authorised editor may retain its working copy.
      // An initial lookup, a rejected grant or invalid binding cannot.
      setBinding(previous => check?.projectId && previous?.scope === scope &&
        previous.detail.projectId === check.projectId && interruptedLookup(error)
        ? { ...previous, check: "interrupted" } : null)
    }).finally(() => {
      clearTimeout(fallback)
      if (active) setSettled(scope)
    })
    return () => {
      active = false
      clearTimeout(fallback)
      scope.session.removeEventListener("abort", invalidate)
      window.removeEventListener(CODING_WORKSPACE_READY_EVENT, onReady)
    }
  }, [userId, chatId, scope, check])
  const current = binding?.scope === scope && !scope.session.aborted ? binding : null
  const workspace = current?.detail ?? null
  const onProjectReady = React.useCallback((ready: boolean, projectId?: string) => {
    if (!ready || scope.session.aborted) return
    setBinding(previous => previous?.scope === scope && previous.check && previous.detail.projectId === projectId
      ? { ...previous, check: "checking" } : previous)
    setRefresh({ scope, projectId })
  }, [scope])
  // The chat whose workspace question is answered (bound, or known unbound).
  // Temporary chats have nothing to look up.
  const resolvedChatId = !userId || !chatId ? null
    : chatId.startsWith("temp-chat-") || workspace || settled === scope ? chatId : null
  return { workspace, onProjectReady, resolvedChatId, projectCheck: current?.check }
}

/** The existing Carpetas section reads durable cloud projects in one request. */
export function useCloudCodingProjects(userId?: string) {
  const [snapshot, setSnapshot] = React.useState<{ userId: string; projects: CodexProject[] } | null>(null)
  const [refresh, setRefresh] = React.useState(0)
  React.useEffect(() => {
    let cancelled = false
    if (!userId) return
    void coreCodexApi.access().then(async (access) => {
      if (cancelled) return
      if (!access.enabled || !access.canRun) {
        setSnapshot({ userId, projects: [] })
        return
      }
      const projects = await projectsCodexApi.listProjects()
      if (!cancelled) setSnapshot({ userId, projects: projects.filter((project) => Boolean(project.id && project.chatId && project.name)) })
    }).catch(() => { /* Keep the last account-owned result during an outage. */ })
    return () => { cancelled = true }
  }, [userId, refresh])
  React.useEffect(() => {
    const onReady = (event: Event) => {
      const detail = (event as CustomEvent<CodingWorkspaceReadyDetail>).detail
      if (userId && detail?.userId === userId) setRefresh((version) => version + 1)
    }
    window.addEventListener(CODING_WORKSPACE_READY_EVENT, onReady)
    return () => window.removeEventListener(CODING_WORKSPACE_READY_EVENT, onReady)
  }, [userId])
  return snapshot && snapshot.userId === userId ? snapshot.projects : []
}

/** Recovery is read-only: opening a chat never starts a new dev server. */
export function useChatCodingPreview(workspace: CodingWorkspaceReadyDetail | null) {
  const [refresh, setRefresh] = React.useState(0)
  const [snapshot, setSnapshot] = React.useState<(CodingPreviewDetail & { basePath: string; revision: number }) | null>(null)
  const userId = workspace?.userId, chatId = workspace?.chatId, projectId = workspace?.projectId
  React.useEffect(() => {
    if (!userId || !chatId || !projectId) return
    const controller = new AbortController()
    void projectsCodexApi.previewStatus(projectId, controller.signal).then((status) => {
      if (controller.signal.aborted) return
      const basePath = readyCodingPreviewPath(status, projectId)
      // A stable capability URL can serve newly edited files. Publish the
      // event revision only after the owned status confirms actual readiness.
      setSnapshot(basePath ? { userId, chatId, projectId, basePath, revision: refresh } : null)
    }).catch(() => { if (!controller.signal.aborted) setSnapshot(null) })
    return () => controller.abort()
  }, [userId, chatId, projectId, refresh])
  React.useEffect(() => {
    const onReady = (event: Event) => {
      const detail = (event as CustomEvent<CodingPreviewDetail>).detail
      if (detail && userId && detail.userId === userId && detail.chatId === chatId && detail.projectId === projectId) {
        setRefresh((version) => version + 1)
      }
    }
    window.addEventListener(CODING_PREVIEW_READY_EVENT, onReady)
    return () => window.removeEventListener(CODING_PREVIEW_READY_EVENT, onReady)
  }, [userId, chatId, projectId])
  return snapshot && snapshot.userId === userId && snapshot.chatId === chatId && snapshot.projectId === projectId ? snapshot : null
}
