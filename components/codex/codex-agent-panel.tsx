"use client"

// codex/codex-agent-panel — the Codex Agent V2 experience shell (feature 10),
// mounted in /code behind the health flag. Owns project selection + the active
// run, and renders the live timeline. Feature 11 adds the plan/checkpoint/
// summary/action-required cards, feature 12 the replica composer, feature 13
// the mobile tab bar. Minimal here so the timeline is exercisable end-to-end.

import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react"
import clsx from "clsx"
import { toast } from "sonner"
import { useTranslations } from "next-intl"
import { useIsMobile } from "@/hooks/use-mobile"
import { Loader2, Plus, Eye, FileCode2, ListChecks, Plug, Play } from "lucide-react"
import { codexApi, type CodexAccess, type CodexProject, type CodexRun, type CodexRunMetric } from "@/lib/codex/codex-api"
import { authSessionSignal } from "@/lib/authenticated-fetch"
import { DEFAULT_TIER } from "@/lib/codex/model-tiers"
import { expandCodexSlashCommand } from "@/lib/codex/slash-commands"
import { useCodexRun } from "@/lib/codex/use-codex-run"
import { useOptionalCodeWorkspace } from "@/lib/code-workspace-context"
import { codexIdForProject, upsertCodexProject } from "@/lib/codex-projects"
import { CodexRunTimeline } from "./run-timeline"
import { PlanCard } from "./plan-card"
import { CheckpointCard } from "./checkpoint-card"
import { RunSummaryCard, type RunSessionUsage } from "./run-summary-card"
import { ActionRequiredCard } from "./action-required-card"
import { ToolPermissionCard } from "./tool-permission-card"
import { Composer, MAX_PLAN_CHARS, type ComposerSendPayload, type ComposerSendResult } from "./composer"
import { BottomTabBar } from "./bottom-tab-bar"
import { WebTab } from "./web-tab"
import { ChecklistTab } from "./checklist-tab"
import { FilesTab } from "./files-tab"
import { McpServersCard } from "@/components/settings/McpServersCard"
import { tabsReducer, initialTabsState, type CodexTabId } from "@/lib/codex/workspace-tabs"
import type { TimelineItem } from "@/lib/codex/timeline-reducer"
import { planReferences } from "@/lib/codex/plan-input"
import { buildAppsModePrompt } from "@/lib/code-agent/apps-mode-contract"

// Right-pane tabs on the desktop 3-pane layout (the left pane is always the
// Agent chat). Web is folded into Preview here; Agent never appears on the right.
const RIGHT_TABS: { id: CodexTabId; labelKey: string; icon: typeof Eye }[] = [
  { id: "preview", labelKey: "tabs.preview", icon: Eye },
  { id: "files", labelKey: "tabs.files", icon: FileCode2 },
  { id: "checklist", labelKey: "tabs.checklist", icon: ListChecks },
  { id: "connections", labelKey: "tabs.connections", icon: Plug },
]


function projectScope(projectId: string | null, sending = false) {
  return {
    projectId, controller: new AbortController(), sending,
    ready: Promise.resolve(true), runId: null as string | null,
    files: 0, revision: 0, approving: false, stopping: false, following: false,
  }
}

type Scope = ReturnType<typeof projectScope>
const terminal = (status?: string | null) => ["done", "error", "cancelled"].includes(status || "")
const mayHaveStarted = (error: unknown) => {
  const status = Number((error as { status?: number })?.status)
  return !status || status === 408 || status >= 500
}

