"use client"

/**
 * Coding IDE on /agentes. The user's draft, the opened base revision and
 * a fresh project version are separate until the user reviews and saves.
 * The tree auto-refreshes (poll + focus + manual) because the chat agent
 * writes to the project behind the IDE's back (project_write, Etapa 3).
 * Never mounts unless the health gate already resolved enabled:true.
 */

import * as React from "react"
import dynamic from "next/dynamic"
import { useTranslations } from "next-intl"
import { useParams } from "next/navigation"
import {
  AppWindow, ChevronRight, FileCode2, FileDiff, FilePlus2, Folder, GitBranch,
  PanelLeft, RotateCw, Search, Terminal, X,
} from "lucide-react"

import { applyBatch, batchReady, type ReplaceWorkspace, type ReplacementBatch } from "@/lib/agentes-coding/replace-buffers"
import { CodingProjectSearch } from "@/components/agentes/coding-project-search"
import { canReveal, unsavedSources, type Highlight, type SearchHit } from "@/lib/agentes-coding/editor-search"
import { QuoteButton, type IncludeQuote } from "@/components/agentes/coding-quote"
import type { SelectionRead } from "@/lib/agentes-coding/editor-quote"
import { CodingPins, PinCurrent } from "@/components/agentes/coding-pins"
import { MAX_PINS, pinFile, pinScope, switchPinned, unpinFile, visiblePins, type Pins } from "@/lib/agentes-coding/editor-pins"
import { CodingFileReview, type FileComparison } from "@/components/agentes/coding-file-review"
import { CodingQuickOpen, CodeFileMark } from "@/components/agentes/coding-quick-open"
import { planEditorMerge } from "@/lib/agentes-coding/editor-merge"
import { CodingDraftChanges } from "@/components/agentes/coding-draft-changes"
import { CodingDraftRecovery } from "@/components/agentes/coding-draft-recovery"
import { CodingDraftImport } from "@/components/agentes/coding-draft-import"
import { CodingChangesPane } from "@/components/agentes/coding-changes-pane"
import { CodingPreviewPane } from "@/components/agentes/coding-preview-pane"
import { CodingRepoPicker } from "@/components/agentes/coding-repo-picker"
import { CodingTerminalPane } from "@/components/agentes/coding-terminal-pane"
import { ThinkingIndicator } from "@/components/ui/thinking-indicator"
import {
  AgentesCodingApiError,
  agentesCodingApi,
  type CodingFileEntry,
  type CodingSession,
  type CodingRepoMapHint,
} from "@/lib/agentes-coding/api"
import { projectsCodexApi } from "@/lib/codex/api/projects"
import type { CodexCloneResult, CodexProject } from "@/lib/codex/api/types"
import { buildFileTree, isEditorPath, applyMapHints, languageFromPath, type FileTreeNode } from "@/lib/agentes-coding/file-tree"
import { cn } from "@/lib/utils"
import { DraftReadUnavailable, draftKey, editorReadOnly, recoveryMessage } from "@/lib/agentes-coding/editor-files"
import { beginEditorWrite, isEditorWriting, useEditorWriting } from "@/lib/agentes-coding/editor-writes"
import { useEditorDrafts, type EditorDraftBuffer } from "@/hooks/use-editor-draft-buffer"
import type { ProjectCheck } from "@/hooks/use-chat-coding-workspace"
import "./coding-editor.css"

const MonacoCodeArea = dynamic(() => import("@/components/code/monaco-code-area"), { ssr: false })
const CodingMonacoDiff = dynamic(() => import("@/components/agentes/coding-monaco-diff"), { ssr: false })

type Pane = "editor" | "diff" | "changes" | "terminal" | "preview"

function editorError(err: unknown, tReview: ReturnType<typeof useTranslations<"editorReview">>): string {
  const code = (err as { body?: { error?: string } })?.body?.error
  if (code === "file_conflict") return tReview("conflict")
  if (code === "run_in_progress" || code === "file_busy") return tReview("busy")
  if (code === "binary_file") return tReview("binary")
  if (code === "protected_path") return tReview("protected")
  if ((err as { status?: number })?.status === 413) return tReview("large")
  return err instanceof Error ? err.message : tReview("error")
}

