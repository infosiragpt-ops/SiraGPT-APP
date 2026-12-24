"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { Check, ChevronLeft, ChevronRight, CloudUpload, Download, History, RefreshCw, X } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { PensandoBars } from "@/components/pensando-bars"
import { authSessionSignal } from "@/lib/authenticated-fetch"
import type { Review } from "@/lib/documents/history"
import { DocumentProblem, MAX_CHARS, mime, type EditableCopy } from "@/lib/documents/model"
import { downloadCopy, openDocument, resultFile } from "@/lib/documents/studio"
import { decodeText } from "@/lib/documents/structured-text"
import { VersionProblem, type TextChange, type TextHistory, type TextVersion, type VersionIndex } from "@/lib/documents/text-versions"
import "./studio-text-versions.css"

export type TextSession = {
  api: TextHistory
  pending?: { change: TextChange; review: Review }
  stored?: { row: TextVersion; review: Review }
}

type Props = {
  doc: EditableCopy
  name: string
  review: Review
  modified: boolean
  session: TextSession
  onChange: (session: TextSession) => void
  onOpen: (row: TextVersion, file: File, copy: EditableCopy) => void
  onClose: () => void
}
type Phase = "reading" | "writing" | "checking"
type Issue = "unavailable" | "invalid" | "rejected" | "conflict" | "unknown" | "expired" | "size"
type Preview = { row: TextVersion; content: string; file: File; copy?: EditableCopy }

