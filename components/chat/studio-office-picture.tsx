"use client"

import { useEffect, useRef, useState } from "react"
import { ChevronLeft, ChevronRight, FileImage, ImagePlus, Replace, X } from "lucide-react"
import { useTranslations } from "next-intl"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { PensandoBars } from "@/components/pensando-bars"
import { DocumentProblem, requireValue, type EditableCopy } from "@/lib/documents/model"
import type { WordPicture } from "@/lib/documents/word-picture"
import type { SlidePicture } from "@/lib/documents/slide-picture"
import { openDocument, resultFile } from "@/lib/documents/studio"
import "./studio-office-picture.css"

type Picture = WordPicture | SlidePicture
export type CopyFocus = { index: number; notice?: string }

function wordPart(target: WordPicture) {
  return target.part.match(/(\d+)\.xml$/)?.[1]
}

// Re-select the text in the same paragraph when possible. The paragraph
// number is native to its XML part, unrelated to Word's visual pagination.
function targetIndex(copy: EditableCopy, target: Picture) {
  if ("slide" in target) return copy.slides?.[target.slide] ?? 0
  const kind = target.scope === "body" ? "paragraph" : target.scope
  const part = wordPart(target)
  const location = (part ? part + " · " : "") + (target.paragraph + 1)
  return Math.max(0, copy.blocks.findIndex(block => block.kind === kind && block.location === location))
}

type Props = {
  format: "pptx" | "docx"
  sourceName: string
  materialize: () => Promise<ArrayBuffer>
  onEdit: (file: File, copy: EditableCopy, focus: CopyFocus) => void
  onClose: () => void
}

type Source = { bytes: ArrayBuffer; pictures: readonly Picture[] }
type Phase = "list" | "check" | "create" | ""

function problem(cause: unknown, phase: Phase) {
  if (cause instanceof DocumentProblem) {
    if (cause.code === "limit") return phase === "check" ? "pictureLimit" : "errorLimit"
    if (phase === "create" && cause.code === "noContent") return "pictureSame"
    if (cause.code === "verify") return "errorVerify"
    if (cause.code === "protected") return "errorProtected"
  }
  return phase === "check" ? "pictureInvalid" : phase === "list" ? "pictureNone" : "errorVerify"
}

/** Only render the two selected, checked embedded bitmaps. A list of 100
 * full-size image decoders could otherwise exhaust a small device's memory. */
export function LocalPicture({ image, label, onDecoded }: { image: Blob; label: string; onDecoded?: (ok: boolean) => void }) {
  const ref = useRef<HTMLImageElement>(null)
  const [failed, setFailed] = useState<Blob>()
  const t = useTranslations("studio")
  useEffect(() => {
    const node = ref.current
    if (!node) return
    const url = URL.createObjectURL(image)
    function done() { onDecoded?.(true) }
    function error() { setFailed(image); onDecoded?.(false) }
    node.addEventListener("load", done)
    node.addEventListener("error", error)
    node.src = url
    return () => {
      node.removeEventListener("load", done)
      node.removeEventListener("error", error)
      node.removeAttribute("src")
      URL.revokeObjectURL(url)
    }
  }, [image, onDecoded])
  return <>
    {/* A file validated locally should never go through an image proxy. */}
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img ref={ref} alt={label} hidden={image === failed} />
    {image === failed && <span role="alert">{t("pictureInvalid")}</span>}
  </>
}

