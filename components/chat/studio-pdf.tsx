"use client"

import { useEffect, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { ArrowLeft, ArrowRight, RotateCcw, RotateCw, Search } from "lucide-react"
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist"
import { StudioHighlights, type PdfView } from "./studio-highlights"
import { previewMatches } from "@/lib/documents/pdf-marks"
import type { PdfSource } from "@/lib/documents/model"
import { editPage, orderedPages } from "@/lib/documents/pdf-layout"
import type { Review } from "@/lib/documents/history"
import { usePdfFind, type PdfFindProps } from "./studio-pdf-find"

function PdfImage({ pdf, page, turns, omit, review, onChange, ...search }: PdfFindProps & {
  order: string; button: React.RefObject<HTMLButtonElement | null>
  pdf: PdfSource; page: number; turns: number; omit: boolean; review: Review; onChange: (state: Review) => void
}) {
  const t = useTranslations("studio")
  const [document, setDocument] = useState<PDFDocumentProxy | null>(null)
  const [blocked, setBlocked] = useState(false)
  const [zoom, setZoom] = useState(false)
  const [drawn, setDrawn] = useState<PdfView | null>(null)
  const [status, setStatus] = useState<"pending" | "failed" | "ready">("pending")
  const canvas = useRef<HTMLCanvasElement>(null)

  // The editor, renderer and original file never share a transferable
  // ArrayBuffer. Loading a new file remounts this entire review panel.
  useEffect(() => {
    let active = true
    let close: (() => void) | undefined
    void import("pdfjs-dist").then(engine => {
      if (!active) return
      engine.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString()
      const task = engine.getDocument({
        data: new Uint8Array(pdf.previewBytes()), isEvalSupported: false, enableXfa: false,
        maxImageSize: 12_000_000, useWorkerFetch: false, disableAutoFetch: true, disableStream: true,
      })
      close = () => { void task.destroy().catch(() => {}) }
      return task.promise.then(doc => {
        if (active) {
          if (doc.numPages === pdf.count) setDocument(doc)
          else setBlocked(true)
        }
      })
    }).catch(() => { if (active) setBlocked(true) })
    return () => { active = false; close?.() }
  }, [pdf])

  useEffect(() => {
    let active = true
    let task: RenderTask | undefined
    const target = canvas.current
    if (!document || !target) return
    setStatus("pending")
    void document.getPage(page + 1).then(source => {
      if (!active) return
      const rotation = (source.rotate + turns * 90) % 360
      const size = source.getViewport({ scale: 1, rotation })
      const side = Math.max(size.width, size.height)
      if (!Number.isFinite(side) || side <= 0) throw new Error("page")
      const viewport = source.getViewport({ scale: Math.min(3, 1500 / side), rotation })
      target.width = Math.max(1, Math.ceil(viewport.width))
      target.height = Math.max(1, Math.ceil(viewport.height))
      const context = target.getContext("2d", { alpha: false })
      if (!context) throw new Error("canvas")
      task = source.render({ canvasContext: context, viewport })
      return task.promise.then(() => {
        source.cleanup()
        if (active) {
          setDrawn({ page, turns, ratio: target.width / target.height, matched: previewMatches(pdf.frames?.[page], source) })
          setStatus("ready")
        }
      })
    }).catch(() => { if (active) setStatus("failed") })
    return () => { active = false; task?.cancel() }
  }, [document, page, turns, pdf])

  const label = t("pdfPreview", { page: page + 1 })
  const failed = blocked || status === "failed"
  const view = status === "ready" && !failed && drawn?.turns === turns && drawn.page === page ? drawn : null
  const { bar, location } = usePdfFind({ ...search, pdf, page, document, view })
  return <>
    {bar}
    <StudioHighlights key={page} search={location} pdf={pdf} page={page} review={review} onChange={onChange}
      view={view} failed={failed} omit={omit} zoom={zoom} onZoom={() => setZoom(value => !value)}>
      <canvas key={page + "-" + turns} ref={canvas} role="img" aria-label={label}
        data-testid="studio-pdf-page" hidden={!view} />
    </StudioHighlights>
  </>
}

export function StudioPdf({ pdf, page, review, hasNote, onChange, findRef, onFindPage }: PdfFindProps & {
  pdf: PdfSource
  page: number
  review: Review
  hasNote: boolean
  onChange: (next: Review) => void
}) {
  const t = useTranslations("studio")
  const button = useRef<HTMLButtonElement>(null)
  const pages = orderedPages(pdf, review.design.pdfLayout)
  const index = pages.findIndex(p => p.page === page)
  const { turns, position, omit } = pages[index]
  const included = pages.filter(p => !p.omit).length
  const move = (to: number) => onChange(editPage(review, pdf, page, { to }))
  const hasMarks = review.design.pdfHighlights?.some(mark => mark.page === page)
  const excludeBlocked = !omit && (hasNote || hasMarks || included <= 1)
  return <section className="studio-pdf" data-testid="studio-pdf">
    <div className="studio-pdf-tools">
      <span aria-live="polite">{t("pdfOriginal", { page: page + 1 })} · {omit ? t("pdfOmitted") :
        t("pdfPosition", { position: position!, total: included })}</span>
      {pdf.count > 1 && pdf.canReorder &&
        <div role="group" aria-label={t("pdfArrange")}>
          <button type="button" disabled={index === 0} title={t("pdfEarlier")} aria-label={t("pdfEarlier")}
            onClick={() => move(index - 1)}><ArrowLeft /></button>
          <select value={index} aria-label={t("pdfMove")} onChange={e => move(Number(e.currentTarget.value))}>
            {pages.map((p, i) => <option key={p.page} value={i}>{i + 1}</option>)}
          </select>
          <button type="button" disabled={index === pages.length - 1} title={t("pdfLater")} aria-label={t("pdfLater")}
            onClick={() => move(index + 1)}><ArrowRight /></button>
        </div>}
      <button type="button" ref={button} aria-label={t("pdfSearchTitle")} title={t("pdfSearchTitle")}
        onClick={() => findRef.current?.open()}><Search /></button>
      <div role="group" aria-label={t("pdfRotate")}>
        <button type="button" disabled={omit} title={t("pdfLeft")} aria-label={t("pdfLeft")}
          onClick={() => onChange(editPage(review, pdf, page, "left"))}><RotateCcw /></button>
        <button type="button" disabled={omit} title={t("pdfRight")} aria-label={t("pdfRight")}
          onClick={() => onChange(editPage(review, pdf, page, "right"))}><RotateCw /></button>
      </div>
    </div>
    <PdfImage pdf={pdf} page={page} turns={turns} omit={omit} review={review} onChange={onChange}
      button={button} order={pages.filter(p => !p.omit).map(p => p.page).join(",")} findRef={findRef} onFindPage={onFindPage} />
    {pdf.count > 1 && <div className="studio-pdf-options studio-caption">
      {pdf.canExtract && <label>
        <input type="checkbox" data-testid="studio-pdf-include" checked={!omit} disabled={excludeBlocked}
          onChange={() => onChange(editPage(review, pdf, page, "exclude"))} />{t("pdfInclude")}</label>}
      {!pdf.canReorder ? t("pdfFixed") : !pdf.canExtract ? t("pdfTogether")
        : hasMarks ? t("pdfHasMarks") : hasNote ? t("pdfHasNote") : included < pages.length ? t("pdfExtract") : null}
    </div>}
  </section>
}
