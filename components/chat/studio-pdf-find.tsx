"use client"

import { useEffect, useImperativeHandle, useRef, useState, type RefObject } from "react"
import { useTranslations } from "next-intl"
import { ArrowDown, ArrowUp, Search, X } from "lucide-react"
import type { PDFDocumentProxy } from "pdfjs-dist"
import { PensandoBars } from "@/components/pensando-bars"
import { findPdfText, locatePdfHit, pdfFindTerm, PDF_FIND_QUERY, type GlyphLookup, type PdfHit } from "@/lib/documents/pdf-find"
import { pageGlyphs, readPdfIndex, type TextIndex } from "@/lib/documents/pdf-find-reader"
import type { PdfSource } from "@/lib/documents/model"
import type { PdfView } from "./studio-highlights"
import "./studio-pdf-find.css"

export type PdfFindHandle = { open: () => void; close: () => boolean }
export type PdfFindProps = {
  findRef: RefObject<PdfFindHandle | null>
  onFindPage: (page: number) => void
}
type Result = { order: string; hits: PdfHit[]; current: number; partial: boolean; empty: number }
type Cache = { order: string; document: PDFDocumentProxy; index: TextIndex }

// The search and its transient outline live outside the per-page drawing
// controls. Turning pages shouldn't destroy the query or steal focus.
export function usePdfFind({ pdf, page, order, document, view, button, findRef, onFindPage }: PdfFindProps & {
  button: RefObject<HTMLButtonElement | null>
  pdf: PdfSource; page: number; order: string; document: PDFDocumentProxy | null; view: PdfView | null
}) {
  const t = useTranslations("studio")
  const input = useRef<HTMLInputElement>(null)
  const cache = useRef<Cache | null>(null)
  const reading = useRef<AbortController | null>(null)
  const [opened, setOpened] = useState(false)
  const [draft, setDraft] = useState("")
  const [progress, setProgress] = useState<number | null>(null)
  const [failure, setFailure] = useState(false)
  const [result, setResult] = useState<Result | null>(null)
  const [glyphs, setGlyphs] = useState<{ page: number; lookup?: GlyphLookup } | null>(null)
  const active = opened && result?.order === order ? result : null
  const selected = active?.hits[active.current]
  const hit = selected && selected.page === page && view?.matched ? selected : null
  const metrics = glyphs?.page === page ? glyphs : null
  const location = hit ? locatePdfHit(hit, metrics?.lookup) : null
  const measuring = !!location && !location.exact && !metrics

  function cancel() {
    reading.current?.abort()
    reading.current = null
    setProgress(null)
    setFailure(false)
    setResult(null)
  }
  function open() {
    setOpened(true)
    input.current?.select()
  }
  function close() {
    if (!opened) return false
    cancel()
    cache.current = null
    setGlyphs(null)
    setDraft("")
    setOpened(false)
    button.current?.focus({ preventScroll: true })
    return true
  }
  useImperativeHandle(findRef, () => ({ open, close }))
  useEffect(() => {
    if (opened) input.current?.focus()
  }, [opened])
  useEffect(() => {
    setProgress(null)
    setResult(null)
    setGlyphs(null)
    return () => {
      reading.current?.abort()
      reading.current = null
      cache.current = null
    }
  }, [document, order])
  useEffect(() => {
    if (reading.current) cancel()
  }, [page])
  useEffect(() => {
    if (!document || !measuring) return
    let live = true
    void Promise.all([import("pdfjs-dist"), document.getPage(page + 1)])
      .then(async ([engine, source]) => {
        if (!live) return
        try {
          const list = await source.getOperatorList({ annotationMode: engine.AnnotationMode.DISABLE })
          if (live) setGlyphs({ page, lookup: pageGlyphs(list, engine.OPS) })
        } finally { source.cleanup() }
      })
      .catch(() => { if (live) setGlyphs({ page }) })
    return () => { live = false }
  }, [document, measuring, page])

  async function move(direction: 1 | -1) {
    const term = pdfFindTerm(draft)
    if (!term || !document || reading.current) return
    if (active?.hits.length) {
      const { hits, current } = active
      const next = (current + direction + hits.length) % hits.length
      setResult({ ...active, current: next })
      onFindPage(hits[next].page)
      return
    }
    const job = new AbortController()
    reading.current = job
    setFailure(false)
    try {
      if (cache.current?.order !== order || cache.current.document !== document) {
        setProgress(0)
        const index = await readPdfIndex(document, pdf, order.split(",").map(Number), job.signal, setProgress)
        if (job.signal.aborted) return
        cache.current = { order, document, index }
      }
      const { pages, partial, empty } = cache.current.index
      const found = findPdfText(pages, term)
      const current = direction === 1 || !found.hits.length ? 0 : found.hits.length - 1
      setResult({ order, current, hits: found.hits, partial: found.partial || partial, empty })
      if (found.hits[current]) onFindPage(found.hits[current].page)
    } catch {
      if (!job.signal.aborted) setFailure(true)
    } finally {
      if (job === reading.current) {
        reading.current = null
        setProgress(null)
      }
    }
  }

  const canSearch = !!document && !!pdfFindTerm(draft) && progress === null
  const status = failure ? t("pdfSearchError") : progress !== null ? t("pdfSearching", { count: progress })
    : !active ? t("pdfSearchHint") : !selected ? t("pdfSearchNone")
    : t("pdfSearchCount", { current: active.current + 1, total: active.hits.length, page: selected.page + 1 })
  const action = active?.hits.length ? t("pdfSearchNext") : t("pdfSearchGo")
  const bar = opened && <div role="search" className="studio-pdf-find" aria-label={t("pdfSearchTitle")}>
    <div>
      <input ref={input} type="text" inputMode="search" enterKeyHint="search" maxLength={PDF_FIND_QUERY}
        aria-label={t("pdfSearchQuery")} placeholder={t("pdfSearchTitle")} autoComplete="off" spellCheck={false}
        value={draft} onChange={e => { cancel(); setDraft(e.currentTarget.value) }}
        onKeyDown={e => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing || e.keyCode === 229) return
          e.preventDefault()
          void move(e.shiftKey ? -1 : 1)
        }} />
      {active?.hits.length ? <button type="button" title={t("pdfSearchPrevious")} aria-label={t("pdfSearchPrevious")}
        onClick={() => void move(-1)}><ArrowUp /></button> : null}
      <button type="button" title={action} aria-label={action} disabled={!canSearch} onClick={() => void move(1)}>
        {progress !== null ? <PensandoBars size={18} /> : active?.hits.length ? <ArrowDown /> : <Search />}
      </button>
      <button type="button" title={t("pdfSearchClose")} aria-label={t("pdfSearchClose")} onClick={close}><X /></button>
    </div>
    <div role="status" className="studio-caption">
      <span>{status}</span>
      {selected && page !== selected.page && <button type="button"
        onClick={() => onFindPage(selected.page)}>{t("pdfSearchJump")}</button>}
      {active?.partial ? <span>{t("pdfSearchPartial")}</span> : null}
      {active?.empty ? <span>{t("pdfSearchScans", { count: active.empty })}</span> : null}
      {location && !location.exact && !measuring && <span>{t("pdfSearchLine")}</span>}
    </div>
  </div>
  return { bar, location: measuring ? null : location }
}