export function StudioOfficePicture({ format, sourceName, materialize, onClose, onEdit }: Props) {
  const t = useTranslations("studio")
  const snapshot = useRef(materialize)
  const [source, setSource] = useState<Source>()
  const [phase, setPhase] = useState<Phase>("list")
  const [error, setError] = useState("")
  const [index, setIndex] = useState(0)
  const [originalReady, setOriginalReady] = useState(false)
  const [decoded, setDecoded] = useState(false)
  const [replacement, setReplacement] = useState<File>()
  const picker = useRef<HTMLInputElement>(null)
  const working = useRef(false)
  const mounted = useRef(false)
  const current = source?.pictures[index]
  const ready = current && originalReady && replacement && decoded && !phase

  useEffect(() => {
    mounted.current = true
    let active = true
    async function load() {
      try {
        const list = format === "pptx" ? (await import("@/lib/documents/slide-picture")).listSlidePictures
          : (await import("@/lib/documents/word-picture")).listWordPictures
        if (!active) return
        const bytes = await snapshot.current()
        if (!active) return
        const pictures = await list(bytes)
        if (!active) return
        if (pictures.length === 0) setError("pictureNone")
        else setSource({ bytes, pictures })
      } catch (cause) {
        if (active) setError(problem(cause, "list"))
      } finally {
        if (active) setPhase("")
      }
    }
    void load()
    return () => { mounted.current = active = false }
  }, [format])

  function close() {
    if (!working.current) onClose()
  }
  function select(i: number) {
    if (working.current || index === i || !source?.pictures[i]) return
    setOriginalReady(false)
    setIndex(i)
    setError("")
  }
  function clear() {
    setReplacement(undefined)
    setDecoded(false)
    setError("")
  }
  async function check(file?: File, multiple = false) {
    if (working.current || !current || !file) return
    working.current = true
    clear()
    setPhase("check")
    try {
      requireValue(!multiple && /\.(png|jpe?g)$/i.test(file.name), "invalid")
      const { validatePicture } = await import("@/lib/documents/office-picture")
      await validatePicture(file)
      if (mounted.current) setReplacement(file)
    } catch (cause) {
      if (mounted.current) setError(problem(cause, "check"))
    } finally {
      working.current = false
      if (mounted.current) setPhase("")
    }
  }
  async function apply() {
    if (!source || !current || !replacement || !ready || working.current) return
    working.current = true
    setPhase("create")
    setError("")
    try {
      const blob = "slide" in current
        ? await (await import("@/lib/documents/slide-picture")).replaceSlidePicture(source.bytes, current, replacement)
        : await (await import("@/lib/documents/word-picture")).replaceWordPicture(source.bytes, current, replacement)
      if (!mounted.current) return
      const file = resultFile(blob, sourceName, format, true)
      const copy = await openDocument(file)
      requireValue(format === "pptx" ? copy.presentationBytes : copy.wordPictureBytes, "verify")
      const notice = "slide" in current ? t("pictureChanged", { n: current.slide + 1 })
        : t("pictureWordChanged", { location: location(current) })
      if (mounted.current) onEdit(file, copy, { index: targetIndex(copy, current), notice })
    } catch (cause) {
      if (mounted.current) setError(problem(cause, "create"))
    } finally {
      working.current = false
      if (mounted.current) setPhase("")
    }
  }

  const count = source?.pictures.length ?? 0
  function location(picture: Picture) {
    if ("slide" in picture) return t("pictureBefore", { slide: picture.slide + 1 })
    const paragraph = t("pictureParagraph", { n: picture.paragraph + 1 })
    if (picture.scope === "body") return paragraph
    const part = wordPart(picture)
    return t(picture.scope) + (part ? " " + part : "") + " · " + paragraph
  }
  function choice(picture: Picture, i: number) {
    const name = picture.name || t("pictureNumber", { n: i + 1 })
    return "slide" in picture ? t("pictureOption", { n: picture.slide + 1, position: i + 1, name })
      : location(picture) + " · " + name
  }
  function effect(picture: Picture) {
    const position = index + 1
    if ("slide" in picture) return t("pictureOnly", { slide: picture.slide + 1, position })
    if (picture.scope === "header") return t("pictureHeader", { position })
    if (picture.scope === "footer") return t("pictureFooter", { position })
    return t("pictureWordOnly", { position, n: picture.paragraph + 1 })
  }
  return (
    <Dialog open onOpenChange={open => { if (!open) close() }}>
      <DialogContent className="studio-shell studio-picture" showCloseButton={false} data-testid={format === "pptx" ? "studio-slide-picture" : "studio-word-picture"}
        onKeyDown={e => {
          e.stopPropagation()
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") e.preventDefault()
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); void apply() }
        }}
        onDragEnter={e => e.stopPropagation()} onDragOver={e => { e.stopPropagation(); e.preventDefault() }}
        onDrop={e => {
          e.preventDefault()
          e.stopPropagation()
          void check(e.dataTransfer.files[0], e.dataTransfer.files.length > 1)
        }}>
        <div className="studio-head">
          <DialogTitle><FileImage />{t("pictureTitle")}</DialogTitle>
          <button type="button" aria-label={t("close")} onClick={close} disabled={!!phase && phase !== "list"}><X /></button>
        </div>
        <div className="picture-scroll">
          <DialogDescription>{t("pictureIntro", { file: sourceName })}</DialogDescription>
          {current && source && <>
            <div className="picture-select">
              <button type="button" aria-label={t("picturePrevious")} disabled={!!phase || !index}
                onClick={() => select(index - 1)}><ChevronLeft /></button>
              <select aria-label={t(format === "pptx" ? "pictureTarget" : "pictureWordTarget")} value={index} disabled={!!phase}
                onChange={event => select(Number(event.target.value))}>
                {source.pictures.map((picture, i) => <option key={i} value={i}>{choice(picture, i)}</option>)}
              </select>
              <button type="button" aria-label={t("pictureNext")} disabled={!!phase || index + 1 >= count}
                onClick={() => select(index + 1)}><ChevronRight /></button>
            </div>
            <div className="picture-pair">
              <figure>
                <figcaption>{location(current)}</figcaption>
                <div className="picture-frame">
                  <LocalPicture key={index} image={current.preview} label={choice(current, index)} onDecoded={setOriginalReady} />
                </div>
                <p><bdi>{current.name || t("pictureNumber", { n: index + 1 })}</bdi> · {t("picturePosition", { index: index + 1, count })}</p>
                {"scope" in current && <p>{t("pictureSize", { width: current.widthMm, height: current.heightMm })}
                  {" · "}{t(current.floating ? "pictureFloating" : "pictureInline")}</p>}
              </figure>
              <figure>
                <figcaption>{t("pictureAfter")}</figcaption>
                <button type="button" className="picture-frame" data-testid="picture-choose" disabled={!!phase}
                  aria-label={t(replacement ? "pictureAnother" : "pictureChoose")} onClick={() => picker.current?.click()}>
                  {replacement ? <LocalPicture image={replacement} label={replacement.name} onDecoded={setDecoded} />
                    : <><ImagePlus />{t("pictureChoose")}</>}
                </button>
                <input type="file" ref={picker} hidden data-testid="picture-picker" accept=".png,.jpg,.jpeg"
                  onChange={e => { void check(e.currentTarget.files?.[0]); e.currentTarget.value = "" }} />
                {replacement && <p><bdi>{replacement.name}</bdi>
                  <button type="button" disabled={!!phase} onClick={clear}>{t("pictureClear")}</button></p>}
              </figure>
            </div>
            <p className="picture-hint">{t(current.cropped ? "pictureCropped" : "pictureShape")} {t("pictureLimit")}</p>
          </>}
        </div>
        {error && <div className="studio-error" role="alert">{t(error)}</div>}
        <div className="studio-bottom">
          <div className="studio-status" role="status">
            {phase ? <><PensandoBars size={16} />{t(phase === "create" ? "creating" : "reading")}</>
              : current && effect(current)}
          </div>
          <button type="button" className="studio-primary" data-testid="picture-submit" disabled={!ready} onClick={() => void apply()}>
            <Replace />{t("appendSubmit")}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
