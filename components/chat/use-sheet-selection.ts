"use client"

import { useRef, useState, type PointerEvent, type MouseEvent } from "react"
import { rangeBox } from "@/lib/documents/sheet-range"
import type { Review } from "@/lib/documents/history"
import type { EditableCopy } from "@/lib/documents/model"

type Selection = { doc: EditableCopy; state: Review; source: number; target: number }
type Drag = Selection & { pointer: number; moved: boolean }

export function useSheetSelection(doc: EditableCopy, state: Review, index: number, select: (i: number) => void, disabled: boolean) {
  const enabled = doc.format === "xlsx" && !disabled
  const [range, setRange] = useState<Selection>()
  const [hover, setHover] = useState<Selection>()
  const dragging = useRef<Drag | null>(null)
  const skipClick = useRef(false)
  const current = enabled && range?.doc === doc && range.state === state && range.target === index ? range : undefined
  // A toolbar jump, undo, or a new workbook invalidates this selection.
  if (range && !current) setRange(undefined)
  const shown = enabled && hover?.doc === doc && hover.state === state ? hover : current
  const box = shown && rangeBox(doc.blocks[shown.source].cell!, doc.blocks[shown.target].cell!)

  function clear() {
    dragging.current = null
    setRange(undefined)
    setHover(undefined)
  }

  function move(target?: number, extend = false, source = current?.source ?? index) {
    if (target === undefined) return
    const a = doc.blocks[source]?.cell, b = doc.blocks[target]?.cell
    const expanding = enabled && extend && source !== target && a && b && a.sheet === b.sheet
    setRange(expanding ? { doc, state, source, target } : undefined)
    select(target)
  }

  // Capture keeps focus in the grid while moving over another cell. Touch
  // uses native scrolling and the range address fields in the dialog.
  function begin(event: PointerEvent<HTMLButtonElement>, source: number) {
    skipClick.current = false
    if (!enabled || event.pointerType !== "mouse" || event.button !== 0 || event.shiftKey || !event.isPrimary) return
    dragging.current = { doc, state, pointer: event.pointerId, source, target: source, moved: false }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  function drag(event: PointerEvent<HTMLButtonElement>) {
    const active = dragging.current
    if (!active || active.pointer !== event.pointerId || !enabled || doc !== active.doc || state !== active.state) return
    const button = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLButtonElement>("button[data-sheet-index]")
    if (!button || button.closest("table") !== event.currentTarget.closest("table")) return
    const target = Number(button.dataset.sheetIndex)
    if (target === active.target || !doc.blocks[target]?.cell) return
    active.target = target
    active.moved = true
    setHover({ doc, state, source: active.source, target })
  }
  function end(event: PointerEvent<HTMLButtonElement>, cancel = false) {
    const active = dragging.current
    if (!active || active.pointer !== event.pointerId) return
    dragging.current = null
    setHover(undefined)
    skipClick.current = active.moved
    if (active.moved && !cancel && enabled && doc === active.doc && state === active.state) move(active.target, true, active.source)
  }
  function click(event: MouseEvent<HTMLButtonElement>, target: number) {
    if (skipClick.current && event.detail) {
      skipClick.current = false
      return
    }
    move(target, event.shiftKey)
  }

  return { enabled, box, move, clear, begin, drag, end, click }
}