export function CodingIdeShell({ conversationId, userId, draftBuffer, initialPane = "editor", previewRevision = 0, embedded = false, onClose, onProjectReady, projectCheck, onQuote }: {
  onQuote?: IncludeQuote
  draftBuffer?: EditorDraftBuffer
  conversationId?: string
  userId?: string
  initialPane?: "editor" | "preview"
  previewRevision?: number
  embedded?: boolean
  onClose?: () => void
  onProjectReady?: (ready: boolean, projectId?: string) => void
  projectCheck?: ProjectCheck
} = {}) {
  const tPins = useTranslations("editorPins")
  const tSearch = useTranslations("projectSearch")
  const tReplace = useTranslations("projectReplace")
  const [staged, setStaged] = React.useState<ReplacementBatch | null>(null)
  const tReview = useTranslations("editorReview")
  const tRecovery = useTranslations("editorRecovery")
  const [find, setFind] = React.useState<{ scope: string; initial: string } | null>(null)
  const [highlight, setHighlight] = React.useState<Highlight & { scope: string; path: string } | null>(null)
  const [pinned, setPinned] = React.useState<Pins | null>(null)
  const [open, setOpen] = React.useState(true)
  const [pane, setPane] = React.useState<Pane>(initialPane)
  const [quickOpen, setQuickOpen] = React.useState(false)
  const [editorTree, setExplorer] = React.useState(true)
  const [reviewTree, setReviewTree] = React.useState(false)
  const columns = React.useRef<HTMLDivElement>(null)
  const [creating, setCreating] = React.useState(false)
  const searchTrigger = React.useRef<HTMLButtonElement>(null)
  const treeId = React.useId()
  const newFileTrigger = React.useRef<HTMLButtonElement>(null)
  const pathInput = React.useRef<HTMLInputElement>(null)
  const [sideBySide, setSideBySide] = React.useState(true)
  const [session, setSession] = React.useState<CodingSession | null>(null)
  const [inventory, setInventory] = React.useState<"idle" | "ready" | "partial">("idle")
  const [files, setFiles] = React.useState<CodingFileEntry[]>([])
  // fileVersion sube solo cuando el árbol/contenido del proyecto cambia de
  // verdad (hot-restart del preview, Etapa 5). Los polls sin cambios no
  // recargan nada.
  const [fileVersion, setFileVersion] = React.useState(0)
  const [activePath, setActivePath] = React.useState("")
  const [original, setOriginal] = React.useState("")
  const [draft, setDraftState] = React.useState("")
  // Monaco emits through a native listener. A save shortcut can arrive
  // before React commits that listener's state change.
  const selectionReader = React.useRef<(() => SelectionRead) | null>(null)
  const draftRef = React.useRef("")
  const setDraft = React.useCallback((text: string) => {
    draftRef.current = text
    setDraftState(text)
  }, [])
  const [revision, setRevision] = React.useState<string | null>(null)
  const [editorLocked, setEditorLocked] = React.useState(false)
  const [compareOffered, setCompareState] = React.useState(false)
  // Keep the guard synchronous for native Monaco edits, unload and keyboard saves.
  const reviewRef = React.useRef(false)
  const setCompareOffered = React.useCallback((required: boolean) => {
    reviewRef.current = required
    setCompareState(required)
  }, [])
  const [comparison, setComparison] = React.useState<(FileComparison & { reviewedDraft: string }) | null>(null)
  const [notice, setNotice] = React.useState("")
  const saving = React.useRef(false)
  const [savingProject, setSavingProject] = React.useState(false)
  const mountedRef = React.useRef(true)
  const editorEpochRef = React.useRef(0)
  const refreshRef = React.useRef<AbortController | null>(null)
  const draftOwnerRef = React.useRef<{ userId?: string; chatId: string; projectId: string; path: string } | null>(null)
  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      editorEpochRef.current += 1
      refreshRef.current?.abort()
    }
  }, [])
  const [newPath, setNewPath] = React.useState("src/app.ts")
  const [working, setBusy] = React.useState(false)
  const paused = Boolean(projectCheck)
  const busy = working || paused
  const [error, setError] = React.useState("")
  const [terminalOut, setTerminalOut] = React.useState("")
  const [mapHints, setMapHints] = React.useState<CodingRepoMapHint[]>([])
  // Modo proyecto (MVP programación web): un CodexProject durable vinculado
  // al chat actual. Sin proyecto abierto, el shell conserva su modo sesión.
  const routeParams = useParams()
  const chatId = conversationId ?? (typeof routeParams?.id === "string" ? routeParams.id : "")
  const [project, setProject] = React.useState<CodexProject | null>(null)
  const [projects, setProjects] = React.useState<CodexProject[]>([])
  const [projectName, setProjectName] = React.useState("")
  const projectId = project?.id || null
  const pinOwner = pinScope(userId, chatId, projectId)
  const writeKey = draftKey(userId, projectId, activePath, chatId)
  const waitingForWrite = useEditorWriting(writeKey) && !savingProject
  const { files: { readDraft, removeDraft, storeDraft }, temporary } = useEditorDrafts(pinOwner, draftBuffer)
  const tabs = visiblePins(pinned, pinOwner)
  const fixed = tabs.some(row => row.path === activePath)
  const pendingTabs = tabs.filter(row => row.held).length
  const dirty = Boolean(activePath && (draft !== original || compareOffered))
  const looking = find && pinOwner && find.scope === pinOwner ? find : null
  const owner = draftOwnerRef.current
  const currentSource = dirty && owner && revision && owner.userId === userId && owner.projectId === projectId &&
    owner.chatId === chatId && owner.path === activePath ? { path: activePath, draft, revision } : undefined
  const pendingCount = pendingTabs + Number(dirty)
  const reviewingDrafts = pane === "changes" && Boolean(pinOwner && pendingCount)
  // A clean repository review needs the same room as a local draft patch.
  // Keep the file explorer toggle independent when switching back to Monaco.
  const explorer = pane === "changes" ? reviewTree : editorTree
  React.useEffect(() => {
    if (creating && explorer) pathInput.current?.focus()
  }, [creating, explorer])
  const ownsFile = !activePath || (owner?.userId === userId && owner?.projectId === projectId &&
    owner?.chatId === chatId && owner?.path === activePath)
  const workspace = React.useMemo<ReplaceWorkspace | undefined>(() => pinOwner && ownsFile ? {
    scope: pinOwner, tabs,
    active: activePath ? { path: activePath, original, text: draft, revision: editorLocked ? null : revision, reviewRequired: compareOffered } : undefined,
    recover: path => {
      // Staging a replacement must not silently drop a pending verification.
      const hidden = readDraft(draftKey(userId, projectId, path, chatId))
      if (hidden?.reviewRequired || (path === activePath && reviewRef.current) ||
        tabs.some(row => row.path === path && row.held?.reviewRequired)) throw Error("recover")
      return hidden
    },
  } : undefined, [pinOwner, ownsFile, tabs, activePath, original, draft, editorLocked, revision, compareOffered, userId, projectId, chatId, readDraft])
  const undoable = staged && workspace && batchReady(workspace, staged) ? staged : null
  React.useEffect(() => { if (staged && !undoable) setStaged(null) }, [staged, undoable])
  React.useEffect(() => { onProjectReady?.(Boolean(projectId), projectId ?? undefined) }, [projectId, onProjectReady])

  const resetEditor = React.useCallback(() => {
    editorEpochRef.current += 1
    refreshRef.current?.abort()
    refreshRef.current = null
    saving.current = false
    setSavingProject(false)
    setExplorer(true)
    setReviewTree(false)
    setQuickOpen(false)
    setFind(null)
    setHighlight(null)
    setCreating(false)
    setComparison(null)
    setCompareOffered(false)
    setError("")
    setNotice("")
    draftOwnerRef.current = null
    setPinned(null)
    setStaged(null)
    setRevision(null)
    setEditorLocked(false)
    setActivePath("")
    setOriginal("")
    setDraft("")
  }, [setDraft, setCompareOffered])

  async function refreshProjectFiles(id: string, mutated = false) {
    const epoch = editorEpochRef.current
    if (mutated) setFileVersion((v) => v + 1)
    const { files: paths, truncated } = await projectsCodexApi.listFilePage(id)
    if (!mountedRef.current || editorEpochRef.current !== epoch || (projectIdRef.current && projectIdRef.current !== id)) return
    filesSigRef.current = paths.join("\0")
    setInventory(truncated ? "partial" : "ready")
    setFiles(paths.map((path) => ({ path })))
  }

  // Firma del último árbol conocido del proyecto: base para detectar
  // cambios reales y subir fileVersion (hot-restart del preview).
  const filesSigRef = React.useRef("")

  // Refs para el auto-refresh (el intervalo no debe ver estado obsoleto).
  const busyRef = React.useRef(busy)
  busyRef.current = busy
  React.useLayoutEffect(() => {
    if (!paused) return
    // Stop old reads and continuations (including the GET after a PUT).
    // A write already dispatched keeps its review receipt until verified.
    editorEpochRef.current += 1
    refreshRef.current?.abort()
    saving.current = false
    setSavingProject(false)
    setBusy(false)
    setQuickOpen(false)
    setFind(null)
    setPane(current => current === "diff" ? current : "editor")
  }, [paused])
  const activePathRef = React.useRef(activePath)
  activePathRef.current = activePath
  const originalRef = React.useRef(original)
  originalRef.current = original
  const projectIdRef = React.useRef(projectId)
  projectIdRef.current = projectId

  // Only unsaved drafts are kept in this browser tab, scoped to account,
  // chat, project and file. Server revisions remain attached to recovered drafts.
  const rememberDraft = React.useCallback((value: string) => {
    const owner = draftOwnerRef.current
    if (!owner || owner.userId !== userId || owner.chatId !== chatId || owner.projectId !== projectId || owner.path !== activePath) return
    // A partial remote response is not a baseline. Keep a pending snapshot
    // through any number of read-only openings of this file.
    if (editorLocked || !revision) return
    const key = draftKey(userId, projectId, activePath, chatId)
    if (value === original && !reviewRef.current) { removeDraft(key); return }
    storeDraft(key, { original, draft: value, revision, savedAt: Date.now(),
      ...(reviewRef.current ? { reviewRequired: true } : {}) })
  }, [userId, chatId, projectId, activePath, original, revision, editorLocked, removeDraft, storeDraft])

  // Opening, rebasing or saving changes the baseline without a keyboard
  // event. In particular a save can finish behind a more recent edit.
  React.useLayoutEffect(() => {
    rememberDraft(draftRef.current)
  }, [rememberDraft, compareOffered])

  React.useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!pendingTabs && !reviewRef.current && draftRef.current === originalRef.current) return
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", onBeforeUnload)
    return () => window.removeEventListener("beforeunload", onBeforeUnload)
  }, [pendingTabs])

  function discardDraft() {
    removeDraft(draftKey(userId, projectId, activePath, chatId))
  }

  function discardPending() {
    if (dirty) discardDraft()
    for (const row of tabs) if (row.held) removeDraft(draftKey(userId, projectId, row.path, chatId))
    setPinned(null)
  }

  function togglePin(path: string) {
    if (!pinOwner || busy || saving.current || comparison) return
    const existing = tabs.find(row => row.path === path)
    if (existing) {
      if (existing.held && !window.confirm(tPins("confirm", { path }))) return
      if (existing.held) removeDraft(draftKey(userId, projectId, path, chatId))
      setPinned(unpinFile(pinned, pinOwner, path))
      setNotice("")
      return
    }
    if (path !== activePath || !revision || editorLocked || !isEditorPath(path)) return
    if (tabs.length >= MAX_PINS) { setError(tPins("limit", { max: MAX_PINS })); return }
    setPinned(pinFile(pinned, pinOwner, path))
    setNotice(tPins("keep", { path }))
  }

  const fail = React.useCallback((err: unknown) => {
    if (err instanceof DraftReadUnavailable) {
      setError(tRecovery("unavailable"))
      return
    }
    if (err instanceof AgentesCodingApiError) {
      setError(err.message)
      return
    }
    setError(editorError(err, tReview))
  }, [tRecovery, tReview])

  // Recarga silenciosa del árbol del proyecto vinculado. Si el archivo
  // abierto no tiene cambios sin guardar, también recarga su contenido
  // (el agente pudo modificarlo vía project_write). Con cambios locales
  // (dirty) nunca se pisa el borrador del usuario.
  const refreshProjectTree = React.useCallback(async ({ silent }: { silent?: boolean } = {}) => {
    const id = projectIdRef.current
    const epoch = editorEpochRef.current
    if (!id || busyRef.current) return
    // Focus, visibility and the timer can all fire within one editor epoch.
    // Supersede both halves of a refresh, even if a late read ignores abort.
    const request = new AbortController()
    refreshRef.current?.abort()
    refreshRef.current = request
    const current = () => !request.signal.aborted && mountedRef.current &&
      editorEpochRef.current === epoch && projectIdRef.current === id
    try {
      const { files: paths, truncated } = await projectsCodexApi.listFilePage(id)
      if (!current()) return
      const sig = paths.join("\0")
      if (sig !== filesSigRef.current) {
        filesSigRef.current = sig
        setFileVersion((v) => v + 1)
      }
      setInventory(truncated ? "partial" : "ready")
      setFiles(paths.map((path) => ({ path })))
      const open = activePathRef.current
      if (open && !reviewRef.current && draftRef.current === originalRef.current) {
        try {
          const owner = draftOwnerRef.current
          const key = owner?.projectId === id && owner.path === open ? draftKey(owner.userId, id, open, owner.chatId) : null
          // A read-only opening (e.g. a truncated response) can still have
          // a pending receipt. Do not consume it from an early refresh.
          if (isEditorWriting(key)) return
          const body = await projectsCodexApi.readEditorFile(id, open, request.signal)
          const content = String(body?.content ?? "")
          if (current() && activePathRef.current === open && !isEditorWriting(key) &&
            !reviewRef.current && draftRef.current === originalRef.current) {
            const locked = editorReadOnly(body, open)
            if (locked) {
              setEditorLocked(true)
              setRevision(body.revision)
              setError("Este archivo no se puede cargar completo para editarlo (máximo 500 KB). Se mantiene en solo lectura.")
              return
            }
            const pending = readDraft(key)
            setEditorLocked(false)
            setRevision(body.revision)
            if (pending && pending.draft === content && pending.original !== content) {
              setOriginal(content)
              setDraft(content)
              setError("")
              setNotice(tReview("matches"))
              setFileVersion(v => v + 1)
              return
            }
            if (pending) {
              setComparison(null)
              setCompareOffered(Boolean(pending.reviewRequired || pending.revision !== body.revision))
              setNotice("")
              setOriginal(pending.original)
              setRevision(pending.revision)
              setDraft(pending.draft)
              setError(recoveryMessage(pending, body.revision))
              return
            }
            if (content === originalRef.current) {
              setError(message => message === tRecovery("unavailable") ? "" : message)
              return
            }
            setComparison(null)
            setCompareOffered(false)
            setNotice("")
            setError("")
            setOriginal(content)
            setDraft(content)
            // El agente cambió el contenido sin tocar el árbol: también
            // cuenta como cambio para el hot-restart del preview.
            setFileVersion((v) => v + 1)
          }
        } catch (err) {
          if (current() && activePathRef.current === open &&
            !reviewRef.current && draftRef.current === originalRef.current &&
            (err instanceof DraftReadUnavailable || (err as { status?: number })?.status === 415)) {
            setEditorLocked(true)
            setError(err instanceof DraftReadUnavailable ? tRecovery("unavailable") : editorError(err, tReview))
          }
          // El archivo pudo borrarse; el árbol ya lo refleja.
        }
      }
    } catch (err) {
      if (!silent && current()) fail(err)
    } finally {
      if (refreshRef.current === request) refreshRef.current = null
    }
  }, [setDraft, setCompareOffered, tReview, tRecovery, readDraft, fail])

  // Auto-refresh: poll cada 15s + al recuperar el foco. Solo en modo
  // proyecto (las sesiones efímeras solo las toca este IDE).
  React.useEffect(() => {
    if (!projectId) return
    // The API deadline exceeds the interval. A timer must not interrupt
    // every slow read, while an explicit refresh or a new focus still can.
    const timer = window.setInterval(() => {
      if (!refreshRef.current) void refreshProjectTree({ silent: true })
    }, 15_000)
    const onFocus = () => void refreshProjectTree({ silent: true })
    const onVisibility = () => {
      if (document.visibilityState === "visible") void refreshProjectTree({ silent: true })
    }
    window.addEventListener("focus", onFocus)
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener("focus", onFocus)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [projectId, refreshProjectTree])

  async function handleManualRefresh() {
    if (busy) return
    const epoch = editorEpochRef.current
    setBusy(true)
    try {
      if (projectId) await refreshProjectTree()
      else if (session) await refreshFiles(session.id)
    } catch (err) {
      if (editorEpochRef.current === epoch) fail(err)
    } finally {
      if (editorEpochRef.current === epoch) setBusy(false)
    }
  }

  async function openProject(id: string) {
    if (pendingCount && !window.confirm(tPins("switch", { n: pendingCount }))) return
    setBusy(true)
    setError("")
    const epoch = ++editorEpochRef.current
    try {
      const [found, { files: paths, truncated }] = await Promise.all([
        projectsCodexApi.getProject(id),
        projectsCodexApi.listFilePage(id),
      ])
      if (!mountedRef.current || editorEpochRef.current !== epoch) return
      if (draftRef.current !== draft) { setError(tPins("newer")); return }
      if (pendingCount) discardPending()
      setProject(found)
      filesSigRef.current = paths.join("\0")
      setInventory(truncated ? "partial" : "ready")
      setFiles(paths.map((path) => ({ path })))
      resetEditor()
      setMapHints([])
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  const refreshProjects = React.useCallback(async () => {
    if (embedded) return
    const epoch = editorEpochRef.current
    try {
      const all = await projectsCodexApi.listProjects()
      if (mountedRef.current && editorEpochRef.current === epoch) setProjects(all)
    } catch {
      if (mountedRef.current && editorEpochRef.current === epoch) setProjects([])
    }
  }, [embedded])

  // Al entrar a un chat, abre su proyecto vinculado si existe.
  React.useEffect(() => {
    let cancelled = false
    setProject(null)
    setSession(null)
    setMapHints([])
    setTerminalOut("")
    setNewPath("src/app.ts")
    setProjectName("")
    setProjects([])
    setBusy(false)
    resetEditor()
    filesSigRef.current = ""
    setInventory("idle")
    setFiles([])
    if (!chatId) {
      void refreshProjects()
      return
    }
    void (async () => {
      setBusy(true)
      try {
        const [bound, all] = await Promise.all([
          projectsCodexApi.getProjectByChat(chatId).catch((err: unknown) => {
            if ((err as { status?: unknown })?.status === 404) return null
            throw err
          }),
          // Only the standalone selector consumes the account's project
          // catalog. The chat always verifies its own binding and files.
          embedded ? [] : projectsCodexApi.listProjects().catch(() => [] as CodexProject[]),
        ])
        if (cancelled) return
        setProjects(all)
        if (bound) {
          setProject(bound)
          const { files: paths, truncated } = await projectsCodexApi.listFilePage(bound.id)
          if (cancelled) return
          filesSigRef.current = paths.join("\0")
          setInventory(truncated ? "partial" : "ready")
          setFiles(paths.map((path) => ({ path })))
        }
      } catch (err) {
        if (!cancelled) fail(err)
      } finally {
        if (!cancelled) setBusy(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [chatId, userId, embedded, resetEditor, fail, refreshProjects])

  async function handleEnsureProject() {
    if (!chatId || busy) return
    setBusy(true)
    setError("")
    const epoch = editorEpochRef.current
    try {
      const binding = await projectsCodexApi.ensureProjectForChat(chatId, projectName.trim() || undefined)
      if (!mountedRef.current || editorEpochRef.current !== epoch) return
      setProject(binding.project)
      setProjectName("")
      await refreshProjects()
      if (!mountedRef.current || editorEpochRef.current !== epoch) return
      await refreshProjectFiles(binding.project.id)
      if (mountedRef.current && editorEpochRef.current === epoch) resetEditor()
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  // Etapa 6: el chat abre un repo de GitHub clonado (ya vinculado por el
  // backend vía brief.chatId). Mismo camino que un proyecto recién creado.
  async function handleRepoBound(result: CodexCloneResult) {
    const epoch = editorEpochRef.current
    setBusy(true)
    setError("")
    try {
      setProject(result.project)
      setProjectName("")
      setMapHints([])
      await refreshProjects()
      if (!mountedRef.current || editorEpochRef.current !== epoch) return
      await refreshProjectFiles(result.project.id)
      if (mountedRef.current && editorEpochRef.current === epoch) resetEditor()
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  const tree = React.useMemo(
    () => applyMapHints(buildFileTree(files), mapHints),
    [files, mapHints],
  )
  const language = languageFromPath(activePath || newPath)
  // Monaco retains previously opened models globally. Scope their URIs so
  // a matching filename in another account/project never reuses its text.
  const modelPath = "siragpt-editor://workspace/" + [
    userId || "anonymous",
    chatId || "unbound-chat",
    projectId ? "project" : "session",
    projectId || session?.id || "unbound",
    ...activePath.split("/"),
  ].map(encodeURIComponent).join("/")

  async function refreshFiles(sessionId: string) {
    const next = await agentesCodingApi.listFiles(sessionId)
    setInventory("ready")
    setFiles(next)
  }

  function stageFiles(batch: ReplacementBatch, undo = false) {
    if (!workspace || !mountedRef.current || projectIdRef.current !== projectId || busy || saving.current ||
      comparison || draftRef.current !== draft || activePathRef.current !== activePath) throw Error("stale")
    const next = applyBatch(workspace, batch, undo)
    editorEpochRef.current++
    let localOnly = false
    for (const [path, held] of next.persist) {
      const key = draftKey(userId, projectId, path, chatId)
      if (held) {
        if (!storeDraft(key, held)) localOnly = true
      } else removeDraft(key)
    }
    if (next.activeText !== undefined) setDraft(next.activeText)
    setPinned(next.pins)
    setStaged(undo ? null : batch)
    setNotice(undo ? tReplace("restored") : "")
    setError(localOnly && draftBuffer?.scope !== pinOwner ? tReplace("memoryOnly") : "")
    setHighlight(null)
    setPane("editor")
    setFind(null)
    requestAnimationFrame(() => searchTrigger.current?.focus({ preventScroll: true }))
  }

  function revealSearchHit(hit: SearchHit) {
    if (!pinOwner) return
    const { path, row, column, match } = hit
    setHighlight({ path, row, column, match, scope: pinOwner })
    setNotice(tSearch("moved", { path, row, col: column }))
    setPane("editor")
  }

  const afterReveal = React.useCallback((ok: boolean) => {
    setHighlight(null)
    if (!ok) { setNotice(""); setError(tSearch("stale")) }
  }, [tSearch])

  function openSearchHit(hit: SearchHit) {
    if (busy || saving.current || !pinOwner || find?.scope !== pinOwner || !isEditorPath(hit.path)) return
    setFind(null)
    setError("")
    if (hit.path === activePath) {
      const text = draftRef.current
      if (!canReveal(hit, { path: activePath, revision, text, draft: reviewRef.current || text !== originalRef.current })) {
        setError(tSearch("stale"))
        return
      }
      revealSearchHit(hit)
      return
    }
    if (dirty && !fixed && tabs.length >= MAX_PINS) {
      setError(tPins("limit", { max: MAX_PINS }))
      return
    }
    void openProjectFile(hit.path, hit)
  }

  async function openProjectFile(path: string, hit?: SearchHit) {
    if (!projectId) return
    setBusy(true)
    setError("")
    const id = projectId
    const key = draftKey(userId, id, path, chatId)
    const startedDuringWrite = isEditorWriting(key)
    const epoch = ++editorEpochRef.current
    try {
      const body = await projectsCodexApi.readEditorFile(id, path)
      if (!mountedRef.current || editorEpochRef.current !== epoch || projectIdRef.current !== id) return
      const content = String(body?.content ?? "")
      const locked = editorReadOnly(body, path)
      // Do not erase the recovery copy until the replacement is usable.
      if (locked && dirty) throw new Error("No pude abrir el otro archivo completo. Conservé tu borrador.")
      if (body.path !== path) throw new Error("La respuesta corresponde a otro archivo.")
      if (locked && tabs.some(row => row.path === path && row.held)) {
        setError(tPins("incomplete"))
        return
      }
      // Re-evaluate the live text after the read. Approval to discard an
      // earlier buffer does not authorize discarding a late edit.
      if (!fixed && draftRef.current !== draft) { setError(tPins("newer")); return }
      let move: ReturnType<typeof switchPinned>
      try {
        // Searching should never implicitly discard work. Hold an unpinned
        // draft on a successful jump, with its original revision for CAS.
        const preserve = hit && dirty && !fixed && pinOwner ? pinFile(pinned, pinOwner, activePath) : pinned
        move = switchPinned(preserve, pinOwner, {
          from: activePath, to: path, original, draft: draftRef.current, revision, reviewRequired: reviewRef.current,
        })
      } catch {
        setError(tPins("notReady"))
        return
      }
      const pending = move.restored ?? (!locked ? readDraft(key) : null)
      if (hit && (locked || !canReveal(hit, { path, revision: pending?.revision ?? body.revision,
        text: pending?.draft ?? content, draft: !!pending }))) {
        setError(tSearch("stale"))
        return
      }
      // A GET started while the previous view is saving cannot settle that
      // write, even if its response reaches us after the PUT.
      const matches = pending && pending.draft === content && pending.original !== content &&
        !startedDuringWrite && !isEditorWriting(key)
      const recovered = matches ? null : pending
      if (dirty && !fixed && !hit) discardDraft()
      setPinned(move.pins)
      setComparison(null)
      setCompareOffered(Boolean(recovered && (recovered.reviewRequired || recovered.revision !== body.revision)))
      setNotice(matches ? tReview("matches") : "")
      if (matches) setFileVersion(v => v + 1)
      draftOwnerRef.current = { userId, chatId, projectId: id, path }
      setActivePath(path)
      setEditorLocked(locked)
      setRevision(recovered?.revision ?? body.revision)
      setOriginal(recovered?.original ?? content)
      setDraft(recovered?.draft ?? content)
      setPane("editor")
      if (hit) revealSearchHit(hit)
      if (locked) setError("Este archivo no se puede cargar completo para editarlo (máximo 500 KB). Se mantiene en solo lectura.")
      else if (recovered?.reviewRequired && recovered.revision === body.revision) setError(tReview("unconfirmed"))
      else if (recovered && (!move.restored || recovered.revision !== body.revision)) {
        setError(recoveryMessage(recovered, body.revision))
      }
    } catch (err) {
      if (mountedRef.current && editorEpochRef.current === epoch) fail(err)
    } finally {
      if (mountedRef.current && editorEpochRef.current === epoch) setBusy(false)
    }
  }

  function handleOpenFile(path: string) {
    if (busy || saving.current) return
    if (!isEditorPath(path)) {
      setError("No se puede abrir esta ruta en el editor.")
      return
    }
    if (path === activePath && (tabs.length || reviewRef.current || draftRef.current !== originalRef.current)) {
      setPane("editor")
      return
    }
    if (!fixed && (reviewRef.current || draftRef.current !== originalRef.current) &&
      !window.confirm("Tienes cambios sin guardar. ¿Descartarlos y abrir otro archivo?")) return
    if (projectId) void openProjectFile(path)
    else void openFile(path)
  }

  async function handleCreateSession() {
    setBusy(true)
    setError("")
    try {
      const next = await agentesCodingApi.createSession()
      setSession(next)
      setActivePath("")
      setOriginal("")
      setDraft("")
      setMapHints([])
      await refreshFiles(next.id)
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  async function handleDestroy() {
    if (!session) return
    setBusy(true)
    setError("")
    try {
      await agentesCodingApi.destroy(session.id)
      setSession(null)
      setInventory("idle")
      setFiles([])
      setActivePath("")
      setOriginal("")
      setDraft("")
      setTerminalOut("")
      setMapHints([])
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  async function openFile(path: string) {
    if (!session) return
    setBusy(true)
    setError("")
    try {
      const content = await agentesCodingApi.readFile(session.id, path)
      if (dirty) discardDraft()
      setComparison(null)
      setCompareOffered(false)
      setNotice("")
      setEditorLocked(false)
      setRevision(null)
      draftOwnerRef.current = null
      setActivePath(path)
      setOriginal(content)
      setDraft(content)
      setPane("editor")
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  async function compareWithProject() {
    if (!projectId || !activePath || !ownsFile || (!reviewRef.current && draftRef.current === original) ||
      busy || saving.current || comparison || editorLocked || isEditorWriting(writeKey)) return
    saving.current = true
    const epoch = ++editorEpochRef.current
    setBusy(true)
    setError("")
    setNotice("")
    try {
      const version = await projectsCodexApi.readEditorFile(projectId, activePath)
      if (!mountedRef.current || editorEpochRef.current !== epoch || isEditorWriting(writeKey)) return
      if (editorReadOnly(version, activePath) || !version.revision) {
        throw new Error(tReview("incomplete"))
      }
      const latest = draftRef.current
      if (version.content === latest || version.content === original) {
        setCompareOffered(false)
        if (version.content !== original) setFileVersion(v => v + 1)
        setOriginal(version.content)
        setRevision(version.revision)
        setNotice(version.content === latest ? tReview("matches") : tReview("current"))
        setPane("editor")
        return
      }
      setCompareOffered(true)
      setComparison({
        path: activePath, project: version.content, revision: version.revision,
        reviewedDraft: latest,
        // A deliberate return to the original behind a write is also an edit.
        plan: latest === original ? null : planEditorMerge(original, latest, version.content),
      })
    } catch (err) {
      if (mountedRef.current && editorEpochRef.current === epoch) fail(err)
    } finally {
      if (mountedRef.current && editorEpochRef.current === epoch) {
        saving.current = false
        setBusy(false)
      }
    }
  }

  function stageComparison(next: string) {
    if (!comparison || comparison.path !== activePath || !projectId || !ownsFile) return
    if (comparison.reviewedDraft !== draftRef.current) {
      setComparison(null)
      setError(tReview("newer"))
      return
    }
    editorEpochRef.current += 1
    setOriginal(comparison.project)
    setRevision(comparison.revision)
    setDraft(next)
    setComparison(null)
    setCompareOffered(false)
    setError("")
    setNotice(next === comparison.project
      ? tReview("opened")
      : tReview("prepared"))
    setPane(next === comparison.project ? "editor" : "diff")
  }

  async function handleSave() {
    const savedDraft = draftRef.current
    if (isEditorWriting(writeKey)) return
    if (!activePath || busy || saving.current || editorLocked || comparison || (projectId && (!revision || !ownsFile))) return
    if (projectId && reviewRef.current) {
      // A retry, including Ctrl/⌘+S, may only read. Writing again always
      // requires a separate action after checking the current revision.
      await compareWithProject()
      return
    }
    if (savedDraft === original) return
    saving.current = true
    const epoch = ++editorEpochRef.current
    const current = () => mountedRef.current && editorEpochRef.current === epoch
    setBusy(true)
    setError("")
    setNotice("")
    let phase: "write" | "verify" | null = null
    try {
      if (projectId) {
        const id = projectId, path = activePath
        // Only this exact draft is sent. Keep the active buffer writable
        // while blocking other saves and file changes through verification.
        const release = beginEditorWrite(writeKey)
        if (!release) return
        try {
          setSavingProject(true)
          phase = "write"
          setCompareOffered(true)
          rememberDraft(savedDraft)
          await projectsCodexApi.saveWorkspaceFile(id, { path, content: savedDraft, expectedRevision: revision })
        } finally {
          release()
        }
        if (!current()) return
        phase = "verify"
        setFileVersion((value) => value + 1)
        const verified = await projectsCodexApi.readEditorFile(id, path)
        if (!current()) return
        if (editorReadOnly(verified, path) || verified.content !== savedDraft) {
          throw new Error(tReview("unconfirmed"))
        }
        phase = null
        if (savedDraft === draftRef.current) removeDraft(draftKey(userId, id, path, chatId))
        setRevision(verified.revision)
        setOriginal(savedDraft)
        setCompareOffered(false)
        setNotice(savedDraft === draftRef.current ? tReview("verified") : tReview("newer"))
        await refreshProjectFiles(id)
      } else {
        if (!session) return
        await agentesCodingApi.writeFile(session.id, activePath, savedDraft)
        if (!current()) return
        setOriginal(savedDraft)
        await refreshFiles(session.id)
      }
    } catch (err) {
      if (current()) {
        if (phase === "write") {
          const { status, body } = (err ?? {}) as { status?: number; body?: { error?: string } }
          const code = body?.error
          const rejected = (status && status >= 400 && status < 500 && status !== 408) ||
            code === "file_busy" || code === "run_in_progress" || code === "protected_path" || code === "binary_file"
          if (code !== "file_conflict" && !rejected) {
            setError(tReview("unconfirmed"))
            return
          }
          setCompareOffered(code === "file_conflict")
          rememberDraft(draftRef.current)
        }
        fail(err)
      }
    } finally {
      if (current()) {
        saving.current = false
        setSavingProject(false)
        setBusy(false)
      }
    }
  }

  async function handleCreateFile() {
    if (busy || saving.current) return
    const path = newPath
    if (!isEditorPath(path)) {
      setError("Indica una ruta relativa válida y sin espacios en los extremos.")
      return
    }
    if (tabs.some(row => row.path === path)) { handleOpenFile(path); return }
    if (dirty && !fixed && !window.confirm("Tienes cambios sin guardar. ¿Descartarlos y crear otro archivo?")) return
    setBusy(true)
    setError("")
    const epoch = editorEpochRef.current
    try {
      if (projectId) {
        const { files: existing } = await projectsCodexApi.listFilePage(projectId)
        if (!mountedRef.current || editorEpochRef.current !== epoch) return
        if (existing.includes(path)) throw new Error("Ese archivo ya existe. Ábrelo para editarlo.")
        if (readDraft(draftKey(userId, projectId, path, chatId))) {
          setError(tRecovery("exists"))
          return
        }
        await projectsCodexApi.saveWorkspaceFile(projectId, { path, content: "", expectedRevision: null })
        if (!mountedRef.current || editorEpochRef.current !== epoch) return
        setCreating(false)
        await refreshProjectFiles(projectId, true)
        if (mountedRef.current && editorEpochRef.current === epoch) await openProjectFile(path)
      } else {
        if (!session) return
        await agentesCodingApi.writeFile(session.id, path, draft && activePath === path ? draft : "")
        await refreshFiles(session.id)
        await openFile(path)
      }
    } catch (err) {
      if (editorEpochRef.current === epoch) fail(err)
    } finally {
      if (editorEpochRef.current === epoch) setBusy(false)
    }
  }

  async function handleRepoMap() {
    if (!session) return
    setBusy(true)
    setError("")
    try {
      const mapped = await agentesCodingApi.repoMap(session.id, { limit: 16 })
      setMapHints(mapped.hints)
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  async function handleExec(command: string) {
    if ((!session && !projectId) || busy) return
    const epoch = editorEpochRef.current
    setBusy(true)
    setError("")
    try {
      const result = projectId
        ? await projectsCodexApi.execInProject(projectId, command)
        : await agentesCodingApi.exec(session!.id, command)
      if (editorEpochRef.current !== epoch) return
      const stdout = result.stdout || ""
      const stderr = result.stderr || ""
      setTerminalOut([`$ ${command}`, stdout, stderr,
        "timedOut" in result && result.timedOut ? "Tiempo de ejecución agotado." : `Código de salida: ${result.exitCode ?? "desconocido"}`,
      ].filter(Boolean).join("\n"))
      if (projectId) await refreshProjectFiles(projectId, true)
    } catch (err) {
      if (editorEpochRef.current === epoch) fail(err)
    } finally {
      if (editorEpochRef.current === epoch) setBusy(false)
    }
  }

  if (!open) {
    return (
      <div className="absolute inset-x-0 bottom-0 z-20 border-t border-border bg-background">
        <button
          type="button"
          className="flex h-9 w-full items-center justify-between px-3 text-xs"
          onClick={() => setOpen(true)}
          data-testid="agentes-coding-ide-expand"
        >
          <span>Editor de código</span>
          <span className="text-muted-foreground">Mostrar</span>
        </button>
      </div>
    )
  }

  const projectChanges = !paused && pane === "changes" ? <CodingChangesPane
    key={pinOwner ?? projectId}
    projectId={projectId}
    sourceControl={project?.sourceControl ?? null}
    fileVersion={fileVersion}
    onOpenFile={handleOpenFile}
  /> : null

  return (
    <section
      className={cn("sira-coding flex min-h-0 flex-col border-l border-border bg-background", embedded ? "h-full" : "absolute inset-x-0 bottom-0 z-20 max-h-[48vh] min-h-[280px] border-t shadow-lg")}
      data-testid="agentes-coding-ide"
      data-embedded={embedded}
      aria-label="Editor de código"
      onKeyDownCapture={event => {
        // React delivers portal events to this capture handler before the
        // local-copy dialog can stop them. Never save the editor behind it.
        if (event.nativeEvent.isComposing || (event.target as HTMLElement).closest("[data-coding-recovery]")) return
        const shortcut = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.shiftKey && event.key.toLowerCase() === "f" &&
          pinOwner && !comparison) {
          event.preventDefault()
          event.stopPropagation()
          if (!event.repeat && !busy && !looking) { setQuickOpen(false); setFind({ scope: pinOwner, initial: "" }) }
        } else if (looking) {
          if (shortcut && event.key.toLowerCase() === "s") event.preventDefault()
          if (shortcut && event.key.toLowerCase() === "p") {
            event.preventDefault()
            event.stopPropagation()
            if (!event.repeat) { setFind(null); setQuickOpen(true) }
          }
        } else if (shortcut && event.key.toLowerCase() === "p" && (session || projectId) && !comparison) {
          event.preventDefault()
          event.stopPropagation()
          if (!event.repeat && !busy && inventory !== "idle") setQuickOpen(true)
        } else if (quickOpen) {
          if (shortcut && event.key.toLowerCase() === "s") event.preventDefault()
        } else if (comparison && event.key === "Escape") {
          // The block review handles Escape and asks before dropping answers.
          if ((event.target as HTMLElement).closest("[data-coding-resolution]")) return
          event.preventDefault()
          event.stopPropagation()
          setComparison(null)
        } else if (shortcut && event.key.toLowerCase() === "s" && reviewingDrafts) {
          event.preventDefault()
          event.stopPropagation()
          if (!event.repeat) setNotice(tPins("saveOne"))
        } else if (shortcut &&
          event.key.toLowerCase() === "s" && (comparison || pane === "editor" || pane === "diff")) {
          event.preventDefault()
          event.stopPropagation()
          if (!event.repeat) void handleSave()
        }
      }}
    >
      {!paused && looking && projectId && !comparison && (
        <CodingProjectSearch key={`search:${looking.scope}`} id={projectId} initial={looking.initial} busy={busy}
          local={unsavedSources(tabs, currentSource)} onOpen={openSearchHit}
          replace={workspace ? { workspace, onStage: stageFiles } : undefined}
          onNames={() => { setFind(null); setQuickOpen(true) }}
          onDismiss={() => {
            setFind(null)
            requestAnimationFrame(() => searchTrigger.current?.focus({ preventScroll: true }))
          }} />
      )}
      {!paused && quickOpen && !comparison && (session || projectId) && (
        <CodingQuickOpen key={JSON.stringify(["open", userId, chatId, projectId, session?.id])}
          files={files} incomplete={inventory !== "ready"} busy={busy} onOpen={handleOpenFile}
          onSearch={pinOwner ? initial => { setQuickOpen(false); setFind({ scope: pinOwner, initial: initial.slice(0, 128) }) } : undefined}
          onDismiss={() => {
            setQuickOpen(false)
            requestAnimationFrame(() => searchTrigger.current?.focus({ preventScroll: true }))
          }} />
      )}
      <header className="code-heading flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <div className="code-heading-text">
          <h2 className="text-sm font-medium">Editor de código</h2>
          <span className="text-xs text-muted-foreground" title={project?.name} data-testid="agentes-coding-session-label">
          {project ? `Proyecto ${project.name}` : session ? `Sesión ${session.id}` : embedded ? "Vincula un proyecto a este chat" : "Sin sesión"}
          </span>
        </div>
        {!embedded && <select
          className="h-8 min-w-0 max-w-40 truncate rounded-md border border-border bg-background px-1 text-xs"
          value={projectId || ""}
          onChange={(event) => {
            const id = event.target.value
            if (id) void openProject(id)
          }}
          disabled={busy}
          aria-label="Proyecto"
          data-testid="agentes-coding-project-select"
        >
          <option value="">Mis proyectos…</option>
          {projects.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name}
            </option>
          ))}
        </select>}
        {(!embedded || !projectId) && <input
          className="h-8 w-28 rounded-md border border-border bg-background px-2 text-xs"
          value={projectName}
          onChange={(event) => setProjectName(event.target.value)}
          placeholder="Nombre app"
          aria-label="Nombre del proyecto"
          disabled={busy || !chatId}
          data-testid="agentes-coding-project-name"
        />}
        {(!embedded || !projectId) && <CodingRepoPicker
          key={JSON.stringify([userId, chatId, projectId])}
          chatId={chatId}
          sourceControl={project?.sourceControl ?? null}
          disabled={busy || !chatId}
          onBound={handleRepoBound}
        />}
        {working ? <ThinkingIndicator size="xs" label="Cargando" /> : null}
        <div className="code-actions ml-auto flex flex-wrap items-center gap-1">
          {!comparison && (session || projectId) && <>
            <button ref={searchTrigger} type="button" className="code-icon-button"
              onClick={() => setQuickOpen(true)} disabled={busy || inventory === "idle"} aria-haspopup="dialog"
              title={pinOwner ? tSearch("button") + " (Ctrl / ⌘ + Shift + F) · Abrir archivo (Ctrl / ⌘ + P)" : "Abrir archivo por nombre (Ctrl o ⌘ + P)"}
              aria-keyshortcuts={pinOwner ? "Control+p Meta+p Control+Shift+f Meta+Shift+f" : "Control+p Meta+p"}
              aria-label="Abrir archivo por nombre"><Search size={18} aria-hidden /></button>
            <button type="button" className="code-icon-button" aria-expanded={explorer} aria-controls={treeId}
              onClick={() => pane === "changes" ? setReviewTree(!explorer) : setExplorer(!explorer)}
              aria-label={explorer ? "Ocultar explorador de archivos" : "Mostrar explorador de archivos"}
              title={explorer ? "Ocultar explorador de archivos" : "Mostrar explorador de archivos"}>
              <PanelLeft size={18} aria-hidden />
            </button>
          </>}
          {(!embedded || !projectId) && <button
            type="button"
            className="h-8 rounded-md border border-border px-2 text-xs"
            onClick={handleEnsureProject}
            disabled={busy || !chatId}
            title={chatId ? "Crear o abrir el proyecto de este chat" : "Abre un chat para vincular un proyecto"}
            data-testid="agentes-coding-new-project"
          >
            Nuevo proyecto
          </button>}
          {!embedded && <button
            type="button"
            className="h-8 rounded-md border border-border px-2 text-xs"
            onClick={handleCreateSession}
            disabled={busy}
            data-testid="agentes-coding-new-session"
          >
            Nueva sesión
          </button>}
          {!reviewingDrafts && <button
            type="button"
            className="code-save h-8 rounded-lg px-3 text-xs font-medium"
            onClick={handleSave}
            title="Guardar (Ctrl o ⌘ + S)"
            aria-keyshortcuts="Control+s Meta+s"
            disabled={busy || waitingForWrite || Boolean(comparison) || editorLocked || (Boolean(projectId) && !revision) || (!session && !projectId) || !activePath || !dirty}
            data-testid="agentes-coding-save"
          >
            Guardar
          </button>}
          {!embedded && <button
            type="button"
            className="h-8 rounded-md border border-border px-2 text-xs"
            onClick={handleDestroy}
            disabled={busy || !session}
          >
            Cerrar sesión
          </button>}
          <button
            type="button"
            className="code-icon-button"
            aria-label="Ocultar"
            title="Ocultar el editor"
            onClick={() => {
              if (pendingCount && !window.confirm(tPins("leave", { n: pendingCount }))) return
              if (pendingCount) {
                discardPending()
                resetEditor()
                setBusy(false)
              }
              if (onClose) onClose()
              else setOpen(false)
            }}
            data-testid="agentes-coding-ide-collapse"
          >
            <X size={20} aria-hidden />
          </button>
        </div>
      </header>

      {!paused && userId && chatId && projectId && pinOwner && workspace && inventory !== "idle" && !comparison &&
        project?.status === "ready" && project.chatId === chatId &&
        (!draftBuffer || draftBuffer.scope === pinOwner) &&
        <CodingDraftRecovery key={`recovery:${pinOwner}`} userId={userId} chatId={chatId} projectId={projectId}
          workspace={workspace} busy={busy || savingProject} />}
      {temporary && <p role="status" className="border-b border-border px-3 py-2 text-xs" data-testid="coding-temporary-drafts">
        {tPins("temporary")}
      </p>}
      {projectCheck && projectId && onProjectReady && <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-xs">
        <span role="status" className="min-w-0 flex-1">{tPins(projectCheck)}</span>
        <button type="button" disabled={projectCheck === "checking" || working}
          className="rounded-md border border-border px-2 py-1 font-medium disabled:opacity-50"
          onClick={() => onProjectReady(true, projectId)}>{tPins("retryCheck")}</button>
      </div>}
      {!comparison && undoable && (pane === "editor" || pane === "diff") && <div className="code-replace-staged" data-testid="replace-staged">
        <span role="status">{tReplace("pending", { files: undoable.files.length })}</span>
        <button type="button" disabled={busy} onClick={() => {
          try { stageFiles(undoable, true) } catch { setError(tReplace("stale")) }
        }}>{tReplace("undo")}</button>
      </div>}
      {!comparison && waitingForWrite ? (
        <p role="status" className="min-w-0 break-words border-b border-border px-3 py-2 text-xs" data-testid="coding-save-pending">
          {tReview("writing")}
        </p>
      ) : !comparison && (error || notice || (!busy && compareOffered && dirty)) ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-xs">
          {error ? <p className="min-w-0 flex-1 text-destructive" role="alert">{error}</p>
            : <p className="min-w-0 flex-1 text-muted-foreground" role="status">
              {notice || tReview("other")}
            </p>}
          {!busy && compareOffered && dirty && projectId && !editorLocked && (
            <button className="code-compare rounded-lg border border-border px-2.5 py-1.5 font-medium hover:bg-muted"
              type="button" disabled={busy} onClick={compareWithProject}>{tReview("compare")}</button>
          )}
        </div>
      ) : null}

      {comparison ? <CodingFileReview key={JSON.stringify([comparison.path, comparison.revision])}
        comparison={comparison} draft={draft} language={language}
        onBack={() => setComparison(null)} onStage={stageComparison} /> : (
      <div ref={columns} className="code-columns grid min-h-0 flex-1" data-explorer={explorer}>
        <aside hidden={!explorer} id={treeId} className="code-files min-h-0 overflow-auto border-r border-border"
          aria-label="Explorador de archivos" data-testid="agentes-coding-file-tree">
          <div className="code-files-head">
            <h3>Archivos</h3>
            {embedded && <button type="button" aria-label="Nuevo archivo" title="Nuevo archivo"
              ref={newFileTrigger} className="code-icon-button" aria-expanded={creating}
              disabled={busy || (!session && !projectId)} onClick={() => {
                if (!creating) setNewPath("")
                setCreating(value => !value)
              }}><FilePlus2 size={16} aria-hidden /></button>}
            <button
              type="button"
              className="code-icon-button"
              aria-label="Actualizar"
              onClick={() => void handleManualRefresh()}
              disabled={busy || (!session && !projectId)}
              title="Recargar el árbol de archivos"
              data-testid="agentes-coding-refresh-files"
            >
              <RotateCw size={16} aria-hidden />
            </button>
          </div>
          {(!embedded || creating) && <div className="code-add-file flex flex-wrap gap-1 px-2 pb-2">
            <input
              ref={pathInput}
              className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-xs"
              value={newPath}
              onChange={(event) => setNewPath(event.target.value)}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.repeat) return
                if (event.key === "Enter") {
                  event.preventDefault()
                  void handleCreateFile()
                } else if (embedded && event.key === "Escape") {
                  event.preventDefault()
                  event.stopPropagation()
                  setCreating(false)
                  newFileTrigger.current?.focus()
                }
              }}
              placeholder="ruta/archivo.ts"
              aria-label="Ruta del archivo"
              disabled={(!session && !projectId) || busy}
            />
            <button
              type="button"
              className="h-8 rounded-md border border-border px-2 text-xs"
              onClick={handleCreateFile}
              disabled={(!session && !projectId) || busy}
            >
              Crear
            </button>
            {!embedded && <button
              type="button"
              className="h-8 rounded-md border border-border px-2 text-xs"
              onClick={handleRepoMap}
              disabled={!session || busy}
              data-testid="agentes-coding-repo-map"
            >
              Mapa
            </button>}
          </div>}
          {mapHints.length > 0 ? (
            <ul className="px-2 pb-2" data-testid="agentes-coding-repo-map-hints">
              {mapHints.filter((hint) => hint.kind === "file").slice(0, 6).map((hint) => (
                <li key={`${hint.kind}:${hint.path}:${hint.name}`}>
                  <button
                    type="button"
                    className="block w-full truncate px-2 py-0.5 text-left text-[11px] text-muted-foreground hover:bg-muted/60"
                    onClick={() => handleOpenFile(hint.path)}
                  >
                    {hint.name}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {inventory === "partial" && <p role="status" className="code-files-notice">Lista parcial. Faltan archivos por mostrar.</p>}
          {(session || projectId) && inventory === "ready" && files.length === 0 ? (
            <p className="px-3 text-xs text-muted-foreground">Sin archivos. Crea uno para empezar.</p>
          ) : null}
          {!session && !projectId ? (
            <p className="px-3 text-xs text-muted-foreground">Crea un proyecto o conecta un repositorio. Después pide los cambios desde este chat.</p>
          ) : null}
          <FileTreeList nodes={tree} activePath={activePath} onOpen={handleOpenFile} disabled={paused} />
        </aside>

        <div className="code-area flex min-h-0 min-w-0 flex-col">
          <div className="code-tabs flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border px-2">
            <PaneTab current={pane} id="editor" onSelect={setPane}>Editor</PaneTab>
            <PaneTab current={pane} id="diff" onSelect={setPane}>Diferencias</PaneTab>
            <PaneTab current={pane} id="changes" disabled={paused} onSelect={next => {
              if (pane !== next) setReviewTree(editorTree && (columns.current?.clientWidth ?? 0) >= 560)
              setPane(next)
            }}>Cambios</PaneTab>
            <PaneTab current={pane} id="terminal" disabled={paused} onSelect={setPane}>Terminal</PaneTab>
            <PaneTab current={pane} id="preview" disabled={paused} onSelect={setPane}>Vista previa</PaneTab>
            {pane === "diff" && projectId && dirty && !compareOffered && !editorLocked && (
              <button type="button" className="h-8 shrink-0 px-2 text-xs text-muted-foreground hover:text-foreground"
                disabled={busy} onClick={compareWithProject}>{tReview("compare")}</button>
            )}
            {pane === "diff" ? (
              <button
                type="button"
                className="ml-auto h-8 px-2 text-xs text-muted-foreground"
                onClick={() => setSideBySide((value) => !value)}
              >
                {sideBySide ? "Unificado" : "Lado a lado"}
              </button>
            ) : null}
          </div>
          {tabs.length > 0 && (pane === "editor" || pane === "diff") && <CodingPins
            tabs={tabs} active={activePath} dirty={dirty} disabled={busy || !!comparison}
            onOpen={handleOpenFile} onRemove={togglePin} onFailed={() => setError(tPins("failed"))} />}
          {activePath && (pane === "editor" || pane === "diff") &&
            <div className="code-breadcrumb" data-testid="coding-path" title={activePath}>
              <CodeFileMark path={activePath} />
              <span dir="ltr">{activePath}</span>
              {dirty && <span aria-label="Cambios sin guardar" role="img" className="code-dirty" />}
              {editorLocked && <small>Solo lectura</small>}
              {onQuote && pane === "editor" && userId && projectId && chatId && ownsFile && !editorLocked && revision &&
                <QuoteButton key={modelPath} scope={{ userId, chatId, projectId }} path={activePath} revision={revision}
                  disabled={busy || !!comparison} dirty={dirty} read={selectionReader} source={draftRef}
                  onQuote={onQuote} onError={setError} />}
              {pinOwner && !editorLocked && revision && <PinCurrent path={activePath}
                disabled={busy || !!comparison} pinned={fixed} onClick={() => togglePin(activePath)} />}
            </div>}
          {!paused && pane === "changes" && projectId && pinOwner && workspace &&
            <CodingDraftImport key={pinOwner} id={projectId} files={files} workspace={workspace}
              busy={busy || !!comparison} onStage={stageFiles} />}
          <div className="min-h-0 flex-1">
            {pane === "editor" ? (
              activePath ? (
                <MonacoCodeArea
                  key={modelPath}
                  value={draft.replace(/^\uFEFF/, "")}
                  language={language}
                  path={modelPath}
                  selectionReader={onQuote ? selectionReader : undefined}
                  reveal={highlight && highlight.scope === pinOwner && highlight.path === activePath ? highlight : undefined}
                  onRevealed={afterReveal}
                  onChange={value => {
                    const next = original.startsWith("\uFEFF") ? "\uFEFF" + value : value
                    setNotice("")
                    setDraft(next)
                    // Navigation can start in this native event before
                    // React commits. Record the exact text, including BOM.
                    rememberDraft(next)
                  }}
                  readOnly={editorLocked || (working && !savingProject)}
                />
              ) : (
                <div className="code-empty">
                  {session || projectId ? <button type="button" disabled={busy || inventory === "idle"} onClick={() => setQuickOpen(true)}>
                    <Search size={17} aria-hidden /> Abrir archivo <kbd>Ctrl / ⌘ P</kbd>
                  </button> : <p>Vincula un proyecto para editar archivos.</p>}
                </div>
              )
            ) : null}
            {pane === "diff" ? (
              activePath ? (
                <CodingMonacoDiff
                  original={original}
                  modified={draft}
                  language={language}
                  path={activePath}
                  sideBySide={sideBySide}
                />
              ) : (
                <p className="p-3 text-xs text-muted-foreground">
                  Abre un archivo para revisar el diff.
                </p>
              )
            ) : null}
            {projectChanges && pinOwner && reviewingDrafts
              ? <CodingDraftChanges key={pinOwner} scope={pinOwner} workspace={workspace}
                  busy={busy || !!comparison} onOpen={handleOpenFile} count={pendingCount}>
                  {projectChanges}
                </CodingDraftChanges>
              : projectChanges}
            {!paused && pane === "terminal" ? (
              <CodingTerminalPane
                sessionId={projectId || session?.id || null}
                busy={busy}
                lastOutput={terminalOut}
                onExec={handleExec}
              />
            ) : null}
            {!paused && pane === "preview" ? (
              <CodingPreviewPane key={projectId || "none"} projectId={projectId} fileVersion={fileVersion} previewRevision={previewRevision} />
            ) : null}
          </div>
        </div>
      </div>
      )}
    </section>
  )
}

const paneIcons = { editor: FileCode2, diff: FileDiff, changes: GitBranch, terminal: Terminal, preview: AppWindow }

function PaneTab({
  id,
  current,
  disabled,
  onSelect,
  children,
}: {
  id: Pane
  current: Pane
  disabled?: boolean
  onSelect: (pane: Pane) => void
  children: string
}) {
  const Icon = paneIcons[id]
  return (
    <button
      type="button"
      aria-label={children}
      title={children}
      disabled={disabled}
      className={cn(
        "h-8 shrink-0 whitespace-nowrap px-2 text-xs",
        current === id ? "border-b-2 border-primary font-medium" : "text-muted-foreground",
      )}
      onClick={() => onSelect(id)}
      aria-pressed={current === id}
      data-testid={`agentes-coding-pane-${id}`}
    >
      <Icon size={18} aria-hidden />
      <span>{children}</span>
    </button>
  )
}

function FileTreeList({
  nodes,
  activePath,
  onOpen,
  disabled,
  depth = 0,
}: {
  nodes: FileTreeNode[]
  activePath: string
  onOpen: (path: string) => void
  disabled: boolean
  depth?: number
}) {
  return (
    <ul className="code-tree">
      {nodes.map((node) => (
        <li key={`${node.kind}:${node.path}`}>
          {node.kind === "dir" ? (
            <details open>
              <summary className="code-row" title={node.path}
                style={{ "--code-depth": Math.min(6, depth) } as React.CSSProperties}>
                <ChevronRight className="code-chevron" size={14} aria-hidden />
                <Folder size={16} aria-hidden />
                <span>{node.name}</span>
              </summary>
              <FileTreeList
                nodes={node.children || []}
                activePath={activePath}
                onOpen={onOpen}
                disabled={disabled}
                depth={depth + 1}
              />
            </details>
          ) : (
            <button
              type="button"
              className="code-row"
              title={node.path}
              disabled={disabled}
              aria-current={activePath === node.path ? "page" : undefined}
              style={{ "--code-depth": Math.min(6, depth) } as React.CSSProperties}
              onClick={() => onOpen(node.path)}
            >
              <CodeFileMark path={node.path} />
              <span>{node.name}</span>
            </button>
          )}
        </li>
      ))}
    </ul>
  )
}

export default CodingIdeShell