export function CodexAgentPanel({ surface = "code" }: { surface?: "code" | "apps" } = {}) {
  const t = useTranslations("codex")
  const streamText = useTranslations("codexStream")
  const workspace = useOptionalCodeWorkspace()
  const storedFolder = useRef(surface === "apps" ? workspace?.activeFolder?.id : undefined).current
  const [access, setAccess] = useState<CodexAccess | null>(null)
  const [projects, setProjects] = useState<CodexProject[] | null>(null)
  const [project, setProject] = useState<CodexProject | null>(null)
  const [activeRun, setActiveRun] = useState<CodexRun | null>(null)
  const activeRunId = activeRun?.id ?? null
  const session = useRef(authSessionSignal()).current
  const scope = useRef(projectScope(null))
  const current = useCallback((view: Scope) =>
    scope.current === view && !view.controller.signal.aborted && !session.aborted, [session])
  const [busy, setBusy] = useState(false)
  const [draftGeneration, resetDraft] = useReducer((generation: number) => generation + 1, 0)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [filesRefreshNonce, setFilesRefreshNonce] = useState(0)
  const [pendingAutoBuild, setPendingAutoBuild] = useState<{ planRunId: string; tier?: string } | null>(null)
  const [activePlanOnly, setActivePlanOnly] = useState(false)
  const autoApprovingRef = useRef<Set<string>>(new Set())
  const completedRunRef = useRef<Set<string>>(new Set())

  const { state, status: streamed, continuationId, markApproved, replay, issue } =
    useCodexRun(activeRunId, project?.id ?? null, activeRun?.mode)
  const unavailable = issue === "unavailable"
  const interruption = unavailable || !terminal(activeRun?.status) ? issue : null
  const status = interruption ? null
    : terminal(activeRun?.status) ? activeRun?.status ?? null : streamed ?? activeRun?.status ?? null
  const active = Boolean(activeRun && !interruption && !terminal(status))
  const showRun = useCallback((view: Scope, run: CodexRun) => {
    if (!current(view) || !run?.id || run.projectId !== view.projectId) return
    // A confirmed cancellation can keep the same run id. Discard older
    // acknowledgements even when they refer to that exact run.
    view.revision++
    view.runId = run.id
    setActiveRun(run)
    setActivePlanOnly(run.mode === "plan" && run.autoExecute === false)
  }, [current])

  // Session usage accumulator (feature 08, req 9): each run's timeline resets in
  // useCodexRun, so we fold every run's final `run_summary` metric into a
  // panel-level map keyed by runId (idempotent — replays of the same metric are
  // ignored). The session total is the sum of applied costs across all runs.
  const [usageByRun, setUsageByRun] = useState<Record<string, CodexRunMetric>>({})
  useEffect(() => {
    if (!interruption) return
    setPendingAutoBuild(null)
    if (unavailable) {
      // Ignore pending receipts and file hydration for an inaccessible run.
      scope.current.revision++
      scope.current.files++
      setUsageByRun({})
      setPreviewUrl(null)
    }
  }, [interruption, unavailable])
  useEffect(() => {
    if (!activeRunId) return
    const summary = state.items.find((it) => it.kind === "summary") as Extract<TimelineItem, { kind: "summary" }> | undefined
    const metrics = summary?.metrics as CodexRunMetric | undefined
    if (!metrics) return
    setUsageByRun((cur) => {
      const prev = cur[activeRunId]
      if (prev && prev.costAppliedUsd === metrics.costAppliedUsd && prev.tokensIn === metrics.tokensIn && prev.tokensOut === metrics.tokensOut) return cur
      return { ...cur, [activeRunId]: metrics }
    })
  }, [state.items, activeRunId])

  const sessionUsage = useMemo<RunSessionUsage>(() => (
    Object.values(usageByRun).reduce(
      (acc, m) => ({
        costAppliedUsd: acc.costAppliedUsd + (m.costAppliedUsd || 0),
        costOriginalUsd: acc.costOriginalUsd + (m.costOriginalUsd || 0),
        tokensIn: acc.tokensIn + (m.tokensIn || 0),
        tokensOut: acc.tokensOut + (m.tokensOut || 0),
        runs: acc.runs + 1,
      }),
      { costAppliedUsd: 0, costOriginalUsd: 0, tokensIn: 0, tokensOut: 0, runs: 0 },
    )
  ), [usageByRun])

  const isMobile = useIsMobile()
  const [tabs, dispatchTabs] = useReducer(tabsReducer, undefined, () => initialTabsState())
  // Accrue the Agent-tab badge when timeline events arrive while elsewhere.
  useEffect(() => { if (state.lastSeq >= 0) dispatchTabs({ type: "agent_event" }) }, [state.lastSeq])
  // Surface a run/build failure as the Preview-tab error dot (req 5): the
  // dev-server-failed signal here is the run ending in error. Cleared on any
  // non-error status so a fresh run drops the stale dot.
  useEffect(() => { dispatchTabs({ type: "preview_error", value: status === "error" }) }, [status])
  const selectTab = (tab: CodexTabId) => dispatchTabs({ type: "select", tab })
  // Mobile: a single pane driven by the bottom tab bar. Desktop: a 3-pane split
  // (Agent left + a tabbed right pane), so the right pane has its own tab state.
  const activeTab: CodexTabId = isMobile ? tabs.active : "agent"
  const [rightTab, setRightTab] = useState<CodexTabId>("preview")

  // Preview pane: the runner dev server is single-tenant, so opening a preview
  // (re)starts THIS project's dev server, then the iframe is remounted to reload.
  const [previewStarting, setPreviewStarting] = useState(false)
  const [previewReloadKey, setPreviewReloadKey] = useState(0)
  const chooseProject = useCallback((next: CodexProject | null, sending = false) => {
    // The initial send creates its own project asynchronously. Let the
    // author keep typing in that draft, but isolate every manual switch.
    if (!sending || scope.current.projectId !== null) resetDraft()
    scope.current.controller.abort()
    const view = projectScope(next?.id ?? null, sending)
    scope.current = view
    setActiveRun(null)
    setPendingAutoBuild(null)
    setActivePlanOnly(false)
    setProject(next)
    setBusy(sending || Boolean(next))
    setPreviewUrl(next?.previewUrl ?? null)
    setPreviewStarting(false)
    setPreviewReloadKey(k => k + 1)
    setUsageByRun({})
    return view
  }, [])
  const syncWorkspaceFiles = useCallback(async () => {
    const view = scope.current
    if (!project || !current(view) || view.projectId !== project.id) return
    const sequence = ++view.files
    const live = () => current(view) && view.files === sequence
    try {
      if (!await view.ready || !live()) return
      const paths = await codexApi.listFiles(project.id)
      if (!live()) return
      const sourcePaths = paths
        .filter((p) => !/(^|\/)(node_modules|\.git|dist|build|\.next)\//.test(p))
        .slice(0, 80)
      const files = await Promise.all(
        sourcePaths.map(async (path) => {
          try {
            const file = await codexApi.readFileContent(project.id, path)
            return { path, content: file.content }
          } catch {
            return null
          }
        }),
      )
      if (!live()) return
      const clean = files.filter((f): f is { path: string; content: string } => Boolean(f))
      if (clean.length > 0 || !sourcePaths.length) {
        workspace?.hydrateFiles(clean, surface === "apps" ? `codex:${project.id}` : undefined)
      }
      setFilesRefreshNonce((n) => n + 1)
    } catch {
      /* file sync is best-effort; the Files tab can still refresh manually */
    }
  }, [current, project, surface, workspace])

  const startPreviewPane = useCallback(async () => {
    const view = scope.current
    if (!project || !current(view) || view.projectId !== project.id) return
    setPreviewStarting(true)
    try {
      const out = await codexApi.startPreview(project.id)
      if (!current(view)) return
      setPreviewUrl(out.previewUrl || out.devUrl || out.basePath || null)
      setPreviewReloadKey((k) => k + 1)
      await syncWorkspaceFiles()
    } catch (e: any) {
      if (current(view)) toast.error(e?.message || t("errors.openPreview"))
    } finally {
      if (current(view)) setPreviewStarting(false)
    }
  }, [current, project, syncWorkspaceFiles, t])

  // A server-side automatic plan and a manual approval both create one
  // continuation. Only switch after reading the matching owner/project pair.
  const follow = useCallback(async (view: Scope, planId: string, buildId?: string | null) => {
    if (!current(view) || !view.projectId || view.runId !== planId || view.following || view.stopping) return
    view.following = true
    const revision = view.revision
    try {
      const rows = buildId
        ? [await codexApi.getRun(view.projectId, buildId)]
        : await codexApi.listRuns(view.projectId)
      if (!current(view) || view.revision !== revision || view.runId !== planId || view.stopping) return
      const matches = rows.filter(r => r?.mode === "build" && r.projectId === view.projectId &&
        r.planRunId === planId && (!buildId || r.id === buildId))
      if (matches.length !== 1) throw new Error("unconfirmed")
      showRun(view, matches[0])
    } catch {
      if (current(view) && view.revision === revision && view.runId === planId && !view.stopping) toast.error(t("errors.recoverRun"))
    } finally { view.following = false }
  }, [current, showRun, t])

  const approvePlan = useCallback(async (planRunId = activeRunId, tier?: string) => {
    const view = scope.current
    if (!project || !planRunId || !current(view) || view.projectId !== project.id ||
      view.runId !== planRunId || view.approving || view.stopping || status !== "waiting_approval" ||
      activeRun?.mode !== "plan") return
    view.approving = true
    const revision = view.revision
    try {
      const build = await codexApi.approvePlan(project.id, planRunId, tier, {
        autoExecute: surface === "apps",
      })
      if (!current(view) || view.revision !== revision || view.runId !== planRunId || view.stopping) return
      if (build?.projectId !== project.id || build?.planRunId !== planRunId || build.mode !== "build" || !build.id) {
        throw new Error("unconfirmed")
      }
      markApproved()
      showRun(view, build)
    } catch (error) {
      if (!current(view) || view.revision !== revision || view.runId !== planRunId || view.stopping) return
      if (mayHaveStarted(error)) await follow(view, planRunId)
      else toast.error(t("errors.approvePlan"))
    } finally { view.approving = false }
  }, [activeRun, activeRunId, current, follow, markApproved, project, showRun, status, surface, t])

  useEffect(() => {
    if (!pendingAutoBuild || !activeRunId || activeRunId !== pendingAutoBuild.planRunId) return
    if (status !== "waiting_approval" || autoApprovingRef.current.has(activeRunId)) return
    autoApprovingRef.current.add(activeRunId)
    void approvePlan(activeRunId, pendingAutoBuild.tier)
    setPendingAutoBuild(null)
  }, [activeRunId, approvePlan, pendingAutoBuild, status])

  useEffect(() => {
    const view = scope.current
    if (!activeRunId || status !== "done" || !current(view) || view.runId !== activeRunId ||
      view.stopping || view.approving || completedRunRef.current.has(activeRunId)) return
    completedRunRef.current.add(activeRunId)
    if (activeRun?.mode === "plan") {
      void follow(view, activeRunId, continuationId)
    } else {
      void startPreviewPane()
    }
  }, [activeRun, activeRunId, continuationId, current, follow, startPreviewPane, status])

  const latestPermission = [...state.items].reverse().find(item => item.kind === "tool_permission")
  // Map plan/checkpoint/summary/action_required items to their rich cards.
  function renderCard(item: TimelineItem): React.ReactNode | null {
    switch (item.kind) {
      case "plan":
        return (
          <PlanCard
            architecture={item.architecture}
            pages={item.pages}
            components={item.components}
            tasks={item.tasks}
            approved={item.approved}
            waiting={status === "waiting_approval"}
            planOnly={activePlanOnly}
            onApprove={() => approvePlan()}
            onAdjust={() => document.querySelector<HTMLTextAreaElement>("[data-codex-composer]")?.focus()}
          />
        )
      case "checkpoint":
        return (
          <CheckpointCard
            checkpointId={item.checkpointId}
            commitSha={item.commitSha}
            title={item.title}
            createdAt={item.createdAt}
            projectId={project?.id}
            previewUrl={previewUrl || project?.previewUrl}
          />
        )
      case "summary":
        return <RunSummaryCard metrics={item.metrics} session={sessionUsage} />
      case "action_required":
        return <ActionRequiredCard title={item.title} rawError={item.rawError} blockedCapabilities={item.blockedCapabilities} remediationUrl={item.remediationUrl} />
      case "tool_permission":
        return (
          <ToolPermissionCard
            toolName={item.toolName}
            argsPreview={item.argsPreview}
            decision={item.decision}
            waiting={activeRun?.mode === "build" && status === "waiting_approval" && latestPermission === item}
            canReview={access?.toolPermissionReview === true}
            onResolve={async (decision) => {
              const view = scope.current
              if (!activeRunId || !project || !current(view) || view.projectId !== project.id ||
                view.runId !== activeRunId || view.stopping || status !== "waiting_approval" ||
                latestPermission !== item || (decision === "review" && !access?.toolPermissionReview)) return
              const revision = view.revision
              const live = () => current(view) && view.revision === revision && view.runId === activeRunId && !view.stopping
              const receive = (run: CodexRun) => {
                if (!live()) return
                if (run?.id !== activeRunId || run.projectId !== project.id || run.mode !== "build") {
                  throw new Error("unconfirmed")
                }
                showRun(view, run)
                replay()
              }
              try {
                const run = decision === "review"
                  ? await codexApi.reviewToolPermission(activeRunId, item.permissionId)
                  : await codexApi.resolveToolPermission(activeRunId, item.permissionId, decision)
                receive(run)
              } catch (error) {
                if (!live()) return
                if (mayHaveStarted(error)) {
                  const fresh = await codexApi.getRun(project.id, activeRunId)
                  if (fresh?.status && fresh.status !== "waiting_approval") return receive(fresh)
                }
                throw error
              }
            }}
          />
        )
      default:
        return null
    }
  }

  useEffect(() => {
    if (scope.current.controller.signal.aborted) scope.current = projectScope(null)
    const initial = scope.current
    const clear = () => {
      scope.current.controller.abort()
      setActiveRun(null)
      setAccess(null)
      setProjects(null)
      setProject(null)
    }
    if (session.aborted) { clear(); return }
    session.addEventListener("abort", clear, { once: true })
    void (async () => {
      if (!current(initial)) return
      try {
        const result = await codexApi.access()
        if (!current(initial)) return
        setAccess(result)
        const list = result.enabled && result.canRun ? await codexApi.listProjects() : []
        if (!current(initial)) return
        setProjects(list)
        // Restore only a selection returned by this account's live API.
        // Browser state is a hint, never authority to open a project.
        if (list.length) chooseProject(list.find(row => `codex:${row.id}` === storedFolder) || list[0])
      } catch {
        if (!current(initial)) return
        setAccess(previous => previous || { ok: false, enabled: false, canRun: false, allowlistConfigured: false })
        setProjects([])
      }
    })()
    return () => {
      session.removeEventListener("abort", clear)
      scope.current.controller.abort()
    }
  }, [chooseProject, current, session, storedFolder])

  useEffect(() => {
    const view = scope.current
    if (!project || !current(view) || view.projectId !== project.id) return
    const id = surface === "apps" ? `codex:${project.id}` : codexIdForProject(project.id)
    const identity = { id, name: project.name, kind: "project" as const }
    // The authenticated provider adds an app to its owner's recent projects
    // only after the backend confirms the requested CodexProject.
    if (surface !== "apps") upsertCodexProject(identity)
    view.ready = workspace?.switchCodexWorkspace({
      ...identity, projectId: project.id, signal: view.controller.signal,
    }).then(() => current(view), () => false) ?? Promise.resolve(true)
    if (!view.sending) {
      codexApi.listRuns(project.id).then(rows => {
        if (!current(view) || view.runId || view.sending) return
        const own = rows.filter(r => r?.id && r.projectId === project.id)
        const latest = own.find(r => !terminal(r.status)) || own[0]
        if (latest) showRun(view, latest)
      }).catch(() => {}).finally(() => { if (current(view) && !view.sending) setBusy(false) })
    }
    void syncWorkspaceFiles()
    // The workspace provider rerenders as it loads files. Never bootstrap
    // this selection a second time from its own hydration.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id])
  async function createProject(nameHint?: string, sending = false) {
    const view = scope.current
    if (!current(view) || (view.sending && !sending)) return null
    view.sending = true
    setBusy(true)
    try {
      const defaultName = t(surface === "apps" ? "panel.defaultAppName" : "panel.defaultProjectName", {
        n: (projects?.length || 0) + 1,
      })
      const p = await codexApi.createProject(nameHint?.trim() || defaultName)
      if (!current(view)) return null
      if (!p?.id) throw new Error("unconfirmed")
      setProjects(cur => [p, ...(cur || [])])
      return { target: p, view: chooseProject(p, sending) }
    } catch {
      if (current(view)) toast.error(t("errors.createProject"))
      return null
    } finally {
      if (current(view)) { view.sending = false; setBusy(false) }
    }
  }
  function buildAutonomousPrompt(request: string, references: string): string {
    const instructions = surface === "apps" ? [
      "ORQUESTACIÓN CLAUDE CODE / CURSOR / CODEX:",
      "- Explora el workspace con list/read/glob/grep antes de escribir (nunca asumas el árbol).",
      "- Prefiere edit quirúrgico sobre reescritura total cuando el archivo ya existe.",
      "- Si el pedido es software de EMPRESA (CRM, ERP, inventario, facturación, RRHH, POS): delega PRIMERO en enterprise_analyst y construye multi-módulo con sidebar, KPIs y seeds realistas.",
      "- Usa subagentes en paralelo cuando las tareas no dependan entre sí (frontend_builder + backend_engineer + db_architect).",
      "- Cierra con qa_reviewer/debugger si typecheck o preview fallan; no declares éxito sin evidencia.",
      "- Entrega como Claude Code: archivos, checks, preview URL y riesgos reales pendientes.",
    ].join("\n") : ""
    return buildAppsModePrompt(request, [instructions, references])
  }

  // A composer send starts with a real plan run. In APPS default mode the plan
  // auto-approves into build when ready; Plan mode stops at the plan card.
  // If there is no project yet (first visit), bootstrap one automatically —
  // Claude Code never asks you to "create a folder" before the first prompt.
  async function send(payload: ComposerSendPayload): Promise<ComposerSendResult> {
    let view = scope.current
    if (!current(view) || busy || active || interruption || view.sending || view.stopping) return "not-started"
    const expanded = expandCodexSlashCommand(payload.prompt)
    const references = planReferences(payload.attachments)
    if (!expanded.prompt && !references) return "not-started"
    const request = expanded.prompt || "Revisa el contenido y prepara un plan para mi aprobación. Espera mi confirmación para construir."
    const planPrompt = buildAutonomousPrompt(request, references)
    if (planPrompt.length > MAX_PLAN_CHARS) {
      toast.error(t("composer.planTooLong", { count: planPrompt.length - MAX_PLAN_CHARS }))
      return "not-started"
    }

    view.sending = true
    setBusy(true)
    try {
      let target = project
      if (!target) {
        // Attachments are project inputs, never a source of project titles.
        const hint = payload.prompt.replace(/\s+/g, " ").slice(0, 48).replace(/[.,;:!?]+$/g, "").trim()
        const created = await createProject(hint || undefined, true)
        if (!created) return "not-started"
        view = created.view
        target = created.target
      }
      if (!current(view) || view.projectId !== target.id) return
      const projectId = target.id
      const clientRequestId = surface === "apps" && access?.planReceipts ? globalThis.crypto.randomUUID() : undefined
      const valid = (row: CodexRun) => Boolean(row?.id && row.projectId === projectId && row.mode === "plan" &&
        (!clientRequestId || row.clientRequestId === clientRequestId) && !(payload.planOnly && row.autoExecute))
      let run: CodexRun
      try {
        run = await codexApi.createRun(projectId, {
          mode: "plan",
          prompt: planPrompt,
          tier: payload.tier,
          autoExecute: surface === "apps" && !payload.planOnly,
          ...(clientRequestId ? { clientRequestId } : {}),
        })
        if (!valid(run)) throw new Error("unconfirmed")
      } catch (error) {
        if (!current(view)) return
        if (!mayHaveStarted(error)) throw error
        // A disconnected POST may already be running. Reconcile only its
        // own receipt, without guessing from prompt text or launching again.
        const receipts = clientRequestId ? (await codexApi.listRuns(projectId).catch(() => [])).filter(valid) : []
        if (!current(view)) return
        if (receipts.length !== 1) { toast.error(t("errors.recoverRun")); return "unconfirmed" }
        run = receipts[0]
      }
      if (!current(view)) return
      showRun(view, run)
      setActivePlanOnly(payload.planOnly)
      setPendingAutoBuild(!payload.planOnly && !run.autoExecute
        ? { planRunId: run.id, tier: payload.tier } : null)
      if (surface === "apps" && !payload.planOnly) setRightTab("preview")
    } catch (error) {
      if (current(view)) {
        if (mayHaveStarted(error)) { toast.error(t("errors.recoverRun")); return "unconfirmed" }
        toast.error(t("errors.startRun"))
        return "not-started"
      }
    } finally {
      if (current(view)) { view.sending = false; setBusy(false) }
    }
  }
  async function sendStarter(prompt: string) {
    // APPS product builds need the strongest available model tier by default.
    await send({
      prompt,
      planOnly: false,
      tier: surface === "apps" ? "power" : DEFAULT_TIER,
      attachments: [],
    })
  }

  async function stop() {
    const view = scope.current
    if (!active || !project || !activeRun || !current(view) || view.stopping || view.runId !== activeRun.id) return
    const root = activeRun.planRunId || activeRun.id
    view.stopping = true
    setPendingAutoBuild(null)
    setBusy(true)
    try {
      let rows: CodexRun[]
      try {
        rows = (await codexApi.cancelRunFamily(root)).runs
      } catch (error) {
        if (!current(view) || !mayHaveStarted(error)) throw error
        rows = await codexApi.listRuns(project.id)
      }
      if (!current(view) || view.runId !== activeRun.id) return
      const family = rows.filter(row => row?.projectId === project.id && (row.id === root || row.planRunId === root))
      const latest = family.find(row => row.mode === "build") || family.find(row => row.id === root)
      if (!latest || !terminal(latest.status) || family.some(row => !terminal(row.status))) {
        throw new Error("unconfirmed")
      }
      showRun(view, latest)
    } catch {
      if (current(view)) toast.error(t("errors.stopRun"))
    } finally {
      if (current(view)) { view.stopping = false; setBusy(false) }
    }
  }
  if (access === null || projects === null) {
    return <div className="flex h-full items-center justify-center text-sm text-muted-foreground"><Loader2 className="mr-2 h-4 w-4 animate-spin" /> {t("panel.loading")}</div>
  }

  if (!access.enabled) {
    return (
      <div className="flex h-full items-center justify-center bg-zinc-950 p-6 text-center text-zinc-100">
        <div className="max-w-md rounded-xl border border-white/10 bg-white/5 p-5">
          <div className="text-sm font-semibold">{t("panel.disabledTitle")}</div>
          <p className="mt-2 text-sm text-zinc-400">{t("panel.disabledBody")}</p>
        </div>
      </div>
    )
  }

  if (!access.canRun) {
    return (
      <div className="flex h-full items-center justify-center bg-zinc-950 p-6 text-center text-zinc-100">
        <div className="max-w-md rounded-xl border border-red-500/20 bg-red-500/10 p-5">
          <div className="text-sm font-semibold text-red-200">{t("panel.forbiddenTitle")}</div>
          <p className="mt-2 text-sm text-red-100/70">{t("panel.forbiddenBody")}</p>
        </div>
      </div>
    )
  }

  const appsStarters: { title: string; blurb: string; prompt: string }[] = surface === "apps"
    ? [
        {
          title: "Asistente tipo ChatGPT",
          blurb: "Chat streaming, memoria, archivos y admin",
          prompt:
            "Crea un software de asistente de IA al nivel de ChatGPT/Claude (sin copiar marca ni UI exacta): chat con streaming vía adaptador de proveedores, historial de hilos, memoria, adjuntos, selector de modelos (mock si no hay keys), sidebar de conversaciones, settings, auth light, rate limits, panel admin básico, seeds realistas en español y estados loading/empty/error. Compila todas las capas (dominio, datos SQLite, API Express, UI React/Vite/Tailwind, integración, calidad) y deja preview usable. Trabaja de forma autónoma durante horas si hace falta.",
        },
        {
          title: "CRM de ventas",
          blurb: "Pipeline, clientes, cotizaciones y KPIs",
          prompt:
            "Crea un CRM de ventas completo: pipeline kanban, ficha de clientes, cotizaciones con estados, y dashboard con KPIs realistas (MRR, conversión, ticket promedio). Navegación lateral multi-módulo, datos de ejemplo en español, diseño profesional dark/light. Compila todas las capas y verifica preview.",
        },
        {
          title: "Inventario multi-almacén",
          blurb: "Stock, movimientos y alertas",
          prompt:
            "Construye un sistema de inventario multi-almacén: productos, almacenes, movimientos de entrada/salida/transferencia, stock mínimo con alertas y dashboard. UI multi-módulo con tablas filtrables y datos realistas.",
        },
        {
          title: "Facturación",
          blurb: "Clientes, productos, impuestos",
          prompt:
            "App de facturación: clientes, productos/servicios, facturas con estados (borrador/emitida/pagada/anulada), impuestos, y panel de cobros. Datos de ejemplo realistas en español y navegación lateral.",
        },
        {
          title: "RRHH / nómina light",
          blurb: "Empleados, ausencias, org chart",
          prompt:
            "Software RRHH light: empleados, departamentos, ausencias/vacaciones, organigrama y dashboard de headcount. Roles admin/manager/empleado. Datos realistas, UI multi-módulo.",
        },
        {
          title: "POS / punto de venta",
          blurb: "Caja, catálogo y tickets",
          prompt:
            "Punto de venta (POS): catálogo de productos, carrito, cobro, tickets/historial de ventas y cierre de caja. Dashboard del día. Datos realistas en español.",
        },
        {
          title: "Landing + panel",
          blurb: "Marketing + app interna",
          prompt:
            "Landing page premium de un SaaS B2B con hero, features, pricing y CTA, más un panel autenticado simple con dashboard de uso. React + Vite + TypeScript + Tailwind.",
        },
      ]
    : []

  const agentView = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col">
        {unavailable ? null : activeRunId ? (
          <CodexRunTimeline state={state} cardRenderer={renderCard} runId={activeRunId} />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-5 overflow-y-auto px-6 py-8">
            <div className="max-w-lg text-center">
              <div className="mb-2 text-base font-semibold text-zinc-100">
                {surface === "apps" ? "Construye software como Claude Code" : t("panel.emptyDescribe")}
              </div>
              <p className="text-sm leading-relaxed text-zinc-500">
                {surface === "apps"
                  ? "Escribe una instrucción simple (CRM, ERP, SaaS, dashboard…) y la IA compila todas las capas: dominio, datos, API, UI, integración y calidad. Los agentes pueden trabajar durante horas, iterar solos y dejar preview usable."
                  : project
                    ? t("panel.emptyDescribe")
                    : t("panel.emptySelect")}
              </p>
              {surface === "apps" && (
                <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5 text-[10px] text-zinc-500">
                  {["enterprise_analyst", "frontend_builder", "backend_engineer", "db_architect", "qa_reviewer", "debugger"].map((name) => (
                    <span key={name} className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 font-mono text-zinc-400">
                      {name}
                    </span>
                  ))}
                </div>
              )}
            </div>
            {appsStarters.length > 0 && (
              <div className="grid w-full max-w-2xl gap-2 sm:grid-cols-2">
                {appsStarters.map((s) => (
                  <button
                    key={s.title}
                    type="button"
                    disabled={busy}
                    onClick={() => void sendStarter(s.prompt)}
                    className="rounded-xl border border-white/10 bg-white/[0.04] p-3 text-left transition-colors hover:border-violet-500/40 hover:bg-violet-500/10 disabled:opacity-50"
                  >
                    <div className="text-sm font-medium text-zinc-100">{s.title}</div>
                    <div className="mt-0.5 text-[11px] text-zinc-500">{s.blurb}</div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      {/* Composer always enabled: first send auto-creates the workspace (Claude Code ergonomics). */}
      <Composer
        key={draftGeneration}
        disabled={Boolean(interruption)}
        busy={busy}
        active={active}
        showPlanToggle
        surface={surface === "apps" ? "apps" : "code"}
        onSend={send}
        onStop={stop}
      />
    </div>
  )

  const previewPane = (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-white/10 px-2 py-1.5">
        <button type="button" onClick={startPreviewPane} disabled={previewStarting || !project} className="flex items-center gap-1.5 rounded-md border border-white/10 bg-white/5 px-2 py-1 text-xs hover:bg-white/10 disabled:opacity-50">
          {previewStarting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />} {t("preview.start")}
        </button>
        <span className="truncate text-[11px] text-zinc-500">{t("preview.hint")}</span>
      </div>
      <div className="min-h-0 flex-1"><WebTab key={previewReloadKey} url={previewUrl || project?.previewUrl || null} /></div>
    </div>
  )

  const tabContent = (tab: CodexTabId): React.ReactNode => {
    if (unavailable && tab !== "agent") return null
    switch (tab) {
      case "preview":
      case "web":
        return previewPane
      case "files":
        return <FilesTab key={`${project?.id || "none"}:${filesRefreshNonce}`} projectId={project?.id ?? null} />
      case "connections":
        return <div className="h-full overflow-y-auto p-3"><McpServersCard /></div>
      case "checklist":
        return <ChecklistTab state={state} runStatus={status} />
      case "agent":
      default:
        return agentView
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-zinc-950 text-zinc-100">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-white/10 px-3">
        <span className="text-sm font-semibold">{surface === "apps" ? t("panel.appsTitle") : "Codex"}</span>
        <select
          className="ml-2 rounded-md border border-white/10 bg-white/5 px-2 py-1 text-xs"
          value={project?.id || ""}
          onChange={(e) => chooseProject(projects.find((p) => p.id === e.target.value) || null)}
        >
          <option value="">{t("panel.selectProject")}</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <button type="button" onClick={() => void createProject()} disabled={busy} className="ml-auto flex items-center gap-1 rounded-md border border-white/10 bg-white/5 px-2 py-1 text-xs hover:bg-white/10">
          <Plus className="h-3.5 w-3.5" /> {t(surface === "apps" ? "panel.newApp" : "panel.newProject")}
        </button>
        {surface === "apps" && (
          <span className="hidden rounded-full border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-[10px] text-violet-200 sm:inline">
            Plan → Build → Preview
          </span>
        )}
        {status && <span className="rounded-full bg-white/5 px-2 py-0.5 text-[10px] uppercase tracking-wide text-zinc-400">{status}</span>}
      </header>

      {interruption && (
        <div role="status" className="flex flex-wrap items-center gap-2 border-b border-amber-400/25 bg-amber-400/10 px-3 py-2 text-sm text-amber-100">
          <span className="min-w-0 flex-1">{streamText(unavailable ? "runUnavailable" :
            interruption === "checking" ? "checkingRun" : "streamInterrupted")}</span>
          {interruption === "uncertain" && (
            <button type="button" onClick={replay} className="min-h-11 rounded border border-current px-3 font-medium">
              {streamText("readProgress")}
            </button>
          )}
        </div>
      )}
      {isMobile ? (
        <div className="flex min-h-0 flex-1 flex-col">{tabContent(activeTab)}</div>
      ) : (
        <div className="flex min-h-0 flex-1">
          {/* Left: the Agent chat is always visible. */}
          <div className="flex w-[42%] min-w-[400px] max-w-[680px] shrink-0 flex-col border-r border-white/10">
            {agentView}
          </div>
          {/* Right: tabbed Preview / Código / Checklist / Conexiones. */}
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex shrink-0 items-center gap-1 border-b border-white/10 px-2">
              {RIGHT_TABS.map(({ id, labelKey, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setRightTab(id)}
                  aria-current={rightTab === id ? "page" : undefined}
                  className={clsx("flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs", rightTab === id ? "border-violet-400 text-violet-200" : "border-transparent text-zinc-400 hover:text-zinc-200")}
                >
                  <Icon className="h-3.5 w-3.5" /> {t(labelKey)}
                  {id === "preview" && tabs.previewError && <span className="ml-1 h-1.5 w-1.5 rounded-full bg-red-500" />}
                </button>
              ))}
            </div>
            <div className="min-h-0 flex-1">{tabContent(rightTab)}</div>
          </div>
        </div>
      )}

      {isMobile && <BottomTabBar state={tabs} onSelect={selectTab} />}
    </div>
  )
}