export function StudioTextVersions({ doc, name, review, modified, session, onChange, onOpen, onClose }: Props) {
  const t = useTranslations("textVersions")
  const locale = useLocale()
  const { api, pending, stored } = session
  const verified = stored?.review === review && stored.row
  const [index, setIndex] = useState<VersionIndex>()
  const [preview, setPreview] = useState<Preview>()
  const [phase, setPhase] = useState<Phase>()
  const [issue, setIssue] = useState<Issue>()
  const [attempt, setAttempt] = useState(0)
  const job = useRef<AbortController | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const selected = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    const signal = authSessionSignal()
    const leave = () => {
      job.current?.abort()
      job.current = null
      setIssue("expired")
      setPhase(undefined)
      setPreview(undefined)
      setIndex(undefined)
    }
    if (!api.current()) { leave(); return }
    signal.addEventListener("abort", leave, { once: true })
    return () => {
      signal.removeEventListener("abort", leave)
      job.current?.abort()
      job.current = null
    }
  }, [api])

  const run = useCallback(async (state: Phase, work: (signal: AbortSignal) => Promise<void>, fail: (cause: unknown) => void) => {
    if (job.current || !api.current()) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 25_000)
    job.current = controller
    setPhase(state)
    setIssue(undefined)
    try {
      await work(controller.signal)
    } catch (cause) {
      if (job.current === controller) fail(cause)
    } finally {
      window.clearTimeout(timer)
      if (job.current === controller) {
        setPhase(undefined)
        job.current = null
      }
    }
  }, [api])

  useEffect(() => {
    let alive = true
    void Promise.resolve().then(() => {
      if (alive) void run("reading", async signal => {
        const result = await api.list(signal)
        signal.throwIfAborted()
        setIndex(result)
      }, () => setIssue("unavailable"))
    })
    return () => { alive = false }
  }, [api, attempt, run])
  useEffect(() => {
    if (preview) selected.current?.focus()
  }, [preview])
  useEffect(() => {
    if (issue || verified) list.current?.scrollTo(0, 0)
  }, [issue, verified])

  function save() {
    if (!index || !modified || pending || verified || issue || preview) return
    const expectedVersion = index.latestVersion
    let sent = false
    void run("writing", async signal => {
      const content = decodeText(await (await doc.save(review.value, review.design)).arrayBuffer())
      signal.throwIfAborted()
      if (!content.trim() || !api.current()) throw new VersionProblem("invalid")
      const change = { content, expectedVersion, requestId: crypto.randomUUID() }
      // Persist the intent on the editor before dispatch. Closing this
      // dialog must not enable another POST after a lost acknowledgement.
      onChange({ ...session, pending: { change, review } })
      sent = true
      const row = await api.save(change, signal)
      signal.throwIfAborted()
      onChange({ api, stored: { row, review } })
      setIndex({ latestVersion: row.version, versions: [row, ...index.versions.slice(0, 29)],
        truncated: index.truncated || index.versions.length >= 30 })
    }, cause => {
      if (!sent) return setIssue("invalid")
      if (cause instanceof VersionProblem && cause.code !== "unknown") {
        onChange(session)
        setIndex(undefined)
        setIssue(cause.code)
      } else setIssue("unknown")
    })
  }

  function check() {
    if (!pending) return
    void run("checking", async signal => {
      const { receipt, index } = await api.check(pending.change, signal)
      signal.throwIfAborted()
      setIndex(index)
      onChange({ api, stored: { row: receipt, review: pending.review } })
    }, () => setIssue("unknown"))
  }

  function inspect(row: TextVersion) {
    void run("reading", async signal => {
      const content = await api.read(row, signal)
      const stem = name.slice(0, name.lastIndexOf("."))
      const file = resultFile(new Blob([content], { type: mime(doc.format) }), stem + "-v" + row.version, doc.format, false)
      const copy = content.length <= MAX_CHARS ? await openDocument(file) : undefined
      signal.throwIfAborted()
      if (api.current()) setPreview({ row, content, file, copy })
    }, cause => setIssue(cause instanceof DocumentProblem ? "invalid" : "unavailable"))
  }

  function returnToList() {
    const version = preview?.row.version
    setPreview(undefined)
    requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>('[data-version="' + version + '"]')?.focus())
  }
  const blocked = !!phase || issue === "expired"
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" })
  const message = issue ?? (pending && !phase ? "pending" : undefined)
  const previewLimit = 8000

  return <Dialog open onOpenChange={value => { if (!value) onClose() }}>
    <DialogContent className="studio-shell studio-text-versions" showCloseButton={false} data-testid="text-versions"
      onKeyDown={event => {
        event.stopPropagation()
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") event.preventDefault()
      }}
      onEscapeKeyDown={event => {
        if (preview) { event.preventDefault(); returnToList() }
      }}
      onDragOver={event => { event.stopPropagation(); event.preventDefault() }}
      onDrop={event => { event.stopPropagation(); event.preventDefault() }}
      onPaste={event => event.stopPropagation()}>
      <div className="studio-head">
        <DialogTitle><History />{t("title")}</DialogTitle>
        <button type="button" onClick={onClose} aria-label={t("close")}><X /></button>
      </div>
      <div className="text-versions-body" ref={list}>
        <strong dir="auto" className="text-versions-name">{name}</strong>
        <DialogDescription>{t("intro")}</DialogDescription>
        {phase && <p role="status"><PensandoBars size={16} />{t(phase)}</p>}
        {!phase && message && <p role="alert" data-testid="text-version-problem">{t(message)}</p>}
        {!phase && !message && !preview && stored &&
          <p role="status" data-testid="text-version-confirmed"><Check />{t(verified ? "saved" : "earlier", { n: stored.row.version })}</p>}
        {preview ? <>
          <button type="button" onClick={returnToList}><ChevronLeft />{t("back")}</button>
          <h3 ref={selected} tabIndex={-1}>{t("version", { n: preview.row.version })}</h3>
          <pre dir="auto" tabIndex={0} data-testid="text-version-preview">{preview.content.slice(0, previewLimit)}</pre>
          {preview.content.length > previewLimit && <p>{t("partial", { count: previewLimit })}</p>}
          {!preview.copy && <p>{t("large")}</p>}
        </> : index && <>
          <div className="text-versions-head">
            <h3>{t("list")}</h3>
            <button type="button" disabled={blocked} onClick={() => setAttempt(n => n + 1)}>
              <RefreshCw />{t("update")}
            </button>
          </div>
          {index.versions.length ? <ol>
            {index.versions.map(row => <li key={row.id}>
              <button type="button" data-version={row.version} disabled={blocked} onClick={() => inspect(row)}>
                <span>{t("version", { n: row.version })}</span>
                <time dateTime={row.createdAt}>{dates.format(new Date(row.createdAt))}</time><ChevronRight />
              </button>
            </li>)}
          </ol> : <p className="text-versions-empty">{t("empty")}</p>}
          {index.truncated && <p>{t("recent")}</p>}
          {!pending && !phase && !issue && !verified && <p className="text-versions-help">
            {modified ? t("next", { n: index.latestVersion + 1 }) : t("edit")}
          </p>}
        </>}
      </div>
      <div className="studio-bottom">
        {preview && <button type="button" onClick={() => {
          if (api.current()) downloadCopy(preview.file)
        }} disabled={blocked}><Download />{t("download")}</button>}
        {preview ? preview.copy && <button type="button" className="studio-primary" data-testid="text-version-open"
          disabled={blocked || !!pending} onClick={() => {
            if (preview.copy && api.current()) onOpen(preview.row, preview.file, preview.copy)
          }}>{t("open")}</button> :
          pending ? <button type="button" className="studio-primary" data-testid="text-version-check"
            disabled={blocked} onClick={check}><RefreshCw />{t("check")}</button> :
          !index && issue ? <button type="button" disabled={blocked} onClick={() => setAttempt(n => n + 1)}>
            <RefreshCw />{t("update")}
          </button> :
          verified ? <button type="button" className="studio-primary" onClick={onClose}>{t("done")}</button> :
          <button type="button" className="studio-primary" data-testid="text-version-save" onClick={save}
            disabled={blocked || !index || !modified || !!issue}><CloudUpload />{t("save")}</button>}
      </div>
    </DialogContent>
  </Dialog>
}
