"use client"

import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { useLocale, useTranslations } from "next-intl"
import { ArrowRight, Check, Download, FileDiff, FileSpreadsheet, LockKeyhole, Upload, X } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { downloadCopy, resultFile } from "@/lib/documents/studio"
import type { Review } from "@/lib/documents/history"
import { MAX_SOURCE_BYTES, type EditableCopy } from "@/lib/documents/model"
import { ComparisonResults } from "@/components/doc/document-comparison"
import {
  applyProposals, compatible, inspectProposals, inspectVersion, issue, limits, prepare, template, type Issue, type Proposal, type Source, type Version,
} from "@/lib/documents/review-workbook"
import "./studio-review-workbook.css"

type Props = {
  doc: EditableCopy
  review: Review
  name: string
  onChange: (next: Review, index: number) => void
  onClose: () => void
}

const pageSize = 12
type Inspection = { part: number | Version; proposals: readonly Proposal[] }
type Task = "versionWait" | "importing" | "exporting" | "checking"

export default function StudioReviewWorkbook({ doc, name, review, onChange, onClose }: Props) {
  const t = useTranslations("reviewBook")
  const studio = useTranslations("studio")
  const language = useLocale().startsWith("es") ? "es" : "en"
  const [source, setSource] = useState<Source>()
  const [compare, setCompare] = useState(false)
  const [part, setPart] = useState(0)
  const [task, setTask] = useState<Task>()
  const [error, setError] = useState<Issue>()
  const [downloaded, setDownloaded] = useState(false)
  const [inspection, setInspection] = useState<Inspection>()
  const [chosen, setChosen] = useState(new Set<number>())
  const [limit, setLimit] = useState(pageSize)
  const input = useRef<HTMLInputElement>(null)
  const format = doc.format.toUpperCase()
  const version = typeof inspection?.part === "object" ? inspection.part : undefined
  const readOnly = !!version && !version.proposals.length
  const scroll = useRef<HTMLDivElement>(null)
  const active = useRef<Review | null>(null)
  const working = useRef(false)
  const allowed = compatible(review)

  useLayoutEffect(() => {
    active.current = review
    return () => { active.current = null }
  }, [review])
  useEffect(() => {
    if (!allowed) return
    let stale = false
    void prepare(doc).then(result => { if (!stale) setSource(result) },
      reason => { if (!stale) setError(issue(reason)) })
    return () => { stale = true }
  }, [allowed, doc])

  const isConflict = (item: Proposal) => review.value.has(item.index) || review.design.wordReview?.has(item.index)
  const available = inspection?.proposals.filter(row => !isConflict(row)) ?? []
  const selection = available.filter(item => chosen.has(item.index))
  const close = () => { if (!working.current) onClose() }

  async function run(mode: Task, action: (source: Source) => Promise<void>) {
    if (!source || !allowed || working.current) return
    working.current = true
    setTask(mode)
    setError(undefined)
    setDownloaded(false)
    try { await action(source) }
    catch (reason) { if (active.current) setError(issue(reason)) }
    finally {
      working.current = false
      if (active.current) {
        if (active.current !== review) setError("stale")
        setTask(undefined)
      }
    }
  }
  function download() {
    void run("exporting", async source => {
      const sheet = await template(source, part, language)
      if (active.current !== review) return
      const filename = (language === "es" ? "Revision-" : "Review-") + source.digest.slice(0, 10) + "-" + (part + 1)
      downloadCopy(resultFile(sheet, filename, "xlsx", false))
      setDownloaded(true)
    })
  }
  function changeMethod(version: boolean) {
    if (working.current || !source) return
    setCompare(version)
    setError(undefined)
    setDownloaded(false)
  }
  function inspect(file: File) {
    if (compare) {
      if (!file.name.toLowerCase().endsWith("." + doc.format) || !file.size || file.size > MAX_SOURCE_BYTES) {
        setError(file.size > MAX_SOURCE_BYTES ? "versionSize" : "versionInvalid")
        return
      }
      void run("versionWait", async current => {
        const result = await inspectVersion(current, file.name, await file.arrayBuffer())
        if (active.current !== review) return
        present({ part: result, proposals: result.proposals })
      })
      return
    }
    if (!file.name.toLowerCase().endsWith(".xlsx") || !file.size || file.size > limits.bytes) {
      setDownloaded(false)
      setError(file.size > limits.bytes ? "large" : "invalid")
      return
    }
    void run("importing", async source => {
      const result = await inspectProposals(source, await file.arrayBuffer())
      if (active.current !== review) return
      present(result)
    })
  }
  function present(result: Inspection) {
    setInspection(result)
    setChosen(new Set())
    setLimit(pageSize)
    scroll.current?.scrollTo?.(0, 0)
  }
  function apply() {
    if (!inspection || !selection.length) return
    void run("checking", async source => {
      const next = await applyProposals(source, doc, review, inspection.part, selection)
      if (active.current === review) onChange(next, selection[0].index)
    })
  }
  function toggle(index: number) {
    setChosen(previous => {
      const next = new Set(previous)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
    setError(undefined)
  }

  return <Dialog open onOpenChange={open => { if (!open) close() }}>
    <DialogContent className="studio-shell studio-batch-review" showCloseButton={false} data-testid="review-workbook"
      onKeyDown={event => {
        event.stopPropagation()
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") event.preventDefault()
      }}
      onDragEnter={event => event.stopPropagation()} onDragOver={event => { event.stopPropagation(); event.preventDefault() }}
      onDrop={event => { event.preventDefault(); event.stopPropagation() }} onPaste={event => event.stopPropagation()}>
      <div className="studio-head">
        <DialogTitle>{compare ? <FileDiff aria-hidden /> : <FileSpreadsheet aria-hidden />}{t("title")}</DialogTitle>
        <button type="button" className="studio-close" disabled={!!task} onClick={close} aria-label={t("close")}><X aria-hidden /></button>
      </div>
      <div className="book-scroll" aria-busy={!!task} ref={scroll}>
        {!inspection && source && allowed &&
          <div className="book-method" role="group" aria-label={t("methods")}>
            <button type="button" aria-pressed={!compare} disabled={!!task} onClick={() => changeMethod(false)}>
              <FileSpreadsheet aria-hidden />{t("workbook")}
            </button>
            <button type="button" data-testid="review-version-open" aria-pressed={compare} disabled={!!task} onClick={() => changeMethod(true)}>
              <FileDiff aria-hidden />{t("version")}
            </button>
          </div>}
        <DialogDescription className="studio-caption">
          {compare ? (inspection ? t(readOnly ? "versionInspect" : "versionPreview") : t("versionIntro", { format }))
            : t(inspection ? "preview" : "intro")}
        </DialogDescription>
        {!allowed ? <p role="alert">{t("blocked")}</p> : !source ?
          !error && <p role="status">{t("opening")}</p> :
          <fieldset disabled={!!task} className="book-body">
            <div className="book-source">
              <div><bdi dir="auto">{name}</bdi>
                <small>{t("total", { count: source.total })}</small></div>
              <code title={"SHA-256 " + source.digest}>SHA-256 · {source.digest.slice(0, 12)}</code>
            </div>
            {version && <div className="book-source book-version-source">
              <div><small>{t("versionAfter")}</small><bdi dir="auto">{version.name}</bdi></div>
              <code title={"SHA-256 " + version.digest}>SHA-256 · {version.digest.slice(0, 12)}</code>
            </div>}
            {compare && !inspection ? <>
              {!!review.value.size && <p className="book-notice">{t("versionOriginal")}</p>}
              <section className="book-compare-file">
                <h3>{t("versionTitle")}</h3>
                <p>{t("versionCopy")}</p>
                <input type="file" hidden accept={"." + doc.format} data-testid="review-version-file" ref={input} onChange={event => {
                  const file = event.target.files?.[0]
                  event.target.value = ""
                  if (file) inspect(file)
                }} />
                <button type="button" className="studio-primary" data-testid="review-version-import" onClick={() => input.current?.click()}>
                  <Upload aria-hidden />{t("versionOpen", { format })}
                </button>
              </section>
              <p className="book-private"><LockKeyhole aria-hidden />{t("versionPrivate")}</p>
            </> : !inspection ? <>
              {!!review.value.size && <p className="book-notice">{t("originalOnly")}</p>}
              {source.batches.length > 1 && <label>{t("chooseBatch")}
                <select value={part} onChange={event => { setPart(Number(event.target.value)); setDownloaded(false) }}>
                  {source.batches.map((items, i) => <option key={i} value={i}>
                    {t("batch", { n: i + 1, start: items[0].id, end: items[items.length - 1].id })}
                  </option>)}
                </select>
              </label>}
              <section>
                <h3>{t("first")}</h3>
                <p>{t("fill")}</p>
                <button type="button" data-testid="review-book-export" onClick={download}>
                  {downloaded ? <Check aria-hidden /> : <Download aria-hidden />}{t("download")}
                </button>
              </section>
              <section>
                <h3>{t("second")}</h3>
                <p>{t("keep")}</p>
                <input type="file" hidden accept=".xlsx" data-testid="review-book-file" ref={input} onChange={event => {
                  const file = event.target.files?.[0]
                  event.target.value = ""
                  if (file) inspect(file)
                }} />
                <button type="button" className="studio-primary" data-testid="review-book-import" onClick={() => input.current?.click()}>
                  <Upload aria-hidden />{t("upload")}
                </button>
              </section>
              <p className="book-private"><LockKeyhole aria-hidden />{t("privacy")}</p>
            </> : readOnly ? (
              version?.numericConflict
                ? <p role="status" className="book-notice" data-testid="review-version-numbers">{t("versionNumeric")}</p>
                : !!version?.comparison.differences.length && <p className="book-notice">{t("versionReadOnly")}</p>
            ) : <>
              {version && <p className="book-notice">{t("versionNotice")}</p>}
              <div className="book-options">
                <h3>{typeof inspection.part === "number" ? t("review", { part: inspection.part, count: inspection.proposals.length })
                  : t("versionCompare", { count: inspection.proposals.length })}</h3>
                <button type="button" disabled={!available.length} data-testid="review-book-all" onClick={() => {
                  setChosen(new Set(selection.length === available.length ? [] : available.map(row => row.index)))
                  setError(undefined)
                }}>{t(available.length && selection.length === available.length ? "noneSelected" : "selectAll")}</button>
              </div>
              <ul className="book-rows">
                {inspection.proposals.slice(0, limit).map(row => {
                  const locked = !!isConflict(row)
                  const checked = !locked && chosen.has(row.index)
                  return <li key={row.id} data-chosen={checked}>
                    <label>
                      <input type="checkbox" disabled={locked} checked={checked} aria-label={t("selectRow", { id: row.id })}
                        onChange={() => toggle(row.index)} />
                      <span>{row.id}</span><bdi dir="auto">
                        {doc.blocks[row.index].cell ? row.location : studio(doc.blocks[row.index].kind) + " " + row.location}
                      </bdi>
                      {locked && <strong>{t(review.value.get(row.index) === row.after ? "already" : "edited")}</strong>}
                    </label>
                    <div>
                      <div>
                        <small>{t("before")}</small><p dir="auto">{row.before}</p>
                        {row.beforeLabel && row.beforeLabel !== row.before && <small dir="ltr">{row.beforeLabel}</small>}
                      </div>
                      <ArrowRight aria-hidden />
                      <div>
                        <small>{t("after")}</small><p dir="auto">{row.after}</p>
                        {row.afterLabel && row.afterLabel !== row.after && <small dir="ltr">{row.afterLabel}</small>}
                      </div>
                    </div>
                  </li>
                })}
              </ul>
              {inspection.proposals.length > limit &&
                <button type="button" onClick={() => setLimit(limit + pageSize)}>{t("more")}</button>}
            </>}
          </fieldset>}
        {readOnly && version && (!version.numericConflict || !!version.comparison.differences.length) && <div className="book-differences">
          <ComparisonResults result={version.comparison} />
        </div>}
      </div>
      {(task || error || downloaded) && <p role={error ? "alert" : "status"} className="book-note">
        {error ? t(error) : task ? t(task) : t("ready")}
      </p>}
      {inspection && <div className="studio-bottom">
        <button type="button" disabled={!!task} onClick={() => {
          setInspection(undefined)
          setChosen(new Set())
          setError(undefined)
          scroll.current?.scrollTo?.(0, 0)
        }}>{t("back")}</button>
        {!readOnly && <button type="button" data-testid="review-book-apply" className="studio-primary"
          disabled={!selection.length || !!task} onClick={apply}>
          <Check aria-hidden />{t("apply", { count: selection.length })}
        </button>}
      </div>}
    </DialogContent>
  </Dialog>
}
