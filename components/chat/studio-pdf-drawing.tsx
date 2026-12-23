"use client"

import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react"
import { useTranslations } from "next-intl"
import { INKS, PDF_EDGE, PDF_MIN } from "@/lib/documents/pdf-marks"
import type { PdfBox, PdfHighlight } from "@/lib/documents/model"

export const center: PdfBox = { x: 2500, y: 4500, w: 5000, h: 1000 }

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(Math.round(value), max))
}

type Coordinate = keyof PdfBox

export function adjust(box: PdfBox, axis: Coordinate, value: number): PdfBox {
  const limit = { x: box.w, y: box.h, w: box.x, h: box.y }
  return { ...box, [axis]: clamp(value, axis === "x" || axis === "y" ? 0 : PDF_MIN, PDF_EDGE - limit[axis]) }
}

export function nudge(e: KeyboardEvent, box: PdfBox, move: (next: PdfBox) => void) {
  if (e.metaKey || e.ctrlKey || e.altKey || !/^Arrow(Left|Right|Up|Down)$/.test(e.key)) return
  e.preventDefault()
  e.stopPropagation()
  const horizontal = e.key === "ArrowLeft" || e.key === "ArrowRight"
  const axis = horizontal ? e.shiftKey ? "w" : "x" : e.shiftKey ? "h" : "y"
  const delta = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -50 : 50
  move(adjust(box, axis, box[axis] + delta))
}

export function inkStyle(color: PdfHighlight["color"]) {
  return { "--pdf-ink": INKS[color].map(c => Math.round(c * 255)).join(" ") } as CSSProperties
}

export function areaStyle(box: PdfBox, color: PdfHighlight["color"]): CSSProperties {
  return { ...inkStyle(color), left: box.x / 100 + "%", top: box.y / 100 + "%",
    width: box.w / 100 + "%", height: box.h / 100 + "%" }
}

type Point = { x: number; y: number }

function point(e: PointerEvent<HTMLButtonElement>) {
  const r = e.currentTarget.getBoundingClientRect()
  return { x: clamp((e.clientX - r.left) * PDF_EDGE / r.width, 0, PDF_EDGE),
    y: clamp((e.clientY - r.top) * PDF_EDGE / r.height, 0, PDF_EDGE) }
}

function rect(a: Point, b: Point): PdfBox {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) }
}

export function PdfDrawing({ color, add, cancel }: {
  color: PdfHighlight["color"]
  add: (area: PdfBox) => void
  cancel: () => void
}) {
  const t = useTranslations("studio")
  const drag = useRef<{ id: number; start: Point } | null>(null)
  const [draft, setDraft] = useState<PdfBox>()
  function stop() { drag.current = null; setDraft(undefined) }

  return <button type="button" className="pdf-draw-area" data-testid="pdf-draw" aria-label={t("pdfArea")}
    onPointerDown={event => {
      if (drag.current || event.button !== 0 || !event.isPrimary) return
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { id: event.pointerId, start: point(event) }
    }}
    onPointerMove={event => {
      if (drag.current?.id === event.pointerId) setDraft(rect(drag.current.start, point(event)))
    }}
    onPointerUp={event => {
      if (drag.current?.id !== event.pointerId) return
      const selected = rect(drag.current.start, point(event))
      stop()
      if (selected.w >= PDF_MIN && selected.h >= PDF_MIN) add(selected)
    }}
    onLostPointerCapture={stop} onPointerCancel={stop}
    onClick={e => { if (e.detail === 0) add(center) }}
    onKeyDown={e => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); stop(); cancel() }
    }}>
    {draft && <span className="pdf-highlight" style={areaStyle(draft, color)} />}
  </button>
}

export function AreaFields({ box, move }: { box: PdfBox; move: (area: PdfBox) => void }) {
  const t = useTranslations("studio")
  return <details className="pdf-area-details">
    <summary>{t("pdfAreaSize")}</summary>
    <div className="pdf-area-fields">
      {(["x", "y", "w", "h"] as const).map(axis => <label key={axis}>{t("pdfCoord_" + axis)}
        <input inputMode="decimal" type="number" min={adjust(box, axis, 0)[axis] / 100} step=".01"
          max={adjust(box, axis, PDF_EDGE)[axis] / 100} key={box[axis]} defaultValue={box[axis] / 100}
          onKeyDown={e => {
            if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur() }
            if (e.key === "Escape") {
              e.preventDefault()
              e.stopPropagation()
              e.currentTarget.value = String(box[axis] / 100)
            }
          }}
          onBlur={e => {
            const n = e.currentTarget.valueAsNumber
            const next = Number.isFinite(n) ? adjust(box, axis, n * 100) : box
            e.currentTarget.value = String(next[axis] / 100)
            if (next[axis] !== box[axis]) move(next)
          }} />
      </label>)}
    </div>
    <p>{t("pdfMarkKeys")}</p>
  </details>
}
