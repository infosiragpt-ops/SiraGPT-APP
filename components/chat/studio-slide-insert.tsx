"use client"

import { useId, useMemo, useRef, useState } from "react"
import { ArrowBigRight, Check, Circle, Plus, RectangleHorizontal, Shapes, Type, X } from "lucide-react"
import { useTranslations } from "next-intl"
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { PensandoBars } from "@/components/pensando-bars"
import { itemPosition, slideColors, slidePresets, type ShapeColor, type ShapePreset, type SlideCanvas, type SlideItem } from "@/lib/documents/slide-item"
import { overlaps } from "@/lib/documents/slide-position"
import type { Review } from "@/lib/documents/history"
import type { SlideBox, TextBlock } from "@/lib/documents/model"
import "./studio-slide-insert.css"

function RoundedBox() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="5" /></svg>
}

const icons = { text: Type, rect: RectangleHorizontal, roundRect: RoundedBox, ellipse: Circle, rightArrow: ArrowBigRight }
const colors = Object.keys(slideColors) as ShapeColor[]
const regions = ["nw", "n", "ne", "w", "center", "e", "sw", "s", "se"] as const

type Props = {
  page: SlideCanvas
  slide: number
  review: Review
  blocks: readonly TextBlock[]
  onInsert: (item: SlideItem) => Promise<boolean>
}

function bounds(page: SlideCanvas, box: SlideBox) {
  return {
    left: box.x * 100 / page.width + "%", top: box.y * 100 / page.height + "%",
    width: box.w * 100 / page.width + "%", height: box.h * 100 / page.height + "%",
  }
}

