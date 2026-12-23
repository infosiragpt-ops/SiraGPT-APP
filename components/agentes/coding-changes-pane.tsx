"use client"

/**
 * CodingChangesPane — «Cambios» del repositorio vinculado al chat de /agentes
 * (Etapa 7 de paridad con Claude Code): archivos cambiados frente a la rama
 * base, diff unificado por archivo y «Crear PR» con la cuenta de GitHub del
 * usuario. Habla con GET /projects/:id/changes y
 * POST /projects/:id/github/publish-workspace; el cliente nunca elige repo ni
 * rama base (salen del brief del proyecto). Crear el PR es en dos pasos: el
 * backend responde 428 con el plan (sin mutar nada) y solo con `confirm`
 * deja los cambios en `run/agentes-…` y abre el PR. Nunca push a la base.
 */

import * as React from "react"
import { ExternalLink, GitBranch, GitPullRequest, RefreshCw } from "lucide-react"

import { ThinkingIndicator } from "@/components/ui/thinking-indicator"
import { projectsCodexApi } from "@/lib/codex/api/projects"
import type {
  CodexPublishWorkspacePlan,
  CodexPublishWorkspaceResult,
  CodexSourceControl,
  CodexWorkspaceChangeFile,
  CodexWorkspaceChanges,
} from "@/lib/codex/api/types"
import { cn } from "@/lib/utils"
import "./coding-changes.css"

export type CodingChangesPaneProps = {
  projectId: string | null
  sourceControl?: CodexSourceControl | null
  /** Sube cuando el árbol/contenido del proyecto cambia (el shell lo mantiene). */
  fileVersion: number
  onOpenFile?: (path: string) => void
}

export type DiffSection = { path: string; text: string }

/** Parte un diff unificado en secciones por archivo (`diff --git a/x b/y`; y = ruta final). */
export function splitUnifiedDiff(diff: string): DiffSection[] {
  const lines = String(diff || "").split("\n")
  const sections: DiffSection[] = []
  let current: DiffSection | null = null
  for (const line of lines) {
    const m = line.match(/^diff --git a\/(.+?) b\/(.+)$/)
    if (m) {
      if (current) sections.push(current)
      current = { path: m[2], text: line }
      continue
    }
    // «Binary files … differ» sin cabecera diff --git (o de otro archivo): sección propia.
    const bin = line.match(/^Binary files (?:\/dev\/null|a\/.+?) and b\/(.+) differ$/)
    if (bin && (!current || current.path !== bin[1])) {
      if (current) sections.push(current)
      current = { path: bin[1], text: line }
      continue
    }
    if (!current) {
      if (!line.trim()) continue
      current = { path: "", text: line }
      continue
    }
    current.text += `\n${line}`
  }
  if (current) sections.push(current)
  return sections
}

const STATUS_LABEL: Record<CodexWorkspaceChangeFile["status"], { short: string; label: string; tone: string }> = {
  added: { short: "A", label: "Añadido", tone: "text-emerald-600 dark:text-emerald-400" },
  modified: { short: "M", label: "Modificado", tone: "text-amber-600 dark:text-amber-400" },
  deleted: { short: "D", label: "Eliminado", tone: "text-rose-600 dark:text-rose-400" },
  renamed: { short: "R", label: "Renombrado", tone: "text-sky-600 dark:text-sky-400" },
  copied: { short: "C", label: "Copiado", tone: "text-sky-600 dark:text-sky-400" },
  typechange: { short: "T", label: "Tipo cambiado", tone: "text-amber-600 dark:text-amber-400" },
  conflict: { short: "U", label: "Conflicto", tone: "text-rose-600 dark:text-rose-400" },
  untracked: { short: "?", label: "Nuevo (sin seguimiento)", tone: "text-emerald-600 dark:text-emerald-400" },
}

