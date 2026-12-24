"use client"

import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { useLocale, useTranslations } from "next-intl"
import { ChartScatter, X } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { DocumentProblem, type Changes } from "@/lib/documents/model"
import { study, type Dictionary, type StudyChoice } from "@/lib/documents/statistical-study"
import { studyWorkbook } from "@/lib/documents/statistical-report"
import { downloadCopy, resultFile } from "@/lib/documents/studio"
import { StudioStatistics } from "./studio-statistics"

type Props = {
  read: (changes: Changes) => Dictionary
  changes: Changes
  name: string
  onClose: () => void
}

export default function StudioSavStudy({ read, changes, name, onClose }: Props) {
  const t = useTranslations("studio")
  const spanish = useLocale().startsWith("es")
  const [choice, setChoice] = useState<StudyChoice>({ first: 0 })
  const reviewed = useMemo(() => {
    try { return { data: read(changes) } }
    catch (error) {
      if (error instanceof DocumentProblem && error.code === "savDay") return { error: "errorSavDay" }
      return { error: error instanceof DocumentProblem && error.code === "limit" ? "errorLimit" : "errorSavValue" }
    }
  }, [read, changes])
  const preview = useMemo(() => {
    if (!reviewed.data) return { error: reviewed.error }
    try {
      const result = study(reviewed.data, choice)
      return { result, error: result.mode === "empty" ? "savStudyEmpty" : undefined }
    } catch (error) {
      if (error instanceof DocumentProblem && error.code === "datePair") return { error: "errorDatePair" }
      return { error: error instanceof DocumentProblem && error.code === "studySize" ? "savStudySize" : "savStudyFailed" }
    }
  }, [reviewed, choice])

  // A late workbook must not download after the editor changes documents.
  const pending = useRef<typeof preview | null>(null)
  const [receipt, setReceipt] = useState<{ preview: typeof preview; state: "busy" | "done" | "failed" }>()
  useLayoutEffect(() => () => { pending.current = null }, [preview])
  const state = receipt?.preview === preview ? receipt.state : undefined
  const busy = state === "busy"
  const error = preview.error || (state === "failed" ? "savStudyFailed" : undefined)
  function dismiss() { if (!pending.current) onClose() }
  async function download() {
    if (!reviewed.data || !preview.result?.valid || pending.current) return
    pending.current = preview
    setReceipt({ preview, state: "busy" })
    try {
      const blob = await studyWorkbook(reviewed.data, preview.result, spanish)
      if (pending.current !== preview) return
      const variables = preview.result.columns.map(index => reviewed.data.variables[index].name)
      const base = Array.from(name.replace(/\.sav$/i, "")).slice(0, 80).join("")
      downloadCopy(resultFile(blob, [base, ...variables].join("-"), "xlsx", false))
      setReceipt({ preview, state: "done" })
    } catch {
      if (pending.current === preview) setReceipt({ preview, state: "failed" })
    } finally {
      if (pending.current === preview) pending.current = null
    }
  }
  return <Dialog open onOpenChange={open => { if (!open) dismiss() }}>
    <DialogContent className="studio-shell studio-transfer" showCloseButton={false} data-testid="sav-study"
      onKeyDown={event => {
        event.stopPropagation()
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") event.preventDefault()
      }}
      onPaste={event => event.stopPropagation()} onDragEnter={event => event.stopPropagation()}
      onDrop={event => { event.preventDefault(); event.stopPropagation() }}
      onDragOver={event => { event.preventDefault(); event.stopPropagation() }}>
      <div className="studio-head">
        <DialogTitle><ChartScatter aria-hidden />{t("savStudyTitle")}</DialogTitle>
        <button type="button" aria-label={t("savStudyClose")} className="studio-close" disabled={busy} onClick={dismiss}><X aria-hidden /></button>
      </div>
      <div className="transfer-window">
        <fieldset className="transfer-body" disabled={busy} aria-busy={busy}>
          <DialogDescription className="studio-caption">{t("savStudyScope")}</DialogDescription>
          {reviewed.data && <StudioStatistics data={reviewed.data} result={preview.result} choice={choice}
            fixedDictionary grouped={false} totals={false} update={next => { if (next) setChoice(next) }}
            download={() => void download()} />}
        </fieldset>
      </div>
      {error && <div role="alert" className="studio-error">{t(error)}</div>}
      <div className="studio-bottom">
        <div className="studio-status" role="status">{state === "done" ? t("downloaded") : ""}</div>
        <button type="button" disabled={busy} onClick={dismiss}>{t("rangeBack")}</button>
      </div>
    </DialogContent>
  </Dialog>
}
