"use client"

import { useEffect, useRef, useState } from "react"
import { ArrowLeft, ChevronLeft, ChevronRight, Download, FileArchive, Mails, Table2, X } from "lucide-react"
import { useTranslations } from "next-intl"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { PensandoBars } from "@/components/pensando-bars"
import { downloadCopy } from "@/lib/documents/studio"
import {
  prepareWordMerge, wordMergeProblem, WORD_MERGE_LIMITS as limits,
  type WordMergeBatch, type WordMergeLine, WordMergeProblem, type WordMergeTemplate,
} from "@/lib/documents/word-merge"
import "./studio-word-merge.css"

type Props = {
  materialize: () => Promise<ArrayBuffer>
  changed: boolean
  onClose: () => void
}
type Preview = { batch: WordMergeBatch; row: number; lines: WordMergeLine[] }

export function StudioWordMerge({ materialize, changed, onClose }: Props) {
  const t = useTranslations("wordMerge")
  const [snapshot] = useState(() => materialize)
  const [template, setTemplate] = useState<WordMergeTemplate>()
  const [reading, setReading] = useState(true)
  const [table, setTable] = useState("")
  const [preview, setPreview] = useState<Preview>()
  const [archive, setArchive] = useState<Blob>()
  const [progress, setProgress] = useState<number>()
  const [problem, setProblem] = useState<WordMergeProblem>()
  const [cancelled, setCancelled] = useState(false)
  const job = useRef<AbortController | null>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const select = useRef<HTMLSelectElement>(null)
  const alert = useRef<HTMLParagraphElement>(null)
  const busy = progress !== undefined
  const batch = preview?.batch

  useEffect(() => {
    let live = true
    void Promise.resolve().then(async () => {
      if (!live) return
      try {
        const input = await snapshot()
        if (!live) return
        const result = await prepareWordMerge(input)
        if (live) setTemplate(result)
      } catch (e) {
        if (live) setProblem(wordMergeProblem(e))
      } finally {
        if (live) setReading(false)
      }
    })
    return () => { live = false; job.current?.abort() }
  }, [snapshot])

  useEffect(() => { if (batch) select.current?.focus() }, [batch])
  useEffect(() => { if (problem) alert.current?.focus() }, [problem])

  function close() {
    job.current?.abort()
    onClose()
  }
  function change(value: string) {
    if (job.current) return
    setPreview(undefined)
    setArchive(undefined)
    setCancelled(false)
    const tooLong = value.length > limits.text
    setTable(tooLong ? "" : value)
    setProblem(tooLong ? new WordMergeProblem("limit") : undefined)
  }
  function show(row: number) {
    if (!template || job.current) return
    try {
      const current = batch ?? template.bind(table)
      setPreview({ batch: current, row, lines: current.preview(row) })
      setProblem(undefined)
    } catch (e) {
      setPreview(undefined)
      setArchive(undefined)
      setProblem(wordMergeProblem(e))
    }
  }
  async function generate() {
    if (!batch || job.current || archive) return
    const controller = new AbortController()
    job.current = controller
    setProgress(0)
    setProblem(undefined)
    setCancelled(false)
    try {
      const result = await batch.generate(controller.signal, n => {
        if (!controller.signal.aborted) setProgress(n)
      })
      if (!controller.signal.aborted) setArchive(result)
    } catch (e) {
      if (!controller.signal.aborted) setProblem(wordMergeProblem(e))
    } finally {
      if (!controller.signal.aborted) setProgress(undefined)
      if (job.current === controller) job.current = null
    }
  }
  function cancel() {
    job.current?.abort()
    job.current = null
    setCancelled(true)
    setProgress(undefined)
  }
  function download() {
    if (!archive || job.current) return
    try { downloadCopy(new File([archive], "DOCX.zip", { type: "application/zip" })) }
    catch (e) { setProblem(wordMergeProblem(e)) }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) close() }}>
      <DialogContent className="studio-shell studio-word-merge" showCloseButton={false} data-testid="studio-word-merge"
        onKeyDown={event => {
          event.stopPropagation()
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") event.preventDefault()
        }}
        onDragEnter={event => event.stopPropagation()}
        onDragOver={event => { event.stopPropagation(); event.preventDefault() }}
        onDrop={event => { event.stopPropagation(); event.preventDefault() }}
        onPaste={event => event.stopPropagation()}>
        <div className="studio-head">
          <DialogTitle><Mails />{t("title")}</DialogTitle>
          <button type="button" aria-label={t("close")} onClick={close}><X /></button>
        </div>
        <div className="word-merge-scroll">
          <DialogDescription>{t(changed ? "edited" : "intro")}</DialogDescription>
          {reading && <p role="status"><PensandoBars size={16} /> {t("reading")}</p>}
          {template && !preview && <>
            <div className="word-merge-fields">
              <strong>{t("fields", { fields: template.fields.length, count: template.occurrences })}</strong>
              <ul>{template.fields.map(name => <li key={name}><code dir="auto">{"{{" + name + "}}"}</code></li>)}</ul>
            </div>
            <div className="word-merge-label">
              <label htmlFor="word-merge-table">{t("table")}</label>
              {!table && <button type="button" onClick={() => {
                change(template.fields.join("\t") + "\n")
                editor.current?.focus()
              }}><Table2 />{t("insert")}</button>}
            </div>
            <p id="word-merge-hint">{t("hint", { records: limits.records, columns: limits.columns })}</p>
            <textarea id="word-merge-table" ref={editor} data-testid="word-merge-table" value={table} wrap="off"
              autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} translate="no"
              aria-describedby="word-merge-hint" aria-invalid={!!problem} placeholder={template.fields.join("\t")}
              onChange={event => change(event.currentTarget.value)} />
          </>}
          {preview && <>
            <div className="word-merge-row">
              <button type="button" aria-label={t("previous")} onClick={() => show(preview.row - 1)}
                disabled={busy || preview.row === 0}><ChevronLeft /></button>
              <select ref={select} aria-label={t("choose")} value={preview.row} disabled={busy}
                onChange={event => show(Number(event.target.value))}>
                {Array.from({ length: preview.batch.count }, (_, i) =>
                  <option key={i} value={i}>{t("record", { n: i + 1, total: preview.batch.count })}</option>)}
              </select>
              <button type="button" aria-label={t("next")} onClick={() => show(preview.row + 1)}
                disabled={busy || preview.row + 1 === preview.batch.count}><ChevronRight /></button>
            </div>
            <p>{t("preview")}</p>
            <ol className="word-merge-sheet" data-testid="word-merge-preview" aria-label={t("preview")} translate="no">
              {preview.lines.map((line, i) => <li key={i}>
                <span>{t(line.kind === "header" ? "header" : line.kind === "footer" ? "footer" : "paragraph")} {line.location}</span>
                <p dir="auto">{line.text}</p>
              </li>)}
            </ol>
            <p>{t("preserved")}</p>
          </>}
          {problem && <p role="alert" className="word-merge-problem" tabIndex={-1} ref={alert}>
            {problem.row > 0 && <strong>{t("row", { n: problem.row })} </strong>}
            {problem.code === "noFields" ? t("errors.noFields", { sample: "{{" + t("sample") + "}}" }) : t("errors." + problem.code)}
          </p>}
        </div>
        <div className="studio-bottom">
          {preview && <span className="studio-status" role="status">
            {busy ? <><PensandoBars size={14} />{t("progress", { done: progress ?? 0, total: preview.batch.count })}</> :
              cancelled ? t("cancelled") : archive ? t("ready") : t("files", { count: preview.batch.count })}
          </span>}
          {!template ? <button type="button" onClick={close}>{t("close")}</button> :
            !preview ? <button type="button" className="studio-primary" data-testid="word-merge-check" disabled={!table.trim()}
              onClick={() => show(0)}>{t("check")}</button> :
              busy ? <button type="button" onClick={cancel}>{t("cancel")}</button> : <>
                <button type="button" data-testid="word-merge-back" onClick={() => change(table)}><ArrowLeft />{t("back")}</button>
                {archive ?
                  <button type="button" className="studio-primary" data-testid="word-merge-download" onClick={download}>
                    <Download />{t("download")}
                  </button> :
                  <button type="button" className="studio-primary" data-testid="word-merge-generate" onClick={() => void generate()}>
                    <FileArchive />{t("generate")}
                  </button>}
              </>}
        </div>
      </DialogContent>
    </Dialog>
  )
}