export function StudioSlideInsert(props: Props) {
  const t = useTranslations("studio")
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  async function submit(item: SlideItem) {
    if (lock.current) return false
    setBusy(true)
    lock.current = true
    try {
      const saved = await props.onInsert(item)
      if (saved) setOpen(false)
      return saved
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return <Dialog open={open} onOpenChange={next => { if (!lock.current) setOpen(next) }}>
    <DialogTrigger asChild>
      <button type="button" className="slide-box-trigger" data-testid="slide-insert-open"><Plus />{t("insertItem")}</button>
    </DialogTrigger>
    {open && <InsertEditor {...props} onInsert={submit} busy={busy} close={() => setOpen(false)} />}
  </Dialog>
}

function InsertEditor({ page, slide, review, blocks, close, onInsert, busy }: Props & { busy: boolean; close: () => void }) {
  const t = useTranslations("studio")
  const picture = useTranslations("slidePhoto")
  const [text, setText] = useState("")
  const [preset, setPreset] = useState<ShapePreset>("roundRect")
  const [size, setSize] = useState(20)
  const [color, setColor] = useState<ShapeColor>("blue")
  const [slot, setSlot] = useState<number>()
  const [error, setError] = useState(false)
  const [rejected, setRejected] = useState(false)
  const notice = useId()
  const label = useRef<HTMLInputElement>(null)
  const existing = useMemo(() => {
    const shapes = blocks.flatMap((b, i) => b.slide === slide && b.frame?.anchor === i
      ? [{ id: b.frame.id, text: review.value.get(i) ?? b.text, box: review.design.slideBoxes?.get(i) ?? b.frame.box }] : [])
    const scene = blocks.find(b => b.slide === slide && b.frame?.arrangement)?.frame?.arrangement
    for (const photo of scene?.photos ?? []) shapes.push({ id: photo.id, text: photo.alt, box: photo.box })
    return shapes
  }, [blocks, slide, review.value, review.design.slideBoxes])
  const position = useMemo(() => itemPosition(page, preset, existing.map(item => item.box), slot), [page, preset, existing, slot])
  const box = position.box
  const conflicts = existing.filter(i => overlaps(i.box, box)).length
  const ink = "#" + slideColors[color]
  const invalid = rejected || text.length > 260 || /[\r\n\t]/.test(text)
  const valid = !invalid && !!text.trim()
  const em = size * 12700
  const width = box.w * (preset === "rightArrow" || preset === "ellipse" ? .62 : .92)
  // A hint only. The viewer's fonts, line breaks and autofit can change the result.
  const lines = Math.max(1, Math.floor(box.h / (em * 1.25)))
  const crowded = text.length * em * .58 > width * lines
  const save = async () => {
    if (!valid || busy) return
    setError(false)
    const scene = blocks.find(b => b.slide === slide && b.frame?.arrangement)?.frame?.arrangement
    const caption = scene?.photos?.some(photo => overlaps(photo.box, box))
    if (caption && !window.confirm(picture("caption"))) return
    if (!await onInsert({ box, preset, text, color, size, caption: caption || undefined })) setError(true)
  }
  return <DialogContent className="studio-shell studio-positions studio-inserts" data-testid="slide-insert-dialog"
    showCloseButton={false} onOpenAutoFocus={event => { event.preventDefault(); label.current?.focus({ preventScroll: true }) }}
    onInteractOutside={event => { if (text.trim() || busy) event.preventDefault() }}
    onPaste={event => event.stopPropagation()}
    onDrop={event => { event.preventDefault(); event.stopPropagation() }}
    onDragOver={event => { event.preventDefault(); event.stopPropagation() }}
    onKeyDown={event => {
      event.stopPropagation()
      if (!event.nativeEvent.isComposing && ((event.key === "Enter" && event.target === label.current) ||
        ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s"))) {
        event.preventDefault()
        void save()
      }
    }}>
    <div className="studio-head">
      <DialogTitle><Shapes />{t("itemTitle")}</DialogTitle>
      <button type="button" aria-label={t("close")} disabled={busy} onClick={close}><X /></button>
    </div>
    <div className="slide-box-body">
      <DialogDescription className="studio-caption">{t("itemHint")}</DialogDescription>
      <div className="slide-box-columns">
        <div className="slide-box-surface">
          <div className="item-presets" role="group" aria-label={t("itemType")}>
            {slidePresets.map(kind => {
              const Icon = icons[kind]
              const name = t("itemKind_" + kind)
              return <button key={kind} type="button" aria-label={name} title={name} data-testid={"slide-insert-kind-" + kind}
                aria-pressed={kind === preset} disabled={busy} onClick={() => { setError(false); setPreset(kind) }}>
                <Icon /><span>{name}</span>
              </button>
            })}
          </div>
          <div className="slide-box-paper item-paper" data-testid="slide-insert-preview" style={{
            aspectRatio: page.width + "/" + page.height, maxWidth: 50 * page.width / page.height + "svh",
          }}>
            {existing.map(shape => <span className="item-ghost" key={shape.id} style={bounds(page, shape.box)}
              aria-hidden="true"><bdi>{shape.text}</bdi></span>)}
            <span className="item-sample" aria-hidden="true" data-preset={preset} style={{
              ...bounds(page, box), fontSize: "clamp(9px, " + size * 12700 * 100 / page.width + "cqw, 38px)",
              background: preset === "text" ? "transparent" : ink, color: preset === "text" ? ink : "#fff",
            }}><bdi>{text.slice(0, 260) || t("itemKind_" + preset)}</bdi></span>
          </div>
          <div className="slide-box-dimensions"><span>{t("frameDiagram")}</span><bdi>{t("itemSlot_" + regions[position.slot])}</bdi></div>
          {conflicts > 0 && <p role="status" className="studio-caption">{t("frameConflict", { count: conflicts })}</p>}
        </div>
        <div className="slide-box-settings">
          <label>{t("itemText")}
            <input ref={label} data-testid="slide-insert-text" type="text" dir="auto" autoComplete="off" aria-invalid={invalid}
              aria-describedby={invalid || crowded ? notice : undefined}
              placeholder={t("itemPlaceholder")} value={text} disabled={busy}
              onPaste={e => {
                if (/[\r\n\t]/.test(e.clipboardData.getData("text/plain"))) {
                  e.preventDefault()
                  setRejected(true)
                }
              }}
              onChange={e => { setError(false); setRejected(false); setText(e.target.value) }} />
          </label>
          {invalid ? <div role="alert" id={notice} className="studio-error">
            {t(rejected ? "itemPlain" : "itemLength")}
            {rejected && <button type="button" onClick={() => { setRejected(false); label.current?.focus() }}>{t("itemKeep")}</button>}
          </div>
            : crowded && <p role="status" id={notice} className="studio-caption">{t("itemCrowded")}</p>}
          <fieldset className="item-colors" disabled={busy}>
            <legend>{preset === "text" ? t("itemInk") : t("itemFill")}</legend>
            {colors.map(key => <button type="button" key={key} onClick={() => setColor(key)} data-testid={"slide-ink-" + key}
              aria-label={t("itemColor_" + key)} title={t("itemColor_" + key)} aria-pressed={color === key}>
              <span style={{ background: "#" + slideColors[key] }}>{color === key && <Check />}</span>
            </button>)}
          </fieldset>
          <div className="item-layout">
            <fieldset className="item-placement" disabled={busy}>
              <legend>{t("itemPlace")}</legend>
              {regions.map((key, index) => <button key={key} type="button" data-testid={"slide-slot-" + key}
                aria-label={t("itemSlot_" + key)} title={t("itemSlot_" + key)} aria-pressed={index === position.slot}
                onClick={() => setSlot(index)}><span /></button>)}
            </fieldset>
            <label>{t("itemSize")}
              <select data-testid="slide-insert-size" value={size} disabled={busy} onChange={e => setSize(Number(e.target.value))}>
                {[12, 16, 18, 20, 24, 28, 32, 36, 40, 48, 54, 60].map(n => <option value={n} key={n}>{n} pt</option>)}
              </select>
            </label>
          </div>
          {error && <p className="studio-error" role="alert">{t("errorItem")}</p>}
        </div>
      </div>
    </div>
    <div className="studio-bottom">
      <button type="button" onClick={close} disabled={busy}>{t("chartCancel")}</button>
      <button type="button" className="studio-primary" disabled={!valid || busy} data-testid="slide-insert-save" onClick={() => void save()}>
        {busy ? <><PensandoBars size={16} />{t("inserting")}</> : <><Plus />{t("insertItem")}</>}
      </button>
    </div>
  </DialogContent>
}
