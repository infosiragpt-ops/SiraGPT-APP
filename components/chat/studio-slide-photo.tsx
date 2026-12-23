"use client"

import { useEffect, useId, useMemo, useRef, useState, type PointerEvent } from "react"
import { Check, ImagePlus, X } from "lucide-react"
import { useTranslations } from "next-intl"
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { PensandoBars } from "@/components/pensando-bars"
import type { Review } from "@/lib/documents/history"
import type { EditableCopy, SlideBox } from "@/lib/documents/model"
import { changesPhotoFrame, photoObstacles, photoPosition, photoScene, photoSize, validatePhoto, type PhotoScene, type SlidePhotoChange } from "@/lib/documents/slide-photo"
import { EMU_CM, MIN_EDGE, overlaps, updateFrame } from "@/lib/documents/slide-position"
import { LocalPicture } from "./studio-office-picture"
import "./studio-slide-photo.css"

type Props = {
  doc: EditableCopy
  slide: number
  review: Review
  onSave: (request: SlidePhotoChange) => Promise<boolean>
}

type ImageState = { file: Blob; width: number; height: number }
type Gesture = { id: number; x: number; y: number; rect: DOMRect; box: SlideBox }
const percent = (value: number, span: number) => span ? Math.round(100 * value / span) : 0
const cm = (value: number) => (value / EMU_CM).toFixed(2)

export function StudioSlidePhoto({ doc, slide, review, onSave }: Props) {
  const t = useTranslations("slidePhoto")
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const busy = useRef(false)
  const scene = useMemo(() => photoScene(doc.blocks, slide, review), [doc, slide, review])
  if (!scene || !doc.editPhoto) return null
  async function save(change: SlidePhotoChange) {
    if (busy.current) return false
    busy.current = true
    setSaving(true)
    try {
      const ok = await onSave(change)
      if (ok) setOpen(false)
      return ok
    } finally {
      busy.current = false
      setSaving(false)
    }
  }
  return <Dialog open={open} onOpenChange={next => { if (!busy.current) setOpen(next) }}>
    <DialogTrigger asChild>
      <button type="button" className="slide-box-trigger" data-testid="slide-photo-open"><ImagePlus aria-hidden />
        {scene.photos.length ? t("photos", { count: scene.photos.length }) : t("add")}
      </button>
    </DialogTrigger>
    {open && <PhotoEditor scene={scene} getBytes={doc.presentationBytes} save={save} saving={saving} close={() => setOpen(false)} />}
  </Dialog>
}

