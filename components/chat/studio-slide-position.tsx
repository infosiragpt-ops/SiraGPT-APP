"use client"

import { useId, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react"
import { AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignStartHorizontal, AlignStartVertical,
  ChevronRight, Columns3, ListChecks, Maximize2, Move, Redo2, RotateCcw, Rows3, Undo2, X } from "lucide-react"
import { useTranslations } from "next-intl"
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { revision, type Review } from "@/lib/documents/history"
import type { SlideBox, SlideFrame, TextBlock } from "@/lib/documents/model"
import { anchorFrame, boxFromCentimeters, EMU_CM, equalBox, overlaps, applyPositions, photoConflict, previewPosition, sameBoxes,
  updateFrame, type BoxField, type FrameGesture } from "@/lib/documents/slide-position"
import { arrangeReview, ArrangementProblem, canArrange, type Arrangement } from "@/lib/documents/slide-arrange"
import "./studio-slide-position.css"
import "./studio-slide-arrange.css"

const axes = [["x", "frameX"], ["y", "frameY"], ["w", "frameW"], ["h", "frameH"]] as const
const guides = [
  ["left", "frameLeft", AlignStartVertical], ["center", "frameCenter", AlignCenterVertical], ["right", "frameRight", AlignEndVertical],
  ["top", "frameTop", AlignStartHorizontal], ["middle", "frameMiddle", AlignCenterHorizontal], ["bottom", "frameBottom", AlignEndHorizontal],
] as const
const cm = (distance: number) => Number((distance / EMU_CM).toFixed(4)).toString()

type Props = {
  frame: SlideFrame
  blocks: readonly TextBlock[]
  review: Review
  onChange: (next: Review) => void
}
type Gesture = { id: number; type: FrameGesture; x: number; y: number; box: SlideBox; width: number; height: number }
type Edit = { field: BoxField; value: string }

function bounds(frame: SlideFrame, box: SlideBox) {
  return {
    left: 100 * box.x / frame.width + "%", top: 100 * box.y / frame.height + "%",
    width: 100 * box.w / frame.width + "%", height: 100 * box.h / frame.height + "%",
  }
}

export function StudioSlidePosition(props: Props) {
  const t = useTranslations("studio")
  const [open, setOpen] = useState(false)
  const dialog = useId()
  const dirty = props.review.design.slideBoxes?.has(props.frame.anchor)
  const dismiss = useRef<(() => void) | null>(null)
  return <Dialog open={open} onOpenChange={next => next ? setOpen(true) : dismiss.current?.()}>
    <DialogTrigger asChild>
      <button type="button" className="slide-box-trigger" data-testid="slide-box-open" aria-controls={open ? dialog : undefined}>
        <Move />{t("frameTitle")}{dirty && <span>{t("frameChanged")}</span>}<ChevronRight />
      </button>
    </DialogTrigger>
    {open && <PositionEditor {...props} dialog={dialog} close={() => setOpen(false)} dismiss={dismiss} />}
  </Dialog>
}

function PositionEditor({ frame: initial, blocks, review, onChange, close, dismiss, dialog }: Props & {
  dialog: string; close: () => void; dismiss: React.MutableRefObject<(() => void) | null>
}) {
  const t = useTranslations("studio")
  const a = useTranslations("slideArrange")
  const picture = useTranslations("slidePhoto")
  const [group, setGroup] = useState<readonly number[] | null>(null)
  const [summary, setSummary] = useState("")
  const [batchError, setBatchError] = useState("")
  const board = useRef<HTMLDivElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const [drag, setDrag] = useState<SlideBox | null>(null)
  const [field, setField] = useState<Edit | null>(null)
  const [active, setActive] = useState(initial.anchor)
  const [draft, setDraft] = useState<Review>(() => ({ value: review.value, design: review.design, undo: [], redo: [], time: 0 }))
  const [error, setError] = useState(false)
  const shapes = useMemo(() => {
    const frames = new Map<number, { frame: SlideFrame; text: string }>()
    blocks.forEach((block, index) => {
      if (block.frame?.part !== initial.part) return
      const existing = frames.get(block.frame.anchor)
      const text = (review.value.get(index) ?? block.text).slice(0, 180)
      if (!existing) frames.set(index, { frame: block.frame, text })
      else if (existing.text.length < 180) existing.text = (existing.text + " " + text).slice(0, 180)
    })
    // Use consistent short references in the list and diagram even when
    // PowerPoint supplies ten-digit IDs. Identity remains the native anchor.
    const items = [...frames.values()]
    const numbered = items.some(item => item.frame.id.length > 3)
    return items.map((item, index) => ({ ...item, tag: numbered ? String(index + 1) : item.frame.id }))
  }, [blocks, initial.part, review.value])
  const eligible = canArrange(shapes.map(item => item.frame))
  const frame = blocks[active].frame!
  const current = draft.design.slideBoxes?.get(active) ?? frame.box
  const edited = field ? boxFromCentimeters(frame, current, field.field, field.value) : current
  const visible = drag ?? edited ?? current
  const modified = !sameBoxes(review, draft) || !equalBox(current, visible)
  const conflicts = shapes.filter(({ frame: other }) => other.anchor !== active &&
    overlaps(visible, draft.design.slideBoxes?.get(other.anchor) ?? other.box)).length +
    (frame.arrangement?.photos?.filter(photo => overlaps(visible, photo.box)).length ?? 0)

  // Check every edited shape, even after the user switches the active
  // selection, opens multi-select or applies with the keyboard.
  const moves = shapes.flatMap(({ frame: f }) => {
    const box = f.anchor === active && !group ? visible : draft.design.slideBoxes?.get(f.anchor) ?? f.box
    const origin = review.design.slideBoxes?.get(f.anchor) ?? f.box
    return equalBox(box, origin) ? [] : [{ frame: f, box, conflict: photoConflict(f, box) }]
  })
  const covered = moves.find(move => move.conflict === "covered")

  function choose(next: readonly number[] | null) {
    setGroup(next)
    setBatchError("")
    setSummary("")
  }
  function toggle(anchor: number) {
    if (group) choose(group.includes(anchor) ? group.filter(i => i !== anchor) : [...group, anchor])
  }
  function arrange(action: Arrangement) {
    if (!group) return
    setSummary("")
    try {
      const result = arrangeReview(draft, blocks, group, action)
      setBatchError("")
      setDraft(result.review)
      setSummary(!result.moved ? a("unchanged") : result.gap === undefined
        ? a("moved", { count: result.moved }) : a("distributed", { count: result.moved, gap: cm(result.gap) }))
    } catch (reason) {
      setBatchError(a(reason instanceof ArrangementProblem ? reason.code : "unknown"))
    }
  }

  function cancel() {
    if ((!modified && !field) || window.confirm(t("frameDiscard"))) close()
  }
  useImperativeHandle(dismiss, () => cancel)

  function commit(box: SlideBox) {
    setError(false)
    setDrag(null)
    setField(null)
    try { setDraft(previewPosition(draft, frame, box)) }
    catch { setError(true) }
  }
  function apply() {
    if (!edited || drag || !modified || error || batchError || covered) return
    try {
      const caption = moves.some(move => move.conflict === "caption")
      if (caption && !window.confirm(picture("caption"))) return
      onChange(applyPositions(review, moves, caption))
      close()
    } catch { setError(true) }
  }
  function release() {
    gesture.current = null
    setDrag(null)
  }
  function begin(event: PointerEvent<HTMLButtonElement>, type: FrameGesture) {
    if (event.button !== 0 || !event.isPrimary || !board.current || !edited || gesture.current) return
    const rect = board.current.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
    gesture.current = { id: event.pointerId, type, x: event.clientX, y: event.clientY, box: edited, width: rect.width, height: rect.height }
  }
  function move(event: PointerEvent<HTMLButtonElement>, end = false) {
    const origin = gesture.current
    if (!origin || event.pointerId !== origin.id) return
    const dx = (event.clientX - origin.x) / origin.width * frame.width
    const dy = (event.clientY - origin.y) / origin.height * frame.height
    const next = updateFrame(frame, origin.box, origin.type, dx, dy)
    if (end) {
      gesture.current = null
      commit(next)
    } else setDrag(next)
  }

  function controls(type: FrameGesture) {
    return {
      onPointerDown: (event: PointerEvent<HTMLButtonElement>) => begin(event, type),
      onPointerMove: (event: PointerEvent<HTMLButtonElement>) => move(event),
      onPointerUp: (event: PointerEvent<HTMLButtonElement>) => move(event, true),
      onPointerCancel: release, onLostPointerCapture: release,
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
        if (!edited || gesture.current || event.altKey || event.metaKey || event.ctrlKey) return
        const step = EMU_CM * (event.shiftKey ? .5 : .05)
        const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0
        const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0
        if (dx || dy) {
          event.preventDefault()
          commit(updateFrame(frame, edited, type, dx, dy))
        }
      },
    }
  }

  function travel(direction: "undo" | "redo") {
    if (gesture.current) return
    setField(null)
    setError(false)
    setBatchError("")
    setSummary("")
    setDraft(revision(draft, direction))
  }

  const focus = shapes.find(({ frame: entry }) => entry.anchor === active)!
  return <DialogContent id={dialog} className="studio-shell studio-positions" data-testid="slide-box-dialog" showCloseButton={false}
    onEscapeKeyDown={event => {
      if (!gesture.current && !field) return
      event.preventDefault()
      if (gesture.current) release()
      else setField(null)
    }}
    onPaste={event => event.stopPropagation()}
    onDrop={event => { event.preventDefault(); event.stopPropagation() }}
    onDragEnter={event => { event.preventDefault(); event.stopPropagation() }}
    onDragOver={event => { event.preventDefault(); event.stopPropagation() }}
    onKeyDown={event => {
      event.stopPropagation()
      if (event.metaKey || event.ctrlKey) {
        const key = event.key.toLowerCase()
        if (key === "s") { event.preventDefault(); apply() }
        if (!field && (key === "z" || key === "y")) {
          event.preventDefault()
          travel(key === "y" || event.shiftKey ? "redo" : "undo")
        }
      }
    }}>
    <div className="studio-head">
      <DialogTitle><Move />{t("frameTitle")}</DialogTitle>
      <button type="button" disabled={!draft.undo.length || !edited} aria-label={t("undo")} title={t("undo")} onClick={() => travel("undo")}><Undo2 /></button>
      <button type="button" disabled={!draft.redo.length || !edited} aria-label={t("redo")} title={t("redo")} onClick={() => travel("redo")}><Redo2 /></button>
      <button type="button" aria-label={t("close")} onClick={cancel}><X /></button>
    </div>
    <div className="slide-box-body">
      <DialogDescription className="studio-caption">{group ? a("info") : t("frameInfo")}</DialogDescription>
      <div className="slide-box-columns">
        <div className="slide-box-surface">
          <div ref={board} role="group" data-testid="slide-box-board" aria-label={t("frameDiagram")}
            className="slide-box-paper" data-multi={group ? "" : undefined} style={{
              aspectRatio: frame.width + "/" + frame.height,
              maxWidth: 62 * frame.width / frame.height + "svh",
            }}>
            {(group ? frame.arrangement?.fixed : frame.arrangement?.photos?.map(p => p.box))?.map((box, i) =>
              <span key={i} className="slide-arrange-fixed" aria-hidden style={bounds(frame, box)} />)}
            {shapes.map(({ frame: f, text, tag }) => {
              const selected = group ? group.includes(f.anchor) : f.anchor === active
              const pos = !group && selected ? visible : draft.design.slideBoxes?.get(f.anchor) ?? f.box
              const name = !group && selected ? t("frameMove", { id: f.id }) : (group ? tag : f.id) + " · " + (text || f.name)
              return <button type="button" className="slide-box-object" data-anchor={f.anchor} key={f.anchor}
                style={bounds(f, pos)} title={name} aria-label={name} aria-pressed={selected}
                disabled={!edited} {...(group ? { onClick: () => toggle(f.anchor) }
                  : selected ? controls("move") : { onClick: () => { setActive(f.anchor); setError(false) } })}>
                {group && <span aria-hidden className="slide-arrange-index">{tag}</span>}
                <bdi>{text}</bdi>
              </button>
            })}
            {!group && <button type="button" className="slide-box-corner" aria-label={t("frameResize", { id: frame.id })}
              data-testid="slide-box-resize" disabled={!edited}
              style={{ left: 100 * (visible.x + visible.w) / frame.width + "%", top: 100 * (visible.y + visible.h) / frame.height + "%" }}
              {...controls("resize")}><Maximize2 /></button>}
          </div>
          <div className="slide-box-dimensions"><span>{t("frameDiagram")}</span>
            <bdi dir="ltr">{cm(frame.width)} × {cm(frame.height)} cm</bdi>
          </div>
          <p className="studio-caption">{group ? a("help") : t("frameHelp")}</p>
        </div>
        <div className="slide-box-settings">
          {eligible && <button type="button" className="slide-arrange-toggle" data-testid="slide-arrange-toggle"
            aria-pressed={!!group} disabled={!edited || Boolean(drag) || error}
            onClick={() => choose(group ? null : [active])}>
            <ListChecks aria-hidden />{a("title")}
          </button>}
          {group ? <>
            <div className="slide-arrange-list" role="group" aria-label={a("boxes")}>
              {shapes.map(({ frame: f, text, tag }) => <label key={f.anchor}>
                <input type="checkbox" checked={group.includes(f.anchor)} data-testid={"slide-check-" + f.anchor}
                  onChange={() => toggle(f.anchor)} />
                <bdi dir="ltr">{tag}</bdi><bdi>{text || f.name}</bdi>
              </label>)}
            </div>
            <div className="slide-arrange-count">
              <span role="status">{a("selected", { count: group.length, total: shapes.length })}</span>
              <button type="button" onClick={() => choose(group.length === shapes.length ? [] : shapes.map(s => s.frame.anchor))}>
                {a(group.length === shapes.length ? "clear" : "all")}
              </button>
            </div>
            <span>{a("align")}</span>
            <div className="slide-arrange-guides">
              {guides.map(([value, , Icon]) => <button type="button" key={value} disabled={group.length < 2}
                aria-label={a(value)} title={a(value)} data-testid={"slide-arrange-" + value}
                onClick={() => arrange(value)}><Icon aria-hidden />{a(value)}</button>)}
            </div>
            <span>{a("spread")}</span>
            <div className="slide-arrange-distribute">
              {(["horizontal", "vertical"] as const).map(value => <button type="button" key={value}
                data-testid={"slide-arrange-" + value} disabled={group.length < 3} onClick={() => arrange(value)}>
                {value === "horizontal" ? <Columns3 aria-hidden /> : <Rows3 aria-hidden />}{a(value)}
              </button>)}
            </div>
            {batchError && <p className="studio-error" role="alert">{batchError}</p>}
            <p className="studio-caption" role="status" aria-atomic>{summary}</p>
          </> : <>
            <label>{t("frameBox")}
              <select data-testid="slide-box-list" value={active} disabled={!edited}
                onChange={event => { setError(false); setActive(Number(event.target.value)) }}>
                {shapes.map(({ frame: f, text }) => <option key={f.anchor} value={f.anchor}>{f.id} · {text || f.name}</option>)}
              </select>
            </label>
            <p className="slide-box-text" dir="auto">{focus.text || frame.name}</p>
            <div className="slide-box-coordinates">
              {axes.map(([key, label]) => <label key={key}>
                {t(label)}
                <input autoComplete="off" type="text" dir="ltr" inputMode="decimal" maxLength={12}
                  data-testid={"slide-box-" + key} aria-invalid={field?.field === key && !edited}
                  value={field?.field === key ? field.value : cm(visible[key])}
                  disabled={!edited && field?.field !== key}
                  onChange={event => { setError(false); setField({ field: key, value: event.currentTarget.value }) }}
                  onBlur={() => { if (field?.field === key && edited) commit(edited) }}
                  onKeyDown={event => {
                    if (event.key === "Enter" && !event.nativeEvent.isComposing && field && edited) {
                      event.preventDefault()
                      commit(edited)
                    }
                  }} />
              </label>)}
            </div>
            <span>{t("frameAlign")}</span>
            <div className="slide-box-guides">
              {guides.map(([value, title, Icon]) => <button type="button" aria-label={t(title)} title={t(title)} key={value}
                data-testid={"slide-align-" + value} disabled={!edited}
                onClick={() => commit(anchorFrame(frame, current, value))}><Icon /></button>)}
            </div>
            <button type="button" className="slide-box-reset" disabled={!field && equalBox(current, frame.box)}
              onClick={() => commit(frame.box)}><RotateCcw />{t("frameRestore")}</button>
            {!edited || error ? <p className="studio-error" role="alert">{t(error ? "errorLimit" : "frameInvalid")}</p> :
              !covered && conflicts > 0 && <p role="status" className="studio-caption">{t("frameConflict", { count: conflicts })}</p>}
            {!eligible && shapes.length > 1 && <p className="studio-caption">{a("unknown")}</p>}
          </>}
          {covered && <p role="alert" className="studio-error">{picture("covered", { id: covered.frame.id })}</p>}
        </div>
      </div>
    </div>
    <div className="studio-bottom">
      <button type="button" onClick={cancel}>{t("chartCancel")}</button>
      <button type="button" className="studio-primary" data-testid="slide-box-apply" onClick={apply}
        disabled={!edited || Boolean(drag || covered) || !modified || error || Boolean(batchError)}>{t("frameApply")}</button>
    </div>
  </DialogContent>
}
