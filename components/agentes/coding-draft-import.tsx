"use client"

import { useLayoutEffect, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { ArrowLeft, ChevronRight, FileDiff, FileUp, LockKeyhole, X } from "lucide-react"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { authSessionSignal } from "@/lib/authenticated-fetch"
import { projectsCodexApi } from "@/lib/codex/api/projects"
import { parseDraftDownload, prepareDraftImport, type DraftInput, type ImportedDrafts } from "@/lib/agentes-coding/draft-import"
import type { ReplaceProps } from "./coding-replace"
import { PatchLines } from "./coding-draft-changes"
import "./coding-draft-import.css"

type Props = ReplaceProps & {
  id: string
  files: readonly { path: string }[]
  busy: boolean
}

const issues = new Set(["invalid", "stale", "protected", "limit", "capacity", "recover", "missing", "unsupported"])
function reason(cause: unknown) {
  return cause instanceof Error && issues.has(cause.message) ? cause.message : "unavailable"
}

function ImportPanel(props: Props & { close: () => void }) {
  const t = useTranslations("draftImport")
  const [entries, setEntries] = useState<readonly DraftInput[]>([])
  const [skipped, setSkipped] = useState<readonly string[]>([])
  const [preview, setPreview] = useState<ImportedDrafts | null>(null)
  const [error, setError] = useState("")
  const [pending, setPending] = useState<"reading" | "checking" | "staging" | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const active = useRef<AbortController | null>(null)
  const latest = useRef(props)
  const owner = useRef(authSessionSignal())
  const chosen = entries.filter(entry => !skipped.includes(entry.path))
  const disabled = Boolean(pending || props.busy || !chosen.length)

  useLayoutEffect(() => { latest.current = props })
  useLayoutEffect(() => {
    const session = owner.current
    const close = () => latest.current.close()
    if (session.aborted) close()
    else session.addEventListener("abort", close, { once: true })
    return () => {
      session.removeEventListener("abort", close)
      active.current?.abort()
      active.current = null
    }
  }, [])
  useLayoutEffect(() => {
    if (entries.length || preview) title.current?.focus({ preventScroll: true })
  }, [entries, preview])

  function stop() {
    active.current?.abort()
    active.current = null
    setPending(null)
  }

  async function choose(file: File) {
    stop()
    setEntries([])
    setSkipped([])
    setPreview(null)
    setError("")
    setPending("reading")
    const task = new AbortController()
    active.current = task
    try {
      const parsed = await parseDraftDownload(file)
      if (!task.signal.aborted && !owner.current.aborted) setEntries(parsed)
    } catch (cause) {
      if (!task.signal.aborted) setError(reason(cause))
    } finally {
      if (active.current === task) stop()
    }
  }

  async function verify() {
    if (active.current || disabled || owner.current.aborted) return
    const task = new AbortController()
    active.current = task
    const signal = AbortSignal.any([task.signal, owner.current])
    setError("")
    setPending(preview ? "staging" : "checking")
    try {
      const files = new Set(props.files.map(file => file.path))
      const fresh = await prepareDraftImport(chosen, files, props.workspace,
        (path, signal) => projectsCodexApi.readEditorFile(props.id, path, signal), signal)
      signal.throwIfAborted()
      const current = latest.current
      if (current.busy || current.id !== props.id || current.workspace.scope !== fresh.batch.scope ||
          fresh.batch.files.some(file => !current.files.some(entry => entry.path === file.path))) throw Error("stale")
      if (!preview) { setPreview(fresh); return }
      // Never substitute a newer result for the text the user reviewed.
      if (preview.batch.scope !== fresh.batch.scope || preview.batch.files.length !== fresh.batch.files.length ||
          preview.batch.files.some((approved, i) => {
            const file = fresh.batch.files[i]
            return file.path !== approved.path || file.revision !== approved.revision ||
              file.original !== approved.original || file.after !== approved.after
          })) throw Error("stale")
      current.onStage(preview.batch)
      current.close()
    } catch (cause) {
      if (signal.aborted) return
      setPreview(null)
      setError(reason(cause))
    } finally {
      if (active.current === task) stop()
    }
  }

  return <DialogContent showCloseButton={false} className="code-quick-open draft-import" data-testid="draft-import"
    onKeyDown={event => {
      event.stopPropagation()
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") event.preventDefault()
    }}
    onDrop={event => { event.stopPropagation(); event.preventDefault() }}
    onDragOver={event => event.preventDefault()}>
    <div className="draft-import-heading">
      {preview ? <button type="button" aria-label={t("back")} disabled={!!pending} onClick={() => setPreview(null)}>
        <ArrowLeft aria-hidden />
      </button> : <FileDiff aria-hidden />}
      <DialogTitle ref={title} tabIndex={-1}>{t(preview ? "review" : "open")}</DialogTitle>
      <DialogClose asChild><button type="button" aria-label={t("close")}><X aria-hidden /></button></DialogClose>
    </div>
    <div className="draft-import-scroll" key={preview ? "review" : "select"}>
      <DialogDescription>{t(preview ? "reviewHint" : entries.length ? "selectedHint" : "hint")}</DialogDescription>
      {!preview && <>
        <input type="file" hidden accept=".patch" data-testid="draft-import-file" ref={picker}
          onChange={event => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ""
            if (file) void choose(file)
          }} />
        <button type="button" className="draft-import-file" disabled={!!pending} onClick={() => picker.current?.click()}>
          <FileUp aria-hidden />{t(entries.length ? "replace" : "choose")}
        </button>
        {entries.map(({ path, revision }) => <label key={path} className="draft-import-path">
          <input type="checkbox" aria-label={t("include", { path })} disabled={!!pending}
            checked={!skipped.includes(path)} onChange={event => {
              setSkipped(event.currentTarget.checked ? skipped.filter(name => name !== path) : [...skipped, path])
              setError("")
            }} />
          <bdi dir="ltr">{path}</bdi><code dir="ltr" title={revision}>{revision.slice(0, 12)}</code>
        </label>)}
      </>}
      {preview?.patches.map((item, index) => <details open={!index} key={item.path} className="draft-import-preview">
        <summary><bdi dir="ltr">{item.path}</bdi> <span>+{item.added}</span> <span>−{item.removed}</span></summary>
        <PatchLines file={item} full />
      </details>)}
    </div>
    {error && <p className="draft-import-error" role="alert">{t(error)}</p>}
    <div className="draft-import-footer">
      <span role="status">{pending ? t(pending) : entries.length ? t("count", { count: chosen.length }) : t("local")}</span>
      {pending ? <button type="button" onClick={stop}>{t("cancel")}</button> : entries.length > 0 &&
        <button type="button" className="draft-import-primary" data-testid="draft-import-confirm" disabled={disabled} onClick={verify}>
          {t(preview ? "stage" : "verify")}<ChevronRight aria-hidden />
        </button>}
    </div>
  </DialogContent>
}

export function CodingDraftImport(props: Props) {
  const [open, setOpen] = useState(false)
  const t = useTranslations("draftImport")
  return <div className="draft-import-launch">
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><button type="button" data-testid="draft-import-open" disabled={props.busy}>
        <FileUp aria-hidden />{t("open")}
      </button></DialogTrigger>
      {open && <ImportPanel {...props} close={() => setOpen(false)} />}
    </Dialog>
    <span><LockKeyhole aria-hidden />{t("private")}</span>
  </div>
}
