"use client"

import { useMemo, useState } from "react"
import { ChartBar, ChartColumn, ChartLine, ChartPie, ChevronRight, X } from "lucide-react"
import { useTranslations } from "next-intl"
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { DocumentProblem, type TextBlock } from "@/lib/documents/model"
import { editReview, type Review } from "@/lib/documents/history"
import { pastedPlot, plotChanged, previewPlot, slidePlotFields, validPie, type SlidePlotFields } from "@/lib/documents/slide-plot-data"
import { Plot } from "./studio-chart"

type Props = {
  blocks: readonly TextBlock[]
  review: Review
  onChange: (review: Review) => void
}

export function StudioSlideCharts({ index, ...props }: Props & { index: number }) {
  const groups = useMemo(() => slidePlotFields(props.blocks), [props.blocks])
  const slide = props.blocks[index].location.split(" · ")[0]
  return <>{groups.filter(group => group.slide === slide).map(group =>
    <Editor key={group.id} group={group} {...props} />,
  )}</>
}

function Editor({ blocks, group, review, onChange }: Props & { group: SlidePlotFields }) {
  const t = useTranslations("studio")
  const [edits, setEdits] = useState<Map<number, string>>()
  const [failure, setFailure] = useState("")
  const Icon = { column: ChartColumn, line: ChartLine, bar: ChartBar, pie: ChartPie }[group.kind]
  const preservedPie = group.kind === "pie" && !plotChanged(group, review.value) &&
    !validPie(group.rows.slice(1).map(row => Number(blocks[row[1]!].text)))
  const name = t("slideGraph", { n: group.ordinal })
  const read = (id: number) => edits?.get(id) ?? review.value.get(id) ?? blocks[id].text
  const description = group.title === undefined ? name : (review.value.get(group.title) ?? blocks[group.title].text)
  const preview = useMemo(() => {
    if (!edits) return null
    try { return { data: previewPlot(group, blocks, new Map([...review.value, ...edits]), name) } }
    catch (cause) {
      const code = cause instanceof DocumentProblem ? cause.code : "invalid"
      return { error: code === "chartValues" ? "slideGraphValues" : "error" + code[0].toUpperCase() + code.slice(1) }
    }
  }, [edits, group, blocks, review.value, name])
  function update(patch: Map<number, string>) {
    setFailure("")
    const next = new Map(edits)
    for (const [id, value] of patch) {
      if (value === (review.value.get(id) ?? blocks[id].text)) next.delete(id)
      else next.set(id, value)
    }
    setEdits(next)
  }
  function open(show: boolean) {
    setFailure("")
    setEdits(show ? new Map() : undefined)
  }
  function apply() {
    if (!edits?.size || !preview?.data || failure) return
    try {
      onChange(editReview(review, blocks, edits))
      open(false)
    } catch { setFailure("errorInvalid") }
  }
  return <Dialog open={!!edits} onOpenChange={open}>
    <DialogTrigger asChild>
      <button type="button" className="slide-plot-trigger" data-testid="slide-plot-trigger">
        <Icon aria-hidden /><span>{t("slideGraphData")}</span>
        <strong dir="auto">{description}</strong><ChevronRight aria-hidden />
      </button>
    </DialogTrigger>
    {preservedPie && <p role="status" className="studio-caption" data-testid="slide-pie-preserved">
      {t("slideGraphPiePreserved")}
    </p>}
    {edits && <DialogContent className="studio-shell studio-chart-dialog" data-testid="slide-plot-dialog"
      showCloseButton={false}
      onKeyDown={event => {
        event.stopPropagation()
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") event.preventDefault()
      }}
      onPaste={event => event.stopPropagation()}
      onDrop={event => { event.preventDefault(); event.stopPropagation() }}
      onDragEnter={event => event.stopPropagation()} onDragOver={event => { event.stopPropagation(); event.preventDefault() }}>
      <div className="studio-head">
        <DialogTitle><Icon aria-hidden />{name}</DialogTitle>
        <button type="button" aria-label={t("close")} className="studio-close" onClick={() => open(false)}><X aria-hidden /></button>
      </div>
      <div className="studio-chart-body">
        <DialogDescription className="studio-caption">{t("slideGraphHint")}</DialogDescription>
        {group.title !== undefined && <div className="studio-chart-options">
          <label>{t("chartTitle")}
            <input data-testid="slide-plot-title" value={read(group.title)} maxLength={100}
              onChange={e => update(new Map([[group.title!, e.target.value]]))} />
          </label>
        </div>}
        <div className="slide-plot-grid">
          <table aria-label={t("slideGraphData")}><tbody>
            {group.rows.map((row, i) => <tr key={i}>
              {Array.from(row, (id, j) => {
                if (id === undefined) return <td key={j}>{t("slideGraphCategory")}</td>
                const plot = blocks[id].plot!
                return <td key={j}>
                  <input aria-label={t("slideGraphCell", { cell: plot.ref })} data-ref={plot.ref}
                    spellCheck={false} autoComplete="off" placeholder={i === 0 && j === 0 ? t("slideGraphCategory") : undefined}
                    inputMode={plot.numeric ? "decimal" : "text"} maxLength={100} value={read(id)}
                    onChange={event => update(new Map([[id, event.currentTarget.value]]))}
                    onPaste={event => {
                      const text = event.clipboardData.getData("text/plain")
                      if (!/[\t\r\n]/.test(text)) return
                      event.preventDefault()
                      try { update(pastedPlot(group, i, j, text)) }
                      catch { setFailure("slideGraphPaste") }
                    }} />
                </td>
              })}
            </tr>)}
          </tbody></table>
        </div>
        {(failure || preview?.error) && <div role="alert" className="studio-error">{t(failure || preview?.error || "errorInvalid")}</div>}
        {preview?.data && <>
          <Plot data={preview.data} />
          <p className="studio-caption">{t("slideGraphPreview")}</p>
        </>}
      </div>
      <div className="studio-bottom">
        <button type="button" onClick={() => open(false)}>{t("chartCancel")}</button>
        <button type="button" data-testid="slide-plot-apply" className="studio-primary"
          onClick={apply} disabled={!edits.size || !preview?.data || Boolean(failure)}>{t("slideGraphApply")}</button>
      </div>
    </DialogContent>}
  </Dialog>
}
