"use client"

import { useEffect, useRef } from "react"
import { ArrowLeft, ArrowRight, CopyPlus, ListRestart, Trash2 } from "lucide-react"
import { useTranslations } from "next-intl"
import {
  Dialog, DialogClose, DialogContent,
  DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import type { TextBlock } from "@/lib/documents/model"
import { orderReview, type Review } from "@/lib/documents/history"

type Props = {
  blocks: readonly TextBlock[]
  slides: readonly number[]
  slide: number
  review: Review
  onChange: (next: Review) => void
  onSelect: (index: number) => void
  originalSlides?: number
  onDuplicate?: () => void
  onRemove?: () => void
}

export function StudioSlides({ blocks, slides, slide, review, onChange, onSelect, originalSlides, onDuplicate, onRemove }: Props) {
  const t = useTranslations("studio")
  const cancel = useRef<HTMLButtonElement>(null)
  const rail = useRef<HTMLDivElement>(null)
  const ids = slides.map((_, i) => i)
  const order = review.design.slideOrder ?? ids
  const position = order.indexOf(slide)
  function titleFor(id: number) {
    const index = slides[id]
    return (review.value.get(index) ?? blocks[index].text).trim().slice(0, 80) || t("empty")
  }
  useEffect(() => {
    const bar = rail.current
    const target = bar?.children[position] as HTMLElement | undefined
    if (!bar || !target) return
    const left = target.offsetLeft, right = left + target.offsetWidth
    if (left < bar.scrollLeft) bar.scrollLeft = left
    if (right > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = right - bar.clientWidth
  }, [position, review.design.slideOrder])
  function move(by: number) {
    const result = [...order]
    result.splice(position, 1)
    result.splice(position + by, 0, slide)
    onChange(orderReview(review, slides, result))
  }
  return <section className="studio-order" data-testid="slide-order" aria-label={t("slideList")}>
    <div className="studio-order-bar">
      <span role="status">{t("slideAt", { n: position + 1, count: slides.length })}
        {originalSlides !== undefined && slide >= originalSlides ? <em>{t("copiedSlide")}</em>
          : review.design.slideOrder && <em>{t("slideMoved")}</em>}
      </span>
      {onDuplicate && <button type="button" aria-label={t("duplicateSlide")} title={t("duplicateSlide")}
        data-testid="slide-duplicate" onClick={onDuplicate}><CopyPlus /><b>{t("duplicateShort")}</b></button>}
      <button type="button" disabled={position === 0} aria-label={t("slideEarlier")} title={t("slideEarlier")}
        data-testid="slide-earlier" onClick={() => move(-1)}><ArrowLeft /></button>
      <button type="button" disabled={position === slides.length - 1} aria-label={t("slideLater")} title={t("slideLater")}
        data-testid="slide-later" onClick={() => move(1)}><ArrowRight /></button>
      <button type="button" disabled={!review.design.slideOrder} aria-label={t("slideOriginal")} title={t("slideOriginal")}
        data-testid="slide-reset" onClick={() => onChange(orderReview(review, slides, ids))}><ListRestart /></button>
      {onRemove && position >= 0 && slides.length > 1 && <Dialog>
        <DialogTrigger asChild>
          <button type="button" aria-label={t("removeSlide")} title={t("removeSlide")}
            className="studio-remove-slide" data-testid="slide-remove"><Trash2 /></button>
        </DialogTrigger>
        <DialogContent role="alertdialog" className="w-[92vw] max-w-md rounded-2xl" showCloseButton={false}
          data-testid="slide-remove-confirm" onPointerDownOutside={event => event.preventDefault()}
          onOpenAutoFocus={event => { event.preventDefault(); cancel.current?.focus({ preventScroll: true }) }}
          onKeyDown={event => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") event.preventDefault()
            event.stopPropagation()
          }} onDrop={event => { event.preventDefault(); event.stopPropagation() }}>
          <DialogHeader>
            <DialogTitle>{t("removeSlideTitle", { n: position + 1 })}</DialogTitle>
            <DialogDescription>
              <span className="mb-2 block font-medium text-foreground [overflow-wrap:anywhere]">{titleFor(slide)}</span>
              {t("removeSlideHint")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button ref={cancel} variant="outline" type="button">{t("keepSlide")}</Button></DialogClose>
            <DialogClose asChild><Button variant="destructive" type="button" onClick={onRemove}>
              {t("confirmRemoveSlide")}
            </Button></DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>}
    </div>
    <div ref={rail} className="studio-slide-list">
      {order.map((id, i) => {
        const index = slides[id]
        const label = titleFor(id)
        return <button type="button" key={id} data-slide-id={id}
          title={label} aria-pressed={slide === id} onClick={() => onSelect(index)}>
          <span>{i + 1}</span><strong dir="auto">{label}</strong>
        </button>
      })}
    </div>
  </section>
}