function publishErrorMessage(err: unknown): string {
  const e = err as { status?: number; body?: { error?: string; message?: string }; message?: string }
  const code = e?.body?.error || ""
  switch (code) {
    case "workspace_revision_changed":
    case "workspace_review_required":
    case "unsupported_git_entry":
      return "No se pudo verificar la revisión. Actualiza los cambios y vuelve a revisar el plan."
    case "github_auth_required":
      return "Conecta tu cuenta de GitHub para crear el PR desde el chat."
    case "base_branch_diverged":
      return "La rama base avanzó en GitHub. Vuelve a vincular el repo o actualiza el proyecto antes de publicar."
    case "pull_request_sensitive_path":
      return "Hay un archivo sensible (.env, claves) entre los cambios. Quítalo antes de crear el PR."
    case "pull_request_too_large":
    case "pull_request_file_too_large":
      return "El PR es demasiado grande para publicarlo desde el chat."
    case "repository_not_allowlisted":
      return "El servidor no permite publicar en este repositorio (CODEX_SELF_HOST_GIT_HOSTS)."
    case "runner_unreachable":
      return "El runner de proyectos no responde. Inténtalo de nuevo en unos segundos."
    default:
      return e?.body?.message || e?.message || "No se pudo crear el PR."
  }
}

function completeReview(changes: CodexWorkspaceChanges): boolean {
  return !changes.truncated && changes.files.length === changes.filesChanged &&
    !!changes.repository?.url?.trim() && typeof changes.revision === "string" && /^[0-9a-f]{64}$/.test(changes.revision)
}

function matchesReview(plan: CodexPublishWorkspacePlan, changes: CodexWorkspaceChanges): boolean {
  return completeReview(changes) && plan.revision === changes.revision &&
    typeof plan.approval === "string" && !!plan.approval.trim() &&
    plan.hasGithubToken === true && !!plan.branch && plan.base === changes.base.branch &&
    plan.files === changes.filesChanged && plan.files === changes.files.length &&
    plan.repository === changes.repository?.url &&
    (plan.additions === undefined || plan.additions === changes.additions) &&
    (plan.deletions === undefined || plan.deletions === changes.deletions)
}

export function CodingChangesPane(props: CodingChangesPaneProps) {
  // Never carry a title, a plan or an in-flight result to another destination.
  const { projectId, sourceControl: source } = props
  return <ProjectChanges key={JSON.stringify([projectId, source?.repository, source?.webUrl, source?.fullName, source?.sourceBranch, source?.defaultBranch])} {...props} />
}

