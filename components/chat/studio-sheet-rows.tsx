"use client"

import { useMemo, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { Rows3, X } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { designReview, effectiveText, type Review } from "@/lib/documents/history"
import { DocumentProblem, MAX_BLOCKS, MAX_TABLE_TEXT, requireValue, type EditableCopy, type SheetArea } from "@/lib/documents/model"
import { MAX_ROWS_ADDED, MAX_WORD_ROWS, parseSheetRows, planSheetRows } from "@/lib/documents/sheet-rows"
import { columnName } from "@/lib/documents/structured-text"
import type { Sheet } from "@/lib/documents/sheet"

type Props = {
  sheet: Sheet
  doc: EditableCopy
  review: Review
  disabled: boolean
  onApply: (review: Review, start: number) => void
}

function previewRows({ sheet, doc, review }: Props, area: SheetArea, text: string, literal: boolean) {
  try {
    const additions = parseSheetRows(sheet.name, text, area.width, area.word ? "word" : literal)
    const rows = [...(review.design.sheetRows ?? []), ...additions]
    requireValue(rows.length <= (area.word ? MAX_WORD_ROWS : MAX_ROWS_ADDED), "limit")
    const areas = new Map([[sheet.name, { ...area, height: sheet.rows.length }]])
    const { plan } = planSheetRows(doc.blocks, areas, additions)
    const items = plan.get(sheet.name)!
    const start = sheet.rows.length + 1
    const end = sheet.rows.length + items.length
    return { rows, items, range: "A" + start + ":" + columnName(area.width) + end }
  } catch (cause) {
    const code = cause instanceof DocumentProblem ? cause.code : "invalid"
    if (code === "limit") return { error: "errorLimit" }
    if (area.word) return { error: code === "encoding" ? "rowsWordEncoding" : "rowsWordShape" }
    return { error: code === "encoding" ? "rowsEncoding" : "rowsShape" }
  }
}

export function StudioSheetRows(props: Props) {
  const { sheet, doc, review, disabled, onApply } = props
  const t = useTranslations("studio")
  const [source, setSource] = useState<string | null>(null)
  const [literal, setLiteral] = useState(false)
  const applying = useRef(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const area = doc.sheetAreas?.get(sheet.name)
  const preview = useMemo(() => source?.trim() && area ? previewRows(props, area, source, literal) : null,
    [area, literal, props, source])
  const word = doc.format === "docx" && area?.word
  if (!area || (!word && doc.format !== "xlsx")) return null
  const remaining = Math.min((word ? MAX_WORD_ROWS : MAX_ROWS_ADDED) - (review.design.sheetRows?.length ?? 0), Math.floor((MAX_BLOCKS - doc.blocks.length) / area.width))
  const heading = t("rowsAdd")
  const change = (open: boolean) => {
    if (!open && source && !window.confirm(t("rowsDiscard"))) return
    setLiteral(false)
    applying.current = false
    setSource(open ? "" : null)
  }
  return <Dialog open={source !== null} onOpenChange={change}>
    <DialogTrigger asChild>
      <button type="button" data-testid="open-rows" data-word={word || undefined} className="sheet-chart-trigger" disabled={disabled || remaining <= 0}
        title={remaining <= 0 ? t("errorLimit") : heading} aria-label={heading}>
        <Rows3 aria-hidden /><span>{t("rowsTool")}</span>
      </button>
    </DialogTrigger>
    {source !== null && <DialogContent className="studio-shell studio-chart-dialog studio-row-dialog"
      data-testid="rows-dialog" data-word={word || undefined} showCloseButton={false}
      onKeyDown={event => {
        event.stopPropagation()
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") event.preventDefault()
      }}
      onOpenAutoFocus={event => { event.preventDefault(); input.current?.focus({ preventScroll: true }) }}
      onCloseAutoFocus={event => { if (applying.current) event.preventDefault() }}
      onPaste={event => event.stopPropagation()} onDragEnter={event => event.stopPropagation()}
      onDragOver={event => { event.stopPropagation(); event.preventDefault() }}
      onDrop={event => { event.preventDefault(); event.stopPropagation() }}>
      <div className="studio-head">
        <DialogTitle><Rows3 aria-hidden />{heading}</DialogTitle>
        <button type="button" aria-label={t("close")} className="studio-close" onClick={() => change(false)}><X /></button>
      </div>
      <div className="studio-chart-body">
        <DialogDescription className="studio-caption">
          <bdi>{sheet.name}</bdi> · {t("rowsStart", { row: sheet.rows.length + 1, count: remaining })}
        </DialogDescription>
        <label className="studio-row-input">{t("rowsPaste", { count: area.width })}
          <textarea ref={input} data-testid="rows-source" value={source} spellCheck={false}
            placeholder={t(area.width === 1 ? "rowsOne" : word ? "rowsWordExample" : "rowsExample")}
            onChange={event => setSource(event.currentTarget.value)} />
        </label>
        {!word && <label className="studio-checkbox">
          <input type="checkbox" checked={literal} onChange={event => setLiteral(event.currentTarget.checked)} />
          {t("rowsLiteral")}
        </label>}
        {preview?.error && <p role="alert" className="studio-error">{t(preview.error, { count: area.width })}</p>}
        {preview?.items && <div className="studio-row-preview" data-testid="rows-preview">
          <p role="status">{preview.range} · {t("rowsCount", { count: preview.items.length })}</p>
          <div>
            <table>
              <thead><tr><th scope="col">#</th>{sheet.columns.map(col => {
                const index = sheet.byRow.get(1)!.get(col)!
                const label = effectiveText(doc.blocks[index], index, review)
                return <th scope="col" key={col} dir="auto" title={label.slice(0, 120)}>{label.slice(0, 60) || columnName(col)}</th>
              })}</tr></thead>
              <tbody>{preview.items.slice(0, 5).map((row, i) =>
                <tr key={i}><th scope="row">{row[0].cell!.row}</th>
                  {row.map(({ text, kind }, j) =>
                    <td key={j} data-kind={kind} dir="auto" title={text.slice(0, 512)}>{text.slice(0, 80) || "–"}</td>)}
                </tr>)}</tbody>
            </table>
          </div>
          {preview.items.length > 5 && <span>{t("rowsFirst")}</span>}
        </div>}
        <p className="studio-caption">{word ? t("rowsWordNote", { count: MAX_TABLE_TEXT }) :
          <>{t(literal ? "rowsKeep" : "rowsNumbers")} {t("rowsRefs")}</>}</p>
      </div>
      <div className="studio-bottom">
        <button type="button" onClick={() => change(false)}>{t("chartCancel")}</button>
        <button type="button" className="studio-primary" data-testid="rows-apply" disabled={!preview?.items}
          onClick={() => {
            if (!preview?.items || applying.current) return
            applying.current = true
            onApply(designReview(review, { ...review.design, sheetRows: preview.rows }), doc.blocks.length)
            setSource(null)
          }}>{heading}</button>
      </div>
    </DialogContent>}
  </Dialog>
}
