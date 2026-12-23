"use client"

import * as React from "react"
import { useLocale, useTranslations } from "next-intl"
import { CheckCircle2, Download, Eye, History, Loader2, RotateCcw } from "lucide-react"
import { toast } from "sonner"

import apiClient, { type FileRestoreRequest, type FileVersionHistory, type FileVersionRecord } from "@/lib/api"
import type { DocumentPreviewTarget } from "@/components/document-preview"
import { authSessionSignal } from "@/lib/authenticated-fetch"
import { canRestoreVersion, confirmedReceipt, confirmedVersion, fileHistoryMatches, historyPreview, isBinaryVersion } from "@/lib/documents/binary-history"
import { versionProblem } from "@/lib/documents/version-error"
import { safeUUID } from "@/lib/safe-uuid"
import { downloadUrlAsFile } from "@/lib/utils"
import { notifyDownloadFailure, VersionNotice } from "./version-notice"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"

const actionClass = "size-11 max-sm:h-12 max-sm:flex-1 max-sm:flex-col max-sm:gap-1 max-sm:px-0 max-sm:text-xs"

type Props = {
  onPreview?: (target: DocumentPreviewTarget) => void
  fileId: string
  chatId?: string | null
  artifactId?: string
  opener?: HTMLButtonElement | null
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function FileVersionHistoryDialog(props: Props) {
  if (!props.open) return null
  return <HistoryView key={JSON.stringify([props.chatId, props.fileId, props.artifactId])} {...props} />
}

function HistoryView({ fileId, artifactId, opener, onOpenChange, onPreview }: Props) {
  const t = useTranslations("studio")
  const locale = useLocale()
  const [history, setHistory] = React.useState<FileVersionHistory>()
  const [loading, setLoading] = React.useState(true)
  const [restoringId, setRestoringId] = React.useState<string>()
  const [uncertain, setUncertain] = React.useState<{ source: FileVersionRecord; request: FileRestoreRequest }>()
  const visit = React.useRef<object | null>(null)
  const busy = React.useRef(false)

  const load = React.useCallback(async (token: object, requestId?: string) => {
    if (token !== visit.current) return
    setLoading(true)
    try {
      const list = await apiClient.getFileVersions(fileId, requestId)
      if (token !== visit.current) return
      if (!fileHistoryMatches(list, fileId)) {
        setHistory(undefined)
        return
      }
      setHistory(list)
      return list
    } catch {
      // Keep a failed refresh distinct from an empty history.
      if (token === visit.current) setHistory(undefined)
    } finally {
      if (token === visit.current) setLoading(false)
    }
  }, [fileId])

  React.useLayoutEffect(() => {
    const token = {}
    const session = authSessionSignal()
    const retire = () => {
      visit.current = null
      setHistory(undefined)
      setRestoringId(undefined)
      setUncertain(undefined)
      setLoading(false)
    }
    visit.current = token
    session.addEventListener("abort", retire, { once: true })
    if (session.aborted) retire()
    else void load(token)
    return () => {
      visit.current = null
      session.removeEventListener("abort", retire)
    }
  }, [load])

  const restore = async (source: FileVersionRecord) => {
    const token = visit.current
    const expectedVersion = history?.latestVersion
    if (!token || !expectedVersion || busy.current || loading || uncertain || !canRestoreVersion(source)) return
    busy.current = true
    setRestoringId(source.id)
    const request = { requestId: safeUUID(), expectedVersion }
    try {
      let confirmed: FileVersionRecord | undefined
      try {
        const result = await apiClient.restoreFileVersion(fileId, source.id, request)
        if (visit.current !== token) return
        confirmed = confirmedVersion(source, request, result)
      } catch (error) {
        if (visit.current !== token) return
        const { status, errorData } = (error ?? {}) as { status?: number; errorData?: unknown }
        const problem = versionProblem(status ?? 0, errorData || error)
        if (problem || (status && status >= 400 && status < 500 && status !== 408)) {
          toast.error(problem ? <VersionNotice problem={problem} /> : t(status === 409 ? "versionsChanged" : "versionsFailed"))
          if (status === 409 || status === 404) await load(token)
          return
        }
      }

      // One POST. A lost or malformed acknowledgement requires the exact
      // server receipt. A matching filename or a new ordinal alone is insufficient.
      if (!confirmed) {
        const list = await load(token, request.requestId)
        if (visit.current !== token) return
        if (list) confirmed = confirmedReceipt(source, request, list)
        if (!confirmed) {
          setUncertain({ source, request })
          toast.error(t("versionsUnknown"))
          return
        }
      } else {
        await load(token)
      }
      if (visit.current === token) toast.success(t("versionsRestored", { from: source.version, to: confirmed.version }))
    } finally {
      busy.current = false
      if (visit.current === token) setRestoringId(undefined)
    }
  }

  const refresh = async () => {
    const token = visit.current
    if (!token || busy.current || loading) return
    busy.current = true
    try {
      const list = await load(token, uncertain?.request.requestId)
      if (token !== visit.current || !list || !uncertain) return
      const confirmed = confirmedReceipt(uncertain.source, uncertain.request, list)
      if (confirmed) {
        setUncertain(undefined)
        toast.success(t("versionsRestored", { from: uncertain.source.version, to: confirmed.version }))
      }
    } finally {
      busy.current = false
    }
  }
  const download = async (version: FileVersionRecord) => {
    const token = visit.current
    if (!token || !isBinaryVersion(version) || !version.downloadUrl) return
    try {
      await downloadUrlAsFile(version.downloadUrl, version.filename)
    } catch (error) {
      if (token === visit.current) notifyDownloadFailure(error, t("versionsDownloadFailed"))
    }
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent onCloseAutoFocus={event => {
        if (opener?.isConnected && opener.dataset.historyFile === fileId && !document.querySelector('[role="dialog"][data-state="open"]')) {
          event.preventDefault()
          opener.focus({ preventScroll: true })
        }
      }} className="flex max-h-[88dvh] w-[calc(100vw-1.5rem)] max-w-xl flex-col gap-4 p-4 sm:p-6">
        <DialogHeader className="pr-5 text-left">
          <DialogTitle className="flex items-center gap-2">
            <History className="h-5 w-5 shrink-0" aria-hidden />{t("versionsTitle")}
          </DialogTitle>
          <DialogDescription>{t("versionsNote")}{onPreview && history?.versions.some(historyPreview)
            ? " " + t("versionsPreviewNote") : ""}</DialogDescription>
        </DialogHeader>
        <div role="status" aria-live="polite" className="empty:hidden text-sm text-muted-foreground">
          {(loading || restoringId) && <span className="flex items-center gap-2">
            <Loader2 className="size-4 animate-spin" aria-hidden />{t(restoringId ? "versionsChecking" : "versionsLoading")}
          </span>}
          {!loading && !restoringId && (uncertain || !history) && <div className="space-y-2">
            <p>{t(uncertain ? "versionsUnknown" : "versionsReadError")}</p>
            <Button variant="outline" size="sm" onClick={refresh}>{t("versionsRetry")}</Button>
          </div>}
        </div>
        {history && (history.versions.length === 0
          ? <p className="py-6 text-center text-sm text-muted-foreground">{t("versionsEmpty")}</p>
          : <ol className="min-h-0 divide-y divide-border/70 overflow-y-auto overscroll-contain rounded-xl border border-border/70">
            {history.versions.map(version => {
              const n = version.version
              const binary = isBinaryVersion(version)
              const downloadLabel = t("versionsDownload", { n })
              const restoreLabel = t("versionsRestore", { n })
              const target = onPreview && historyPreview(version)
              const previewLabel = t("versionsOpen", { n })
              const here = binary && artifactId && version.downloadUrl === "/api/agent/artifact/" + artifactId
              return (
                <li key={version.id} className="gap-2 p-3 sm:flex sm:items-start sm:gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <span className="font-mono font-semibold text-foreground">v{n}</span>
                      {n === history.latestVersion && <span className="rounded-md bg-muted px-1.5 py-1 text-foreground">{t("versionsLatest")}</span>}
                      {here && <span>{t("versionsThis")}</span>}
                      {binary && <CheckCircle2 className="size-3.5 text-emerald-600 dark:text-emerald-400" aria-label={t("versionsVerified")} />}
                    </div>
                    <p className="truncate text-sm font-medium" title={version.filename}>{version.filename}</p>
                    {version.summary && <p className="line-clamp-2 break-words text-xs text-muted-foreground">{version.summary}</p>}
                    <p className="text-xs text-muted-foreground">
                      {!binary && <span title={t("versionsNoBinary")}>{t(version.downloadUrl ? "versionsInvalid" : "versionsManual")} · </span>}
                      <time dateTime={version.createdAt}>{new Date(version.createdAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}</time>
                    </p>
                  </div>
                  {binary && <div className="flex shrink-0 justify-end gap-0.5 max-sm:mt-2 max-sm:border-t max-sm:border-border/60 max-sm:pt-1">
                    {target && onPreview && <Button size="icon" variant="ghost" className={actionClass}
                      onClick={() => {
                        if (!visit.current || busy.current) return
                        onOpenChange(false)
                        onPreview(target)
                      }}
                      disabled={!!restoringId || loading} aria-label={previewLabel} title={previewLabel}>
                      <Eye aria-hidden /><span className="sm:sr-only">{t("versionsOpenShort")}</span>
                    </Button>}
                    <Button size="icon" variant="ghost" className={actionClass} onClick={() => void download(version)}
                      aria-label={downloadLabel} title={downloadLabel}>
                      <Download aria-hidden /><span className="sm:sr-only">{t("versionsSaveShort")}</span>
                    </Button>
                    <Button size="icon" variant="ghost" className={actionClass} onClick={() => void restore(version)}
                      disabled={!!restoringId || loading || !history.latestVersion || !!uncertain || !canRestoreVersion(version)}
                      aria-label={restoreLabel} title={restoreLabel}>
                      {restoringId === version.id ? <Loader2 className="animate-spin" aria-hidden /> : <RotateCcw aria-hidden />}
                      <span className="sm:sr-only">{t("versionsRestoreShort")}</span>
                    </Button>
                  </div>}
                </li>
              )
            })}
          </ol>)}
      </DialogContent>
    </Dialog>
  )
}