function ProjectChanges({ projectId, sourceControl = null, fileVersion, onOpenFile }: CodingChangesPaneProps) {
  const [changes, setChanges] = React.useState<CodexWorkspaceChanges | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState("")
  const [selectedPath, setSelectedPath] = React.useState<string | null>(null)
  const [title, setTitle] = React.useState("")
  const [plan, setPlan] = React.useState<CodexPublishWorkspacePlan | null>(null)
  const [publishing, setPublishing] = React.useState(false)
  const [publishError, setPublishError] = React.useState("")
  const [needsReview, setNeedsReview] = React.useState(false)
  const warning = React.useRef<HTMLSpanElement>(null)

  React.useLayoutEffect(() => {
    if (publishError) warning.current?.scrollIntoView?.({ block: "nearest" })
  }, [publishError])
  const [result, setResult] = React.useState<CodexPublishWorkspaceResult | null>(null)
  const repoLinked = Boolean(projectId && sourceControl)
  // The GET route projects webUrl first and falls back to the clone URL.
  // A previous project may still be in the same chat after the link changes.
  const destination = (sourceControl?.webUrl || sourceControl?.repository || "").trim()
  const fullName = sourceControl?.fullName
  const branch = (sourceControl?.sourceBranch || sourceControl?.defaultBranch || "main").trim()
  const planId = React.useId()
  const planDetails = React.useRef<HTMLSpanElement>(null)
  const reviewForm = React.useRef<HTMLDivElement>(null)
  const createButton = React.useRef<HTMLButtonElement>(null)
  const returnFocus = React.useRef(false)

  React.useLayoutEffect(() => {
    if (plan?.status === "ready_to_publish") {
      planDetails.current?.focus()
      // Where there is room, reveal both choices with the description.
      // For zoomed or very small windows leave focus on the scope first.
      const form = reviewForm.current
      if (form?.parentElement && form.offsetHeight <= form.parentElement.clientHeight) {
        form.scrollIntoView?.({ block: "nearest" })
      }
    } else if (returnFocus.current) {
      returnFocus.current = false
      createButton.current?.focus()
    }
  }, [plan])

  const review = React.useRef<AbortController | null>(null)
  const action = React.useRef<"plan" | "confirm" | null>(null)

  const load = React.useCallback(async () => {
    if (!projectId || !repoLinked) return
    review.current?.abort()
    const controller = new AbortController()
    review.current = controller
    if (action.current === "plan") {
      action.current = null
      setPublishing(false)
    }
    setPlan(null)
    setPublishError("")
    setNeedsReview(false)
    setChanges(null)
    setLoading(true)
    setError("")
    try {
      const out = await projectsCodexApi.getWorkspaceChanges(projectId, controller.signal)
      if (controller.signal.aborted) return
      if (!out.ok || out.base.branch !== branch || (out.repository &&
          (!destination || out.repository.url !== destination || (fullName && fullName !== out.repository.fullName)))) {
        setError("Comprueba el repositorio y la rama. Esta respuesta no coincide con el proyecto abierto.")
        return
      }
      setChanges(out)
      setSelectedPath((prev) => (prev && out.files.some((f) => f.path === prev) ? prev : null))
    } catch (err) {
      if (!controller.signal.aborted) setError(publishErrorMessage(err))
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [projectId, repoLinked, branch, destination, fullName])

  React.useLayoutEffect(() => {
    setResult(null)
    if (!repoLinked) return
    void load()
    return () => review.current?.abort()
    // fileVersion: el shell lo sube cuando el agente o el usuario cambian archivos.
  }, [load, fileVersion, repoLinked])

  const sections = React.useMemo(() => splitUnifiedDiff(changes?.diff || ""), [changes?.diff])
  const visibleSections = React.useMemo(
    () => (selectedPath ? sections.filter((s) => s.path === selectedPath) : sections),
    [sections, selectedPath],
  )

  function reportReviewFailure(err: unknown) {
    const code = (err as { body?: { error?: string } } | null)?.body?.error
    if (code === "workspace_revision_changed" || code === "workspace_review_required" ||
        code === "unsupported_git_entry") setNeedsReview(true)
    setPublishError(publishErrorMessage(err))
  }

  async function handleCreatePr() {
    const signal = review.current?.signal
    if (!projectId || needsReview || !changes?.files.length || !completeReview(changes) || !signal || signal.aborted || loading || action.current) return
    action.current = "plan"
    setPublishing(true)
    setPublishError("")
    setResult(null)
    try {
      const out = await projectsCodexApi.publishWorkspace(projectId, {
        title: title.trim() || undefined, confirm: false, revision: changes.revision,
      })
      if (signal.aborted) return
      // Only a 428 matching the visible changes may offer confirmation.
      if (out.plan?.status === "no_changes") setPlan(out.plan)
      else {
        setNeedsReview(true)
        setPublishError("No se pudo comprobar el plan. Actualiza los cambios.")
      }
    } catch (err) {
      if (signal.aborted) return
      const e = err as { status?: number; body?: { plan?: CodexPublishWorkspacePlan } }
      const next = e?.status === 428 ? e.body?.plan : undefined
      if (next?.status === "ready_to_publish" && !matchesReview(next, changes)) {
        setNeedsReview(true)
        setPublishError("El plan ya no coincide con los cambios revisados. Actualiza los cambios.")
      } else if (next) setPlan(next)
      else reportReviewFailure(err)
    } finally {
      if (!signal.aborted) {
        action.current = null
        setPublishing(false)
      }
    }
  }

  async function handleConfirmPr() {
    if (!projectId || action.current || loading || !changes || review.current?.signal.aborted ||
      plan?.status !== "ready_to_publish" || !matchesReview(plan, changes)) return
    // Consume this approval before dispatch. A failed acknowledgement is
    // never a reason to resubmit it or to accept an older planning response.
    action.current = "confirm"
    setPlan(null)
    setPublishing(true)
    setPublishError("")
    try {
      const out = await projectsCodexApi.publishWorkspace(projectId, {
        title: title.trim() || undefined, confirm: true, revision: changes.revision, approval: plan.approval,
      })
      if (review.current?.signal.aborted) return
      setResult(out)
      await load()
    } catch (err) {
      const status = (err as { status?: number } | null)?.status
      if (!status || status === 408 || status >= 500) {
        setNeedsReview(true)
        setPublishError("No se pudo confirmar la publicación. Comprueba si el PR ya existe antes de volver a intentarlo.")
      } else reportReviewFailure(err)
    } finally {
      action.current = null
      setPublishing(false)
    }
  }

  if (!projectId) {
    return <p className="p-3 text-xs text-muted-foreground">Abre un proyecto para ver sus cambios.</p>
  }
  if (!sourceControl) {
    return (
      <p className="p-3 text-xs text-muted-foreground" data-testid="agentes-coding-changes-unlinked">
        Vincula un repositorio de GitHub a este chat para ver los cambios frente a su rama base y crear un PR.
      </p>
    )
  }

  return (
    <div className="code-changes flex h-full min-h-0 flex-col text-xs" data-testid="agentes-coding-changes">
      <div className="code-changes-head flex flex-wrap items-center gap-2 border-b border-border px-3 py-1.5">
        <GitBranch className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
        <span className="code-changes-base text-muted-foreground">
          {changes ? (
            <>
              <span className="font-medium text-foreground">{changes.head.branch || changes.head.sha.slice(0, 7)}</span>
              {changes.head.branch !== changes.base.branch && " → " + changes.base.branch}
              {changes.head.ahead > 0 ? ` · ${changes.head.ahead} commit${changes.head.ahead === 1 ? "" : "s"} por delante` : ""}
            </>
          ) : (
            sourceControl.sourceBranch || "rama base"
          )}
        </span>
        {changes ? (
          <span className="text-muted-foreground" data-testid="agentes-coding-changes-summary">
            {changes.filesChanged} archivo{changes.filesChanged === 1 ? "" : "s"} ·{" "}
            <span className="text-emerald-600 dark:text-emerald-400">+{changes.additions}</span>{" "}
            <span className="text-rose-600 dark:text-rose-400">−{changes.deletions}</span>
          </span>
        ) : null}
        {loading ? <ThinkingIndicator size="xs" label="Cargando cambios" /> : null}
        <button
          type="button"
          className="ml-auto inline-flex h-7 items-center gap-1 rounded-md border border-border px-2"
          onClick={() => void load()}
          disabled={loading || publishing}
          data-testid="agentes-coding-changes-refresh"
        >
          <RefreshCw className="h-3 w-3" aria-hidden="true" />
          Actualizar
        </button>
      </div>

      {error ? (
        <p className="border-b border-border px-3 py-1.5 text-destructive" role="alert" data-testid="agentes-coding-changes-error">
          {error}
        </p>
      ) : null}

      <div className="code-changes-main">
        <ul className="code-changes-list border-border" aria-label="Archivos con cambios" data-testid="agentes-coding-changes-files">
          {changes && changes.files.length === 0 ? (
            <li className="px-3 py-2 text-muted-foreground" data-testid="agentes-coding-changes-empty">
              Sin cambios frente a {changes.base.branch}.
            </li>
          ) : null}
          {changes?.files.map((file) => {
            const meta = STATUS_LABEL[file.status] || STATUS_LABEL.modified
            const active = selectedPath === file.path
            return (
              <li key={file.path}>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 px-2 py-1 text-left"
                  onClick={() => setSelectedPath(active ? null : file.path)}
                  onDoubleClick={() => onOpenFile?.(file.path)}
                  title={`${file.path} · ${meta.label}${file.from ? ` (antes ${file.from})` : ""}${file.uncommitted ? " · sin commit" : ""}`}
                  aria-pressed={active}
                  data-testid="agentes-coding-changes-file"
                >
                  <span className={cn("w-3 shrink-0 font-mono font-semibold", meta.tone)}>{meta.short}</span>
                  <span className="min-w-0 flex-1 truncate">{file.path}</span>
                  <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                    {file.binary ? "bin" : `+${file.additions} −${file.deletions}`}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>

        <pre
          className="code-changes-diff font-mono leading-relaxed"
          role="region" tabIndex={0} aria-label={selectedPath ? "Diferencias en " + selectedPath : "Diferencias de todos los archivos"}
          data-testid="agentes-coding-changes-diff"
        >
          {visibleSections.length === 0 && changes ? (
            <span className="text-muted-foreground">
              {selectedPath ? "Sin diff para este archivo." : changes.files.length ? "Sin diff textual." : ""}
            </span>
          ) : null}
          {visibleSections.map((section, i) => (
            <div key={`${section.path}:${i}`} data-testid="agentes-coding-changes-section" data-path={section.path}>
              {section.text.split("\n").map((line, j) => (
                <div
                  key={j}
                  className={
                    line.startsWith("+") && !line.startsWith("+++")
                      ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                      : line.startsWith("-") && !line.startsWith("---")
                        ? "bg-rose-500/10 text-rose-700 dark:text-rose-300"
                        : line.startsWith("@@")
                          ? "text-sky-600 dark:text-sky-400"
                          : line.startsWith("diff --git")
                            ? "mt-2 font-semibold text-foreground"
                            : "text-muted-foreground"
                  }
                >
                  {line || " "}
                </div>
              ))}
            </div>
          ))}
          {changes?.truncated ? <div className="mt-2 text-amber-600 dark:text-amber-400">Diff truncado por tamaño.</div> : null}
        </pre>
      </div>

      <div ref={reviewForm} className="code-publish flex flex-wrap items-center gap-2 border-t border-border px-3 py-1.5"
        data-review={plan?.status === "ready_to_publish"} data-testid="agentes-coding-changes-pr">
        <GitPullRequest className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
        {result?.pullRequest?.url ? (
          <a
            href={result.pullRequest.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 font-medium underline-offset-2 hover:underline"
            data-testid="agentes-coding-changes-pr-link"
          >
            PR #{result.pullRequest.number} abierto
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        ) : null}
        {result && !result.pullRequest ? (
          <span className="text-muted-foreground" data-testid="agentes-coding-changes-pr-none">
            No había cambios que publicar.
          </span>
        ) : null}
        {!result ? (
          <input
            className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2"
            value={title}
            onChange={(event) => { setTitle(event.target.value); setPlan(null) }}
            placeholder={`Título del PR (base ${sourceControl.sourceBranch || "main"})`}
            aria-label="Título del PR"
            maxLength={120}
            disabled={publishing}
            data-testid="agentes-coding-changes-pr-title"
          />
        ) : null}
        {plan ? (
          <span className="code-publish-plan text-muted-foreground" data-testid="agentes-coding-changes-plan"
            ref={planDetails} id={planId} tabIndex={-1}>
            {plan.status === "ready_to_publish" && (
              <strong className="block font-medium text-foreground">
                {changes?.repository?.fullName || destination} · Todos los archivos
              </strong>
            )}
            {plan.status === "no_changes"
              ? "Sin cambios que publicar."
              : plan.status === "github_auth_required"
                ? "Conecta GitHub para crear el PR."
                : `${plan.files ?? 0} archivo${plan.files === 1 ? "" : "s"} → ${plan.branch} contra ${plan.base}`}
          </span>
        ) : null}
        {publishing ? <ThinkingIndicator size="xs" label={action.current === "confirm" ? "Abriendo PR" : "Preparando revisión"} /> : null}
        {plan && plan.status === "ready_to_publish" ? (
          <>
            <button
              type="button"
              className="h-7 rounded-md bg-primary px-3 text-primary-foreground disabled:opacity-50"
              aria-describedby={planId}
              onClick={event => { if (event.detail < 2) void handleConfirmPr() }}
              disabled={publishing || loading}
              data-testid="agentes-coding-changes-pr-confirm"
            >
              Confirmar y abrir PR
            </button>
            <button type="button" className="h-7 rounded-md border border-border px-3"
              onClick={() => { returnFocus.current = true; setPlan(null) }}
              aria-label="Cancelar revisión">
              Cancelar
            </button>
          </>
        ) : !result ? (
          <button
            type="button"
            className="h-7 rounded-md border border-border px-3 disabled:opacity-50"
            ref={createButton}
            onClick={handleCreatePr}
            disabled={publishing || loading || needsReview || !changes || changes.files.length === 0 || !completeReview(changes)}
            data-testid="agentes-coding-changes-pr-create"
          >
            Revisar PR
          </button>
        ) : null}
        {changes && (changes.files.length > 0 || changes.truncated) && !completeReview(changes) ? (
          <span role="status" className="text-muted-foreground">
            Crear un PR requiere una revisión completa. {changes.truncated ? "Reduce el conjunto de cambios." : "Actualiza los cambios para comprobarla."}
          </span>
        ) : null}
        {publishError ? (
          <span ref={warning} className="text-destructive" role="alert" data-testid="agentes-coding-changes-pr-error">
            {publishError}
          </span>
        ) : null}
      </div>
    </div>
  )
}

export default CodingChangesPane
