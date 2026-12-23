"use client"

import { useEffect, useRef, useState } from "react"
import { ImagePlus, Trash2, X } from "lucide-react"
import { useTranslations } from "next-intl"
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogTrigger } from "@/components/ui/dialog"
import { effectiveText, type Review } from "@/lib/documents/history"
import { DocumentProblem, type TextBlock, type WordPhoto } from "@/lib/documents/model"
import { changeWordImage, prepareWordPhoto, wordImageMaxWidth } from "@/lib/documents/word-image"
import { LocalPicture } from "./studio-office-picture"
import "./studio-word-image.css"

type Props = {
  index: number
  blocks: readonly TextBlock[]
  review: Review
  onChange: (state: Review) => void
}

export function StudioWordImage(props: Props) {
  const t = useTranslations("wordImage")
  const [open, setOpen] = useState(false)
  const prior = props.review.design.wordImages?.get(props.index)
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild>
      <button type="button" className="word-image-toggle" data-testid="word-image-toggle" data-added={!!prior}
        title={t(prior ? "edit" : "title")}>
        <ImagePlus aria-hidden />{prior ? t("added", { width: prior.widthMm }) : t("add")}
      </button>
    </DialogTrigger>
    {open && <ImageEditor {...props} close={() => setOpen(false)} />}
  </Dialog>
}

function ImageEditor({ index, blocks, review, onChange, close }: Props & { close: () => void }) {
  const t = useTranslations("wordImage")
  const common = useTranslations("studio")
  const [{ base, anchor }] = useState({ base: review, anchor: blocks[index] })
  const stale = base !== review || blocks[index] !== anchor
  const prior = base.design.wordImages?.get(index)
  const [source, setSource] = useState<WordPhoto | undefined>(prior?.source)
  const [alt, setAlt] = useState(prior?.alt ?? "")
  const [width, setWidth] = useState(String(prior?.widthMm ?? ""))
  const [decoded, setDecoded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const input = useRef<HTMLInputElement>(null)
  const current = useRef<AbortController | null>(null)
  const applied = useRef(false)
  const max = source && wordImageMaxWidth(anchor, source)
  const widthMm = Number(width)
  const valid = max && Number.isInteger(widthMm) && widthMm >= 1 && widthMm <= max
  const dirty = source !== prior?.source || alt !== (prior?.alt ?? "") || width !== String(prior?.widthMm ?? "")
  const ready = dirty && decoded && valid && !!alt.trim() && !stale && !busy && !error

  useEffect(() => () => current.current?.abort(), [])

  async function select(file?: File) {
    if (!file || stale || current.current) return
    const request = new AbortController()
    current.current = request
    setBusy(true)
    setError("")
    setDecoded(false)
    setSource(undefined)
    setAlt("")
    try {
      const photo = await prepareWordPhoto(file)
      if (request.signal.aborted) return
      setWidth(String(Math.min(100, wordImageMaxWidth(anchor, photo))))
      setSource(photo)
    } catch (cause) {
      if (request.signal.aborted) return
      setError(common(cause instanceof DocumentProblem && cause.code === "limit" ? "pictureLimit" : "pictureInvalid"))
    } finally {
      current.current = null
      if (!request.signal.aborted) setBusy(false)
    }
  }

  function commit(remove: boolean) {
    if (stale || busy || applied.current || (remove ? !prior : !ready || !source)) return
    try {
      const next = changeWordImage(review, blocks, index, remove ? null : { source: source!, widthMm, alt })
      applied.current = true
      onChange(next)
      close()
    } catch (cause) {
      setError(common(cause instanceof DocumentProblem && cause.code === "limit" ? "errorLimit" : "pictureInvalid"))
    }
  }

  return <DialogContent className="studio-shell word-image-dialog" showCloseButton={false} data-testid="word-image-editor"
    onInteractOutside={e => { if (dirty || busy) e.preventDefault() }}
    onPaste={e => e.stopPropagation()} onDrop={e => { e.preventDefault(); e.stopPropagation() }}
    onKeyDown={e => {
      e.stopPropagation()
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") e.preventDefault()
    }}>
    <div className="studio-head">
      <DialogTitle><ImagePlus aria-hidden />{t(prior ? "edit" : "title")}</DialogTitle>
      <button type="button" className="studio-close" onClick={close} aria-label={common("close")}><X /></button>
    </div>
    <div className="word-image-fields" aria-busy={busy}>
      <DialogDescription className="studio-caption">{t("anchor", { position: anchor.location })}</DialogDescription>
      <blockquote dir="auto">{effectiveText(anchor, index, base) || common("empty")}</blockquote>
      <input hidden ref={input} type="file" accept="image/png,image/jpeg" data-testid="word-image-file" onChange={e => {
        const file = e.currentTarget.files?.[0]
        e.currentTarget.value = ""
        void select(file)
      }} />
      {source && <div className="word-image-preview">
        <LocalPicture image={source.file} label={alt || t("preview")} onDecoded={setDecoded} />
      </div>}
      <button type="button" className="word-image-pick" disabled={busy || stale} onClick={() => input.current?.click()}>
        <ImagePlus aria-hidden />{common("pictureChoose")}
      </button>
      {!source && <p className="studio-caption">{busy ? t("checking") : common("pictureLimit")}</p>}
      {source && <>
        <label>{t("alt")}
          <input data-testid="word-image-alt" value={alt} maxLength={160} dir="auto" disabled={stale}
            autoComplete="off" placeholder={t("altHint")} onChange={e => { setAlt(e.target.value); setError("") }} />
        </label>
        <div className="word-image-size">
          <label>{t("width")}
            <input data-testid="word-image-width" type="number" inputMode="numeric" min={1} max={max}
              value={width} disabled={stale} aria-invalid={!valid} onChange={e => { setWidth(e.target.value); setError("") }} />
          </label>
          <div className="studio-caption" aria-live="polite">
            {valid && <p>{t("height", { height: Math.round(widthMm * source.height / source.width * 10) / 10 })}</p>}
            <p>{t("limit", { max: max! })}</p>
          </div>
        </div>
      </>}
      {(error || stale) && <p className="studio-error" role="alert">{stale ? t("stale") : error}</p>}
    </div>
    <div className="studio-bottom">
      {prior && <button type="button" aria-label={t("remove")} title={t("remove")} disabled={stale || busy}
        className="word-image-remove" onClick={() => commit(true)}><Trash2 /></button>}
      <button type="button" onClick={close}>{common("chartCancel")}</button>
      <button className="studio-primary" type="button" data-testid="word-image-save" onClick={() => commit(false)}
        disabled={!ready}>{t(prior ? "update" : "insert")}</button>
    </div>
  </DialogContent>
}