function PhotoEditor({ scene, getBytes, save, saving, close }: {
  scene: PhotoScene; getBytes?: () => ArrayBuffer; save: Props["onSave"]; saving: boolean; close: () => void
}) {
  const t = useTranslations("slidePhoto")
  const studio = useTranslations("studio")
  const { page, photos } = scene
  const nameId = useId()
  const conflictId = useId()
  const [id, setId] = useState(photos[0]?.id ?? "")
  const target = photos.find(p => p.id === id)
  const [file, setFile] = useState<File>()
  const [photo, setPhoto] = useState<ImageState>()
  const [rendered, setRendered] = useState(false)
  const [alt, setAlt] = useState(target?.alt ?? "")
  const [box, setBox] = useState<SlideBox>()
  const [error, setError] = useState<"invalid" | "failed">()
  const drag = useRef<Gesture | null>(null)
  const obstacles = useMemo(() => photoObstacles(scene, target), [scene, target])
  useEffect(() => {
    let active = true
    async function open() {
      if (!file && !target) return
      const { decodePicture } = await import("@/lib/documents/office-picture")
      let input: Blob | undefined = file
      if (target && getBytes) {
        const { listSlidePictures } = await import("@/lib/documents/slide-picture")
        const entries = await listSlidePictures(getBytes())
        input = entries.find(p => p.part === scene.part && p.id === target.id)?.preview
      }
      if (!input) throw new Error()
      const { width, height } = await decodePicture(input)
      if (!active) return
      const size = photoSize(page, { width, height }, 100)
      if (!size || target && Math.abs(target.box.w * height - target.box.h * width) > width + height) throw new Error()
      const placement = target?.box ?? photoPosition(page, { width, height }, obstacles) ??
        { x: 0, y: 0, ...(photoSize(page, { width, height }, 36) ?? size) }
      setPhoto({ file: input, width, height })
      setBox(placement)
    }
    void open().catch(() => { if (active) setError("invalid") })
    return () => { active = false }
  }, [file, getBytes, target, page, scene.part, obstacles])
  function select(next = "", upload?: File) {
    drag.current = null
    setError(undefined)
    setPhoto(undefined)
    setRendered(false)
    setBox(undefined)
    setId(next)
    setFile(upload)
    // Keep a description drafted before choosing a file or after a rejected upload.
    if (id || next || !upload || photo) setAlt(photos.find(p => p.id === next)?.alt ?? "")
  }
  const loading = !!(file || target) && !photo && !error
  const placing = box && changesPhotoFrame(box, target)
  const conflict = placing && obstacles.some(other => overlaps(box, other))
  const dirty = placing || alt.trim() !== target?.alt
  const action: SlidePhotoChange | undefined = photo && box && dirty ?
    { kind: "photo", box, alt: alt.trim(), ...(target ? { target } : { file: photo.file }) } : undefined
  let valid = rendered && !!action && alt.length <= 240
  if (action) try { validatePhoto(scene, action) } catch { valid = false }
  async function submit() {
    if (!valid || !action || saving) return
    setError(undefined)
    if (!await save(action)) setError("failed")
  }
  function position(next: SlideBox) {
    setError(undefined)
    setBox(next)
  }
  function move(event: PointerEvent<HTMLButtonElement>) {
    const start = drag.current
    if (!start || start.id !== event.pointerId) return
    position(updateFrame(page, start.box, "move", (event.clientX - start.x) * page.width / start.rect.width,
      (event.clientY - start.y) * page.height / start.rect.height))
  }
  const bounds = ({ x, y, w, h }: SlideBox) => ({
    left: 100 * x / page.width + "%", top: 100 * y / page.height + "%",
    width: 100 * w / page.width + "%", height: 100 * h / page.height + "%",
  })
  const max = photo && photoSize(page, photo, 100)
  const size = box && max ? Math.max(percent(box.w, max.w), percent(box.h, max.h)) : 0
  const minimum = max ? Math.ceil(100 * MIN_EDGE / Math.min(max.w, max.h)) : 1
  return <DialogContent className="studio-shell studio-positions studio-photos" data-testid="slide-photo-dialog"
    showCloseButton={false} onInteractOutside={event => { if (dirty || saving) event.preventDefault() }}
    onPaste={event => event.stopPropagation()} onDrop={event => { event.preventDefault(); event.stopPropagation() }}
    onDragOver={event => { event.preventDefault(); event.stopPropagation() }}
    onKeyDown={event => {
      event.stopPropagation()
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault()
        void submit()
      }
    }}>
    <div className="studio-head">
      <DialogTitle><ImagePlus aria-hidden />{t("title")}</DialogTitle>
      <button type="button" aria-label={studio("close")} disabled={saving} onClick={close}><X /></button>
    </div>
    <div className="slide-box-body">
      <DialogDescription className="studio-caption">{t("hint")}</DialogDescription>
      <div className="slide-box-columns">
        <div className="slide-box-surface">
          <div role="group" aria-label={t("diagram")} data-testid="slide-photo-board" className="slide-box-paper item-paper"
            style={{ aspectRatio: page.width + "/" + page.height, maxWidth: 48 * page.width / page.height + "svh" }}>
            {scene.texts.map(({ text, box }, i) =>
              <span key={i} className="item-ghost" aria-hidden="true" style={bounds(box)}><bdi>{text}</bdi></span>)}
            {scene.fixed.map((other, i) => other !== target?.box &&
              <span key={i} className="photo-reserved" aria-hidden="true" style={bounds(other)} />)}
            {photo && box && <button type="button" className="photo-frame" data-testid="slide-photo-frame"
              disabled={saving} style={bounds(box)} aria-label={t("move")} data-overlap={!!conflict}
              aria-describedby={conflict ? conflictId : undefined}
              onPointerDown={event => {
                if (event.button !== 0 || !event.isPrimary) return
                const rect = event.currentTarget.parentElement!.getBoundingClientRect()
                if (!rect.width || !rect.height) return
                event.currentTarget.focus({ preventScroll: true })
                event.currentTarget.setPointerCapture(event.pointerId)
                drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, rect, box }
              }}
              onPointerMove={move} onPointerUp={move} onLostPointerCapture={() => { drag.current = null }}
              onKeyDown={event => {
                if (event.altKey || event.metaKey || event.ctrlKey) return
                const step = EMU_CM * (event.shiftKey ? .5 : .05)
                const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0
                const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0
                if (dx || dy) {
                  event.preventDefault()
                  position(updateFrame(page, box, "move", dx, dy))
                }
              }}>
              <LocalPicture image={photo.file} label={alt} onDecoded={setRendered} />
            </button>}
          </div>
          <div className="slide-box-dimensions"><span>{t("diagram")}</span>
            {box && <bdi dir="ltr">{cm(box.w)} × {cm(box.h)} cm</bdi>}
          </div>
          <p className="studio-caption">{t("help")}</p>
        </div>
        <div className="slide-box-settings">
          {!!photos.length && <label>{t("choose")}
            <select value={id} data-testid="slide-photo-choice" disabled={saving} onChange={event => select(event.currentTarget.value)}>
              {!scene.full && <option value="">{t("add")}</option>}
              {photos.map(p => <option key={p.id} value={p.id}>#{p.id} · {p.alt.slice(0, 56) || t("photo")}</option>)}
            </select>
          </label>}
          {!target && <label>{t("file")}
            <span className="slide-photo-picker">
              <span aria-hidden="true">{studio(file ? "pictureAnother" : "pictureChoose")}</span>
              {file && <bdi id={nameId} title={file.name}>{file.name}</bdi>}
              <input type="file" accept="image/png,image/jpeg" data-testid="slide-photo-file" disabled={saving}
                aria-label={studio(file ? "pictureAnother" : "pictureChoose")} aria-describedby={file ? nameId : undefined}
                onChange={event => select("", event.currentTarget.files?.[0])} />
            </span>
          </label>}
          <label>{t("alt")}
            <input type="text" required value={alt} data-testid="slide-photo-alt" disabled={saving}
              placeholder={t("describe")} aria-invalid={alt.length > 240}
              onChange={event => { setAlt(event.currentTarget.value); if (photo) setError(undefined) }} />
          </label>
          {alt.length > 240 && <p role="alert" className="studio-error">{t("length")}</p>}
          {photo && box && <>
            <label>{t("size")} · {size}%
              <input type="range" min={minimum} max={100} value={Math.max(minimum, size)} disabled={saving}
                data-testid="slide-photo-size" aria-valuetext={cm(box.w) + " × " + cm(box.h) + " cm"}
                onChange={event => {
                  const fitted = photoSize(page, photo, event.currentTarget.valueAsNumber)
                  if (fitted) position(updateFrame(page, { ...box, ...fitted }, "move", 0, 0))
                }} />
            </label>
            {(["x", "y"] as const).map(axis => {
              const available = axis === "x" ? page.width - box.w : page.height - box.h
              return <label key={axis}>{studio(axis === "x" ? "frameX" : "frameY")} · {cm(box[axis])}
                <input type="range" min={0} max={100} disabled={!available || saving} value={percent(box[axis], available)}
                  aria-valuetext={cm(box[axis]) + " cm"} data-testid={"slide-photo-" + axis}
                  onChange={event => position({ ...box, [axis]: Math.round(available * event.currentTarget.valueAsNumber / 100) })} />
              </label>
            })}
          </>}
          {loading && <p className="studio-caption" role="status">{t("checking")}</p>}
          {conflict && <p id={conflictId} className="studio-error" role="alert">{t("overlap")}</p>}
          {error && <p className="studio-error" role="alert">{t(error)}</p>}
        </div>
      </div>
    </div>
    <div className="studio-bottom">
      <button type="button" onClick={close} disabled={saving}>{studio("chartCancel")}</button>
      <button type="button" className="studio-primary" data-testid="slide-photo-save" disabled={!valid || saving}
        onClick={() => void submit()}>
        {saving ? <PensandoBars size={16} /> : <Check aria-hidden />}{target ? t("apply") : t("add")}
      </button>
    </div>
  </DialogContent>
}
