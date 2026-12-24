"use client"

import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react"
import { useTranslations } from "next-intl"
import { Check, Highlighter, Maximize2, Minimize2, Trash2, X } from "lucide-react"
import { PensandoBars } from "@/components/pensando-bars"
import { highlightReview, INK_NAMES, PDF_COMMENT_LIMIT, PDF_MARK_LIMIT, turnArea } from "@/lib/documents/pdf-marks"
import type { PdfBox, PdfHighlight, PdfSource } from "@/lib/documents/model"
import type { Review } from "@/lib/documents/history"
import { AreaFields, areaStyle, center, inkStyle, nudge, PdfDrawing } from "./studio-pdf-drawing"
import "./studio-highlights.css"

export type PdfView = Readonly<{ page: number; turns: number; ratio: number; matched: boolean }>

export function StudioHighlights({ pdf, page, review, onChange, view, failed, omit, search, zoom, onZoom, children }: {
  zoom: boolean
  onZoom: () => void
  search: { exact: boolean; box: PdfBox } | null
  pdf: PdfSource
  page: number
  review: Review
  onChange: (state: Review) => void
  view: PdfView | null
  failed: boolean
  omit: boolean
  children: ReactNode
}) {
  const t = useTranslations("studio")
  const found = useRef<HTMLSpanElement>(null)
  const [drawing, setDrawing] = useState(false)
  const [color, setColor] = useState<PdfHighlight["color"]>("amber")
  const [selected, select] = useState(0)
  const [error, setError] = useState(false)
  const help = useId()
  const toggle = useRef<HTMLButtonElement>(null)
  const paper = useRef<HTMLDivElement>(null)
  const marks = review.design.pdfHighlights ?? []
  const items = marks.flatMap((mark, index) => mark.page === page ? [{ mark, index }] : [])
  const position = Math.min(selected, items.length - 1)
  const item = items[position]
  const turns = (view?.turns ?? 0) + (pdf.frames?.[page]?.turns ?? 0)
  const full = marks.length >= PDF_MARK_LIMIT
  const active = !!view?.matched && !omit
  const painting = active && drawing && !full
  const match = active && search && !painting ? turnArea(search.box, turns) : null
  const marked = search && items.some(({ mark }) => mark.x === search.box.x && mark.y === search.box.y &&
    mark.w === search.box.w && mark.h === search.box.h)
  const short = (i: number) => t("pdfMarkIndex", { number: i + 1, count: items.length })

  // A zoomed page can be taller than the dialog. Keep the hit clear of the
  // sticky search bar, without panning the chat behind the dialog.
  useLayoutEffect(() => {
    const node = found.current
    const pane = node?.closest<HTMLElement>(".studio-page")
    const bar = pane?.querySelector<HTMLElement>(".studio-pdf-find")
    if (!node || !pane || !bar) return
    const scroller = getComputedStyle(pane).overflowY === "visible" ? pane.closest<HTMLElement>(".studio-body") : pane
    if (!scroller) return
    const bounds = scroller.getBoundingClientRect()
    const tools = bar.getBoundingClientRect()
    const target = node.getBoundingClientRect()
    const top = bounds.top + tools.height + 12
    if (target.top >= top && target.bottom < bounds.bottom - 12 && tools.top >= bounds.top - 1) return
    scroller.scrollTop += (target.top + target.bottom) / 2 - (top + bounds.bottom) / 2
  }, [match?.x, match?.y, match?.w, match?.h, zoom])

  function commit(index: number | "add", next: PdfHighlight | null, typing = false) {
    try {
      onChange(highlightReview(review, pdf, index, next, typing ? Date.now() : undefined))
      setError(false)
      return true
    } catch { setError(true); return false }
  }
  function cancel() {
    setDrawing(false)
    toggle.current?.focus({ preventScroll: true })
  }
  function add(area: PdfBox, fromSearch = false) {
    if (fromSearch ? !match || !search?.exact || marked || full : !painting) return
    if (!commit("add", { page, text: "", color, ...turnArea(area, -turns) })) return
    setDrawing(false)
    select(items.length)
    requestAnimationFrame(() => paper.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true }))
  }
  function move(i: number, box: PdfBox) {
    const { mark, index } = items[i]
    select(i)
    commit(index, { ...mark, ...turnArea(box, -turns) })
  }
  const ink = painting ? color : item?.mark.color
  return <>
    <div className="studio-pdf-preview" data-zoom={zoom} data-omit={omit}>
      <div className="pdf-paper" hidden={!view} ref={paper} style={{ "--pdf-ratio": view?.ratio ?? 1 } as CSSProperties}>
        {children}
        {match && <span ref={found} className="pdf-find-hit" aria-hidden data-testid="pdf-find-hit"
          data-exact={search?.exact} style={areaStyle(match, "blue")} />}
        {active && items.map(({ mark, index }, i) => {
          const box = turnArea(mark, turns)
          return <button type="button" key={index} className="pdf-highlight" aria-label={short(i)}
            data-testid="pdf-highlight" disabled={painting} style={areaStyle(box, mark.color)}
            aria-pressed={!painting && i === position} title={mark.text || short(i)}
            onKeyDown={e => nudge(e, box, next => move(i, next))} onClick={() => select(i)} />
        })}
        {painting && <PdfDrawing key={turns} color={color} add={add} cancel={cancel} />}
      </div>
      {failed ? <span role="status">{t("pdfUnavailable")}</span> :
        !view ? <PensandoBars size={22} /> :
          <button type="button" aria-label={t(zoom ? "pdfShrink" : "pdfZoom")} aria-pressed={zoom}
            onClick={onZoom}>{zoom ? <Minimize2 /> : <Maximize2 />}</button>}
    </div>
    {view && !omit && !active && <p className="studio-caption" role="status">{t("pdfMarkUnavailable")}</p>}
    {(active || items.length > 0) && <div className="pdf-mark-panel">
      <div className="pdf-mark-controls">
        {active && <button type="button" className="pdf-paint" ref={toggle} aria-pressed={painting}
          disabled={full} onClick={() => { setDrawing(!painting); setError(false) }}>
          {painting ? <X /> : <Highlighter />}{t(painting ? "pdfEndPaint" : "pdfPaint")}
        </button>}
        {match && search?.exact && <button type="button" className="pdf-find-mark" disabled={!!marked || full}
          onClick={() => add(match, true)}>{t(marked ? "pdfSearchMarked" : "pdfSearchMark")}</button>}
        {painting ? <button type="button" onClick={() => add(center)}>{t("pdfPaintCenter")}</button> :
          item && <>
            <select aria-label={t("pdfMarkChoose")} value={position} onChange={e => select(Number(e.currentTarget.value))}>
              {items.map(({ index }, i) => <option key={index} value={i}>{t("pdfMarkPosition", { number: i + 1, count: items.length })}</option>)}
            </select>
            <button type="button" aria-label={t("pdfAreaDelete")} title={t("pdfAreaDelete")} onClick={() => {
              if (commit(item.index, null) && items.length === 1) toggle.current?.focus()
            }}><Trash2 /></button>
          </>}
        {ink && <div role="group" className="pdf-inks" aria-label={t("pdfMarkColor")}>
          {INK_NAMES.map(choice => <button key={choice} type="button"
            aria-label={t("pdfInk_" + choice)} title={t("pdfInk_" + choice)} aria-pressed={ink === choice}
            style={inkStyle(choice)} onClick={() => {
              if (painting) setColor(choice)
              else if (choice !== ink) commit(item.index, { ...item.mark, color: choice })
            }}><span>{ink === choice && <Check />}</span></button>)}
        </div>}
      </div>
      {full && <p role="status" className="studio-caption">{t("pdfMarkLimit")}</p>}
      {painting ? <p role="status" className="studio-caption">{t("pdfHowPaint")}</p> :
        item && <>
          <textarea rows={2} maxLength={PDF_COMMENT_LIMIT} aria-label={t("pdfMarkNote")} aria-describedby={help}
            placeholder={t("pdfMarkPlaceholder")} value={item.mark.text} dir="auto"
            onChange={e => commit(item.index, { ...item.mark, text: e.currentTarget.value }, true)} />
          {active && <AreaFields key={item.index} box={turnArea(item.mark, turns)} move={box => move(position, box)} />}
          <p className="studio-caption" id={help}>{t("pdfMarkDisclosure")}</p>
        </>}
      {error && <p role="alert">{t("pdfMarkError")}</p>}
    </div>}
  </>
}
